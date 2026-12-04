# F-17 执行策略层：Rust 侧 MCP 工具 allowlist（设计稿）

> **状态：设计稿 v1（2026-12-04），第一切片范围已定，待 architect / security 只读复审。**
> **复审通过前不改产品代码**；若复审认为该边界不值得做，直接转「原生每调确认」方案，不硬做。
>
> 立项依据：`docs/PRODUCT.md` §1.2 判据④「Rust 的 `mcp_call` 不校验调的是哪个工具」；
> `docs/design/AGENT-APP-PIVOT.md` §六 裁决 2（本机文件 / 命令 / 网页工具仍默认不做）。
> 前置：F4c MCP（真子进程 + JSON-RPC）、C2/C2.1 审批闸门与唯一执行路由、C4 执行链。

---

## 〇、一句话

**先做一条能真成立的边界**：Rust 只允许调用「该服务在最近一次 `tools/list` 里广告过」的工具；
**不做伪造 token 式的"每调确认"** —— 那种东西看起来像安全边界，实际绕过 UI 就能自己铸 token。

---

## 一、现状（2026-12-04 实读）

`src-tauri/src/ai/mcp/client.rs` 的 `mcp_call` 当前顺序：

```
load_doc → require_mcp_enabled → pick(server) → name_too_long(tool) → args_too_long(args)
→ gate(state, server)  // J4：用户点过「确认」
→ session_for(server) → tools/call
```

**它没有检查 `tool` 是否属于这个服务。** 只要服务已确认，任何字符串（只要不超长）都会被
发给子进程；是否真有这个工具由服务端决定，Rust 不设门槛。

前端链路（`src/vue/useMcpExecution.ts`）：

- `gather()` 只对「已确认且 enabled」的服务调 `mcp_list_tools`，把工具清单合并进本轮可调用清单；
- `callTool(serverId, tool, args)` 直接 `invoke('mcp_call')`；
- 每调审批（写/外部工具逐次点头）在 `toolExec` / `ChatDock` 的 UI 层，Rust 不知道用户是否点过允许；
- `mcp_confirm` 是普通 IPC，任何能执行前端代码的调用方都能调——**IPC 没有"用户手势"证明**。

配置 `modulo.mcp.v1` 只有 server 级字段（id/name/command/args/enabled），**没有工具级配置**；
`McpState.confirmed` 是内存 `HashSet`，重启清零。

---

## 二、威胁模型（先把边界说清）

### 本切片覆盖

1. 模型 / 提示注入 / 前端 bug 让 agent 调一个该服务**没有广告过**的工具名；
2. 绕过 UI 的工具清单，直接凭猜测调 `mcp_call`；
3. 服务 `command` / `args` 改过之后，旧的工具清单仍被当成有效。

### 本切片明确不覆盖

1. **完全被攻陷的渲染进程**：它能调 `mcp_confirm`、`mcp_list_tools`，也能对任何**广告过的**
   工具调 `mcp_call`。本切片只能把"能调什么"收窄到服务自己广告过的工具，
   **不能证明"用户点过这次允许"**。真正的每调同意要么做原生确认 UI，要么把同意权交给 OS
   能力（另一刀，见 §三 B）。
2. **本地 JS 写工具**（卡片 / 记忆 / 资料 / 技能）：它们不经过 Rust，仍只有 UI 闸门；
   把写路径整体下沉是另一刀，不在本切片里假装已经解决。
3. 能改 `modulo.mcp.v1` 的本机攻击者：配置就是信任根，能改配置就能改白名单。

> **因此判据④仍只能记"部分成立"**：本切片补的是「Rust 不校验工具名」这一条；
> 不得对外宣称"绕过 UI 也无效"或"每调审批已成安全边界"。

---

## 三、方案比较

| 方案 | 安全强度 | 改动面 | UX | 可测性 | 判断 |
|---|---|---|---|---|---|
| **A. 广告工具 allowlist 缓存（推荐第一切片）** | 中：只能调服务广告过的工具；不证明用户同意 | Rust 三处 + 测试；零 IPC / 零配置 schema | 不变 | 纯函数 + 真子进程用例 | **先做** |
| B. 原生每调确认（Rust 侧弹原生确认框） | 高：同意发生在 Rust/原生层 | 新依赖（dialog 插件或自绘）+ 异步阻塞 + UX 改变 | 每次外部调用多一个原生框 | 需要真机 UI 测试 | 需要先做产品决策；后续 |
| C. 配置级 per-tool allow/deny | 中：用户可显式禁用危险工具 | 配置 schema + 设置 UI + Rust 解析 | 新增配置界面 | 纯函数 + 配置测试 | 后续，与 C 的"禁止"级别配套 |

**选择 A 的理由**：它是 B/C 的前置（先有"广告工具"这个事实来源），改动最小、风险可控、
不动产品交互；并且它正好回应 PRODUCT 里点名的那一句"不校验调的是哪个工具"。
**不选择直接做 B 的理由**：原生确认框会改变所有 MCP 调用的交互，且本机 Rust 不能链接测试，
需要先有明确 UX 决策与 CI 轮次预算。

---

## 四、第一切片规格（A）

### 4.1 数据结构（内存，不落盘）

```rust
struct ToolAllow {
    /// server 配置指纹：command + args 的稳定拼接（长度前缀，避免歧义）
    fingerprint: String,
    /// 最近一次 tools/list 广告过的工具名
    names: HashSet<String>,
}

pub struct McpState {
    // …既有 table / confirmed
    tool_allow: Mutex<HashMap<String, ToolAllow>>,
}
```

- **不落盘**：与 `confirmed` 同生命周期；重启清零，前端重新 gather 时重建。
- **不加配置字段**：`modulo.mcp.v1` schema 不动。

### 4.2 写入（`mcp_list_tools`）

成功解析 `tools/list` 之后：

```
names = tools.map(|t| t.name)
state.tool_allow[server_id] = { fingerprint(cfg), names }
```

**失败时清除该服务的条目（fail closed）**：宁可下一次要求重新列清单，也不拿上一次的旧清单
放行。`mcp_confirm` 成功时也清除该条目（重新确认 = 重新走一遍清单）。

### 4.3 校验（`mcp_call`）

在 J4 `gate` 之后、`session_for` 之前：

```
match state.tool_allow.get(&server_id):
  None → Err("这个服务还没有列过工具清单，先刷新工具清单再调用（拒绝盲调）")
  Some(a) if a.fingerprint != fingerprint(cfg) → Err("服务配置变过，先刷新工具清单")
  Some(a) if !a.names.contains(&tool) → Err("「name」没有广告工具「tool」；先刷新清单，不要凭猜测调")
  Some(_) → 继续
```

- **不惰性自动列清单**：`mcp_call` 不能为了放行而自己起进程列工具——那就把"用户/前端看过清单"
  这一步绕掉了；明确要求调用方先 `mcp_list_tools`。
- 错误文案是稳定人话，不带服务内部参数 / 本机路径。
- 锁纪律：`std::sync::Mutex` 只在取 / 存条目时短暂持有，**持有期间不许 `await`**；
  取出后复制 `names` 再释放，避免与 per-server 异步锁交叉。

### 4.4 前端影响

- **API 形状不变**：仍是 `mcp_confirm` / `mcp_list_tools` / `mcp_call` 三条命令。
- `gather()` 已经是"先 list 再暴露工具"，正常路径不受影响。
- 服务升级/换工具后：前端 `forget(id)` 清本地缓存，下一次 gather 重新 list；否则
  `mcp_call` 会按旧 allowlist 拒绝新工具（错误文案提示刷新）。
- **不需要**新增 IPC / 配置字段 / 设置项。

### 4.5 判据（实现时逐条落测试）

1. **未列清单直接调** → 拒绝，且**没有向子进程发出 `tools/call`**（假 server 计数器为 0）。
2. **列清单后调广告过的工具** → 照常成功。
3. **调未广告的工具名** → 拒绝，且没有发出 `tools/call`。
4. **配置指纹变化**（command/args 改）→ 旧 allowlist 失效，要求刷新。
5. **list 失败** → 该服务 allowlist 被清除，下一次 call 拒绝。
6. **确认后未列清单直接调** → 拒绝（`mcp_confirm` 不放行调用）。
7. **既有路径不回归**：`gather → callTool` 的成功链路仍绿；`cmd-surface` / `net-policy`
   零新增命令、零新增网络常量。

### 4.6 风险与回滚

| 风险 | 处置 |
|---|---|
| 误拒：调用方没先 list | 前端正常路径必先 gather；错误文案明确要求刷新；CI 覆盖 |
| 服务热更新工具后旧 allowlist 拒绝新工具 | 错误提示刷新清单；前端 `forget` 触发重列；文档写明 |
| 缓存条目泄漏 server 工具名 | 只在 Rust 内存；不落盘、不跨进程 |
| 锁顺序死锁 | allowlist 锁不跨 `await`；与 per-server 槽位锁无嵌套反转 |
| 需要回滚 | 删校验即可；无持久化数据、无 schema 迁移 |

---

## 五、登记不做（本切片）

- 不做伪造 token / 前端铸"已批准"凭证；
- 不做 Rust 原生每调确认（方案 B，需产品决策与 dialog 依赖）；
- 不做配置级 per-tool allow/deny（方案 C）；
- 不做本地 JS 写路径下沉（卡片 / 记忆 / 资料 / 技能）；
- 不做工具调用频率 / 预算 / 审计日志（另案）；
- 不宣称判据④ 成立，不宣称"绕过 UI 无效"。

---

## 六、请复审回答的问题

1. **这个边界值不值得做**，还是应直接投入方案 B（原生确认）？如果 A 只是"防手滑"，
   是否应该把预算留给 B？
2. `fingerprint` 是否应包含 server id / name / enabled？只含 command+args 是否够？
3. `mcp_confirm` 清 allowlist 是否会造成"确认后仍不能调"的困惑？前端 gather 会 list，
   但手动/异常路径是否需要更明确的引导？
4. `mcp_list_tools` 失败时清 allowlist（fail closed）是否会误伤"已经暴露给模型的工具"？
   是否应保留上一次成功清单并在错误文案里说明？
5. 是否需要在 Rust 侧同时限制**单次运行的工具调用次数 / 参数预算**？还是留给 C4/前端？
6. 这个切片是否应与 C11 App 级 runtime 合并考虑，避免两次改 `McpState`？

---

## 七、证据与代码坐标（2026-12-04 实读）

- `src-tauri/src/ai/mcp/client.rs`：`mcp_list_tools`（约 :194-225）、`mcp_call`（约 :227-259）、
  `mcp_confirm`（约 :273-284）；`McpState`（:69-78）。
- `src-tauri/src/ai/mcp/pure.rs`：`ServerCfg` / `pick` / `require_confirmed` / `require_mcp_enabled`。
- `src/vue/useMcpExecution.ts`：`gather` / `listTools` / `callTool` / `forget`。
- `src/vue/toolExec.ts`：`runStep(step, ask)` —— 当前审批只在 UI。
- `docs/PRODUCT.md` §1.2 判据④；`docs/design/AGENT-APP-PIVOT.md` §六 裁决 2。
