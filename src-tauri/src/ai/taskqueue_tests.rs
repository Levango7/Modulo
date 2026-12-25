use super::*;
use serde_json::json;

fn task(id: &str, goal: &str, at: i64) -> QueuedTask {
    QueuedTask {
        id: id.to_string(),
        goal: goal.to_string(),
        provider_id: "p1".to_string(),
        thinking: "off".to_string(),
        created_at: at,
        accept: None,
    }
}

#[test]
fn 解析清洗去重截断上限与序列化往返() {
    let raw = json!({
        "schemaVersion": 1,
        "items": [
            { "id": "q1", "goal": "  第一件  ", "providerId": "p1", "thinking": "off", "createdAt": 5.9, "accept": { "kind": "tool", "tool": "todo_add" } },
            { "id": "q1", "goal": "重号", "providerId": "p1", "thinking": "off", "createdAt": 1 },
            { "id": "q2", "goal": "坏验收", "providerId": "p1", "thinking": "off", "createdAt": 1, "accept": { "kind": "tool", "tool": "bad name" } },
            "坏条目",
            { "id": " ", "goal": "空 id", "providerId": "p1", "thinking": "off", "createdAt": 1 },
            { "id": "q3", "goal": "   ", "providerId": "p1", "thinking": "off", "createdAt": 1 },
            { "id": "q4", "goal": "长文", "providerId": "p1", "thinking": "off", "createdAt": 1 },
            { "id": "q5", "goal": "五", "providerId": "p1", "thinking": "off", "createdAt": 1 },
            { "id": "q6", "goal": "六", "providerId": "p1", "thinking": "off", "createdAt": 1 },
            { "id": "q7", "goal": "七", "providerId": "p1", "thinking": "off", "createdAt": 1 },
        ]
    });
    let items = parse_queue_doc(Some(&raw.to_string()));
    assert_eq!(items.len(), TASK_QUEUE_MAX);
    assert_eq!(items[0].goal, "第一件");
    assert_eq!(items[0].created_at, 5);
    assert_eq!(
        items[0].accept,
        Some(TaskAcceptance::Tool {
            tool: "todo_add".to_string()
        })
    );
    assert_eq!(items[1].id, "q2");
    assert_eq!(items[1].accept, None);

    let doc: Value = serde_json::from_str(&serialize_queue_doc(&items)).unwrap();
    assert_eq!(doc["schemaVersion"], 1);
    assert_eq!(doc["items"][0]["providerId"], "p1");
    assert_eq!(doc["items"][0]["accept"]["kind"], "tool");
    assert!(doc["items"][1].get("accept").is_none());

    assert!(parse_queue_doc(None).is_empty());
    assert!(parse_queue_doc(Some("{oops")).is_empty());
    assert!(parse_queue_doc(Some(r#"{"schemaVersion":2,"items":[]}"#)).is_empty());
}

#[test]
fn 入队校验上限验收收窄与删除取队首() {
    let items = vec![task("q1", "第一件", 5)];
    let added = enqueue_task(
        &items,
        "  第二件  ",
        "p1",
        "off",
        Some(&json!({"kind":"artifact","artifact":"todo"})),
        "q2",
        9_500,
    )
    .unwrap();
    assert_eq!(added.len(), 2);
    assert_eq!(added[1].goal, "第二件");
    assert_eq!(added[1].created_at, 9);
    assert_eq!(
        added[1].accept,
        Some(TaskAcceptance::Artifact {
            artifact: "todo".to_string()
        })
    );
    assert!(enqueue_task(&items, "   ", "p1", "off", None, "q2", 1).is_none());
    assert!(enqueue_task(&items, "x", "p1", "off", None, "  ", 1).is_none());
    let full = vec![
        task("a", "1", 1),
        task("b", "2", 1),
        task("c", "3", 1),
        task("d", "4", 1),
        task("e", "5", 1),
    ];
    assert!(enqueue_task(&full, "x", "p1", "off", None, "q6", 1).is_none());

    assert!(remove_item(&items, "gone").is_none());
    assert_eq!(remove_item(&items, "q1").unwrap().len(), 0);
    let (head, rest) = take_next(&items).unwrap();
    assert_eq!(head.id, "q1");
    assert!(rest.is_empty());
    assert!(take_next(&[]).is_none());

    assert_eq!(
        clean_acceptance(&json!({"kind":"any_tool"})),
        Some(TaskAcceptance::AnyTool)
    );
    assert_eq!(
        clean_acceptance(&json!({"kind":"tool","artifact":"x"})),
        None
    );
    assert_eq!(clean_acceptance(&json!({"kind":"other"})), None);
    assert_eq!(clean_acceptance(&json!("x")), None);
    let long = "a".repeat(ACCEPT_NAME_MAX + 1);
    assert_eq!(
        clean_acceptance(&json!({"kind":"artifact","artifact": long})),
        None
    );
}
