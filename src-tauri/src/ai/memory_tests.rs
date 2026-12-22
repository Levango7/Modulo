use super::*;
use serde_json::json;

fn entry(text: &str, id: &str, at: i64, source: Option<&str>) -> MemoryEntry {
    MemoryEntry {
        id: id.to_string(),
        text: text.to_string(),
        at: Number::from(at),
        source: source.map(str::to_string),
    }
}

fn v_entry(id: Value, text: Value, at: Value, source: Option<Value>) -> Value {
    let mut o = json!({ "id": id, "text": text, "at": at });
    if let Some(s) = source {
        o["source"] = s;
    }
    o
}

#[test]
fn 解析文档逐条清洗并封顶() {
    let raw = json!({
        "entries": [
            { "id": "a", "text": " 甲 ", "at": 5, "source": "agent" },
            { "id": "a", "text": "重号", "at": 6 },
            { "id": "", "text": "空 id", "at": 6 },
            "坏条目",
            { "id": "b", "text": "   ", "at": 7 },
            { "id": "c", "text": "乙", "at": -1, "source": "web" },
            { "id": "d", "text": "长".repeat(MEMORY_TEXT_MAX + 5).as_str(), "at": 9 },
        ]
    });
    let list = parse_memory_doc(Some(&raw.to_string()));
    assert_eq!(list.len(), 3);
    assert_eq!(list[0].text, "甲");
    assert_eq!(list[0].source.as_deref(), Some("agent"));
    assert_eq!(list[1].id, "c");
    assert_eq!(list[1].source, None);
    assert!(list[2].text.chars().count() == MEMORY_TEXT_MAX);

    assert!(parse_memory_doc(None).is_empty());
    assert!(parse_memory_doc(Some("{不是 json")).is_empty());
    assert!(parse_memory_doc(Some(r#"{"entries":"x"}"#)).is_empty());

    let many: Vec<Value> = (0..MEMORY_MAX + 5)
        .map(|i| {
            v_entry(
                json!(format!("m{i}")),
                json!(format!("条{i}")),
                json!(i),
                None,
            )
        })
        .collect();
    assert_eq!(
        parse_memory_doc(Some(&json!({ "entries": many }).to_string())).len(),
        MEMORY_MAX
    );
}

#[test]
fn 新增校验空超长去重上限并生成稳定形状() {
    let ok = add_memory(&[], "  我偏好四象限  ", 5000, Some("agent"));
    assert!(ok.rejected.is_empty());
    assert_eq!(ok.entries.len(), 1);
    assert_eq!(ok.entries[0].text, "我偏好四象限");
    assert_eq!(ok.entries[0].at, Number::from(5));
    assert_eq!(ok.entries[0].source.as_deref(), Some("agent"));
    assert_eq!(ok.entries[0].id, "m3uw"); // 5000 base36

    let empty = add_memory(&[], "   ", 1, None);
    assert_eq!(empty.rejected, vec!["要记的事是空的"]);
    let long = add_memory(&[], &"长".repeat(MEMORY_TEXT_MAX + 1), 1, None);
    assert!(long.rejected[0].contains("这一条太长"));
    assert!(long.entries.is_empty());

    let dup = add_memory(&ok.entries, "我偏好四象限", 6000, Some("manual"));
    assert_eq!(dup.rejected, vec!["这条已经记过了"]);
    // 大小写不折叠；空白折叠后判重
    let case = add_memory(&ok.entries, "API  偏好", 6000, None);
    assert!(case.rejected.is_empty());
    let case2 = add_memory(&case.entries, "api 偏好", 7000, None);
    assert!(case2.rejected.is_empty());

    // 同毫秒撞 id 时加后缀
    let again = add_memory(&ok.entries, "另一条", 5000, None);
    assert_eq!(again.entries[1].id, "m3uw-1");

    let full = vec![entry("已有", "m0", 0, None); MEMORY_MAX];
    let over = add_memory(&full, "再来一条", 1, None);
    assert!(over.rejected[0].contains("最多记 40 条"));
    assert!(over.entries.len() == MEMORY_MAX);
}

#[test]
fn 改正文保原字段并拒收坏输入() {
    let base = vec![
        entry("旧", "m1", 5, Some("agent")),
        entry("B", "m2", 6, None),
    ];
    let ok = edit_memory(&base, "m1", "  新结论  ");
    assert!(ok.rejected.is_empty());
    assert_eq!(ok.entries[0].text, "新结论");
    assert_eq!(ok.entries[0].at, Number::from(5));
    assert_eq!(ok.entries[0].source.as_deref(), Some("agent"));

    assert_eq!(
        edit_memory(&base, "m1", "  ").rejected,
        vec!["要记的事是空的"]
    );
    assert!(
        edit_memory(&base, "m1", &"长".repeat(MEMORY_TEXT_MAX + 1)).rejected[0].contains("太长")
    );
    assert_eq!(
        edit_memory(&base, "m1", "B").rejected,
        vec!["这条已经记过了"]
    );
    assert!(edit_memory(&base, "gone", "C").rejected[0].contains("已经不在了"));
    assert!(edit_memory(&base, "m1", " A ").rejected.is_empty());
}

#[test]
fn 删除与整份替换和序列化往返() {
    let base = vec![
        entry("A", "m1", 1, None),
        entry("B", "m2", 2, Some("manual")),
    ];
    let removed = remove_memory(&base, "m1");
    assert_eq!(removed.entries.len(), 1);
    assert_eq!(removed.entries[0].id, "m2");
    assert!(removed.rejected.is_empty());

    let replaced = replace_memory(&[
        v_entry(json!("m1"), json!(" 新 "), json!(5), Some(json!("agent"))),
        v_entry(json!("m1"), json!("重号"), json!(6), None),
        v_entry(json!("bad"), json!("   "), json!(7), None),
        v_entry(json!("m2"), json!(""), json!("坏时间"), Some(json!("web"))),
        v_entry(
            json!("m3"),
            json!("留"),
            json!("坏时间"),
            Some(json!("bad")),
        ),
    ]);
    assert_eq!(replaced.entries.len(), 2);
    assert_eq!(replaced.entries[0].id, "m1");
    assert_eq!(replaced.entries[0].text, "新");
    assert_eq!(replaced.entries[1].id, "m3");
    assert_eq!(replaced.entries[1].at, Number::from(0));
    assert_eq!(replaced.entries[1].source, None);

    let raw = serialize_memory_doc(&base);
    let parsed: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(parsed["schemaVersion"], 1);
    assert_eq!(parsed["entries"][0]["id"], "m1");
    assert_eq!(parsed["entries"][0]["at"], 1);
    assert!(parsed["entries"][0].get("source").is_none());
    assert_eq!(parsed["entries"][1]["source"], "manual");
    assert_eq!(parse_memory_doc(Some(&raw)), base);
}
