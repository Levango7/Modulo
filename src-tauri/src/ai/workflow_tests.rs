use super::*;
use serde_json::json;

fn flow(id: &str, name: &str, step_count: usize) -> Value {
    let steps: Vec<Value> = (0..step_count)
        .map(|i| json!({ "id": format!("{id}-s{i}"), "prompt": format!("第{i}步") }))
        .collect();
    json!({
        "id": id,
        "name": name,
        "steps": steps,
        "providerId": "p1",
        "createdAt": 1700000000
    })
}

fn run(id: &str, flow_id: &str, status: &str) -> Value {
    json!({
        "id": id,
        "flowId": flow_id,
        "at": 1700000001,
        "status": status,
        "steps": [{ "stepId": "s1", "text": "产出" }]
    })
}

#[test]
fn 合法快照规范化并序列化成落盘形状() {
    let out = normalize_workflow(
        &[json!({
            "id": "w1",
            "name": "  搜集再归纳  ",
            "steps": [
                { "id": "s1", "prompt": " 先搜 " },
                { "id": "s2", "prompt": " 再归纳 " }
            ],
            "providerId": "p1",
            "createdAt": 1700000000
        })],
        &[json!({
            "id": "r1",
            "flowId": "w1",
            "at": 1700000001,
            "status": "ok",
            "steps": [
                { "stepId": "s1", "text": "产出" },
                { "stepId": "s2", "text": "结论", "error": " 第 2 步失败 " }
            ],
            "error": " 第 2 步没跑通 "
        })],
    );
    assert_eq!(out.flows.len(), 1);
    let f = &out.flows[0];
    assert_eq!(f.id, "w1");
    assert_eq!(f.name, "搜集再归纳");
    assert_eq!(f.steps.len(), 2);
    assert_eq!(f.steps[0].prompt, "先搜");
    assert_eq!(f.steps[1].prompt, "再归纳");
    assert_eq!(f.provider_id, "p1");
    assert_eq!(f.created_at, json!(1700000000));
    let r = &out.runs[0];
    assert_eq!(r.id, "r1");
    assert_eq!(r.flow_id, "w1");
    assert_eq!(r.at, json!(1700000001));
    assert_eq!(r.status, "ok");
    assert_eq!(r.steps[1].error.as_deref(), Some("第 2 步失败"));
    assert_eq!(r.error.as_deref(), Some("第 2 步没跑通"));

    assert_eq!(
        serialize_workflow(&out),
        r#"{"schemaVersion":1,"flows":[{"id":"w1","name":"搜集再归纳","steps":[{"id":"s1","prompt":"先搜"},{"id":"s2","prompt":"再归纳"}],"providerId":"p1","createdAt":1700000000}],"runs":[{"id":"r1","flowId":"w1","at":1700000001,"status":"ok","steps":[{"stepId":"s1","text":"产出"},{"stepId":"s2","text":"结论","error":"第 2 步失败"}],"error":"第 2 步没跑通"}]}"#
    );
}

#[test]
fn flow清洗逐条丢弃并截断上限() {
    let long_name = "名".repeat(50);
    let mut many_steps = flow("w6", "多步", 7);
    many_steps["steps"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "id": "w6-s6", "prompt": "第7步" }));
    // 重复 step id / 空 prompt / 非对象混进 steps：合法步前 6 步先满，后面被 break
    many_steps["steps"][1] = json!({ "id": "w6-s0", "prompt": "重复 id" });
    let mut short = flow("w-short", "只有一步", 1);
    short["steps"] = json!([{ "id": "x", "prompt": "一步" }]);
    let flows = vec![
        json!("不是对象"),
        json!({ "id": "w-badsteps", "name": "坏步", "steps": "nope" }),
        json!({ "id": "w1", "name": "第一条", "steps": [{ "id": "a", "prompt": "甲" }, { "id": "b", "prompt": "乙" }] }),
        flow("w1", "重复 id", 2),
        flow("w2", "  ", 2),
        flow("w3", &long_name, 2),
        short,
        many_steps,
        flow("w4", "第四条", 2),
        flow("w5", "第五条", 2),
        flow("w7", "第七条", 2),
        flow("w8", "第八条", 2),
    ];
    let out = normalize_workflow(&flows, &[]);
    // 有效：w1, w3, w6, w4, w5, w7；w8 被 6 条上限截掉
    let ids: Vec<&str> = out.flows.iter().map(|f| f.id.as_str()).collect();
    assert_eq!(ids, vec!["w1", "w3", "w6", "w4", "w5", "w7"]);
    assert_eq!(out.flows[1].name, "名".repeat(WORKFLOW_NAME_MAX));
    // 重复 step id 被丢（7 条输入里 1 条重复，剩 6 条有效）；不重复
    assert_eq!(out.flows[2].steps.len(), 6);
    let mut seen = HashSet::new();
    for s in &out.flows[2].steps {
        assert!(seen.insert(s.id.clone()), "step id 不应重复：{}", s.id);
    }
    assert_eq!(out.flows[2].steps[0].prompt, "第0步");

    // providerId / createdAt 缺省与坏值回退
    let out2 = normalize_workflow(
        &[json!({
            "id": "wx",
            "name": "回退",
            "steps": [{ "id": "s1", "prompt": "甲" }, { "id": "s2", "prompt": "乙" }],
            "providerId": 7,
            "createdAt": "昨天"
        })],
        &[],
    );
    assert_eq!(out2.flows[0].provider_id, "");
    assert_eq!(out2.flows[0].created_at, json!(0));
}

#[test]
fn run清洗逐条丢弃并截断上限() {
    let runs = vec![
        json!("不是对象"),
        json!({ "id": "r-empty-flow", "flowId": "", "status": "ok" }),
        json!({ "id": "r-bad-status", "flowId": "w1", "status": "running" }),
        json!({
            "flowId": "w1",
            "at": "昨天",
            "status": "error",
            "steps": [
                "坏步",
                { "text": "缺 stepId" },
                { "stepId": "", "text": 123, "error": 456 },
                { "stepId": "s2", "text": "第二步", "error": "（地址已隐去）" }
            ],
            "error": "   "
        }),
        json!({ "id": "r-ok", "flowId": "w1", "status": "ok", "steps": "nope" }),
    ];
    let out = normalize_workflow(&[], &runs);
    assert_eq!(out.runs.len(), 2);
    assert_eq!(out.runs[0].id, "wf-run-fallback-3");
    assert_eq!(out.runs[0].flow_id, "w1");
    assert_eq!(out.runs[0].at, json!(0));
    assert_eq!(out.runs[0].steps.len(), 2);
    assert_eq!(out.runs[0].steps[0].step_id, "");
    assert_eq!(out.runs[0].steps[0].text, "");
    assert_eq!(out.runs[0].steps[0].error, None);
    assert_eq!(
        out.runs[0].steps[1].error.as_deref(),
        Some(RUN_ERROR_HIDDEN)
    );
    assert_eq!(out.runs[0].error.as_deref(), Some(RUN_ERROR_HIDDEN));
    assert_eq!(out.runs[1].id, "r-ok");
    assert!(out.runs[1].steps.is_empty());

    // 上限 20：多给 3 条只留前 20
    let many: Vec<Value> = (0..23).map(|i| run(&format!("r{i}"), "w1", "ok")).collect();
    let out2 = normalize_workflow(&[], &many);
    assert_eq!(out2.runs.len(), WORKFLOW_RUNS_MAX);
    assert_eq!(out2.runs[19].id, "r19");
}

#[test]
fn error收窄占位兜底与码点截断() {
    assert_eq!(clip_error("   "), RUN_ERROR_HIDDEN);
    assert_eq!(clip_error("（地址已隐去）"), RUN_ERROR_HIDDEN);
    assert_eq!(clip_error("（地址已隐去）（路径已隐去）"), RUN_ERROR_HIDDEN);
    let exact = "a".repeat(RUN_ERROR_MAX);
    assert_eq!(clip_error(&exact), exact);
    let over = "a".repeat(RUN_ERROR_MAX + 1);
    assert_eq!(
        clip_error(&over),
        format!("{}…（错误信息已截断）", "a".repeat(RUN_ERROR_MAX))
    );
    // 截断点落在占位符内部：回退到占位符之前，不输出半个「（地址已」
    let boundary = format!("{}（地址已隐去）tail", "a".repeat(295));
    assert_eq!(
        clip_error(&boundary),
        format!("{}…（错误信息已截断）", "a".repeat(295))
    );
}
