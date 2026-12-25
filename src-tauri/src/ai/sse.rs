//! SSE 行解析（OpenAI 兼容流）—— 纯函数，零 IO。
//!
//! 从 `protocol.rs` 拆出来（同 D-01/D-02 手法）：一帧 SSE 载荷里可能同时带
//! **几件正交的事**（正文增量 / 工具调用增量 / 收尾标记），每件都要各自成立；
//! 工具调用的分片形状（`delta.tool_calls[i].function.arguments` 是分片拼接的）
//! 让它值得单独一处安放 —— 拼接与解析在 `tools.rs`，这里只负责"这一帧带了什么"。
//!
//! 单测与实现同文件（仓库惯例）。

use serde::Deserialize;

use super::events::Usage;
use super::tools::ToolCallDelta;

// ---- SSE 行解析 ----

/// 一帧 SSE 载荷里可能同时带**几件正交的事**：正文增量、工具调用增量、收尾标记。
///
/// 所以这里是一帧一个结构，不是一个"要么…要么…"的枚举 —— 枚举迟早会在某一帧
/// 同时出现两种时丢掉其中一种，而丢掉的那一半不会报错，只会让工具调用凭空消失
/// （正交结果各自上报，别把一个事实藏进另一个分支）。
#[derive(Default, Debug)]
pub(crate) struct SseFrame {
    /// `data: [DONE]`
    pub done: bool,
    /// 正文增量（空串不算增量）
    pub content: Option<String>,
    /// 工具调用增量（一帧可能带多个 index 的片）
    pub tool_calls: Vec<ToolCallDelta>,
    /// F-32：服务端在收尾 chunk 报的 token 用量（可能没有，或只有部分字段）
    pub usage: Option<Usage>,
    /// 流内错误帧（HTTP 200 的 SSE 里也可能带 `{"error": …}`）。
    /// 以前这种帧的 `choices` 缺省为空，会被当"什么都没带"静默跳过 —— 整轮反而按
    /// 正常收尾结算。这里如实搬出来，由命令层记成 Error。
    pub error: Option<String>,
}

/// 流内错误 → 一句能给用户看的文本（折成一行、限 200 字；空 / 畸形给稳定兜底）。
fn sse_error_text(err: &serde_json::Value) -> String {
    let raw = match err {
        serde_json::Value::String(s) => s.as_str(),
        _ => err.get("message").and_then(|m| m.as_str()).unwrap_or(""),
    };
    let one = raw.replace(['\r', '\n'], " ");
    let text: String = one.trim().chars().take(200).collect();
    if text.is_empty() {
        "模型服务在流中报错".to_string()
    } else {
        text
    }
}

/// 线上 `usage` 的原始形状（snake_case；缺字段合法）。
#[derive(Deserialize, Default)]
struct WireUsage {
    prompt_tokens: Option<u64>,
    completion_tokens: Option<u64>,
    total_tokens: Option<u64>,
}

/// 一行 `data:` 载荷 → 一帧。忽略注释行/心跳/畸形行（诚实跳过，不中断流）；
/// 什么都没带的帧（role 帧、空增量）返回 `None`，省一次 IPC。
pub(crate) fn parse_sse_data_line(line: &str) -> Option<SseFrame> {
    let payload = line.trim().strip_prefix("data:")?.trim();
    if payload == "[DONE]" {
        return Some(SseFrame {
            done: true,
            ..SseFrame::default()
        });
    }
    #[derive(Deserialize)]
    struct Wire {
        #[serde(default)]
        choices: Vec<WireChoice>,
        #[serde(default)]
        usage: Option<WireUsage>,
        /// OpenAI 兼容服务的流内错误形状：`{"error":{"message":"…"}}` 或 `{"error":"…"}`
        #[serde(default)]
        error: Option<serde_json::Value>,
    }
    #[derive(Deserialize)]
    struct WireChoice {
        #[serde(default)]
        delta: WireDelta,
    }
    #[derive(Deserialize, Default)]
    struct WireDelta {
        content: Option<String>,
        /// 原生 tool-calling（F-15 §2.3）：`arguments` 是**分片**下发的，
        /// 这里只负责把这一帧带了什么如实搬出来，拼接与解析在 `tools.rs`
        #[serde(default)]
        tool_calls: Vec<WireToolCall>,
    }
    #[derive(Deserialize)]
    struct WireToolCall {
        #[serde(default)]
        index: u32,
        id: Option<String>,
        #[serde(default)]
        function: WireFunction,
    }
    #[derive(Deserialize, Default)]
    struct WireFunction {
        name: Option<String>,
        arguments: Option<String>,
    }
    let wire: Wire = serde_json::from_str(payload).ok()?;
    if let Some(err) = wire.error {
        return Some(SseFrame {
            error: Some(sse_error_text(&err)),
            ..SseFrame::default()
        });
    }
    // F-32：usage 帧可能是 `choices: []` 的独立收尾 chunk —— 必须独立于 choices 认领，
    // 否则那句 `.next()?` 会把用量直接丢掉。
    let usage = wire.usage.and_then(normalize_usage);
    let delta = wire.choices.into_iter().next().map(|c| c.delta);
    // 空串不是增量：每轮开头都有一帧只带 role 的 delta，推给前端只是白跑一次 IPC
    let content = delta
        .as_ref()
        .and_then(|d| d.content.clone())
        .filter(|c| !c.is_empty());
    let tool_calls: Vec<ToolCallDelta> = delta
        .map(|d| d.tool_calls)
        .unwrap_or_default()
        .into_iter()
        .map(|t| ToolCallDelta {
            index: t.index,
            // 空 id / 空 name 等于没带：`None` 的意思是"这一片没说"，
            // 不能落成空串让上层以为"说了一个空名字"
            id: t.id.filter(|s| !s.is_empty()),
            name: t.function.name.filter(|s| !s.is_empty()),
            args: t.function.arguments,
        })
        .collect();
    if content.is_none() && tool_calls.is_empty() && usage.is_none() {
        return None;
    }
    Some(SseFrame {
        done: false,
        content,
        tool_calls,
        usage,
        error: None,
    })
}

/// 把服务端 `usage` 归一成事件形状：三个字段都为 null 视为「没报」；
/// 有 prompt + completion 而缺 total 时用两者之和（精确相加，不是估算）。
fn normalize_usage(u: WireUsage) -> Option<Usage> {
    if u.prompt_tokens.is_none() && u.completion_tokens.is_none() && u.total_tokens.is_none() {
        return None;
    }
    let total = u.total_tokens.or_else(|| {
        u.prompt_tokens
            .zip(u.completion_tokens)
            .map(|(p, c)| p.saturating_add(c))
    });
    Some(Usage {
        prompt_tokens: u.prompt_tokens,
        completion_tokens: u.completion_tokens,
        total_tokens: total,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_行解析() {
        let frame = parse_sse_data_line(r#"data: {"choices":[{"delta":{"content":"你好"}}]}"#)
            .expect("应当解析出正文增量");
        assert_eq!(frame.content.as_deref(), Some("你好"));
        assert!(frame.tool_calls.is_empty());
        assert!(!frame.done);
        let done = parse_sse_data_line("data: [DONE]").expect("DONE 帧");
        assert!(done.done);
        assert!(done.content.is_none());
        // 忽略类：注释、无 data 前缀、畸形 JSON、role 帧（无 content）、空增量
        for ignored in [
            ": keep-alive",
            "event: ping",
            "data: {oops",
            r#"data: {"choices":[{"delta":{"role":"assistant"}}]}"#,
            r#"data: {"choices":[{"delta":{"content":""}}]}"#,
        ] {
            assert!(parse_sse_data_line(ignored).is_none(), "{ignored} 应被忽略");
        }
    }

    /// 工具调用增量：一帧只带一片 arguments 时也要如实搬出来（不在这一层拼接）
    #[test]
    fn sse_工具调用增量逐片给出() {
        let frame = parse_sse_data_line(
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"todo_add","arguments":"{\"ti"}}]}}]}"#,
        )
        .expect("工具调用帧");
        assert!(frame.content.is_none());
        assert_eq!(frame.tool_calls.len(), 1);
        let call = &frame.tool_calls[0];
        assert_eq!(call.index, 0);
        assert_eq!(call.id.as_deref(), Some("call_1"));
        assert_eq!(call.name.as_deref(), Some("todo_add"));
        assert_eq!(call.args.as_deref(), Some("{\"ti"));
        // 后续片只带 arguments：id / name 必须是 None（"这一片没说"，
        // 不许落成空串让上层以为"说了个空名字"）
        let later = parse_sse_data_line(
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"tle\":\"买菜\"}"}}]}}]}"#,
        )
        .expect("后续片");
        assert_eq!(later.tool_calls.len(), 1);
        assert!(later.tool_calls[0].id.is_none());
        assert!(later.tool_calls[0].name.is_none());
        assert_eq!(later.tool_calls[0].args.as_deref(), Some("tle\":\"买菜\"}"));
    }

    /// 一帧里同时带正文与工具调用：两件正交的事都不许丢
    #[test]
    fn sse_正文与工具同帧都留下() {
        let frame = parse_sse_data_line(
            r#"data: {"choices":[{"delta":{"content":"好","tool_calls":[{"index":1,"function":{"arguments":"{}"}}]}}]}"#,
        )
        .expect("同帧");
        assert_eq!(frame.content.as_deref(), Some("好"));
        assert_eq!(frame.tool_calls.len(), 1);
        assert_eq!(frame.tool_calls[0].index, 1);
        assert!(frame.tool_calls[0].id.is_none());
        assert_eq!(frame.tool_calls[0].args.as_deref(), Some("{}"));
    }

    /// F-32：独立 usage chunk（`choices: []`）也要认领；缺 total 用 p+c 精确和；
    /// 空 usage 对象不算用量；正文与 usage 同帧两件都留。
    #[test]
    fn sse_usage帧与正文同帧都不丢() {
        let f = parse_sse_data_line(
            r#"data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":5,"total_tokens":17}}"#,
        )
        .expect("独立 usage 帧");
        assert!(f.content.is_none());
        assert!(f.tool_calls.is_empty());
        assert_eq!(
            f.usage,
            Some(Usage {
                prompt_tokens: Some(12),
                completion_tokens: Some(5),
                total_tokens: Some(17),
            })
        );
        let sum = parse_sse_data_line(
            r#"data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":4}}"#,
        )
        .expect("缺 total 的 usage 帧");
        assert_eq!(sum.usage.unwrap().total_tokens, Some(14));
        let part = parse_sse_data_line(r#"data: {"choices":[],"usage":{"total_tokens":9}}"#)
            .expect("只带 total 的 usage 帧");
        let u = part.usage.unwrap();
        assert!(u.prompt_tokens.is_none() && u.completion_tokens.is_none());
        assert_eq!(u.total_tokens, Some(9));
        assert!(
            parse_sse_data_line(r#"data: {"choices":[],"usage":{}}"#).is_none(),
            "空 usage 不算用量，整帧无内容应忽略"
        );
        let both = parse_sse_data_line(
            r#"data: {"choices":[{"delta":{"content":"完"}}],"usage":{"total_tokens":3}}"#,
        )
        .expect("正文 + usage 同帧");
        assert_eq!(both.content.as_deref(), Some("完"));
        assert_eq!(both.usage.unwrap().total_tokens, Some(3));
    }

    /// 流内错误帧以前被 "choices 为空" 静默跳过 —— 用户看到的是半截回答按正常收尾。
    #[test]
    fn sse_流内错误如实搬出() {
        let frame = parse_sse_data_line(
            r#"data: {"error":{"message":"upstream overloaded","type":"server_error"}}"#,
        )
        .expect("错误帧不是空帧");
        assert_eq!(frame.error.as_deref(), Some("upstream overloaded"));
        assert!(frame.content.is_none());
        assert!(frame.tool_calls.is_empty());
        assert!(frame.usage.is_none());
        assert!(!frame.done);
        // 字符串形状仍然收；空 message 给稳定兜底；换行折成一行
        let as_string = parse_sse_data_line(r#"data: {"error":"rate limited"}"#).unwrap();
        assert_eq!(as_string.error.as_deref(), Some("rate limited"));
        let empty = parse_sse_data_line(r#"data: {"error":{"type":"x"}}"#).unwrap();
        assert_eq!(empty.error.as_deref(), Some("模型服务在流中报错"));
        let wrapped = parse_sse_data_line("data: {\"error\":{\"message\":\"a\\nb\"}}").unwrap();
        assert_eq!(wrapped.error.as_deref(), Some("a b"));
    }
}
