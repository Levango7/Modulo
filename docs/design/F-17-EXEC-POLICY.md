# F-17 执行策略层：确认与会话绑定启动配置（设计稿 v2）

> **状态：v2（2026-12-04），已按 architect / security 复审修订；第一切片改为"确认 + 会话绑定
> 启动配置指纹"（A'），广告工具 allowlist（A）降为后续。**
>
> 复审结论：A 不是安全边界——正常模型路径已被前端 `routeToolCall` 限制，A 只能防前端 bug /
> 未来新通道；而 `confirmed` 与 `session_for` 仍是 id-only，配置变更后旧确认/旧进程继续用，
> 这是两条真实缺口。**先做更小更硬的 A'，再做 A，最后才谈原生每调确认 B。**
>
> 立项依据：`docs/PRODUCT.md` §1.2 判据④；`docs/design/AGENT-APP-PIVOT.md` §六 裁决 2。
> 前置：F4c MCP、C2/C2.1 审批闸门与唯一执行路由、C4 执行链。

---

## 〇、这一刀做什么

把 Rust 侧两条 id-only 状态改成**配置绑定**：

1. **用户「确认」绑定启动配置**：`Confirmed` 记 `server_id → fingerprint(command, args)`；
   配置改了旧确认自动失效，必须重新确认。
2. **会话绑定启动配置**：`session_for` 只复用**同一份 command/args** 起的进程；配置变了
   先丢弃旧会话（Drop 收尸）再起新进程。

**不做广告工具 allowlist（A，后续切片）**；**不做原生每调确认（B，需产品决策）**；
**不证明"用户点过这次允许"**——IPC 没有用户手势证明，见 §二。

---

## 一、现状（2026-12-04 实读）

`src-tauri/src/ai/mcp/client.rs`：

- `McpState.confirmed: Mutex<HashSet<String>>` —— **只按 server id 记**；`mcp_confirm`
  记录 id，`gate()` 只看 id。配置从 `node A.js` 改成 `node B.js` 后，旧的"已确认"仍放行
  新命令的 spawn（正常 UI 编辑会靠前端 `forget` 兜底，Rust 侧不变量没有强制）。
- `session_for` 按 `cfg.id` 取槽位，复用前只判 phase / 进程活 / 握手，**不比较当前 cfg
  与会话启动时的 command/args**。配置改了仍可能复用旧进程：`mcp_list_tools` 会把旧进程
  的工具清单标成新配置，`mcp_call` 也会跑旧实现。
- 三条命令：`mcp_confirm` / `mcp_list_tools` / `mcp_call`；前端 `useMcpExecution.ts` 在
  command/args 变化时调 `forget`（清本地确认与清单缓存），但撤不掉 Rust 的确认/会话。

---

## 二、威胁模型（复审后修订）

### 本切片覆盖

1. **配置变更后旧确认失效**：第二窗口 / 磁盘改文件 / 恢复备份改了 command/args，Rust 不再
   拿旧"已确认"放行新命令。
2. **配置变更后旧进程不冒用**：同一 server id 换配置，旧会话被替换，不会把旧进程的工具
   清单/行为标成新配置。
3. **正常 UI 路径的前端簿记与 Rust 不变量对齐**：前端 `forget` 后重新确认；Rust 也要求
   确认与当前指纹一致。

### 本切片明确不覆盖（不得宣称）

1. **每调用户同意**：`mcp_confirm` 仍是普通 IPC，任何能执行前端代码的调用方都能调；
   Rust **不能证明**"用户点过这一次允许"。真正的每调同意需要原生确认 UI（B）或 OS 能力。
2. **广告工具 allowlist / 工具名校验**：`mcp_call` 仍接受任意不超长的工具名；A 是后续切片。
3. **正常模型路径的工具名**：模型能调哪些 MCP 工具已由前端 `routeToolCall` + 本地闸门
   限制；本切片不改变这条路径。
4. **本地 JS 写工具**（卡片/记忆/资料/技能）：不经过 Rust，仍只有 UI 闸门。
5. **配置本身可被前端改写**：`storage::write_doc` 让渲染进程也能改 `modulo.mcp.v1`；
   配置是信任根。本切片只保证"配置改了，确认和会话跟着失效"，不防恶意配置。
6. **进程内容漂移**：指纹只覆盖 command/args 字符串，不覆盖 PATH / 环境变量 / 同路径
   二进制被替换 / `npx` 拉到新版本；也不做 OS 沙箱。
7. **服务可撒谎**：工具名/描述/schema/annotations 都是服务自称，不能当审批依据。

> **因此判据④仍只能记"部分成立"**：本切片补的是"确认/会话绑定启动配置"；
> 逐次审批仍在 UI 层，本地写路径与工具名 allowlist 仍未下沉。

---

## 三、方案与顺序（复审后）

| 序 | 切片 | 内容 | 判断 |
|---|---|---|---|
| **P0** | **A'：确认 + 会话绑定指纹（本稿第一切片）** | `Confirmed` id→指纹；`session_for` 按指纹复用/重建 | **先做**：小、硬、无 UI 变化 |
| P1 | A：广告工具 allowlist | `mcp_list_tools` 缓存广告名；`mcp_call` 只允许集合内 | 后续；需测试缝 + 错误码/恢复路径 |
| P2 | B：原生每调确认 | Rust/原生层弹确认，真正证明同意 | 需产品决策、dialog 依赖、UX 改变 |
| P3 | 配置级 per-tool deny / 调用预算 / readOnlyHint | 损害限制，不是同意边界 | 视需求 |

**为什么 A' 优先**：复审确认它是当前唯一"正常配置变更就能触发"的实洞；不需要新 IPC /
配置字段 / UI，测试可用现有真子进程 fixture。A 留到 A' 稳定后再做，避免一次改太多。

---

## 四、第一切片规格（A'）

### 4.1 指纹

```rust
/// command + 每个 arg 的长度前缀拼接；不含 id / name / enabled。
pub fn fingerprint(cfg: &ServerCfg) -> String
```

- 长度前缀防歧义：`["ab","c"]` ≠ `["a","bc"]`（单测钉住）。
- 只覆盖"进程怎么起"；配置清洗后 `ServerCfg` 必须与 spawn 用的是同一份（`pure::pick` 产物）。
- **不叫"服务指纹"**：不覆盖 PATH / env / 同路径二进制内容漂移。

### 4.2 确认状态（`policy.rs`）

```rust
pub struct Confirmed { inner: Mutex<HashMap<String, String>> }

impl Confirmed {
    /// 记下「用户确认了当前配置」；同一指纹重复写入幂等。
    pub fn record(&self, cfg: &ServerCfg) -> Result<(), String>;
    /// 必须确认过当前配置；没有记录 → 原「还没有确认过」文案；
    /// 指纹不符 → “连接配置变过，旧确认已失效 —— 请重新确认这个服务”。
    pub fn check(&self, cfg: &ServerCfg) -> Result<(), String>;
}
```

- `McpState.confirmed: policy::Confirmed`（替换 `HashSet<String>`）。
- `mcp_confirm` 先 `pick` 再 `record(cfg)`；未知 id / 总开关关着仍按既有路径拒绝。
- 锁是**叶子锁**：不跨 `await`，不与进程表/会话锁嵌套；锁中毒按拒绝。

### 4.3 会话复用（`client.rs`）

`Slot.inner` 从 `Option<Arc<AsyncMutex<Session>>>` 改为
`Option<(String /* fingerprint */, Arc<AsyncMutex<Session>>)>`。

`session_for`：

```
want = fingerprint(cfg)
槽位锁内：
  if 已有会话 && 记录指纹 == want && 未 failed && 进程活 && 握手过 → 复用
  否则：丢弃旧槽位（Drop 收尸）→ spawn → 握手 → 写入 (want, arc)
```

- 配置不符 / 会话坏 → **一定重建**，绝不让旧进程服务新配置。
- 重建失败仍按既有语义把槽位置空、返回真实理由。
- 锁顺序不变：`table` → `slot.inner` → `Session`；指纹是槽位内的普通字段，没有新锁。

### 4.4 前端影响

- **零 API / 零 IPC / 零配置字段改动**。
- 正常 UI 编辑 command/args 已调 `mcpExec.forget` 清本地确认，用户重新确认时 Rust 记新指纹；
  路径不变。
- 非 UI 路径改配置：`mcp_list_tools` / `mcp_call` 的 `gate` 会拒绝并提示重新确认；
  `mcpConfirm` 记录新配置后恢复。
- **不在本切片改 `mcp_call` 错误 passthrough**；该问题属于 A（工具 allowlist）/ B 的恢复路径，
  在本切片里不会新增"配置绑定"之外的拒绝类型。

### 4.5 判据（实现时逐条落测试）

1. `Confirmed` 纯层：无记录拒绝 / 同配置放行 / 换配置拒绝并提示重新确认 / 重复确认幂等 /
   重新确认新配置后放行。
2. 指纹纯层：`["ab","c"]` 与 `["a","bc"]` 不同；name/enabled 变化不改变指纹。
3. 真子进程：同一配置 `session_for` 两次只起一个进程；同 id 改 args 后 `session_for`
   起第二个进程（counter 2 行），且不复用旧 Arc。
4. `mcp_confirm` 状态部分：同配置三次确认后 gate 放行；换配置 gate 拒绝。
5. 既有路径不回归：`gather → list → call` 成功链路不变；`cmd-surface` / `net-policy`
   零新增命令 / 零新增网络常量。

### 4.6 风险与回滚

| 风险 | 处置 |
|---|---|
| 正常路径误拒 | 前端 `forget` 已覆盖配置变更；错误文案要求重新确认；测试覆盖 |
| 重建会话导致一次额外 spawn | 只在配置变更/会话坏时发生，符合语义 |
| 旧会话仍被在飞调用持有 | 旧 Arc 用完自然 Drop；新调用一定拿新会话 |
| 锁顺序死锁 | 指纹无新锁；槽位锁顺序不变；`Confirmed` 叶子锁不跨 await |
| 回滚 | 还原 `confirmed` 为 HashSet、Slot 单 Arc；无持久化/schema 迁移 |

---

## 五、登记不做（本切片）

- 广告工具 allowlist（A，后续；其设计保留在 §七）。
- 原生每调确认（B）、配置级 per-tool deny、Rust 调用预算、readOnlyHint。
- 本地 JS 写路径下沉、工具名/描述渲染净化、MCP 进程沙箱/环境隔离。
- 不宣称判据④成立，不宣称"绕过 UI 无效"。

---

## 六、复审问题与结论（2026-12-04）

| # | 问题 | 结论 |
|---|---|---|
| 1 | A 是否值得做 | 值得，但只是防前端 bug / 未来通道；先做 A' |
| 2 | 指纹含 id/name/enabled？ | 不。command+args 足够；id 是键，name 展示，enabled 由 pick 守 |
| 3 | confirm 清 allowlist？ | **不做**（A 里也不做）：A' 不需要；A 清它会造成"已确认却调不动"，且前端 list 有缓存 |
| 4 | list 失败 fail closed？ | A' 不涉及；A 的设计改为"成功才替换、失败保留旧清单"（复审 I1） |
| 5 | Rust 调用预算？ | 不在 A'/A；属于 C4/C11 runtime |
| 6 | 与 C11 合并？ | 不合并；A' 是 Rust MCP 状态，独立模块 |

### 复审提出的后续项（不在本切片）

- A：需抽 `list_impl` / `call_impl`（不吃 `AppHandle`）+ 假 server 可配置工具名 + 调用计数，
  并给策略拒绝加稳定错误码 + 前端缓存失效/重列路径；否则会假绿或"界面有工具、调用全拒"。
- B：原生确认需要 dialog 依赖与 UX 决策；真正证明用户同意只能走这条路。
- `confirmed` 未来可进一步绑 spawn generation；本切片只绑 command+args 指纹。
- `mcp_list_tools` 错误目前会把 `cfg.command` 带到 UI（`wire.rs:69`），是既有泄露面；
  建议后续在 IPC 边界换成稳定文案（与 A/B 一起）。

---

## 七、附录：广告工具 allowlist（A，后续切片，未实现）

第一版设计曾把 A 当第一切片；复审后降为 P1。保留其要点，实际实现时按复审意见修正：

- `mcp_list_tools` 成功后缓存 `{启动参数指纹, 工具名集合, partial}`；
- `mcp_call` 在 `gate` 之后只允许集合内工具；未列清单/未广告/配置变更拒绝；
- **成功才替换**，失败保留旧清单（复审 I1）；
- 必须抽 `list_impl` / `call_impl` 做真子进程测试（拒绝路径不 spawn）；
- 被前端过滤的名字仍在 Rust allowlist 内，是已知边界，写入文档；
- 拒绝要带机器可读前缀，前端 `toolExec` 透传安全人话并让缓存失效（复审 C4）；
- **A 仍不是安全边界**，不能替代 B。

---

## 八、证据与代码坐标（2026-12-04 实读）

- `src-tauri/src/ai/mcp/client.rs`：`McpState`（:55-62）、`is_confirmed`/`gate`（:64-76）、
  `session_for`（:78-126）、三条命令（:194-306）。
- `src-tauri/src/ai/mcp/pure.rs`：`ServerCfg` / `pick` / `require_confirmed` / `require_mcp_enabled`。
- `src-tauri/src/ai/mcp/wire.rs`：`Session::spawn`（:52-69）与错误文案。
- `src/vue/useMcpExecution.ts`：`confirm` / `listTools` / `callTool` / `forget`。
- `src/vue/components/McpSection.vue`：`forget` 的三个触发点（删 / 改命令 / 停用）。
- `docs/PRODUCT.md` §1.2 判据④；`docs/design/AGENT-APP-PIVOT.md` §六 裁决 2。
