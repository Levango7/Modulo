use super::*;
use serde_json::json;

fn task(id: &str, prompt: &str, time: &str) -> Value {
    json!({
        "id": id,
        "prompt": prompt,
        "time": time,
        "providerId": "p1",
        "enabled": true,
        "createdAt": 1700000000
    })
}

#[test]
fn f48_合法快照规范化并序列化成落盘形状() {
    let out = normalize_cron(
        &[json!({
            "id": "c1",
            "prompt": " 每日报告 ",
            "time": " 09:30 ",
            "weekday": [5, 1, 1, 9, -1],
            "monthday": 1,
            "providerId": "p1",
            "enabled": false,
            "createdAt": 1700000000
        })],
        &[
            json!({
                "id": "r1",
                "taskId": "c1",
                "at": 1700000001,
                "status": "ok",
                "text": "结果",
                "error": "不该存在",
                "convId": "conv-1"
            }),
            json!({
                "taskId": "c1",
                "at": "x",
                "status": "missed",
                "error": "  错过了  ",
                "convId": ""
            }),
        ],
        "2026-10-21",
        &[json!("c1"), json!(2), json!("x")],
        &[json!(null), json!("y")],
    );
    let t = &out.tasks[0];
    assert_eq!(t.prompt, "每日报告");
    assert_eq!(t.time, "09:30");
    assert_eq!(t.weekday, Some(vec![1, 5]));
    assert_eq!(t.monthday, Some(1));
    assert!(!t.enabled);
    assert_eq!(t.created_at, json!(1700000000));
    assert_eq!(out.runs.len(), 2);
    assert_eq!(out.runs[0].error, None);
    assert_eq!(out.runs[0].conv_id.as_deref(), Some("conv-1"));
    assert_eq!(out.runs[1].id, "r-fallback-1");
    assert_eq!(out.runs[1].at, json!(0));
    assert_eq!(out.runs[1].error.as_deref(), Some("错过了"));
    assert_eq!(out.runs[1].conv_id, None);
    assert_eq!(out.day, "2026-10-21");
    assert_eq!(out.fired, vec!["c1", "x"]);
    assert_eq!(out.missed, vec!["y"]);
    assert_eq!(
        serialize_cron(&out),
        r#"{"schemaVersion":1,"tasks":[{"id":"c1","prompt":"每日报告","time":"09:30","weekday":[1,5],"monthday":1,"providerId":"p1","enabled":false,"createdAt":1700000000}],"runs":[{"id":"r1","taskId":"c1","at":1700000001,"status":"ok","text":"结果","convId":"conv-1"},{"id":"r-fallback-1","taskId":"c1","at":0,"status":"missed","error":"错过了"}],"day":"2026-10-21","fired":["c1","x"],"missed":["y"]}"#
    );
}

#[test]
fn f48_task清洗去重与上限() {
    let rows = vec![
        json!("不是对象"),
        json!({ "id": "", "prompt": "空 id", "time": "09:00" }),
        task("c1", "  ", "09:00"),
        task("c1", "有效", "09:00"),    // 首次占 id
        task("c1", "重复 id", "10:00"), // 重复 id 丢
        task("c2", &"字".repeat(CRON_PROMPT_MAX + 1), "09:00"),
        task("c3", "坏时间", "9:5"),
        task("c4", "坏时间2", "24:00"),
        json!({ "id": "c5", "prompt": "坏 weekday", "time": "09:00", "weekday": "x" }),
        json!({ "id": "c6", "prompt": "坏 weekday2", "time": "09:00", "weekday": [7] }),
        json!({ "id": "c7", "prompt": "坏 weekday3", "time": "09:00", "weekday": [1.5] }),
        json!({ "id": "c8", "prompt": "坏 monthday", "time": "09:00", "monthday": 0 }),
        json!({ "id": "c9", "prompt": "坏 monthday2", "time": "09:00", "monthday": 32 }),
        json!({ "id": "c10", "prompt": "坏 monthday3", "time": "09:00", "monthday": null }),
        json!({ "id": "c11", "prompt": "缺省回退", "time": " 08:05 ", "weekday": [9, 1], "monthday": null }),
        json!({ "id": "c12", "prompt": "每日", "time": "09:00", "weekday": [] }),
        json!({ "id": "c13", "prompt": "每\u{200B}日", "time": "09:00" }), // 零宽剥离后与 c12 同槽
        json!({ "id": "c14", "prompt": "缺省回退", "time": "08:05" }),
    ];
    let out = normalize_cron(&rows, &[], "", &[], &[]);
    let ids: Vec<&str> = out.tasks.iter().map(|t| t.id.as_str()).collect();
    // c1 占位（"有效"）；c8/c9/c10 null monthday 坏；c11 因 monthday:null 应丢；c12 保留、c13 同槽丢；c14 与 c11 不同（c11 坏）
    assert_eq!(ids, vec!["c1", "c12", "c14"]);
    let c1 = &out.tasks[0];
    assert_eq!(c1.provider_id, "p1");
    assert!(c1.enabled);
    // c12 缺省 weekday 空数组 → 不写键；没有 providerId/enabled/createdAt 时回默认
    assert_eq!(out.tasks[1].weekday, None);
    assert_eq!(out.tasks[1].provider_id, "");
    assert_eq!(out.tasks[2].weekday, None);
    assert_eq!(out.tasks[2].time, "08:05");
    assert_eq!(out.tasks[2].monthday, None);

    // 缺省字段回退（没有 providerId/enabled/createdAt）
    let out2 = normalize_cron(
        &[json!({ "id": "x", "prompt": "p", "time": "00:00", "weekday": [1, 9] })],
        &[],
        "",
        &[],
        &[],
    );
    assert_eq!(out2.tasks[0].weekday, Some(vec![1]));
    assert_eq!(out2.tasks[0].provider_id, "");
    assert!(out2.tasks[0].enabled);
    assert_eq!(out2.tasks[0].created_at, json!(0));

    // 上限 8：10 条唯一任务只留前 8
    let many: Vec<Value> = (0..10)
        .map(|i| task(&format!("m{i}"), &format!("任务{i}"), "09:00"))
        .collect();
    let out3 = normalize_cron(&many, &[], "", &[], &[]);
    assert_eq!(out3.tasks.len(), CRON_MAX_TASKS);
    assert_eq!(out3.tasks[7].id, "m7");
}

#[test]
fn f48_run清洗与上限() {
    let rows = vec![
        json!("不是对象"),
        json!({ "id": "r-null-task", "status": "ok" }),
        json!({ "id": "r-bad-status", "taskId": "c1", "status": "running" }),
        json!({
            "taskId": "c1",
            "at": "昨天",
            "status": "ok",
            "text": 123,
            "error": "ok 不该带错误",
            "convId": ""
        }),
        json!({
            "taskId": "c1",
            "at": 5,
            "status": "error",
            "text": "半截",
            "error": "（地址已隐去）"
        }),
        json!({
            "id": "r-long",
            "taskId": "c1",
            "at": 6,
            "status": "missed",
            "error": "a"
        }),
    ];
    let out = normalize_cron(&[], &rows, "", &[], &[]);
    assert_eq!(out.runs.len(), 3);
    let r0 = &out.runs[0];
    assert_eq!(r0.id, "r-fallback-3");
    assert_eq!(r0.task_id, "c1");
    assert_eq!(r0.at, json!(0));
    assert_eq!(r0.status, "ok");
    assert_eq!(r0.text, None);
    assert_eq!(r0.error, None);
    assert_eq!(r0.conv_id, None);
    assert_eq!(out.runs[1].error.as_deref(), Some(RUN_ERROR_HIDDEN));
    assert_eq!(out.runs[1].text.as_deref(), Some("半截"));
    assert_eq!(out.runs[2].id, "r-long");

    let many: Vec<Value> = (0..23)
        .map(|i| json!({ "id": format!("r{i}"), "taskId": "c1", "status": "missed" }))
        .collect();
    let out2 = normalize_cron(&[], &many, "", &[], &[]);
    assert_eq!(out2.runs.len(), CRON_RUNS_MAX);
    assert_eq!(out2.runs[19].id, "r19");
}

#[test]
fn f48_sched字段只留字符串且day原样保留() {
    let out = normalize_cron(
        &[],
        &[],
        "任意 day",
        &[json!("a"), json!(1), json!("b")],
        &[json!("m1"), json!(null), json!(true), json!("m2")],
    );
    assert_eq!(out.day, "任意 day");
    assert_eq!(out.fired, vec!["a", "b"]);
    assert_eq!(out.missed, vec!["m1", "m2"]);
    let empty = normalize_cron(&[], &[], "", &[], &[]);
    assert_eq!(empty.day, "");
    assert!(empty.fired.is_empty());
    assert!(empty.missed.is_empty());
}
