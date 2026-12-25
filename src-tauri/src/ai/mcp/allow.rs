//! MCP 广告工具 allowlist（F-17 A，2026-12-04）。
//!
//! 这一层只回答：**这次 `mcp_call` 的工具名，是否在该服务最近一次 `tools/list`
//! 广告过的清单里？** 它不证明"用户点过允许"（那是 UI 审批层的事，见
//! `docs/design/F-17-EXEC-POLICY.md`），也不改变正常模型路径——模型能调哪些工具
//! 已由前端 `routeToolCall` 限制；这里是 Rust 侧冗余不变量 / 防未来新通道误用。
//!
//! 三条纪律：
//! 1. **内存态、不落盘**：与 `McpState` 同生命周期，重启清零；不新增配置字段。
//! 2. **fail closed**：没列过清单 / 列清单失败 / 配置指纹变了 / 工具名不合法，一律拒绝。
//! 3. **锁是叶子锁**：只在查 / 记时短暂持有；不跨 `await`，不嵌套进进程表 / 会话锁。

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use super::policy::fingerprint;
use super::pure::ServerCfg;

/// 策略拒绝的稳定前缀：前端 `toolExec` 只放行此前缀后的安全人话，其他 MCP 错误仍统一
/// 收敛为"没能连上 MCP 服务"（避免把本机路径 / 服务端原文带进回喂与历史）。
pub const POLICY_PREFIX: &str = "MCP_POLICY:";

/// 原生确认拒绝的稳定前缀（F-17 B）。与 [`POLICY_PREFIX`] 分开是给前端一个可判别的
/// 机器语义：`MCP_POLICY:` = 清单/配置可能过期（丢缓存重列）；`MCP_DENY:` = 用户拒绝 /
/// 对话框不可用 / 并发确认占位 —— 这些不说明清单失效，不应触发重新 list。
pub const DENY_PREFIX: &str = "MCP_DENY:";

/// 工具名合法性：与前端 `mcpTools` 的 `^[A-Za-z0-9_-]{1,64}$` 同口径。
///
/// 服务是外部进程，可能广告带控制字符 / bidi / 空白的名字；这些名字即使被调用方
/// 精确猜中也不该进入 allowlist。**不做大小写 / Unicode 归一化**：MCP 工具名就是
/// 精确字符串，归一化只会制造"看起来一样、其实不同"的误放。
pub fn valid_tool_name(name: &str) -> bool {
    let mut count = 0usize;
    for c in name.chars() {
        count += 1;
        if count > 64 {
            return false;
        }
        if !(c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            return false;
        }
    }
    count > 0
}

/// 一个服务的 allowlist：配置指纹 + 是否只拿到第一页 + 合法工具名集合。
#[derive(Debug, Clone, PartialEq)]
struct ToolAllow {
    fingerprint: String,
    partial: bool,
    names: HashSet<String>,
}

/// `McpState` 里的 allowlist 表。每个服务一条；配置变了 / 重新确认 / 列清单失败时清。
#[derive(Default)]
pub struct ToolAllowState {
    inner: Mutex<HashMap<String, ToolAllow>>,
}

impl ToolAllowState {
    /// 记下一次**成功**的 `tools/list`。只留合法名字；`partial` 如实标注"还有下一页"。
    pub fn remember(
        &self,
        cfg: &ServerCfg,
        names: impl IntoIterator<Item = String>,
        partial: bool,
    ) {
        let allow = ToolAllow {
            fingerprint: fingerprint(cfg),
            partial,
            names: names.into_iter().filter(|n| valid_tool_name(n)).collect(),
        };
        if let Ok(mut map) = self.inner.lock() {
            let _ = map.insert(cfg.id.clone(), allow);
        }
        // 锁中毒：保持原样（下次 check 会按"没有清单"拒绝），不 panic。
    }

    /// 清掉一个服务的清单（删除 / 停用 / 重新确认 / 列清单失败时调用）。
    pub fn clear(&self, server_id: &str) {
        if let Ok(mut map) = self.inner.lock() {
            let _ = map.remove(server_id);
        }
    }

    /// 这次调用放不放行。错误文案是稳定人话，不泄露服务内部信息。
    pub fn check(&self, cfg: &ServerCfg, tool: &str) -> Result<(), String> {
        if !valid_tool_name(tool) {
            return Err(
                "工具名不合法（只允许字母 / 数字 / 下划线 / 连字符，最多 64 个）".to_string(),
            );
        }
        let guard = self
            .inner
            .lock()
            .map_err(|_| "工具清单锁坏了，先刷新工具清单再试".to_string())?;
        let Some(allow) = guard.get(&cfg.id) else {
            return Err(format!(
                "「{}」还没有列过工具清单，先刷新工具清单再调用（拒绝盲调）",
                cfg.name
            ));
        };
        if allow.fingerprint != fingerprint(cfg) {
            return Err(format!(
                "「{}」的连接配置变过，旧工具清单已失效；先刷新工具清单",
                cfg.name
            ));
        }
        if !allow.names.contains(tool) {
            if allow.partial {
                return Err(format!(
                    "「{}」的工具清单没拿全（服务还有下一页），先刷新清单再调「{tool}」",
                    cfg.name
                ));
            }
            return Err(format!(
                "「{}」没有广告工具「{tool}」；先刷新工具清单，不要凭猜测调",
                cfg.name
            ));
        }
        Ok(())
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
    fn 没列过清单一律拒绝() {
        let state = ToolAllowState::default();
        let err = state.check(&cfg(&["a.js"]), "ping").unwrap_err();
        assert!(
            err.contains("还没有列过工具清单"),
            "文案要指出先列清单：{err}"
        );
    }

    #[test]
    fn 广告过的放行_没广告的拒绝() {
        let state = ToolAllowState::default();
        let c = cfg(&["a.js"]);
        state.remember(&c, ["ping".to_string(), "echo".to_string()], false);
        assert!(state.check(&c, "ping").is_ok());
        assert!(state.check(&c, "echo").is_ok());
        let err = state.check(&c, "delete_all").unwrap_err();
        assert!(
            err.contains("没有广告工具"),
            "文案要指出工具未被广告：{err}"
        );
        assert!(err.contains("delete_all"), "错误里要带被拒的工具名");
    }

    #[test]
    fn 配置变了旧清单失效() {
        let state = ToolAllowState::default();
        state.remember(&cfg(&["a.js"]), ["ping".to_string()], false);
        let err = state.check(&cfg(&["b.js"]), "ping").unwrap_err();
        assert!(err.contains("连接配置变过"), "文案要指出配置变更：{err}");
        assert!(!err.contains("还没有列过"), "不是'没列过'，是'清单失效'");
    }

    #[test]
    fn 清掉之后重新变成没列过() {
        let state = ToolAllowState::default();
        let c = cfg(&["a.js"]);
        state.remember(&c, ["ping".to_string()], false);
        state.clear(&c.id);
        let err = state.check(&c, "ping").unwrap_err();
        assert!(
            err.contains("还没有列过工具清单"),
            "清除后必须回到 fail-closed：{err}"
        );
    }

    #[test]
    fn 清单只拿第一页时_未知名提示刷新而不是断言不存在() {
        let state = ToolAllowState::default();
        let c = cfg(&["a.js"]);
        state.remember(&c, ["ping".to_string()], true);
        let err = state.check(&c, "page2_tool").unwrap_err();
        assert!(err.contains("没拿全"), "必须如实说清单不完整：{err}");
        assert!(err.contains("page2_tool"), "错误里要带被拒的工具名");
    }

    #[test]
    fn 非法工具名不进入白名单也不放行() {
        let state = ToolAllowState::default();
        let c = cfg(&["a.js"]);
        state.remember(
            &c,
            [
                "bad.name".to_string(),
                "line\nbreak".to_string(),
                "ok_tool".to_string(),
            ],
            false,
        );
        assert!(state.check(&c, "ok_tool").is_ok());
        assert!(state.check(&c, "bad.name").is_err(), "非法名调用直接拒绝");
        let err = state.check(&c, "line\nbreak").unwrap_err();
        assert!(err.contains("工具名不合法"), "先按名字合法性拒绝：{err}");
    }

    #[test]
    fn 名字合法性边界() {
        assert!(valid_tool_name("a"));
        assert!(valid_tool_name(&"a".repeat(64)));
        assert!(!valid_tool_name(""));
        assert!(!valid_tool_name(&"a".repeat(65)));
        assert!(!valid_tool_name("tool.name"));
        assert!(!valid_tool_name("tool name"));
        assert!(!valid_tool_name("工\u{200b}具"));
        assert!(!valid_tool_name("a\nb"));
    }
}
