//! MCP 执行策略的**配置绑定**（F-17 第一切片；复审后修订）。
//!
//! 这一层只回答两件事：
//! 1. **用户的「确认」是不是对当前这份启动配置（command + args）做的？**
//!    —— `Confirmed` 把 server id 映射到启动参数指纹；配置变了就必须重新确认。
//! 2. **当前会话是不是用当前这份配置起的？**
//!    —— 指纹同时作为 `session_for` 的复用判据；旧进程不会顶着新配置继续跑。
//!
//! **它不回答「用户是否点过这一次允许」**：没有原生手势，IPC 无法证明；每调同意仍是
//! UI 层的事。它也**不校验工具名**（广告工具 allowlist 是后续切片）。见
//! `docs/design/F-17-EXEC-POLICY.md` 的威胁模型。
//!
//! 三条纪律：
//! 1. **纯状态、不落盘**：与 `McpState` 同生命周期，重启清零；不新增配置字段。
//! 2. **fail closed**：没有确认记录 / 锁中毒 / 指纹对不上，一律拒绝。
//! 3. **锁是叶子锁**：只在查 / 记时短暂持有；不跨 `await`，不嵌套进进程表 / 会话锁。

use std::collections::HashMap;
use std::sync::Mutex;

use super::pure::{require_confirmed, ServerCfg};

/// 启动参数指纹：`command` + 每个 `arg` 的长度前缀拼接。
///
/// **只管"进程怎么起"**：不包含 id / name / enabled。名字只是展示字段；enabled 由
/// `pure::pick` 在更早的闸门单独拒绝；id 本身就是映射键。
///
/// 长度前缀防歧义：`["ab","c"]` 与 `["a","bc"]` 不能拼成同一串。
pub fn fingerprint(cfg: &ServerCfg) -> String {
    fn push(out: &mut String, part: &str) {
        out.push_str(&part.len().to_string());
        out.push(':');
        out.push_str(part);
        out.push('|');
    }
    let mut out = String::new();
    push(&mut out, &cfg.command);
    for a in &cfg.args {
        push(&mut out, a);
    }
    out
}

/// 按 server id 记「用户确认的是哪一份启动配置」。
#[derive(Default)]
pub struct Confirmed {
    inner: Mutex<HashMap<String, String>>,
}

impl Confirmed {
    /// 记下「用户确认了当前配置」。幂等：同一份配置重复确认不产生新状态。
    pub fn record(&self, cfg: &ServerCfg) -> Result<(), String> {
        let mut map = self
            .inner
            .lock()
            .map_err(|_| "确认记录锁坏了".to_string())?;
        let _ = map.insert(cfg.id.clone(), fingerprint(cfg));
        Ok(())
    }

    /// J4 闸门：必须确认过**当前这份配置**。配置改过 = 旧确认失效，要求重新确认。
    pub fn check(&self, cfg: &ServerCfg) -> Result<(), String> {
        let map = self
            .inner
            .lock()
            .map_err(|_| "确认记录锁坏了".to_string())?;
        let Some(recorded) = map.get(&cfg.id) else {
            return require_confirmed(false, &cfg.name);
        };
        if recorded != &fingerprint(cfg) {
            return Err(format!(
                "「{}」的连接配置变过，旧确认已失效 —— 请重新确认这个服务",
                cfg.name
            ));
        }
        Ok(())
    }

    /// 只用于测试 / 诊断：这个 id 有没有确认记录（不校验当前配置）。
    #[cfg(test)]
    fn has(&self, id: &str) -> bool {
        self.inner
            .lock()
            .map(|m| m.contains_key(id))
            .unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(args: &[&str]) -> ServerCfg {
        ServerCfg {
            id: "s1".to_string(),
            name: "假服务".to_string(),
            command: "node".to_string(),
            args: args.iter().map(|x| x.to_string()).collect(),
            enabled: true,
        }
    }

    #[test]
    fn 没确认过一律拒绝() {
        let state = Confirmed::default();
        let err = state.check(&cfg(&["a.js"])).unwrap_err();
        assert!(err.contains("还没有确认过"), "文案要指出先确认：{err}");
    }

    #[test]
    fn 确认后放行_换配置后失效() {
        let state = Confirmed::default();
        let a = cfg(&["a.js"]);
        state.record(&a).expect("确认应当成功");
        assert!(state.check(&a).is_ok(), "同一份配置应当放行");
        let b = cfg(&["b.js"]);
        let err = state.check(&b).unwrap_err();
        assert!(err.contains("连接配置变过"), "配置变更要如实说：{err}");
        assert!(
            !err.contains("还没有确认过"),
            "不是'没确认'，是'旧确认失效'"
        );
    }

    #[test]
    fn 重复确认幂等且更新到新配置() {
        let state = Confirmed::default();
        let a = cfg(&["a.js"]);
        let b = cfg(&["b.js"]);
        for _ in 0..3 {
            state.record(&a).expect("重复确认应当成功");
        }
        assert!(state.has("s1"));
        assert!(state.check(&a).is_ok());
        assert!(state.check(&b).is_err(), "旧配置不能放行新配置");
        state.record(&b).expect("重新确认新配置应当成功");
        assert!(state.check(&b).is_ok(), "重新确认后新配置放行");
    }

    #[test]
    fn 参数边界不同不会被拼成同一指纹() {
        assert_ne!(
            fingerprint(&cfg(&["ab", "c"])),
            fingerprint(&cfg(&["a", "bc"])),
            "长度前缀拼接必须防歧义"
        );
    }

    #[test]
    fn 名字与启用态不参与指纹() {
        let a = cfg(&["a.js"]);
        let mut b = a.clone();
        b.name = "改个名".to_string();
        b.enabled = false;
        assert_eq!(
            fingerprint(&a),
            fingerprint(&b),
            "只有 command/args 决定进程"
        );
    }
}
