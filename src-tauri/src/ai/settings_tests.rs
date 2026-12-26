use super::*;
use serde_json::json;

fn provider(over: Value) -> Value {
    let mut v = json!({
        "id": "p-1",
        "kind": "openai-compatible",
        "baseUrl": "https://api.example.com/v1",
        "model": "gpt-4o-mini",
        "supportsTools": true
    });
    for (k, val) in over.as_object().unwrap() {
        v[k] = val.clone();
    }
    v
}

#[test]
fn 合法文档规范化并序列化成可回读形状() {
    let providers = vec![
        provider(json!({
            "historyChars": 16000,
            "contextWindow": 128000,
            "maxOutputTokens": 4096,
            "tokenBudget": 5000,
            "usageStream": false,
            "currency": "USD",
            "inputPricePerM": 0.5,
            "outputPricePerM": 1.5
        })),
        json!({
            "id": "local",
            "kind": "ollama",
            "baseUrl": "http://localhost:11434",
            "model": "qwen2.5:7b"
        }),
    ];
    let budget = json!({ "globalTokenBudget": 100000, "monthlyTokenBudget": 500000, "taskTokenBudget": 2000 });
    let out = normalize_settings(&providers, true, &budget).expect("合法配置应通过");
    assert_eq!(out.providers.len(), 2);
    assert_eq!(out.providers[0].history_chars, Some(16000));
    assert_eq!(out.providers[0].context_window, Some(128000));
    assert_eq!(out.providers[0].max_output_tokens, Some(4096));
    assert_eq!(out.providers[0].usage_stream, Some(false));
    assert_eq!(out.providers[0].input_price_per_m, Some(0.5));
    assert!(!out.providers[1].supports_tools);
    assert_eq!(out.pack_budget(), (Some(100000), Some(500000), Some(2000)));
    assert!(out.auto_correct);

    let raw = serialize_settings(&out);
    let doc: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(doc["autoCorrect"], true);
    assert_eq!(doc["globalTokenBudget"], 100000);
    assert_eq!(doc["providers"][0]["historyChars"], 16000);
    assert_eq!(doc["providers"][0]["contextWindow"], 128000);
    assert_eq!(doc["providers"][0]["maxOutputTokens"], 4096);
    assert_eq!(doc["providers"][0]["usageStream"], false);
    assert_eq!(doc["providers"][0]["inputPricePerM"], 0.5);
    assert!(doc["providers"][1].get("historyChars").is_none());
    // 回读：既有 ProviderCfg 仍能解析（未知字段被忽略）
    let parsed: Vec<ProviderCfg> = serde_json::from_value(doc["providers"].clone()).unwrap();
    assert_eq!(parsed[1].id, "local");
    assert_eq!(parsed[0].max_output_tokens, Some(4096));
    assert!(!parsed[0].usage_stream);

    let plain = normalize_settings(&providers[1..2], false, &json!({})).unwrap();
    let raw_plain = serialize_settings(&plain);
    let part: Value = serde_json::from_str(&raw_plain).unwrap();
    assert!(part.get("autoCorrect").is_none());
    assert!(part.get("globalTokenBudget").is_none());
    assert!(part["providers"][0].get("usageStream").is_none());
    assert!(part["providers"][0].get("inputPricePerM").is_none());
}

impl AiSettingsOut {
    fn pack_budget(&self) -> (Option<u32>, Option<u32>, Option<u32>) {
        (
            self.budget.global_token_budget,
            self.budget.monthly_token_budget,
            self.budget.task_token_budget,
        )
    }
}

#[test]
fn 非法输入逐条拒收() {
    let cases: Vec<(Value, &str)> = vec![
        (json!("不是对象"), "模型配置条目格式不对"),
        (provider(json!({ "id": "" })), "模型配置缺少 id"),
        (provider(json!({ "kind": "other" })), "模型服务类型不合法"),
        (
            provider(json!({ "baseUrl": "http://example.com" })),
            "明文 http 只允许本机地址",
        ),
        (
            provider(json!({ "baseUrl": "https://169.254.169.254/" })),
            "模型服务要么是公网",
        ),
        (provider(json!({ "model": "  " })), "模型名不能为空"),
        (
            provider(json!({ "historyChars": 1999 })),
            "历史预算需为 2000–200000",
        ),
        (
            provider(json!({ "historyChars": "x" })),
            "历史预算需为 2000–200000",
        ),
        (
            provider(json!({ "contextWindow": 1023 })),
            "上下文窗口需为 1024–2000000",
        ),
        (
            provider(json!({ "contextWindow": 2_000_001 })),
            "上下文窗口需为 1024–2000000",
        ),
        (
            provider(json!({ "maxOutputTokens": 15 })),
            "输出上限需为 16–131072",
        ),
        (
            provider(json!({ "maxOutputTokens": 131_073 })),
            "输出上限需为 16–131072",
        ),
        (
            provider(json!({ "contextWindow": 8000, "maxOutputTokens": 8000 })),
            "输出上限必须小于上下文窗口",
        ),
        (
            provider(json!({ "tokenBudget": 99 })),
            "token 上限需为 100–10000000",
        ),
        (
            provider(json!({ "inputPricePerM": 1 })),
            "输入 / 输出单价需同时填写",
        ),
        (
            provider(json!({ "inputPricePerM": 1, "outputPricePerM": -1 })),
            "单价需为 0–1,000,000",
        ),
        (
            provider(json!({ "inputPricePerM": 1, "outputPricePerM": "x" })),
            "单价需为 0–1,000,000",
        ),
    ];
    for (p, want) in cases {
        let err = normalize_settings(&[p], false, &json!({})).unwrap_err();
        assert!(err.contains(want), "期望含「{want}」，实际：{err}");
    }
    let dup = normalize_settings(
        &[provider(json!({})), provider(json!({}))],
        false,
        &json!({}),
    );
    assert!(dup.unwrap_err().contains("id 重复"));
    let bad_budget = normalize_settings(&[], false, &json!({ "taskTokenBudget": 99 }));
    assert!(bad_budget.unwrap_err().contains("预算需为 100–10000000"));
    let bad_budget2 = normalize_settings(&[], false, &json!({ "monthlyTokenBudget": 1.5 }));
    assert!(bad_budget2.unwrap_err().contains("预算需为 100–10000000"));
}
