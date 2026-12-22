# Modulo 项目体检与改进路线

> 日期：2026-12-20
> 基线：**origin/master `7915194`**（package 版本 0.8.16 + 未发布的 F-21 … F-30）
> 审计工作树：`F:\Nexus\modulo-audit`，分支 `audit/agent-review-1220`（从 origin/master 切出）。
> 主工作区 `F:\Nexus\Modulo` 当前停在 `feat/extcard`（`358861d`，v0.8.16 发版点），
> 比 origin/master 旧 56 个提交（它的远端分支已 gone）。**下面的结论以 origin/master 为准。**
>
> 方法：读设计正本（PRODUCT / ARCHITECTURE / AGENT-APP-PIVOT / AGENT-HARNESS-LOOP / AGENT-EVAL）、
> 核心源码与测试、GitHub Actions 记录；在 WSL 拷贝里跑 typecheck 与全量单测；**没有**跑 Rust 单测、
> E2E 与 Tauri 打包（本机无 cargo / Chrome / 桌面运行环境）。

## 0. 一页纸结论

**这是一个工程纪律、原型完成度与文档投入都远超「个人项目平均水平」的本地桌面应用；
但作为一个「通用 agent 应用」，它的核心循环、上下文与成本控制、调度执行和工具面仍停在 v1，
能力边界清晰而窄。**

更直白地说：

- **作为「可自定义的 AI 工作台」**：这是一个真做出来、有品味、有工程防线的产品级原型。
- **作为「通用 agent 应用」**：目前更准确的描述是「能读写自己那一屏数据（待办、账本、便签、
  习惯、记忆、资料、技能、版面）的本地聊天助手」。它能调用 15 个内置工具 + MCP 工具，
  最多 4 轮工具往返，没有文件 / 命令 / 网页工具，没有自主多步计划执行，没有把定时任务接进 agent。
- **最稀缺的不是再加功能，而是：定位收口 + 上下文/计费层 + loop 深化 + 调度闭环。**

| 维度 | 分数（10 分制） | 一句话判断 |
|---|---:|---|
| 原型 / 交互设计 | 8.5 | 布局引擎、键盘可达、撤销、响应式都是真功夫；55 张卡是广度，不是 agent 能力 |
| 产品定位 | 5.5 | 转型方向合理，但「通用 agent」目前是宣称不是事实；ICP 还是转型前的画像 |
| 技术选型 | 8.0 | Vue 3 + TS + Tauri 2 + 零框架布局引擎，克制、正确 |
| 整体架构 | 7.0 | 分层清楚、纯判定层可测；但双工具协议、前端持有编排、任务模型偏薄 |
| 后端（Rust/Tauri） | 7.5 | 安全与错误文案有章法；缺重试、读流超时、usage 解析、历史体量上限 |
| 前端工程 | 7.0 | 纯函数占比高、单测细；仍有 1000+ 行组件，没有组件级测试设施 |
| 前后端交互 / 数据链路 | 6.5 | 合约测试扎实；工具结果以「user 消息」回灌、历史合并靠文本边界，是结构性债 |
| 工具调用 / 权限 | 7.5 | 注册表、逐次审批、MCP 加固都在线；能力面窄，UI 审批不是安全边界 |
| Harness / Loop | 6.0 | 状态栏 + 完成前核验 + 单次自纠已落地；loop 本身只有 4 轮，双协议并存 |
| 上下文、token 与成本 | 3.5 | **只有字符预算，没有 token 计量、usage、成本、上下文窗口与输出上限** |
| 任务拆解 / 调度执行 | 4.5 | 任务账本是审计记录，不是可执行计划；队列 5 条内存态；cron/workflow 不带工具 |
| 安全与隐私 | 7.0 | 密钥库、URL 校验、MCP 每调确认、错误脱敏；无 OS 沙箱，审批在 UI 层 |
| 测试 | 8.5 | 3277 个单测、249 条 E2E、属性测试、逐文件覆盖率棘轮；核心 loop 覆盖地板偏低 |
| CI/CD | 8.5 | 门禁密度罕见（E2E 真跑、单源策略、文档数字、发布台账）；无依赖审计 / SBOM |
| 文档 | 6.0 | 极详尽但约 1.9 万行，重复、滞后、阅读成本高；两份「正本」口径打架 |
| 可维护性 | 6.5 | 注释是资产也是负债；组件与 E2E 文件巨大，新人进入成本很高 |

合成分：**工程约 A-，产品定义约 B-，Agent 内核约 C+。**

最值得先做的三件事：

1. **把「通用 agent」改成可兑现的承诺**，选一个旗舰场景做深（见 §6）。
2. **补上下文与计费层**：usage 端到端、按 token 的预算、上下文窗口感知、成本上限。
3. **把 loop 变强**：一种工具协议、12–20 轮、持久化运行态、幂等、把调度接进来。

---

## 1. 体检对象与量级

| 项 | 数值（2026-12-20 实测 / 仓库自述） |
|---|---|
| origin/master | 757 commits，668 个受版本控制的文件；提交主体里带 PR 号的有 409 条 |
| package 版本 | 0.8.16（CHANGELOG 有「未发布」段，F-21…F-30 尚未切版） |
| 顶层源码 | `src/vue` 109 个 .ts + 46 个组件；`src/app/cards` 54 个；`packages/engine/src` 63 个；`src-tauri/src` 共 15+10+17 个模块文件 |
| 单测 | **3277** 例 / 177 文件（本次实跑：3275 通过、1 失败、1 跳过；失败见 §7 说明） |
| E2E | CHANGELOG 记 **249** 条（本次未跑） |
| Rust 单测 | CHANGELOG 记 **271** 条（本次未跑） |
| 内置工具 | **15** 个（`src/vue/toolRegistry.ts:137` 起） |
| 卡片 | 55 个模块 / 97 个变体（`docs/PRODUCT.md:96-99`） |
| 文档 | 19,317 行 Markdown：ARCHITECTURE 8,900、CHANGELOG 4,821、AGENT-COORD 1,529、其余 4,067 |
| 硬限制 | 工具轮次 4（`net-policy.json:16`）；队列 5 条（`src/vue/taskQueue.ts:15`）；任务 50 条、runs 10 条、工具轨迹 20 条（`tasks.ts:28-43`）；单条工具结果 8000 字 |
| 本次实跑 | `npm run typecheck` 干净；vitest 全量；CI 最近一次 master 运行成功（2026-12-19，`7915194`） |

---

## 2. 现在的运行时链路

```
┌───────────────────────────── WebView（Vue 3，src/vue）─────────────────────────────┐
│ ChatDock.vue（输入 / 气泡 / 时间线 / 用户点击「照做」）                               │
│   └─ agentForeground.ts（App 级：turns / provider / currentTask / 队列调度）           │
│        └─ agentTurn.ts（一轮运行循环：stream → 工具 → 回灌 → 续跑 → 结算）              │
│             ├─ agentStream.ts ── Channel<AiEvent> ──▶ Tauri command `ai_chat`        │
│             ├─ toolExec.ts ──▶ actionExec.ts ──▶ store/cardData（UI 层写入口）         │
│             │                   └─ MCP → useMcpExecution → invoke mcp_call            │
│             ├─ tasks / useTasks（任务账本，localStorage→文件镜像）                     │
│             ├─ taskVerify.ts（完成前核验）、agentStatus.ts（<agent_status>）           │
│             └─ selfCorrect.ts（验收缺证据→自动补 1 轮，默认关）                         │
│ 另一条：@@act / @@plan 文本协议（ChatDock 解析 → 用户点「照做」→ actionExec）           │
│ 另一条：agentRuntime/agentLane（只读旁路，只带 context_read）                          │
│ 另两条（与 agent 不共享 loop）：useCron（定时）/ useWorkflow（固定提示词链）——不带工具   │
└────────────────────────────────────────────────────────────────────────────────────┘
        │ invoke / Channel
┌───────▼──────────────────────── Rust（src-tauri/src/ai）────────────────────────────┐
│ openai_compat.rs：ai_chat（spawn 后立刻返回）→ SSE → AiEvent（Channel）                │
│   protocol.rs（URL 白名单 / 人话错误 / 附件 / 思考指令） · sse.rs · tools.rs（分片累积）  │
│   request.rs（请求体组装） · history.rs（ai/history.json，Rust 单写）                  │
│   keys.rs（Windows Credential Manager） · mcp/*（stdio 子进程、allowlist、原生确认）    │
└────────────────────────────────────────────────────────────────────────────────────┘
        │ reqwest
   OpenAI 兼容端点（https，或本机 http）
```

关键事实：

- **编排在 WebView 的 TS 里**，Rust 做传输、凭据、历史、MCP 与安全闸门。循环没有 headless runner，
  也没有一个 Rust 侧可恢复的 execution engine —— 应用一退出，运行中的轮次就只剩账本里一条
  「上次运行中的一律收为已停止」（`src/vue/useTasks.ts:96-107`）。
- 事件合约是双向类型 + 黄金测试锁死的（`src-tauri/src/ai/events.rs:79-165`，`src/vue/aiChat.ts:104-110`），
  这是整条链里做得最漂亮的部分之一。

---

## 3. 做对了什么（应当保住）

1. **布局引擎有真正的技术支点。** 12 列逻辑 → 物理列投影是纯函数、零框架依赖，
   五条不变量（只读 / 幂等 / 无重叠 / 尺寸足够 / 分区完整）有 fast-check 属性测试；
   引擎独立发包、有纯度测试（`docs/ARCHITECTURE.md:190-196`，`tests/engine-purity.test.ts`）。
2. **「判定层纯函数 + 极薄胶水」的纪律。** `agentRun` / `agentStream` / `tools` / `tasks` / `taskVerify` /
   `selfCorrect` / `taskQueue` 等都能在不开浏览器的情况下断言；逐文件分支覆盖率棘轮
   （`vitest.config.ts:227-463`）把这条纪律机器化。
3. **数据安全与可回退。** 原子写、写排队、启动迁移前快照、读盘清洗（坏条目丢弃）、
   50 步撤销、备份环、内容层 300ms 防抖 flush —— 不是 demo 级的持久化。
4. **安全姿态克制且诚实。** 密钥只在 Rust 侧（Windows Credential Manager）、
   模型地址 https / 本机白名单 / 私网拦截、错误文案不携带 URL 和路径、
   MCP 的 command+args 指纹、最近一次 tools/list allowlist、每次原生 MessageBox、
   子进程 env 白名单（`keys.rs:1-15`、`protocol.rs:42-71`、`ai/mcp/*`）。
   文档里明说「UI 审批不是安全边界」，没有把确认框冒充沙箱。
5. **Harness 的雏形是对的。** 任务账本 + 本次运行证据核验 + `<agent_status>` 状态块 +
   任务级验收条件（accept）+ 单次自动纠正 + 确定性评估集（19 条场景），
   并且明确写了不能宣称什么（`docs/design/AGENT-HARNESS-LOOP.md`、`AGENT-EVAL.md`）。
6. **CI 把「我以为测过了」变成机器可判。** E2E 真跑条数 = 源码静态数、Chromium 存在性断言、
   net-policy 单源一致性、IPC 命令注册 == 调用点、文档数字核对、发布台账 / 签名、
   npm OIDC + provenance、Rust fmt/clippy/test、NSIS 卸钩自检……
   这是本仓库最被低估的资产。
7. **可访问性与视觉纪律。** 键盘全流程、对比度矩阵、容器查询字号下限、`prefers-reduced-motion` ——
   这些在同类个人项目里几乎看不到。
8. **写作诚实。** 大量「不得宣称」与边界段落，评审发现回执写得很细；这在技术上让问题暴露而不是藏起来。

---

## 4. 逐域分析

### 4.1 原型设计与交互 —— 8.5

**强项**：完整的工作台 → 编辑器 → 方案册 → 浮窗 → 设置 → 首启，不是几张图；卡片按容器查询做响应式，
键盘可达（roving tabindex、方向键移动、Shift+方向键缩放、Enter 切形态、L 锁定、Delete、撤销），
已经有真实用户能用的交互深度。请继续把这些当资产。

**要清醒的点**：

- 55 个模块 / 97 个变体里，**agent 真正能写到的只有约 9 类数据**
  （待办、记账、便签、倒数日、习惯、记忆、资料、技能、摆卡）。
  天气、行情、系统监控、RSS、月相、计算器、颜色……多数是只读 widget。
  「界面即产出」的故事成立一半：活界面是容器，agent 的可操作面其实很窄。
- 没有遥测，没有「哪几张卡真的被用」的数据（PRODUCT.md:160-172 自己承认）。
  广度（55 种卡）是在没有使用数据时做的赌注。

### 4.2 产品定位 —— 5.5

**方向的立论是成立的**：本地优先 + 可编排活界面 + 有审批的 agent，确实是一个空位。
**但现在的口径领先于能力**：

- `docs/PRODUCT.md:23-24` 写「本地优先的**通用** agent 应用：你交一个目标，它给出计划、调用工具去办」。
  实际：15 个内置工具、4 轮工具往返、无文件/命令/网页工具、动作计划只是提议、定时不带工具。
  文档 §1.2 判据 ③④ 自己标了「⚠️ 部分成立」，却对外仍用「通用」。
- `docs/ARCHITECTURE.md:1-5` 的开头仍是「自适应的自由编排工作台（layout-first workbench）」；
  README 首句也是「会替你干活的桌面工作台」。正本说「通用 agent 应用」。三套口径并存。
- 三个画像（盯盘者 / 值班运维 / 信息收集者，PRODUCT.md:129-139）都是转型前的工作台画像，
  转型后的 agent 用户是谁、为哪件事付费/每天打开，没有重新定义。
- 定位假设（PRODUCT.md:174-183）一条都没验证；没有遥测、没有访谈记录、没有「招牌场景」验收。

**建议**：定位可以保留「本地优先的 agent 工作台」这个说法，但**把「通用」收起来**，直到
「文件 / 网页读、长 loop、调度」至少两样落地。用一句话写清现在能做什么：
「帮你把待办、账、便签、习惯和资料这些**本地生活数据**，用一句话管起来，并把它们摆成一屏。」

### 4.3 技术选型与架构 —— 8.0 / 7.0

**选型**：Vue 3 + TS + Vite + Tauri 2；状态用 shallowRef + 模块级 composable 而不引 Pinia；
零框架布局引擎独立发布；vitest + fast-check + puppeteer-core 真 Chrome；没有为了赶潮引入 Tailwind /
状态库 / 网格库。选型几乎无可挑剔。

**架构上的好**：纯判定层可测、用一个 `AgentRunControl` 管 token / abort / 审批等待者、
一个 `agentStream` 做归一 / 过期帧过滤 / done 记账、`agentTurn` 只用注入 deps —— 这些抽离是
真下过功夫的。

**架构上的债**：

1. **仍有两条工具通道并存。** 原生 tool-calling 走 `agentTurn → toolExec.runStep`；
   `@@act` / `@@plan` 仍由 ChatDock 解析后直接 `actionExec.apply`（`agentForeground.ts:8-12` 的自述）。
   转型文档的「唯一执行路由器」（AGENT-APP-PIVOT §3.3）只做到了一半。
   两条通道的审批粒度还不一样：原生是逐调用点头，`@@act` 是一次点头整批。
2. **状态机散在回调里。** `agentTurn` 约 580 行，用 `setTimeout(..., 0)` 推进自纠重入
   （`agentTurn.ts:292-320`），靠注释维护 `busy / token / currentTaskId` 不变量。能跑，但对后续改动的
   抗压能力弱。
3. **两个「计划」概念并存**：`Task.plan`（task.plan 意图计划）与 `run.plan`（F-16 动作计划 step）。
   用户和模型都可能混淆；没有统一执行语义。
4. **只读旁路（agentLane）是额外的一条 agent 路径**，只带 context_read，不接任务/队列；
   目前看用户价值不明确，却要独立维护一套 run/stream/stop。

### 4.4 后端（Rust / Tauri）—— 7.5

**好的**：事件契约逐字节测试、URL 白名单与私网拦截、错误人话表、凭据库、历史单写、
MCP 的多层加固、net-policy 单源、取消令牌。后端看起来「薄」，是合理的薄。

**缺口（按严重性）**：

1. **没有重试与退避。** HTTP 429/5xx 只有「稍后再试」文案；只有评估用真模型客户端有重试，
   生产 `run_chat` 没有（`openai_compat.rs:278-280`）。
2. **流式读没有空闲超时。** `net-policy.json:36` 的注释明确「流式对话不设整体超时，只受 connect_timeout」。
   一个挂住的上游会让 `busy` 永久为真，只能用户点停止。`resp.chunk()` 无 timeout（`openai_compat.rs:291-297`）。
3. **SSE 只解析 `choices[0].delta.content/tool_calls`。** `usage`、`finish_reason`、`reasoning_content`
   全部丢弃；`finish_reason:"length"` 被当正常结束；流内 `{"error":…}` 曾静默变成空帧（本次已修，见 §7）。
4. **请求体只有 model / messages / stream / tools。** 没有 `max_tokens` / `max_completion_tokens`、
   没有温度等（有意避免兼容问题，可理解），也**没有请求 usage 的选项**（`request.rs:22-37`）。
5. **全局 `Semaphore(2)`。** `ai_chat` 与 `ai_summarize` 共用；没有 per-provider 限流 / 429 处理；
   队列中的调用者只是排队挂起（`openai_compat.rs:64-67`）。
6. **`ai/history.json` 无条数 / 体积上限**（`history.rs:149-185`；AGENT-APP-PIVOT.md:53 自己写着）。
   `ai_history_list` 每次都整份读 + parse；历史和任务各存一份「对话」，但没有事务边界。
7. **历史损坏不可恢复。** `read_history` 解析失败就整份 `Err`（`history.rs:79-86`），列表 / 详情全部打不开，
   没有 quarantine / 备份 / 降级读。`ai_chat_cancel` 以 conversationId 为键（两个请求同会话会互相覆盖 token）。

### 4.5 前端 —— 7.0

**好的**：109 个判定层 .ts + 46 个组件；抽取过的 loop / stream / run control 都有 fake-deps 单测；
大量 UI 文案与行为有 E2E 钉死。

**债**：

- 组件体量：`App.vue` 1,520 行，`ChatDock.vue` 1,065，`TaskPanel.vue` 1,055，`SessionRail.vue` 769，
  `CanvasEditor.vue` 678，`SettingsPanel.vue` 653…… 状态（composable / props / emits / provide）交织，
  一次改动要同时理解 3–4 个大文件。
- **没有组件级测试设施**（无 `@vue/test-utils` / jsdom，`vitest.config.ts:123-124` 自己写明）。
  交互只能靠 `tests/e2e/chat-dock.spec.ts`（**3,753 行**）的文本选择器真浏览器 E2E 兜底。
  E2E 贵、慢、脆，修改一个文案可能挂一片。
- 2026-12-05 起的 C11 系列把运行时搬出了 ChatDock，是对的；但 `agentTurn` 的分支覆盖率地板只有
  **60%**、`agentForeground` **77%**、`contextRead` 82%、`agentLane` 81%（`vitest.config.ts:330-347`）——
  核心 loop 恰恰是覆盖率最低的地方（因为 fake 难造）。
- 注释密度极高（很多 20 行注释解释 3 行代码），且夹带已过期的规模数字与历史编号
  （例：ARCHITECTURE 里的「57 个文件」「3273 条」等）。新人通读成本大，讨论历史噪音盖过现状。

### 4.6 前后端交互与数据链路 —— 6.5

**好的**：AiEvent 六种变体双向逐字契约；`done` 唯一终结不变量；Channel 生命周期文档化；
过期 token 丢帧；`streamEnded` 语义；`ai_chat` spawn 后立刻返回、错误经事件流而不是 invoke reject。

**结构性的问题**：

1. **工具结果用「合成的 user 消息」回灌，而不是 OpenAI 的 `assistant.tool_calls` + `role:"tool"`。**
   `aiChat.ts:596-603` 写明了原因（OutgoingMsg 只有 role/content，直发 tool 会非法）。
   后果：工具结果在 transcript 里是 user 角色；`turnsFromHistory` 靠 `isActionResult` 重新识别并
   在界面上当 tool-note 渲染（`ChatDock.vue:768`）；Rust 的 `upsert_conversation` 以「最后一个 user
   起」的启发式做增量合并（`history.rs:117-143`）。工具轮次越多、越长、压缩越狠，这条启发式越脆：
   例如最后一次 user 是工具结果、压缩摘要与原窗口交错时，依赖的只是消息 role 的文本规律。
   这不是 bug 清单里的一条，而是「协议不标准」的根。
2. **历史合并是文本边界，不是请求 id 幂等。** `history.rs:125-126` 明说「不做内容幂等」；
   同内容合法重复与重放无法区分。崩溃/重试后可能重复追加消息或重复写动作。
3. **`buildMessages` 的预算只覆盖历史消息**：system（引用块 2000 + 记忆 800 + 摘要 400 +
   动作说明 2865 + 来源策略 + 状态栏 1200）全部在历史预算之外；单条工具结果封顶 8,000 字，
   一轮多个工具结果合成一条 user 消息，可以把预算瞬间撑破（`aiChat.ts:713-739`、`:1128-1170`）。
4. **`thinking` 档位只是折成一句中文 prompt**（`protocol.rs:162-168`）；不是 `reasoning_effort` 等参数。
   文档如实写了，但 UI 上「快 / 细 / 深」的心智模型仍是假的。
5. **数据面**：布局 / 卡片 / 任务 / 队列在 WebView 排序、写 localStorage 或文件镜像；对话历史在
   `ai/history.json` 由 Rust 写。两份真相没有版本对齐与原子边界；崩溃窗口可能一边有一边没有。

### 4.7 工具调用与权限 —— 7.5

**好的**：`toolRegistry` 单表、风险分级穷尽（read：context.read / task.current；其余 write；
MCP unknown）、`toolExec.runStep(step, ask)` 把「要不要问」写进类型、`ask` 不可跳过、
MCP 参数快照（64 KiB 上限，失败不发空对象）、结果值级脱敏、MCP 每个 server 的启动指纹与
原生确认、env 白名单、错误文案不泄本机路径。工具的 `wireName` 由黄金夹具锁死。

**不足**：

- **工具面窄**：15 个内置工具全是「自己那屏数据」的 CRUD + `context_read` + `task_plan`。
  不能读本地文件、不能访问网页、不能执行命令；MCP 是唯一的通用外延，但需要用户自己配 server。
  因此「通用」主要靠 MCP 撑门面 —— 而 MCP 又要求 Windows 原生确认、每调一次，
  对多数 MCP server 是可用性折扣。
- **审批是 UI 层闸门**（文档自己说不是安全边界）。作用在「模型不老实」的威胁模型上足够；
  对「恶意脚本 / 被注入的别的 MCP 工具返回」只能靠用户逐次点。
- **`@@act` 批处理是一次点头整批执行**（最多 5 个动作），与原生「逐调用确认」的 UX 不一致；
  一次点头 5 个动作的写法与「写操作逐次确认」的原则有摩擦。
- **无幂等键**：同一 tool call 在重试/崩溃重放中可执行两次；`add_*` 类工具天然重复写。
- **工具调用没有上限（每轮工具数）**：`ToolCallAccumulator` 按 index 累积，没有多少槽位的上限；
  一个返回大量 tool_calls 的服务端可能把时间线 / 上下文撑爆（只有轮次 4 的上限）。

### 4.8 Harness / Loop —— 6.0

**已有的**（比多数同类项目强）：`<agent_status>` 状态栏每次由代码重算（不进 transcript）、
完成前核验只看**本次运行**的计划 / 工具 / 产物 / accept、`accept` 三种形状、`okTools` 滚动证据、
一次 `accept_missing` 自动纠正（默认关，每任务一次）、19 条确定性 eval + 5 条真模型 eval 的设计。

**但 loop 本身很浅**：

- **一轮最多 4 次工具往返**（`net-policy.json:16` → `agentTurn.ts:130`）。模型一轮通常只会想 1–3
  件小事；4 轮意味着一个需要「查—想—改—再查—收尾」的任务经常会在第一步之后就碰到上限。
  这不是配参数能改好的：上限还影响 `agentStatus` 的「剩余轮次」和自纠预算。
- **只有一种循环时序**：模型 stream 完（done{tool}）→ 顺序执行全部工具 → 把所有结果合成一条
  `user` 消息 → 再请求；没有 plan-act-observe 的步进式循环、没有工具中途流的观察、没有并行只读、
  没有按步重试/回滚。计划只是文本提议或账本字段，不是 loop 的驱动器。
- 一条清晰的成功路径很扎实；一条「模型半途改主意 / 工具连着失败 / 需要两天才能完成」的路径
  基本不存在。E1 的 19 条脚本场景覆盖的是「单轮内判定」，不是长任务成功率。
- `selfCorrect` 只对 `accept_missing` 补一轮：这是好的克制，但没有「定时换工具、回退、问用户」的
  策略。真正 harness 里的 retry / reflection / budget / checkpoint 仍是空白。

### 4.9 上下文、token 解析与控制 —— 3.5（最低的一块）

这是全仓最明显的短板，也是「跑得起来」到「养得起、跑得稳」之间的桥。

**现状**：

- 「token 预算」实际是**字符预算**：`historyChars` 按 provider 可配，缺省 8000，最大 200k
  （`historyPolicy.ts:14-18`）。中文 1 字约 1 token、英文 4 字符约 1 token；没有 tokenizer，
  也没有见过的模型上下文窗口。
- 本次实测（`buildMessages` 调用）：**15 个工具声明的 JSON = 5,772 字符**；`actionPrompt()`
  **= 2,865 字符**；一份无引用 / 无记忆的 system = **3,058 字符**。
  也就是说，**工具开启时一次请求在还没算历史之前就同时下发 5,772 字符的工具 JSON +
  2,865 字符的 `@@act` 说明**（本次已改掉后者，见 §7）：约 8,600 字符的指令开销，
  几乎相当于默认 8,000 字符历史预算的全部。
- 不解析 `usage`、`prompt_tokens`、`completion_tokens`、缓存命中；不显示本轮花了多少、
  任务累计花了多少；没有成本上限、没有月度预算；请求体无 `max_tokens`，回答长度无上限。
- 压缩：`compactHistory` 从最新往前装到字符预算，更早的用「首尾各 3 条 × 60 字」的本地摘录
  （上限 400 字符，`aiChat.ts:683-739`）。是确定性的、便宜的，但信息损失大且不可控；
  system / tools / 单条超大工具结果都不受它的约束。
- 「思考档位」是 prompt 文本；没有真实的 reasoning 字段。好在文档没装。
- 流式响应里 `finish_reason` 不读：`length`（被截断）与 `stop` 一样被当正常完成。

**建议优先级**（P0）：
1. Rust 解析并回传 `usage`（`stream_options: {include_usage: true}` 设为能力探测成功的 provider
   才有，避免 400）→ 前端 `usage` 事件 → `TaskRun` 累计 → 任务页显示。
2. 给 provider 增 `contextWindow` 与 `maxOutputTokens` 两个可选配置；预算改为「窗口 − 输出 −
   预留」；超限前置报错而不是等 400。
3. 请求前预览（system / tools / 历史各占多少字符、估算 token），开发者模式能看到实际发送的
   messages 数量与大小。
4. 按 provider 记录的月累计用量与上限（本地持久化，不上传）。

### 4.10 任务拆分与调度执行 —— 4.5

- **Task 是审计记录，不是执行对象。** `Task = {id, goal, status, runs[], plan?, artifacts?, ...}`
  （`tasks.ts:275-301`）；`status` 只有 `running/done/failed/cancelled` 四态（`tasks.ts:154`）；
  没有 `queued / awaiting_approval / paused / retrying`；没有父子任务、依赖、优先级、deadline。
- **队列**：`modulo.taskqueue.v1`，最多 5 条，只存 goal/provider/thinking/accept；启动一律 paused，
  须用户点继续；失败暂停；成功的 done 后自动下一条（`taskQueue.ts:14-16`、`useTaskQueue.ts:39-42`、
  `agentForeground.ts:267-331`）。它是「离线消息队列」而不是调度器。
- **cron 与 workflow 是孤岛**：`useCron.ts:177` 明写「定时任务不带 tools（工具面只在对话坞）」；
  它们走 `ai_chat` 但只给 system 块，不建 Task、不进队列、不能验证、不能产生 artifact。
  `useWorkflow.ts:132` 同理，固定提示词链没有工具。
- **没有恢复 / 重用检查点**：stale running 启动时直接 cancelled；没有「从中断的 run 接着跑」，
  只有用户点「继续任务」把一句 resumePrompt 带回输入框。
- 因此「调度执行」目前是：用户在场 → 一条消息 → 一次循环。离「agent 能替我盯着并持续做」还隔着一层。

### 4.11 安全与隐私 —— 7.0

**很扎实的部分**：密钥只进系统凭据库且无读命令；AI 地址限制；错误文案不夹带 URL/路径；
MCP stdio 的启动确认（原生 MessageBox、默认否、配置指纹）+ 工具 allowlist + env_clear 白名单 +
参数快照 + 结果脱敏 + 跨源提示（sourcePolicy）；历史不进备份；`@` 引用 / 记忆 / 资料有字符上限。
这些放到商业产品里也站得住。

**不可宣称的**（文档也已说明）：审批是 WebView 的 JS 闸门，不是 OS 沙箱；被攻破的 WebView /
恶意 renderer 可以绕过；MCP 服务本身是任意代码；prompt injection 只靠「提示它别照做」+
写操作逐次确认，没有策略引擎；历史是明文 JSON、无加密无上限。

### 4.12 测试 —— 8.5

- **3275 条单测通过**（+2 条本次新增后 3277 总；1 条环境相关失败，见 §7）；覆盖纯函数的
  逐文件分支地板从 60 到 100 不等；property test（fast-check）钉投影不变量；
  E2E 249 条覆盖真浏览器的布局 / 键盘 / 撤销 / 对话 / MCP / 任务 / 工作流；
  Rust 有 271 条（含假 MCP server 的真子进程测试）。
- **强**：边界与失败路径的用例密度高；案例名字就是规格（中文长句）；
  「没有跑 = 红」的 E2E 计数门禁；`docs-check` 让规模数字不能造假。
- **弱**：
  - 核心 loop 覆盖地板低（`agentTurn` 60%；`agentForeground` 77%）—— 最容易改坏的时序在单测里最薄。
  - 没有组件测试设施；E2E 依赖文本选择器与手写 Tauri 桩；真桌面壳（WebView2、原生框、身份权限）
    没被 E2E 覆盖；CI 的 desktop job 只证明「能编译 + 单测 + 打包」，不跑桌面交互。
  - E2E 文件在千行量级（`chat-dock.spec.ts` 3.7k），改一个字可能崩一片；维护成本高。
  - 没有 mutation testing、没有依赖安全隐患扫描、没有按属性的模型回归集（E1.1 真模型
    n=5、单一免费模型，不足以当基线；文档也如实承认）。
  - 测试对 mtime / 平台细节有隐含依赖（本次在 WSL 拷贝里 `desktop-probe-spawn-failure.test.ts`
    因复制后的 mtime 顺序触发 STALE-NOTE 而失败；这不是产品缺陷，但说明该用例脆）。

### 4.13 CI/CD —— 8.5

- 4 个 job（verify / desktop / release / web），verify 15 分钟上限、desktop 35 分钟；
  `npm run cover:engine`、e2e 真跑条数核对、拖拽预算、net-policy 单源、docs facts、release-gate、
  cargo fmt/clippy/test、Tauri build、NSIS 检查、Trusted Publishing + provenance —— 这一套在个人项目里非常罕见。
- **缺**：`cargo audit` / `npm audit` / Dependabot / CodeQL / SBOM；也没有「模型/评测」这个最关键的
  回归维度（只有脚本化 E1，真模型 E1.1 不进 CI）。每个 push 都跑 desktop 35 分钟的 job，成本不低
  （可考虑只在 PR / tag 跑，或按路径过滤）。
- **流程观察**：大量 PR 以「收口 / 锚点表 / 板行」的文档提交收尾（例如 F-30 的收口提交），
  真正改代码的提交与文档提交几乎 1:1 —— 文档流程的开销已经不小，值得用一条自动化脚踏
  （例如 changelog 由 PR 标签生成，板行由脚本更新）替掉一部分。

### 4.14 文档 —— 6.0

- **厚度**：约 1.93 万行（ARCH 8.9k / CHANGELOG 4.8k / AGENT-COORD 1.5k / 其余 4.1k）；设计四件套 +
  转型 + Harness + Eval + 功能规格俱全。**没有**独立的 ADR 索引、没有一页「现在能做什么」的
  用户向能力表、没有一张最新的核心 loop 流程图（本报告 §2 给了一张）。
- **重复与漂移**：同一个数会出现在 `PRODUCT` / `ARCHITECTURE` / `CHANGELOG` / `AGENT-COORD`；
  文档自称「数字不写第二遍」，实际仍有旧数字残留。`ARCHITECTURE.md` 的开头仍是工作台定位。
  `AGENT-APP-PIVOT.md` 与 `PRODUCT` §1.2 的「判据状态」两份表都要维护，已经出现措辞不一致。
- 对读者（新开发者 / 用户）没有「先读哪 3 篇、每篇看哪节」的短路径；`docs/AGENT-COORD.md` 是给
  多 agent 并行用的作业面，不该出现在 README 的「文档索引」的主推荐位。

**建议**：一份 `docs/STATUS.md`（现在的真实能力 / 不能做的事 / 已知缺口，一页，符号链接到所有正本），
把历史记录逐步移出主文档（ARCH 拆成「设计」+「变更史」）。别再加新的大文档。

### 4.15 可维护性 —— 6.5

- 代码风格一致、命名诚实（`agentTurn` / `agentStream` / `toolExec` …），但大文件多、注释多、
  中文长注释里夹着版本号与「第几笔」；对没有参与过程的读者，很难区分「设计约束」与「历史事故」。
- `agentTurn` 的时序是回调 + `setTimeout` + 多份 `busy/token/currentTaskId` 一起守的不变量；
  单测 700+ 行但地板 60，是最大的维护风险点。
- 建议：把「当前状态 / 不变量 / 状态机」收敛成一页 ADR 图；用一份小型的 request-journal /
  state-machine 取代散落的注释；至少把 `AgentTurn` 的 `runToolPhase` 拆成可单测的 reducer。

---

## 5. 关键发现（按严重级）

### P1（在把「通用 agent」当卖点之前必须解决）

| # | 发现 | 证据 | 建议 |
|---|---|---|---|
| P1-1 | **两套工具协议同时下发给支持原生工具的服务**：`tools` JSON 5,772 字符 + `@@act` 说明 2,865 字符，指令互相冲突 | `agentTurn.ts:360-368,381`；`aiChat.ts:1154-1168`；本次实测 | ✅ 本次已改：`toolsEnabled` 时不再注入 `@@act` 说明（§7） |
| P1-2 | **没有 token / usage / 成本 / 上下文窗口**：字符预算 ≠ token 控制；无 `max_tokens`；不解析 `usage` | `historyPolicy.ts:14-18`；`request.rs:22-37`；`sse.rs` | 做 usage 事件 → 运行账本 → 任务页；provider 配 contextWindow / maxOutputTokens |
| P1-3 | **流式健壮性**：无空闲读超时；无重试/退避；`finish_reason` 不读；流内 error 以前被静默跳过 | `openai_compat.rs:35,251-296`；`sse.rs` | ✅ 流内 error 本次已修；补 idle timeout（例如 120–180s 无新块即报错）+ 429/5xx 退避 |
| P1-4 | **工具调用协议非标准**：结果以 user 消息回灌、无 `tool_call_id` / `assistant.tool_calls` 持久化；历史合并依赖「最后一个 user」文本边界 | `aiChat.ts:596-603,649-658`；`history.rs:117-143` | 迁移到标准工具消息（带 per-provider 回退）；压缩 / 历史重构前先写「工具结果不进人话转录」的 ADR |
| P1-5 | **调度没接进 agent**：cron / workflow 不带工具、不建任务、不进队列；队列只有 5 条、纯用户消息；4 轮上限 | `useCron.ts:177`；`useWorkflow.ts:132`；`taskQueue.ts:14-16`；`net-policy.json:16` | 统一「任务 = 目标 + 运行 + 触发器」；cron 触发 Task → 同一条 agent loop；轮次分段可续 |
| P1-6 | **无幂等键**：崩溃 / 重试可能重复写（add_*） | `history.rs:125-126`；`toolExec.runStep` | 每次 tool call 带 `requestId/toolCallId`，写入口记录最近已执行集合（本地、限时） |

### P2（重要但可以排期）

| # | 发现 | 证据 |
|---|---|---|
| P2-1 | Task 状态机过薄：四态；无 awaiting_approval / queued / checkpoint；核验只看最后一次 run | `tasks.ts:154,259-301`；`taskVerify.ts:70-120` |
| P2-2 | `ai/history.json` 无上限、读整份、坏档即全坏 | `history.rs:79-86,149-185,187-203` |
| P2-3 | 定位口径漂移：「通用 agent」vs 15 工具 / 4 轮 / 无文件网页工具；ARCHITECTURE 开头仍是 layout-first | `PRODUCT.md:23-24,46-51`；`ARCHITECTURE.md:1-5` |
| P2-4 | 文档 1.9 万行、重复 / 滞后 / 无短路径；README 主推作业面协调文档 | 见 §4.14 |
| P2-5 | 核心 loop 的覆盖率地板 60% / 77%；无组件测试；E2E 单文件 3.7k 行 | `vitest.config.ts:330,347`；`tests/e2e/chat-dock.spec.ts` |
| P2-6 | 无 `npm audit` / `cargo audit` / Dependabot / CodeQL / SBOM；每次 push 都跑 35 分钟的 desktop job | `.github/workflows/ci.yml` |
| P2-7 | `buildMessages` 预算只算历史；system 开销 3k+ 字符、工具 5.7k 字符；单条结果 8k 可爆预算 | `aiChat.ts:713-739,1128-1170`；`aiChat.ts:630` |
| P2-8 | 无 per-tool-call 数量上限；`ToolCallAccumulator` 可被大量槽位撑爆 | `src-tauri/src/ai/tools.rs:46-125` |

### P3（顺手可做）

- 组件 / 测试中的过期数字与「第几笔」历史编号清理；`AGENT-APP-PIVOT` 状态表与 PRODUCT 表合并。
- `ai_providers` 逐个串行探测（3s × N）；可并发。
- `docExcerpt` / `contextUsage` 里的 UTF-16 vs 码点口径不统一（`contextUsage` 用 `.length`，
  `charsLabel` 用码点）—— 极端 emoji 下显示会差 1 倍。
- WSL / 交叉平台下 `desktop-probe-spawn-failure` 用例对 mtime 与错误码敏感，建议增加平台 guard。

---

## 6. 下一步路线图（建议顺序）

### 第 0 步（本周，1–2 天）：把地面扫干净

1. 把工作区切到 `origin/master`（或从它新开分支）；当前 `feat/extcard` 已落后 56 个提交。
2. 写一页 `docs/STATUS.md`：现在能做什么 / 不能做什么 / 已知缺口；README 与 PRODUCT 的口径
   统一到它。**把「通用」两字先去掉**，或写成「通向通用 agent 的本地工作台」。
3. 选定 1 个旗舰场景并写成验收脚本（例：**「一句话把今天的待办 + 一笔账 + 一条便签整理好，
   并在任务页能一眼回看每一步」**），用它做接下来所有改动的北极星。

### 第 1 步（2–3 周）：上下文与计费层（P1-2 / P1-3）

- Rust：`stream_options.include_usage`（能力可选）→ 解析 `usage` → `AiEvent::Usage` →
  前端 `ChatTurn.usage` → `TaskRun.usage`（prompt/completion/total/cached）→ 任务页显示。
- provider 配置新增 `contextWindow`、`maxOutputTokens`（可选，留空=不知道）；预算算法改成
  token-aware（先用保守估算 `chars/4` for ASCII, `chars` for CJK，至少保证不超窗口）；
  `max_tokens` 只在配置了时发。
- 流：空闲超时 120–180s（写入 net-policy 单源）；429/5xx 指数退避≤2 次（仅首个 chunk 前）。
- 验收：一个请求能显示「本轮 发送 X tokens / 回复 Y tokens / 累计 Z」；超过预算的请求在发送前被拦下并给出理由。

### 第 2 步（2–4 周）：Loop v2 与可恢复执行（P1-4 / P1-5 / P1-6 / P2-1）

- 轮次上限从 4 提到 12–20（net-policy 单源），并把「预算」与「剩余轮次」一起进 `<agent_status>`；
  到达上限前先「总结 + 给用户选择继续」，不要直接 failed。
- 工具消息协议：能力允许时用 `assistant.tool_calls` + `role:"tool"`；不支持的 provider 保留现有
  合成 user 回退。先在存档 / IO 层统一 `ToolCallRecord { id, name, args, result, source }`，
  让 `buildMessages` 从它投影（不再从 turns 文本反推）。
- 幂等：tool call 带 id；写入前查「本任务已成功执行过的 id」；重复写要可检测。
- 运行状态持久化：`run.status` 增 `queued / awaiting_approval / paused`；尝试把「工具循环的下一轮」
  写成可恢复的 checkpoint（至少存「轮到第几轮 / 待回灌的结果 / 计划步」）。
- 调度统一：cron 不再直接 `ai_chat`，而是创建一个 Task 并调用与聊天相同的 `runTurn`；
  workflow 同理（每一步是一个 Task 或一个 plan step）；`taskQueue` 的容量与持久性重新设计（先队列
  落盘、取走后建 run、失败可重试 1 次 + 用户确认）。

### 第 3 步（3–6 周）：把「通用」变成可兑现的能力

只挑**一个**能显著扩大「可办事范围」的只读能力做深，例如：

- **网页读取工具**（Rust 执行，沿用 net.rs 的 SSRF 限制 / 大小限制 / 超时；结果带来源标签）；
- 或 **本地文件只读 / 指定目录**（用户选根目录、路径规范化、大小上限、按需授权）；
- 或 **MCP 导向**：把 MCP 的配置 / 原生确认 UX 做到「普通人也能接三个常用 server」。

无论选哪个，**验收必须是一条端到端的真实任务**（不是「多了一个工具」），并伴随评估集
（见第 4 步）。别同时上三个。

### 第 4 步（持续）：评估与回归

- 真模型评估：≥20 条任务、2–3 个模型、每模型 n≥5；记录轮次、工具数、token 成本、
  成功率、假完成率。用结果决定是否开自动重试、RAG、多 agent。
- 把「固定场景 + 成本/轮次上限」纳入 CI 的夜间 job（可选、需要 key），不阻塞 PR。
- 对 loop 的关键分支补 reducer 级单测，把 `agentTurn` 覆盖率地板从 60 提上去；
  至少给 ChatDock 的关键交互加一份组件测试（或把 E2E 拆小）。

### 不做什么（未来 60 天）

- 不再加卡片 / 皮肤 / 设置项 / 新占位页；
- 不上向量库 / RAG / 多 agent 编排 —— 评估集还没证明检索是瓶颈；
- 不为了「看起来像通用 agent」而加 shell、任意文件、任意 URL 的工具；
- 不在没有评估基线的条件下开自动重试。

---

## 7. 本次已落地的改进（审计工作树 `audit/agent-review-1220`）

### 7.1 原生工具通道不再同时注入 `@@act` 文字协议（TS）

- **问题**：provider 打开 `supportsTools` 时，请求里既有 15 个工具的 JSON Schema（5,772 字符），
  system 里又有 `actionPrompt()` 的 `@@act` 说明（2,865 字符）。两套协议语义冲突
  （「动作只是提议、用户点照做才生效」vs「工具调用流结束后由本地执行、逐次确认」）。
- **改动**：
  - `src/vue/aiChat.ts`：`buildMessages` 新增第 7 参数 `toolsEnabled = false`；
    为 true 时不再注入 `actionPrompt()`（`sourcePolicy()` / 记忆 / 状态栏 / 引用块照旧）。
  - `src/vue/agentTurn.ts`：在组 `buildMessages` 前计算 `supportsTools`，作为第 7 参数传入。
- **效果**：工具开启的每个请求省约 **2,865 字符**的 system 指令（约 1–2.5k tokens，取决于方言），
  且模型只看到一种工具协议。文字通道（`supportsTools=false`）与所有老调用点行为不变。
- **测试**：`tests/vue/aiChat.test.ts` 新增 1 条、`tests/vue/agentTurn.test.ts` 新增 1 条；
  两文件 106 条全部通过；全量单测由 3273 passing → **3275 passing**（总数 3277）。

### 7.2 OpenRouter / 兼容网关的「流内错误帧」不再被静默吞掉（Rust）

- **问题**：HTTP 200 的 SSE 里，上游可能发 `data: {"error":{...}}`。旧 `parse_sse_data_line`
  只看 `choices`；`choices` 缺省为空 → 返回 None → 这一帧被忽略，接着流结束被当作正常 `stop`，
  用户看到半截回答、任务还结算 done。
- **改动**：
  - `src-tauri/src/ai/sse.rs`：`SseFrame` 增 `error: Option<String>`；`Wire` 增同名可选字段
    （兼容 `{"error":"…"}` 与 `{"error":{"message":"…"}}`）；最长 200 字、折单行、空 message 兜底。
  - `src-tauri/src/ai/openai_compat.rs`：`run_chat` 收到 `frame.error` 即 `return Err(...)`，
    走既有的 `Error → Done{error}` 路径（不把错误当正常完成，也不发假的 Done{tool}）。
  - `src-tauri/src/ai/sse.rs` 新增 1 条单测（对象 / 字符串 / 空 / 换行四个形状）。
- **验证状态（如实说）**：本机 WSL 没有 cargo / Rust 工具链，**Rust 改动没有在本机编译 / 跑测**；
  改法是局部、按现有代码风格写的，仍需 CI（`cargo test`）确认。TS 侧 typecheck 干净、
  全量单测 3275 通过（唯一失败是环境相关，见下）。

### 7.3 本次验证记录

| 命令 | 结果 |
|---|---|
| `npm run typecheck`（改动后） | 通过 |
| `npx vitest run`（改动后，WSL 拷贝） | **3275 passed / 1 failed / 1 skipped（3277）**，33.7s |
| 改动前同一套 | 3273 passed / 1 failed / 1 skipped（3275） |
| CI（GitHub，origin/master 7915194） | success（2026-12-19） |

未跑：Rust 单测、E2E（249 条）、Tauri 构建、桌面探针 —— 本机环境没有 cargo / Chrome / 桌面。

唯一失败（改动前后都失败，与本改动无关）：
`tests/scripts/desktop-probe-spawn-failure.test.ts > 路径存在但不可执行（spawn 同步抛 EFTYPE）→ 同样收成 SPAWN-FAIL，退 2`
—— 在 WSL 拷贝中 `warnIfStale()` 因 tar 复制后 mtime 顺序先触发 `STALE-NOTE`，没有走到 spawn；
该用例为 Windows 上的真实错误形状所写。CI 绿说明原仓库环境下能过。

---

## 8. 关键证据索引

| 主题 | 位置 |
|---|---|
| 定位正本 / 判据状态 | `docs/PRODUCT.md:19-86` |
| 转型定义与第一批切片 | `docs/design/AGENT-APP-PIVOT.md:22-34,126-165` |
| Harness 状态栏 / 核验契约 | `docs/design/AGENT-HARNESS-LOOP.md:25-75,94-125` |
| E1 / E1.1 评估 | `docs/design/AGENT-EVAL.md:26-62,88-130` |
| 布局不变量 | `docs/ARCHITECTURE.md:190-196` |
| 工具清单（15） | `src/vue/toolRegistry.ts:137-313` |
| 工具路由 / 审批 | `src/vue/toolExec.ts:51-75,166-248` |
| 循环 | `src/vue/agentTurn.ts:132-187,348-409,417-580` |
| 运行控制 | `src/vue/agentRun.ts:47-115` |
| 传输 | `src/vue/agentStream.ts:92-133` |
| App 级宿主 | `src/vue/agentForeground.ts:111-562` |
| 队列 | `src/vue/taskQueue.ts:14-16,127-148`；`useTaskQueue.ts:37-100` |
| 任务账本 | `src/vue/tasks.ts:26-61,150-301,1012-1221` |
| 核验 | `src/vue/taskVerify.ts:70-120` |
| 状态栏 | `src/vue/agentStatus.ts:94-125` |
| context / 压缩 / 构建请求 | `src/vue/aiChat.ts:630,665-739,1128-1170` |
| `@@act` 说明 | `src/vue/aiActions.ts:1220-1255` |
| 请求体 | `src-tauri/src/ai/request.rs:22-53` |
| SSE 解析（改动后） | `src-tauri/src/ai/sse.rs:21-126` |
| 流循环 / 超时 / 限流 | `src-tauri/src/ai/openai_compat.rs:35,64-67,251-325` |
| 历史 | `src-tauri/src/ai/history.rs:79-96,117-185,187-236` |
| 密钥 | `src-tauri/src/ai/keys.rs:1-15` |
| net-policy | `net-policy.json:4-17` |
| 覆盖率地板 | `vitest.config.ts:227-463` |
| CI | `.github/workflows/ci.yml`（verify / desktop / release / web） |
| 单测 / E2E / Rust 数 | CHANGELOG 最新段（`CHANGELOG.md:30-40` 等） |

### 复现测量（本次）

```ts
// 在 /root/modulo-audit-test 里的一次性 vitest 用例，未入库
import { toolSpecs, actionPrompt } from '../src/vue/aiActions'
import { buildMessages } from '../src/vue/aiChat'
console.log(toolSpecs().length)                       // 15
console.log(JSON.stringify(toolSpecs()).length)        // 5772
console.log(actionPrompt().length)                     // 2865
buildMessages([{ role: 'user', content: '你好', status: 'done', error: null }], [], () => '')[0].content.length  // 3058
```

---

## 9. 后续落地记录

- **2026-12-20（本审计之后）**：用量计量 v1 已实现 —— `usage` 事件契约、SSE 解析、provider
  `streamUsage` 开关 + `stream_options.include_usage`、`TaskRun.usage` 累计（`calls` / 三数）、
  任务页运行行与任务行展示。设计正本：[USAGE-ACCOUNTING.md](../design/USAGE-ACCOUNTING.md)。
  §4.9 的「是否在用、用了多少」从此有真数据；**仍缺**：按 token 的预算、contextWindow /
  maxOutputTokens、价格与成本上限、token-aware 压缩（原路线图 v2/v3，未做）。
- **2026-12-20**：同一分支的 7.1 / 7.2 两项修复（原生工具通道不再注入 `@@act` 说明；
  SSE 流内错误帧不再被吞）见 §7。
- **2026-12-20**：上下文预算 v2 已实现 —— provider `contextWindow` / `maxOutputTokens`、
  离线 token 估算与 `fitMessagesToWindow` 二分裁剪（配了窗口才启用）、
  超限时不发请求并给出可读报错、Rust 只在配置时发 `max_tokens`。
  正本：[TOKEN-BUDGET.md](../design/TOKEN-BUDGET.md)。仍缺：真实 tokenizer、价格/月预算、
  上下文窗口自动识别（原 v3）。
- **2026-12-20**：本地用量台账 v3 已实现 —— `modulo.usage.v1` 按月分桶累计（prompt /
  completion / total / calls，本地月份，最多 12 个月）、可选月预算（tokens）与超预算**提示**；
  usage 事件同时记入月台账（无任务的调用也计）；设置页实验室 / 任务页显示本月累计。
  正本：[USAGE-LEDGER.md](../design/USAGE-LEDGER.md)。仍缺：价格 / 费用上限、真实 tokenizer。
- **2026-12-20**：Loop v2 第 1 刀已实现 —— 轮次上限 4 → 12（net-policy 单源）；剩余 ≤2 轮时
  状态栏提示收尾；到限后先发一次**不带工具**的收尾总结请求，再按 failed 收尾并提示
  「继续任务」（不写核验、不自动补轮、不冒充完成）。正本：[LOOP-V2.md](../design/LOOP-V2.md)。
  仍未做：标准工具消息协议、幂等键、run 状态持久化、调度统一。
- **2026-12-20**：Loop v2 第 2 刀（小）—— `TaskRun.rounds` 把「最后请求的轮次号」落账
  （读档清洗 / 只增不减 / 任务页显示「最后请求：第 N 轮」）；是运行状态持久化的地基，
  仍不是完整 checkpoint。见 [LOOP-V2.md](../design/LOOP-V2.md) 第 2 刀。
- **2026-12-21**：Loop v2 第 3 刀 —— 工具调用幂等键（`round:id`）：
  `TaskRun.executedCalls`（环形 120 条）、`hasExecutedToolCall` / `markToolCallExecuted`；
  `agentTurn` 同流 `done{tool}` 只交棒一次，命中已成功幂等键不再 `runStep`、回灌「幂等跳过」。
  见 [LOOP-V2.md](../design/LOOP-V2.md) 第 3 刀。仍待：标准工具消息协议、完整 checkpoint、
  调度统一、跨 run 幂等。
- **2026-12-21**：Loop v2 第 4 刀 —— 调度统一第一小步：cron 每次执行都落一条任务账本
  （`CronOptions.tasks`；start / usage / attachRun / settle；无 provider 也记 failed）。
  仍走直连 ai_chat（无工具循环、不进队列）；workflow 未并入。
  见 [LOOP-V2.md](../design/LOOP-V2.md) 第 4 刀。
- **2026-12-21**：Loop v2 第 5 刀 —— 调度统一第 2 小步：cron / workflow 注入 `runAgent` 后走
  **后台 agentForeground 宿主**（独立 turns / busy / providerId / 会话）+ `createScheduledRunner`
  串行队列（FIFO，后台并发度 1）；不再直连 ai_chat。**后台暂不放工具**（审批未路由）；
  未 E2E。见 [SCHEDULED-AGENT.md](../design/SCHEDULED-AGENT.md)。
- **2026-12-21**：Loop v2 第 6 刀 —— 后台宿主**启用工具**；`denyBackgroundApprovals` 把后台
  写工具的挂起审批按拒绝收尾（只读工具照常；文案仍是用户拒绝说法）。审批仍未推给 UI；
  未 E2E。见 [SCHEDULED-AGENT.md](../design/SCHEDULED-AGENT.md)。
- **2026-12-21**：修掉长期挂着的 WSL 红用例 —— `desktop-probe-spawn-failure` 的 EFTYPE
  用例只在 Windows 成立，改为 `skipIf(!win32)`（POSIX execvp 会把无 shebang 文本交给 sh）。
  WSL 全量 3337 通过 / 0 失败 / 2 跳过；Windows 照旧跑这条。
- **2026-12-21**：Loop v2 第 7 刀 —— 后台审批推给 UI：`pendingScheduledApprovals` +
  App `provide('scheduledApprovals')` + 任务页「后台运行等你同意」（允许 / 拒绝 →
  `scheduledHost.resolveApproval`）；删掉 auto-deny。仍只有任务页可见、无 badge、无超时。
- **2026-12-21**：Loop v2 第 8 刀 —— 侧栏 / 侧坞的审批角标把后台待审批也算进去
  （`approvalBadgeCount = 前台 approvalCount + scheduledApprovals.length`）；title 指明去任务页。
- **2026-12-21**：Loop v2 第 9 刀 —— 前后台并发第一刀：`createScheduledRunner(host,
  { waitUntilIdle })`，后台 job **起跑前**先等前台 busy=false（前台优先）；不抢占、无超时。
- **2026-12-21**：Loop v2 第 10 刀 —— **workflow 整条 = 一条 task**：`TasksApi.startShell` +
  `run(..., { taskId })` → `armResume` → `reopen` 每步一条 run；goal = `工作流：<name>`。
- **2026-12-21**：Loop v2 第 11 刀 —— workflow 每步 run 加 `label`（`第 N 步 · prompt`）：
  `labelLastRun` / `TasksApi.labelRun` / TaskPanel `data-run-label`。
- **2026-12-21**：Loop v2 第 12 刀 —— 后台审批等待超时：5 分钟没人点 → `flushApprovals`
  按拒绝收尾 + notice；按时 resolve 清 timer。前台审批无超时。
- **2026-12-21**：Loop v2 第 13 刀 —— 标准工具消息协议：TS `applyNativeToolProtocol`
  → `assistant(tool_calls)` + `role:'tool'`；Rust `Msg` 可选 `tool_calls` / `tool_call_id`
  （skip 序列化）+ history_view 投影。只投最近一轮；Rust 未全量编译（mini-crate 验过 protocol/request）。
- **2026-12-21**：Loop v2 第 14 刀 —— 完整 checkpoint（一）：`TaskRun.checkpoint` 存
  `{ round, pending, at }`；runToolPhase 续轮前 save、请求受理 / settle 时 clear、
  `settleStaleTask` 保留；resumePrompt / TaskPanel 显示。**尚未自动从 checkpoint 恢复执行**。
- **2026-12-21**：Loop v2 第 15 刀 —— 续任务恢复：`checkpointRestoreText` + streamTurn 在
  round 1 / user 时把 `runs[-2].checkpoint.pending` 串进首条 user 文本；仍是提示文本不是
  tool_calls 回放；跨 run 幂等未做。
- **2026-12-21**：Loop v2 第 16 刀 —— 跨 run 幂等继承：`inheritExecutedCalls` +
  `inheritExecuted`，恢复时把上一 run 的 executedCalls 并进新 run；只挡同 (round,id) 重放，
  语义级去重仍未做。
- **2026-12-21**：Loop v2 第 17 刀 —— 语义级幂等：`toolCallSigKey`（同名同参数 canonical hash）
  + `markToolSignature`；只在恢复继承来的 `inheritedSigs` 里判定（同 run 重复调用照常执行，
  否则 eval round-limit 红）。只对上一 run。
- **2026-12-21**：Loop v2 第 18 刀 —— 标准工具消息协议补齐全部工具轮：`applyNativeToolProtocol`
  改用 kept ↔ done turns 下标对齐，把 kept 里每条合成 `（工具结果）` user 都投成
  assistant(tool_calls) + `role:"tool"`；找不到对应轮原样保留。刷新回填的 turns 无 tools，
  仍是老形状。
- **2026-12-21**：Loop 后续（P1-3 尾巴）—— 流式空闲读超时：`net-policy.json` 加
  `aiStreamIdleMs: 120000` → `net_policy::ai_stream_idle()` → run_chat 每次 `resp.chunk()`
  用 `tokio::time::timeout` 包住（整场不设总超时）。429/5xx 退避重试仍未做。
- **2026-12-21**：Loop 后续（P1-3 最后一条）—— 429 / 5xx 退避重试：单源加 `aiRetryBaseMs: 500`
  / `aiRetryMax: 2`，`protocol::should_retry_status` / `retry_delay_ms`，run_chat 在读流前重试
  最多 2 次；读流中 / 传输层 Err 不重试。协议单测走 mini-crate（35 passed）。
- **2026-12-21**：审计 P2-8 —— `ToolCallAccumulator` 槽位封顶 `MAX_TOOL_CALL_SLOTS = 32`：
  超出 index 丢弃 + overflow，finish 整批拒收（协议 Error）；arguments 字节上限仍未做。
- **2026-12-21**：审计 P2-8 收口 —— 单个工具 arguments 分片累计封顶 64 KiB
  （`MAX_TOOL_ARGS_BYTES`），超限 args_overflow → finish 整批拒收。
- **2026-12-21**：审计 P2-2 —— 历史账本上限（200 对话 / 每对话 500 条 / 32 MiB 文件）+
  `trim_doc` 读 & 写前各夹一次；`parse_history` 坏一条只丢那一条；坏档改名
  `history.corrupt-<ts>.json` 留档后按空历史继续。history 新单测需 CI cargo 跑。
- **2026-12-21**：审计 P2-5（一）—— 覆盖率地板按实测抬高：`agentTurn` 60→90、
  `agentForeground` 77→79、`agentLane` 81→83；组件测试 / E2E 拆分仍缺。
- **2026-12-21**：审计 P2-6（一）—— Dependabot（npm / cargo / actions）+ CodeQL（JS/TS）+
  ci.yml 的 `npm audit --omit=dev --audit-level=high` 门禁（本地 exit 0）。全量 npm audit 的
  5 条 dev 依赖漏洞、cargo audit、SBOM、desktop 路径过滤仍缺。
- **2026-12-21**：审计 P2-3 / P2-4（一）—— 新增 `docs/STATUS.md`（现状 / 边界 / 验证一页）；
  README / PRODUCT / ARCHITECTURE 定位口径校正并指向 STATUS；PRODUCT §1.2 旧状态表标已过期
  （未重写）。顺带把 ARCHITECTURE 两处旧 facts 行重写为实测数字，`docs:check` 恢复绿。
- **2026-12-21**：审计 P2-6（二）—— `npm audit fix` 清掉 dev 依赖 5 条（vite→8.4.5、
  puppeteer-core→25.19、chromium-bidi、ws、zod），`npm audit` 归零；CI 门禁扩到全量
  `npm audit --audit-level=high`。E2E 本机未跑（CI 跑）；cargo audit / SBOM 仍缺。
- **2026-12-22**：审计 P2-6（三）—— 新增 SBOM 生成（`scripts/sbom.mjs` → CycloneDX 1.5，812 组件，
  CI artifact）；OSV 扫 Cargo.lock 发现 **21 个 Rust 包有公告**、`cargo update` 无解 →
  **cargo audit 门禁暂未接**，需单独升 Tauri/gtk/rustls/zip 依赖链。
- **2026-12-22**：审计 P2-6（四）—— `cargo update`（255 包，crates 665→636）后公告 21 → 4 个包
  （9 条：zip 2.6.1 的 6 条 + zbus_names/zvariant* 3 条 unmaintained）；9 条进
  `src-tauri/.cargo/audit.toml` ignore；本机 cargo-audit 0.23 带 ignore exit 0；CI 新增 audit job
  （job 4→5），SBOM 784 组件。未跑 cargo test/build / E2E。
- **2026-12-22**：审计 P2-6（五）—— `sherpa-onnx` 1.13.8 → 2.0.4（sys 2.0.4 依赖 zip ^9）→
  zip 2.6.1 → 9.10.0，6 条 zip RUSTSEC 消失；lock 620 crates / SBOM 767 组件；audit.toml 只剩
  3 条 unmaintained；ci.yml 的预编译库版本+sha256 同步到 2.0.4。本机未编译，等 CI Windows 验证。
- **2026-12-22**：审计 P2-6（六）—— 首跑 CI：audit ✅、CodeQL ✅；verify 红在协调板门禁
  （新分支 COORD_BASE=0）→ 提交信息加 `no-coord-gate: …`；desktop 红在 clippy 7 条（rustls
  deprecated ×4 / sort_by / too_many_arguments / collapsible_str_replace）→ 已修。sherpa 2.0.4
  依赖编译已通过（clippy 阶段）。
- **2026-12-22**：审计 P2-6（七）—— CI 二跑：audit/clippy/coord-gate ✅；`cargo test` 红 1 条
  （`parse_history("{\"x\":1}")` 被 serde default 吞成 Some）→ 先校验 conversations 数组再去解析；
  E2E 红 3 条（Loop v2 后旧断言：user 计数 / messages[0] 当提示词 / 工具结果 role）→ 按标准工具
  消息协议改断言。等 CI 三跑。
- **2026-12-22**：审计 P2-6（八）—— CI 三跑：audit/clippy/cargo test（280）/ E2E（249）✅；
  verify 只剩 docs-check 的 Rust 单测数 276→**280**；desktop 被 Tauri CLI 版本配对检查拦下 →
  npm 升 @tauri-apps/api 2.13.0 / plugin-updater 2.14.1 / plugin-notification 2.8.1 /
  cli 2.13.1（与 cargo update 后的 Rust crate minor 对齐）。npm audit 0、typecheck/build/docs-check ✅。
