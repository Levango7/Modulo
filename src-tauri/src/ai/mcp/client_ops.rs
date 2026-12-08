//! `client` 的两条实现：列工具 / 调工具。
//!
//! 抽出来的唯一理由：这两段要独立做**真子进程**测试（拒绝路径不许起进程、成功路径只起一次），
//! 而命令层要 `AppHandle`。命令层只做「读盘 → 交给 impl」，事务顺序全在这里。
//! 仍挂在 `client` 下（`#[path]`），所以私有 `session_for` / `gate` / `McpState` 直接可用。

use serde_json::Value;

use crate::ai::mcp::allow::POLICY_PREFIX;
use crate::ai::mcp::limits::{args_too_long, name_too_long};
use crate::ai::mcp::pure;
use crate::ai::mcp::views::{parse_call_tool_result, parse_tools_list};

use super::{gate, session_for, shape_call, CallOut, McpState, ToolOut, ToolsOut};

/// 列一个服务的工具清单，**成功才替换 allowlist**（复审 I1：一次瞬时失败不该让已确认的
/// 服务突然"全部调不动"；清单与配置指纹绑定，配置变了会由 `check` 自然拒绝）。
pub(super) async fn list_impl(
    doc: &pure::McpDoc,
    state: &McpState,
    server_id: &str,
) -> Result<ToolsOut, String> {
    pure::require_mcp_enabled(doc.gate)?;
    let cfg = pure::pick(&doc.servers, server_id)?;
    gate(state, cfg)?;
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

/// 调一个工具：总开关 → pick → 长度闸门 → 确认闸门 → **allowlist** → 起进程。
/// allowlist 拒绝用 `MCP_POLICY:` 前缀，前端据此透传安全人话并清缓存；其余错误不前缀。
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
        |_: &pure::ServerCfg, _: &str| async { Ok::<(), String>(()) },
    )
    .await
}

/// F-17 B：与 `call_impl` 相同，但在 allowlist 通过后、起进程前多一道**原生确认**。
/// `confirm` 返回 `Err(理由)` 即拒绝（理由由确认实现给出：用户点了「否」，或这个平台
/// 还没有原生确认）；测试注入闭包，生产命令传 Windows MessageBox（在线程池里跑，
/// 不让模态框占住 async worker）。
pub(super) async fn call_impl_with<F, Fut>(
    doc: &pure::McpDoc,
    state: &McpState,
    server_id: &str,
    tool: &str,
    args: Option<Value>,
    confirm: F,
) -> Result<CallOut, String>
where
    F: FnOnce(&pure::ServerCfg, &str) -> Fut,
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
    // F-17 B：真正的同意点 —— 原生对话框；拒绝发生在 `session_for` 之前（不起进程）。
    if let Err(reason) = confirm(cfg, tool).await {
        return Err(format!("{POLICY_PREFIX}{reason}"));
    }

    let slot = session_for(state, cfg).await?;
    let mut s = slot.lock().await;
    let v = s
        .request("tools/call", Some(pure::call_params(tool, Some(arguments))))
        .await
        .map_err(|e| format!("调用「{tool}」失败：{e}"))?;
    let r = parse_call_tool_result(&v).map_err(|e| format!("工具返回的数据不合法：{e}"))?;
    Ok(shape_call(r))
}
