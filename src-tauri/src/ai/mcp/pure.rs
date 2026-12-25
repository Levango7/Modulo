//! MCP 服务配置的**纯判定层**（F4c-2 第一笔拆出）。
//!
//! 只吃字符串与 JSON：盘上文档的容错解析、三格字段闸门、`pick`、J4 的确认闸门、
//! `tools/call` 的参数体。**不读盘、不起进程、不看时钟** —— 所以能整段复制到仓外跑
//! （`/f/tmp/f4c2-pure2` 的 `include!` 就是这一份原文），因此这里不许出现 `super::` / `crate::`。
//!
//! 判据与 `src/vue/mcp.ts` 的 `parseServers` / `checkFields` 逐条对齐：同一条坏数据
//! 两边都得丢，否则「界面里看不见、Rust 却会去跑」就成了暗门。

use std::collections::BTreeMap;

use serde_json::Value;

// 与 `src/vue/mcp.ts` 同名常量逐个同值，改这里必须同步改那边。
pub const MCP_MAX: usize = 8;
pub const MCP_NAME_MAX: usize = 40;
pub const MCP_CMD_MAX: usize = 260;
pub const MCP_ARGS_MAX: usize = 12;
pub const MCP_ARG_MAX: usize = 260;
pub const MCP_ENV_MAX: usize = 16;
pub const MCP_ENV_KEY_MAX: usize = 64;
pub const MCP_ENV_VALUE_MAX: usize = 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct ServerCfg {
    pub id: String,
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub enabled: bool,
    /// F-40：配置级显式环境变量（在系统白名单之后应用；`NODE_OPTIONS` 不放行）。
    pub env: BTreeMap<String, String>,
}

/// 环境变量名：ASCII 字母 / 数字 / 下划线，首字符不能是数字。
pub(crate) fn valid_env_key(s: &str) -> bool {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// F-30 的 `NODE_OPTIONS` 禁令在显式 env 里同样生效（大小写不敏感）。
pub(crate) fn blocked_env_key(s: &str) -> bool {
    s.eq_ignore_ascii_case("NODE_OPTIONS")
}

/// 环境变量值：不能含 NUL，按码点封顶。
pub(crate) fn valid_env_value(s: &str) -> bool {
    !s.contains('\0') && point_count(s) <= MCP_ENV_VALUE_MAX
}

/// 码点计数。尺子只用 `.count()`（本仓为 `chars().take().collect()` 栽过 0xC0000139）。
pub(crate) fn point_count(s: &str) -> usize {
    s.chars().count()
}

/// 换行 / 回车 / NUL / U+2028（行分隔符）/ U+2029（段分隔符）一律拒收：命令要交给进程执行，
/// 静默改写 argv 比报错更危险。U+2028/U+2029 在 JS 的 `\s` 里算行终止符，但 splitArgs 只认
/// 空格/制表 —— 不放行会让「编辑→保存」往返静默改写 argv，且 Rust spawn 侧会原样传，跨层分叉。
pub(crate) fn has_control(s: &str) -> bool {
    s.chars()
        .any(|c| c == '\n' || c == '\r' || c == '\0' || c == '\u{2028}' || c == '\u{2029}')
}

/// `s` + 数字且首位非 0（TS 侧 `/^s[1-9][0-9]*$/`）。
fn valid_id(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 2 && b[0] == b's' && b[1] != b'0' && b[1..].iter().all(u8::is_ascii_digit)
}

/// 取最小空位：`s1`、`s2`……删了再加不会一路涨。
pub(crate) fn next_id(taken: &[ServerCfg]) -> String {
    let mut n = 1usize;
    while taken.iter().any(|x| x.id == format!("s{n}")) {
        n += 1;
    }
    format!("s{n}")
}

/// 单条清洗。三格字段与 TS 侧 `checkFields` 同判（名字 / 命令 / 参数，全角空格与
/// 双引号都拒收）；给不出合法的一条就 `None`，不替用户补。
fn parse_one(row: &Value, taken: &[ServerCfg]) -> Option<ServerCfg> {
    let o = row.as_object()?;
    let name = o.get("name")?.as_str()?.trim();
    let command = o.get("command")?.as_str()?.trim();
    let mut args = Vec::new();
    for a in o.get("args")?.as_array()? {
        args.push(a.as_str()?.to_string());
    }
    if name.is_empty()
        || command.is_empty()
        || point_count(name) > MCP_NAME_MAX
        || point_count(command) > MCP_CMD_MAX
        || has_control(name)
        || has_control(command)
        || command.contains('"')
        || command.contains('\u{3000}')
        || args.len() > MCP_ARGS_MAX
    {
        return None;
    }
    for a in &args {
        let bad = has_control(a)
            || a.contains('"')
            || a.contains('\u{3000}')
            || point_count(a) > MCP_ARG_MAX;
        if bad {
            return None;
        }
    }
    let mut env = BTreeMap::new();
    if let Some(raw_env) = o.get("env") {
        let map = raw_env.as_object()?;
        if map.len() > MCP_ENV_MAX {
            return None;
        }
        for (key, value) in map {
            let val = value.as_str()?;
            let bad = !valid_env_key(key)
                || point_count(key) > MCP_ENV_KEY_MAX
                || blocked_env_key(key)
                || !valid_env_value(val);
            if bad {
                return None;
            }
            env.insert(key.clone(), val.to_string());
        }
    }
    let id = match o.get("id").and_then(Value::as_str) {
        Some(s) if valid_id(s) && !taken.iter().any(|x| x.id == s) => s.to_string(),
        _ => next_id(taken),
    };
    // `enabled` 缺失 / 非 bool 一律按 false：宁可少跑一个进程，也不替用户把没
    // 确认过的东西打开（TS 侧 `r.enabled === true` 同口径）。
    Some(ServerCfg {
        id,
        name: name.to_string(),
        command: command.to_string(),
        args,
        enabled: o.get("enabled").and_then(Value::as_bool) == Some(true),
        env,
    })
}

/// 盘上的一整份文档：**总开关 + 清洗后的服务清单**。总开关与 `servers` 同一个键落盘
/// （`modulo.mcp.v1`），不另开 `DATA_KEYS`。
#[derive(Debug, Clone, PartialEq)]
pub struct McpDoc {
    pub gate: bool,
    pub servers: Vec<ServerCfg>,
}

/// 解析盘上文档并推导总开关。**两个方向都不能简单默认**，这一条写在这里防后来人
/// 「顺手改成默认 false」：
///
/// - 一律默认 `false`：存量用户已经配了 server 并 enabled，升级后功能突然消失 —— 等于把
///   他的配置变成死数据，是行为倒退；
/// - 一律默认 `true`：那就没有灰度可言，新装用户直接暴露外部进程执行能力。
///
/// 所以按这张表：盘上的 `gate` 是**真 bool** 就用它（显式优先）；缺失 / 非 bool 时按
/// 「有没有 `enabled: true` 的条目」推导 —— 有 ⇒ `true`（存量兼容），没有 ⇒ `false`
/// （新装默认关）。与 `src/vue/mcp.ts` 的 `parseGate` 逐字同口径。
pub fn parse_doc(raw: &str) -> McpDoc {
    let empty = || McpDoc {
        gate: false,
        servers: Vec::new(),
    };
    if raw.trim().is_empty() {
        return empty();
    }
    let data: Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(_) => return empty(),
    };
    let rows: &[Value] = match &data {
        Value::Array(a) => a.as_slice(),
        _ => match data.get("servers").and_then(Value::as_array) {
            Some(a) => a.as_slice(),
            None => return empty(),
        },
    };
    let mut servers: Vec<ServerCfg> = Vec::new();
    for row in rows {
        if servers.len() >= MCP_MAX {
            break;
        }
        if let Some(cfg) = parse_one(row, &servers) {
            servers.push(cfg);
        }
    }
    let gate = match data.get("gate").and_then(Value::as_bool) {
        Some(b) => b,
        None => servers.iter().any(|s| s.enabled),
    };
    McpDoc { gate, servers }
}

/// 逐条清洗、坏条目丢弃，最多留前 `MCP_MAX` 条。容忍空串 / 裸数组 / `{servers}` 三种形态。
///
/// **薄壳**：行为与第一笔逐字不变，只是改成从 [`parse_doc`] 取 `servers` —— 解析逻辑
/// 只留一处，免得「带 gate 的解析」与「不带 gate 的解析」日后各漂一边。
pub fn parse_servers(raw: &str) -> Vec<ServerCfg> {
    parse_doc(raw).servers
}

/// 按 id 取一条已启用的配置。找不到 / 停用各给独立理由，不共用一句话。
pub fn pick<'a>(list: &'a [ServerCfg], id: &str) -> Result<&'a ServerCfg, String> {
    let cfg = list
        .iter()
        .find(|s| s.id == id)
        .ok_or_else(|| format!("找不到这个 MCP 服务（{id}），刷新一下列表"))?;
    if !cfg.enabled {
        return Err(format!("「{}」现在是停用状态，先启用再调用", cfg.name));
    }
    Ok(cfg)
}

/// J4 硬闸门：没确认过的服务，**连子进程都不许起**（`mcp_list_tools` 与 `mcp_call`
/// 都要先过）。闸门守的不是「执行」一个动作，而是「不替用户拉起没确认过的进程」——
/// 首次列工具就会 spawn，那正是拉起；放过它等于给确认闸门开后门，而这个后门恰好是
/// 外部命令执行的前置步骤。
pub fn require_confirmed(confirmed: bool, name: &str) -> Result<(), String> {
    if confirmed {
        return Ok(());
    }
    Err(format!(
        "「{name}」还没有确认过。第一次用它之前需要你点一次确认 —— 这一步不能被跳过。"
    ))
}

/// 功能总开关：**关了就一条命令都不许走**。这是比 J4 确认更早的一道闸门（调用顺序见
/// `client.rs`：读盘 → 总开关 → `pick` → 确认闸门 → `session_for`），所以关闭时连
/// 「盘上配了哪些 server」都不该泄露 —— 拒绝必须发生在 `pick` 之前。
///
/// **命名红线**：不许叫 `require_gate` / `gate` —— `client.rs` 里已有的 `gate()` 是 J4 的
/// **确认**闸门（「用户点过确认」），两者语义完全不同，撞名会误导后来人。
pub fn require_mcp_enabled(gate: bool) -> Result<(), String> {
    if gate {
        return Ok(());
    }
    Err("MCP 功能未开启：去「设置 → 实验室」打开总开关".to_string())
}

/// `tools/call` 的参数体。`arguments` 缺省是 `{}`（MCP 规定它是对象，不是 null）。
pub fn call_params(tool: &str, args: Option<Value>) -> Value {
    match args {
        Some(v) => serde_json::json!({ "name": tool, "arguments": v }),
        None => serde_json::json!({ "name": tool, "arguments": {} }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 坏条目只丢自己_且撞号重排() {
        let raw = r#"{"servers":[
            {"id":"s1","name":"好一","command":"npx","args":[],"enabled":true},
            {"id":"s2","name":"坏","command":"","args":[]},
            {"id":"s1","name":"好二","command":"npx","args":[]}]}"#;
        let list = parse_servers(raw);
        assert_eq!(list.len(), 2);
        assert!(list[0].enabled);
        // 第三条显式写了 s1（已被第一条占）⇒ 按 mcp.ts 的 nextId 取最小空位 s2
        assert_eq!((list[1].name.as_str(), list[1].id.as_str()), ("好二", "s2"));
    }

    #[test]
    fn 未确认即拒() {
        assert!(require_confirmed(false, "甲").is_err());
        assert!(require_confirmed(true, "甲").is_ok());
    }

    #[test]
    fn 行分隔符与段分隔符也判控制字符() {
        assert!(has_control("a\u{2028}b"));
        assert!(has_control("a\u{2029}b"));
        assert!(!has_control("普通串"));
    }
}

/// 安全 fuzz：11 条恶意输入用例，因为 182 行的 `pure.rs` 再加 160 行会越过「≤300」
/// 纪律而拆出；`#[path]` 让它仍是 `pure::tests` 的同级测试模块，直接吃本文件的纯函数。
/// 仓外对拍 crate 复制本文件时必须把这份一起复制，否则 `#[path]` 找不到文件。
#[cfg(test)]
#[path = "pure_fuzz_tests.rs"]
mod fuzz_tests;
