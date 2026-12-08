//! F-17 B：MCP 调用的**原生确认**（Windows MessageBox）。
//!
//! 单独成文件的两个理由：`client.rs` 已贴着「单文件 ≤300 行」的纪律；`unsafe` 与平台分支
//! 集中在一处，读的人不必在命令层里翻。
//!
//! 这是整条链上唯一真正证明「用户此刻同意」的点：界面里的审批是应用内交互，脚本/误触
//! 都能点；这里弹的是操作系统的模态框，按钮是系统的「是/否」，标题归在 Modulo 名下，
//! 默认焦点在「否」（`MB_DEFBUTTON2`），回车不会误放行。
//!
//! Windows 之外没有实现 —— 如实拒绝（fail closed），绝不静默放行。
//! 不新增依赖：`windows 0.62.2` 与 `Win32_Foundation` / `Win32_UI_WindowsAndMessaging`
//! 本来就在 `Cargo.toml` 里。

use crate::ai::mcp::limits::truncate_by_points;
use crate::ai::mcp::pure::ServerCfg;

#[cfg(windows)]
pub(super) fn native_confirm(cfg: &ServerCfg, tool: &str) -> Result<(), String> {
    use windows::core::HSTRING;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO,
    };

    // 服务名/工具名都来自配置或对端清单，长度不可信；截断后再进系统对话框。
    let (server, _) = truncate_by_points(&cfg.name, 48);
    let (tool, _) = truncate_by_points(tool, 72);
    let text = HSTRING::from(format!(
        "允许 Modulo 调用 MCP 服务「{server}」的工具「{tool}」吗？\n\n\
         这会使用或启动一个外部程序，工具将按它自己的权限执行。\n\
         选「否」或直接关闭对话框都不会执行。"
    ));
    let caption = HSTRING::from("Modulo · MCP 调用确认");
    // 句柄只用来让对话框归到当前窗口；拿不到前台窗口也无妨（系统照样弹出来）。
    let owner = unsafe { GetForegroundWindow() };
    let r = unsafe {
        MessageBoxW(
            Some(owner),
            &text,
            &caption,
            MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2,
        )
    };
    if r == IDYES {
        Ok(())
    } else {
        Err("用户在原生确认里拒绝了这次 MCP 调用（没有执行）".to_string())
    }
}

#[cfg(not(windows))]
pub(super) fn native_confirm(_cfg: &ServerCfg, _tool: &str) -> Result<(), String> {
    Err("这个平台还没有原生确认，已拒绝这次 MCP 调用（不会在无确认的情况下执行）".to_string())
}
