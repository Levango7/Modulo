//! F-36：AI 记忆域的 Rust 写路径（判据④「本地 JS 写路径下沉 Rust」第一刀）。
//!
//! 盘上文档只由这里读写：`memory_add` / `memory_edit` / `memory_remove` / `memory_replace`
//! 四个命令在 Rust 里做**同一套校验**（空 / 超长 / 去重 / 条数上限 / 来源枚举）并原子落盘；
//! 前端只保留一份镜像 ref。返回形状 `{entries, rejected}` 与 `aiMemory.ts` 的纯层逐字同口径
//! （拒收理由也是同一句人话），所以 UI 不需要两套文案。
//!
//! **边界**：Rust 校验的是文档语义与上限，不是「谁有权写」——应用内审批仍在 UI 层，
//! 通用 `write_doc` 也仍存在（备份/恢复/迁移用）；桌面端记忆写入经这组命令，web 端仍走
//! localStorage 的 JS 实现。不得宣称「绕过 UI 无效」或判据④完整成立。

use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{Number, Value};
use tauri::AppHandle;

use crate::storage::{read_doc_raw, write_doc_raw};

pub const MEMORY_DOC_KEY: &str = "modulo.memory.v1";
pub const MEMORY_MAX: usize = 40;
pub const MEMORY_TEXT_MAX: usize = 200;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct MemoryEntry {
    pub id: String,
    pub text: String,
    pub at: Number,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryResult {
    pub entries: Vec<MemoryEntry>,
    pub rejected: Vec<String>,
}

#[derive(Serialize)]
struct MemoryDoc<'a> {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    entries: &'a [MemoryEntry],
}

fn is_source(s: &str) -> bool {
    s == "agent" || s == "manual"
}

fn clean_entry(v: &Value, taken: &mut HashSet<String>) -> Option<MemoryEntry> {
    let o = v.as_object()?;
    let id = o.get("id")?.as_str()?;
    if id.is_empty() || taken.contains(id) {
        return None;
    }
    let raw_text = o.get("text")?.as_str()?;
    let text = raw_text.trim();
    if text.is_empty() {
        return None;
    }
    let text: String = text.chars().take(MEMORY_TEXT_MAX).collect();
    let at = match o.get("at") {
        Some(Value::Number(n)) if n.as_f64().is_some_and(f64::is_finite) => n.clone(),
        _ => Number::from(0),
    };
    let source = o
        .get("source")
        .and_then(Value::as_str)
        .filter(|s| is_source(s))
        .map(str::to_string);
    taken.insert(id.to_string());
    Some(MemoryEntry {
        id: id.to_string(),
        text,
        at,
        source,
    })
}

fn clean_entries(list: &[Value]) -> Vec<MemoryEntry> {
    let mut taken = HashSet::new();
    let mut out = Vec::new();
    for v in list {
        if let Some(e) = clean_entry(v, &mut taken) {
            out.push(e);
        }
        if out.len() >= MEMORY_MAX {
            break;
        }
    }
    out
}

/// 盘上的文档不可信：逐条清洗，坏条目丢弃（与 `parseMemoryDoc` 同口径）。
pub fn parse_memory_doc(raw: Option<&str>) -> Vec<MemoryEntry> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    match v.get("entries").and_then(Value::as_array) {
        Some(list) => clean_entries(list),
        None => Vec::new(),
    }
}

pub fn serialize_memory_doc(entries: &[MemoryEntry]) -> String {
    let doc = MemoryDoc {
        schema_version: 1,
        entries: &entries[..entries.len().min(MEMORY_MAX)],
    };
    serde_json::to_string(&doc)
        .unwrap_or_else(|_| r#"{"schemaVersion":1,"entries":[]}"#.to_string())
}

/// 去重用的规范化：折叠空白，不折叠大小写（与 `memoryKey` 同口径）。
fn memory_key(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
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

fn new_memory_id(now_ms: u64, taken: &[MemoryEntry]) -> String {
    let base = format!("m{}", base36(now_ms));
    if !taken.iter().any(|e| e.id == base) {
        return base;
    }
    let mut n = 1u64;
    loop {
        let id = format!("{base}-{n}");
        if !taken.iter().any(|e| e.id == id) {
            return id;
        }
        n += 1;
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

/// 记一条：空 / 超长拒收、同句去重、条数上限；成功后由调用方落盘。
pub fn add_memory(
    entries: &[MemoryEntry],
    text: &str,
    now_ms: u64,
    source: Option<&str>,
) -> MemoryResult {
    let kept = entries.to_vec();
    let t = text.trim();
    if t.is_empty() {
        return MemoryResult {
            entries: kept,
            rejected: vec!["要记的事是空的".to_string()],
        };
    }
    if t.encode_utf16().count() > MEMORY_TEXT_MAX {
        return MemoryResult {
            entries: kept,
            rejected: vec![format!(
                "这一条太长（上限 {MEMORY_TEXT_MAX} 字）—— 超长不截断，请你精简后再说一次"
            )],
        };
    }
    let key = memory_key(t);
    if kept.iter().any(|e| memory_key(&e.text) == key) {
        return MemoryResult {
            entries: kept,
            rejected: vec!["这条已经记过了".to_string()],
        };
    }
    if kept.len() >= MEMORY_MAX {
        return MemoryResult {
            entries: kept,
            rejected: vec![format!(
                "最多记 {MEMORY_MAX} 条 —— 先去设置里删掉几条旧记忆"
            )],
        };
    }
    let id = new_memory_id(now_ms, &kept);
    let mut out = kept;
    out.push(MemoryEntry {
        id,
        text: t.to_string(),
        at: Number::from((now_ms / 1000) as i64),
        source: source.filter(|s| is_source(s)).map(str::to_string),
    });
    MemoryResult {
        entries: out,
        rejected: Vec::new(),
    }
}

/// F-26：改一条已有记忆；id / at / source 原样保留，闸门与新增一致。
pub fn edit_memory(entries: &[MemoryEntry], id: &str, text: &str) -> MemoryResult {
    let mut kept = entries.to_vec();
    let Some(idx) = kept.iter().position(|e| e.id == id) else {
        return MemoryResult {
            entries: kept,
            rejected: vec!["这条记忆已经不在了（可能刚被删）".to_string()],
        };
    };
    let t = text.trim();
    if t.is_empty() {
        return MemoryResult {
            entries: kept,
            rejected: vec!["要记的事是空的".to_string()],
        };
    }
    if t.encode_utf16().count() > MEMORY_TEXT_MAX {
        return MemoryResult {
            entries: kept,
            rejected: vec![format!(
                "这一条太长（上限 {MEMORY_TEXT_MAX} 字）—— 超长不截断，请你精简后再说一次"
            )],
        };
    }
    let key = memory_key(t);
    if kept
        .iter()
        .enumerate()
        .any(|(i, e)| i != idx && memory_key(&e.text) == key)
    {
        return MemoryResult {
            entries: kept,
            rejected: vec!["这条已经记过了".to_string()],
        };
    }
    kept[idx].text = t.to_string();
    MemoryResult {
        entries: kept,
        rejected: Vec::new(),
    }
}

pub fn remove_memory(entries: &[MemoryEntry], id: &str) -> MemoryResult {
    MemoryResult {
        entries: entries.iter().filter(|e| e.id != id).cloned().collect(),
        rejected: Vec::new(),
    }
}

/// F-28：整份替换（撤销 / 重做回填）；清洗走 serialize→parse 同一口径（坏条目丢弃）。
pub fn replace_memory(values: &[Value]) -> MemoryResult {
    MemoryResult {
        entries: clean_entries(values),
        rejected: Vec::new(),
    }
}

fn read_entries(app: &AppHandle) -> Result<Vec<MemoryEntry>, String> {
    let raw = read_doc_raw(app, MEMORY_DOC_KEY)?;
    Ok(parse_memory_doc(raw.as_deref()))
}

fn commit(app: &AppHandle, entries: &[MemoryEntry]) -> Result<(), String> {
    write_doc_raw(app, MEMORY_DOC_KEY, &serialize_memory_doc(entries))
}

fn finish(app: &AppHandle, res: MemoryResult) -> Result<MemoryResult, String> {
    if res.rejected.is_empty() {
        commit(app, &res.entries)?;
    }
    Ok(res)
}

#[tauri::command]
pub fn memory_add(
    app: AppHandle,
    text: String,
    source: Option<String>,
) -> Result<MemoryResult, String> {
    let entries = read_entries(&app)?;
    finish(
        &app,
        add_memory(&entries, &text, now_ms(), source.as_deref()),
    )
}

#[tauri::command]
pub fn memory_edit(app: AppHandle, id: String, text: String) -> Result<MemoryResult, String> {
    let entries = read_entries(&app)?;
    finish(&app, edit_memory(&entries, &id, &text))
}

#[tauri::command]
pub fn memory_remove(app: AppHandle, id: String) -> Result<MemoryResult, String> {
    let entries = read_entries(&app)?;
    finish(&app, remove_memory(&entries, &id))
}

#[tauri::command]
pub fn memory_replace(app: AppHandle, entries: Vec<Value>) -> Result<MemoryResult, String> {
    finish(&app, replace_memory(&entries))
}

#[cfg(test)]
#[path = "memory_tests.rs"]
mod tests;
