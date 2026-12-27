//! F-44：提醒域（`modulo.reminders.v1`）的 Rust 写路径（判据④「本地 JS 写路径下沉 Rust」第六刀）。
//!
//! 这份文档只存两件本机状态：提醒设置（`settings`）与"今天已经提醒过哪些"（`day` + `fired`）。
//! 本笔把整份文档的落盘收回 Rust `reminders_save`：按 TS `useReminders.ts` 的 `readStored` /
//! `setSettings` 同口径清洗每个字段（合法 `HH:MM` 保留并 trim，否则回默认；布尔缺省按默认
//! `true`；`day` 只认 `YYYY-MM-DD`；`fired` 只留字符串），返回规范化的 `{settings, day, fired}`
//! 并经 `storage::write_doc_raw` 原子落盘。
//!
//! **边界**：Rust 只负责文档语义与落盘，不做提醒判定 / 投递 / 调度（仍在前端 `reminders.ts`
//! 与 `useReminders.ts`）；通用 `write_doc` 仍保留；桌面端经这组命令落盘，web 端仍走 localStorage
//! 的 JS 实现。不得宣称「绕过 UI 无效」或判据④完整成立。

use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;

use crate::storage::write_doc_raw;

pub const REMINDERS_DOC_KEY: &str = "modulo.reminders.v1";
pub const DEFAULT_QUIET_START: &str = "00:00";
pub const DEFAULT_QUIET_END: &str = "00:00";
pub const DEFAULT_HABIT_AFTER: &str = "20:00";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderSettingsOut {
    pub enabled: bool,
    pub quiet_start: String,
    pub quiet_end: String,
    pub habit_after: String,
    pub system_notifications: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemindersOut {
    pub settings: ReminderSettingsOut,
    pub day: String,
    pub fired: Vec<String>,
}

/// `HH:MM`（00:00–23:59）—— 与 `reminders.ts` 的 `HM_RE` 同口径。
fn hm_ok(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 5 || b[2] != b':' || !b[0].is_ascii_digit() || !b[1].is_ascii_digit() {
        return false;
    }
    if !b[3].is_ascii_digit() || !b[4].is_ascii_digit() {
        return false;
    }
    let h = (b[0] - b'0') * 10 + (b[1] - b'0');
    let m = (b[3] - b'0') * 10 + (b[4] - b'0');
    h < 24 && m < 60
}

/// `YYYY-MM-DD` —— 与 `useReminders.ts` 的 `DAY_RE` 同口径（只验形状，不验真实日历）。
fn day_ok(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

fn time_or(v: Option<&Value>, fallback: &str) -> String {
    match v.and_then(Value::as_str) {
        Some(s) if hm_ok(s.trim()) => s.trim().to_string(),
        _ => fallback.to_string(),
    }
}

fn clean_settings(v: &Value) -> ReminderSettingsOut {
    let o = v.as_object();
    let flag = |name: &str| {
        o.and_then(|m| m.get(name))
            .and_then(Value::as_bool)
            .unwrap_or(true)
    };
    ReminderSettingsOut {
        enabled: flag("enabled"),
        quiet_start: time_or(o.and_then(|m| m.get("quietStart")), DEFAULT_QUIET_START),
        quiet_end: time_or(o.and_then(|m| m.get("quietEnd")), DEFAULT_QUIET_END),
        habit_after: time_or(o.and_then(|m| m.get("habitAfter")), DEFAULT_HABIT_AFTER),
        system_notifications: flag("systemNotifications"),
    }
}

/// F-44：规范化整份提醒快照（与 `useReminders.ts` 的 `readStored` 同口径）。
pub fn normalize_reminders(settings: &Value, day: &str, fired: &[Value]) -> RemindersOut {
    RemindersOut {
        settings: clean_settings(settings),
        day: if day_ok(day) {
            day.to_string()
        } else {
            String::new()
        },
        fired: fired
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
    }
}

pub fn serialize_reminders(out: &RemindersOut) -> String {
    serde_json::to_string(out).unwrap_or_else(|_| {
        r#"{"settings":{"enabled":true,"quietStart":"00:00","quietEnd":"00:00","habitAfter":"20:00","systemNotifications":true},"day":"","fired":[]}"#
            .to_string()
    })
}

/// F-44：桌面端提醒文档写路径 —— 清洗 + 原子落盘，返回权威文档。
#[tauri::command]
pub fn reminders_save(
    app: AppHandle,
    settings: Value,
    day: String,
    fired: Vec<Value>,
) -> Result<RemindersOut, String> {
    let out = normalize_reminders(&settings, &day, &fired);
    write_doc_raw(&app, REMINDERS_DOC_KEY, &serialize_reminders(&out))?;
    Ok(out)
}

#[cfg(test)]
#[path = "reminders_tests.rs"]
mod tests;
