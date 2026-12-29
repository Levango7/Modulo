use super::*;

#[test]
fn 合法外观快照规范化并序列化成落盘形状() {
    let out = normalize_appearance("glass", "dark", "#5b5bf5");
    assert_eq!(out.skin, "glass");
    assert_eq!(out.mode, "dark");
    assert_eq!(out.accent, "#5b5bf5");
    assert_eq!(
        serialize_appearance(&out),
        r##"{"skin":"glass","mode":"dark","accent":"#5b5bf5"}"##
    );
    // auto 与大小写 hex 原样保留（与 parseAppearance / isAccent 同口径）。
    let auto = normalize_appearance("ink", "light", "auto");
    assert_eq!(auto.accent, "auto");
    let upper = normalize_appearance("candy", "system", "#A1B2C3");
    assert_eq!(upper.accent, "#A1B2C3");
}

#[test]
fn 坏字段回默认且不整份报废() {
    let out = normalize_appearance("nope", "sepia", "red; } body { display:none");
    assert_eq!(
        out,
        AppearanceOut {
            skin: DEFAULT_SKIN.to_string(),
            mode: DEFAULT_MODE.to_string(),
            accent: DEFAULT_ACCENT.to_string(),
        }
    );
    // 空串 / 空白 / 缺失（由调用方传空串）都不合法，回默认。
    let empty = normalize_appearance("", "", "");
    assert_eq!(empty.skin, "aurora");
    assert_eq!(empty.mode, "system");
    assert_eq!(empty.accent, "auto");
}

#[test]
fn 强调色只认_auto_或六位十六进制() {
    for good in ["auto", "#000000", "#ffffff", "#0d9488", "#AbCdEf"] {
        assert!(accent_ok(good), "{good} 应合法");
    }
    for bad in [
        "",
        "auto ",
        "AUTO",
        "#fff",
        "#12345",
        "#1234567",
        "123456",
        "#gggggg",
        "red",
        "#123456;",
        "javascript:1",
    ] {
        assert!(!accent_ok(bad), "{bad} 应不合法");
    }
}
