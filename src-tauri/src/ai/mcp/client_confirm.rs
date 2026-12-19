//! F-17 B：MCP 调用的**原生确认**（Windows MessageBox）。
//!
//! 单独成文件的两个理由：`client.rs` 已贴着「单文件 ≤300 行」的纪律；`unsafe` 与平台分支
//! 集中在一处，读的人不必在命令层里翻。
//!
//! 这是唯一能在**系统层面**证明「此刻有人点了确认」的点：应用内审批是网页 UI，脚本/误触
//! 都能点；这里弹的是操作系统的模态框，按钮是系统的「是/否」，默认焦点在「否」
//! （`MB_DEFBUTTON2`），回车不会误放行。它不证明点的人就是设备所有者，也不防同权限进程
//! 模拟点击（见设计稿 §9.4）。
//!
//! 对话框展示服务名、工具名、**将运行的命令行**与**本次参数的有界摘要**：只显示名字会让
//! 「文件服务 / read_file」这类可信名字掩盖任意命令与任意参数。
//!
//! Windows 之外没有实现 —— 如实拒绝（fail closed），绝不静默放行。
//! 不新增依赖：`windows 0.62.2` 与 `Win32_UI_WindowsAndMessaging` 本来就在 `Cargo.toml`。

use crate::ai::mcp::pure::ServerCfg;

#[cfg(windows)]
fn safe_display(s: &str, max: usize) -> String {
    let mut out = String::new();
    for (n, c) in s.chars().enumerate() {
        if n >= max {
            out.push('…');
            break;
        }
        // 控制符与 bidi 控制符能把对话框文案的显示顺序改掉 / 遮住关键内容；
        // 服务名来自配置、参数来自调用方，两者都不能直接进系统对话框。
        let bidi = matches!(
            c,
            '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'
        );
        out.push(if c.is_control() || bidi { ' ' } else { c });
    }
    out
}

#[cfg(windows)]
fn command_preview(cfg: &ServerCfg) -> String {
    let mut s = cfg.command.clone();
    for a in &cfg.args {
        s.push(' ');
        s.push_str(a);
    }
    safe_display(&s, 160)
}

#[cfg(windows)]
fn args_preview(args: &serde_json::Value) -> String {
    if args.as_object().is_some_and(|m| m.is_empty()) {
        return "（无）".to_string();
    }
    // serde_json 会把控制字符转义；仍过一遍 safe_display 作为第二道。
    let text = serde_json::to_string(args).unwrap_or_else(|_| "（无法显示）".to_string());
    safe_display(&text, 240)
}

/// 弹系统原生「是 / 否」框：`Some(true)` = 用户点是，`Some(false)` = 用户点否 / 关框，
/// `None` = 框根本没显示出来（系统失败，不能归咎于用户）。
#[cfg(windows)]
fn ask_native(caption: &str, text: &str) -> Option<bool> {
    use windows::core::HSTRING;
    use windows::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO,
    };

    let text = HSTRING::from(text);
    let caption = HSTRING::from(caption);
    // 不用 GetForegroundWindow 当 owner：那可能是别的进程的窗口，会把对话框挂错地方，
    // 甚至禁用用户正在用的应用。无 owner + MB_SETFOREGROUND 至少保证对话框被带到前台。
    let r = unsafe {
        MessageBoxW(
            None,
            &text,
            &caption,
            MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND,
        )
    };
    if r == IDYES {
        Some(true)
    } else if r.0 == 0 {
        None
    } else {
        Some(false)
    }
}

#[cfg(windows)]
pub(super) fn native_confirm(
    cfg: &ServerCfg,
    tool: &str,
    args: &serde_json::Value,
) -> Result<(), String> {
    let server = safe_display(&cfg.name, 48);
    let tool = safe_display(tool, 72);
    let cmdline = command_preview(cfg);
    let args = args_preview(args);
    let text = format!(
        "允许 Modulo 调用 MCP 服务「{server}」的工具「{tool}」吗？\n\n\
         将运行：{cmdline}\n\
         本次参数：{args}\n\n\
         这会使用或启动一个外部程序，工具将按它自己的权限执行。\n\
         参数超过显示上限时只显示前 240 个字符。\n\
         选「否」或直接关闭对话框都不会执行。"
    );
    match ask_native("Modulo · MCP 调用确认", &text) {
        Some(true) => Ok(()),
        None => Err("原生确认无法显示，这次调用没有执行".to_string()),
        Some(false) => Err("用户在原生确认里拒绝了这次 MCP 调用（没有执行）".to_string()),
    }
}

/// F-29：列工具清单的原生确认。列清单同样会启动外部进程，所以复用同一条
/// 原生确认真值；文案写清「读取工具清单」而不是调用某个工具，避免误导。
#[cfg(windows)]
pub(super) fn native_confirm_list(cfg: &ServerCfg) -> Result<(), String> {
    let server = safe_display(&cfg.name, 48);
    let cmdline = command_preview(cfg);
    let text = format!(
        "允许 Modulo 启动 MCP 服务「{server}」并读取它的工具清单吗？\n\n\
         将运行：{cmdline}\n\n\
         这会使用或启动一个外部程序，它将以自己的权限执行。\n\
         选「否」或直接关闭对话框都不会启动或连接这个服务。\n\
         同一份连接配置在本次运行里只确认一次；配置改过会重新询问。"
    );
    match ask_native("Modulo · MCP 列工具确认", &text) {
        Some(true) => Ok(()),
        None => Err("原生确认无法显示，这次列工具没有执行".to_string()),
        Some(false) => Err("用户在原生确认里拒绝了这次列工具（没有启动服务）".to_string()),
    }
}

#[cfg(not(windows))]
pub(super) fn native_confirm(
    _cfg: &ServerCfg,
    _tool: &str,
    _args: &serde_json::Value,
) -> Result<(), String> {
    Err("这个平台还没有原生确认，已拒绝这次 MCP 调用（不会在无确认的情况下执行）".to_string())
}

#[cfg(not(windows))]
pub(super) fn native_confirm_list(_cfg: &ServerCfg) -> Result<(), String> {
    Err("这个平台还没有原生确认，已拒绝这次列工具（不会在无确认的情况下启动服务）".to_string())
}
