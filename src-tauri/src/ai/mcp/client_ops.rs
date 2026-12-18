//! `client` 的两条实现：列工具 / 调工具。
//!
//! 抽出来的唯一理由：这两段要独立做**真子进程**测试（拒绝路径不许起进程、成功路径只起一次），
//! 而命令层要 `AppHandle`。命令层只做「读盘 → 交给 impl」，事务顺序全在这里。
//! 仍挂在 `client` 下（`#[path]`），所以私有 `session_for` / `gate` / `McpState` 直接可用。

use serde_json::Value;

use crate::ai::mcp::allow::{DENY_PREFIX, POLICY_PREFIX};
use crate::ai::mcp::limits::{args_too_long, name_too_long};
use crate::ai::mcp::pure;
use crate::ai::mcp::views::{parse_call_tool_result, parse_tools_list};

use super::{gate, session_for, shape_call, CallOut, McpState, ToolOut, ToolsOut};

/// 列一个服务的工具清单（测试专用：自动放行原生确认）。
///
/// 成功才替换 allowlist（复审 I1：一次瞬时失败不该让已确认的服务突然"全部调不动"；
/// 清单与配置指纹绑定，配置变了会由 `check` 自然拒绝）。
#[cfg(test)]
pub(super) async fn list_impl(
    doc: &pure::McpDoc,
    state: &McpState,
    server_id: &str,
) -> Result<ToolsOut, String> {
    list_impl_with(doc, state, server_id, |_: &pure::ServerCfg| async {
        Ok::<(), String>(())
    })
    .await
}

/// F-29：与 `list_impl` 相同，但在真正起进程 / 连会话之前多一道**原生确认**。
///
/// 与 `call_impl_with` 的差别：调用工具是每次都要问；列清单只问**首次（按配置指纹）** ——
/// 同一份配置的授权记在 `state.list_native`，后续 `gather` 再拉清单不再弹框；
/// 配置改了指纹对不上，旧授权自动失效，下次列清单会重新弹。
/// 闸门顺序：总开关 → pick → J4 应用内确认 → **原生确认** → session_for（拒绝路径不起进程）。
pub(super) async fn list_impl_with<F, Fut>(
    doc: &pure::McpDoc,
    state: &McpState,
    server_id: &str,
    confirm: F,
) -> Result<ToolsOut, String>
where
    F: FnOnce(&pure::ServerCfg) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    pure::require_mcp_enabled(doc.gate)?;
    let cfg = pure::pick(&doc.servers, server_id)?;
    gate(state, cfg)?;

    if !state.list_native.granted(cfg) {
        let confirm_turn = state
            .confirm_gate
            .try_lock()
            .map_err(|_| format!("{DENY_PREFIX}另一个原生确认还没处理，这次列工具没有执行"))?;
        let verdict = confirm(cfg).await;
        drop(confirm_turn);
        if let Err(reason) = verdict {
            return Err(format!("{DENY_PREFIX}{reason}"));
        }
        // 弹框可能等很久：期间别处可能重新确认了配置。按同一份 cfg 重跑 gate，
        // 旧确认快照不再成立就拒绝（不会用旧配置把新会话顶掉）。
        gate(state, cfg).map_err(|e| format!("{POLICY_PREFIX}{e}"))?;
        state.list_native.record(cfg)?;
    }

    let slot = session_for(state, cfg).await?;
    let mut s = slot.lock().await;

    let v = s
        .request("tools/list", Some(serde_json::json!({})))
        .await
        .map_err(|e| format!("列工具失败：{e}"))?;
    let list = parse_tools_list(&v).map_err(|e| format!("工具清单不合法：{e}"))?;
    // 只记合法名字；`partial` 如实标注。**这里不 clear**：失败路径保留上一份成功清单。
    state.tool_allow.remember(
        cfg,
        list.tools.iter().map(|t| t.name.clone()),
        list.is_partial(),
    );
    let notice = list.notice();
    let tools = list
        .tools
        .into_iter()
        .map(|t| ToolOut {
            server_id: cfg.id.clone(),
            name: t.name,
            title: t.title,
            description: t.description,
            input_schema: t.input_schema,
        })
        .collect();
    Ok(ToolsOut { tools, notice })
}

/// 调一个工具：总开关 → pick → 长度闸门 → gate → **allowlist** → **原生确认** → 起进程。
/// allowlist 拒绝用 `MCP_POLICY:`；原生确认拒绝用 `MCP_DENY:`（前端两种都透传人话，
/// 但只有 `MCP_POLICY:` 表示清单/配置可能过期，需要丢缓存重列）。
///
/// **测试专用：自动放行原生确认。** 生产命令只走 [`call_impl_with`]；这里 `#[cfg(test)]`
/// 就是为了不留一条「生产可用、但跳过确认」的旁路。
#[cfg(test)]
pub(super) async fn call_impl(
    doc: &pure::McpDoc,
    state: &McpState,
    server_id: &str,
    tool: &str,
    args: Option<Value>,
) -> Result<CallOut, String> {
    call_impl_with(
        doc,
        state,
        server_id,
        tool,
        args,
        |_: &pure::ServerCfg, _: &str, _: &Value| async { Ok::<(), String>(()) },
    )
    .await
}

/// F-17 B：与 `call_impl` 相同，但在 allowlist 通过后、起进程前多一道**原生确认**。
/// `confirm` 返回 `Err(理由)` 即拒绝（用户点「否」、对话框无法显示、或这个平台没有实现）。
///
/// 三条硬约束：
/// 1. 确认放在 allowlist 之后 —— 不为注定被策略拒绝的调用弹框；
/// 2. 确认放在 `session_for` 之前 —— 拒绝路径不启动/复用外部进程、不发 `tools/call`；
/// 3. 同一时刻只允许一个原生确认（`confirm_gate`），避免并发调用堆出无限模态框。
///
/// `Fut` 不借用参数：闭包要先把 `cfg` / `tool` / `args` 复制进 future（生产实现如此）。
pub(super) async fn call_impl_with<F, Fut>(
    doc: &pure::McpDoc,
    state: &McpState,
    server_id: &str,
    tool: &str,
    args: Option<Value>,
    confirm: F,
) -> Result<CallOut, String>
where
    F: FnOnce(&pure::ServerCfg, &str, &Value) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    pure::require_mcp_enabled(doc.gate)?;
    let cfg = pure::pick(&doc.servers, server_id)?;
    if name_too_long(tool) {
        return Err("工具名太长，不像是这个服务会有的工具".to_string());
    }
    let arguments = args.unwrap_or_else(|| serde_json::json!({}));
    if args_too_long(&arguments) {
        return Err("这次调用带的参数太大（上限 64 KiB）".to_string());
    }
    gate(state, cfg)?;
    state
        .tool_allow
        .check(cfg, tool)
        .map_err(|e| format!("{POLICY_PREFIX}{e}"))?;

    // F-17 B：真正的同意点 —— 原生对话框。同一时刻只弹一个；已有框未决时直接拒绝，
    // 不给并发调用堆出无限模态框（也避免把阻塞线程池占满）。
    let confirm_turn = state
        .confirm_gate
        .try_lock()
        .map_err(|_| format!("{DENY_PREFIX}另一个原生确认还没处理，这次调用没有执行"))?;
    let verdict = confirm(cfg, tool, &arguments).await;
    drop(confirm_turn);
    if let Err(reason) = verdict {
        return Err(format!("{DENY_PREFIX}{reason}"));
    }

    // 弹框可能等很久：期间别处可能重新确认了配置、或替换了工具清单。按同一份 `cfg`
    // 重跑 gate 与 allowlist，旧快照不再成立就拒绝（不会用旧配置把新会话顶掉）。
    gate(state, cfg).map_err(|e| format!("{POLICY_PREFIX}{e}"))?;
    state
        .tool_allow
        .check(cfg, tool)
        .map_err(|e| format!("{POLICY_PREFIX}{e}"))?;

    let slot = session_for(state, cfg).await?;
    let mut s = slot.lock().await;
    let v = s
        .request("tools/call", Some(pure::call_params(tool, Some(arguments))))
        .await
        .map_err(|e| format!("调用「{tool}」失败：{e}"))?;
    let r = parse_call_tool_result(&v).map_err(|e| format!("工具返回的数据不合法：{e}"))?;
    Ok(shape_call(r))
}
