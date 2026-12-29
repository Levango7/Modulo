//! F-54：壳偏好域（`modulo.shell.v1`）的 Rust 写路径（判据④「本地 JS 写路径下沉 Rust」第十一刀）。
//!
//! 这份文档只存两样本机壳偏好：`hideOnClose`（点关闭收进托盘）与全局快捷键键位
//! `summon` / `ontop`。本笔把整份文档的落盘收回 Rust `shell_prefs_save`：按 TS
//! `useShell.ts` 的 `read` / `persist` 同口径保留布尔与可选字符串（缺省不写键、空串保留），
//! 返回规范化的 `{hideOnClose, summon?, ontop?}` 并经 `storage::write_doc_raw` 原子落盘。
//!
//! **边界**：Rust 只负责偏好文档语义与落盘，快捷键注册 / 失败回滚 / 键位校验仍走桌面壳既有的
//! `set_shortcut` / `global_shortcuts`；`parse_chord` 的真实注册判定不由本命令替代；通用
//! `write_doc` 仍保留；桌面端经这组命令落盘，web 端仍走 localStorage。不得宣称「绕过 UI 无效」
//! 或判据④完整成立。

use serde::Serialize;
use tauri::AppHandle;

use crate::storage::write_doc_raw;

pub const SHELL_PREFS_DOC_KEY: &str = "modulo.shell.v1";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellPrefsOut {
    pub hide_on_close: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ontop: Option<String>,
}

/// F-54：规范化整份壳偏好快照（与 `useShell.ts` 的 `read` / `persist` 同口径）。
pub fn normalize_shell_prefs(
    hide_on_close: bool,
    summon: Option<String>,
    ontop: Option<String>,
) -> ShellPrefsOut {
    ShellPrefsOut {
        hide_on_close,
        summon,
        ontop,
    }
}

pub fn serialize_shell_prefs(out: &ShellPrefsOut) -> String {
    serde_json::to_string(out).unwrap_or_else(|_| r#"{"hideOnClose":false}"#.to_string())
}

/// F-54：桌面端壳偏好文档写路径 —— 规范化 + 原子落盘，返回权威文档。
#[tauri::command]
pub fn shell_prefs_save(
    app: AppHandle,
    hide_on_close: bool,
    summon: Option<String>,
    ontop: Option<String>,
) -> Result<ShellPrefsOut, String> {
    let out = normalize_shell_prefs(hide_on_close, summon, ontop);
    write_doc_raw(&app, SHELL_PREFS_DOC_KEY, &serialize_shell_prefs(&out))?;
    Ok(out)
}

#[cfg(test)]
#[path = "shell_prefs_tests.rs"]
mod tests;
