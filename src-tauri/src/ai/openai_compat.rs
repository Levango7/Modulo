//! AI 出口收敛层 —— OpenAI 兼容协议的命令与 IO（reqwest 0.13，Rust 出口，CSP 不动，ADR-004/010）。
//!
//! 分包（300 行纪律，同 D-01/D-02 手法）：**纯函数在 protocol.rs**（URL 白名单 /
//! 人话化）与 **sse.rs**（SSE 行解析）、**request.rs**（请求体与 tools 线形状）、
//! **tools.rs**（工具调用分片累积）、**events.rs**（流式事件契约），
//! **配置读写在 settings.rs**（D-07），本文件只留命令、请求执行、限流与取消。
//!
//! 纪律：
//! 1. 并发限流 Semaphore(2)（AC-12）；中止走 `ai_chat_cancel`（D-08）。
//! 2. 错误一律人话（映射表在 protocol.rs），不抛原始堆栈。
//! 3. TLS：rustls-no-provider + ring，进程内装一次（已装则忽略，updater 可能先装）。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, AppHandle};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

use super::keys;
// E3：消息与附件两个类型搬进 protocol（纯函数的家）—— 命令签名与线上字段一字不变，
// 这里只是把它们重新导出，`ai::openai_compat::Msg` 的老路径继续可用。
use super::protocol::{
    compose_messages, humanize_connect, humanize_status, retry_delay_ms, should_retry_status,
    validate_base_url, BASE_NOT_ALLOWED, CONNECT_FAILED, HTTP_CLIENT_FAILED, READ_STREAM_FAILED,
};
pub use super::protocol::{Attachment, Msg};
use super::request::chat_body;
use super::settings::{load_provider, load_settings, ProviderCfg, ProviderView};
use super::sse::parse_sse_data_line;
use super::tools::ToolCallAccumulator;

/// 一次性摘要的整体超时；流式对话不设整体超时（长对话合法），只有连接超时 + 流空闲超时
/// （`ai_stream_idle()`：两次新块之间最长 120s，挂住的连接不会让 turn 永远 busy）。
///
/// 数字不再写在这里：来自仓库根 `net-policy.json` 的 `timeouts.aiSummarizeMs`
/// （见 `net_policy.rs`）。前端此前没有这一档的对应常量 —— 三档超时只在 Rust 侧，
/// 现在两侧同一份单源。
fn summarize_timeout() -> Duration {
    crate::net_policy::ai_summarize_timeout()
}

/// 就绪探测（GET /models）超时。要快失败：填错地址时不该让人等。
fn probe_timeout() -> Duration {
    crate::net_policy::ai_probe_timeout()
}

fn new_conversation_id() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("conv-{nanos:x}")
}

/// TLS provider：进程内装一次。updater 等可能先装——Err（已装）忽略
fn ensure_crypto_provider() {
    // rustls 0.23.50+ 弃用 ring::default_provider（无后量子算法），但本仓 Cargo.toml 的
    // rustls features 是 ["ring","tls12"]；换 aws-lc-rs 另立一刀，这里先显式保留 ring。
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
}

// ---- 限流与取消注册表（AC-12 / D-08）----

fn chat_sem() -> &'static Semaphore {
    static SEM: OnceLock<Semaphore> = OnceLock::new();
    SEM.get_or_init(|| Semaphore::new(2))
}

fn chat_tasks() -> &'static Mutex<HashMap<String, CancellationToken>> {
    static TASKS: OnceLock<Mutex<HashMap<String, CancellationToken>>> = OnceLock::new();
    TASKS.get_or_init(|| Mutex::new(HashMap::new()))
}

// ---- 命令 ----

#[tauri::command]
pub async fn ai_providers(app: AppHandle) -> Result<Vec<ProviderView>, String> {
    let cfgs = load_settings(&app)?;
    let mut out = Vec::with_capacity(cfgs.len());
    for c in cfgs {
        let key_configured = keys::get_key(&c.id)?.is_some();
        out.push(ProviderView {
            ready: probe_ready(&c, key_configured).await,
            key_configured,
            supports_tools: c.supports_tools,
            id: c.id,
            kind: c.kind,
            base_url: c.base_url,
            model: c.model,
        });
    }
    Ok(out)
}

/// GET /models 探测（3s 超时）。任何失败都如实 ready=false，不猜原因
async fn probe_ready(c: &ProviderCfg, has_key: bool) -> bool {
    if validate_base_url(&c.base_url).is_err() {
        return false;
    }
    ensure_crypto_provider();
    let Ok(client) = reqwest::Client::builder().timeout(probe_timeout()).build() else {
        return false;
    };
    let mut req = client.get(format!("{}/models", c.base_url.trim_end_matches('/')));
    if has_key {
        if let Ok(Some(k)) = keys::get_key(&c.id) {
            req = req.bearer_auth(k);
        }
    }
    matches!(req.send().await, Ok(r) if r.status().is_success())
}

// 事件形状住在 `ai/events.rs`（契约 §2.2）。这里只重新导出，命令签名与前端那份
// TS 类型共用同一批名字：`ai::openai_compat::AiEvent` / `ToolSpec`。
pub use super::events::{AiEvent, DoneReason, ToolSpec, Usage};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationRef {
    pub conversation_id: String,
}

// Tauri command 的扁平参数就是 IPC 契约：前端 `invoke('ai_chat', …)` 按名字逐字段传，
// 三个调用点（ChatDock.vue / useCron.ts / useWorkflow.ts）与 F-15 §2.3 都钉死了这个形状。
// P1a 加 `tools` / `round` 后参数到 9 个，越过 clippy 的 7 个阈值 —— 这里显式豁免，
// 不为过 lint 而把参数打包成对象、改动线上 IPC 形状。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn ai_chat(
    app: AppHandle,
    provider_id: String,
    conversation_id: Option<String>,
    messages: Vec<Msg>,
    // E3 思考等级：off / low / medium / high。缺失、未知值一律"不加指令"
    // （折成文字在 protocol::thinking_directive，线上不多发任何字段）
    thinking: Option<String>,
    // E3 添加文件：只带文件名与正文，不带路径；上限由 protocol 那一层把关
    attachments: Option<Vec<Attachment>>,
    // F-15 §2.3 原生 tool-calling：工具清单由前端从动作白名单生成后传入。
    // **不传 = provider 不支持 tools**，行为与 v0.8.12 逐字一致（退回 `@@act` 文字约定）：
    // 请求体里不会有这个字段（见 request::chat_body）。
    tools: Option<Vec<ToolSpec>>,
    // 前端驱动 agent 循环，所以轮次由它交上来；缺失按第 1 轮（老调用点不受影响）
    round: Option<u32>,
    on_chunk: Channel<AiEvent>,
) -> Result<ConversationRef, String> {
    let cfg = load_provider(&app, &provider_id)?;
    let key = keys::get_key(&provider_id)?;
    // 缺省 = 没挂文件；空数组与 None 同一条路（preamble 那边返回 None，不插空 system）
    let attachments = attachments.unwrap_or_default();
    let conv_id = conversation_id.unwrap_or_else(new_conversation_id);
    let token = CancellationToken::new();
    chat_tasks()
        .lock()
        .unwrap()
        .insert(conv_id.clone(), token.clone());

    let sink = on_chunk.clone();
    let base = cfg.base_url.clone();
    let model = cfg.model.clone();
    let usage_stream = cfg.usage_stream;
    let max_output_tokens = cfg.max_output_tokens;
    let task_conv = conv_id.clone();
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let _permit = chat_sem().acquire().await;
        // 历史落盘用：**本次请求的窗口**（可能已被前端压缩）+ 流式累积的 assistant 回复。
        // C12 起 upsert 内部按「最后一个 user 起的尾部」增量合并，不会覆盖更早原文。
        // **附件正文不进历史**：历史是给人回看的，8k 字贴进气泡只会把列表拖慢；
        // 思考等级同理 —— 它是这一轮的说话方式，不是这段对话的内容（§12.65 如实记）。
        let mut full = history_view(&messages);
        // 真正发出去的那一份：需要时在最前面并入/插入一条 system
        let outgoing = compose_messages(messages, thinking.as_deref(), &attachments);
        // 第一条就是轮次：时间线要先有"第 n 轮"这一行，再谈里面发生了什么。
        // 推不出去（界面已关）不算错误 —— 后面的正文/工具事件会各自如实失败。
        let _ = sink.send(AiEvent::Round {
            n: round.unwrap_or(1),
        });
        match run_chat(
            &base,
            &model,
            key,
            outgoing,
            tools.as_deref(),
            usage_stream,
            max_output_tokens,
            &token,
            &sink,
        )
        .await
        {
            Ok(out) => {
                let reply_pushed = !out.reply.trim().is_empty();
                if reply_pushed {
                    full.push(super::history::HistoryMsg {
                        role: "assistant".to_string(),
                        content: out.reply,
                        ts: 0,
                        usage: None,
                        tool_calls: None,
                        tool_call_id: None,
                        tool_steps: None,
                    });
                }
                // C12：**每轮成功都落盘**，空回复也不例外 —— 工具首轮 assistant 可能
                // content=null，若这里跳过，下一轮按「最后一个 user」合并时会把原始
                // user 跳过（历史 merge_messages 的边界）。空 assistant 只落 user。
                // F-33：usage 只挂到本次新追加的 assistant 回复上（空回复不挂，避免错挂旧消息）。
                let usage_for_history = if reply_pushed {
                    out.usage.as_ref()
                } else {
                    None
                };
                // F-55：历史写失败仍不把已成功的回复变成错误收尾，但不再只留 stderr ——
                // 先发一条非终止 Warning 事件（在 Done 之前，前端只认 done 收尾；Done 之后再发
                // 会被 agentStream 的 closed 标志丢掉），再发 Done；旧档保持原样不被覆盖。
                if let Err(error) =
                    super::history::upsert_conversation(&app2, &task_conv, &full, usage_for_history)
                {
                    eprintln!("[history] 写入对话历史失败：{error}");
                    let _ = sink.send(AiEvent::Warning {
                        message: format!("这一轮回复已经显示，但没能写入对话历史：{error}"),
                    });
                }
                // 每条流都以且只以一条 Done 收尾（错误路径也是）—— 界面只盯这一个终止信号
                let _ = sink.send(AiEvent::Done {
                    reason: if out.used_tools {
                        DoneReason::Tool
                    } else {
                        DoneReason::Stop
                    },
                    usage: out.usage.clone(),
                });
            }
            Err(msg) => {
                // 先说明"哪里破了"，再给终止信号。两者分开是契约要求：Error 是通道级错误，
                // 工具没做成走的是 ToolEnd{ok:false}（在 tools.rs 里发）
                let _ = sink.send(AiEvent::Error { message: msg });
                let _ = sink.send(AiEvent::Done {
                    reason: DoneReason::Error,
                    usage: None,
                });
            }
        }
        chat_tasks().lock().unwrap().remove(&task_conv);
    });
    Ok(ConversationRef {
        conversation_id: conv_id,
    })
}

/// 中止一次进行中的对话（D-08）。会话不存在/已结束是幂等成功
#[tauri::command]
pub fn ai_chat_cancel(conversation_id: String) -> Result<(), String> {
    if let Some(token) = chat_tasks().lock().unwrap().get(&conversation_id) {
        token.cancel();
    }
    Ok(())
}

/// 标准工具消息（2026-12-21）落历史：
/// - `role:"tool"` → `user` + 「（工具结果）」前缀（界面还要把工具结果渲染成「已回喂」小条），
///   同时保留 `tool_call_id` 供 F-58 回放时把同轮多个工具结果并回一段；
/// - assistant 的 `tool_calls` / `tool_steps` 原样落盘（`tool_steps` 仅供历史回放，
///   不序列化进 provider 请求体 —— 见 `Msg::tool_steps` 的 `skip_serializing`）。
fn history_view(messages: &[Msg]) -> Vec<super::history::HistoryMsg> {
    messages
        .iter()
        .map(|m| {
            if m.role == "tool" {
                super::history::HistoryMsg {
                    role: "user".to_string(),
                    content: format!("（工具结果）{}", m.content),
                    ts: 0,
                    usage: None,
                    tool_calls: None,
                    tool_call_id: m.tool_call_id.clone(),
                    tool_steps: None,
                }
            } else {
                super::history::HistoryMsg {
                    role: m.role.clone(),
                    content: m.content.clone(),
                    ts: 0,
                    usage: None,
                    tool_calls: m.tool_calls.clone(),
                    tool_call_id: m.tool_call_id.clone(),
                    tool_steps: m.tool_steps.clone(),
                }
            }
        })
        .collect()
}

/// 一轮流式对话的产出。`used_tools` 决定 `Done{reason}` 是 `tool` 还是 `stop`。
struct ChatOutcome {
    reply: String,
    used_tools: bool,
    /// F-32：服务端在流尾报的 token 用量（没有就 None，不估算）
    usage: Option<Usage>,
}

// 8 个参数越过 clippy 阈值：F-33 加 include_usage（同 ai_chat 的显式豁免，不为 lint 打包参数）
#[allow(clippy::too_many_arguments)]
async fn run_chat(
    base: &str,
    model: &str,
    key: Option<String>,
    messages: Vec<Msg>,
    tools: Option<&[ToolSpec]>,
    include_usage: bool,
    max_tokens: Option<u32>,
    token: &CancellationToken,
    sink: &Channel<AiEvent>,
) -> Result<ChatOutcome, String> {
    ensure_crypto_provider();
    // 详细原因（含被拦的主机名）留给配置页与 protocol 单测；执行链只给稳定人话（批 3）
    validate_base_url(base).map_err(|_| BASE_NOT_ALLOWED.to_string())?;
    let client = reqwest::Client::builder()
        // 连接超时同读单源（net-policy.json 的 timeouts.aiConnectMs）
        .connect_timeout(crate::net_policy::ai_connect())
        .build()
        .map_err(|_| HTTP_CLIENT_FAILED.to_string())?;
    // 请求体在 request.rs 组装（`tools` 的线形状与"没有就不发"都由那边保证）
    let body = chat_body(model, &messages, true, tools, include_usage, max_tokens);
    // 429 / 5xx **只在读流之前**退避重试（P1-3）：读流中途重试会把已经发出的工具调用重放一遍，
    // 那是比"失败一次"更坏的结局，所以传输层与流内错误一律不重试。
    let retry_max = crate::net_policy::ai_retry_max();
    let retry_base_ms = crate::net_policy::ai_retry_base_ms();
    let mut attempt = 0u32;
    let mut resp = loop {
        let mut req = client
            .post(format!("{}/chat/completions", base.trim_end_matches('/')))
            .json(&body);
        if let Some(k) = &key {
            req = req.bearer_auth(k);
        }
        let resp = token
            .run_until_cancelled(req.send())
            .await
            .ok_or_else(|| "已中止".to_string())?
            .map_err(|e| {
                if e.is_connect() {
                    humanize_connect(base)
                } else if e.is_timeout() {
                    "模型服务连接超时，稍后再试".into()
                } else {
                    // reqwest 的 Display 可能拼出完整 URL（含主机 / 查询串）—— 只给稳定人话
                    CONNECT_FAILED.into()
                }
            })?;
        let status = resp.status().as_u16();
        if (200..300).contains(&status) {
            break resp;
        }
        if attempt < retry_max && should_retry_status(status) {
            let wait = retry_delay_ms(retry_base_ms, attempt);
            token
                .run_until_cancelled(tokio::time::sleep(Duration::from_millis(wait)))
                .await
                .ok_or_else(|| "已中止".to_string())?;
            attempt += 1;
            continue;
        }
        return Err(humanize_status(status));
    };
    let stream_idle = crate::net_policy::ai_stream_idle();
    // **字节缓冲**：SSE 按 \n 切行后才做 UTF-8 解码——中文多字节字符可能被
    // 网络分块从中间劈开，直接对 chunk 做 lossy 会出替换符
    let mut buf: Vec<u8> = Vec::new();
    // 累积 assistant 全文：流结束后原样交给 history 落盘（D-02）。
    // 只累积不做二次加工——前端已收到的 delta 与这里的一致，落盘即所见
    let mut reply = String::new();
    // 工具调用分片按 index 累积（F-15 §2.3）：这里只喂，不做判断
    let mut tool_calls =
        ToolCallAccumulator::new(tools.map(|l| l.iter().map(|t| t.name.clone()).collect()));
    // F-32：流尾 usage chunk（可能在 [DONE] 之前，也可能与正文同帧）
    let mut usage: Option<Usage> = None;
    'stream: loop {
        // 空闲读超时只包住"等下一块"：整场对话不设总超时（长回答合法），但挂了不能永远 busy
        let bytes = match tokio::time::timeout(stream_idle, token.run_until_cancelled(resp.chunk()))
            .await
        {
            Err(_) => {
                return Err(format!(
                    "模型服务连续 {} 秒没有返回新内容，已停止（可重试）",
                    stream_idle.as_secs()
                ))
            }
            Ok(None) => return Err("已中止".to_string()),
            Ok(Some(Err(_))) => return Err(READ_STREAM_FAILED.to_string()),
            Ok(Some(Ok(bytes))) => bytes,
        };
        let Some(bytes) = bytes else { break 'stream }; // 流正常收尾（无 [DONE] 也算完）
        buf.extend_from_slice(&bytes);
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line_bytes[..line_bytes.len() - 1]);
            let Some(frame) = parse_sse_data_line(&line) else {
                continue;
            };
            if let Some(u) = frame.usage.clone() {
                usage = Some(u);
            }
            if let Some(delta) = frame.content {
                reply.push_str(&delta);
                sink.send(AiEvent::Text { delta })
                    .map_err(|_| "输出通道已关闭，已停止".to_string())?;
            }
            for delta in frame.tool_calls {
                tool_calls.push(delta);
            }
            if frame.done {
                break 'stream;
            }
        }
    }
    // 结清工具调用：参数分片没闭合在这里变成协议错误（Err），不会伪装成"空参数"
    let (events, used_tools) = tool_calls.finish()?;
    for ev in events {
        sink.send(ev)
            .map_err(|_| "输出通道已关闭，已停止".to_string())?;
    }
    Ok(ChatOutcome {
        reply,
        used_tools,
        usage,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryRef {
    pub summary: String,
}

const MEETING_PROMPT: &str = "你是会议速记助手。把下面的会议转写整理成简明总结：要点（不超过 8 条）、待办与责任人（如有）、遗留问题。忠实原文，不编造。";
const PLAIN_PROMPT: &str = "把下面的文本总结成 3 到 5 句话的摘要。忠实原文，不编造。";

/// 一次性摘要（会议速记与其它卡片共用，契约 ai_summarize；style 默认 meeting）
#[tauri::command]
pub async fn ai_summarize(
    app: AppHandle,
    provider_id: String,
    text: String,
    style: Option<String>,
) -> Result<SummaryRef, String> {
    let cfg = load_provider(&app, &provider_id)?;
    let key = keys::get_key(&provider_id)?;
    ensure_crypto_provider();
    validate_base_url(&cfg.base_url).map_err(|_| BASE_NOT_ALLOWED.to_string())?;
    let _permit = chat_sem().acquire().await;

    let system = if style.as_deref() == Some("plain") {
        PLAIN_PROMPT
    } else {
        MEETING_PROMPT
    };
    let messages = vec![
        Msg {
            role: "system".into(),
            content: system.into(),
            tool_calls: None,
            tool_call_id: None,
            tool_steps: None,
        },
        Msg {
            role: "user".into(),
            content: text,
            tool_calls: None,
            tool_call_id: None,
            tool_steps: None,
        },
    ];
    let client = reqwest::Client::builder()
        .timeout(summarize_timeout())
        .build()
        .map_err(|_| HTTP_CLIENT_FAILED.to_string())?;
    // 摘要永远不带 tools（它不是 agent 循环的一环），`None` 保证请求体里没这个字段
    let body = chat_body(&cfg.model, &messages, false, None, false, None);
    let mut req = client
        .post(format!(
            "{}/chat/completions",
            cfg.base_url.trim_end_matches('/')
        ))
        .json(&body);
    if let Some(k) = &key {
        req = req.bearer_auth(k);
    }
    let resp = req.send().await.map_err(|e| {
        if e.is_connect() {
            humanize_connect(&cfg.base_url)
        } else if e.is_timeout() {
            "模型服务响应超时（超过 2 分钟），稍后再试".into()
        } else {
            // reqwest 的 Display 可能拼出完整 URL —— 只给稳定人话（批 3）
            CONNECT_FAILED.into()
        }
    })?;
    if !resp.status().is_success() {
        return Err(humanize_status(resp.status().as_u16()));
    }
    #[derive(Deserialize)]
    struct Full {
        #[serde(default)]
        choices: Vec<FullChoice>,
    }
    #[derive(Deserialize)]
    struct FullChoice {
        #[serde(default)]
        message: FullMessage,
    }
    #[derive(Deserialize, Default)]
    struct FullMessage {
        content: Option<String>,
    }
    let full: Full = resp
        .json()
        .await
        .map_err(|e| format!("解析模型响应失败：{e}"))?;
    let summary = full
        .choices
        .first()
        .and_then(|c| c.message.content.clone())
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "模型返回了空内容，换一个模型试试".to_string())?;
    Ok(SummaryRef { summary })
}
