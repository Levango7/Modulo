//! F-45：工作流域（`modulo.workflow.v1`）的 Rust 写路径（判据④「本地 JS 写路径下沉 Rust」第七刀）。
//!
//! 本笔把整份工作流文档的落盘收回 Rust `workflow_save`：按 `src/vue/workflow.ts` 的
//! `parseWorkflowDoc` 同口径做结构清洗与上限收窄（flows ≤6 / 每流 steps 2–6 / flow id 与
//! step id 各自唯一 / name trim 截 40 码点 / providerId 非字符串回空 / createdAt 非有限数回 0；
//! runs ≤20 / flowId 非空 / status 仅 ok|error / 回退 id `wf-run-fallback-<原索引>` / error
//! 300 码点截断与占位兜底），返回 `{flows, runs}` 并经 `storage::write_doc_raw` 原子写。
//!
//! **边界**：`addFlow` / `removeFlow` 的业务拒收文案（名字/步数/提示词上限）与 id 生成仍在前端
//! `workflow.ts`（web 与单测同源）；错误文本的 URL/路径隐私收窄仍由前端 `clipRunError` 在写入前
//! 完成，Rust 这里不重复实现该正则管道（避免无 regex 依赖与双实现漂移），只做结构清洗与
//! 长度上限；通用 `write_doc` 仍保留；不得宣称「绕过 UI 无效」或判据④完整成立。

use std::collections::HashSet;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::AppHandle;

use crate::storage::write_doc_raw;

pub const WORKFLOW_DOC_KEY: &str = "modulo.workflow.v1";
pub const WORKFLOW_MAX_FLOWS: usize = 6;
pub const WORKFLOW_MIN_STEPS: usize = 2;
pub const WORKFLOW_MAX_STEPS: usize = 6;
pub const WORKFLOW_NAME_MAX: usize = 40;
pub const WORKFLOW_RUNS_MAX: usize = 20;
pub const RUN_ERROR_MAX: usize = 300;
pub const RUN_ERROR_HIDDEN: &str = "出错了（细节已隐去，请检查模型服务设置）";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowStepOut {
    pub id: String,
    pub prompt: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowFlowOut {
    pub id: String,
    pub name: String,
    pub steps: Vec<WorkflowStepOut>,
    pub provider_id: String,
    pub created_at: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowStepRunOut {
    pub step_id: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRunOut {
    pub id: String,
    pub flow_id: String,
    pub at: Value,
    pub status: String,
    pub steps: Vec<WorkflowStepRunOut>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowDocOut {
    pub flows: Vec<WorkflowFlowOut>,
    pub runs: Vec<WorkflowRunOut>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkflowFileOut<'a> {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    flows: &'a [WorkflowFlowOut],
    runs: &'a [WorkflowRunOut],
}

fn num_or_zero(v: Option<&Value>) -> Value {
    match v {
        Some(n) if n.as_f64().is_some_and(f64::is_finite) => n.clone(),
        _ => json!(0),
    }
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

/// 错误文本收窄（与 `workflow.ts` / `parseWorkflowDoc` 的长度 / 占位兜底同口径）：
/// 不做 URL/路径隐私替换（那一步仍在前端 `clipRunError`）；空串或只剩占位符 → 中性兜底；
/// 超 300 码点按码点截断，截断点落在占位符内部时回退到占位符前。
pub fn clip_error(text: &str) -> String {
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

fn clean_step(v: &Value, taken: &mut HashSet<String>) -> Option<WorkflowStepOut> {
    let o = v.as_object()?;
    let id = o.get("id")?.as_str()?;
    if id.is_empty() || taken.contains(id) {
        return None;
    }
    let prompt = o.get("prompt")?.as_str()?.trim();
    if prompt.is_empty() {
        return None;
    }
    taken.insert(id.to_string());
    Some(WorkflowStepOut {
        id: id.to_string(),
        prompt: prompt.to_string(),
    })
}

fn clean_flow(v: &Value, taken: &mut HashSet<String>) -> Option<WorkflowFlowOut> {
    let o = v.as_object()?;
    let id = o.get("id")?.as_str()?;
    if id.is_empty() || taken.contains(id) {
        return None;
    }
    let name = o
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if name.is_empty() {
        return None;
    }
    let mut step_taken = HashSet::new();
    let mut steps = Vec::new();
    if let Some(rows) = o.get("steps").and_then(Value::as_array) {
        for row in rows {
            if let Some(step) = clean_step(row, &mut step_taken) {
                steps.push(step);
            }
            if steps.len() >= WORKFLOW_MAX_STEPS {
                break;
            }
        }
    }
    if steps.len() < WORKFLOW_MIN_STEPS {
        return None;
    }
    taken.insert(id.to_string());
    Some(WorkflowFlowOut {
        id: id.to_string(),
        name: name.chars().take(WORKFLOW_NAME_MAX).collect(),
        steps,
        provider_id: o
            .get("providerId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        created_at: num_or_zero(o.get("createdAt")),
    })
}

fn clean_step_run(v: &Value) -> Option<WorkflowStepRunOut> {
    let o = v.as_object()?;
    let step_id = o.get("stepId")?.as_str()?;
    Some(WorkflowStepRunOut {
        step_id: step_id.to_string(),
        text: o
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        error: o.get("error").and_then(Value::as_str).map(clip_error),
    })
}

fn clean_run(v: &Value, i: usize) -> Option<WorkflowRunOut> {
    let o = v.as_object()?;
    let flow_id = o.get("flowId")?.as_str()?;
    if flow_id.is_empty() {
        return None;
    }
    let status = o.get("status")?.as_str()?;
    if status != "ok" && status != "error" {
        return None;
    }
    let steps: Vec<WorkflowStepRunOut> = o
        .get("steps")
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter_map(clean_step_run).collect())
        .unwrap_or_default();
    let id = match o.get("id").and_then(Value::as_str) {
        Some(s) if !s.is_empty() => s.to_string(),
        _ => format!("wf-run-fallback-{i}"),
    };
    Some(WorkflowRunOut {
        id,
        flow_id: flow_id.to_string(),
        at: num_or_zero(o.get("at")),
        status: status.to_string(),
        steps,
        error: o.get("error").and_then(Value::as_str).map(clip_error),
    })
}

/// F-45：规范化整份工作流快照（与 `workflow.ts` 的 `parseWorkflowDoc` 同口径）。
pub fn normalize_workflow(flows: &[Value], runs: &[Value]) -> WorkflowDocOut {
    let mut taken = HashSet::new();
    let mut out_flows = Vec::new();
    for row in flows {
        if let Some(flow) = clean_flow(row, &mut taken) {
            out_flows.push(flow);
        }
        if out_flows.len() >= WORKFLOW_MAX_FLOWS {
            break;
        }
    }
    let mut out_runs = Vec::new();
    for (i, row) in runs.iter().enumerate() {
        if let Some(run) = clean_run(row, i) {
            out_runs.push(run);
        }
        if out_runs.len() >= WORKFLOW_RUNS_MAX {
            break;
        }
    }
    WorkflowDocOut {
        flows: out_flows,
        runs: out_runs,
    }
}

pub fn serialize_workflow(out: &WorkflowDocOut) -> String {
    let file = WorkflowFileOut {
        schema_version: 1,
        flows: &out.flows[..out.flows.len().min(WORKFLOW_MAX_FLOWS)],
        runs: &out.runs[..out.runs.len().min(WORKFLOW_RUNS_MAX)],
    };
    serde_json::to_string(&file)
        .unwrap_or_else(|_| r#"{"schemaVersion":1,"flows":[],"runs":[]}"#.to_string())
}

/// F-45：桌面端工作流文档写路径 —— 结构清洗 + 上限收窄 + 原子落盘，返回权威文档。
#[tauri::command]
pub fn workflow_save(
    app: AppHandle,
    flows: Vec<Value>,
    runs: Vec<Value>,
) -> Result<WorkflowDocOut, String> {
    let out = normalize_workflow(&flows, &runs);
    write_doc_raw(&app, WORKFLOW_DOC_KEY, &serialize_workflow(&out))?;
    Ok(out)
}

#[cfg(test)]
#[path = "workflow_tests.rs"]
mod tests;
