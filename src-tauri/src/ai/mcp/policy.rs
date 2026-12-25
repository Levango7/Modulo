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
    out.push('|');
    push(&mut out, "args");
    for a in &cfg.args {
        push(&mut out, a);
    }
    out.push('|');
    push(&mut out, "env");
    // F-40：env 也是启动配置；BTreeMap 已按 key 排序，长度前缀防拼接歧义。
    for (k, v) in &cfg.env {
        push(&mut out, k);
        push(&mut out, v);
    }
    out
}

/// F-29：`mcp_list_tools` 的**原生确认授权**（按 server id 记启动配置指纹）。
///
/// 与 [`Confirmed`] 的区别：`Confirmed` 是应用内「允许本会话使用」；这里记的是用户
/// 在系统原生对话框里点过「是」（F-17 B 只覆盖 `tools/call`，F-29 把列工具也接上）。
/// 语义：
/// - 首次列清单（或配置变更后）必须过一次原生确认才记授权；
/// - 同一份启动配置在本次进程运行内只弹一次（`gather` 每轮都拉清单，不能每轮弹框）；
/// - 配置改了指纹对不上 ⇒ 视为未授权，下次列清单重新弹；
/// - 只有内存态、重启清零；**授权不落盘**。
#[derive(Default)]
pub struct ListNativeGrant {
    inner: Mutex<HashMap<String, String>>,
}

impl ListNativeGrant {
    /// 当前这份配置是否已有原生列清单授权（指纹一致才算）。
    pub fn granted(&self, cfg: &ServerCfg) -> bool {
        self.inner
            .lock()
            .map(|m| m.get(&cfg.id) == Some(&fingerprint(cfg)))
            .unwrap_or(false)
    }

    /// 原生确认放行后记录授权（绑定当前配置指纹）。
    pub fn record(&self, cfg: &ServerCfg) -> Result<(), String> {
        let mut map = self
            .inner
            .lock()
            .map_err(|_| "列清单原生确认记录锁坏了".to_string())?;
        let _ = map.insert(cfg.id.clone(), fingerprint(cfg));
        Ok(())
    }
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
            env: Default::default(),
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
            "只有 command/args/env 决定进程"
        );
    }

    #[test]
    fn 改显式环境变量也算换配置() {
        let a = cfg(&["a.js"]);
        let mut b = a.clone();
        b.env.insert("MODE".to_string(), "fast".to_string());
        assert_ne!(
            fingerprint(&a),
            fingerprint(&b),
            "env 变了旧确认 / 原生授权必须失效"
        );
        let mut c = b.clone();
        c.env.insert("MODE".to_string(), "slow".to_string());
        assert_ne!(fingerprint(&b), fingerprint(&c), "env 值变化也要变");
    }

    #[test]
    fn 列清单原生授权_默认无_记录后同配置放行_换配置失效() {
        let grant = ListNativeGrant::default();
        let a = cfg(&["a.js"]);
        assert!(!grant.granted(&a), "从未授权时必须要求原生确认");
        grant.record(&a).expect("记录授权应当成功");
        assert!(grant.granted(&a), "同一份配置应当免再弹框");
        assert!(
            grant.granted(&ServerCfg {
                name: "改个名".to_string(),
                enabled: false,
                ..a.clone()
            }),
            "名字 / 启用态不参与指纹"
        );
        let b = cfg(&["b.js"]);
        assert!(!grant.granted(&b), "换了启动配置旧授权必须失效");
        let other = ServerCfg {
            id: "s2".to_string(),
            ..a.clone()
        };
        assert!(!grant.granted(&other), "授权按 server id 隔离");
    }
}
