# 通用 agent 应用转型（2026-11-30 立项，v1）

> 用户决策（2026-11-30）：「把本项目朝**通用 agent 应用**转型」。
> 前身 `F-15-AGENT-UI.md`（2026-11-12「从工作台变成 agent 应用：对话是主轴，版面是产物」）
> 已把信息架构改成 agent 形态；本文件把它升成**项目级转型**，只回答三件事：
> 通用 agent 应用对 Modulo 意味着什么、不做什么、第一刀切在哪。
> 输入：architect 影响面测绘（2026-11-30，只读，基线 `origin/master 0d25f14`）。

## 〇、不做什么（防止做着做着变成另一个产品）

1. **不删工作台与版面。** 79 种卡片变体 + 布局引擎 + 本地优先是唯一护城河；版面是
   agent 的**产物面板**，不是要藏起来的历史包袱。
2. **不照抄 ChatGPT 的功能清单。** 只借范式（对话主轴 / 工具时间线 / 产物栏），
   不做功能对齐竞赛。
3. **不改「动作要用户点头」铁律**（`F-13-AI-ACTIONS.md` 定）：AI 永不直接写盘。
4. **不让 UI 层持通用执行器**（2026-11-29 决策）：`src/vue/**` 里不得出现文件系统、
   子进程、任意 URL 请求、shell 插件。现有 `runToolPhase` 在组件里直接执行工具，
   这是**要迁走的债**，不是要扩大的能力。
5. **不做点了没反应的假入口。** 工具没有真通道、任务没有数据源，就不上页面。
6. **不在审批闸门（C2）合入前接任何本机文件 / 命令 / 外网工具。**

## 一、什么叫「通用 agent 应用」（可验收定义）

四条判据，缺一条不算：

1. **目标进、计划出**：给一个目标，agent 能给出可执行的步骤，而不只是回一段话。
2. **工具面可扩展**：能调用**注册表里声明过**的工具（内置动作 / MCP / 未来节点），
   而不是只有编译期写死的那几个。
3. **执行可追溯**：每次工具调用都有记录（工具、参数、结果、成败、耗时），
   任务能回看整条链。
4. **权限可分级**：默认允许 / 每次确认 / 禁止；**写入与外部访问默认每次确认**。

> 口径：本文件说的「通用 agent 应用」= 上面四条，**不是**「能操作整台电脑」。
> 后者要单独裁决执行边界与授权模型（见 §六）。

## 二、现状清点（2026-11-30，architect 测绘）

### 2.1 已经能跑（不是壳）

| 零件 | 证据 | 边界 |
|---|---|---|
| 对话主轴 + 产物右栏 | `src/App.vue`（默认 `chat`）、`ArtifactPanel.vue` | 右栏只是版面视图，不是产物库 |
| 流式事件契约 | `src-tauri/src/ai/events.rs`、`src/vue/aiChat.ts` | 每条流有且只有一条 `done` |
| 原生 tool-calling | `src-tauri/src/ai/{request,tools,openai_compat}.rs` | `supportsTools` 默认 false |
| 工具循环 / 停止 / 结果回喂 | `ChatDock.vue`、`aiActions.ts` | 最多 4 轮（`net-policy.json`） |
| 内置动作面 13 个 | `aiActions.ts` | 无删除/覆盖类 |
| `@@act` 确认与时间线 | `ChatDock.vue`、`ChatTimeline.vue` | 提议 → 照做 → 结果 |
| MCP 配置 / 确认 / 调用 | `src-tauri/src/ai/mcp/`、`useMcpExecution.ts`、`mcpTools.ts` | 默认关；按 server 一次确认 |
| AI 记忆 | `aiMemory.ts`、`aiChat.ts` | 40 条 / 800 字预算 |
| 资料 / 技能 | `knowledge.ts`、`skills.ts` | 技能只是提示词模板，不是可执行插件 |
| 定时任务 | `cron.ts`、`useCron.ts` | 仅桌面；运行不带工具 |
| 工作流 | `workflow.ts`、`useWorkflow.ts` | 固定提示词链，无工具 |
| 会话历史 | `src-tauri/src/ai/history.rs` | Rust 单写；无条数/体积上限 |
| 织布机 / nexusloom | `src-tauri/src/loom.rs`、`NEXUSLOOM-SIDECAR.md` | 可选组件；六个 MCP 工具 |
| 扩展卡权限 / 沙箱 | `packages/engine/src/extcard.ts` | 权限先例，不是 agent 工具 |

### 2.2 只有骨架 / 占位

任务页、Agent 页、插件·技能·MCP 页、文档生成页均为诚实占位；MCP 的 env / 钥匙串 /
翻页 / 服务主动请求未做；织布机交付面板 β2 暂缓；**权限层**只有
`data-chat-perm` 这种上下文提示，不是审批模型；**无任务对象、无工具注册表、
无产物库、无审批审计**。

### 2.3 真差距

| 能力 | 现状 | 真差距 | 落点 |
|---|---|---|---|
| 通用工具面 | 13 内置动作 + 已确认 MCP server 的工具 | 无能力分类、风险分级、按工具授权 | 新增工具注册表；MCP 仍走 Rust |
| 任务与计划 | 无任务对象（cron=调度、workflow=模板、todo=个人清单） | 没有 goal/status/plan/run 关系 | 新增 `modulo.tasks.v1` |
| 长任务与续跑 | 取消只作用于当前请求 | 无 checkpoint / 重放 / 重启恢复 | 任务 `runs[]`（v1 只记状态） |
| 产物与追溯 | 右栏是版面视图；工具结果只在内存 | 无 artifact 模型、无 tool trace | 任务 `artifacts[]` / `runs[].toolTrace[]` |
| 权限与审批 | `@@act` 点头；原生工具自动；MCP 按 server | 无 per-call、无分级、无审计 | 注册表 risk/approval + 唯一执行路由 |
| 多任务并发 | 同时只跑一轮；Rust 全局信号量 2 | 无队列 / 优先级 / 跨任务取消 | 任务状态 + App 级协调器 |
| 记忆与上下文 | 历史 12 条、记忆 40 条 | 无 token 计数、无压缩、无检索 | `aiChat.buildMessages` / 检索 |
| 模型与工具路由 | provider 由 UI 选；`supportsTools` 布尔 | 无能力表、无按任务路由、无成本上限 | `aiSettings` / 注册表 / 路由器 |

### 2.4 🔴 必须先裁掉的冲突：两条信任模型在打架

- `@@act`：模型只在正文写提议，用户点「照做」才执行 —— 与 `F-13` 的「每一步都要点头」一致。
- **原生 tool-calling**：流收到 `done{reason:'tool'}` 后直接执行 —— **C2（2026-12-01）
  已收口**：写与外部工具逐次审批，拒绝不执行。
- **MCP**：原按 `server_id` 记住一次确认、之后自动调用，不校验工具清单、不绑命令指纹。
  **F-17 A′/A/B（2026-12-04 / 12-08）已补**：确认绑 command+args 指纹、只放行最近一次
  `tools/list` 广告过的工具、`tools/call` 每次弹 Windows 原生确认。**仍缺**：
  `mcp_list_tools` 仍会在应用内确认后起进程列清单（无原生确认）；子进程继承父进程环境、
  无 OS 级沙箱。

结论（2026-11-30 时点的判断）：这不是小 bug，是两份正本之间的冲突。**第一里程碑（C2）
就是把它收口** —— 否则「通用工具」只是把一条无审批的写路径放大。C2 与 F-17 A/B 之后，
**MCP 的写调用已有应用内逐次审批 + Rust allowlist + 原生确认**；但「所有外部进程启动都
经原生确认」仍不成立（见 F-17 §9.4）。

## 三、三个结构裁决

### 3.1 任务层：新建 `modulo.tasks.v1`，不塞进 `ai/history`

理由：`ai/history` 是 Rust 单写的 transcript（`{id,title,updatedAt,messages}`），
没有状态、计划、审批、产物；清空会话历史是产品语义（`ai_history_clear`），
任务不能被一起清掉；任务未来要被 cron / workflow / 节点引用，塞进会话会把
产品语义绑死在聊天存储上。仓里已有稳定模式（一份 JSON 文档 + 纯函数层 + `useX` 胶水
+ `DATA_KEYS` 登记），任务照这个模式最省。

| 概念 | 存储 | 所有者 | 语义 |
|---|---|---|---|
| Conversation | `ai/history.json` | Rust 单写 | 消息 transcript，只回答「说过什么」 |
| **Task** | `modulo.tasks.v1`（新） | v1 UI；未来可迁节点 | 一次委托：目标、状态、来源、审批、产物引用 |
| **Run** | `task.runs[]`（新） | 同 Task | 一次执行尝试：`conversationId`、状态、起止、错误 |
| Cron task | `modulo.cron.v1` | UI 胶水 | 触发器 / 调度，不是任务实例 |
| Workflow flow | `modulo.workflow.v1` | UI 胶水 | 可复用提示词模板，不是任务实例 |
| Todo | `modulo.carddata.v1` | 用户 | 个人待办清单，不是 agent 任务 |

基数：**1 条任务 = 1 个主会话；`runs[]` 允许 1:N 次尝试**。允许「聊天但不算任务」，
也允许任务在第一条消息前就存在；链接方向只从 Task → Conversation，**不改 history schema**。

状态机（纯函数、事件驱动，模型输出不能直接写状态）：

```
draft → running → (awaiting_approval → running)* → done
                    ↘ failed
                    ↘ cancelled
```

schema 预留 `owner` / `revision` / `externalRunId`：一旦节点执行，任务状态必须
节点权威或双向同步，不能让「界面说跑着、节点说没跑」。

### 3.2 执行归属：三层，UI 只协调与审批

1. **协调 / UI 层**：工具注册表元数据、参数校验、审批 UI、任务与运行状态。
   **禁止**出现 `fs`、`child_process`、任意 `fetch`、shell、`@tauri-apps/plugin-shell`。
2. **产品数据能力层**：版面 / 卡片 / 记忆 / 资料 / 技能的写入。它们目前**必须留在 TS**
   （布局引擎、撤销栈、内容历史都在 TS），约束是：**只允许 `toolExec.ts` 一个入口**
   调这些写入口，且必须先过审批。
3. **外部 / 通用能力层**：现有 MCP stdio 客户端是唯一通用执行器，UI 只发 `mcp_call`；
   未来的 MAOP / nexusloom 节点也放在这一层后面。**不为文件 / 命令 / 网页再造
   第二套 Vue 侧执行通道。**

安全红线（五条）：

1. **本机文件写**：绝不在 `src/vue/**` 里做；若做，只能由 Rust / 节点执行，
   且要用户选定根目录、规范化路径、拒符号链接穿越、原子写、大小上限。
2. **命令执行**：绝不在 UI 层拼 shell 字符串；只允许 argv 数组、固定 cwd、超时、
   输出上限、环境变量白名单。当前 MCP 子进程继承父进程环境，接任意 server 前要先补。
3. **外网访问**：不在 Vue 里发任意 URL；复用 `src-tauri/src/net.rs` 的 https-only、
   私网拒绝、不跟重定向、1 MiB 上限；即使走 Rust，任意 URL 仍有 SSRF 面，
   必须按目的地授权，不能把模型给的 URL 直接打。
4. **MCP 授权**：接通用工具前必须补工具级 allowlist、命令/参数指纹绑定、
   按次或按会话授权、审计记录。
5. **密钥**：不得进入 prompt、tool args、MCP 子进程环境或明文历史；
   `ai/history.json` 目前无加密无上限，接通用工具前要有保留策略。

### 3.3 `@@act` 与通用工具：同一张注册表，两种传输

**决定：同一套注册表，两种传输，不保留两套工具。** 现有 `actionFromObject` 已经是
唯一校验闸门，这一点保持；要统一的是**元数据**，不是校验。

注册表每条：`{id, wireName, actionType?, description, parameters, source, executor, risk, approval}`。

迁移路径：

1. 新增注册表：内置 13 条；MCP 动态条目 `source:'mcp'`、`risk:'unknown'`、`approval:'always'`。
2. `toolSpecs()` / `toolNameOf()` / `actionFromToolCall()` / `toolLabel()` 全部改成
   注册表投影；**wire 名称、顺序、描述、schema 逐字不变**。
3. `routeToolCall` 用注册表路由；`executor` 明确 `local` / `mcp` / 未来 `node`。
4. 新增唯一执行路由器：`@@act` 的「照做」与原生 tool-calling 都走它；
   组件里不再直接调 `applyAction` / `mcpExec.callTool`。

## 四、第一切片（一个里程碑，三笔串行，全部不新增执行通道）

### C1 工具注册表（只读元数据，零行为变化）

- 改动面：新增 `toolRegistry.ts`；`aiActions.ts` 的 `TOOL_NAME_OF` / `TOOL_DESC_OF` /
  `toolSpecs` 改为注册表投影（保留导出名）；`aiChat.ts` 的 `TOOL_LABELS` 由注册表派生
  或加 parity 测试；`mcpTools.ts` 补 `source/risk/approval`；设置页加只读展示区。
- 验收：① `toolSpecs()` 名称顺序 / 描述 / 参数与基线**逐字一致**，E2E 零改动通过；
  ② 13 个动作全有且仅有一条注册表项，无孤儿 wire 名；③ 风险分类穷尽
  （`context.read` = read，其余内置 = write，MCP = unknown）；④ 只读展示、
  没有点了不生效的开关；⑤ 零新增 `invoke`、零执行路径变化。
- 不做：不加新工具、不改 `@@act` 文案、不启用/停用工具、不把校验器搬出 `aiActions.ts`、
  不重命名 wire 名。

### C2 审批闸门（只收紧）

- 改动面：新增唯一执行路由 `toolExec.ts`；`ChatDock.vue` 的 `runToolPhase` 与 `runActs`
  改走它；`ChatTimeline.vue` 工具行加「待确认 / 允许 / 拒绝」；`aiChat.ts` 的 `ToolStep`
  加审批态；`aiActions.ts` / 注册表提供 risk/approval 查询。
- 验收：① 原生工具调写工具 → 时间线显示「待确认」、存储无变化；允许只执行一次并写入；
  拒绝记 `ToolEnd{ok:false}` 并回喂；② 只读工具按策略自动执行；③ MCP 工具即使 server
  已确认也逐次允许，拒绝前不 spawn；④ `@@act` 的「照做」仍是一次点头执行整批；
  ⑤ 等待审批时取消不执行；⑥ 源码守卫：组件里不再直接出现 `applyAction(` / `mcpExec.callTool(`；
  ⑦ E2E 证明「未允许不写 / 允许后写 / 拒绝不写」三条。
- 不做：不加新工具、不做「永久允许」、不改 MCP 配置语义、不做任务调度、
  **不宣称 UI 审批是安全边界**（要安全边界必须 Rust 策略）。

### C3 任务账本 + 任务真实页

- 改动面：新增 `tasks.ts`（纯函数）+ `useTasks.ts`（storage 胶水）；
  `TASKS_DOC_KEY` 登记进 `DATA_KEYS`；`App.vue` 创建并 `provide`；`pages.ts` 把 `tasks`
  加进真实页；新增 `TaskPage.vue` + `TaskPanel.vue`；`ChatDock.vue` 在首条消息创建任务、
  `ai_chat` 返回后回填 `conversationId`、`done/error/stop` 更新状态。
- 验收：① 任务页不是占位页、空态如实；② 一条消息只建一条任务，工具续轮不重复创建；
  ③ 状态机由显式事件驱动、刷新不变、模型输出不能改状态；④「查看会话」=
  `dispatch('view.chat')` → `await nextTick()` → `sessions.load(convId)`（与定时页同一顺序），
  会话已删时如实说；⑤ 文档进 `DATA_KEYS`、坏档逐条丢弃、有上限、默认不进备份/同步；
  ⑥ 任务页零 `invoke`、零计时器；`view.edit` 在任务页灰显；⑦ 不把待办卡迁进来。
- 不做：不迁 cron / workflow、不做队列/调度/恢复、不做计划编辑器、不做审批收件箱、
  不新增 IPC、不改 `ai/history`。

### F-16 动作计划（已实现，2026-12-03）—— 判据①的落地

- **规格**：`docs/design/F-16-PLAN.md`（A(a)+B(a)）。用户拍板「按你推荐的来」。
- **形态**：独立的 `@@plan` 文本行（**零 wire、零注册表改动**，覆盖全部 provider）；
  每一步就是一个动作，**过 `actionFromObject` 同一道校验闸门**；一步对不上整份不执行。
- **落点**：用户点「照做」时先采纳进 `runs[].plan`（再执行）、逐步写回状态
  （proposed/done/failed/skipped）；首败即停，后续步骤 skipped；任务页只读回看。
- **不放松**：等点头期间不落盘；模型不得自主续跑（要改计划就重新提议、重新点头）；
  原生 tool-calling 那条路仍逐次确认（C2 闸门不动）。
- **附带**：C4 执行链补富字段（来源 / 风险 / 审批策略 / 实际审批结果 / 失败原因），
  旧档 `{name,argsHint,ok,ms}` 原样兼容。

**C2 合入前，不接任何本机文件 / 命令 / 外网工具。** 三笔都改 `ChatDock.vue`，
**串行做，不并行**。

## 五、对现有占位页的语义冲击

| 页面 | 现状 | 转型后语义 | 动作 |
|---|---|---|---|
| 任务 `tasks` | 占位（文案指向「今日待办」） | **agent 任务主线** | 解冻，C3 变真实页；不迁 todo |
| Agent `agent` | 占位（「形态还没定」） | agent 定义 / 工具 / 权限或运行台 | 冻结到任务 + 注册表 + 权限落地 |
| 插件·技能·MCP `plugins` | 占位（MCP 真身在设置） | 应是「能力」：技能=提示词、MCP=工具、loom=节点 | 冻结命名，不把三类混成市场 |
| 文档生成 `docs` | 占位（真链路是 loom MCP） | 产物生产者 / 节点 | 冻结，等 artifact 模型 |
| 会议速记 `minutes` | 冻结产品线 | 不变 | 冻结 |
| 远程 `remote` | 占位（未立项） | 未来的远程节点 / 控制面 | 冻结，没有协议前不重定义 |
| 通知 `notify` | 占位（无历史数据源） | 未来的审批收件箱 | 冻结，等审批事件模型 |
| 用户 `user` | 本地模式 | 不变 | 冻结 |
| 定时 `cron` | 真实页 | 从「定时 AI」变成「任务触发器」 | 保留；本里程碑不迁 |
| 知识库 `knowledge` | 真实页 | 上下文来源 | 保留 |

## 六、待裁决（三件，需用户拍板；本文件先按括号里的默认执行）

1. **「执行工具」的范围**：只指通用 OS / 网络 / 进程能力，还是也包括版面、记忆这些
   产品数据写入？（**原默认按前者**：产品数据写入留在 TS，但收敛到 `toolExec` 单入口 +
   审批。**2026-12-22 用户裁决：开始推进产品数据写入下沉 Rust** —— F-36 先以 AI 记忆域
   作首个垂直切片（`modulo.memory.v1` 的 add / edit / remove / replace 由 Rust 命令校验
   并原子落盘，前端异步镜像；见 `ARCHITECTURE.md` §12.182）；**F-37（2026-12-24）** 续做
   资料域 + 技能域（`modulo.knowledge.v1` / `modulo.skills.v1` 的 add / edit / remove / clear /
   replace 下沉 Rust，见 §12.183）；**F-38（2026-12-25）** 续做 MCP 配置域
   （`modulo.mcp.v1` 的 add / update / remove / toggle / gate 下沉 Rust，见 §12.184）；
   **F-41（2026-12-25）** 续做 AI 设置域（`ai-settings.v1` 的 provider / autoCorrect / 预算下沉
   Rust `ai_settings_save`，见 §12.187）；**F-42（2026-12-26）** 续做串行任务队列（`modulo.taskqueue.v1`
   的 enqueue / remove / takeNext 下沉 Rust，见 §12.188）；**F-44（2026-12-27）** 续做提醒域
   （`modulo.reminders.v1` 设置 + 当日已提醒集合下沉 Rust `reminders_save`，见 §12.190）；
   **F-45（2026-12-28）** 续做工作流域（`modulo.workflow.v1` flows + runs 下沉 Rust
   `workflow_save`，见 §12.191）；**F-48（2026-12-28）** 续做定时任务域（`modulo.cron.v1`
   tasks + runs + day/fired/missed 整份下沉 Rust `cron_save`，见 §12.194）；**F-52（2026-12-29）**
   续做外观域（`modulo.appearance.v1` skin / mode / accent 下沉 Rust `appearance_save`，见 §12.198）；
   **F-53（2026-12-30）** 续做任务账本域（`modulo.tasks.v1` 整份任务数组下沉 Rust `tasks_save`，见 §12.199）；
   **F-54（2026-12-30）** 续做壳偏好域（`modulo.shell.v1` hideOnClose + 键位下沉 Rust `shell_prefs_save`，见 §12.200）；
   **F-56（2026-12-31）** 续做方案册域（`modulo.schemes.v1` 整份方案册信封下沉 Rust `schemes_save`，见 §12.202）；
   **F-57（2026-12-31）** 续做版面域（`modulo.layout.v1` 整份版面信封下沉 Rust `layout_save`，见 §12.203）；
   卡片等其余域仍在 TS（F-56 / F-57 只下沉方案册 / 版面信封落盘；深清洗与操作语义仍在 TS），属独立迁移，
   不改变审批语义，也不宣称判据④成立。）
2. **本机文件 / 命令 / 网页工具**：做不做、由谁执行（MCP server / 新 Rust 网关 / 节点）、
   根目录与白名单怎么授权。（**默认不做**，等 C2 与边界裁决。）
3. **审批粒度**：逐次 / 按工具会话级 / 按 server 级？（**默认逐次**适用于写与外部，
   只读自动；MCP 逐工具都点一次 UX 很重，后续可放宽到会话级。）
4. **MAOP 契约**：本仓只有 `ARCHITECTURE.md` 一处提及，传输、鉴权、工具描述、结果形状、
   取消、长任务恢复全未知 —— **没有契约不写实现**，任务 schema 先预留字段。

## 七、验收与不验收

- **本文件验收** = 三件：决策可追溯（`docs/ARCHITECTURE.md` §12.115）、
  第一切片判据写死（§四）、待裁决项列清（§六）。
- **不验收**：四条判据（`PRODUCT.md` §1.2）全齐之前，**不宣称「通用 agent 应用已落地」**；
  尤其审批闸门与执行策略未闭环前，不许把任务主线当成「通用 agent」的证明 ——
  那只是把一条未审批的写路径包装成了任务。
