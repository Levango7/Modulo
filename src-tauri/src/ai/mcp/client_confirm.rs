//! F-17 B / F-29：MCP 调用与列工具清单的**原生确认**（Windows MessageBox）。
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
//! 「文件服务 / read_file」这类可信名字掩盖任意命令与任意参数。命令行按 Windows 参数
//! 规则加引号，保留每个参数的边界。
//!
//! owner 由命令层从主窗口取来（转成 isize 穿过 `spawn_blocking` 的 Send 边界）；取不到
//! 主窗口才退回无 owner。不用 `GetForegroundWindow` 当 owner：那可能是别的窗口。
//!
//! Windows 之外没有实现 —— 如实拒绝（fail closed），绝不静默放行。
//! 不新增依赖：`windows 0.62.2` 与 `Win32_UI_WindowsAndMessaging` 本来就在 `Cargo.toml`。

use crate::ai::mcp::pure::ServerCfg;

/// 取主窗口 HWND（转成 `isize` 穿过 `spawn_blocking` 的 Send 边界）。取不到返回 `None`，
/// 调用方退化为无 owner 的 MessageBox。
#[cfg(windows)]
pub(super) fn main_window_owner(app: &tauri::AppHandle) -> Option<isize> {
    use tauri::Manager;
    app.get_webview_window("main")
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize)
}

#[cfg(not(windows))]
pub(super) fn main_window_owner(_app: &tauri::AppHandle) -> Option<isize> {
    None
}

/// 哪些字符不能原样进系统对话框：控制符（Cc）、bidi 控制 / 隔离符，以及零宽等不可见
/// 格式符（Cf）、行 / 段分隔符（Zl/Zp）。它们能把确认文案的显示顺序改掉或藏起关键内容。
#[cfg(windows)]
fn is_unsafe_display_char(c: char) -> bool {
    if c.is_control() {
        return true;
    }
    matches!(
        c,
        '\u{00AD}' // SOFT HYPHEN
            | '\u{061C}' // ARABIC LETTER MARK
            | '\u{180E}' // MONGOLIAN VOWEL SEPARATOR
            | '\u{200B}'..='\u{200F}' // 零宽空格 / 连接符 + LRM / RLM
            | '\u{2028}' | '\u{2029}' // 行分隔符 / 段分隔符
            | '\u{202A}'..='\u{202E}' // bidi 嵌入 / 覆盖
            | '\u{2060}'..='\u{2064}' // word joiner / 不可见运算符
            | '\u{2066}'..='\u{206F}' // bidi 隔离 + 已弃用格式符
            | '\u{FEFF}' // BOM / 零宽不换行空格
            | '\u{FFF9}'..='\u{FFFB}' // 注释锚点
            | '\u{E0001}'
            | '\u{E0020}'..='\u{E007F}' // 标签字符
    )
}

#[cfg(windows)]
fn sanitize_display(s: &str) -> String {
    s.chars()
        .map(|c| if is_unsafe_display_char(c) { ' ' } else { c })
        .collect()
}

#[cfg(windows)]
fn truncate_points(s: &str, max: usize) -> String {
    let mut out = String::new();
    for (n, c) in s.chars().enumerate() {
        if n >= max {
            out.push('…');
            break;
        }
        out.push(c);
    }
    out
}

#[cfg(windows)]
fn safe_display(s: &str, max: usize) -> String {
    truncate_points(&sanitize_display(s), max)
}

/// 按 Windows 命令行参数规则展示一个 token：空串、含空白 / 引号 / 控制符的参数用双引号
/// 包住；引号前的反斜杠与结尾反斜杠按 `CommandLineToArgvW` 规则加倍。调用前已把不可见
/// 字符替换成空格，因此被替换出的空白也会触发出引号，不会把单个参数伪装成多个。
#[cfg(windows)]
fn quote_arg(arg: &str) -> String {
    let needs_quote = arg.is_empty()
        || arg
            .chars()
            .any(|c| c.is_whitespace() || c == '"' || c.is_control());
    if !needs_quote {
        return arg.to_string();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for c in arg.chars() {
        match c {
            '\\' => {
                backslashes += 1;
                out.push('\\');
            }
            '"' => {
                for _ in 0..=backslashes {
                    out.push('\\');
                }
                out.push('"');
                backslashes = 0;
            }
            _ => {
                backslashes = 0;
                out.push(c);
            }
        }
    }
    for _ in 0..backslashes {
        out.push('\\');
    }
    out.push('"');
    out
}

#[cfg(windows)]
fn command_preview(cfg: &ServerCfg) -> String {
    let mut s = quote_arg(&sanitize_display(&cfg.command));
    for a in &cfg.args {
        s.push(' ');
        s.push_str(&quote_arg(&sanitize_display(a)));
    }
    truncate_points(&s, 160)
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

#[cfg(windows)]
fn call_confirm_text(cfg: &ServerCfg, tool: &str, args: &serde_json::Value) -> String {
    let server = safe_display(&cfg.name, 48);
    let tool = safe_display(tool, 72);
    let cmdline = command_preview(cfg);
    let args = args_preview(args);
    format!(
        "允许 Modulo 调用 MCP 服务「{server}」的工具「{tool}」吗？\n\n\
         将运行：{cmdline}\n\
         本次参数：{args}\n\n\
         这会使用或启动一个外部程序，工具将按它自己的权限执行。\n\
         命令行最多显示前 160 个字符，参数摘要最多显示前 240 个字符，\n\
         超出部分以「…」截断。\n\
         选「否」或直接关闭对话框都不会执行。"
    )
}

/// F-29：列工具清单的文案。列清单同样会启动外部进程，所以复用同一条原生确认真值；
/// 文案写清「读取工具清单」而不是调用某个工具，避免误导。
#[cfg(windows)]
fn list_confirm_text(cfg: &ServerCfg) -> String {
    let server = safe_display(&cfg.name, 48);
    let cmdline = command_preview(cfg);
    format!(
        "允许 Modulo 启动 MCP 服务「{server}」并读取它的工具清单吗？\n\n\
         将运行：{cmdline}\n\n\
         这会使用或启动一个外部程序，它将以自己的权限执行。\n\
         命令行最多显示前 160 个字符，超出部分以「…」截断。\n\
         选「否」或直接关闭对话框都不会启动或连接这个服务。\n\
         同一份连接配置在本次运行里只确认一次；配置改过会重新询问。"
    )
}

/// 弹系统原生「是 / 否」框：`Some(true)` = 用户点是，`Some(false)` = 用户点否 / 关框，
/// `None` = 框根本没显示出来（系统失败，不能归咎于用户）。
#[cfg(windows)]
fn ask_native(caption: &str, text: &str, owner: Option<isize>) -> Option<bool> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO,
    };

    let text = HSTRING::from(text);
    let caption = HSTRING::from(caption);
    // owner 由命令层从主窗口取来（HWND 内部是裸指针，过 spawn_blocking 前转成 isize）。
    // 不用 GetForegroundWindow：那可能是别的进程的窗口，会把对话框挂错地方，甚至禁用
    // 用户正在用的应用。MB_SETFOREGROUND 只是请求，仍受系统前台锁约束；有 owner 时框
    // 至少跟随主窗口层级，取不到主窗口时才退回无 owner。
    let owner = owner.map(|h| HWND(h as *mut std::ffi::c_void));
    let r = unsafe {
        MessageBoxW(
            owner,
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
    owner: Option<isize>,
) -> Result<(), String> {
    let text = call_confirm_text(cfg, tool, args);
    match ask_native("Modulo · MCP 调用确认", &text, owner) {
        Some(true) => Ok(()),
        None => Err("原生确认无法显示，这次调用没有执行".to_string()),
        Some(false) => Err("用户在原生确认里拒绝了这次 MCP 调用（没有执行）".to_string()),
    }
}

#[cfg(windows)]
pub(super) fn native_confirm_list(cfg: &ServerCfg, owner: Option<isize>) -> Result<(), String> {
    let text = list_confirm_text(cfg);
    match ask_native("Modulo · MCP 列工具确认", &text, owner) {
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
    _owner: Option<isize>,
) -> Result<(), String> {
    Err("这个平台还没有原生确认，已拒绝这次 MCP 调用（不会在无确认的情况下执行）".to_string())
}

#[cfg(not(windows))]
pub(super) fn native_confirm_list(_cfg: &ServerCfg, _owner: Option<isize>) -> Result<(), String> {
    Err("这个平台还没有原生确认，已拒绝这次列工具（不会在无确认的情况下启动服务）".to_string())
}

/// 文案 / 清洗 / 引号规则的单测（不弹真实 MessageBox）。
#[cfg(all(test, windows))]
#[path = "client_confirm_tests.rs"]
mod tests;
