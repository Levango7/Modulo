//! F-57：版面域（`modulo.layout.v1`）的 Rust 写路径（判据④「本地 JS 写路径下沉 Rust」第十三刀）。
//!
//! 把版面文档的整份落盘收回 Rust `layout_save`：按 `packages/engine/src/serialize.ts` 的
//! `parseLayout` 同口径清洗信封（schemaVersion 归一 1、cols 为正数时 `min(cols, 12)` 否则 12、
//! items 必须是数组并原样透传、rows 是非空数组时原样透传否则省略、其余顶层字段丢弃），经
//! `storage::write_doc_raw` 原子落盘并返回权威文档。
//!
//! **与读路径的差异（有意）**：`parseLayout` 读坏档时回退空版面并给 warning；写路径不这么做 ——
//! 顶层不是对象 / items 不是数组 / rows 既不是数组也不是 null 时返回 Err 且不写盘，避免一次坏调用
//! 把用户版面清空。输入只来自已清洗过的 store 快照。
//!
//! **边界**：items 的模块级清洗（模块注册表、形态归一、坐标 / 尺寸钳制、重叠消解、去重）与
//! rows / stash / 行归属的深清洗仍由 TS `parseLayout` 在读取与权威回填时负责；版面操作语义
//! （增删移缩、撤销、模板、方案切换）仍在引擎和 `store` / `useSchemes`；通用 `write_doc` 仍保留
//! （启动 hydration 的 legacy 迁移与 storage 迁移仍走它）；web 端仍走 localStorage。
//! 不得宣称「绕过 UI 无效」或判据④完整成立。

use serde::Serialize;
use serde_json::{Number, Value};
use tauri::AppHandle;

use crate::storage::write_doc_raw;

pub const LAYOUT_DOC_KEY: &str = "modulo.layout.v1";
pub const LOGICAL_COLS: f64 = 12.0;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutOut {
    pub schema_version: u32,
    pub cols: Number,
    pub items: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<Vec<Value>>,
}

/// 按 `parseLayout` 的口径清洗信封（不深清洗 items / rows）；顶层坏结构返回 Err，拒绝写盘。
pub fn normalize_layout(doc: &Value) -> Result<LayoutOut, String> {
    let o = doc
        .as_object()
        .ok_or_else(|| "版面文档不是对象，拒绝写入".to_string())?;
    let items = o
        .get("items")
        .and_then(Value::as_array)
        .ok_or_else(|| "版面 items 不是数组，拒绝写入".to_string())?
        .clone();
    let cols = match o.get("cols") {
        Some(Value::Number(n)) => match n.as_f64() {
            Some(v) if v > 0.0 => {
                if v > LOGICAL_COLS {
                    Number::from(12)
                } else {
                    n.clone()
                }
            }
            _ => Number::from(12),
        },
        _ => Number::from(12),
    };
    let rows = match o.get("rows") {
        None | Some(Value::Null) => None,
        Some(Value::Array(rs)) if rs.is_empty() => None,
        Some(Value::Array(rs)) => Some(rs.clone()),
        Some(_) => return Err("版面 rows 不是数组，拒绝写入".to_string()),
    };
    Ok(LayoutOut {
        schema_version: 1,
        cols,
        items,
        rows,
    })
}

pub fn serialize_layout(out: &LayoutOut) -> String {
    serde_json::to_string(out)
        .unwrap_or_else(|_| r#"{"schemaVersion":1,"cols":12,"items":[]}"#.to_string())
}

/// F-57：桌面端版面写路径 —— 信封清洗 + 原子落盘，返回权威文档。
#[tauri::command]
pub fn layout_save(app: AppHandle, doc: Value) -> Result<LayoutOut, String> {
    let out = normalize_layout(&doc)?;
    write_doc_raw(&app, LAYOUT_DOC_KEY, &serialize_layout(&out))?;
    Ok(out)
}

#[cfg(test)]
#[path = "layout_tests.rs"]
mod tests;
