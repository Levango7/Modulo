use super::*;
use serde_json::json;

#[test]
fn 方案册信封清洗_去重排序上限与活动项回退() {
    let mut raw: Vec<Value> = (0..30)
        .map(|i| {
            json!({
                "id": format!("s{i}"),
                "name": format!("版面 {i}"),
                "doc": { "schemaVersion": 9, "cols": 4, "items": [] },
                "updatedAt": i
            })
        })
        .collect();
    raw.insert(
        1,
        json!({ "id": "s0", "name": "重复", "doc": { "items": [] } }),
    );
    raw.insert(2, json!({ "id": "", "doc": { "items": [] } }));
    raw.insert(3, json!({ "id": "bad-doc", "doc": [] }));
    raw.insert(4, json!({ "id": "bad-items", "doc": { "items": {} } }));
    raw.push(json!("not-an-object"));

    let out = normalize_schemes(&json!({
        "schemaVersion": 7,
        "activeId": "gone",
        "schemes": raw
    }));
    assert_eq!(out.schema_version, 1);
    assert_eq!(out.schemes.len(), SCHEME_MAX);
    assert_eq!(out.schemes[0].id, "s0");
    assert_eq!(out.schemes[23].id, "s23");
    assert_eq!(out.active_id, None);
    assert_eq!(out.schemes[0].doc.schema_version, 1);
    assert_eq!(out.schemes[0].doc.cols, 12);

    let kept = normalize_schemes(&json!({ "activeId": "s1", "schemes": raw }));
    assert_eq!(kept.active_id.as_deref(), Some("s1"));
}

#[test]
fn 单条方案清洗_默认名_截断_updated_at_与文档重建() {
    let items = vec![json!({ "id": "clock", "variant": "v", "x": 0, "y": 0, "w": 4, "h": 3 })];
    let out = normalize_schemes(&json!({
        "activeId": "s1",
        "schemes": [
            {
                "id": "s1",
                "name": "  工作版面  ",
                "doc": { "schemaVersion": 99, "cols": 3, "items": items, "rows": [{ "id": "r1" }] },
                "updatedAt": 123
            },
            {
                "id": "s2",
                "name": "   ",
                "doc": { "items": [] },
                "updatedAt": "not-number"
            },
            { "id": "s3", "doc": { "items": [] } },
            { "id": "s4", "name": 42, "doc": { "items": [] }, "updatedAt": null }
        ]
    }));
    assert_eq!(out.schemes.len(), 4);
    assert_eq!(out.schemes[0].name, "工作版面");
    assert_eq!(out.schemes[0].updated_at, Number::from(123));
    assert_eq!(out.schemes[0].doc.schema_version, 1);
    assert_eq!(out.schemes[0].doc.cols, 12);
    assert_eq!(out.schemes[0].doc.items, items);
    assert_eq!(out.schemes[1].name, "未命名版面");
    assert_eq!(out.schemes[1].updated_at, Number::from(0));
    assert_eq!(out.schemes[2].name, "未命名版面");
    assert_eq!(out.schemes[3].name, "未命名版面");
    assert_eq!(out.active_id.as_deref(), Some("s1"));

    let long = format!("  {}  ", "字".repeat(40));
    let one = normalize_schemes(&json!({
        "schemes": [{ "id": "s1", "name": long, "doc": { "items": [] }, "updatedAt": 1 }]
    }));
    assert_eq!(one.schemes[0].name.chars().count(), SCHEME_NAME_MAX);
}

#[test]
fn 名称清洗按_js_空白与_utf16_截断() {
    let emoji = "😀".repeat(20);
    let out = normalize_schemes(&json!({
        "schemes": [
            { "id": "a", "name": "\u{feff}  甲  ", "doc": { "items": [] } },
            { "id": "b", "name": emoji, "doc": { "items": [] } }
        ]
    }));
    assert_eq!(out.schemes[0].name, "甲");
    assert_eq!(out.schemes[1].name.encode_utf16().count(), 32);
    assert_eq!(out.schemes[1].name.chars().count(), 16);
}

#[test]
fn 坏册回退空册_文档序列化形状固定() {
    assert_eq!(normalize_schemes(&json!(null)), empty_book());
    assert_eq!(
        normalize_schemes(&json!({ "schemes": "bad" })),
        empty_book()
    );
    assert_eq!(normalize_schemes(&json!({ "schemes": [] })), empty_book());

    let out = normalize_schemes(&json!({
        "activeId": "s1",
        "schemes": [{ "id": "s1", "name": "甲", "doc": { "items": [] }, "updatedAt": 5 }]
    }));
    assert_eq!(
        serialize_schemes(&out),
        r#"{"schemaVersion":1,"activeId":"s1","schemes":[{"id":"s1","name":"甲","doc":{"schemaVersion":1,"cols":12,"items":[]},"updatedAt":5}]}"#
    );
    assert_eq!(
        serialize_schemes(&empty_book()),
        r#"{"schemaVersion":1,"activeId":null,"schemes":[]}"#
    );
}
