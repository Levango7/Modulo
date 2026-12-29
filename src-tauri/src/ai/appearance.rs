//! F-52：外观域（`modulo.appearance.v1`）的 Rust 写路径（判据④「本地 JS 写路径下沉 Rust」第九刀）。
//!
//! 这份文档只存三件本机外观偏好：皮肤（`skin`）、明暗（`mode`）、强调色（`accent`）。
//! 本笔把整份文档的落盘收回 Rust `appearance_save`：按 TS `appearance.ts` 的 `parseAppearance`
//! 同口径校验每个字段（非法值回退默认，而不是整份报废），返回规范化的 `{skin, mode, accent}`
//! 并经 `storage::write_doc_raw` 原子落盘。
//!
//! **边界**：Rust 只负责文档语义与落盘，不做 DOM 应用 / 首屏防闪脚本（仍在前端
//! `useAppearance.ts` 与 `index.html`）；通用 `write_doc` 仍保留；桌面端经这组命令落盘，
//! web 端仍走 localStorage 的 JS 实现。不得宣称「绕过 UI 无效」或判据④完整成立。

use serde::Serialize;
use tauri::AppHandle;

use crate::storage::write_doc_raw;

pub const APPEARANCE_DOC_KEY: &str = "modulo.appearance.v1";
pub const DEFAULT_SKIN: &str = "aurora";
pub const DEFAULT_MODE: &str = "system";
pub const DEFAULT_ACCENT: &str = "auto";

/// 与 `appearance.ts` 的 `SKINS` 同口径（增删皮肤必须同时改 index.html 与这里）。
const SKINS: [&str; 4] = ["ink", "aurora", "candy", "glass"];
/// 与 `appearance.ts` 的 `MODES` 同口径。
const MODES: [&str; 3] = ["light", "dark", "system"];

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceOut {
    pub skin: String,
    pub mode: String,
    pub accent: String,
}

fn skin_or(s: &str) -> String {
    if SKINS.contains(&s) {
        s.to_string()
    } else {
        DEFAULT_SKIN.to_string()
    }
}

fn mode_or(s: &str) -> String {
    if MODES.contains(&s) {
        s.to_string()
    } else {
        DEFAULT_MODE.to_string()
    }
}

/// `auto` 或 6 位 hex 强调色 —— 与 `appearance.ts` 的 `isAccent` 同口径。
fn accent_ok(s: &str) -> bool {
    if s == DEFAULT_ACCENT {
        return true;
    }
    let b = s.as_bytes();
    b.len() == 7 && b[0] == b'#' && b[1..].iter().all(u8::is_ascii_hexdigit)
}

fn accent_or(s: &str) -> String {
    if accent_ok(s) {
        s.to_string()
    } else {
        DEFAULT_ACCENT.to_string()
    }
}

/// F-52：规范化整份外观快照（与 `appearance.ts` 的 `parseAppearance` 同口径）。
pub fn normalize_appearance(skin: &str, mode: &str, accent: &str) -> AppearanceOut {
    AppearanceOut {
        skin: skin_or(skin),
        mode: mode_or(mode),
        accent: accent_or(accent),
    }
}

pub fn serialize_appearance(out: &AppearanceOut) -> String {
    serde_json::to_string(out)
        .unwrap_or_else(|_| r#"{"skin":"aurora","mode":"system","accent":"auto"}"#.to_string())
}

/// F-52：桌面端外观文档写路径 —— 校验/回退 + 原子落盘，返回权威文档。
#[tauri::command]
pub fn appearance_save(
    app: AppHandle,
    skin: String,
    mode: String,
    accent: String,
) -> Result<AppearanceOut, String> {
    let out = normalize_appearance(&skin, &mode, &accent);
    write_doc_raw(&app, APPEARANCE_DOC_KEY, &serialize_appearance(&out))?;
    Ok(out)
}

#[cfg(test)]
#[path = "appearance_tests.rs"]
mod tests;
