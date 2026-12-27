use super::*;
use serde_json::json;

#[test]
fn 合法快照规范化并序列化成落盘形状() {
    let out = normalize_reminders(
        &json!({
            "enabled": false,
            "quietStart": " 22:00 ",
            "quietEnd": "08:00",
            "habitAfter": "19:30",
            "systemNotifications": false
        }),
        "2026-10-21",
        &[
            json!("countdown:2026-10-21"),
            json!(42),
            json!("habit:2026-10-21"),
            json!(null),
        ],
    );
    assert!(!out.settings.enabled);
    assert_eq!(out.settings.quiet_start, "22:00");
    assert_eq!(out.settings.quiet_end, "08:00");
    assert_eq!(out.settings.habit_after, "19:30");
    assert!(!out.settings.system_notifications);
    assert_eq!(out.day, "2026-10-21");
    assert_eq!(out.fired, vec!["countdown:2026-10-21", "habit:2026-10-21"]);
    assert_eq!(
        serialize_reminders(&out),
        r#"{"settings":{"enabled":false,"quietStart":"22:00","quietEnd":"08:00","habitAfter":"19:30","systemNotifications":false},"day":"2026-10-21","fired":["countdown:2026-10-21","habit:2026-10-21"]}"#
    );
}

#[test]
fn 坏字段回默认且不整份报废() {
    let out = normalize_reminders(
        &json!({
            "enabled": "yes",
            "quietStart": "9:5",
            "quietEnd": "24:00",
            "habitAfter": 700,
            "systemNotifications": "no"
        }),
        "2026-1-1",
        &[json!(1), json!("countdown:2026-10-21")],
    );
    assert_eq!(
        out.settings,
        ReminderSettingsOut {
            enabled: true,
            quiet_start: "00:00".to_string(),
            quiet_end: "00:00".to_string(),
            habit_after: "20:00".to_string(),
            system_notifications: true,
        }
    );
    assert_eq!(out.day, "");
    assert_eq!(out.fired, vec!["countdown:2026-10-21"]);

    // 非对象 / 空对象：整份设置回默认，不报错
    for bad in [json!(null), json!("nope"), json!([]), json!({})] {
        let out = normalize_reminders(&bad, "", &[]);
        assert_eq!(out.settings, clean_settings(&json!({})));
        assert_eq!(out.day, "");
        assert!(out.fired.is_empty());
    }
}

#[test]
fn 时间与日期边界同口径() {
    for good in ["00:00", "09:05", "23:59"] {
        assert!(hm_ok(good), "{good} 应合法");
    }
    for bad in [
        "", "9:5", "24:00", "23:60", "12:6", "12:60", " 00:00", "00:00 ", "aa:bb",
    ] {
        assert!(!hm_ok(bad), "{bad} 应不合法");
    }
    for good in ["2026-10-21", "0000-00-00", "9999-99-99"] {
        assert!(day_ok(good), "{good} 应合法");
    }
    for bad in [
        "",
        "2026-1-1",
        "20261021",
        "2026/10/21",
        "x026-10-21",
        "2026-10-2a",
    ] {
        assert!(!day_ok(bad), "{bad} 应不合法");
    }
}
