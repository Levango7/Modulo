//! F-53：任务账本域（`modulo.tasks.v1`）的 Rust 写路径（判据④「本地 JS 写路径下沉 Rust」第十刀）。
//!
//! 本笔把任务账本的整份落盘收回 Rust `tasks_save`：按 TS `tasks.ts` 的 `parseTasksDoc` /
//! `cleanTask` 同口径清洗每条任务（目标 / 状态 / runs / 工具轨迹 / 计划 / 产物 / 更正 /
//! 用量 / 核验 / 验收条件 / 节点预留字段），坏条目逐条丢弃、坏字段省掉，最后按 `updatedAt`
//! 降序、`createdAt` 降序排序并封顶 50 条，经 `storage::write_doc_raw` 原子落盘并返回权威数组。
//!
//! **边界**：Rust 只负责账本文档的清洗 / 上限 / 落盘，状态机（start/settle/reopen 等）与
//! 业务拒收仍在前端 `tasks.ts` / `useTasks.ts`；通用 `write_doc` 仍保留；桌面端经这组命令
//! 落盘，web 端仍走 localStorage 的 JS 实现。不得宣称「绕过 UI 无效」或判据④完整成立。

use std::collections::{HashMap, HashSet};

use serde::Serialize;
use serde_json::{Map, Value};
use tauri::AppHandle;

use crate::storage::write_doc_raw;

pub const TASKS_DOC_KEY: &str = "modulo.tasks.v1";
const TASKS_MAX: usize = 50;
const TASK_RUNS_MAX: usize = 10;
const TASK_RUN_TOOLS_MAX: usize = 20;
const TASK_RUN_OK_TOOLS_MAX: usize = 32;
const TOOL_TRACE_SCAN_MAX: usize = 200;
const TOOL_TRACE_NAME_MAX: usize = 64;
const TOOL_TRACE_HINT_MAX: usize = 80;
const TOOL_TRACE_RESULT_MAX: usize = 160;
const TOOL_TRACE_BODY_MAX: usize = 2000;
const TASK_GOAL_MAX: usize = 200;
const TASK_PLAN_STEPS_MAX: usize = 12;
const TASK_PLAN_TITLE_MAX: usize = 120;
const TASK_ARTIFACTS_MAX: usize = 30;
const TASK_ARTIFACT_KIND_MAX: usize = 48;
const TASK_ARTIFACT_LABEL_MAX: usize = 120;
const TASK_ARTIFACT_TOOL_MAX: usize = 64;
const TASK_ARTIFACT_TARGET_ID_MAX: usize = 64;
const TASK_CORRECTIONS_MAX: usize = 20;
const TASK_CORRECTION_TEXT_MAX: usize = 120;
const TASK_RUN_ROUNDS_MAX: f64 = 1_000_000.0;
const TASK_RUN_EXECUTED_MAX: usize = 120;
const TASK_RUN_EXECUTED_KEY_MAX: usize = 160;
const TASK_RUN_LABEL_MAX: usize = 80;
const TASK_RUN_CHECKPOINT_MAX: usize = 20;
const TASK_RUN_CHECKPOINT_TEXT_MAX: usize = 8000;
const ACCEPT_NAME_MAX: usize = 64;
const PLAN_MAX_STEPS: usize = 5;
const PLAN_TITLE_MAX: usize = 60;
const PLAN_ACTION_MAX: usize = 60;
const TRACE_TEXT_MAX: usize = 160;
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// 与 JS 数字同形的落盘数字：整数值写整数，非整数写浮点（避免 `5.0` 这种非 JS 形状）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum JNum {
    Int(i64),
    Float(f64),
}

impl Serialize for JNum {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        match self {
            JNum::Int(v) => serializer.serialize_i64(*v),
            JNum::Float(v) => serializer.serialize_f64(*v),
        }
    }
}

impl JNum {
    fn as_f64(self) -> f64 {
        match self {
            JNum::Int(v) => v as f64,
            JNum::Float(v) => v,
        }
    }

    fn from_f64(f: f64) -> Option<Self> {
        if !f.is_finite() {
            return None;
        }
        if f.fract() == 0.0 && f >= i64::MIN as f64 && f <= i64::MAX as f64 {
            Some(JNum::Int(f as i64))
        } else {
            Some(JNum::Float(f))
        }
    }

    fn nonneg(v: &Value) -> Option<Self> {
        let f = v.as_f64()?;
        if !f.is_finite() || f < 0.0 {
            return None;
        }
        Self::from_f64(f)
    }

    fn any(v: &Value) -> Option<Self> {
        let f = v.as_f64()?;
        Self::from_f64(f)
    }

    fn round(self) -> Option<Self> {
        Self::from_f64(self.as_f64().round())
    }

    fn floor(self) -> Option<Self> {
        Self::from_f64(self.as_f64().floor())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolTraceOut {
    pub name: String,
    pub args_hint: String,
    pub ok: bool,
    pub ms: JNum,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_truncated: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub risk: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanStepOut {
    pub n: usize,
    pub title: String,
    pub action_type: String,
    pub args_text: String,
    pub status: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskStepOut {
    pub id: String,
    pub title: String,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactTargetOut {
    pub kind: String,
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub card: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskArtifactOut {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub at: JNum,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub via: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_started_at: Option<JNum>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<ArtifactTargetOut>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revises: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCorrectionOut {
    pub id: String,
    pub artifact_id: String,
    pub text: String,
    pub at: JNum,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskUsageOut {
    pub total_tokens: JNum,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskVerificationOut {
    pub ok: bool,
    pub reason: Option<String>,
    pub at: JNum,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AcceptanceOut {
    AnyTool,
    Tool { tool: String },
    Artifact { artifact: String },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunCheckpointOut {
    pub round: JNum,
    pub pending: Vec<String>,
    pub at: JNum,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunOut {
    pub conversation_id: Option<String>,
    pub started_at: JNum,
    pub ended_at: Option<JNum>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<ToolTraceOut>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ok_tools: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<Vec<PlanStepOut>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rounds: Option<JNum>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub executed_calls: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkpoint: Option<TaskRunCheckpointOut>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskOut {
    pub id: String,
    pub goal: String,
    pub created_at: JNum,
    pub updated_at: JNum,
    pub status: String,
    pub conversation_id: Option<String>,
    pub runs: Vec<TaskRunOut>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<Vec<TaskStepOut>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifacts: Option<Vec<TaskArtifactOut>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub corrections: Option<Vec<TaskCorrectionOut>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<TaskUsageOut>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verification: Option<TaskVerificationOut>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accept: Option<AcceptanceOut>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub correction_used: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<JNum>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub external_run_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TasksDocOut<'a> {
    schema_version: u32,
    tasks: &'a [TaskOut],
}

fn is_js_ws(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_ws)
}

fn collapse_ws(s: &str) -> String {
    s.split(is_js_ws)
        .filter(|x| !x.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn clip_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// 与 `tasks.ts` 的 `clipTrace` 同形：先按 UTF-16 窗口（max*4）截，再按码点收口。
fn clip_trace(s: &str, max: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    if units.len() <= max {
        return s.to_string();
    }
    let cut = &units[..units.len().min(max.saturating_mul(4))];
    String::from_utf16_lossy(cut).chars().take(max).collect()
}

/// `tasks.ts` 的 `resumeOneLine`：控制符折空格、去 bidi/零宽/Tag、折空白并 trim。
fn resume_one_line(s: &str) -> String {
    let mut cleaned = String::new();
    for ch in s.chars() {
        let c = ch as u32;
        if c <= 0x1f || (0x7f..=0x9f).contains(&c) {
            cleaned.push(' ');
        } else if c == 0x00ad
            || c == 0x061c
            || c == 0x180e
            || (0x200b..=0x200f).contains(&c)
            || (0x202a..=0x202e).contains(&c)
            || (0x2060..=0x2064).contains(&c)
            || (0x2066..=0x206f).contains(&c)
            || c == 0xfeff
            || c == 0xe0001
            || (0xe0020..=0xe007f).contains(&c)
        {
            // drop
        } else {
            cleaned.push(ch);
        }
    }
    collapse_ws(&cleaned)
}

/// `artifactOneLine`：中文冒号两侧空白收掉，再走单行归一。
fn artifact_one_line(s: &str) -> String {
    let mut mid = String::new();
    let mut skip_ws = false;
    for ch in s.chars() {
        if ch == '：' {
            while mid.chars().next_back().map(is_js_ws).unwrap_or(false) {
                mid.pop();
            }
            mid.push('：');
            skip_ws = true;
        } else if skip_ws && is_js_ws(ch) {
            continue;
        } else {
            skip_ws = false;
            mid.push(ch);
        }
    }
    resume_one_line(&mid)
}

/// `traceBodyText`：CRLF→LF，去 NUL/控制符/bidi/零宽，保留换行。
fn trace_body_text(s: &str) -> String {
    let mut out = String::new();
    let mut iter = s.chars().peekable();
    while let Some(ch) = iter.next() {
        if ch == '\r' {
            if iter.peek() == Some(&'\n') {
                iter.next();
            }
            out.push('\n');
            continue;
        }
        let c = ch as u32;
        if c <= 0x08
            || c == 0x0b
            || c == 0x0c
            || (0x0e..=0x1f).contains(&c)
            || c == 0x7f
            || (0x202a..=0x202e).contains(&c)
            || (0x2066..=0x2069).contains(&c)
            || (0x200b..=0x200f).contains(&c)
            || c == 0xfeff
        {
            continue;
        }
        out.push(ch);
    }
    out
}

fn accept_name_ok(s: &str) -> bool {
    let mut it = s.chars();
    let Some(first) = it.next() else {
        return false;
    };
    if !first.is_ascii_alphanumeric() {
        return false;
    }
    it.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'))
}

fn id_shape(s: &str, prefix: u8) -> bool {
    let b = s.as_bytes();
    if b.len() < 2 || b.len() > 10 || b[0] != prefix {
        return false;
    }
    if !(b'1'..=b'9').contains(&b[1]) {
        return false;
    }
    b[2..].iter().all(u8::is_ascii_digit)
}

fn artifact_id_ok(s: &str) -> bool {
    id_shape(s, b'a')
}

fn correction_id_ok(s: &str) -> bool {
    id_shape(s, b'c')
}

fn id_num(s: &str) -> u64 {
    s[1..].parse::<u64>().unwrap_or(0)
}

fn str_of<'a>(o: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    o.get(key).and_then(Value::as_str)
}

fn one_of(o: &Map<String, Value>, key: &str, allowed: &[&str]) -> Option<String> {
    let s = str_of(o, key)?;
    if allowed.contains(&s) {
        Some(s.to_string())
    } else {
        None
    }
}

fn clean_acceptance(v: Option<&Value>) -> Option<AcceptanceOut> {
    let o = v?.as_object()?;
    match str_of(o, "kind")? {
        "any_tool" => Some(AcceptanceOut::AnyTool),
        "tool" | "artifact" => {
            let is_tool = str_of(o, "kind") == Some("tool");
            let raw = str_of(o, if is_tool { "tool" } else { "artifact" })?;
            let name = js_trim(raw);
            if name.is_empty() || utf16_len(name) > ACCEPT_NAME_MAX || !accept_name_ok(name) {
                return None;
            }
            if is_tool {
                Some(AcceptanceOut::Tool {
                    tool: name.to_string(),
                })
            } else {
                Some(AcceptanceOut::Artifact {
                    artifact: name.to_string(),
                })
            }
        }
        _ => None,
    }
}

fn clean_target(v: &Value) -> Option<ArtifactTargetOut> {
    let o = v.as_object()?;
    let kind = one_of(
        o,
        "kind",
        &["card", "todo", "ledger", "memory", "knowledge", "skill"],
    )?;
    let id = js_trim(str_of(o, "id")?);
    if id.is_empty() || utf16_len(id) > TASK_ARTIFACT_TARGET_ID_MAX || !accept_name_ok(id) {
        return None;
    }
    let mut out = ArtifactTargetOut {
        kind,
        id: id.to_string(),
        card: None,
    };
    if let Some(card_raw) = str_of(o, "card") {
        let card = js_trim(card_raw);
        if !card.is_empty()
            && card != id
            && utf16_len(card) <= TASK_ARTIFACT_TARGET_ID_MAX
            && accept_name_ok(card)
        {
            out.card = Some(card.to_string());
        }
    }
    Some(out)
}

fn tail_value(arr: &[Value], max: usize) -> &[Value] {
    if arr.len() > max {
        &arr[arr.len() - max..]
    } else {
        arr
    }
}

fn clean_tool_trace(v: &Value) -> Option<ToolTraceOut> {
    let o = v.as_object()?;
    let name_raw = str_of(o, "name")?;
    let name = js_trim(name_raw);
    if name.is_empty() {
        return None;
    }
    let ok = o.get("ok").and_then(Value::as_bool)?;
    let ms = o.get("ms").and_then(JNum::nonneg)?.round()?;
    let mut trace = ToolTraceOut {
        name: clip_trace(name, TOOL_TRACE_NAME_MAX),
        args_hint: str_of(o, "argsHint")
            .map(|s| clip_trace(s, TOOL_TRACE_HINT_MAX))
            .unwrap_or_default(),
        ok,
        ms,
        source: one_of(o, "source", &["builtin", "mcp"]),
        result_hint: None,
        result_body: None,
        result_truncated: None,
        risk: one_of(o, "risk", &["read", "write", "unknown"]),
        approval: one_of(o, "approval", &["auto", "always"]),
        decision: one_of(o, "decision", &["auto", "allowed", "denied"]),
        error: None,
    };
    if matches!(trace.source.as_deref(), Some("builtin" | "mcp")) {
        if let Some(raw) = str_of(o, "resultHint") {
            if !js_trim(raw).is_empty() {
                let hint = clip_trace(&artifact_one_line(raw), TOOL_TRACE_RESULT_MAX);
                if !hint.is_empty() {
                    trace.result_hint = Some(hint);
                }
            }
        }
    }
    if trace.source.as_deref() == Some("builtin") {
        if let Some(raw) = str_of(o, "resultBody") {
            if !js_trim(raw).is_empty() {
                let body_text = trace_body_text(raw);
                let body = clip_trace(&body_text, TOOL_TRACE_BODY_MAX);
                if !body.is_empty() {
                    trace.result_body = Some(body);
                    if o.get("resultTruncated").and_then(Value::as_bool) == Some(true)
                        || body_text.chars().count() > TOOL_TRACE_BODY_MAX
                    {
                        trace.result_truncated = Some(true);
                    }
                }
            }
        }
    }
    if let Some(raw) = str_of(o, "error") {
        let e = js_trim(raw);
        if !e.is_empty() {
            trace.error = Some(clip_trace(e, TOOL_TRACE_HINT_MAX));
        }
    }
    Some(trace)
}

fn clean_run_checkpoint(v: Option<&Value>) -> Option<TaskRunCheckpointOut> {
    let o = v?.as_object()?;
    let round = o.get("round").and_then(JNum::nonneg)?;
    if round.as_f64() < 1.0 {
        return None;
    }
    let at = o.get("at").and_then(JNum::nonneg)?;
    let mut pending: Vec<String> = Vec::new();
    if let Some(arr) = o.get("pending").and_then(Value::as_array) {
        for x in arr {
            let Some(s) = x.as_str() else { continue };
            let clean = clip_chars(s, TASK_RUN_CHECKPOINT_TEXT_MAX);
            if js_trim(&clean).is_empty() {
                continue;
            }
            pending.push(clean);
            if pending.len() >= TASK_RUN_CHECKPOINT_MAX {
                break;
            }
        }
    }
    if pending.is_empty() {
        return None;
    }
    let r = round.as_f64().floor().min(TASK_RUN_ROUNDS_MAX);
    let a = at.as_f64().floor();
    Some(TaskRunCheckpointOut {
        round: JNum::Int(r as i64),
        pending,
        at: JNum::from_f64(a).unwrap_or(JNum::Int(0)),
    })
}

fn clean_plan_step(v: &Value) -> Option<PlanStepOut> {
    let o = v.as_object()?;
    let n = o.get("n").and_then(JNum::nonneg)?;
    if n.as_f64().fract() != 0.0 || n.as_f64() < 1.0 {
        return None;
    }
    let title = clip_chars(js_trim(str_of(o, "title")?), PLAN_TITLE_MAX);
    let action_type = clip_chars(js_trim(str_of(o, "actionType")?), PLAN_ACTION_MAX);
    let status = one_of(o, "status", &["proposed", "done", "failed", "skipped"])?;
    if title.is_empty() || action_type.is_empty() {
        return None;
    }
    let error = match o.get("error") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            let t = js_trim(s);
            if t.is_empty() {
                return None;
            }
            Some(clip_chars(t, TRACE_TEXT_MAX))
        }
        Some(_) => return None,
    };
    let args_text = match o.get("argsText") {
        Some(Value::String(s)) => clip_chars(s, TRACE_TEXT_MAX),
        _ => String::new(),
    };
    Some(PlanStepOut {
        n: 1,
        title,
        action_type,
        args_text,
        status,
        error,
    })
}

fn sanitize_plan(v: Option<&Value>) -> Vec<PlanStepOut> {
    let Some(arr) = v.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out: Vec<PlanStepOut> = arr.iter().filter_map(clean_plan_step).collect();
    if out.len() > PLAN_MAX_STEPS {
        out = out[out.len() - PLAN_MAX_STEPS..].to_vec();
    }
    for (i, s) in out.iter_mut().enumerate() {
        s.n = i + 1;
    }
    out
}

fn clean_run(v: &Value) -> Option<TaskRunOut> {
    let o = v.as_object()?;
    let started_at = o.get("startedAt").and_then(JNum::nonneg)?;
    let status = one_of(o, "status", &["running", "done", "failed", "cancelled"])?;
    let conversation_id = str_of(o, "conversationId")
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let ended_at = o.get("endedAt").and_then(JNum::nonneg);
    let mut tools: Vec<ToolTraceOut> = Vec::new();
    if let Some(arr) = o.get("tools").and_then(Value::as_array) {
        for x in tail_value(arr, TOOL_TRACE_SCAN_MAX) {
            if let Some(one) = clean_tool_trace(x) {
                tools.push(one);
            }
        }
    }
    let tools = if tools.is_empty() {
        None
    } else if tools.len() > TASK_RUN_TOOLS_MAX {
        Some(tools[tools.len() - TASK_RUN_TOOLS_MAX..].to_vec())
    } else {
        Some(tools)
    };
    let plan = sanitize_plan(o.get("plan"));
    let rounds = o.get("rounds").and_then(JNum::nonneg).and_then(|r| {
        if r.as_f64() >= 1.0 {
            let v = r.as_f64().floor().min(TASK_RUN_ROUNDS_MAX);
            Some(JNum::Int(v as i64))
        } else {
            None
        }
    });
    let label = match o.get("label") {
        Some(Value::String(s)) => {
            let t = clip_chars(&collapse_ws(s), TASK_RUN_LABEL_MAX);
            if t.is_empty() {
                None
            } else {
                Some(t)
            }
        }
        _ => None,
    };
    let mut executed: Vec<String> = Vec::new();
    if let Some(arr) = o.get("executedCalls").and_then(Value::as_array) {
        for x in tail_value(arr, TOOL_TRACE_SCAN_MAX) {
            let Some(s) = x.as_str() else { continue };
            let key = js_trim(s);
            if key.is_empty() || utf16_len(key) > TASK_RUN_EXECUTED_KEY_MAX {
                continue;
            }
            if executed.iter().any(|k| k == key) {
                continue;
            }
            executed.push(key.to_string());
        }
    }
    let executed_calls = if executed.is_empty() {
        None
    } else if executed.len() > TASK_RUN_EXECUTED_MAX {
        Some(executed[executed.len() - TASK_RUN_EXECUTED_MAX..].to_vec())
    } else {
        Some(executed)
    };
    let mut ok_tools: Vec<String> = Vec::new();
    if let Some(arr) = o.get("okTools").and_then(Value::as_array) {
        for x in tail_value(arr, TOOL_TRACE_SCAN_MAX) {
            let Some(s) = x.as_str() else { continue };
            let name = js_trim(s);
            if !name.is_empty() && utf16_len(name) <= TOOL_TRACE_NAME_MAX && accept_name_ok(name) {
                ok_tools.push(name.to_string());
            }
        }
    }
    let mut seen: HashSet<String> = HashSet::new();
    let mut deduped: Vec<String> = Vec::new();
    for name in ok_tools {
        if seen.insert(name.clone()) {
            deduped.push(name);
        }
    }
    let ok_vec = if deduped.is_empty() {
        None
    } else if deduped.len() > TASK_RUN_OK_TOOLS_MAX {
        Some(deduped[deduped.len() - TASK_RUN_OK_TOOLS_MAX..].to_vec())
    } else {
        Some(deduped)
    };
    let checkpoint = clean_run_checkpoint(o.get("checkpoint"));
    Some(TaskRunOut {
        conversation_id,
        started_at,
        ended_at,
        status,
        tools,
        ok_tools: ok_vec,
        plan: if plan.is_empty() { None } else { Some(plan) },
        rounds,
        executed_calls,
        label,
        checkpoint,
    })
}

fn clean_task_plan(v: Option<&Value>) -> Option<Vec<TaskStepOut>> {
    let arr = v?.as_array()?;
    let mut steps: Vec<TaskStepOut> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for x in arr.iter().take(TASK_PLAN_STEPS_MAX) {
        let Some(o) = x.as_object() else { continue };
        let Some(raw_title) = str_of(o, "title") else {
            continue;
        };
        let title = clip_chars(js_trim(raw_title), TASK_PLAN_TITLE_MAX);
        if title.is_empty() || !seen.insert(title.clone()) {
            continue;
        }
        let status =
            one_of(o, "status", &["todo", "doing", "done"]).unwrap_or_else(|| "todo".to_string());
        steps.push(TaskStepOut {
            id: format!("s{}", steps.len() + 1),
            title,
            status,
        });
    }
    if steps.is_empty() {
        None
    } else {
        Some(steps)
    }
}

fn clean_artifacts(v: Option<&Value>) -> Option<Vec<TaskArtifactOut>> {
    let arr = v?.as_array()?;
    let raw = tail_value(arr, TASK_ARTIFACTS_MAX);
    let mut used: HashSet<String> = HashSet::new();
    let mut max_n: u64 = 0;
    for x in raw {
        let Some(o) = x.as_object() else { continue };
        let Some(id) = str_of(o, "id") else { continue };
        if !artifact_id_ok(id) || used.contains(id) {
            continue;
        }
        used.insert(id.to_string());
        max_n = max_n.max(id_num(id));
    }
    let mut out: Vec<TaskArtifactOut> = Vec::new();
    let mut claimed: Vec<Option<String>> = Vec::new();
    for x in raw {
        let Some(o) = x.as_object() else { continue };
        let (Some(kind_raw), Some(label_raw)) = (str_of(o, "kind"), str_of(o, "label")) else {
            continue;
        };
        let kind = clip_chars(js_trim(kind_raw), TASK_ARTIFACT_KIND_MAX);
        let label = clip_chars(&artifact_one_line(label_raw), TASK_ARTIFACT_LABEL_MAX);
        let Some(at) = o.get("at").and_then(JNum::nonneg) else {
            continue;
        };
        if kind.is_empty() || label.is_empty() {
            continue;
        }
        let mut id = match str_of(o, "id") {
            Some(s) if artifact_id_ok(s) && !out.iter().any(|a| a.id == s) => s.to_string(),
            _ => String::new(),
        };
        if id.is_empty() {
            loop {
                max_n += 1;
                let cand = format!("a{max_n}");
                if !used.contains(&cand) {
                    id = cand;
                    used.insert(id.clone());
                    break;
                }
            }
        }
        let mut item = TaskArtifactOut {
            id,
            kind,
            label,
            at,
            via: None,
            tool: None,
            run_started_at: None,
            target: None,
            revises: None,
        };
        if let Some(via) = str_of(o, "via") {
            if via == "act" || via == "tool" {
                item.via = Some(via.to_string());
            }
        }
        if let Some(tool_raw) = str_of(o, "tool") {
            let tool = clip_chars(&artifact_one_line(tool_raw), TASK_ARTIFACT_TOOL_MAX);
            if !tool.is_empty() {
                item.tool = Some(tool);
            }
        }
        if let Some(rs) = o.get("runStartedAt").and_then(JNum::nonneg) {
            if rs.as_f64() > 0.0 {
                item.run_started_at = Some(rs);
            }
        }
        if let Some(t) = o.get("target").and_then(clean_target) {
            item.target = Some(t);
        }
        claimed.push(str_of(o, "revises").map(str::to_string));
        out.push(item);
    }
    let by_id: HashMap<String, usize> = out
        .iter()
        .enumerate()
        .map(|(i, a)| (a.id.clone(), i))
        .collect();
    for i in 0..out.len() {
        let Some(prev_id) = claimed.get(i).and_then(|x| x.as_deref()) else {
            continue;
        };
        let Some(&prev_idx) = by_id.get(prev_id) else {
            continue;
        };
        if prev_idx >= i {
            continue;
        }
        let same = match (&out[i].target, &out[prev_idx].target) {
            (Some(a), Some(b)) => a.kind == b.kind && a.id == b.id,
            _ => false,
        };
        if same {
            out[i].revises = Some(prev_id.to_string());
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn clean_corrections(
    v: Option<&Value>,
    artifact_ids: &HashSet<String>,
) -> Option<Vec<TaskCorrectionOut>> {
    let arr = v?.as_array()?;
    let raw = tail_value(arr, TASK_CORRECTIONS_MAX);
    let mut used: HashSet<String> = HashSet::new();
    let mut max_n: u64 = 0;
    for x in raw {
        let Some(o) = x.as_object() else { continue };
        let Some(id) = str_of(o, "id") else { continue };
        if !correction_id_ok(id) || used.contains(id) {
            continue;
        }
        used.insert(id.to_string());
        max_n = max_n.max(id_num(id));
    }
    let mut out: Vec<TaskCorrectionOut> = Vec::new();
    for x in raw {
        let Some(o) = x.as_object() else { continue };
        let (Some(artifact_id), Some(text_raw)) = (str_of(o, "artifactId"), str_of(o, "text"))
        else {
            continue;
        };
        if !artifact_ids.contains(artifact_id) {
            continue;
        }
        let text = clip_chars(&artifact_one_line(text_raw), TASK_CORRECTION_TEXT_MAX);
        let Some(at) = o.get("at").and_then(JNum::nonneg) else {
            continue;
        };
        if text.is_empty() {
            continue;
        }
        let mut id = match str_of(o, "id") {
            Some(s) if correction_id_ok(s) && !out.iter().any(|c| c.id == s) => s.to_string(),
            _ => String::new(),
        };
        if id.is_empty() {
            loop {
                max_n += 1;
                let cand = format!("c{max_n}");
                if !used.contains(&cand) {
                    id = cand;
                    used.insert(id.clone());
                    break;
                }
            }
        }
        out.push(TaskCorrectionOut {
            id,
            artifact_id: artifact_id.to_string(),
            text,
            at,
        });
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn clean_task_usage(v: Option<&Value>) -> Option<TaskUsageOut> {
    let o = v?.as_object()?;
    let total = o.get("totalTokens")?.as_f64()?;
    if !total.is_finite() || total.fract() != 0.0 || !(0.0..=MAX_SAFE_INTEGER).contains(&total) {
        return None;
    }
    Some(TaskUsageOut {
        total_tokens: JNum::Int(total as i64),
    })
}

fn clean_verification(v: Option<&Value>) -> Option<TaskVerificationOut> {
    let o = v?.as_object()?;
    let ok = o.get("ok").and_then(Value::as_bool)?;
    let at = o.get("at").and_then(JNum::nonneg)?;
    let reason = match str_of(o, "reason") {
        Some(s) if !js_trim(s).is_empty() => {
            Some(clip_chars(&artifact_one_line(s), TASK_ARTIFACT_LABEL_MAX))
        }
        _ => None,
    };
    Some(TaskVerificationOut { ok, reason, at })
}

fn clean_task(v: &Value) -> Option<TaskOut> {
    let o = v.as_object()?;
    let id = str_of(o, "id")
        .map(js_trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)?;
    let goal_raw = str_of(o, "goal")?;
    let goal = clip_chars(js_trim(goal_raw), TASK_GOAL_MAX);
    if goal.is_empty() {
        return None;
    }
    let created_at = o.get("createdAt").and_then(JNum::nonneg)?;
    let status = one_of(o, "status", &["running", "done", "failed", "cancelled"])?;
    let updated_at = o
        .get("updatedAt")
        .and_then(JNum::nonneg)
        .unwrap_or(created_at);
    let conversation_id = str_of(o, "conversationId")
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let mut runs: Vec<TaskRunOut> = Vec::new();
    if let Some(arr) = o.get("runs").and_then(Value::as_array) {
        for r in arr {
            if let Some(one) = clean_run(r) {
                runs.push(one);
            }
        }
    }
    let runs = if runs.len() > TASK_RUNS_MAX {
        runs[runs.len() - TASK_RUNS_MAX..].to_vec()
    } else {
        runs
    };
    let plan = clean_task_plan(o.get("plan"));
    let artifacts = clean_artifacts(o.get("artifacts"));
    let artifact_ids: HashSet<String> = artifacts
        .as_ref()
        .map(|list| list.iter().map(|a| a.id.clone()).collect())
        .unwrap_or_default();
    let corrections = clean_corrections(o.get("corrections"), &artifact_ids);
    let usage = clean_task_usage(o.get("usage"));
    let verification = clean_verification(o.get("verification"));
    let accept = clean_acceptance(o.get("accept"));
    let correction_used = if o.get("correctionUsed").and_then(Value::as_bool) == Some(true) {
        Some(true)
    } else {
        None
    };
    let owner = str_of(o, "owner")
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let revision = o.get("revision").and_then(JNum::any);
    let external_run_id = str_of(o, "externalRunId")
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Some(TaskOut {
        id,
        goal,
        created_at,
        updated_at,
        status,
        conversation_id,
        runs,
        plan,
        artifacts,
        corrections,
        usage,
        verification,
        accept,
        correction_used,
        owner,
        revision,
        external_run_id,
    })
}

/// F-53：清洗整份任务数组（与 `parseTasksDoc` / `serializeTasks` 同口径）：
/// 坏任务逐条丢弃 → 按 `updatedAt` 降序、`createdAt` 降序稳定排序 → 封顶 50 条。
pub fn normalize_tasks(tasks: &[Value]) -> Vec<TaskOut> {
    let mut out: Vec<TaskOut> = tasks.iter().filter_map(clean_task).collect();
    out.sort_by(|a, b| {
        let by_updated = b
            .updated_at
            .as_f64()
            .partial_cmp(&a.updated_at.as_f64())
            .unwrap_or(std::cmp::Ordering::Equal);
        if by_updated != std::cmp::Ordering::Equal {
            return by_updated;
        }
        b.created_at
            .as_f64()
            .partial_cmp(&a.created_at.as_f64())
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    if out.len() > TASKS_MAX {
        out.truncate(TASKS_MAX);
    }
    out
}

pub fn serialize_tasks(tasks: &[TaskOut]) -> String {
    serde_json::to_string(&TasksDocOut {
        schema_version: 1,
        tasks,
    })
    .unwrap_or_else(|_| r#"{"schemaVersion":1,"tasks":[]}"#.to_string())
}

/// F-53：桌面端任务账本写路径 —— 清洗/排序/封顶 + 原子落盘，返回权威任务数组。
#[tauri::command]
pub fn tasks_save(app: AppHandle, tasks: Vec<Value>) -> Result<Vec<TaskOut>, String> {
    let out = normalize_tasks(&tasks);
    write_doc_raw(&app, TASKS_DOC_KEY, &serialize_tasks(&out))?;
    Ok(out)
}

#[cfg(test)]
#[path = "tasks_tests.rs"]
mod tests;
