use super::*;
use serde_json::Value;

fn draft(name: &str, command: &str, args: &str) -> McpDraft {
    McpDraft {
        name: name.to_string(),
        command: command.to_string(),
        args: args.to_string(),
    }
}

fn server(id: &str, name: &str) -> ServerCfg {
    ServerCfg {
        id: id.to_string(),
        name: name.to_string(),
        command: "npx".to_string(),
        args: vec!["-y".to_string(), "server".to_string()],
        enabled: true,
    }
}

#[test]
fn 参数切分与三格校验文案逐字对齐() {
    assert_eq!(
        split_args(r#"-y "--root C:\My Docs" extra"#).unwrap(),
        vec!["-y", "--root C:\\My Docs", "extra"]
    );
    assert_eq!(split_args(r#""""#).unwrap(), vec![""]);
    assert_eq!(
        split_args(r#"-y "没闭合"#).unwrap_err(),
        "参数里的双引号没有配对"
    );

    let ok = check_fields("  文件  ", " npx ", &["-y".to_string()]).unwrap();
    assert_eq!(ok.name, "文件");
    assert_eq!(ok.command, "npx");
    assert_eq!(ok.args, vec!["-y"]);

    assert_eq!(
        check_fields("   ", "npx", &[]).unwrap_err(),
        "给它起个名字，方便在列表里认出来"
    );
    assert_eq!(
        check_fields("名\n字", "npx", &[]).unwrap_err(),
        "名字里不能有换行或 NUL"
    );
    assert_eq!(
        check_fields(&"长".repeat(MCP_NAME_MAX + 1), "npx", &[]).unwrap_err(),
        format!(
            "名字最多 {MCP_NAME_MAX} 个字（现在 {} 个）",
            MCP_NAME_MAX + 1
        )
    );
    assert_eq!(
        check_fields("名", "  ", &[]).unwrap_err(),
        "命令不能为空，比如 npx"
    );
    assert_eq!(
        check_fields("名", "np\u{2029}x", &[]).unwrap_err(),
        "命令里不能有换行或 NUL"
    );
    assert_eq!(
        check_fields("名", "np\"x", &[]).unwrap_err(),
        "命令里不能有双引号"
    );
    assert_eq!(
        check_fields("名", "np\u{3000}x", &[]).unwrap_err(),
        "命令里有全角空格，换成半角空格"
    );
    assert_eq!(
        check_fields("名", &"命".repeat(MCP_CMD_MAX + 1), &[]).unwrap_err(),
        format!("命令最多 {MCP_CMD_MAX} 个字（现在 {} 个）", MCP_CMD_MAX + 1)
    );
    let many: Vec<String> = (0..MCP_ARGS_MAX + 1).map(|i| format!("a{i}")).collect();
    assert_eq!(
        check_fields("名", "npx", &many).unwrap_err(),
        format!("参数最多 {MCP_ARGS_MAX} 个（现在 {} 个）", many.len())
    );
    assert_eq!(
        check_fields("名", "npx", &["a\0b".to_string()]).unwrap_err(),
        "第 1 个参数里有换行或 NUL"
    );
    assert_eq!(
        check_fields("名", "npx", &["a\"b".to_string()]).unwrap_err(),
        "第 1 个参数里有双引号，这一层不支持转义"
    );
    assert_eq!(
        check_fields("名", "npx", &["a\u{3000}b".to_string()]).unwrap_err(),
        "第 1 个参数里有全角空格，换成半角空格"
    );
    assert_eq!(
        check_fields("名", "npx", &["长".repeat(MCP_ARG_MAX + 1)]).unwrap_err(),
        format!("第 1 个参数太长（最多 {MCP_ARG_MAX} 个字）")
    );

    let bad_split = validate_draft(&draft("名", "npx", r#""没闭合"#)).unwrap_err();
    assert_eq!(bad_split, "参数里的双引号没有配对");
}

#[test]
fn 新增改配置校验上限与保留字段() {
    let added = add_server(&[], &draft(" 文件 ", " npx ", r#"-y "a b""#)).unwrap();
    assert_eq!(added.len(), 1);
    assert_eq!(added[0].id, "s1");
    assert_eq!(added[0].name, "文件");
    assert_eq!(added[0].command, "npx");
    assert_eq!(added[0].args, vec!["-y", "a b"]);
    assert!(added[0].enabled);

    let err = add_server(&added, &draft("  ", "npx", "")).unwrap_err();
    assert_eq!(err, "给它起个名字，方便在列表里认出来");

    let full: Vec<ServerCfg> = (0..MCP_MAX)
        .map(|i| server(&format!("s{}", i + 1), &format!("第{i}个")))
        .collect();
    assert_eq!(
        add_server(&full, &draft("新", "npx", "")).unwrap_err(),
        format!("最多 {MCP_MAX} 个服务，先删一个再加")
    );

    // 删掉中间空位后新增会复用最小空位
    let gap = vec![server("s2", "二"), server("s3", "三")];
    assert_eq!(
        add_server(&gap, &draft("新", "npx", "")).unwrap()[2].id,
        "s1"
    );

    let mut base = added.clone();
    base[0].enabled = false;
    let updated = update_server(&base, "s1", &draft("改名", "node", "a ' b")).unwrap();
    assert_eq!(updated[0].name, "改名");
    assert_eq!(updated[0].command, "node");
    assert_eq!(updated[0].args, vec!["a", "'", "b"]);
    assert_eq!(updated[0].id, "s1");
    assert!(!updated[0].enabled, "改表单不动 enabled");

    assert_eq!(
        update_server(&base, "gone", &draft("名", "npx", "")).unwrap_err(),
        "这条服务已经不在了，刷新一下列表"
    );
    assert_eq!(
        update_server(&base, "s1", &draft("名", "npx", "a\nb")).unwrap_err(),
        "第 1 个参数里有换行或 NUL"
    );
}

#[test]
fn 删除启停幂等与序列化形状() {
    let base = vec![server("s1", "一"), server("s2", "二")];

    let removed = remove_server(&base, "s1");
    assert_eq!(removed.len(), 1);
    assert_eq!(removed[0].id, "s2");
    assert_eq!(remove_server(&base, "gone"), base);

    let off = toggle_server(&base, "s2", false);
    assert!(!off[1].enabled);
    assert!(off[0].enabled);
    assert_eq!(toggle_server(&off, "s2", false), off, "同值也返回同内容");
    assert_eq!(toggle_server(&base, "gone", false), base);

    let raw = serialize_doc(&base, false);
    let doc: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(doc["version"], 1);
    assert_eq!(doc["gate"], false);
    assert_eq!(doc["servers"][0]["id"], "s1");
    assert_eq!(doc["servers"][0]["args"][1], "server");
    assert_eq!(doc["servers"][1]["enabled"], true);

    let parsed = pure::parse_doc(&serialize_doc(&off, true));
    assert!(parsed.gate);
    assert!(!parsed.servers[1].enabled);
}
