//! MCP 客户端（F4c-2 第一笔）：进程表 + 命令面。
//!
//! 三层分工，各守 300 行（`ai/mod.rs` 头注释的项目纪律）：
//! - [`super::pure`]：配置清洗 / 字段闸门 / J4 确认判定 —— 纯函数，不碰进程；
//! - [`super::wire`]：一个子进程会话与一次 JSON-RPC 往返（`std::process` + 读线程 + mpsc）；
//! - 本文件：进程表、懒连接、三条 `#[tauri::command]`。
//!
//! 命令面**已注册**（J1 执行半那笔）：`lib.rs` 的 `generate_handler!` 里三条
//! `ai::mcp::client::mcp_*`，调用点全在 `src/vue/useMcpExecution.ts`（字面 `invoke`）。
//! F-11②「注册面 == 调用点面」由此成立 —— 此前写好不注册，是因为前端还没有调用点。
//!
//! `tools/call` 的往返由 `wire` 里 `tokio::time::timeout(self.timeout, ...)` 包住；
//! `Session.timeout` 在生产路径由 `wire::Session::spawn` 注入单源 `mcp_call_timeout()`
//! （测试走 `spawn_with_timeout`）—— `mcpCallMs` 真参与判定，`net-policy-check.mjs` 的
//! 两条 `wired` 分别钉注入点与判定点。
//!
//! 并发：同一服务的并发调用走 per-server 槽位串行（`Slot`），不会各起一个子进程；
//! 一个会话仍是一次只跑一条往返。
//!
//! 功能总开关（§12.90）：三条命令都在 `pick` 之前先过 `pure::require_mcp_enabled` ——
//! 关着时连「盘上配了哪些 server」都不泄露。它与下面 `gate()` 的 J4 **确认**闸门是两回事。
//!
//! 本笔不做：`env` / 钥匙串、清单翻页、服务主动请求、并发多请求、确认记录落盘。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex as AsyncMutex;

use super::allow::ToolAllowState;
use super::limits::{truncate_by_points, MCP_RESULT_MAX};
use super::policy::{self, Confirmed, ListNativeGrant};
use super::pure;
use super::types::{CallToolResult, ContentKind};
use super::wire::Session;

/// 与 `src/vue/mcp.ts` 的 `MCP_DOC_KEY` 同值，且已在 `fileStorage.ts` 的 `DATA_KEYS` 登记。
pub const MCP_DOC_KEY: &str = "modulo.mcp.v1";

/// 一个服务的槽位：`inner` 里放着这个服务当前那条会话（还没有就是 `None`）。
///
/// 为什么不是「表里直接放会话」：取表 → 判活 → 可能重建 → 写回这一整段必须 **per-server
/// 串行**。第一版是「短锁取 `Arc` → 释放 → spawn → 再锁 insert」，两个并发调用会同时看到
/// 空表、各起一个子进程，后写的覆盖前者 —— 对有单实例锁 / 全局状态的 server 是语义错误。
/// 现在用槽位里的 `AsyncMutex` 把这一整段圈起来，不同服务仍然互不阻塞。
#[derive(Default)]
struct Slot {
    /// (启动参数指纹, 会话)：配置变了就重建，旧进程绝不顶着新配置继续跑。
    inner: AsyncMutex<Option<(String, Arc<AsyncMutex<Session>>)>>,
}

/// 进程表 + 确认记录。由 `lib.rs` 的 `.manage()` 挂上，三条命令由 `generate_handler!` 注册。
#[derive(Default)]
pub struct McpState {
    table: Mutex<HashMap<String, Arc<Slot>>>,
    /// F-17：按 `server_id` 记「用户确认的是哪一份启动配置」（id → command+args 指纹）。
    /// 仍是**内存、重启清零**；配置变了旧确认自动失效。
    confirmed: Confirmed,
    /// F-17 A：按 `server_id` 记最近一次成功 `tools/list` 广告过的工具名。
    /// 与确认记录同为内存态；`mcp_call` 只放行清单内工具（见 `allow.rs`）。
    tool_allow: ToolAllowState,
    /// F-17 B：原生确认单飞闸门。同一时刻只允许一个 MessageBox；后面的调用直接拒绝，
    /// 不给并发调用堆出一叠模态框、也不让永久等待的框占满阻塞线程池。
    confirm_gate: AsyncMutex<()>,
    /// F-29：`mcp_list_tools` 的原生确认授权（按 server id 绑定启动配置指纹）；
    /// 同一份配置本次运行只弹一次，配置改了旧授权自动失效。
    list_native: ListNativeGrant,
}

/// J4 闸门：**列工具与调工具都要先过**，而且必须确认过**当前这份配置**。
fn gate(state: &McpState, cfg: &pure::ServerCfg) -> Result<(), String> {
    state.confirmed.check(cfg)
}

/// 取一个可用会话：**phase 没判死、进程还活着、握手也过**才复用，否则重起（J2）。
/// 崩溃 / 超时之后的重建只试一次，新会话再失败就把真实理由交给上层。
///
/// 锁顺序固定为 **槽位锁 → 会话锁**：先拿槽位（per-server 串行），再锁会话判活；
/// 任何路径都不许反过来（会话锁在内、槽位锁在外，反了就是死锁）。
async fn session_for(
    state: &McpState,
    cfg: &pure::ServerCfg,
) -> Result<Arc<AsyncMutex<Session>>, String> {
    // ① 短锁取（或建）槽位后立刻释放进程表锁 —— 表锁里不做任何 await，不同服务不排队。
    let slot = {
        let mut table = state
            .table
            .lock()
            .map_err(|_| "MCP 进程表锁坏了".to_string())?;
        table
            .entry(cfg.id.clone())
            .or_insert_with(|| Arc::new(Slot::default()))
            .clone()
    };

    // ② 槽位锁一直持到「判活 → 重建 → 写回」全部结束：并发调用同一服务时，后来者在这里
    //    等，等到的是前者刚建好的会话，不会再各起一个进程。
    let want = policy::fingerprint(cfg);
    let mut guard = slot.inner.lock().await;
    // F-17：只复用**用同一份启动配置**起的会话；配置变了先丢弃旧会话（Drop 收尸），
    // 否则旧进程会顶着新配置继续跑，`tools/list` 也会把旧进程的工具名标成新配置的。
    let reuse = match guard.as_ref() {
        Some((fp, sess)) if fp == &want => Some(sess.clone()),
        _ => None,
    };
    if let Some(sess) = reuse {
        let mut s = sess.lock().await;
        // 重建判据先看 phase、再看进程（见 `wire.rs` 的 `is_failed` 注释）。
        if !s.is_failed() && s.alive() && s.ensure_ready().await.is_ok() {
            return Ok(sess.clone());
        }
    }
    // 配置不符 / 会话已坏：丢掉旧槽位，绝不让旧进程继续服务新配置。
    if guard.is_some() {
        *guard = None;
    }

    // ③ 起新会话。失败就把槽位置空（下次调用还能重试），并把真实理由交给上层 ——
    //    这里不无限重试，与「重建只试一次」的既有语义一致。
    let mut fresh = match Session::spawn(cfg) {
        Ok(s) => s,
        Err(e) => {
            *guard = None;
            return Err(e);
        }
    };
    if let Err(e) = fresh.ensure_ready().await {
        *guard = None;
        return Err(e);
    }
    let arc = Arc::new(AsyncMutex::new(fresh));
    *guard = Some((want, arc.clone()));
    Ok(arc)
}

/// 读盘上的整份文档：**总开关与服务清单在同一个键里**（`modulo.mcp.v1`），不新开
/// `DATA_KEYS`。文档不存在 = 没有服务（不是错误），与 `load_settings` 同一口径。
fn load_doc(app: &AppHandle) -> Result<pure::McpDoc, String> {
    let raw = crate::storage::read_doc_raw(app, MCP_DOC_KEY)?;
    Ok(pure::parse_doc(raw.as_deref().unwrap_or("")))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolOut {
    pub server_id: String,
    pub name: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub input_schema: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolsOut {
    pub tools: Vec<ToolOut>,
    /// 一期不翻页：还有下一页时如实标注「没拿全」，不假装完整。
    pub notice: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallOut {
    pub text: String,
    /// 工具自己报的执行失败（`result.isError: true`）。**与协议错误分开**：
    /// 它为 true 时 RPC 是成功的，只是「跑了但没成」，不能折成传输错误。
    pub is_error: bool,
    pub truncated: bool,
    pub notice: Option<String>,
}

/// 把工具结果整成给界面看的文案。非文字内容只留计数提示（判据 11）。
fn shape_call(r: CallToolResult) -> CallOut {
    let mut text = String::new();
    for c in &r.content {
        if c.kind == ContentKind::Text {
            if let Some(t) = &c.text {
                if !text.is_empty() {
                    text.push('\n');
                }
                text.push_str(t);
            }
        }
    }
    let (text, truncated) = truncate_by_points(&text, MCP_RESULT_MAX);
    let mut notices: Vec<String> = Vec::new();
    if truncated {
        notices.push(format!("结果太长，只显示前 {MCP_RESULT_MAX} 个字"));
    }
    if let Some(n) = r.notice() {
        notices.push(n);
    }
    CallOut {
        text,
        is_error: r.is_error,
        truncated,
        notice: if notices.is_empty() {
            None
        } else {
            Some(notices.join("；"))
        },
    }
}

/// 列一个服务的工具清单。**首次也会起子进程，所以要过 J4 闸门**（同 `mcp_call`），
/// 并在真正列清单前过一次**原生确认**（F-29：同一份配置只弹一次，配置改了重新弹）。
/// 实现见 `client_ops::list_impl_with`（可离开 `AppHandle` 做真子进程测试）。
#[tauri::command]
pub async fn mcp_list_tools(app: AppHandle, server_id: String) -> Result<ToolsOut, String> {
    // 顺序固定：读盘 → 总开关 → pick → 确认闸门 → 原生确认 → session_for。总开关关着时连
    // 「盘上配了哪些 server」都不该泄露，所以它必须在 `pick` 之前。
    let doc = load_doc(&app)?;
    let state = app.state::<McpState>();
    let owner = confirm::main_window_owner(&app);
    ops::list_impl_with(&doc, &state, &server_id, |cfg: &pure::ServerCfg| {
        let cfg = cfg.clone();
        async move {
            match tauri::async_runtime::spawn_blocking(move || {
                confirm::native_confirm_list(&cfg, owner)
            })
            .await
            {
                Ok(r) => r,
                Err(_) => Err("原生确认没能完成，这次列工具没有执行".to_string()),
            }
        }
    })
    .await
}

/// 调一个工具。**J4：没确认过的服务一律拒，且拒绝发生在起进程之前。**
/// 实现见 `client_ops::call_impl_with`：总开关 → pick → 长度 → J4 → allowlist → **原生确认**。
#[tauri::command]
pub async fn mcp_call(
    app: AppHandle,
    server_id: String,
    tool: String,
    args: Option<Value>,
) -> Result<CallOut, String> {
    let doc = load_doc(&app)?;
    let state = app.state::<McpState>();
    let owner = confirm::main_window_owner(&app);
    ops::call_impl_with(
        &doc,
        &state,
        &server_id,
        &tool,
        args,
        |cfg: &pure::ServerCfg, tool: &str, args: &Value| {
            let cfg = cfg.clone();
            let tool = tool.to_string();
            let args = args.clone();
            async move {
                // 模态框会一直等用户点按钮：放到阻塞线程池，别占住 async worker。
                match tauri::async_runtime::spawn_blocking(move || {
                    confirm::native_confirm(&cfg, &tool, &args, owner)
                })
                .await
                {
                    Ok(r) => r,
                    // 固定文案：`MCP_DENY:` 后面只放安全人话，不把 JoinError 的诊断带进
                    // 模型上下文 / 会话历史。
                    Err(_) => Err("原生确认没能完成，这次调用没有执行".to_string()),
                }
            }
        },
    )
    .await
}

/// 记下「用户确认过这个服务」——记录的是**当前这份启动配置**（command + args）。
/// 配置改了旧确认自动失效；未知 id 如实报错。
#[tauri::command]
pub fn mcp_confirm(app: AppHandle, server_id: String) -> Result<(), String> {
    // 总开关关着时也不许「确认成功」—— 确认记录本身不是副作用，但放行会让人以为
    // 功能已可用，下一次调用才被拒。拒绝口径与另两条命令保持一致。
    let doc = load_doc(&app)?;
    pure::require_mcp_enabled(doc.gate)?;
    let cfg = pure::pick(&doc.servers, &server_id)?;
    let state = app.state::<McpState>();
    state.confirmed.record(cfg)
}

/// 真子进程用例在单独文件里：本文件已贴着「≤300 行」的纪律，四条用例塞进来会越线。
/// `#[path]` 让它仍挂在 `client::tests` 下，私有项照常可见。
#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;

/// 列 / 调两条实现单独成文件：命令层只读盘，实现层要能离开 `AppHandle` 做真子进程测试。
#[path = "client_ops.rs"]
mod ops;

/// F-17 B 原生确认单独成文件：`unsafe` 与平台分支集中在一处，命令层不因此越过 300 行。
#[path = "client_confirm.rs"]
mod confirm;
