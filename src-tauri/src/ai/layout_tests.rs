use super::*;
use serde_json::json;

fn layout(pairs: Value) -> Result<LayoutOut, String> {
    normalize_layout(&pairs)
}

#[test]
fn layout_envelope_normalizes_version_cols_and_drops_extra_fields() {
    let items = vec![json!({
        "id": "clock",
        "variant": "big",
        "x": 0,
        "y": 0,
        "w": 4,
        "h": 3
    })];
    let rows = vec![json!({ "id": "r1", "title": "行", "y": 0 })];
    let out = layout(json!({
        "schemaVersion": 99,
        "cols": 8,
        "items": items,
        "rows": rows,
        "extra": "drop"
    }))
    .expect("valid layout");
    assert_eq!(out.schema_version, 1);
    assert_eq!(out.cols, Number::from(8));
    assert_eq!(out.items, items);
    assert_eq!(out.rows.as_deref(), Some(rows.as_slice()));
    let round: Value = serde_json::from_str(&serialize_layout(&out)).unwrap();
    assert_eq!(
        round,
        json!({ "schemaVersion": 1, "cols": 8, "items": items, "rows": rows })
    );
    assert!(round.get("extra").is_none());
}

#[test]
fn layout_cols_matches_parse_layout_rules() {
    let cases = [
        (None, 12.0),
        (Some(json!(null)), 12.0),
        (Some(json!("x")), 12.0),
        (Some(json!(0)), 12.0),
        (Some(json!(-3)), 12.0),
        (Some(json!(0.5)), 0.5),
        (Some(json!(8)), 8.0),
        (Some(json!(12.5)), 12.0),
        (Some(json!(99)), 12.0),
    ];
    for (cols, expected) in cases {
        let mut obj = serde_json::Map::new();
        obj.insert("items".to_string(), json!([]));
        if let Some(c) = cols {
            obj.insert("cols".to_string(), c);
        }
        let out = layout(Value::Object(obj)).unwrap();
        assert_eq!(out.cols.as_f64(), Some(expected), "cols={expected}");
    }
}

#[test]
fn layout_rows_absent_null_or_empty_are_omitted_and_non_array_is_rejected() {
    for doc in [
        json!({ "items": [] }),
        json!({ "items": [], "rows": null }),
        json!({ "items": [], "rows": [] }),
    ] {
        let out = layout(doc).unwrap();
        assert!(out.rows.is_none());
        let round: Value = serde_json::from_str(&serialize_layout(&out)).unwrap();
        assert!(round.get("rows").is_none());
    }
    assert!(layout(json!({ "items": [], "rows": "bad" })).is_err());
    assert!(layout(json!({ "items": [], "rows": {} })).is_err());
}

#[test]
fn layout_bad_root_is_rejected_and_empty_doc_serializes_stably() {
    for bad in [
        json!(null),
        json!([]),
        json!("x"),
        json!({}),
        json!({ "items": "bad" }),
        json!({ "items": {} }),
        json!({ "items": null }),
    ] {
        assert!(layout(bad).is_err());
    }
    let out = layout(json!({ "items": [] })).unwrap();
    assert_eq!(
        serialize_layout(&out),
        r#"{"schemaVersion":1,"cols":12,"items":[]}"#
    );
}
