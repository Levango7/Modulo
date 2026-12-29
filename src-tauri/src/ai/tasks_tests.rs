use super::*;
use serde_json::json;

fn base_task(id: &str, updated: u64) -> Value {
    json!({
        "id": id,
        "goal": format!("目标 {id}"),
        "createdAt": 1,
        "updatedAt": updated,
        "status": "done",
        "conversationId": null,
        "runs": []
    })
}

fn value_of(t: &TaskOut) -> Value {
    serde_json::to_value(t).unwrap()
}

#[test]
fn 任务清洗_坏条目逐条丢弃_排序并按五十封顶() {
    let mut raw: Vec<Value> = (0..55)
        .map(|i| base_task(&format!("t{i}"), i as u64 + 1))
        .collect();
    raw.push(json!({ "id": "no-goal", "goal": "  ", "createdAt": 1, "status": "done" }));
    raw.push(json!({ "id": "bad-status", "goal": "x", "createdAt": 1, "status": "paused" }));
    raw.push(json!({ "id": "neg-created", "goal": "x", "createdAt": -1, "status": "done" }));
    let out = normalize_tasks(&raw);
    assert_eq!(out.len(), TASKS_MAX);
    assert_eq!(out[0].id, "t54");
    assert_eq!(out[49].id, "t5");

    // 目标 trim + 截 200 码点；updatedAt 缺失回落 createdAt；状态 / 会话空串处理
    let one = normalize_tasks(&[json!({
        "id": "  t1  ",
        "goal": format!("  {}  ", "字".repeat(205)),
        "createdAt": 5,
        "status": "running",
        "conversationId": "",
        "runs": []
    })]);
    assert_eq!(one[0].id, "t1");
    assert_eq!(one[0].goal.chars().count(), 200);
    assert_eq!(one[0].updated_at, JNum::Int(5));
    assert_eq!(one[0].conversation_id, None);
    let v = value_of(&one[0]);
    assert_eq!(v["conversationId"], Value::Null);
}

#[test]
fn 富任务快照清洗_工具轨迹_计划_产物_更正_验收_核验_节点预留字段() {
    let long_body = format!("第一行\r\n\u{0000}第二行{}", "甲".repeat(2100));
    let raw = json!([{
        "id": "t1",
        "goal": "  整理账本  ",
        "createdAt": 100,
        "updatedAt": 120,
        "status": "failed",
        "conversationId": "c1",
        "runs": [{
            "conversationId": "c1",
            "startedAt": 100,
            "endedAt": 110,
            "status": "done",
            "tools": [
                {
                    "name": "  todo_add  ",
                    "argsHint": "参数",
                    "ok": true,
                    "ms": 3.6,
                    "source": "builtin",
                    "resultHint": "  结果：  第一条  ",
                    "resultBody": long_body,
                    "risk": "write",
                    "approval": "always",
                    "decision": "allowed"
                },
                {
                    "name": "mcp_tool",
                    "ok": false,
                    "ms": 1,
                    "source": "mcp",
                    "resultHint": "外部结果",
                    "resultBody": "不该留下的外部正文",
                    "error": "  失败了  "
                },
                { "name": "", "ok": true, "ms": 1 },
                { "name": "bad_ms", "ok": true, "ms": -1 }
            ],
            "okTools": ["todo_add", "todo_add", "bad name", ""],
            "plan": [
                { "n": 1, "title": " 第一步 ", "actionType": "todo.add", "argsText": " {a} ", "status": "done", "error": null },
                { "n": 2, "title": "第二步", "actionType": "memory.add", "argsText": "", "status": "failed", "error": " 失败理由 " },
                { "n": 3, "title": "", "actionType": "x", "status": "proposed" },
                { "n": 4, "title": "坏状态", "actionType": "x", "status": "running" },
                { "n": 5, "title": "坏错误", "actionType": "x", "status": "failed", "error": "" }
            ],
            "rounds": 3.9,
            "executedCalls": [" 1:a ", "1:a", "", "2:b"],
            "label": "  第   一\n步 ",
            "checkpoint": {
                "round": 2.8,
                "at": 99.9,
                "pending": [" 结果一 ", "", "结果二"]
            }
        }],
        "plan": [
            { "title": " 目标一 ", "status": "doing" },
            { "title": "目标一", "status": "done" },
            { "title": "目标二", "status": "weird" }
        ],
        "artifacts": [
            {
                "id": "a2", "kind": " todo.add ", "label": "  记一笔：  买咖啡 ",
                "at": 101, "via": "act", "tool": " todo_add ", "runStartedAt": 100,
                "target": { "kind": "todo", "id": " todo-1 ", "card": " todo_card " }
            },
            {
                "id": "a9", "kind": "memory.add", "label": "再记一笔", "at": 102,
                "target": { "kind": "todo", "id": "todo-1" }, "revises": "a2"
            },
            { "id": "a9", "kind": "memory.add", "label": "重号补发", "at": 103 }
        ],
        "corrections": [
            { "id": "c1", "artifactId": "a2", "text": "  补充  说明 ", "at": 104 },
            { "id": "c2", "artifactId": "a404", "text": "孤儿更正", "at": 105 }
        ],
        "usage": { "totalTokens": 123 },
        "verification": { "ok": false, "reason": "  核验  未过 ", "at": 106 },
        "accept": { "kind": "tool", "tool": " todo_add " },
        "correctionUsed": true,
        "owner": "node-1",
        "revision": 2.5,
        "externalRunId": "ext-1"
    }]);

    let out = normalize_tasks(raw.as_array().unwrap());
    assert_eq!(out.len(), 1);
    let t = &out[0];
    let v = value_of(t);
    assert_eq!(v["id"], "t1");
    assert_eq!(v["goal"], "整理账本");
    assert_eq!(v["status"], "failed");
    assert_eq!(v["conversationId"], "c1");
    assert_eq!(v["accept"], json!({ "kind": "tool", "tool": "todo_add" }));
    assert_eq!(v["usage"], json!({ "totalTokens": 123 }));
    assert_eq!(v["correctionUsed"], true);
    assert_eq!(v["owner"], "node-1");
    assert_eq!(v["revision"], 2.5);
    assert_eq!(v["externalRunId"], "ext-1");
    assert_eq!(
        v["verification"],
        json!({ "ok": false, "reason": "核验 未过", "at": 106 })
    );
    assert_eq!(
        v["plan"],
        json!([
            { "id": "s1", "title": "目标一", "status": "doing" },
            { "id": "s2", "title": "目标二", "status": "todo" }
        ])
    );

    let run = &v["runs"][0];
    assert_eq!(run["startedAt"], 100);
    assert_eq!(run["endedAt"], 110);
    assert_eq!(run["rounds"], 3);
    assert_eq!(run["label"], "第 一 步");
    assert_eq!(run["executedCalls"], json!(["1:a", "2:b"]));
    assert_eq!(run["okTools"], json!(["todo_add"]));
    assert_eq!(
        run["checkpoint"],
        json!({
            "round": 2,
            "pending": [" 结果一 ", "结果二"],
            "at": 99
        })
    );
    let tools = run["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 2);
    assert_eq!(tools[0]["name"], "todo_add");
    assert_eq!(tools[0]["ms"], 4);
    assert_eq!(tools[0]["resultHint"], "结果：第一条");
    assert_eq!(tools[0]["resultTruncated"], true);
    let body = tools[0]["resultBody"].as_str().unwrap();
    assert!(body.starts_with("第一行\n第二行"));
    assert_eq!(body.chars().count(), TOOL_TRACE_BODY_MAX);
    assert_eq!(tools[1]["source"], "mcp");
    assert!(tools[1].get("resultBody").is_none());
    assert_eq!(tools[1]["error"], "失败了");
    assert_eq!(run["plan"].as_array().unwrap().len(), 2);
    assert_eq!(run["plan"][0]["n"], 1);
    assert_eq!(run["plan"][0]["title"], "第一步");
    assert_eq!(run["plan"][0]["argsText"], " {a} ");
    assert_eq!(run["plan"][1]["n"], 2);
    assert_eq!(run["plan"][1]["error"], "失败理由");

    let arts = v["artifacts"].as_array().unwrap();
    assert_eq!(arts.len(), 3);
    assert_eq!(arts[0]["id"], "a2");
    assert_eq!(arts[0]["kind"], "todo.add");
    assert_eq!(arts[0]["label"], "记一笔：买咖啡");
    assert_eq!(arts[0]["via"], "act");
    assert_eq!(arts[0]["tool"], "todo_add");
    assert_eq!(arts[0]["runStartedAt"], 100);
    assert_eq!(
        arts[0]["target"],
        json!({ "kind": "todo", "id": "todo-1", "card": "todo_card" })
    );
    // 第二条保留 a9 并连上前项 a2；第三条重号 a9 补发下一个号 a10
    assert_eq!(arts[1]["id"], "a9");
    assert_eq!(arts[1]["revises"], "a2");
    assert_eq!(arts[2]["id"], "a10");
    let corr = v["corrections"].as_array().unwrap();
    assert_eq!(corr.len(), 1);
    assert_eq!(
        corr[0],
        json!({ "id": "c1", "artifactId": "a2", "text": "补充 说明", "at": 104 })
    );
}

#[test]
fn 产物编号稳定_修订链只认同目标前项_孤儿更正丢弃() {
    let raw = json!([{
        "id": "t1", "goal": "g", "createdAt": 1, "status": "done", "runs": [],
        "artifacts": [
            { "id": "a5", "kind": "note.add", "label": "一", "at": 1, "target": { "kind": "card", "id": "note" } },
            { "kind": "note.add", "label": "二", "at": 2, "target": { "kind": "card", "id": "note" }, "revises": "a5" },
            { "id": "a5", "kind": "note.add", "label": "重号", "at": 3 },
            { "id": "bad", "kind": "note.add", "label": "坏号", "at": 4 },
            { "id": "a7", "kind": "note.add", "label": "前向引用", "at": 5, "target": { "kind": "card", "id": "note" }, "revises": "a8" },
            { "id": "a8", "kind": "note.add", "label": "跨目标", "at": 6, "target": { "kind": "card", "id": "other" }, "revises": "a5" }
        ],
        "corrections": [
            { "id": "c1", "artifactId": "a5", "text": "好", "at": 1 },
            { "id": "c2", "artifactId": "missing", "text": "孤儿", "at": 2 },
            { "id": "c1", "artifactId": "a5", "text": "重号", "at": 3 }
        ]
    }]);
    let out = normalize_tasks(raw.as_array().unwrap());
    let v = value_of(&out[0]);
    let arts = v["artifacts"].as_array().unwrap();
    assert_eq!(arts.len(), 6);
    assert_eq!(arts[0]["id"], "a5");
    assert_eq!(arts[1]["id"], "a9");
    assert_eq!(arts[1]["revises"], "a5");
    assert_eq!(arts[2]["id"], "a10");
    assert_eq!(arts[3]["id"], "a11");
    // a7 前向引用 a8：坏链丢 revises；a8 跨目标引用 a5：也丢
    assert!(arts[4].get("revises").is_none());
    assert!(arts[5].get("revises").is_none());
    let corr = v["corrections"].as_array().unwrap();
    assert_eq!(corr.len(), 2);
    assert_eq!(corr[0]["id"], "c1");
    assert_eq!(corr[1]["id"], "c3");
}

#[test]
fn 坏验收条件_坏用量_坏核验_坏运行与旧字段兼容() {
    let raw = json!([
        {
            "id": "t1", "goal": "g", "createdAt": 1, "status": "done", "runs": [
                { "startedAt": 1, "status": "done", "tools": [] },
                { "startedAt": "bad", "status": "done" },
                { "startedAt": 1, "status": "queued" }
            ],
            "accept": { "kind": "tool", "tool": "bad name!" },
            "usage": { "totalTokens": 1.5 },
            "verification": { "ok": "yes", "at": 1 },
            "plan": "not-array",
            "artifacts": "not-array",
            "corrections": "not-array"
        },
        {
            "id": "t2", "goal": "g", "createdAt": 1, "status": "done", "runs": [],
            "accept": { "kind": "artifact", "artifact": "todo.add" },
            "usage": { "totalTokens": 9007199254740992u64 },
            "verification": { "ok": true, "reason": "  ", "at": 2 }
        }
    ]);
    let out = normalize_tasks(raw.as_array().unwrap());
    assert_eq!(out.len(), 2);
    let v1 = value_of(out.iter().find(|t| t.id == "t1").unwrap());
    assert_eq!(v1["runs"].as_array().unwrap().len(), 1);
    assert!(v1.get("accept").is_none());
    assert!(v1.get("usage").is_none());
    assert!(v1.get("verification").is_none());
    assert!(v1.get("plan").is_none());
    assert!(v1.get("artifacts").is_none());
    assert!(v1.get("corrections").is_none());
    let v2 = value_of(out.iter().find(|t| t.id == "t2").unwrap());
    assert_eq!(
        v2["accept"],
        json!({ "kind": "artifact", "artifact": "todo.add" })
    );
    // 超过安全整数（2^53）的用量整个丢掉
    assert!(v2.get("usage").is_none());
    assert_eq!(
        v2["verification"],
        json!({ "ok": true, "reason": null, "at": 2 })
    );
}

#[test]
fn 读档切片上限_轨迹只扫尾部_成功工具名与幂等键封顶() {
    let tools: Vec<Value> = (0..25)
        .map(|i| json!({ "name": format!("t{i}"), "ok": true, "ms": i }))
        .collect();
    let calls: Vec<Value> = (0..150).map(|i| json!(format!("k{i}"))).collect();
    let ok_tools: Vec<Value> = (0..40).map(|i| json!(format!("tool_{i}"))).collect();
    let raw = json!([{
        "id": "t1", "goal": "g", "createdAt": 1, "status": "done",
        "runs": [{
            "startedAt": 1, "status": "done", "tools": tools, "executedCalls": calls,
            "okTools": ok_tools
        }]
    }]);
    let out = normalize_tasks(raw.as_array().unwrap());
    let run = &value_of(&out[0])["runs"][0];
    let ts = run["tools"].as_array().unwrap();
    assert_eq!(ts.len(), 20);
    assert_eq!(ts[0]["name"], "t5");
    assert_eq!(ts[19]["name"], "t24");
    let cs = run["executedCalls"].as_array().unwrap();
    assert_eq!(cs.len(), 120);
    assert_eq!(cs[0], "k30");
    assert_eq!(cs[119], "k149");
    let oks = run["okTools"].as_array().unwrap();
    assert_eq!(oks.len(), 32);
    assert_eq!(oks[0], "tool_8");
    assert_eq!(oks[31], "tool_39");
}

#[test]
fn 任务计划与运行计划各自封顶并重排_运行计划留最近五步() {
    let task_plan: Vec<Value> = (0..15)
        .map(|i| json!({ "title": format!("步骤 {i}"), "status": if i % 2 == 0 { "done" } else { "bad" } }))
        .collect();
    let run_plan: Vec<Value> = (0..7)
        .map(|i| {
            json!({
                "n": i + 1, "title": format!("动作 {i}"), "actionType": "todo.add",
                "argsText": "a", "status": "proposed", "error": null
            })
        })
        .collect();
    let raw = json!([{
        "id": "t1", "goal": "g", "createdAt": 1, "status": "done",
        "plan": task_plan,
        "runs": [{ "startedAt": 1, "status": "done", "plan": run_plan }]
    }]);
    let out = normalize_tasks(raw.as_array().unwrap());
    let v = value_of(&out[0]);
    let tp = v["plan"].as_array().unwrap();
    assert_eq!(tp.len(), 12);
    assert_eq!(tp[0]["id"], "s1");
    assert_eq!(tp[0]["title"], "步骤 0");
    assert_eq!(tp[0]["status"], "done");
    assert_eq!(tp[1]["status"], "todo");
    let rp = v["runs"][0]["plan"].as_array().unwrap();
    assert_eq!(rp.len(), 5);
    assert_eq!(rp[0]["n"], 1);
    assert_eq!(rp[0]["title"], "动作 2");
    assert_eq!(rp[4]["n"], 5);
    assert_eq!(rp[4]["title"], "动作 6");
}

#[test]
fn 外观文本与正文安全归一() {
    // 控制符折空格 / 去 bidi / 折空白；中文冒号两侧空白收掉
    assert_eq!(artifact_one_line("  a\u{202e}： \n b  "), "a：b");
    assert_eq!(
        trace_body_text("a\r\nb\rc\u{0000}\u{202a}d\n"),
        "a\nb\ncd\n"
    );
    // 无来源的 resultHint / resultBody 一律丢（隐私边界）；非内置不存正文
    let parsed = clean_tool_trace(&json!({
        "name": "mcp_x", "ok": true, "ms": 0, "resultHint": "摘要", "resultBody": "正文"
    }))
    .unwrap();
    assert!(parsed.result_hint.is_none());
    assert!(parsed.result_body.is_none());
    // 名称 / 摘要截断
    let long = "x".repeat(500);
    let parsed = clean_tool_trace(&json!({
        "name": long, "argsHint": long, "ok": true, "ms": 1
    }))
    .unwrap();
    assert_eq!(parsed.name.chars().count(), TOOL_TRACE_NAME_MAX);
    assert_eq!(parsed.args_hint.chars().count(), TOOL_TRACE_HINT_MAX);
}

#[test]
fn 序列化文档形状与验收条件标签() {
    let out = normalize_tasks(&[json!({
        "id": "t1", "goal": "g", "createdAt": 1, "status": "done", "runs": [],
        "accept": { "kind": "any_tool" }
    })]);
    let doc: Value = serde_json::from_str(&serialize_tasks(&out)).unwrap();
    assert_eq!(doc["schemaVersion"], 1);
    assert_eq!(doc["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(doc["tasks"][0]["accept"], json!({ "kind": "any_tool" }));
}
