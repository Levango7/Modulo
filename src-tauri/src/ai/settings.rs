//! AI provider 配置的读写层 —— 文档 `ai-settings.v1`（缺口 D-07 的落点）。
//!
//! **provider 配置本体住在这里**：F-41 起桌面端由前端经 `ai_settings_save` 命令
//! 校验并原子写入（前端 `useAiSettings` 共享镜像）；Rust 侧经 `storage::read_doc_raw`
//! 读。密钥永不进这份文档（AC-09），只在钥匙串（keys.rs）。schema 见 IPC 契约 yaml 的 AI 段注记。

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use super::protocol::validate_base_url;
use crate::storage::{read_doc_raw, write_doc_raw};

/// provider 配置文档名（文件名白名单内：小写+点+数字）
pub(crate) const SETTINGS_DOC: &str = "ai-settings.v1";

/// 一条 provider 配置（camelCase 存盘，与前端设置面板同一份 schema）
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProviderCfg {
    pub id: String,
    /// ollama | openai-compatible（契约枚举）
    pub kind: String,
    pub base_url: String,
    pub model: String,
    /// P1b（契约 §2.3）：这位为真时前端才在 `ai_chat` 里带 `tools`；缺省 false（老条目零改动）
    #[serde(default)]
    pub supports_tools: bool,
    /// F-33：流式请求是否带 `stream_options.include_usage`。缺省 true（老条目零改动）；
    /// 前端可关掉以兼容不认该字段的服务商 —— 关掉后用量会记未知。
    #[serde(default = "default_true")]
    pub usage_stream: bool,
    /// 上下文预算 v2（2026-12-20）：单次回答上限（tokens）。配了才在请求体里带 `max_tokens`，
    /// 同时前端把它当作窗口里的输出预留。缺省 None = 不设（老行为）
    #[serde(default)]
    pub max_output_tokens: Option<u32>,
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SettingsDoc {
    #[serde(default)]
    providers: Vec<ProviderCfg>,
}

/// ai_providers 回给前端的条目（契约：只给布尔，不给密钥）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProviderView {
    pub id: String,
    pub kind: String,
    pub base_url: String,
    pub model: String,
    pub key_configured: bool,
    pub ready: bool,
    pub supports_tools: bool,
}

/// 读全部配置。文档不存在 = 空配置（AC-10 引导空状态由前端渲染），不是错误
pub(crate) fn load_settings(app: &AppHandle) -> Result<Vec<ProviderCfg>, String> {
    match read_doc_raw(app, SETTINGS_DOC)? {
        None => Ok(Vec::new()),
        Some(text) => serde_json::from_str::<SettingsDoc>(&text)
            .map(|d| d.providers)
            .map_err(|e| format!("AI 配置文档格式不对（{SETTINGS_DOC}）：{e}")),
    }
}

/// 按 id 找一条配置。找不到给人话，不带文件路径
pub(crate) fn load_provider(app: &AppHandle, provider_id: &str) -> Result<ProviderCfg, String> {
    load_settings(app)?
        .into_iter()
        .find(|p| p.id == provider_id)
        .ok_or_else(|| "找不到这个模型配置：去「设置 → 实验室」检查".to_string())
}

const HISTORY_CHARS_MIN: i64 = 2_000;
const HISTORY_CHARS_MAX: i64 = 200_000;
const CONTEXT_WINDOW_MIN: i64 = 1_024;
const CONTEXT_WINDOW_MAX: i64 = 2_000_000;
const MAX_OUTPUT_TOKENS_MIN: i64 = 16;
const MAX_OUTPUT_TOKENS_MAX: i64 = 131_072;
const TOKEN_BUDGET_MIN: i64 = 100;
const TOKEN_BUDGET_MAX: i64 = 10_000_000;
const PRICE_MAX: f64 = 1_000_000.0;

/// 规范化后的 provider（写入 JSON 的字段与 TS `serializeAiDoc` 同形）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiProviderOut {
    pub id: String,
    pub kind: String,
    pub base_url: String,
    pub model: String,
    pub supports_tools: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history_chars: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_budget: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_stream: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_price_per_m: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_price_per_m: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiBudgetOut {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub global_token_budget: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub monthly_token_budget: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_token_budget: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiSettingsOut {
    pub providers: Vec<AiProviderOut>,
    pub auto_correct: bool,
    pub budget: AiBudgetOut,
}

fn optional_int(v: Option<&Value>, min: i64, max: i64, msg: &str) -> Result<Option<u32>, String> {
    let Some(v) = v else { return Ok(None) };
    if v.is_null() {
        return Ok(None);
    }
    let Some(n) = v.as_f64() else {
        return Err(msg.to_string());
    };
    if !n.is_finite() || n.fract() != 0.0 || n < min as f64 || n > max as f64 {
        return Err(msg.to_string());
    }
    Ok(Some(n as u32))
}

fn clean_provider(v: &Value, seen: &mut HashSet<String>) -> Result<AiProviderOut, String> {
    let o = v
        .as_object()
        .ok_or_else(|| "模型配置条目格式不对".to_string())?;
    let id = o
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if id.is_empty() {
        return Err("模型配置缺少 id".to_string());
    }
    if !seen.insert(id.clone()) {
        return Err(format!("模型配置 id 重复：{id}"));
    }
    let kind = o
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("openai-compatible");
    if kind != "openai-compatible" && kind != "ollama" {
        return Err("模型服务类型不合法".to_string());
    }
    let base_url = o
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    validate_base_url(&base_url)?;
    let model = o
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if model.is_empty() {
        return Err("模型名不能为空（例如 gpt-4o-mini 或 qwen2.5:7b）".to_string());
    }
    let supports_tools = o.get("supportsTools").and_then(Value::as_bool) == Some(true);
    let history_chars = optional_int(
        o.get("historyChars"),
        HISTORY_CHARS_MIN,
        HISTORY_CHARS_MAX,
        "历史预算需为 2000–200000 的整数（留空 = 默认 8000）",
    )?;
    let context_window = optional_int(
        o.get("contextWindow"),
        CONTEXT_WINDOW_MIN,
        CONTEXT_WINDOW_MAX,
        "上下文窗口需为 1024–2000000 tokens 的整数（留空 = 不启用 token 预算）",
    )?;
    let max_output_tokens = optional_int(
        o.get("maxOutputTokens"),
        MAX_OUTPUT_TOKENS_MIN,
        MAX_OUTPUT_TOKENS_MAX,
        "输出上限需为 16–131072 tokens 的整数（留空 = 不设 max_tokens）",
    )?;
    if let (Some(w), Some(out)) = (context_window, max_output_tokens) {
        if out >= w {
            return Err("输出上限必须小于上下文窗口".to_string());
        }
    }
    let token_budget = optional_int(
        o.get("tokenBudget"),
        TOKEN_BUDGET_MIN,
        TOKEN_BUDGET_MAX,
        "token 上限需为 100–10000000 的整数（留空 = 不限）",
    )?;
    let has_input = o.get("inputPricePerM").is_some_and(|v| !v.is_null());
    let has_output = o.get("outputPricePerM").is_some_and(|v| !v.is_null());
    let (input_price_per_m, output_price_per_m) = if has_input || has_output {
        if !has_input || !has_output {
            return Err(
                "输入 / 输出单价需同时填写（每百万 token 价格，都留空 = 不显示费用）".to_string(),
            );
        }
        let read_price = |name: &str| -> Result<f64, String> {
            let n = o
                .get(name)
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite() && (0.0..=PRICE_MAX).contains(n))
                .ok_or_else(|| "单价需为 0–1,000,000 的数字（每百万 token）".to_string())?;
            Ok(n)
        };
        (
            Some(read_price("inputPricePerM")?),
            Some(read_price("outputPricePerM")?),
        )
    } else {
        (None, None)
    };
    let currency = o
        .get("currency")
        .and_then(Value::as_str)
        .filter(|c| *c == "USD" || *c == "CNY")
        .map(str::to_string);
    let usage_stream = if o.get("usageStream").and_then(Value::as_bool) == Some(false) {
        Some(false)
    } else {
        None
    };
    Ok(AiProviderOut {
        id,
        kind: kind.to_string(),
        base_url,
        model,
        supports_tools,
        history_chars,
        context_window,
        max_output_tokens,
        token_budget,
        usage_stream,
        currency,
        input_price_per_m,
        output_price_per_m,
    })
}

fn clean_budget(v: &Value) -> Result<AiBudgetOut, String> {
    let o = v.as_object();
    let read = |name: &str| -> Result<Option<u32>, String> {
        let raw = o.and_then(|m| m.get(name));
        optional_int(
            raw,
            TOKEN_BUDGET_MIN,
            TOKEN_BUDGET_MAX,
            "预算需为 100–10000000 的整数（留空 = 不限）",
        )
    };
    Ok(AiBudgetOut {
        global_token_budget: read("globalTokenBudget")?,
        monthly_token_budget: read("monthlyTokenBudget")?,
        task_token_budget: read("taskTokenBudget")?,
    })
}

/// F-41：校验并规范化整份 AI 设置（与 TS `checkDraft` / `serializeAiDoc` 同口径）。
pub(crate) fn normalize_settings(
    providers: &[Value],
    auto_correct: bool,
    budget: &Value,
) -> Result<AiSettingsOut, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for p in providers {
        out.push(clean_provider(p, &mut seen)?);
    }
    Ok(AiSettingsOut {
        providers: out,
        auto_correct,
        budget: clean_budget(budget)?,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AiDocOut<'a> {
    providers: &'a [AiProviderOut],
    #[serde(skip_serializing_if = "is_false")]
    auto_correct: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    global_token_budget: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    monthly_token_budget: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    task_token_budget: Option<u32>,
}

fn is_false(b: &bool) -> bool {
    !*b
}

pub(crate) fn serialize_settings(out: &AiSettingsOut) -> String {
    let doc = AiDocOut {
        providers: &out.providers,
        auto_correct: out.auto_correct,
        global_token_budget: out.budget.global_token_budget,
        monthly_token_budget: out.budget.monthly_token_budget,
        task_token_budget: out.budget.task_token_budget,
    };
    serde_json::to_string(&doc).unwrap_or_else(|_| r#"{"providers":[]}"#.to_string())
}

/// F-41：桌面端 AI 设置写路径 —— 校验 + 规范化 + 原子落盘，返回权威文档。
#[tauri::command]
pub fn ai_settings_save(
    app: AppHandle,
    providers: Vec<Value>,
    auto_correct: bool,
    budget: Value,
) -> Result<AiSettingsOut, String> {
    let out = normalize_settings(&providers, auto_correct, &budget)?;
    write_doc_raw(&app, SETTINGS_DOC, &serialize_settings(&out))?;
    Ok(out)
}

#[cfg(test)]
#[path = "settings_tests.rs"]
mod save_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_usage_stream缺省true_关闭false() {
        let old: ProviderCfg = serde_json::from_str(
            r#"{"id":"p","kind":"openai-compatible","baseUrl":"https://x","model":"m"}"#,
        )
        .expect("旧配置应当能解析");
        assert!(old.usage_stream, "缺键按 true（保持 F-32 行为）");
        let off: ProviderCfg = serde_json::from_str(
            r#"{"id":"p","kind":"openai-compatible","baseUrl":"https://x","model":"m","usageStream":false}"#,
        )
        .expect("关闭 usage 的配置应当能解析");
        assert!(!off.usage_stream);
    }
}
