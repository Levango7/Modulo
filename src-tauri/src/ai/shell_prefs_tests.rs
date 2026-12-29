use super::*;

#[test]
fn 壳偏好快照保留布尔与键位并序列化成落盘形状() {
    let out = normalize_shell_prefs(
        true,
        Some("Ctrl+Alt+B".to_string()),
        Some("Ctrl+Alt+T".to_string()),
    );
    assert!(out.hide_on_close);
    assert_eq!(out.summon.as_deref(), Some("Ctrl+Alt+B"));
    assert_eq!(out.ontop.as_deref(), Some("Ctrl+Alt+T"));
    assert_eq!(
        serialize_shell_prefs(&out),
        r#"{"hideOnClose":true,"summon":"Ctrl+Alt+B","ontop":"Ctrl+Alt+T"}"#
    );
}

#[test]
fn 缺省键位不写键_空串键位原样保留() {
    let none = normalize_shell_prefs(false, None, None);
    assert_eq!(serialize_shell_prefs(&none), r#"{"hideOnClose":false}"#);
    let empty = normalize_shell_prefs(false, Some(String::new()), Some("  ".to_string()));
    assert_eq!(
        serialize_shell_prefs(&empty),
        r#"{"hideOnClose":false,"summon":"","ontop":"  "}"#
    );
}

#[test]
fn 只带一条键位时另一条不写键() {
    let one = normalize_shell_prefs(true, Some("Ctrl+Alt+M".to_string()), None);
    assert_eq!(
        serialize_shell_prefs(&one),
        r#"{"hideOnClose":true,"summon":"Ctrl+Alt+M"}"#
    );
    assert_eq!(
        one,
        ShellPrefsOut {
            hide_on_close: true,
            summon: Some("Ctrl+Alt+M".to_string()),
            ontop: None,
        }
    );
}
