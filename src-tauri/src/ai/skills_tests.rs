use super::*;
use serde_json::json;

fn skill(id: &str, name: &str, text: &str, chars: usize) -> Skill {
    Skill {
        id: id.to_string(),
        name: name.to_string(),
        text: text.to_string(),
        chars,
        added_at: Number::from(5),
    }
}

#[test]
fn 解析技能逐条清洗并重算字数() {
    let raw = json!({
        "skills": [
            { "id": "s1", "name": "  总结  ", "text": "三点", "chars": 999, "addedAt": 5 },
            { "id": "s1", "name": "重号", "text": "x" },
            { "id": "", "name": "空 id", "text": "x" },
            "bad",
            { "id": "s2", "name": "   ", "text": "x" },
            { "id": "s3", "name": "名".repeat(SKILL_NAME_MAX + 1), "text": "x" },
            { "id": "s4", "name": "二进制", "text": "a\0b" },
            { "id": "s5", "name": "超长", "text": "长".repeat(SKILL_TEXT_MAX + 1) },
            { "id": "s6", "name": "emoji", "text": "😀".repeat(601) },
            { "id": "s7", "name": "换行", "text": "a\r\nb", "addedAt": "x" },
        ]
    });
    let list = parse_skills(Some(&raw.to_string()));
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].name, "总结");
    assert_eq!(list[0].chars, 2);
    assert_eq!(list[0].added_at, Number::from(5));
    assert_eq!(list[1].id, "s7");
    assert_eq!(list[1].text, "a\nb");
    assert_eq!(list[1].added_at, Number::from(0));
    assert!(parse_skills(None).is_empty());
    assert!(parse_skills(Some("{坏")).is_empty());
    assert!(parse_skills(Some(r#"{"skills":"x"}"#)).is_empty());

    let many: Vec<Value> = (0..SKILL_MAX + 2)
        .map(|i| json!({ "id": format!("s{i}"), "name": format!("名{i}"), "text": "正文", "chars": 2 }))
        .collect();
    assert_eq!(
        parse_skills(Some(&json!({ "skills": many }).to_string())).len(),
        SKILL_MAX
    );
}

#[test]
fn 存技能闸门与编号() {
    let picked = vec![
        PickedSkill {
            name: " ".into(),
            text: "x".into(),
        },
        PickedSkill {
            name: "名".repeat(SKILL_NAME_MAX + 1),
            text: "x".into(),
        },
        PickedSkill {
            name: "空的".into(),
            text: "  ".into(),
        },
        PickedSkill {
            name: "二进制".into(),
            text: "a\0".into(),
        },
        PickedSkill {
            name: "太长".into(),
            text: "长".repeat(SKILL_TEXT_MAX + 1),
        },
        PickedSkill {
            name: "emoji".into(),
            text: "😀".repeat(601),
        },
        PickedSkill {
            name: " 总结 ".into(),
            text: "三点".into(),
        },
    ];
    let r = add_skills(&[], &picked, 5000);
    assert_eq!(r.rejected.len(), 6);
    assert_eq!(r.rejected[0], "有一条没有名字，先没存");
    assert!(r.rejected[1].starts_with("「名名名名名名名名名名…」名字太长（上限 40 字）"));
    assert_eq!(r.rejected[2], "「空的」是空的，没有可存的内容");
    assert_eq!(r.rejected[3], "「二进制」不像文本（读到了二进制内容）");
    assert_eq!(r.rejected[4], "「太长」太长（上限 1200 字），请改短再存");
    assert_eq!(r.rejected[5], "「emoji」太长（上限 1200 字），请改短再存");
    assert_eq!(r.skills.len(), 1);
    assert_eq!(r.skills[0].name, "总结");
    assert_eq!(r.skills[0].id, "s3uw6");
    assert_eq!(r.skills[0].chars, 2);
    assert_eq!(r.skills[0].added_at, Number::from(5));

    // 同名拒收 + CRLF 归一
    let dup = add_skills(
        &r.skills,
        &[PickedSkill {
            name: "总结".into(),
            text: "x".into(),
        }],
        1,
    );
    assert_eq!(dup.rejected, vec!["「总结」已经有这条技能了"]);
    let crlf = add_skills(
        &[],
        &[PickedSkill {
            name: "换行".into(),
            text: "a\r\nb".into(),
        }],
        1,
    );
    assert_eq!(crlf.skills[0].text, "a\nb");

    // 满 12 条
    let full: Vec<Skill> = (0..SKILL_MAX)
        .map(|i| skill(&format!("s{i}"), &format!("名{i}"), "x", 1))
        .collect();
    let over = add_skills(
        &full,
        &[PickedSkill {
            name: "第13".into(),
            text: "x".into(),
        }],
        1,
    );
    assert_eq!(over.rejected, vec!["最多 12 条技能，「第13」先没存"]);
    assert_eq!(over.skills.len(), SKILL_MAX);
}

#[test]
fn 改技能正文拒收坏输入并保留字段() {
    let base = vec![skill("s1", "旧名", "旧正文", 3)];
    let ok = edit_skill_text(&base, "s1", " 新\r\n正文 ");
    assert!(ok.rejected.is_empty());
    assert_eq!(ok.skills[0].name, "旧名");
    assert_eq!(ok.skills[0].text, " 新\n正文 ");
    assert_eq!(ok.skills[0].chars, 6);

    assert_eq!(
        edit_skill_text(&base, "gone", "x").rejected,
        vec!["这条技能已经不在了（可能刚被删）"]
    );
    assert_eq!(
        edit_skill_text(&base, "s1", "  ").rejected,
        vec!["正文是空的，没有可保存的内容"]
    );
    assert_eq!(
        edit_skill_text(&base, "s1", "a\0").rejected,
        vec!["不像文本（读到了二进制内容）"]
    );
    assert_eq!(
        edit_skill_text(&base, "s1", &"长".repeat(SKILL_TEXT_MAX + 1)).rejected,
        vec!["太长（上限 1200 字），请改短再存"]
    );
}

#[test]
fn 删除替换清空与序列化往返() {
    let base = vec![skill("s1", "甲", "正文", 2), skill("s2", "乙", "正文2", 3)];
    let removed = remove_skill(&base, "s1");
    assert_eq!(removed.skills.len(), 1);
    assert_eq!(removed.skills[0].id, "s2");

    let replaced = replace_skills(&[
        json!({ "id": "s1", "name": " 新 ", "text": "x", "chars": 99, "addedAt": 5 }),
        json!({ "id": "s1", "name": "重号", "text": "y" }),
        json!({ "id": "s2", "name": " ", "text": "y" }),
        json!("bad"),
    ]);
    assert_eq!(replaced.skills.len(), 1);
    assert_eq!(replaced.skills[0].name, "新");
    assert_eq!(replaced.skills[0].chars, 1);
    assert_eq!(replaced.skills[0].added_at, Number::from(5));

    let raw = serialize_skills(&base);
    let parsed: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(parsed["schemaVersion"], 1);
    assert_eq!(parsed["skills"][0]["id"], "s1");
    assert_eq!(parsed["skills"][0]["addedAt"], 5);
    assert_eq!(parse_skills(Some(&raw)), base);
}
