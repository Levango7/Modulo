//! F-48：定时任务域（`modulo.cron.v1`）的 Rust 写路径（判据④「本地 JS 写路径下沉 Rust」第八刀）。
//!
//! 整份文档含四块：任务定义 `tasks`、运行记录 `runs`、当日调度状态 `day` / `fired` / `missed`。
//! 本笔把整份落盘收回 Rust `cron_save`：按 `cron.ts` 的 `parseCronDoc` 与 `useCron.ts` 的读档
//! 同口径清洗并由 `storage::write_doc_raw` 原子写。
//!
//! **边界**：`addTask` / `removeTask` / `setTaskEnabled` 的业务拒收文案与 id 生成仍在前端
//! `cron.ts`；错误文本的 URL/路径隐私收窄仍由前端 `clipRunError` 在写入前完成（Rust 这里只做
//! 300 码点截断与占位兜底）；同 `(time, prompt)` 去重里的 NFKC 归一化未在 Rust 复刻（只剥离零宽
//! 字符，正常输入首尾一致）；`clipRunText` 的结果截断仍在 TS；通用 `write_doc` 仍保留；不得宣称
//! 「绕过 UI 无效」或判据④完整成立。

use std::collections::HashSet;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::AppHandle;

use crate::storage::write_doc_raw;

pub const CRON_DOC_KEY: &str = "modulo.cron.v1";
pub const CRON_MAX_TASKS: usize = 8;
pub const CRON_RUNS_MAX: usize = 20;
pub const CRON_PROMPT_MAX: usize = 4000;
pub const RUN_ERROR_MAX: usize = 300;
pub const RUN_ERROR_HIDDEN: &str = "出错了（细节已隐去，请检查模型服务设置）";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CronTaskOut {
    pub id: String,
    pub prompt: String,
    pub time: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weekday: Option<Vec<u8>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub monthday: Option<u8>,
    pub provider_id: String,
    pub enabled: bool,
    pub created_at: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CronRunOut {
    pub id: String,
    pub task_id: String,
    pub at: Value,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conv_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CronDocOut {
    pub tasks: Vec<CronTaskOut>,
    pub runs: Vec<CronRunOut>,
    pub day: String,
    pub fired: Vec<String>,
    pub missed: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CronFileOut<'a> {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    tasks: &'a [CronTaskOut],
    runs: &'a [CronRunOut],
    day: &'a str,
    fired: &'a [String],
    missed: &'a [String],
}

fn num_or_zero(v: Option<&Value>) -> Value {
    match v {
        Some(n) if n.as_f64().is_some_and(f64::is_finite) => n.clone(),
        _ => json!(0),
    }
}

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

fn only_placeholders(s: &str) -> bool {
    let mut rest = s;
    loop {
        if rest.is_empty() {
            return true;
        }
        if let Some(r) = rest.strip_prefix("（地址已隐去）") {
            rest = r;
            continue;
        }
        if let Some(r) = rest.strip_prefix("（路径已隐去）") {
            rest = r;
            continue;
        }
        return false;
    }
}

/// 错误文本长度 / 占位兜底（与 `workflow.rs` / `cron.ts` 的 `clipRunError` 尾部同口径）；
/// URL/路径隐私替换仍在前端完成。
fn clip_error(text: &str) -> String {
    let out = text.trim();
    if out.is_empty() || only_placeholders(out) {
        return RUN_ERROR_HIDDEN.to_string();
    }
    let chars: Vec<char> = out.chars().collect();
    if chars.len() > RUN_ERROR_MAX {
        let mut cut: String = chars[..RUN_ERROR_MAX].iter().collect();
        if let Some(open) = cut.rfind('（') {
            let tail = &cut[open..];
            if "（地址已隐去）".starts_with(tail) || "（路径已隐去）".starts_with(tail)
            {
                cut.truncate(open);
            }
        }
        return format!("{cut}…（错误信息已截断）");
    }
    out.to_string()
}

/// 每周几清洗：缺省 → 空（每天）；非数组 / 非空但无合法值 → Err（坏形态，整条任务丢）。
fn clean_weekday(v: Option<&Value>) -> Result<Vec<u8>, ()> {
    let Some(raw) = v else {
        return Ok(Vec::new());
    };
    let Some(arr) = raw.as_array() else {
        return Err(());
    };
    let mut seen = [false; 7];
    for d in arr {
        if let Some(f) = d.as_f64() {
            if f.is_finite() && f.fract() == 0.0 && (0.0..=6.0).contains(&f) {
                seen[f as usize] = true;
            }
        }
    }
    let out: Vec<u8> = (0u8..=6).filter(|i| seen[*i as usize]).collect();
    if !arr.is_empty() && out.is_empty() {
        return Err(());
    }
    Ok(out)
}

/// 每月几日清洗：缺省 → None（每天）；非整数 1–31 → Err（坏形态，整条任务丢）。
fn clean_monthday(v: Option<&Value>) -> Result<Option<u8>, ()> {
    let Some(raw) = v else {
        return Ok(None);
    };
    let Some(f) = raw.as_f64() else {
        return Err(());
    };
    if !f.is_finite() || f.fract() != 0.0 || !(1.0..=31.0).contains(&f) {
        return Err(());
    }
    Ok(Some(f as u8))
}

fn clean_task(v: &Value, taken: &mut HashSet<String>) -> Option<CronTaskOut> {
    let o = v.as_object()?;
    let id = o.get("id")?.as_str()?;
    if id.is_empty() || taken.contains(id) {
        return None;
    }
    let prompt = o.get("prompt")?.as_str()?.trim();
    if prompt.is_empty() || prompt.encode_utf16().count() > CRON_PROMPT_MAX {
        return None;
    }
    let time = o.get("time")?.as_str()?.trim();
    if !hm_ok(time) {
        return None;
    }
    let weekday = clean_weekday(o.get("weekday")).ok()?;
    let monthday = clean_monthday(o.get("monthday")).ok()?;
    taken.insert(id.to_string());
    Some(CronTaskOut {
        id: id.to_string(),
        prompt: prompt.to_string(),
        time: time.to_string(),
        weekday: if weekday.is_empty() {
            None
        } else {
            Some(weekday)
        },
        monthday,
        provider_id: o
            .get("providerId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        enabled: o.get("enabled").and_then(Value::as_bool) != Some(false),
        created_at: num_or_zero(o.get("createdAt")),
    })
}

fn clean_run(v: &Value, i: usize) -> Option<CronRunOut> {
    let o = v.as_object()?;
    let task_id = o.get("taskId")?.as_str()?;
    let status = o.get("status")?.as_str()?;
    if status != "ok" && status != "error" && status != "missed" {
        return None;
    }
    let id = match o.get("id").and_then(Value::as_str) {
        Some(s) if !s.is_empty() => s.to_string(),
        _ => format!("r-fallback-{i}"),
    };
    let text = o.get("text").and_then(Value::as_str).map(str::to_string);
    let error = if status != "ok" {
        o.get("error").and_then(Value::as_str).map(clip_error)
    } else {
        None
    };
    let conv_id = match o.get("convId").and_then(Value::as_str) {
        Some(s) if !s.is_empty() => Some(s.to_string()),
        _ => None,
    };
    Some(CronRunOut {
        id,
        task_id: task_id.to_string(),
        at: num_or_zero(o.get("at")),
        status: status.to_string(),
        text,
        error,
        conv_id,
    })
}

fn strings_only(rows: &[Value]) -> Vec<String> {
    rows.iter()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect()
}

/// 与 `cron.ts` 的 `slotPrompt` 同口径的去重键：剥离零宽字符（NFKC 归一化未复刻，边界见文件头）。
fn slot_prompt(prompt: &str) -> String {
    prompt
        .chars()
        .filter(|c| !matches!(*c, '\u{200B}'..='\u{200D}' | '\u{FEFF}'))
        .collect()
}

/// F-48：规范化整份定时任务文档（与 `parseCronDoc` + `useCron` 读档同口径）。
pub fn normalize_cron(
    tasks: &[Value],
    runs: &[Value],
    day: &str,
    fired: &[Value],
    missed: &[Value],
) -> CronDocOut {
    let mut taken = HashSet::new();
    let mut slots = HashSet::new();
    let mut out_tasks = Vec::new();
    for row in tasks {
        if let Some(task) = clean_task(row, &mut taken) {
            let key = format!("{}\u{0}{}", task.time, slot_prompt(&task.prompt));
            if slots.insert(key) {
                out_tasks.push(task);
            }
        }
        if out_tasks.len() >= CRON_MAX_TASKS {
            break;
        }
    }
    let mut out_runs = Vec::new();
    for (i, row) in runs.iter().enumerate() {
        if let Some(run) = clean_run(row, i) {
            out_runs.push(run);
        }
        if out_runs.len() >= CRON_RUNS_MAX {
            break;
        }
    }
    CronDocOut {
        tasks: out_tasks,
        runs: out_runs,
        day: day.to_string(),
        fired: strings_only(fired),
        missed: strings_only(missed),
    }
}

pub fn serialize_cron(out: &CronDocOut) -> String {
    let file = CronFileOut {
        schema_version: 1,
        tasks: &out.tasks[..out.tasks.len().min(CRON_MAX_TASKS)],
        runs: &out.runs[..out.runs.len().min(CRON_RUNS_MAX)],
        day: &out.day,
        fired: &out.fired,
        missed: &out.missed,
    };
    serde_json::to_string(&file).unwrap_or_else(|_| {
        r#"{"schemaVersion":1,"tasks":[],"runs":[],"day":"","fired":[],"missed":[]}"#.to_string()
    })
}

/// F-48：桌面端定时任务文档写路径 —— 结构清洗 + 上限收窄 + 原子落盘，返回权威文档。
#[tauri::command]
pub fn cron_save(
    app: AppHandle,
    tasks: Vec<Value>,
    runs: Vec<Value>,
    day: String,
    fired: Vec<Value>,
    missed: Vec<Value>,
) -> Result<CronDocOut, String> {
    let out = normalize_cron(&tasks, &runs, &day, &fired, &missed);
    write_doc_raw(&app, CRON_DOC_KEY, &serialize_cron(&out))?;
    Ok(out)
}

#[cfg(test)]
#[path = "cron_tests.rs"]
mod tests;
