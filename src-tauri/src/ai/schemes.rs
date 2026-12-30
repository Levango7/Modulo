//! F-56：方案册域（`modulo.schemes.v1`）的 Rust 写路径（判据④「本地 JS 写路径下沉 Rust」第十二刀）。
//!
//! 把方案册整份落盘收回 Rust `schemes_save`：按 `packages/engine/src/schemes.ts` 的
//! `parseBook` 同口径清洗信封（按引擎 `MAX_SCHEMES=24` 封顶、id 非空且去重、name trim 截 32、
//! activeId 失效归 null、updatedAt 非数值回 0、doc 只认含 items 数组的对象并重建
//! `{schemaVersion:1,cols:12,items}`），经 `storage::write_doc_raw` 原子落盘并返回权威册。
//!
//! **边界**：items 的模块级深清洗依赖前端模块注册表（内置表 + 运行时扩展卡），
//! 仍由 TS `parseBook` 在读取与权威回填时负责；方案的新建 / 改名 / 排序 / 合并等操作语义
//! 仍在引擎和 `useSchemes`；通用 `write_doc` 仍保留；web 端仍走 localStorage。
//! 不得宣称「绕过 UI 无效」或判据④完整成立。

use std::collections::HashSet;

use serde::Serialize;
use serde_json::{Number, Value};
use tauri::AppHandle;

use crate::storage::write_doc_raw;

pub const SCHEMES_DOC_KEY: &str = "modulo.schemes.v1";
pub const SCHEME_NAME_MAX: usize = 32;
pub const SCHEME_MAX: usize = 24;
const DEFAULT_NAME: &str = "未命名版面";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemeDocOut {
    pub schema_version: u32,
    pub cols: u32,
    pub items: Vec<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemeOut {
    pub id: String,
    pub name: String,
    pub doc: SchemeDocOut,
    pub updated_at: Number,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemesOut {
    pub schema_version: u32,
    pub active_id: Option<String>,
    pub schemes: Vec<SchemeOut>,
}

fn is_js_ws(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

/// JS `String.prototype.trim()` 的常见口径（含 BOM）；与 `tasks.rs` 的 `js_trim` 同形。
fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_ws)
}

/// 按 UTF-16 码元截断，贴齐 JS `slice(0, max)`；不把代理对劈开。
fn clip_utf16(s: &str, max: usize) -> String {
    let mut used = 0usize;
    let mut out = String::new();
    for ch in s.chars() {
        let width = ch.len_utf16();
        if used + width > max {
            break;
        }
        used += width;
        out.push(ch);
    }
    out
}

/// `cleanName` 同口径：非字符串 / trim 后为空走默认名，超长截到 32。
fn clean_name(raw: Option<&Value>) -> String {
    let trimmed = raw.and_then(Value::as_str).map(js_trim).unwrap_or("");
    let clipped = clip_utf16(trimmed, SCHEME_NAME_MAX);
    if clipped.is_empty() {
        DEFAULT_NAME.to_string()
    } else {
        clipped
    }
}

fn empty_book() -> SchemesOut {
    SchemesOut {
        schema_version: 1,
        active_id: None,
        schemes: Vec::new(),
    }
}

/// 单条方案清洗：id 非空字符串、doc 是含 items 数组的对象；不深清洗 items。
fn clean_scheme(raw: &Value) -> Option<SchemeOut> {
    let o = raw.as_object()?;
    let id = o
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?;
    let doc = o.get("doc").and_then(Value::as_object)?;
    let items = doc.get("items").and_then(Value::as_array)?;
    let updated_at = match o.get("updatedAt") {
        Some(Value::Number(n)) => n.clone(),
        _ => Number::from(0),
    };
    Some(SchemeOut {
        id: id.to_string(),
        name: clean_name(o.get("name")),
        doc: SchemeDocOut {
            schema_version: 1,
            cols: 12,
            items: items.clone(),
        },
        updated_at,
    })
}

/// F-56：清洗整份方案册信封（与 `parseBook` / `bookToJson` 同口径，按 `MAX_SCHEMES` 封顶 24）。
pub fn normalize_schemes(book: &Value) -> SchemesOut {
    let Some(o) = book.as_object() else {
        return empty_book();
    };
    let Some(raw_schemes) = o.get("schemes").and_then(Value::as_array) else {
        return empty_book();
    };
    let mut schemes = Vec::new();
    let mut seen = HashSet::new();
    for raw in raw_schemes {
        if schemes.len() >= SCHEME_MAX {
            break;
        }
        let Some(clean) = clean_scheme(raw) else {
            continue;
        };
        if !seen.insert(clean.id.clone()) {
            continue;
        }
        schemes.push(clean);
    }
    let active_id = o
        .get("activeId")
        .and_then(Value::as_str)
        .filter(|id| seen.contains(*id))
        .map(str::to_string);
    SchemesOut {
        schema_version: 1,
        active_id,
        schemes,
    }
}

pub fn serialize_schemes(out: &SchemesOut) -> String {
    serde_json::to_string(out)
        .unwrap_or_else(|_| r#"{"schemaVersion":1,"activeId":null,"schemes":[]}"#.to_string())
}

/// F-56：桌面端方案册写路径 —— 信封清洗 + 原子落盘，返回权威册。
#[tauri::command]
pub fn schemes_save(app: AppHandle, book: Value) -> Result<SchemesOut, String> {
    let out = normalize_schemes(&book);
    write_doc_raw(&app, SCHEMES_DOC_KEY, &serialize_schemes(&out))?;
    Ok(out)
}

#[cfg(test)]
#[path = "schemes_tests.rs"]
mod tests;
