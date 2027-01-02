# F-17 执行策略层：确认 / 会话 / 工具名的配置绑定（设计稿 v4）

> **状态：v4（2026-12-08）。第一切片 A'（确认 + 会话绑定启动配置指纹）已实现并合入；
> 第二切片 A（广告工具 allowlist）已实现，见 §七；第三切片 B（MCP 原生每调确认）已实现，
> 见 §九 —— Windows MessageBox，仅覆盖 MCP 调用，非 Windows 一律 fail closed。
> 后续切片 F-29（2026-12-19）已把 `mcp_list_tools` 也接上原生确认（按配置指纹记一次授权），
> 见 `ARCHITECTURE.md` §12.175；F-30（2026-12-19）把 MCP 子进程环境收紧为系统变量白名单，
> 见 `ARCHITECTURE.md` §12.176；F-35（2026-12-22）把 MCP 子进程放进 Windows Job Object
> 做进程树生命周期收容（非权限沙箱），见 `ARCHITECTURE.md` §12.181；F-38（2026-12-25）
> MCP 配置域写路径下沉 Rust（§12.184）；F-39（2026-12-25）补 Job Object 资源上限（§12.185）；
> F-40（2026-12-25）落地配置级显式 env 通道（§12.186）—— `ServerCfg.env` 纳入指纹
> （command + args + env），wire 在白名单之后应用显式 env，`NODE_OPTIONS` 不放行，明文存
> 配置文档（不放密钥）。下文「只绑 command/args」「配置级 env 通道仍无」为 F-40 前历史口径。**
>
> 复审结论（2026-12-04 时点）：A 不是安全边界——正常模型路径已被前端 `routeToolCall`
> 限制，A 只能防前端 bug / 未来新通道；而 `confirmed` 与 `session_for` 当时仍是 id-only，
> 配置变更后旧确认/旧进程继续用，这是两条真实缺口。**先做更小更硬的 A'，再做 A，最后才
> 谈原生每调确认 B。**（`confirmed` 与 `session_for` 两条缺口已由 A′ 收口，见 §四/§七。）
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
3. **第二切片 A：工具名绑定最近一次成功清单**：`ToolAllowState` 记每个服务的
   `{启动参数指纹, 合法工具名集合, partial}`；`mcp_call` 只放行清单内工具，没列过 /
   未广告 / 配置变了 / 非法名都以 `MCP_POLICY:` 拒绝，且拒绝发生在起进程之前。

**第三切片 B 已实现（§九）**：MCP 每次 `tools/call` 在 allowlist 之后、起进程之前弹一次
系统原生确认；**本地 JS 写路径仍只有 UI 审批**，B 不覆盖它，也不证明"用户点过这次允许"
之外的任何事（IPC 仍无用户手势证明，见 §二）。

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
   Rust 不能只凭 IPC 证明「用户点过这一次允许」。B 已用系统原生 MessageBox 覆盖 MCP
   `tools/call`（§九），但 `mcp_list_tools` 与本地 JS 写工具仍不覆盖。
2. **广告工具 allowlist（A，已实现）**：`mcp_call` 只接受该服务最近一次成功 `tools/list`
   广告过的合法工具名；没列过 / 未广告 / 配置变更 / 非法名一律 `MCP_POLICY:` 拒绝。
   **它仍不是安全边界**：正常模型路径已由前端 `routeToolCall` 限制，这里防的是前端 bug /
   未来新通道；能执行前端代码的调用方仍可先调 `mcp_list_tools` 再调清单内工具。
3. **正常模型路径的工具名**：模型能调哪些 MCP 工具已由前端 `routeToolCall` + 本地闸门
   限制；A 只是 Rust 侧冗余不变量，不改变这条路径。
4. **本地 JS 写工具**（卡片/记忆/资料/技能）：不经过 Rust，仍只有 UI 闸门。
5. **配置本身可被前端改写**：`storage::write_doc` 让渲染进程也能改 `modulo.mcp.v1`；
   配置是信任根。本切片只保证"配置改了，确认和会话跟着失效"，不防恶意配置。
6. **进程内容漂移**：指纹只覆盖 command/args 字符串，不覆盖 PATH / 同路径二进制被替换 /
   `npx` 拉到新版本；也不做 OS 沙箱。**环境变量继承已由 F-30（2026-12-19）收紧**：MCP 子进程
   只继承系统必需变量白名单（不再裸继承父进程 token / 密钥，`NODE_OPTIONS` 不放行），见
   `ARCHITECTURE.md` §12.176；配置级显式 env 通道已由 F-40（2026-12-25）落地（见 §12.186，
   白名单之后应用、`NODE_OPTIONS` 不放行、明文存配置文档 —— 密钥仍不应放这里）。
7. **服务可撒谎**：工具名/描述/schema/annotations 都是服务自称，不能当审批依据。

> **因此判据④仍只能记"部分成立"**：确认与会话绑定启动配置、工具名绑定最近一次清单
> 都已下沉；但逐次审批仍在 UI 层，本地写路径仍未下沉，A 也不是安全边界。

---

## 三、方案与顺序（复审后）

| 序 | 切片 | 内容 | 判断 |
|---|---|---|---|
| **P0** | **A'：确认 + 会话绑定指纹（本稿第一切片）** | `Confirmed` id→指纹；`session_for` 按指纹复用/重建 | **先做**：小、硬、无 UI 变化 |
| P1 | A：广告工具 allowlist | `mcp_list_tools` 缓存广告名；`mcp_call` 只允许集合内 | 后续；需测试缝 + 错误码/恢复路径 |
| P2 | B：原生每调确认 | Rust/原生层弹确认，真正证明同意 | **已实现（§九）**：仅 MCP `tools/call`；无新依赖（`windows` crate 已有） |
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

## 五、登记不做

- 配置级 per-tool deny、Rust 调用预算、readOnlyHint。
- 本地 JS 写路径下沉、工具名/描述渲染净化、MCP 进程沙箱/环境隔离。
- **B 只覆盖 MCP `tools/call`**（§九）；本地 JS 写工具没有原生确认。
- 不宣称判据④整体成立，不宣称"绕过 UI 无效"。

---

## 六、复审问题与结论（2026-12-04）

| # | 问题 | 结论 |
|---|---|---|
| 1 | A 是否值得做 | 值得，但只是防前端 bug / 未来通道；先做 A'，再做 A |
| 2 | 指纹含 id/name/enabled？ | 不。command+args 足够；id 是键，name 展示，enabled 由 pick 守 |
| 3 | confirm 清 allowlist？ | **不做**：清它会造成"已确认却调不动"；配置变更由指纹自然拒绝，前端 list 缓存由 `forget` 清 |
| 4 | list 失败 fail closed？ | **保留旧清单**（复审 I1）：瞬时失败不该让已确认服务全瘫；没列过 / 配置变更仍 fail closed |
| 5 | Rust 调用预算？ | 不在 A'/A；属于 C4/C11 runtime |
| 6 | 与 C11 合并？ | 不合并；A' 是 Rust MCP 状态，独立模块 |

### 复审提出的后续项（A、B 均已按此实现）

- A：已抽 `list_impl` / `call_impl`（不吃 `AppHandle`）+ 假 server 可配置 `--tools=` /
  `--counter=`，策略拒绝带 `MCP_POLICY:` 前缀，前端透传安全人话并在策略拒绝后丢缓存重列。
- B：已实现为 Windows 原生 MessageBox（§九）；不新增第三方 dialog 依赖（`windows` crate
  与两个 feature 本就在依赖里），模态框跑在阻塞线程池，拒绝发生在 `session_for` 之前。
- `confirmed` 未来可进一步绑 spawn generation；现在只绑 command+args 指纹。
- `mcp_list_tools` 错误目前会把 `cfg.command` 带到 UI（`wire.rs:69`），是既有泄露面；
  建议后续在 IPC 边界换成稳定文案（与 B 一起）。

---

## 七、广告工具 allowlist（A，已实现，2026-12-04）

### 7.1 状态与形状

- 内存态、不落盘；与 `McpState` 同生命周期，重启清零；不新增配置字段 / IPC / 命令签名。
- 每个服务一条：`{启动参数指纹, 合法工具名集合, 是否只拿第一页}`（`allow.rs::ToolAllowState`）。
- 工具名合法性 `[A-Za-z0-9_-]{1,64}`（与前端 `MCP_TOOL_NAME_RE` 同口径）；**不做**大小写 /
  Unicode 归一化。
- 服务广告的非法名**不进入** allowlist（即使调用方精确猜到也拒绝），因此前端过滤与 Rust
  白名单不再有"前端滤掉、Rust 仍放行"的已知边界。

### 7.2 生命周期

| 事件 | 动作 |
|---|---|
| `mcp_list_tools` 成功 | 用本次合法工具名**替换**该服务清单；`partial` 如实记录 |
| `mcp_list_tools` 失败 | **保留**上一份成功清单（复审 I1）；没成功过就仍是"没列过" |
| 配置 command/args 变更 | 指纹不匹配，`check` 拒绝；下一次成功 list 替换 |
| `mcp_confirm` | **不清**清单（见 §六 #3） |
| 删除 / 停用服务 | 前端 `forget` 清确认与缓存；Rust 侧无调用入口，清单留着也不会被用到 |
| 后端重启 | 全部清零，`mcp_call` fail closed |

### 7.3 调用闸门顺序（`client_ops::call_impl_with`）

1. 总开关 → `pick`（未知 / 停用服务在这里拒）
2. 工具名长度 / 参数大小（既有闸门，错误不带策略前缀）
3. `gate`：确认过**当前配置**
4. **allowlist**：没列过 / 未广告 / 配置变了 / 非法名 ⇒ `MCP_POLICY:<安全人话>`
5. **原生确认（B）**：用户点「是」才继续；点「否」/关框 / 框显示失败 / 并发占位 /
   非 Windows ⇒ `MCP_DENY:<安全人话>`
6. **确认后重验**：按同一份 `cfg` 重跑 `gate` + allowlist（弹框期间配置/清单可能已变）
7. 只有全过才 `session_for`（起进程 / 复用会话）

拒绝路径**不启动/复用外部进程、不发 `tools/call`**；B 的拒绝用例预置 allowlist、不 list，
直接用 counter 文件不出现钉住「确认在 spawn 之前」。

### 7.4 前端契约

- `MCP_POLICY:` 是机器前缀；`toolExec` 只透传前缀后的安全人话（服务名 / 工具名，不含本机
  路径），其余 MCP 错误仍收敛为 `MCP_TRANSPORT_FAIL_TEXT`。
- `useMcpExecution.callTool` 收到策略拒绝时丢掉该服务的清单缓存；下一次 `gather` 会重新
  列清单（Rust 成功才替换 allowlist，前端不主动在坏服务上打转）。
- `partial`（还有下一页）不假装完整：提示照旧展示，未在首页的工具调用会被拒并提示刷新。

### 7.5 判据（已落测试）

- **纯层**：名字合法性边界、未列过拒绝、未广告拒绝、配置变更失效、`partial` 文案、清除后
  回到 fail closed、非法名不进白名单。
- **真子进程**：未列清单拒绝且 counter 不出现；列清单后放行且只 init 一次；未广告工具拒绝
  且 counter 行数不变；配置变更拒绝且不起新进程；列清单失败保留旧清单。
- **前端**：策略拒绝透传人话且不折成传输失败；策略拒绝后缓存失效、下一次 list 会重新 invoke。

### 7.6 边界（不得宣称）

- **A 仍不是安全边界**：能执行前端代码的调用方可以先 `mcp_list_tools` 再调清单内工具；
  它防的是前端 bug / 未来新通道，不替代原生每调确认（B）。
- 清单只覆盖服务自称的工具名；不校验 schema 安全性、不校验服务实现、不做进程沙箱。
- 正常模型路径仍由前端 `routeToolCall` 限制；A 是 Rust 侧冗余不变量。

---

## 八、证据与代码坐标（2026-12-04 实读）

- `src-tauri/src/ai/mcp/client.rs`：`McpState`（:55-62）、`is_confirmed`/`gate`（:64-76）、
  `session_for`（:78-126）、三条命令（:194-306）。
- `src-tauri/src/ai/mcp/pure.rs`：`ServerCfg` / `pick` / `require_confirmed` / `require_mcp_enabled`。
- `src-tauri/src/ai/mcp/wire.rs`：`Session::spawn`（:52-69）与错误文案。
- `src/vue/useMcpExecution.ts`：`confirm` / `listTools` / `callTool` / `forget`。
- `src/vue/components/McpSection.vue`：`forget` 的三个触发点（删 / 改命令 / 停用）。
- `docs/PRODUCT.md` §1.2 判据④；`docs/design/AGENT-APP-PIVOT.md` §六 裁决 2。

---

## 九、原生每调确认（B，已实现，2026-12-08）

### 9.1 做什么

`mcp_call` 在 allowlist 通过后、`session_for` 之前，弹一次**系统原生** MessageBox：

- 标题 `Modulo · MCP 调用确认`；正文写明服务名、工具名、**将运行的命令行**（命令 + 配置
  args，按 Windows 参数规则加引号保留边界，截 160 码点）与**本次参数的有界摘要**（JSON
  转义后截 240 码点），并直说「会使用或启动一个外部程序，工具将按它自己的权限执行」。
- 服务名 / 工具名 / 命令行 / 参数摘要都过 `safe_display`：控制符（Cc）、bidi 控制 / 隔离符、
  零宽等不可见格式符（Cf）与行 / 段分隔符（Zl/Zp）替换成空格，超长补省略号（`…`），避免
  配置或调用方改写对话框的显示顺序，或把单个参数伪装成多个。
- `MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND`：默认焦点在「否」，
  回车不误放行；owner 取自主窗口 HWND（取不到才退回无 owner；不拿 `GetForegroundWindow`
  的任意前台窗口当 owner，避免把框挂到别的进程 / 禁用用户正在用的应用）。
  `MB_SETFOREGROUND` 只是请求，仍受系统前台锁约束，不宣称必然置前。
- 只有 `IDYES` 才继续。用户点「否」/ 关框 ⇒
  `MCP_DENY:用户在原生确认里拒绝了这次 MCP 调用（没有执行）`；`MessageBoxW` 返回 0
  （框根本没显示）⇒ `MCP_DENY:原生确认无法显示，这次调用没有执行`；两者都 fail closed，
  但文案分开，避免把系统失败归咎于用户。
- 单飞：`McpState.confirm_gate` 是 `AsyncMutex<()>`，已有确认未决时后续调用直接返回
  `MCP_DENY:另一个原生确认还没处理，这次调用没有执行`，不堆第二个模态框。
- 实现是 `client_confirm.rs::native_confirm`；为不占 async worker，`mcp_call` 用
  `tauri::async_runtime::spawn_blocking` 跑模态框。`spawn_blocking` 的 JoinError 用固定
  文案（不把诊断插值进 `MCP_DENY:` 后的安全人话）。
- 不新增依赖：`windows 0.62.2` 与 `Win32_Foundation` / `Win32_UI_WindowsAndMessaging`
  本来就在 `Cargo.toml`。
- **非 Windows 编译分支直接返回 Err（fail closed）**，不静默放行。

### 9.2 闸门位置与重验

```
总开关 → pick → 长度 → gate → allowlist → 原生确认 → 重跑 gate + allowlist → session_for → tools/call
```

确认放在 allowlist 之后：不会为注定被策略拒绝的调用打扰用户；放在 `session_for` 之前：
拒绝路径不启动/复用外部进程、不发 `tools/call`。确认返回后**按同一份 `cfg` 重跑 gate 与
allowlist**：弹框可能等几分钟，期间配置被重新确认、或 `tools/list` 替换了清单，旧快照不再
成立就返回 `MCP_POLICY:`，不会用旧配置把新会话顶掉。

### 9.3 判据（已落测试）

- **真子进程 5 条**：
  - 拒绝（**预置 allowlist、不 list、不建会话**）⇒ `MCP_DENY:` + 理由原样透出，counter
    文件根本不出现（证明确认在 spawn 之前）；
  - 放行 ⇒ 第一次确认时 counter 尚未出现；连调两次 = 两次确认，counter 只有一次 `init`、
    两次 `call ping`（确认先于执行、会话复用）；
  - allowlist 拒绝 / gate 未确认 ⇒ 确认回调零调用（不会为注定失败的调用弹框）；
  - 确认闸门被占 ⇒ `MCP_DENY:`、确认回调零调用、不起进程。
- 回调收到的 `cfg.id` / 工具名 / 参数与被调对象一致。
- 既有 `call_impl` 自动放行包装不改任何旧用例语义。
- 前端：`MCP_DENY:` 透传人话但**不丢清单缓存**；只有 `MCP_POLICY:` 触发重新 list。

### 9.4 边界（不得宣称）

- **B 只覆盖 MCP `tools/call`**：本地 JS 写工具仍只有应用内审批，没有原生确认。
- **`mcp_list_tools` 不在本切片 B 范围**：B 当时仍只走应用内确认就起进程列清单。
  **F-29（2026-12-19）已另立切片补上**：`ListNativeGrant` 按配置指纹记一次授权，首次（及配置
  变更后）弹系统原生确认，同配置本次运行不重复弹；见 `ARCHITECTURE.md` §12.175。
  **F-30（2026-12-19）** 已收紧 MCP 子进程环境变量；**F-35（2026-12-22）** 已用 Windows
  Job Object 收容 MCP 子进程树（会话结束 / 超时内核终止整棵树），但本地 JS 写路径仍不覆盖、
  **仍不是权限沙箱**（不限制文件系统 / 网络 / 令牌）—— 仍不得宣称「所有外部进程启动或写入
  都需要原生确认」或「判据④成立」。见 `ARCHITECTURE.md` §12.181。
- 原生框不展示完整参数（只展示前 240 码点的 JSON 摘要）；其余参数级审查仍依赖应用内审批。
  配置本身是信任根：恶意配置可以把服务名写成任意文本（已做控制符/ bidi 清洗），但对话框
  不是配置编辑器的审核面。
- 桌面壳只按 Windows 构建；非 Windows 分支是诚实拒绝，不是可用实现。
- 原生框证明「此刻有人点了是」，**不证明**点的人就是设备所有者；同权限进程可模拟点击，
  它也不替代进程沙箱 / 配置级 per-tool deny。
- 应用内 UI 审批仍然存在（MCP 调用前先过前端 `toolExec` 审批）；B 是第二道、系统级的
  同意点，不是把 UI 审批升级成安全边界。
- 模态框出现时用户可能不在电脑前：调用会一直等，不超时——这是有意的（不替用户做决定）。
  单飞闸门保证最多只有一个这样的等待框；同时到达的其它调用直接失败，不会排队堆框。
