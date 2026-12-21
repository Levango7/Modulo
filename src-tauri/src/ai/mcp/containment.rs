//! F-35：MCP 子进程的 Windows 作业对象（Job Object）收容。
//!
//! 目标只有一个：**MCP 会话结束（正常 Drop / 超时 / 应用崩溃）时，整棵进程树一起结束**。
//! 此前 `Session::drop` 只 kill 直接子进程；`npx` / wrapper 脚本派生的孙进程会留在后台。
//! Windows Job Object 的 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 由内核保证：本进程持有
//! 唯一 job handle，句柄关闭（含进程退出）时作业内全部进程被终止；未设置 breakaway，
//! 子进程无法逃出作业。
//!
//! **这不是权限沙箱**：不限制文件系统、网络、注册表或令牌权限，也不限制内存 / CPU；
//! 只做内核强制的生命周期收容。非 Windows 没有实现 —— 与 `client_confirm` 同口径
//! fail closed（返回错误，不静默回落到不受控 spawn）。
//!
//! 为什么必须 suspend → assign → resume：先正常 spawn 再 assign 存在竞态 —— 包装脚本
//! 可能在 assignment 之前就派生孙进程，那个孙进程不会进入作业。`CREATE_SUSPENDED` 让
//! 子进程在 assign 完成前不执行任何指令；`std::process::Child` 不暴露主线程句柄，
//! 所以用 ToolHelp 按 PID 找到线程并 `ResumeThread`。

use std::process::{Child, Command};

/// 持有 Windows 作业对象句柄；Drop 时关句柄（触发 KILL_ON_JOB_CLOSE 收掉整棵进程树）。
pub(super) struct Job {
    #[cfg(windows)]
    handle: windows::Win32::Foundation::HANDLE,
}

// HANDLE 是进程级内核句柄，可以在线程间传递；Session 放在 Arc<AsyncMutex<Session>> 里
// 需要 Send。这里只包一个句柄，不靠线程局部状态，手动标记 Send 是安全的。
unsafe impl Send for Job {}

impl Job {
    /// 显式终止作业内全部进程（超时 / 主动收尸路径用；Drop 的关句柄也会触发）。
    pub(super) fn terminate(&self) {
        #[cfg(windows)]
        unsafe {
            let _ = windows::Win32::System::JobObjects::TerminateJobObject(self.handle, 1);
        }
    }
}

#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.handle);
        }
    }
}

/// 启动一个被作业对象收容的子进程；失败时已清理子进程并返回原因（绝不回落到裸 spawn）。
#[cfg(windows)]
pub(super) fn spawn_contained(command: &mut Command) -> Result<(Child, Job), String> {
    use std::mem::size_of;
    use std::os::windows::process::CommandExt;

    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
    };
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, OpenThread, ResumeThread, CREATE_SUSPENDED, PROCESS_SET_QUOTA,
        PROCESS_TERMINATE, THREAD_SUSPEND_RESUME,
    };

    struct HandleGuard(HANDLE);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    unsafe fn resume_process_threads(pid: u32) -> Result<usize, String> {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)
            .map_err(|e| format!("枚举子进程线程失败：{e}"))?;
        let snap = HandleGuard(snap);
        let mut entry = THREADENTRY32 {
            dwSize: size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        let mut resumed = 0usize;
        let mut ok = Thread32First(snap.0, &mut entry).is_ok();
        while ok {
            if entry.th32OwnerProcessID == pid {
                let thread = OpenThread(THREAD_SUSPEND_RESUME, false, entry.th32ThreadID)
                    .map_err(|e| format!("打开子进程线程失败：{e}"))?;
                let thread = HandleGuard(thread);
                let prev = ResumeThread(thread.0);
                if prev == u32::MAX {
                    return Err("恢复子进程主线程失败（ResumeThread 返回 -1）".to_string());
                }
                resumed += 1;
            }
            ok = Thread32Next(snap.0, &mut entry).is_ok();
        }
        Ok(resumed)
    }

    unsafe fn abort_child(child: &mut Child, job: &Job, reason: String) -> String {
        let _ = TerminateJobObject(job.handle, 1);
        let _ = child.kill();
        let _ = child.wait();
        reason
    }

    unsafe {
        let job_handle =
            CreateJobObjectW(None, PCWSTR::null()).map_err(|e| format!("创建作业对象失败：{e}"))?;
        let job = Job { handle: job_handle };
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job.handle,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const core::ffi::c_void,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
        .map_err(|e| format!("设置作业对象失败：{e}"))?;

        command.creation_flags(CREATE_SUSPENDED.0);
        let mut child = command.spawn().map_err(|e| format!("{e}"))?;
        let process = match OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, child.id()) {
            Ok(h) => HandleGuard(h),
            Err(e) => {
                return Err(abort_child(
                    &mut child,
                    &job,
                    format!("打开子进程句柄失败：{e}"),
                ))
            }
        };
        if let Err(e) = AssignProcessToJobObject(job.handle, process.0) {
            return Err(abort_child(
                &mut child,
                &job,
                format!("把子进程放入作业对象失败（可能当前进程在不支持嵌套作业的环境里）：{e}"),
            ));
        }
        drop(process);
        match resume_process_threads(child.id()) {
            Ok(n) if n > 0 => {}
            Ok(_) => {
                return Err(abort_child(
                    &mut child,
                    &job,
                    "恢复子进程主线程失败（找不到可恢复的线程）".to_string(),
                ))
            }
            Err(e) => return Err(abort_child(&mut child, &job, e)),
        }
        Ok((child, job))
    }
}

/// 非 Windows：没有作业对象实现，如实拒绝（fail closed，不静默放行）。
#[cfg(not(windows))]
pub(super) fn spawn_contained(_command: &mut Command) -> Result<(Child, Job), String> {
    Err("这个平台还没有 MCP 子进程作业对象收容，已拒绝启动服务".to_string())
}
