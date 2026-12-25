use super::*;
use serde_json::{json, Value};

fn draft(name: &str, command: &str, args: &str) -> McpDraft {
    McpDraft {
        name: name.to_string(),
        command: command.to_string(),
        args: args.to_string(),
        env: String::new(),
    }
}

fn server(id: &str, name: &str) -> ServerCfg {
    ServerCfg {
        id: id.to_string(),
        name: name.to_string(),
        command: "npx".to_string(),
        args: vec!["-y".to_string(), "server".to_string()],
        enabled: true,
        env: Default::default(),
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

#[test]
fn 显式环境变量解析校验上限与序列化() {
    let env = split_env("MODE=fast\r\n\r\n API_BASE = http://127.0.0.1:8080 \r\n").unwrap();
    assert_eq!(env.get("MODE").map(String::as_str), Some("fast"));
    assert_eq!(
        env.get("API_BASE").map(String::as_str),
        Some("http://127.0.0.1:8080")
    );

    let bad_cases = [
        ("MODE", "第 1 行：环境变量要写成 KEY=VALUE"),
        (
            "=x",
            "第 1 行：环境变量名只能由字母、数字、下划线组成，且不能以数字开头",
        ),
        (
            "1X=y",
            "第 1 行：环境变量名只能由字母、数字、下划线组成，且不能以数字开头",
        ),
        (
            "node_options=--require",
            "第 1 行：NODE_OPTIONS 不放行（会向子进程注入代码）",
        ),
        ("A=1\na=2", "第 2 行：环境变量 a 重复"),
        ("A=a\0b", "第 1 行：环境变量 A 的值不能包含 NUL"),
    ];
    for (text, want) in bad_cases {
        assert_eq!(split_env(text).unwrap_err(), want, "{text}");
    }
    let long_key = format!("{}x=1", "K".repeat(MCP_ENV_KEY_MAX));
    assert_eq!(
        split_env(&long_key).unwrap_err(),
        format!("第 1 行：环境变量名最多 {MCP_ENV_KEY_MAX} 个字符")
    );
    let long_value = format!("A={}", "v".repeat(MCP_ENV_VALUE_MAX + 1));
    assert_eq!(
        split_env(&long_value).unwrap_err(),
        format!("第 1 行：环境变量 A 的值最多 {MCP_ENV_VALUE_MAX} 个字")
    );
    let many: String = (0..MCP_ENV_MAX + 1)
        .map(|i| format!("K{i}=v"))
        .collect::<Vec<_>>()
        .join("\n");
    assert_eq!(
        split_env(&many).unwrap_err(),
        format!(
            "第 {} 行：环境变量最多 {MCP_ENV_MAX} 个（每行 KEY=VALUE）",
            MCP_ENV_MAX + 1
        )
    );

    let with_env = McpDraft {
        env: "MODE=fast".to_string(),
        ..draft("名", "npx", "")
    };
    let added = add_server(&[], &with_env).unwrap();
    assert_eq!(added[0].env.get("MODE").map(String::as_str), Some("fast"));
    let raw = serialize_doc(&added, true);
    let doc: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(doc["servers"][0]["env"]["MODE"], "fast");
    assert_eq!(
        pure::parse_doc(&raw),
        pure::McpDoc {
            gate: true,
            servers: added.clone()
        }
    );

    let changed = update_server(
        &added,
        "s1",
        &McpDraft {
            env: "OTHER=1".to_string(),
            ..draft("名", "npx", "")
        },
    )
    .unwrap();
    assert!(!changed[0].env.contains_key("MODE"));
    assert_eq!(changed[0].env.get("OTHER").map(String::as_str), Some("1"));

    let plain = add_server(&[], &draft("名", "npx", "")).unwrap();
    let plain_doc: Value = serde_json::from_str(&serialize_doc(&plain, true)).unwrap();
    assert!(
        plain_doc["servers"][0].get("env").is_none(),
        "空 env 不写键"
    );

    let dirty = json!({"servers":[{"id":"s1","name":"坏","command":"npx","args":[],"env":{"NODE_OPTIONS":"--x"}}]});
    assert!(pure::parse_doc(&dirty.to_string()).servers.is_empty());
}
