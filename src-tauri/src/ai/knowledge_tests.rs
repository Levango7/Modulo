use super::*;
use serde_json::json;

fn doc(id: &str, name: &str, text: &str, chars: usize, truncated: bool) -> KnowledgeDoc {
    KnowledgeDoc {
        id: id.to_string(),
        name: name.to_string(),
        text: text.to_string(),
        chars,
        added_at: Number::from(5),
        truncated,
    }
}

#[test]
fn 解析资料逐条清洗并重算字数() {
    let long_name = "名".repeat(KNOWLEDGE_NAME_MAX + 10);
    let long_text = "字".repeat(KNOWLEDGE_CHARS_MAX + 10);
    let raw = json!({
        "docs": [
            { "id": "k1", "name": "  甲  ", "text": "正文", "chars": 999, "addedAt": 5, "truncated": false },
            { "id": "k1", "name": "重号", "text": "x", "chars": 1 },
            { "id": "", "name": "空 id", "text": "x" },
            "坏条目",
            { "id": "k2", "name": "   ", "text": "x" },
            { "id": "k3", "name": long_name, "text": long_text, "chars": 0, "addedAt": "x" },
            { "id": "k4", "name": "旧截断", "text": "短", "chars": 1, "addedAt": 7, "truncated": true },
        ]
    });
    let list = parse_knowledge(Some(&raw.to_string()));
    assert_eq!(list.len(), 3);
    assert_eq!(list[0].name, "甲");
    assert_eq!(list[0].chars, 2);
    assert_eq!(list[0].added_at, Number::from(5));
    assert_eq!(list[1].name.chars().count(), KNOWLEDGE_NAME_MAX);
    assert_eq!(list[1].text.chars().count(), KNOWLEDGE_CHARS_MAX);
    assert_eq!(list[1].chars, KNOWLEDGE_CHARS_MAX);
    assert_eq!(list[1].added_at, Number::from(0));
    assert!(list[1].truncated);
    assert!(list[2].truncated);
    assert!(parse_knowledge(None).is_empty());
    assert!(parse_knowledge(Some("{坏")).is_empty());
    assert!(parse_knowledge(Some(r#"{"docs":"x"}"#)).is_empty());

    let many: Vec<Value> = (0..KNOWLEDGE_MAX_DOCS + 3)
        .map(|i| json!({ "id": format!("k{i}"), "name": format!("名{i}"), "text": "正文", "chars": 2 }))
        .collect();
    assert_eq!(
        parse_knowledge(Some(&json!({ "docs": many }).to_string())).len(),
        KNOWLEDGE_MAX_DOCS
    );
}

#[test]
fn 入库闸门拒收理由与截断() {
    let mut base = vec![doc("k-seed", "已有", "正文", 2, false)];
    let picked = vec![
        PickedDoc {
            name: "  ".into(),
            text: "x".into(),
        },
        PickedDoc {
            name: "已有".into(),
            text: "x".into(),
        },
        PickedDoc {
            name: "空的".into(),
            text: " \r\n ".into(),
        },
        PickedDoc {
            name: "二进制".into(),
            text: "a\0b".into(),
        },
        PickedDoc {
            name: "乱码".into(),
            text: "\u{FFFD}\u{FFFD}\u{FFFD}a".into(),
        },
        PickedDoc {
            name: " 新资料 ".into(),
            text: "a\r\nb".into(),
        },
    ];
    let r = add_docs(&base, &picked, 5000);
    assert_eq!(r.rejected.len(), 5);
    assert_eq!(r.rejected[0], "有一份没有文件名，先没入库");
    assert_eq!(r.rejected[1], "「已有」已经在资料里了");
    assert_eq!(r.rejected[2], "「空的」是空的，没有可入库的内容");
    assert_eq!(r.rejected[3], "「二进制」不像文本文件（读到了二进制内容）");
    assert_eq!(
        r.rejected[4],
        "「乱码」不是 UTF-8 文本（可能是 GBK 等编码），先别入库"
    );
    assert_eq!(r.docs.len(), 2);
    let d = &r.docs[1];
    assert_eq!(d.name, "新资料");
    assert_eq!(d.text, "a\nb");
    assert_eq!(d.chars, 3);
    assert_eq!(d.added_at, Number::from(5));
    // 下标参与 id：第 6 个（i=5）=> k3uw5
    assert_eq!(d.id, "k3uw5");

    // 超长按码点截断并标 truncated
    let long = "字".repeat(KNOWLEDGE_CHARS_MAX + 2);
    let big = add_docs(
        &[],
        &[PickedDoc {
            name: "长".into(),
            text: long,
        }],
        1,
    );
    assert!(big.docs[0].truncated);
    assert_eq!(big.docs[0].chars, KNOWLEDGE_CHARS_MAX);
    assert_eq!(big.docs[0].text.chars().count(), KNOWLEDGE_CHARS_MAX);

    // 满 12 份
    for i in 0..KNOWLEDGE_MAX_DOCS - 1 {
        base.push(doc(&format!("k{i}"), &format!("旧{i}"), "x", 1, false));
    }
    let full = add_docs(
        &base,
        &[PickedDoc {
            name: "第13份".into(),
            text: "x".into(),
        }],
        1,
    );
    assert!(full.rejected[0].contains("最多 12 份资料"));
    assert_eq!(full.docs.len(), KNOWLEDGE_MAX_DOCS);
}

#[test]
fn 改正文保字段拒收坏输入并截断() {
    let base = vec![doc("k1", "旧名", "旧正文", 3, false)];
    let ok = edit_doc_text(&base, "k1", " 新\r\n正文 ");
    assert!(ok.rejected.is_empty());
    assert_eq!(ok.docs[0].name, "旧名");
    assert_eq!(ok.docs[0].text, " 新\n正文 ");
    assert_eq!(ok.docs[0].chars, 6);
    assert!(!ok.docs[0].truncated);

    assert_eq!(
        edit_doc_text(&base, "gone", "x").rejected,
        vec!["这份资料已经不在了（可能刚被删）"]
    );
    assert_eq!(
        edit_doc_text(&base, "k1", "  ").rejected,
        vec!["正文是空的，没有可保存的内容"]
    );
    assert_eq!(
        edit_doc_text(&base, "k1", "a\0").rejected,
        vec!["不像文本（读到了二进制内容）"]
    );
    assert_eq!(
        edit_doc_text(&base, "k1", "\u{FFFD}\u{FFFD}").rejected,
        vec!["不是 UTF-8 文本（可能是 GBK 等编码）"]
    );
    let long = "长".repeat(KNOWLEDGE_CHARS_MAX + 5);
    let cut = edit_doc_text(&base, "k1", &long);
    assert_eq!(cut.docs[0].chars, KNOWLEDGE_CHARS_MAX);
    assert!(cut.docs[0].truncated);
}

#[test]
fn 删除替换清空与序列化往返() {
    let base = vec![
        doc("k1", "甲", "正文", 2, false),
        doc("k2", "乙", "正文2", 3, true),
    ];
    let removed = remove_doc(&base, "k1");
    assert_eq!(removed.docs.len(), 1);
    assert_eq!(removed.docs[0].id, "k2");
    assert!(removed.rejected.is_empty());

    let replaced = replace_knowledge(&[
        json!({ "id": "k1", "name": " 新 ", "text": "x", "chars": 99, "addedAt": 5 }),
        json!({ "id": "k1", "name": "重号", "text": "y" }),
        json!({ "id": "k2", "name": "  ", "text": "y" }),
        json!("bad"),
    ]);
    assert_eq!(replaced.docs.len(), 1);
    assert_eq!(replaced.docs[0].name, "新");
    assert_eq!(replaced.docs[0].chars, 1);
    assert_eq!(replaced.docs[0].added_at, Number::from(5));

    let raw = serialize_knowledge(&base);
    let parsed: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(parsed["schemaVersion"], 1);
    assert_eq!(parsed["docs"][0]["id"], "k1");
    assert_eq!(parsed["docs"][0]["addedAt"], 5);
    assert_eq!(parsed["docs"][1]["truncated"], true);
    assert_eq!(parse_knowledge(Some(&raw)), base);
}
