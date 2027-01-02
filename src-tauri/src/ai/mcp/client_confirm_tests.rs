//! F-17 B 加固：原生确认框文案的单测（只测纯函数，不弹真实 MessageBox）。

use super::*;
use serde_json::json;

fn cfg_with(command: &str, args: &[&str]) -> ServerCfg {
    ServerCfg {
        id: "s1".to_string(),
        name: "测试服务".to_string(),
        command: command.to_string(),
        args: args.iter().map(|s| s.to_string()).collect(),
        enabled: true,
        env: Default::default(),
    }
}

#[test]
fn safe_display_替换控制双向零宽与分隔符() {
    let raw =
        "a\u{061C}b\u{200B}c\u{200D}d\u{202E}e\u{2028}f\u{2029}g\u{00AD}h\u{2060}i\u{FEFF}j\n\t";
    let got = safe_display(raw, 64);
    assert_eq!(got, "a b c d e f g h i j  ");
    assert!(!got.chars().any(is_unsafe_display_char));
    assert_eq!(safe_display("文件服务🙂", 16), "文件服务🙂");
    assert_eq!(safe_display("abcdef", 3), "abc…");
}

#[test]
fn command_preview_保留参数边界() {
    let c = cfg_with(
        r"C:\Program Files\node.exe",
        &["a b", "c\"d", "e \\", "plain"],
    );
    assert_eq!(
        command_preview(&c),
        r#""C:\Program Files\node.exe" "a b" "c\"d" "e \\" plain"#
    );
    assert_eq!(quote_arg(""), r#""""#);
    // 原本靠零宽字符「粘」在一起的参数，清洗成空格后仍被引号整体包住
    assert_eq!(
        command_preview(&cfg_with("node", &["a\u{202E}b"])),
        r#"node "a b""#
    );
}

#[test]
fn command_preview_截断并标省略号() {
    let long = "x".repeat(300);
    let c = cfg_with("node", &[&long]);
    let got = command_preview(&c);
    assert_eq!(got.chars().count(), 161);
    assert!(got.ends_with('…'));
}

#[test]
fn args_preview_清洗bidi且保留空对象提示() {
    assert_eq!(args_preview(&json!({})), "（无）");
    let got = args_preview(&json!({"text": "safe\u{202E}evil"}));
    assert!(!got.contains('\u{202E}'));
    assert!(got.contains("safe evil"));
}

#[test]
fn 调用确认文案含清洗后的命令行与截断说明() {
    let c = cfg_with("node", &["a b", "c\u{061C}d"]);
    let text = call_confirm_text(&c, "read\u{202E}file", &json!({"x": "a\u{2060}b"}));
    assert!(text.contains(r#""a b" "c d""#), "参数边界要保留：{text}");
    assert!(text.contains("read file"), "工具名要清洗：{text}");
    assert!(text.contains("160 个字符") && text.contains("240 个字符"));
    assert!(!text.contains('\u{061C}'));
    assert!(!text.contains('\u{202E}'));
    assert!(!text.contains('\u{2060}'));
}

#[test]
fn 列工具确认文案含清洗后的服务名与引号命令行() {
    let mut c = cfg_with(r"C:\Program Files\node.exe", &["a b"]);
    c.name = "服务\u{061C}名".to_string();
    let text = list_confirm_text(&c);
    assert!(text.contains("服务 名"), "服务名要清洗：{text}");
    assert!(
        text.contains(r#""C:\Program Files\node.exe" "a b""#),
        "命令行要保留参数边界：{text}"
    );
    assert!(text.contains("160 个字符"));
    assert!(text.contains("读取它的工具清单"));
    assert!(!text.contains('\u{061C}'));
}
