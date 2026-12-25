//! F-42：串行任务队列的 Rust 写路径（判据④「本地 JS 写路径下沉 Rust」第五刀）。
//!
//! `modulo.taskqueue.v1` 只由这里写：`taskqueue_enqueue` / `taskqueue_remove` /
//! `taskqueue_take_next` 三条命令在 Rust 里做与 `src/vue/taskQueue.ts` 同口径的清洗 /
//! 文本截断（4000 码点）/ 上限 5 / id 生成 / `cleanAcceptance` 收窄并原子落盘。
//! `paused` / `manualPaused` **不落盘**（与 TS 同一条边界，刷新 / 重启一律 paused）。
//!
//! **边界**：Rust 校验的是队列文档语义，不替代队列调度与审批；通用 `write_doc` 仍保留；
//! 桌面端队列写入经这组命令，web 端仍走 localStorage 的 JS 实现。不得宣称「绕过 UI 无效」
//! 或判据④完整成立。

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;

use crate::storage::{read_doc_raw, write_doc_raw};

pub const TASK_QUEUE_DOC_KEY: &str = "modulo.taskqueue.v1";
pub const TASK_QUEUE_MAX: usize = 5;
pub const TASK_QUEUE_TEXT_MAX: usize = 4000;
pub const ACCEPT_NAME_MAX: usize = 64;

static SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TaskAcceptance {
    AnyTool,
    Tool { tool: String },
    Artifact { artifact: String },
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedTask {
    pub id: String,
    pub goal: String,
    pub provider_id: String,
    pub thinking: String,
    pub created_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accept: Option<TaskAcceptance>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskQueueDocOut<'a> {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    items: &'a [QueuedTask],
}

#[derive(Debug, Serialize)]
pub struct TaskQueueResult {
    pub items: Vec<QueuedTask>,
    pub accepted: bool,
}

#[derive(Debug, Serialize)]
pub struct TaskQueueTakeResult {
    pub item: Option<QueuedTask>,
    pub items: Vec<QueuedTask>,
}

/// 截断空白后按码点封顶 4000（与 TS `cutQueueText` 同口径）。
pub fn cut_queue_text(s: &str) -> String {
    s.trim().chars().take(TASK_QUEUE_TEXT_MAX).collect()
}

fn safe_name(s: &str) -> bool {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'))
}

/// 与 TS `cleanAcceptance` 同口径：坏形状 / 非法名一律丢成 None。
pub fn clean_acceptance(v: &Value) -> Option<TaskAcceptance> {
    let o = v.as_object()?;
    let kind = o.get("kind")?.as_str()?;
    if kind == "any_tool" {
        return Some(TaskAcceptance::AnyTool);
    }
    if kind != "tool" && kind != "artifact" {
        return None;
    }
    let raw = o.get(if kind == "tool" { "tool" } else { "artifact" })?;
    let raw = raw.as_str()?.trim();
    if raw.len() > ACCEPT_NAME_MAX || !safe_name(raw) {
        return None;
    }
    Some(if kind == "tool" {
        TaskAcceptance::Tool {
            tool: raw.to_string(),
        }
    } else {
        TaskAcceptance::Artifact {
            artifact: raw.to_string(),
        }
    })
}

fn clean_item(v: &Value) -> Option<QueuedTask> {
    let o = v.as_object()?;
    let id = o.get("id")?.as_str()?;
    let goal_raw = o.get("goal")?.as_str()?;
    let provider_id = o.get("providerId")?.as_str()?;
    let thinking = o.get("thinking")?.as_str()?;
    let created_raw = o.get("createdAt")?.as_f64()?;
    if !created_raw.is_finite() || created_raw < 0.0 {
        return None;
    }
    let goal = cut_queue_text(goal_raw);
    if id.trim().is_empty() || goal.is_empty() {
        return None;
    }
    let accept = o.get("accept").and_then(clean_acceptance);
    Some(QueuedTask {
        id: id.to_string(),
        goal,
        provider_id: provider_id.to_string(),
        thinking: thinking.to_string(),
        created_at: created_raw.floor() as i64,
        accept,
    })
}

/// 盘上文档清洗：schemaVersion=1 / items 数组 / 坏条目逐条丢 / id 去重 / 上限 5。
pub fn parse_queue_doc(raw: Option<&str>) -> Vec<QueuedTask> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    let Ok(doc) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let Some(o) = doc.as_object() else {
        return Vec::new();
    };
    if o.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        return Vec::new();
    }
    let Some(rows) = o.get("items").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for row in rows {
        if let Some(item) = clean_item(row) {
            if out.iter().any(|x: &QueuedTask| x.id == item.id) {
                continue;
            }
            out.push(item);
        }
        if out.len() >= TASK_QUEUE_MAX {
            break;
        }
    }
    out
}

pub fn serialize_queue_doc(items: &[QueuedTask]) -> String {
    let doc = TaskQueueDocOut {
        schema_version: 1,
        items: &items[..items.len().min(TASK_QUEUE_MAX)],
    };
    serde_json::to_string(&doc).unwrap_or_else(|_| r#"{"schemaVersion":1,"items":[]}"#.to_string())
}

fn base36(mut n: u64) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".to_string();
    }
    let mut buf = Vec::new();
    while n > 0 {
        buf.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    buf.reverse();
    String::from_utf8(buf).unwrap_or_else(|_| "0".to_string())
}

fn next_id(taken: &[QueuedTask]) -> String {
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let base = format!("q{}{}", base36(now_ms), base36(seq % 1296));
    if !taken.iter().any(|x| x.id == base) {
        return base;
    }
    let mut n = 1u64;
    loop {
        let id = format!("{base}-{n}");
        if !taken.iter().any(|x| x.id == id) {
            return id;
        }
        n += 1;
    }
}

/// 入队纯变换：空文 / 满员 / 空 id ⇒ None（调用方不写盘、返回 accepted=false）。
pub fn enqueue_task(
    items: &[QueuedTask],
    goal: &str,
    provider_id: &str,
    thinking: &str,
    accept: Option<&Value>,
    id: &str,
    at_ms: u64,
) -> Option<Vec<QueuedTask>> {
    let goal = cut_queue_text(goal);
    if goal.is_empty() || items.len() >= TASK_QUEUE_MAX || id.trim().is_empty() {
        return None;
    }
    let accept = accept.and_then(clean_acceptance);
    let mut next = items.to_vec();
    next.push(QueuedTask {
        id: id.to_string(),
        goal,
        provider_id: provider_id.to_string(),
        thinking: thinking.to_string(),
        created_at: (at_ms / 1000) as i64,
        accept,
    });
    Some(next)
}

pub fn remove_item(items: &[QueuedTask], id: &str) -> Option<Vec<QueuedTask>> {
    if !items.iter().any(|x| x.id == id) {
        return None;
    }
    Some(items.iter().filter(|x| x.id != id).cloned().collect())
}

pub fn take_next(items: &[QueuedTask]) -> Option<(QueuedTask, Vec<QueuedTask>)> {
    let (head, rest) = items.split_first()?;
    Some((head.clone(), rest.to_vec()))
}

fn load(app: &AppHandle) -> Result<Vec<QueuedTask>, String> {
    let raw = read_doc_raw(app, TASK_QUEUE_DOC_KEY)?;
    Ok(parse_queue_doc(raw.as_deref()))
}

fn save(app: &AppHandle, items: &[QueuedTask]) -> Result<(), String> {
    write_doc_raw(app, TASK_QUEUE_DOC_KEY, &serialize_queue_doc(items))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
pub fn taskqueue_enqueue(
    app: AppHandle,
    goal: String,
    provider_id: String,
    thinking: String,
    accept: Option<Value>,
) -> Result<TaskQueueResult, String> {
    let items = load(&app)?;
    let id = next_id(&items);
    match enqueue_task(
        &items,
        &goal,
        &provider_id,
        &thinking,
        accept.as_ref(),
        &id,
        now_ms(),
    ) {
        Some(next) => {
            save(&app, &next)?;
            Ok(TaskQueueResult {
                items: next,
                accepted: true,
            })
        }
        None => Ok(TaskQueueResult {
            items,
            accepted: false,
        }),
    }
}

#[tauri::command]
pub fn taskqueue_remove(app: AppHandle, id: String) -> Result<TaskQueueResult, String> {
    let items = load(&app)?;
    match remove_item(&items, &id) {
        Some(next) => {
            save(&app, &next)?;
            Ok(TaskQueueResult {
                items: next,
                accepted: true,
            })
        }
        None => Ok(TaskQueueResult {
            items,
            accepted: false,
        }),
    }
}

#[tauri::command]
pub fn taskqueue_take_next(app: AppHandle) -> Result<TaskQueueTakeResult, String> {
    let items = load(&app)?;
    match take_next(&items) {
        Some((item, rest)) => {
            save(&app, &rest)?;
            Ok(TaskQueueTakeResult {
                item: Some(item),
                items: rest,
            })
        }
        None => Ok(TaskQueueTakeResult { item: None, items }),
    }
}

#[cfg(test)]
#[path = "taskqueue_tests.rs"]
mod tests;
