//! F-37：资料域（`modulo.knowledge.v1`）的 Rust 写路径。
//!
//! 校验与 `knowledge.ts` 纯层同口径：12 份上限、名字 200 码点、正文 20000 码点（超长截断并
//! 记 `truncated`）、CRLF 归一、NUL / 非 UTF-8 拒收、同名拒收、id `k<now base36><idx>` 撞号
//! 让位；命令返回 `{docs, rejected}`，拒收理由与界面既有文案逐字一致。
//!
//! **边界**：只是把文档语义与落盘搬到 Rust，不是同意边界（审批仍在 UI）；web 端仍走本地
//! JS 实现；通用 `write_doc` 仍保留给备份 / 恢复 / 其它域。

use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Number, Value};
use tauri::AppHandle;

use crate::storage::{read_doc_raw, write_doc_raw};

pub const KNOWLEDGE_DOC_KEY: &str = "modulo.knowledge.v1";
pub const KNOWLEDGE_MAX_DOCS: usize = 12;
pub const KNOWLEDGE_CHARS_MAX: usize = 20_000;
pub const KNOWLEDGE_NAME_MAX: usize = 200;
pub const KNOWLEDGE_FFMD_RATIO_MAX: f64 = 0.005;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeDoc {
    pub id: String,
    pub name: String,
    pub text: String,
    pub chars: usize,
    pub added_at: Number,
    pub truncated: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct PickedDoc {
    pub name: String,
    pub text: String,
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct KnowledgeResult {
    pub docs: Vec<KnowledgeDoc>,
    pub rejected: Vec<String>,
}

#[derive(Serialize)]
struct KnowledgeOut<'a> {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    docs: &'a [KnowledgeDoc],
}

fn point_count(s: &str) -> usize {
    s.chars().count()
}

fn cut_points(s: &str, max: usize) -> (String, bool) {
    let mut it = s.chars();
    let text: String = it.by_ref().take(max).collect();
    let truncated = it.next().is_some();
    (text, truncated)
}

fn replacement_ratio(s: &str) -> f64 {
    let mut bad = 0usize;
    let mut total = 0usize;
    for c in s.chars() {
        if c == '\u{FFFD}' {
            bad += 1;
        }
        total += 1;
    }
    if total == 0 {
        0.0
    } else {
        bad as f64 / total as f64
    }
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

fn new_doc_id(now_ms: u64, idx: usize, taken: &[KnowledgeDoc]) -> String {
    let base = format!("k{}{}", base36(now_ms), idx);
    if !taken.iter().any(|d| d.id == base) {
        return base;
    }
    let mut n = 1u64;
    loop {
        let id = format!("{base}-{n}");
        if !taken.iter().any(|d| d.id == id) {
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

fn clean_one(v: &Value, taken: &mut HashSet<String>) -> Option<KnowledgeDoc> {
    let o = v.as_object()?;
    let id = o.get("id")?.as_str()?;
    if id.is_empty() || taken.contains(id) {
        return None;
    }
    let name_raw = o.get("name")?.as_str()?;
    if name_raw.trim().is_empty() {
        return None;
    }
    let text_raw = o.get("text")?.as_str()?;
    taken.insert(id.to_string());
    let name = cut_points(name_raw.trim(), KNOWLEDGE_NAME_MAX).0;
    let (body, body_truncated) = cut_points(text_raw, KNOWLEDGE_CHARS_MAX);
    let chars = point_count(&body);
    let added_at = match o.get("addedAt") {
        Some(Value::Number(n)) if n.as_f64().is_some_and(f64::is_finite) => n.clone(),
        _ => Number::from(0),
    };
    let truncated = o.get("truncated") == Some(&Value::Bool(true)) || body_truncated;
    Some(KnowledgeDoc {
        id: id.to_string(),
        name,
        text: body,
        chars,
        added_at,
        truncated,
    })
}

fn clean_docs(list: &[Value]) -> Vec<KnowledgeDoc> {
    let mut taken = HashSet::new();
    let mut out = Vec::new();
    for v in list {
        if let Some(d) = clean_one(v, &mut taken) {
            out.push(d);
        }
        if out.len() >= KNOWLEDGE_MAX_DOCS {
            break;
        }
    }
    out
}

pub fn parse_knowledge(raw: Option<&str>) -> Vec<KnowledgeDoc> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    match v.get("docs").and_then(Value::as_array) {
        Some(list) => clean_docs(list),
        None => Vec::new(),
    }
}

pub fn serialize_knowledge(docs: &[KnowledgeDoc]) -> String {
    let out = KnowledgeOut {
        schema_version: 1,
        docs: &docs[..docs.len().min(KNOWLEDGE_MAX_DOCS)],
    };
    serde_json::to_string(&out).unwrap_or_else(|_| r#"{"schemaVersion":1,"docs":[]}"#.to_string())
}

/// 入库闸门（与 `addDocs` 同口径）；`picked` 的下标参与 id 生成（与 TS `entries()` 一致）。
pub fn add_docs(existing: &[KnowledgeDoc], picked: &[PickedDoc], now_ms: u64) -> KnowledgeResult {
    let mut out = existing.to_vec();
    let mut rejected = Vec::new();
    for (i, p) in picked.iter().enumerate() {
        let name = p.name.trim();
        if name.is_empty() {
            rejected.push("有一份没有文件名，先没入库".to_string());
            continue;
        }
        if out.iter().any(|d| d.name == name) {
            rejected.push(format!("「{name}」已经在资料里了"));
            continue;
        }
        if out.len() >= KNOWLEDGE_MAX_DOCS {
            rejected.push(format!(
                "最多 {KNOWLEDGE_MAX_DOCS} 份资料，「{name}」先没入库"
            ));
            continue;
        }
        let body = p.text.replace("\r\n", "\n");
        if body.trim().is_empty() {
            rejected.push(format!("「{name}」是空的，没有可入库的内容"));
            continue;
        }
        if body.contains('\0') {
            rejected.push(format!("「{name}」不像文本文件（读到了二进制内容）"));
            continue;
        }
        if replacement_ratio(&body) > KNOWLEDGE_FFMD_RATIO_MAX {
            rejected.push(format!(
                "「{name}」不是 UTF-8 文本（可能是 GBK 等编码），先别入库"
            ));
            continue;
        }
        let (text, truncated) = cut_points(&body, KNOWLEDGE_CHARS_MAX);
        let id = new_doc_id(now_ms, i, &out);
        let chars = point_count(&text);
        out.push(KnowledgeDoc {
            id,
            name: name.to_string(),
            text,
            chars,
            added_at: Number::from((now_ms / 1000) as i64),
            truncated,
        });
    }
    KnowledgeResult {
        docs: out,
        rejected,
    }
}

pub fn edit_doc_text(docs: &[KnowledgeDoc], id: &str, text: &str) -> KnowledgeResult {
    let mut out = docs.to_vec();
    let Some(idx) = out.iter().position(|d| d.id == id) else {
        return KnowledgeResult {
            docs: out,
            rejected: vec!["这份资料已经不在了（可能刚被删）".to_string()],
        };
    };
    let body = text.replace("\r\n", "\n");
    if body.trim().is_empty() {
        return KnowledgeResult {
            docs: out,
            rejected: vec!["正文是空的，没有可保存的内容".to_string()],
        };
    }
    if body.contains('\0') {
        return KnowledgeResult {
            docs: out,
            rejected: vec!["不像文本（读到了二进制内容）".to_string()],
        };
    }
    if replacement_ratio(&body) > KNOWLEDGE_FFMD_RATIO_MAX {
        return KnowledgeResult {
            docs: out,
            rejected: vec!["不是 UTF-8 文本（可能是 GBK 等编码）".to_string()],
        };
    }
    let (cut, truncated) = cut_points(&body, KNOWLEDGE_CHARS_MAX);
    let chars = point_count(&cut);
    out[idx].text = cut;
    out[idx].chars = chars;
    out[idx].truncated = truncated;
    KnowledgeResult {
        docs: out,
        rejected: Vec::new(),
    }
}

pub fn remove_doc(docs: &[KnowledgeDoc], id: &str) -> KnowledgeResult {
    KnowledgeResult {
        docs: docs.iter().filter(|d| d.id != id).cloned().collect(),
        rejected: Vec::new(),
    }
}

pub fn replace_knowledge(values: &[Value]) -> KnowledgeResult {
    // 与 TS serializeKnowledge 先 slice(0, 12) 再 parse 同口径
    let head: Vec<Value> = values.iter().take(KNOWLEDGE_MAX_DOCS).cloned().collect();
    KnowledgeResult {
        docs: clean_docs(&head),
        rejected: Vec::new(),
    }
}

fn load(app: &AppHandle) -> Result<Vec<KnowledgeDoc>, String> {
    let raw = read_doc_raw(app, KNOWLEDGE_DOC_KEY)?;
    Ok(parse_knowledge(raw.as_deref()))
}

fn commit(app: &AppHandle, docs: &[KnowledgeDoc]) -> Result<(), String> {
    write_doc_raw(app, KNOWLEDGE_DOC_KEY, &serialize_knowledge(docs))
}

#[tauri::command]
pub fn knowledge_add(app: AppHandle, picked: Vec<PickedDoc>) -> Result<KnowledgeResult, String> {
    let docs = load(&app)?;
    let res = add_docs(&docs, &picked, now_ms());
    // 只有真有入库才落盘（一次全拒收不空写盘，与 useKnowledge 同口径）
    if res.docs.len() != docs.len() {
        commit(&app, &res.docs)?;
    }
    Ok(res)
}

#[tauri::command]
pub fn knowledge_edit(app: AppHandle, id: String, text: String) -> Result<KnowledgeResult, String> {
    let docs = load(&app)?;
    let res = edit_doc_text(&docs, &id, &text);
    if res.rejected.is_empty() {
        commit(&app, &res.docs)?;
    }
    Ok(res)
}

#[tauri::command]
pub fn knowledge_remove(app: AppHandle, id: String) -> Result<KnowledgeResult, String> {
    let docs = load(&app)?;
    let res = remove_doc(&docs, &id);
    commit(&app, &res.docs)?;
    Ok(res)
}

#[tauri::command]
pub fn knowledge_clear(app: AppHandle) -> Result<KnowledgeResult, String> {
    let res = KnowledgeResult::default();
    commit(&app, &res.docs)?;
    Ok(res)
}

#[tauri::command]
pub fn knowledge_replace(app: AppHandle, docs: Vec<Value>) -> Result<KnowledgeResult, String> {
    let res = replace_knowledge(&docs);
    commit(&app, &res.docs)?;
    Ok(res)
}

#[cfg(test)]
#[path = "knowledge_tests.rs"]
mod tests;
