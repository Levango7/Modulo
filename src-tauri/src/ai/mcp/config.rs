//! F-38：MCP 配置域的 Rust 写路径（判据④「本地 JS 写路径下沉 Rust」第三刀）。
//!
//! 盘上文档 `modulo.mcp.v1` 只由这里写：`mcp_config_add` / `mcp_config_update` /
//! `mcp_config_remove` / `mcp_config_toggle` / `mcp_config_gate` 五个命令在 Rust 里做
//! 与 `src/vue/mcpCore.ts` 同口径的字段校验 / 参数切分 / 上限 / id 分配 / gate 推导，
//! 再经 `storage::write_doc_raw` 原子落盘。返回形状 `{servers, gate, error}` 与前端
//! `McpApi` 对齐：`error` 是给用户看的那句人话（成功为 null）。
//!
//! **边界**：Rust 校验的是配置文档语义，不替代应用内审批与原生确认；通用 `write_doc`
//! 仍为备份 / 恢复 / 其它域保留；桌面端配置写入经这组命令，web 端仍走 localStorage 的
//! JS 实现。不得宣称「绕过 UI 无效」或判据④完整成立。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::client::MCP_DOC_KEY;
use super::pure::{
    self, ServerCfg, MCP_ARGS_MAX, MCP_ARG_MAX, MCP_CMD_MAX, MCP_ENV_KEY_MAX, MCP_ENV_MAX,
    MCP_ENV_VALUE_MAX, MCP_MAX, MCP_NAME_MAX,
};
use crate::storage::{read_doc_raw, write_doc_raw};

/// 表单里的原始输入（args 是一整行文本，env 是每行 KEY=VALUE，入库时才解析）。
#[derive(Debug, Clone, Deserialize)]
pub struct McpDraft {
    pub name: String,
    pub command: String,
    pub args: String,
    #[serde(default)]
    pub env: String,
}

/// 返回给前端的单条配置（字段与 TS `McpServer` 同形；空 env 不写键，旧档形状不变）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct McpServerOut {
    pub id: String,
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub enabled: bool,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
}

impl From<&ServerCfg> for McpServerOut {
    fn from(s: &ServerCfg) -> Self {
        Self {
            id: s.id.clone(),
            name: s.name.clone(),
            command: s.command.clone(),
            args: s.args.clone(),
            enabled: s.enabled,
            env: s.env.clone(),
        }
    }
}

/// 命令统一返回形状：当前权威列表 + 总开关 + 拒收理由（成功为 `None`）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct McpConfigResult {
    pub servers: Vec<McpServerOut>,
    pub gate: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Cleaned {
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
}

/// F-40：把表单里的多行 KEY=VALUE 解析成显式环境变量（与 TS `splitEnv` 同口径）。
/// 空行忽略；key 去首尾空白、value 去首尾空白；重复按大小写不敏感判；`NODE_OPTIONS` 拒收。
pub fn split_env(text: &str) -> Result<BTreeMap<String, String>, String> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut out: BTreeMap<String, String> = BTreeMap::new();
    for (idx, line) in normalized.split('\n').enumerate() {
        let n = idx + 1;
        if line.trim().is_empty() {
            continue;
        }
        let Some((raw_key, raw_value)) = line.split_once('=') else {
            return Err(format!("第 {n} 行：环境变量要写成 KEY=VALUE"));
        };
        let key = raw_key.trim();
        let value = raw_value.trim();
        if !pure::valid_env_key(key) {
            return Err(format!(
                "第 {n} 行：环境变量名只能由字母、数字、下划线组成，且不能以数字开头"
            ));
        }
        if pure::point_count(key) > MCP_ENV_KEY_MAX {
            return Err(format!(
                "第 {n} 行：环境变量名最多 {MCP_ENV_KEY_MAX} 个字符"
            ));
        }
        if pure::blocked_env_key(key) {
            return Err(format!(
                "第 {n} 行：NODE_OPTIONS 不放行（会向子进程注入代码）"
            ));
        }
        if out.keys().any(|k| k.eq_ignore_ascii_case(key)) {
            return Err(format!("第 {n} 行：环境变量 {key} 重复"));
        }
        if value.contains('\0') {
            return Err(format!("第 {n} 行：环境变量 {key} 的值不能包含 NUL"));
        }
        if pure::point_count(value) > MCP_ENV_VALUE_MAX {
            return Err(format!(
                "第 {n} 行：环境变量 {key} 的值最多 {MCP_ENV_VALUE_MAX} 个字"
            ));
        }
        if out.len() >= MCP_ENV_MAX {
            return Err(format!(
                "第 {n} 行：环境变量最多 {MCP_ENV_MAX} 个（每行 KEY=VALUE）"
            ));
        }
        out.insert(key.to_string(), value.to_string());
    }
    Ok(out)
}

/// 与 TS `splitArgs` 逐字同口径：只认双引号包住带空格的参数，不经过 shell、不做转义。
pub fn split_args(text: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut started = false;
    for ch in text.chars() {
        if ch == '"' {
            quoted = !quoted;
            started = true;
            continue;
        }
        if !quoted && (ch == ' ' || ch == '\t') {
            if started {
                out.push(std::mem::take(&mut cur));
                started = false;
            }
            continue;
        }
        cur.push(ch);
        started = true;
    }
    if quoted {
        return Err("参数里的双引号没有配对".to_string());
    }
    if started {
        out.push(cur);
    }
    Ok(out)
}

/// 三格字段的唯一闸门：顺序与文案逐字照 `mcpCore.checkFields`（先名字、再命令、最后参数）。
pub fn check_fields(name: &str, command: &str, args: &[String]) -> Result<Cleaned, String> {
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() {
        return Err("给它起个名字，方便在列表里认出来".to_string());
    }
    if pure::has_control(trimmed_name) {
        return Err("名字里不能有换行或 NUL".to_string());
    }
    let name_len = pure::point_count(trimmed_name);
    if name_len > MCP_NAME_MAX {
        return Err(format!(
            "名字最多 {MCP_NAME_MAX} 个字（现在 {name_len} 个）"
        ));
    }

    let trimmed_cmd = command.trim();
    if trimmed_cmd.is_empty() {
        return Err("命令不能为空，比如 npx".to_string());
    }
    if pure::has_control(trimmed_cmd) {
        return Err("命令里不能有换行或 NUL".to_string());
    }
    if trimmed_cmd.contains('"') {
        return Err("命令里不能有双引号".to_string());
    }
    if trimmed_cmd.contains('\u{3000}') {
        return Err("命令里有全角空格，换成半角空格".to_string());
    }
    let cmd_len = pure::point_count(trimmed_cmd);
    if cmd_len > MCP_CMD_MAX {
        return Err(format!("命令最多 {MCP_CMD_MAX} 个字（现在 {cmd_len} 个）"));
    }

    if args.len() > MCP_ARGS_MAX {
        return Err(format!(
            "参数最多 {MCP_ARGS_MAX} 个（现在 {} 个）",
            args.len()
        ));
    }
    for (i, arg) in args.iter().enumerate() {
        let n = i + 1;
        if pure::has_control(arg) {
            return Err(format!("第 {n} 个参数里有换行或 NUL"));
        }
        if arg.contains('"') {
            return Err(format!("第 {n} 个参数里有双引号，这一层不支持转义"));
        }
        if arg.contains('\u{3000}') {
            return Err(format!("第 {n} 个参数里有全角空格，换成半角空格"));
        }
        let len = pure::point_count(arg);
        if len > MCP_ARG_MAX {
            return Err(format!("第 {n} 个参数太长（最多 {MCP_ARG_MAX} 个字）"));
        }
    }
    Ok(Cleaned {
        name: trimmed_name.to_string(),
        command: trimmed_cmd.to_string(),
        args: args.to_vec(),
        env: BTreeMap::new(),
    })
}

/// 与 TS `validateDraft` 同序：先切参数，再切环境变量，再走三格闸门。
pub fn validate_draft(draft: &McpDraft) -> Result<Cleaned, String> {
    let args = split_args(&draft.args)?;
    let env = split_env(&draft.env)?;
    let mut checked = check_fields(&draft.name, &draft.command, &args)?;
    checked.env = env;
    Ok(checked)
}

/// 新增：满 8 条先拒；校验失败不落盘。成功时给最小空位 id，`enabled` 默认 true。
pub fn add_server(servers: &[ServerCfg], draft: &McpDraft) -> Result<Vec<ServerCfg>, String> {
    if servers.len() >= MCP_MAX {
        return Err(format!("最多 {MCP_MAX} 个服务，先删一个再加"));
    }
    let checked = validate_draft(draft)?;
    let mut next = servers.to_vec();
    next.push(ServerCfg {
        id: pure::next_id(servers),
        name: checked.name,
        command: checked.command,
        args: checked.args,
        enabled: true,
        env: checked.env,
    });
    Ok(next)
}

/// 改一条：id 存在才改（id / enabled 不动），校验失败不落盘。
pub fn update_server(
    servers: &[ServerCfg],
    id: &str,
    draft: &McpDraft,
) -> Result<Vec<ServerCfg>, String> {
    if !servers.iter().any(|s| s.id == id) {
        return Err("这条服务已经不在了，刷新一下列表".to_string());
    }
    let checked = validate_draft(draft)?;
    Ok(servers
        .iter()
        .map(|s| {
            if s.id == id {
                ServerCfg {
                    id: s.id.clone(),
                    name: checked.name.clone(),
                    command: checked.command.clone(),
                    args: checked.args.clone(),
                    enabled: s.enabled,
                    env: checked.env.clone(),
                }
            } else {
                s.clone()
            }
        })
        .collect())
}

/// 删除：未知 id 幂等返回同内容的列表（调用方照常落盘）。
pub fn remove_server(servers: &[ServerCfg], id: &str) -> Vec<ServerCfg> {
    servers.iter().filter(|s| s.id != id).cloned().collect()
}

/// 启停：未知 id 或状态未变也返回同内容列表（调用方照常落盘）。
pub fn toggle_server(servers: &[ServerCfg], id: &str, enabled: bool) -> Vec<ServerCfg> {
    servers
        .iter()
        .map(|s| {
            if s.id == id {
                ServerCfg {
                    enabled,
                    ..s.clone()
                }
            } else {
                s.clone()
            }
        })
        .collect()
}

fn result(servers: &[ServerCfg], gate: bool, error: Option<String>) -> McpConfigResult {
    McpConfigResult {
        servers: servers.iter().map(McpServerOut::from).collect(),
        gate,
        error,
    }
}

/// 盘上文档的序列化形状（`version` / `gate` / `servers`，与 `mcpDoc.serializeServers` 同形）。
#[derive(Serialize)]
struct DocOut {
    version: u32,
    gate: bool,
    servers: Vec<McpServerOut>,
}

pub fn serialize_doc(servers: &[ServerCfg], gate: bool) -> String {
    let doc = DocOut {
        version: 1,
        gate,
        servers: servers.iter().map(McpServerOut::from).collect(),
    };
    serde_json::to_string(&doc).unwrap_or_else(|_| r#"{"version":1,"servers":[]}"#.to_string())
}

/// 读盘：与 `pure::parse_doc` 同口径（坏条目逐条丢弃、缺 gate 按启用条目推导）。
fn load(app: &AppHandle) -> Result<(Vec<ServerCfg>, bool), String> {
    let raw = read_doc_raw(app, MCP_DOC_KEY)?.unwrap_or_default();
    let doc = pure::parse_doc(&raw);
    Ok((doc.servers, doc.gate))
}

fn save(app: &AppHandle, servers: &[ServerCfg], gate: bool) -> Result<(), String> {
    write_doc_raw(app, MCP_DOC_KEY, &serialize_doc(servers, gate))
}

#[tauri::command]
pub fn mcp_config_add(app: AppHandle, draft: McpDraft) -> Result<McpConfigResult, String> {
    let (servers, gate) = load(&app)?;
    match add_server(&servers, &draft) {
        Ok(next) => {
            save(&app, &next, gate)?;
            Ok(result(&next, gate, None))
        }
        Err(err) => Ok(result(&servers, gate, Some(err))),
    }
}

#[tauri::command]
pub fn mcp_config_update(
    app: AppHandle,
    id: String,
    draft: McpDraft,
) -> Result<McpConfigResult, String> {
    let (servers, gate) = load(&app)?;
    match update_server(&servers, &id, &draft) {
        Ok(next) => {
            save(&app, &next, gate)?;
            Ok(result(&next, gate, None))
        }
        Err(err) => Ok(result(&servers, gate, Some(err))),
    }
}

#[tauri::command]
pub fn mcp_config_remove(app: AppHandle, id: String) -> Result<McpConfigResult, String> {
    let (servers, gate) = load(&app)?;
    let next = remove_server(&servers, &id);
    save(&app, &next, gate)?;
    Ok(result(&next, gate, None))
}

#[tauri::command]
pub fn mcp_config_toggle(
    app: AppHandle,
    id: String,
    enabled: bool,
) -> Result<McpConfigResult, String> {
    let (servers, gate) = load(&app)?;
    let next = toggle_server(&servers, &id, enabled);
    save(&app, &next, gate)?;
    Ok(result(&next, gate, None))
}

#[tauri::command]
pub fn mcp_config_gate(app: AppHandle, enabled: bool) -> Result<McpConfigResult, String> {
    let (servers, _) = load(&app)?;
    save(&app, &servers, enabled)?;
    Ok(result(&servers, enabled, None))
}

#[cfg(test)]
#[path = "config_tests.rs"]
mod tests;
