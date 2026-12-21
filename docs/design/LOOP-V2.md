# Loop v2 · 第 1 刀：轮次预算 12 + 到限收尾总结（2026-12-20）

> 状态：**已实现**。上游：`docs/reviews/2026-12-20-project-audit.md` §7 第 2 步（P1-4 / P1-5 / P1-6 / P2-1）。
> 这一刀只动「轮次预算与到限交接」；标准工具消息协议、幂等键、运行状态持久化、调度统一
> 仍是后续刀（见 §四）。

## 一、改了什么

1. **轮次上限 4 → 12**（单源 `net-policy.json` 的 `limits.mcpMaxRounds`，生成
   `packages/engine/src/netPolicy.generated.ts` 的 `MCP_MAX_ROUNDS`；`agentTurn` 的
   `MAX_TOOL_ROUNDS` 仍只读生成物）。说明文字同步改写（2026-12-20 Loop v2）。
2. **到限前提示**：`buildAgentStatus` 在「剩余工具轮次 ≤ 2」时加一行：
   「轮次提示：工具轮次即将用尽 —— 不要再开新的工具调用；先用文字总结已完成 / 未完成 /
   建议的下一步（用户可以点「继续任务」接着做）。」
   （早于此刻不出现；`剩余工具轮次` 的语义仍是 `max(0, maxRounds - round + 1)`。）
3. **到限后：一次不带工具的收尾总结，不再直接掐死**
   - `runToolPhase` 在 `round >= MAX_TOOL_ROUNDS`（且这一轮工具已执行完）时，不再
     `finishToolPhase('failed')`，而是 `await streamTurn(WRAP_UP_PROMPT, ..., round + 1,
     'auto', pinnedTaskId ?? turnTaskId, true)`；
   - `WRAP_UP_PROMPT` 明确要求**不再调用工具**，用中文总结：① 已完成并留下的结果 / 产物；
     ② 尚未完成或未验证的事项；③ 建议的下一步；
   - `streamTurn` 新增第 8 参数 `wrapUp = false`：`toolsOn = supportsTools && !wrapUp`，
     收尾请求**不发 `tools`、不 prepareTools、不计工具轮**（`round` 记 MAX+1，状态栏剩余 0）；
     `buildMessages` 的 `toolsEnabled` 仍按 `supportsTools`（不注入 `@@act` 说明）；
   - 若收尾请求仍意外给出 `done{tool}` → 不再起工具阶段，直接 `finishToolPhase('failed')`
     （防无限套娃）；
   - 收尾的 `done{reason:'stop'}`：**不走 completion 核验 / 不写 verification / 不自动补轮**，
     直接 `failed = true` → `settleTask('failed')`，notice 写明
     「工具轮次已用到上限（12 轮），已让模型总结现状 —— 做过的都留在账本里；到任务页点
     「继续任务」或再发一句可以接着做」；
   - `failed` 会让 `taskQueue.pause()`；用户可在任务页「继续任务」开新一次 run（旧记录都在）。
4. **测试更新**：agentTurn 轮次预算用例改到第 11 轮（12 上限的倒数第二格 ⇒ 不再补轮）；
   新增「用满 12 轮 → 第 13 次请求不含 tools → failed + 提示有上限与继续任务」；
   agentStatus 新增「剩余 ≤2 轮才出现提示」；E2E 上限用例改 12 轮 + 第 13 次收尾 + 12 次审批；
   eval `round-limit` 用例加第 13 条收尾脚本、`rounds: runLimit + 1`、`noticeHas: '继续任务'`。

## 二、不变量 / 边界

- 轮次上限仍是**单源**：不得在代码里硬写 12；改 `net-policy.json` 后跑
  `node scripts/gen-net-policy.mjs` + `node scripts/net-policy-check.mjs`；
- 收尾请求**只发一次**、只在「工具轮次真正用尽且这一轮工具已执行完」时发生；
  用户停止 / 换会话 / 换 provider / 缺 provider 时不会发（沿用既有 token / current 判定）；
- 轮次用尽**永不改结算为 done**（就算证据看起来齐全）—— 用 failed + 继续任务入口表达
  「这一轮没跑到自然收尾」，不冒充完成；
- 预算/限额仍是**本轮对话**范围内的（不是月预算）；月预算见 `USAGE-LEDGER.md`（只提示）。
- 老行为（<12 轮的普通工具循环、自动补轮）不变；`round + 2 <= MAX_TOOL_ROUNDS` 的
  F-20 自动补轮条件沿用（所以最后一轮收尾后不会再补）。

## 三、验收

1. `MCP_MAX_ROUNDS === 12`；`net-policy-check.mjs` 全过、gen 幂等；
2. 连续 12 轮工具后续第 13 次请求收到 `WRAP_UP_PROMPT` 且**没有 tools 字段**；状态栏最后
   出现「轮次提示」；任务 status=failed，notice 含「上限」「继续任务」；busy 清掉；
3. 第 11 轮失败（accept 未满足）不补轮（`round + 2 > 12`），计数 11；
4. eval 19/19 场景通过，`round-limit` rounds=13、verify=none、status=failed；
5. typecheck / build / 单测 / 覆盖率门禁（含新分支）。

## 四、后续刀（未做，明确记着）

- P1-4 标准工具消息协议（`assistant.tool_calls` + `role:"tool"`，能力允许时；其余回退合成 user）
  与统一 `ToolCallRecord`；
- P1-6 工具调用幂等键（同任务已成功 id 去重）；
- P2-1 run 状态持久化（queued / awaiting_approval / paused / checkpoint）；
- P1-5 调度统一（cron / workflow → Task → 同一条 agentTurn；队列落盘与容量重设计）。

---

## Loop v2 · 第 2 刀：run.rounds 落账（2026-12-20）

> 小刀：把「这一轮跑到第几轮」写进任务账本，作为运行状态持久化的地基（不是完整 checkpoint：还没存
> 待回灌结果，也不恢复执行）。设计取舍同 v1 usage：有真数据就落，界面不假装知道更多。

1. **`TaskRun.rounds?: number`**：本次运行最后一次请求的 `round` 号（1 起；含轮次用尽后的收尾
   总结轮 = MAX+1）。读档只收 ≥1 的数、向下取整、钳到 `TASK_RUN_ROUNDS_MAX = 1,000,000`；
   坏值丢字段不丢 run；旧档没有 = 未知（不补）。
2. **`recordRunRound(tasks, id, round, at)`**（`tasks.ts` 纯函数）+ `TasksApi.recordRound`：
   记到**最近一次 run**；只增不减（重试 / 晚到的旧轮次不会把轮次写小）；找不到任务 / 没有 run /
   非法轮次 / 没变大 → 同引用（不写盘）。`useTasks` 的胶水只在变更时 `commit`。
3. **接线**：`agentTurn.streamTurn` 在真正 `agentStream.run(...)` 之前（上下文预算检查通过后）
   `if (turnTaskId) deps.tasks?.recordRound?.(turnTaskId, round)`（可选调用：老测试里的
   `as unknown as TasksApi` 假对象没有这个方法也不会炸）。收尾总结轮也记。
4. **展示**：TaskPanel run 行新增「最后请求：第 N 轮」（`data-run-rounds`）。
5. **测试**：`tasks.test.ts` +3（累计 / 只增不减 / 非法 / 多 run / 读档清洗）、
   `useTasks.test.ts` +1（落盘重开 / 不写小 / 找不到任务不写盘）、`agentForeground.test.ts`
   的假 TasksApi 补 `recordRound`、agentTurn 收尾用例断言最终 run.rounds = 13。
   单测 3314 → **3318 通过**（3320 条 / 180 文件；含环境相关的 probe 1 失败 1 跳过）。

**仍不做**：完整 checkpoint（待回灌工具结果 / 中间态恢复）、跨进程自动续跑、标准工具消息协议、
幂等键、调度统一。`rounds` 只读展示，不影响任何判定。

---

## Loop v2 · 第 3 刀：工具调用幂等键（2026-12-21）

> 上游 P1-6。防的是「同一次工具调用被跑两遍」：同一条流里重复的 `done{tool}` 事件 /
> 事件重放 / 重复提交。**不做跨 run 的幂等** —— 「继续任务」是新 run，模型可能真想让再写一次。

### 幂等键

- `toolCallKey(round, id)` → `round:id`（id trim、最长 80 码点；round 非有限或 <1 / 空 id → 空串，
  调用方据此不启用幂等判定）。
- `TaskRun.executedCalls?: string[]`：本运行**成功执行**过的键，环形保留最近
  `TASK_RUN_EXECUTED_MAX = 120` 条；读档清洗（非字符串 / 空 / 超
  `TASK_RUN_EXECUTED_KEY_MAX = 160` 码点丢弃、trim 去重）。
- 纯函数 `hasExecutedToolCall(task, round, callId)` / `markToolCallExecuted(tasks, id, round,
  callId, at)`（只增 / 去重 / 找不到任务、无 run、空 key ⇒ 原引用）；`TasksApi.markToolCall`
  落盘（变更才 commit）。失败不记账（失败允许重试）。

### agentTurn 接线

1. **同流只交棒一次**：`streamTurn` 内 `let toolHandedOff = false`；`done{tool}` 第一次交棒后置
   true，同一流后续重复的 `done{tool}` 直接 `continue`。修的是真实竞态：两次 `runToolPhase`
   在第一次 `await runStep` 之前都会读到同一批 running steps，原来会执行两遍。
2. **已成功执行过的不再执行**：`runToolPhase` 开头从任务最近 run 的 `executedCalls` 建
   `doneKeys`；每个 step 的 `toolCallKey(round, s.id)` 命中 → 不调 `runStep`、不写产物 / trace；
   构造 `ToolResult{ ok: true, result: '（同一次调用已成功执行过，按幂等跳过，没有再次执行）' }`
   回灌给模型，并把时间线这一步的 `toolEnd` 标成 ok（不让行悬着）。
3. **成功后记账**：`runStep` 返回 `r.ok` 且当前有 taskId → `doneKeys.add(key)` +
   `deps.tasks?.markToolCall?.(turnTaskId, round, s.id)`（可选调用；假 TasksApi 兼容）。

### 边界 / 不做

- 只认「最近一次 run」；跨 run 不拦（继续任务是用户明确再来一次）。
- 同 id 不同 args 仍视为同一键（同轮 call id 由模型给，本应唯一）；跳过结果里写清原因。
- 不改 `ToolTrace` schema；`executedCalls` 独立环；与 wrapUp 的兜底 `done{tool}` 不冲突。
- 真正的「写入口去重」不止这一步：一次性工具（写卡）的副作用发生在执行器；幂等键只保证
  同一次 run 里同一个 call 不被执行第二遍，不是跨进程去重事务。

### 测试

- `tasks.test.ts` +5（key / 记账 / 环形 / 查询 / 清洗）、`useTasks.test.ts` +1（落盘重开 / 不空写）、
  `agentTurn.test.ts` +2（重复 `done{tool}` 只跑一次 `runStep`；预置 `executedCalls` 命中 →
  不调 `runStep` 且回灌含「幂等」）；`agentForeground.test.ts` 假 TasksApi 补 `markToolCall`。
- 单测 3318 → **3326 通过**（3328 条 / 180 文件；含环境相关 probe 1 失败 1 跳过）。

---

## Loop v2 · 第 4 刀：调度统一第一小步 —— 定时执行落任务账本（2026-12-21）

> 上游 P1-5。这一小步**不是**把 cron 换成 `agentTurn`：定时任务仍走自己的直连 `ai_chat`
> （带 `cronSystemBlock` + 只读简报），没有工具循环、不碰前台 turns。它先把「定时运行」
> 纳入同一本任务账本：任务页看得见、会话链接可点、usage 记在任务 run 上。
> 工作流（useWorkflow）仍未并入。

### 改动

- `CronOptions.tasks?: TasksApi`（App 传同一份 App 级 tasks；不传 = 老行为零副作用）。
- `useCron.execute`：
  - 选到 provider → `opts.tasks?.start(task.prompt)` 建任务（running，一条 run）；
  - 找不到 provider → 也 `start` 并立即 `settle(failed)`（这次触发发生过）；
  - `ch.onmessage` 看到 `usage` 事件（v1 契约）→ `recordUsage(ledgerTask.id, ev.usage)`；
  - `invoke('ai_chat').then` → `attachRun(ledgerTask.id, r.conversationId)`；
  - `settle()` → 按 `failed !== null` 给任务 `failed` / `done`（`cron.runs` 记录照旧）。
- `App.vue` 的 `createCron({..., tasks})`。
- `TaskPanel` 的范围说明：定时任务的运行也会落在这里（直连摘要通道，无工具循环）；
  工作流的运行暂未并进来。

### 不做 / 边界

- 定时仍不走 agentTurn / 不带 tools / 不进队列；cron 任务不声明 accept（无核验）。
- 任务只有 goal（prompt）与普通 run；没有「定时 / 手动」来源字段（不编）——用户可看会话链接。
- 找不到 provider 也建一条 failed 任务：如实记录一次已到点的触发；不会自动重试。
- workflow 仍未并入；workflow 的 `ai_chat` 仍不记 usage（v1 声明不变）。
- usage 只有在 provider 开 `streamUsage` 且服务端回 usage 事件时才有。

### 测试

- `useCron.test.ts` +2：tick 建任务 + usage → run.usage + done → settle done + attachRun；
  找不到 provider → failed；错误帧 → failed。单测 3326 → **3328 通过**（3330 条 / 180 文件）。
- 覆盖率：`useCron.ts` 分支 78.65%（旧地板 75）。

---

## Loop v2 · 第 5 刀：调度统一第 2 小步 —— 后台 agent 宿主 + 串行队列（2026-12-21）

> 正本另见 [SCHEDULED-AGENT.md](SCHEDULED-AGENT.md)。这一刀把 cron / workflow 从直连
> `ai_chat` 切到**同一个 agentTurn 循环**：后台宿主（独立 turns / run / busy / providerId /
> 会话）+ `createScheduledRunner` 的**串行队列**（后台并发度 1，FIFO）。前台聊天不受影响。

### 新增 / 改动

- `src/vue/scheduledAgent.ts`：`createScheduledRunner(host)` + `ScheduledRunAgent`。
  `run(prompt, providerId)` 入队；`runOne` 每次 `host.reset()` → 设 `providerId` →
  `await host.runTurn(prompt, [], [], 'user')` → 等 `busy` 回 false（工具续轮 / 收尾总结）→
  读最后一条 assistant：`status==='error'` → `{ error }`；空 turns → `notice` 或兜底；
  否则 `{ text, conversationId }`。`runTurn` 抛错转 error 结果，队列不卡。`pending` / `running` 计数。
- `useCron`：`CronOptions.runAgent`。给了 → `execute` 直接 `await runAgent(task.prompt, provider)`，
  按结果 `record(ok/error …)` 后返回，**不直连 ai_chat、不自己建 task**（后台 host 的
  beginTask/recordUsage/settle 全自动）。没给 → 旧直连路径（测试 / 老调用方 fallback）。
  `!pick.ok` 仍然记一条 failed（tasks.start + settle）—— 那次触发发生过。
- `useWorkflow`：`WorkflowOptions.runAgent`；`runStep()` 开头有则走 runner（替代
  invoke ai_chat 的流式路径），首败即停与记录照旧。
- `App.vue`：
  - 在 cron / workflow 创建前放 `runScheduled` 占位（宿主未就绪时返回 error 文案）；
  - `agentForeground` 之后创建**后台宿主**：`sessions: createAiSessions()`、`taskQueue: null`、
    `overlayOpen: null`、`taskResume: null`，其余 deps 同前台（tasks / usageLedger /
    actionExec / mcp / memoryEntries / excerptOf / autoCorrect）；
  - **后台暂不放工具**：给宿主的 providers 把 `supportsTools` 置 false（写工具审批还没有
    路由到后台 —— 不能让后台触发无人能点的审批）；`scheduledRun = scheduledRunner.run`。

### 边界（仍缺，别当成已完成）

- 后台宿主是第二个 `createAgentForeground` 实例：同一份 tasks / actionExec / mcpExecution，
  但**没有**前台的会话 UI（后台对话不会出现在用户会话栏的当前会话里；ai_chat 仍会写历史）。
- 工具关闭：后台 = 只用文字答复 / 无 @@act 原生调用的 agent 循环（轮次 / usage / 任务账本 /
  auto-correct 都在）；真正的工具与审批路由是下一刀。
- 未 E2E：后台 host + 真 IPC 的路径只有单测（假宿主）与 typecheck/build。
- 并发：后台队列内部串行；它与前台 run 不互斥（共用 Rust 侧 chat 信号量决定真实并发度）。
- workflow 的每一步是一次独立后台运行 / 独立 task（不是整个 workflow 一个 task）。
- workflow 的 `runAgent` 抛错 / 失败会走首败即停（已有），无额外重试。

### 测试

- `scheduledAgent.test.ts` +4：FIFO / 并发度 1 / pending·running / reset·providerId；
  抛错不卡队列；busy 仍 true 时等它回 false 再读结果；空 turns 的 notice / 兜底 / error turn。
- `useCron.test.ts` +2：runAgent 注入后 invoke 不调用、结果/会话记 ok；error / 抛错记 error。
- `useWorkflow.test.ts` +2：两步依次走 runner、invoke 不调用；error 首败即停。
- 单测：3328 → **3336 通过**（3338 条 / 181 文件，含环境相关 probe 1 失败 1 跳过）；
  排除 probe：3334 通过 / 1 跳过（180 文件）。覆盖率门禁绿（useCron 分支 79.79%）。

---

## Loop v2 · 第 6 刀：调度统一第 3 小步 —— 后台工具开启 + 审批按拒绝收尾（2026-12-21）

> 承接第 5 刀「后台暂不放工具」。后台宿主现在用 provider 原样（`supportsTools` 不再被置
> false）：只读工具直接跑；写工具会 `waitApproval`，但后台没有 ChatDock 的审批按钮。
> 解决：`denyBackgroundApprovals(host)` —— `watch(host.run.approvalCount, n => n>0 && host.run.flushApprovals())`。

### 行为

- 后台（cron / workflow 的 runAgent）**启用工具**：同一套 `prepareTools` / `runStep` /
  trace / 产物 / usage 记账。
- 需要审批的调用：`run.waitApproval` 挂起的下一个 flush 周期，`approvalCount` 一涨就被
  `flushApprovals()` —— 所有挂起审批 resolve `false`（复用 agentRun 既有「按拒绝收尾」语义，
  不会冒充用户允许）。工具执行器得到 `false` → 回喂 `TOOL_DENY_TEXT`（「用户拒绝了这次工具调用…」）。
  **文案没改成「后台拒绝」** —— 是已知缺点（下一刀可以把 deny 文案参数化）。
- 只读（auto 审批）工具不受影响，照常执行并回喂。
- `App.vue`：去除给后台 providers 的 `supportsTools: false` 映射；`scheduledHost` 创建后
  `denyBackgroundApprovals(scheduledHost)`。

### 仍缺

- 审批不是「弹给用户」而是**一律拒绝写操作**；文案仍是用户拒绝的说法。
- 未 E2E；`flushApprovals` 是整批拒绝（后台一次通常一个写工具挂起）。
- 与前台仍不互斥（第 5 刀的边界不变）。

### 测试

- `scheduledAgent.test.ts` +1：用真 `createAgentRunControl`，`waitApproval` 挂起后
  approvalCount 一涨即被 flush 成 `false`；再次挂起同样被拒。
- 单测 3336 → **3337 通过**（3339 条 / 181 文件，含 probe 1 失败 1 跳过）；
  排除 probe：3335 通过 / 1 跳过。typecheck / build / 覆盖率门禁绿。

---

## Loop v2 · 第 7 刀：调度统一第 4 小步 —— 后台审批推给任务页（2026-12-21）

> 第 6 刀的自动拒绝是过渡：后台写工具明明需要用户点头，却被默默拒绝，而且文案还写着
> 「用户拒绝了」。这一刀把**后台宿主的 pending 工具**列出来，让用户真正点「允许 / 拒绝」。

### 改动

- `scheduledAgent.ts`：
  - 新增 `pendingScheduledApprovals(turns)`（纯函数）：遍历后台宿主 turns 的
    `tools.steps`，挑 `step === 'pending'`，给 `{ id, name, argsHint, round }`；
  - `ScheduledApprovalsApi`：`{ list: Readonly<Ref<ScheduledApproval[]>>, resolve(id, ok) }`；
  - **删除 `denyBackgroundApprovals`**（不再自动拒绝）。
- `App.vue`：`provide('scheduledApprovals', { list: computed(() => pendingScheduledApprovals(
  scheduledHost.turns.value)), resolve: (id, ok) => scheduledHost.resolveApproval(id, ok) })`。
  不再调用 auto-deny watcher。
- `TaskPanel.vue`：注入 scheduledApprovals；顶部新增「**后台运行等你同意**」区块
  （`data-scheduled-approvals`，每项 `data-scheduled-approval` + `data-scheduled-allow` /
  `data-scheduled-deny` 按钮）。点允许 → `resolveApproval(id, true)` → agentTurn 的 ask()
  继续 `setToolStepState('running')` → 工具执行；点拒绝 → `ToolResult` fail + `TOOL_DENY_TEXT`。
- 文案改：TaskPanel 顶部说明改为「定时任务与工作流的运行也会落在这里（同一个 agent 循环；
  后台写工具仍需你同意）」；E2E 里旧的 `'暂未并进来'` 断言同步改成 `'同一个 agent 循环'`。

### 边界 / 仍缺

- 待审批只在**任务页**能看到 —— 不在 ChatDock 对话流里；侧栏 badge 仍只数前台审批
  （`agentForeground.run.approvalCount`），后台待审批没有角标提示。
- 后台任务串行：一个后台写工具等审批时，后续 cron / workflow 的排队也一起等（并发度 1）。
- 仍没有「后台运行因审批等待太久」的超时；用户不点就一直挂着（同前台审批语义）。
- E2E 未跑（本机无浏览器）。

### 测试

- `scheduledAgent.test.ts`：删掉 auto-deny 用例，改为 `pendingScheduledApprovals` 用例
  （只收 pending、带 name/argsHint/round、空数组）。测试条数不变（该文件 5 条）。
- 全量：3337 通过 / 2 跳过（3339 条 / 181 文件）。typecheck / build 待跑。

---

## Loop v2 · 第 8 刀：后台待审批也进侧栏 / 悬停角标（2026-12-21）

> 第 7 刀把后台审批放到任务页，但侧栏的 badge 仍只数前台 `agentForeground.run.approvalCount`，
> 用户不知道后台有人等他点头。

- `App.vue`：`approvalBadgeCount = computed(() => agentForeground.run.approvalCount.value +
  scheduledApprovals.value.length)`；AppSidebar / AppDock 的两个 `:task-badge` 都改用它。
- 两处 badge 的 title 改为「对话里的去对话坞，后台（定时 / 工作流）的去任务页」。
- 不新增按钮 / 不跳转，仍只有任务页能点允许 / 拒绝；Chrome 的 badge 只数个数。
- 没跑 E2E；没有单测改动（只是 App 装配）。

---

## Loop v2 · 第 9 刀：前后台并发第一刀 —— 后台起跑前等前台空闲（2026-12-21）

> 第 5 刀后后台宿主与前台并行，两个 run 可能同时占着模型 / 同一份任务账本。先做最容易
> 说清的一条：**后台每个 job 起跑前先等前台空闲**（前台优先）。不做抢占 / 优先级 / 取消。

- `scheduledAgent.ts`：`createScheduledRunner(host, opts: ScheduledRunnerOptions = {})`，
  `opts.waitUntilIdle?: () => Promise<void>`；drain 循环在 `runOne` 之前 `await waitUntilIdle()`。
  等待期间 `running=true`、`pending` 仍按排队数；等待抛错 → 该 job 直接 resolve
  `{ text: '', error, conversationId: null }`，`continue` 下一条（队列不卡死）。
- `App.vue`：`foregroundIdle()` —— 用 `watch(agentForeground.busy)` 等 busy 回 false；
  `createScheduledRunner(scheduledHost, { waitUntilIdle: foregroundIdle })`。
- 只做「**起跑前**」：后台已开跑后用户再发消息 → 两者仍可并行（不抢占在飞的后台）。
  `waitUntilIdle` 只给 App 装配用；测试 / 老调用不传 → 行为与之前一致。
- 仍待：真正的前后台互斥 / 优先级 / 限流、后台等待前台过久怎么办（当前无超时）。

### 测试

- `scheduledAgent.test.ts` +1：`waitUntilIdle` 未 resolve 前 `runTurn` 不被调用；resolve 后
  才调用一次；第二次等待 reject → 该 job error 结果、`runTurn` 仍只调 1 次、`running=false`。
- 单测 3337 → **3338 通过**（3340 条 / 181 文件）。

---

## Loop v2 · 第 10 刀：workflow 整条 = 一条 task（每步一条 run）（2026-12-21）

> 之前 workflow 的每一步 `runAgent` 都会让后台宿主 `beginTask` 新建一条 task。现在整条
> workflow 是一条任务 `工作流：<flow name>`，每步是它下面的一条 run。

### 改动

- `TasksApi.startShell(goal)`：建一条 `running` 但 `runs: []` 的任务壳（避免 `start` 先造一条
  没人用的 run）。第一步 `reopen` 时才补第一条 run。
- `scheduledAgent.ts`：
  - `ScheduledRunOptions { taskId?: string }`，`run(prompt, provider, opts?)` 第三参数；
  - `runOne`：`host.reset()` → 有 `taskId` 就 `host.armResume(taskId, null)` → 设 providerId →
    `runTurn`。`armResume` 让 agentTurn 的 `beginTask` 走「resumeTaskId」路径 →
    `deps.tasks.reopen(taskId, null)` → **给同一任务追加一条 run**；
  - `ScheduledHost` Pick 加 `'armResume'`；`ScheduledRunAgent` 加第三个可选参数。
- `useWorkflow`：options `tasks?: TasksApi`；`execute` 开头
  `flowTask = opts.tasks?.startShell(`工作流：${flow.name}`) ?? null`，每步
  `runStep(provider, prompt, flowTask?.id ?? null)` → `runAgent(prompt, provider, { taskId })`。
  失败时 `opts.tasks?.settle(flowTask.id, 'failed')`（agentTurn 已结算过则 no-op）。
- `App.vue`：`createWorkflow({ ..., tasks })`。

### 边界 / 仍缺

- task.goal = `工作流：<flow name>`（cutGoal 截断）；**没有**字段把 workflow.runs 与 task 互链
  （页面上靠 goal 认）。
- 成功结束时任务终态由最后一步 agentTurn 的 settle 决定；前面成功步骤的 run 保持 done。
  中途 failure → `settle(failed)`（若任务已 failed 则 no-op）。
- 每一步的 run 都有自己的 rounds / executedCalls / usage / tools —— 不跨步骤共享（幂等键也
  按 run 隔离）。不在 `flaw` 之外做 verification。
- 没有 E2E；没有把 workflow 的 stepId/step title 写进 task（看不到「这一步是第几步」）。

### 测试

- `useTasks.test.ts` +1（startShell：runs 空 / running / reopen 后有第一条 run / 落盘）；
- `useWorkflow.test.ts` +2（每步同一个 taskId、只建一条 task、goal 正确；error → task failed）；
- `scheduledAgent.test.ts` +1（`run({taskId})` 顺序 reset → armResume(taskId, null) → runTurn）；
- 单测 3338 → **3342 通过**（3344 条 / 181 文件）；useTasks 覆盖保持 100%。

---

## Loop v2 · 第 11 刀：workflow 每一步的 run 贴上「第 N 步 · prompt」标签（2026-12-21）

> 第 10 刀后一条 workflow task 下有多条 run，但任务页只看到 run 的时间 / 状态，分不出哪条
> 是哪一步。这一刀给 run 加一个纯展示标签（不改执行语义）。

- `TaskRun.label?: string`（旧档没有 = 无标签）；读档清洗：折空白 + trim + 码点截
  `TASK_RUN_LABEL_MAX = 80`；非字符串 / 空 ⇒ 丢字段不丢 run。
- `labelLastRun(tasks, id, label, at)` 纯函数：只贴**最近一次** run；空 / 找不到任务 /
  没有 run / 标签没变 ⇒ 原引用（不写盘）；`TasksApi.labelRun(taskId, label)` 落盘（变更才 commit）。
- `useWorkflow`：`await runStep(...)` 之后 `labelRun(flowTask.id, '第 N 步 · ' + step.prompt)`
  —— 失败那一步也贴（能看出停在哪步）。
- `TaskPanel`：run 行显示 run label（`data-run-label`，`v-if="r.label"`）。
- 测试：tasks +2（labelLastRun 各分支 / 读档清洗）、useTasks +1、useWorkflow +1（fake runner
  reopen 模拟 armResume → runs 的 label 序列）。单测 3342 → **3346 通过**（3348 条 / 181 文件），
  tasks / useTasks 覆盖保持 100%。

### 仍缺

- label 只在 run 层；`workflow.runs` 记录仍无 stepId / taskId 互链字段。
- workflow 第一刀之前的老任务没有 label（未知就是不显示）。
- 没有把「第 N 步 / 共 M 步」分开存字段（label 是一行文本，模型 prompt 变了标签也跟着变）。

---

## Loop v2 · 第 12 刀：后台审批等待超时（2026-12-21）

> 第 7 刀后台审批推到任务页后，若用户不点，`waitApproval` 会永远挂着，后台队列（并发度 1）
> 整条堵死。这一刀给**后台审批**加 5 分钟的等待上限（只在后台；前台行为不变）。

- `SCHEDULED_APPROVAL_TIMEOUT_MS = 5 * 60 * 1000`。
- `startScheduledApprovalTimeout(host, ms?)`（`scheduledAgent.ts`）：
  `watch(host.run.approvalCount)` —— 一有挂起审批就起 `setTimeout`；到点仍 > 0 →
  `host.run.flushApprovals()`（按拒绝收尾，复用 agentRun 语义）+ `host.notice` 写明
  「后台审批等了 N 分钟没人处理，已按拒绝收尾 —— 需要这次写操作请在对话里重新发出」；
  期间用户点了允许 / 拒绝（approvalCount 回 0）→ `clearTimeout`，不会误伤；
  同一批多个审批只起一个 timer。返回 `stop()`（卸 watch + 清 timer）。
- `App.vue`：`startScheduledApprovalTimeout(scheduledHost)`（默认 5 分钟）。
- 只作用于后台宿主；前台的审批没有超时。
- 测试：`scheduledAgent.test.ts` +1（fake timers：到点 → waitApproval 变 false、
  pendingApprovals 0、notice 含「按拒绝收尾」；按时 resolve → 计时器清掉、notice 仍 null）。
  单测 3346 → **3347 通过**（3349 条 / 181 文件）。

---

## Loop v2 · 第 13 刀：标准工具消息协议（`assistant.tool_calls` + `role:"tool"`）（2026-12-21）

> 上游 P1-4。supportsTools 的**工具续轮**不再把结果伪装成一条 user 消息：
> 发真正的 `assistant(tool_calls)` → `role:"tool"`（带 `tool_call_id`）。

### TS

- `OutgoingMsg` 加 `role: ... | 'tool'` 与可选 `tool_calls?: OutgoingToolCall[]`（`{id,type:'function',
  function:{name, arguments:string}}`）/ `tool_call_id?: string`。
- `applyNativeToolProtocol(messages, turns)`（aiChat.ts，纯函数）：
  - 只看 buildMessages 的输出末条是不是合成 `（工具结果）` user 消息（`isActionResult`）；
  - 找紧邻的那条带 `tools` 的 assistant turn；把前一条同内容的 assistant 文本并进同一条
    assistant（带 `tool_calls`），去掉合成 user 消息，按 steps 顺序补 `role:'tool'` 消息
    （`tool_call_id = step.id`；content 复用 `toolResultLine` 行文 → **S1 的 MCP 来源标记照旧**，
    失败步走失败文案）；
  - 参数 `JSON.stringify(args ?? {})`，序列化失败兜底 `'{}'`；防御：空 messages / 末条不是合成
    user / turns 对不上 / 找不到带工具的 assistant → 原样返回。
- `agentTurn.streamTurn` 的 `buildFor`：`supportsTools ? applyNativeToolProtocol(built, turns.value)
  : built`（contextWindow 的 fitMessagesToWindow 也自动吃这个投影）。**普通轮 / 不支持工具的
  provider / wrapUp（末条是 WRAP_UP_PROMPT）都逐字不变**。

### Rust

- `protocol::Msg` 加 `#[serde(default, skip_serializing_if = "Option::is_none")] tool_calls:
  Option<Value>` 与 `tool_call_id: Option<String>` → 没有就不序列化，**老请求体逐字不变**；
  更新 7 处 Msg 字面量（compose_messages / summarize / protocol & request 测试）。
- `openai_compat::history_view`：标准工具消息落历史前投影回展示形 —— `role:"tool"` → `user` +
  「（工具结果）」前缀（`turnsFromHistory` 只认 user/assistant；`merge_messages` 用最后一个 user
  当追加边界，不折的话会把整段对话重复追加）；`assistant.tool_calls` 只留 content 原文。
  用它替换 `full` 的构造（原来直接 `(role,content)`）。

### 边界 / 仍缺

- 只投**最近一轮**工具续轮：buildMessages 的 kept 里更早的工具轮仍是合成 user 文本（老格式），
  AI 看到的是一段混合历史；语义可用，但不是全程标准协议。
- 历史落盘（HistoryMsg）仍只有 role/content、没有 tool_calls —— 刷新后历史是投影形，
  工具调用结构不再可回放；`history_view` 是单向的展示投影。
- 话音 / 非 supportsTools 的 provider 依旧 synthetic user 回灌。
- Rust 全量 Tauri crate 未在本机编译：用 mini-crate 编译了 protocol/request（`cargo test`
  34 passed；2 个 URL 用例因为把 `crate::net::blocked_reason` 桩成 None 而失败，与改动无关），
  openai_compat.rs 只过了 rustfmt 语法检查。需 CI / Windows 真编译确认。
- E2E 未跑。

### 测试

- `aiChat.test.ts` +5：合成 user → assistant(tool_calls)+tool（含前一条 assistant 文本）；空
  assistant / 失败步 / args 缺失；防御分支；跳过没有工具的 assistant；args 序列化不了兜底 `{}`。
- `agentTurn.test.ts` 的 S1 用例改断标准协议：`messages.at(-1).role === 'tool'`、
  `tool_call_id === 'x1'`、前一条 assistant 有 `tool_calls`；并给假 deps 补
  `toolSource = () => 'mcp'`（原来固定 null，生产由 toolSourceOf 标）。
- 单测 3347 → **3352 通过**（3354 条 / 181 文件）；aiChat 分支覆盖保持 100%；typecheck / build 绿。

---

## Loop v2 · 第 14 刀：完整 checkpoint（一）—— 工具续轮前的中间态落账（2026-12-21）

> Loop v2 最后一项。这一刀先把「上一轮工具已执行、结果还没回灌给模型」的中间态写到
> `TaskRun.checkpoint`（round / pending / at）；**真正的「从 checkpoint 恢复执行」还没做**。

- `TaskRun.checkpoint?: { round: number; pending: string[]; at: number }`：
  `round` = 下一步要发的请求 round（1 起）；`pending` = `toolResultLine` 行文
  （≤ `TASK_RUN_CHECKPOINT_MAX=20` 条，每条 ≤ `TASK_RUN_CHECKPOINT_TEXT_MAX=8000` 码点）；
  读档清洗 `cleanRunCheckpoint`（坏形状 / 坏 round / 空 pending ⇒ 丢字段不丢 run）。
- `setRunCheckpoint` / `clearRunCheckpoint` 纯函数 + `TasksApi.saveCheckpoint` / `clearCheckpoint`。
- `agentTurn`：`runToolPhase` 在 `streamTurn(toolResultText(...))` 前
  `deps.tasks?.saveCheckpoint?.(turnTaskId, { round: round + 1, pending: results.map(toolResultLine),
  at: Date.now() })`；`agentStream.run` 受理后 `clearCheckpoint`；`settleTask` 结算 running run 时
  也删 checkpoint（终态不留中间态）。`settleStaleTask` **不清** —— 崩溃后 stale cancelled 的任务
  仍留 checkpoint。
- `resumePrompt`：有 checkpoint 时追加「；上次停在工具循环第 N 轮，有 M 条工具结果没回灌」。
- TaskPanel：run 行下显示「上次停在工具循环第 N 轮 · M 条工具结果没回灌」
  （`data-run-checkpoint`）。

### 边界（未做 = 还没自动接回）

- **不会自动从 checkpoint 继续**：新 run（继续任务）不会把 pending 结果带回去，只是
  `resumePrompt` / 任务页告诉用户 / 模型「上次停在…」。真正「恢复执行」仍未实现。
- checkpoint 只在 TaskRun 上（会话 turns 不进盘）；`pending` 只存行文，不存原始 ToolResult。
- 崩溃后的旧 checkpoint 没有过期清理；E2E 未跑。

### 测试

- `tasks.test.ts` +3：set / clear 各分支、settle 清、resumePrompt 带提示、读档清洗（截断 / 钳制）。
- `useTasks.test.ts` +1：save / clear 落盘重开；`agentTurn.test.ts` +1：请求 2 时 checkpoint
  （round 2 / pending 1 条）在，完成后 undefined。
- 单测 3352 → **3357 通过**（3359 条 / 181 文件）；tasks 覆盖保持 100%；typecheck / build 绿。

---

## Loop v2 · 第 15 刀：完整 checkpoint（二）—— 续任务时把待回灌结果带进新 run（2026-12-21）

- `checkpointRestoreText(cp)`（tasks.ts）：一段 user 文本 ——
  「（checkpoint 恢复）上次工具循环停在第 N 轮前，下面 M 条工具结果已经执行但还没回灌给你：\n
  - …\n请基于这些结果接着做；已经执行过的操作不要重复做。」
  按码点截 `TASK_RUN_CHECKPOINT_RESTORE_MAX = 12000`，超长加「…（已截断）」。
- `agentTurn.streamTurn`：当 `round === 1 && origin === 'user'` 且
  `turnTask.runs[turnTask.runs.length - 2]?.checkpoint` 存在 → 首条 user 文本变成
  `text + '\n\n' + checkpointRestoreText(prevCheckpoint)`；其余轮逐字不变。
  看 `runs[-2]` 是因为 `beginTask` 的 `reopen` 把新 run 追加到了最后一条 —— checkpoint 在**前一条**。
- 所以「继续任务」的草稿（`resumePrompt` 已带「上次停在…」）+ 新输入发出去后，新 run 一开头
  就收到完整的 pending 工具结果，而不是一个空转的「继续完成」。
- 旧 run 的 checkpoint 不清（留在历史）；新 run 正常结束 / 结算后 latest 没有 checkpoint，
  `resumePrompt` 也不再提示。

### 边界 / 仍缺

- 是「接回提示文本」（pending 是 `toolResultLine` 行文），不是重新回放 `tool_calls` 结构。
- **跨 run 幂等没有做**：新 run 的 `executedCalls` 是空的 —— 模型如果重调同一工具，会再执行。
  （旧 run 的幂等键不继承；提示里说了「不要重复做」。）
- 只在首条 user 注入（同一会话在上一 run 有 checkpoint 时发任意一句都会带）；不自动发起 run，
  仍要用户点「继续任务」并发送。
- 旧 checkpoint 不过期；E2E 未跑。

### 测试

- `tasks.test.ts` +1：`checkpointRestoreText` 文案（轮次 / 条数 / 行 / 「不要重复做」）+ 超长截断。
- `agentTurn.test.ts` +1：`onBeginTask` 里 `saveCheckpoint` + `reopen` 模拟「继续任务」→
  首条 user content 含「checkpoint 恢复」/ pending 行 / 原输入；旧 run checkpoint 仍在、新 run 无。
- 单测 3357 → **3359 通过**（3361 条 / 181 文件）；tasks 100% 覆盖；typecheck / build 绿。

---

## Loop v2 · 第 16 刀：跨 run 幂等继承（2026-12-21）

> 第 15 刀恢复时新 run 的 executedCalls 是空的 —— 模型重调同一 (round, id) 会再执行。
> 这一刀在恢复时把**上一 run** 的成功幂等键并进新 run。

- `inheritExecutedCalls(tasks, id)`：上一 run 的 `executedCalls` 并进最近一次 run
  （`Set` 去重 + 环形 `TASK_RUN_EXECUTED_MAX`）；找不到任务 / 不足两条 run / 上一 run 没键 /
  没新增 ⇒ 原引用。`TasksApi.inheritExecuted(taskId)` 落盘。
- `agentTurn.streamTurn`：当 `prevCheckpoint`（第 15 刀的恢复判据）存在时 →
  `deps.tasks?.inheritExecuted?.(turnTaskId)`，在首条 user 文本拼好之前。
- 之后 `runToolPhase` 的 `doneKeys` 取自新 run 的 executedCalls（已继承）→ 同一个
  `round:id` 的重放命中既有跳过路径，不再 `runStep`。

### 边界

- **只挡同 id 重放**：模型在新 run 里新起的调用是新 id（通常是新的 call_abc…），不会命中这条
  幂等键；真正的「语义级去重」（同名同参数）仍没做 —— 提示文本里只能口头说「不要重复做」。
- 只继承**紧邻的上一 run** 的键；更早 run 的不带。
- 旧 run 的 executedCalls / checkpoint 仍保留（历史）；新 run 正常结束时 settleTask 清 checkpoint
  （不动 executedCalls）。
- E2E 未跑。

### 测试

- `tasks.test.ts` +1：并集 / 去重 / 无新增 / 不足两条 run / 上一 run 没键 / 多任务只改目标。
- `useTasks.test.ts` +1：inheritExecuted 落盘重开，重复 / 找不到不写盘。
- `agentTurn.test.ts` +1：恢复时继承 → 首轮 toolStart(id=x1) 的 `(1,x1)` 已在上 run 成功过 →
  `runStep` 不被调用，直接回灌「幂等跳过」并续到第 2 轮。
- 单测 3359 → **3362 通过**（3364 条 / 181 文件）；tasks 覆盖 100%。

---

## Loop v2 · 第 17 刀：语义级幂等（同名同参数）—— 只对恢复继承来的 sig 键生效（2026-12-21）

> 第 16 刀只挡同 id 重放。这一刀补「同名同参数」签名键：上一 run 成功过的签名，新 run
> 换了个 id 也跳过。

- `toolCallSigKey(name, args)`：canonical JSON（对象键排序，数组保序）+ FNV-1a 32 位 base36
  → `sig:<name>#<hash>`；`args ?? {}`；`JSON.stringify → undefined` 或循环引用 throw 折成 `{}`。
- `markToolSigExecuted(tasks, id, key, at)` + `TasksApi.markToolSignature`：把 `sig:` 键并进
  最近 run 的 `executedCalls`（与 id 键同数组、同环形上限）→ 第 16 刀的 `inheritExecutedCalls`
  自然把它们带到新 run。
- `agentTurn`：runToolPhase 成功（`r.ok`）后 `doneKeys.add(sigKey)` + `markToolSignature`；
  跳过判据 = `(callKey && doneKeys.has(callKey)) || inheritedSigs.has(sigKey)`。
- **关键约束（评估集发现）**：`sig:` 键只在「恢复时从上一 run 继承来的」集合（`inheritedSigs`）
  里参与判定；**同一 run 内重复同名同参数（例如 12 轮 `context_read{}`）照常执行**。
  第一版把这些也算 doneKeys → `agentEval` 的 round-limit 场景从 12 次调用变 1 次、红；已修。

### 边界

- 只对「上一 run 成功过 + 同名同参数」；更早 run 的不带。
- 32 位 hash 碰撞理论存在；参数含不可序列化值退化为 `{}`（可能与真空参同签名）。
- 同 run 的重复同名同参数不拦（有意：评估集的连续重读依赖它）；E2E 未跑。

### 测试

- `tasks.test.ts` +2：sig 键（键序 / 数组 / nullish / 循环 / 数字键）、markToolSigExecuted 各分支。
- `useTasks.test.ts` +1：markToolSignature 落盘；`agentTurn.test.ts` +1：恢复后新 id 同名同参 →
  跳过 runStep（`executedCalls` 里带 sig 键）。
- 单测 3362 → **3366 通过**（3368 条 / 181 文件）；tasks 覆盖 100%；typecheck / build 绿。

---

## Loop v2 · 第 18 刀：标准工具消息协议补齐全部工具轮（2026-12-21）

> 第 13 刀只投「最近一轮」的合成工具结果，更早的工具轮还是合成 user 文本。这一刀把 kept
> 历史里**每一轮**都投成 `assistant(tool_calls)` → `role:"tool"`。

- 重写 `applyNativeToolProtocol(messages, turns)`（aiChat.ts）：
  - `compactHistory` 的 kept 是 done turns 的后缀 → 用 `doneIdx`（`status==='done'` 且正文非空）
    把每条 kept 消息映射回 turns 下标；`offset = doneIdx.length - kept.length`，`<0` ⇒ 原样返回；
  - 每条 kept 消息：若 `role==='user' && isActionResult(content)`，从对应 turn 往前找最近的
    带 `tools.steps` 的 assistant；找到 ⇒ 前一条 assistant 文本并进带 `tool_calls` 的 assistant
    （若在 out 里），补 `role:"tool"` 消息；找不到 ⇒ 该条原样保留；
  - 一条都没改 ⇒ 返回**原数组引用**（旧行为 / 无工具 turns / 未对齐时逐字不变）。
  - 去掉了「只看末条消息」的旧判据 —— 中间、更早的合成 user 也会被投。
- 对齐依据是 buildMessages 的 kept 顺序（done turns 的后缀），与 token 预算二分（buildFor 反复调用）
  自动一致。

### 边界 / 仍缺

- 只对**内存里 turns 还带 `tools.steps`** 的轮次生效：刷新 / 历史回填（`turnsFromHistory`）的
  done turn 没有 tools → 只留下合成 user 文本（`（工具结果）…`），不会变成标准形状。
- 配对是「向前找最近一条带 tools 的 assistant」，不是严格相邻校验（正常 turn 序列相邻）。
- 历史落盘（Rust HistoryMsg）仍无 tool_calls（第 13 刀的单向投影不变）。
- E2E 未跑。

### 测试

- `aiChat.test.ts` +2：两轮工具（先加 / 再看）→ 角色序列
  `system,user,assistant,tool,assistant,tool`；kept 首条就是合成 user（前一条 assistant 文本被
  预算裁掉）→ 仍补 `assistant(tool_calls)` + tool。
- 原有 5 条 `applyNativeToolProtocol` 用例全过；单测 3366 → **3368 通过**（3370 条 / 181 文件）；
  aiChat 覆盖 100%；typecheck / build 绿。

---

## Loop v2 · 第 19 刀：流式空闲读超时（P1-3 的尾巴，2026-12-21）

> 流式对话此前「只有连接超时、没有读超时」：服务端若挂住（SSE 不再来块），`resp.chunk()`
> 永远等，turn 一直 busy。这一刀加**两次新块之间的空闲上限**（不是整场上限）。

- `net-policy.json`：`timeouts.aiStreamIdleMs: 120000`（+ notes）；`gen-net-policy.mjs` 产出
  `AI_STREAM_IDLE_TIMEOUT_MS`；`net-policy-check.mjs` 的 key 列表 / expectNumbers / 两条 wired
  断言（net_policy.rs 真读 `POLICY.timeouts.ai_stream_idle_ms`；openai_compat 真用
  `ai_stream_idle()` 包住等下一块）同步。`packages/engine/src/netPolicy.generated.ts` 重新生成。
- `net_policy.rs`：`Timeouts.ai_stream_idle_ms` + `ai_stream_idle() -> Duration`（测试断言 120s）。
- `openai_compat::run_chat`：`let stream_idle = net_policy::ai_stream_idle();`；
  每轮等下一块 `tokio::time::timeout(stream_idle, token.run_until_cancelled(resp.chunk()))`：
  超时 → `Err("模型服务连续 120 秒没有返回新内容，已停止（可重试）")`；取消 → 「已中止」；
  读错 → `READ_STREAM_FAILED`；`None`（流自然收尾）照旧 break。**整场仍不设总超时**。

### 仍缺 / 验证

- **429/5xx 指数退避重试未做**（P1-3 另一条）；本轮只做空闲超时。
- Rust 全量仍在本地无法编译：`openai_compat.rs` / `net_policy.rs` 只过 rustfmt 与
  `net-policy-check` 的 wired 断言；net_policy 的新字段 / 单测未在本机 cargo 跑。
- `node scripts/net-policy-check.mjs` **57/57** 通过；vitest 3368 通过 / 2 跳过（3370 条）；
  typecheck / build 绿；E2E 未跑。

---

## Loop v2 · 第 20 刀：429 / 5xx 退避重试（P1-3 最后一条，2026-12-21）

> P1-3 的另一条尾巴：限流 / 上游 5xx 以前直接报错。这一刀在**还没开始读流**时对 429 / 5xx
> 做指数退避重试（最多 2 次：等 500ms、1000ms）。

- 单源：`net-policy.json` 加 `timeouts.aiRetryBaseMs: 500` 与 `limits.aiRetryMax: 2`
  （+ notes）；`gen-net-policy.mjs` 产出 `AI_RETRY_BASE_MS` / `AI_RETRY_MAX`；`net-policy-check`
  的 key 列表 / expectNumbers 与 4 条 wired 断言同步（65/65 通过）。
- `net_policy.rs`：`Timeouts.ai_retry_base_ms`、`Limits.ai_retry_max` +
  `ai_retry_base_ms()` / `ai_retry_max()`。
- `protocol.rs` 纯函数：`should_retry_status(u16)` = `429 || 500..=599`；
  `retry_delay_ms(base, attempt)` = `base * 2^attempt`（attempt 封顶 10）。加了 protocol 单测。
- `openai_compat::run_chat`：send 放进 loop（每次重建 `req`）；成功 break；
  `attempt < retry_max && should_retry_status(status)` ⇒ `token.run_until_cancelled(
  tokio::time::sleep(retry_delay_ms(retry_base_ms, attempt)))`（取消 → 「已中止」）→
  `attempt += 1` 重发；否则 `humanize_status(status)`。**只在读流前**：读流中出错 / 空闲超时
  仍立即报错，不重发（避免重复输出 / 重复工具调用）。

### 边界 / 验证

- 只按 HTTP 状态码重试；传输层 `req.send()` 的 Err（连接失败 / 超时）仍不重试；不解析 `Retry-After`。
- Rust 全量本机仍不能编译：protocol.rs 用 mini-crate 跑了（35 passed；2 个 URL 用例因 net 桩失败，
  与改动无关），`openai_compat.rs` / `net_policy.rs` 只过 rustfmt + `net-policy-check` wired；
  `net_policy` 的新字段 / 单测未在本机 cargo 跑。
- `net-policy-check` 65/65；vitest 3368 / 2 跳过；typecheck / build 绿；E2E 未跑。

---

## 审计 P2-8：一次回复的工具调用槽位封顶（2026-12-21）

> `ToolCallAccumulator` 按任意 `index` 建槽 —— 模型 / 坏上游塞几千个 index 能把 BTreeMap
> 与事件列表撑爆。这一刀封 32 个不同槽位：超过就**整批拒收**（不执行半批）。

- `tools.rs`：`MAX_TOOL_CALL_SLOTS: usize = 32`；`ToolCallAccumulator` 加 `overflow: bool`。
  - `push`：`!slots.contains_key(&index) && slots.len() >= MAX` → `overflow = true` 并丢弃该片
    （超限的 index 不再建槽；已有 index 的分片照常拼接）。
  - `finish`：`overflow` ⇒ `Err("模型一次返回了太多工具调用（超过 32 个），已拒收，没有执行任何工具")`
    —— 走既有协议错误路径（`run_chat` → `AiEvent::Error` → `Done{error}`），不是 `ToolEnd{ok:false}`。
- 测试：`tools.rs` +1（正好 32 个通过；满槽后同 index 的分片不触发拒收；32+1 个 → Err 含
  「太多工具调用」「没有执行」）。mini-crate 36 passed（2 个 URL 用例仍因 net 桩失败）。
- 仍缺：arguments 分片的总字节数没设上限（这一刀只封槽位数量）；Rust 全量本地未编译。
- vitest 3368 / 2 跳过（TS 未受影响的回归）；E2E 未跑。

### P2-8 收口：arguments 分片累计字节上限（2026-12-21）

- `MAX_TOOL_ARGS_BYTES: usize = 64 * 1024`：单个槽的 `slot.args.len() + frag.len()` 超限 →
  `args_overflow = true` 并 return（不再 append、不再长大）；`finish` 报
  `Err("模型给的工具参数太大（单个工具调用超过 64 KiB），已拒收，没有执行任何工具")`，
  优先于槽位 overflow / 参数 JSON 解析。
- 不截断 JSON、不把半截参数当合法；正常小参数（既有用例）不受影响。
- 测试：`tools.rs` +1（合法巨大 JSON 分两片：第一片未超、第二片累计超 → 整批拒收；超限后再来片
  不再长大）。mini-crate 37 passed（2 个 URL net 桩失败照旧）。

---

## 审计 P2-2：对话历史上限 + 坏档留档 + 逐条抢救（2026-12-21）

> 体检：`ai/history.json` 无条数 / 体积上限、读整份、**坏档即全坏** —— 文件一坏，列表 / 详情 /
> 删除 / 清空全部报错，`ai_chat` 每次 `let _ = upsert_conversation(...)` 也永远失败，历史不再更新。

- 上限：`MAX_CONVERSATIONS = 200`、`MAX_MESSAGES_PER_CONV = 500`、
  `MAX_HISTORY_FILE_BYTES = 32 * 1024 * 1024`。
  - `trim_doc`：每条对话只留最近 500 条（`drain(0..drop)`）；对话按 `updated_at` 降序只留 200 条。
  - 读档后 trim；`write_history` 写前再对 clone 夹一次（upsert 刚合并的也可能超）。
- `read_history` 重写：
  - `fs::metadata` 先看大小：>32 MiB → `quarantine_history` → 改名 `history.corrupt-<unix秒>.json`
    → 返回空 doc（文件保留，不静默删）。
  - `parse_history(text)`：严格 `HistoryDoc` 解析优先（成功也 trim）；失败则 `serde_json::Value`
    取顶层 `conversations` 数组，**逐条** `from_value::<Conversation>` 抢救能解析的；顶层不是
    带该数组的 JSON → `None` → 改名留档 + 空 doc。
  - 文件不存在照旧默认；其它 IO 错误照旧 Err。
- 新增 history 单测：`trim_限制消息数与对话数_保留最近`（201 条对话 × 503 条消息 → 200 × 500、
  保留最新的、首条 content 从 m3 起）与 `parse_坏一条不影响其余_坏档不整体失败`（好+坏混排只
  留好的、非 JSON / 无 conversations → None、全坏条目 → 空 Some、旧档无 messages 可读）。

### 边界 / 验证

- 坏档被改名留档后没有 UI 提示 / 恢复入口（用户会看到历史变空）；trim 丢掉的最旧消息没有摘要。
- 32 MiB 上限是读前 `metadata` 判断（非原子读）；写后是否超 32 MiB 没硬拦（靠 200 × 500 的条数
  上限约束）。
- `history.rs` 依赖 tauri `AppHandle`，本机不能编译：只过 rustfmt 语法检查；新单测未在本机跑过
  （需 CI cargo）。既有 history 单测同样未在本机跑。

---

## 审计 P2-5：把核心 loop 的覆盖率地板抬到实测水平（2026-12-21）

> 体检：核心 loop 的覆盖率地板还是首版数字（`agentTurn` 分支 60、`agentForeground` 77、
> `agentLane` 81）—— 远低于当前实测，等于没有防线。这一刀只抬地板（不改测试），按 2026-12-21
> 全量 coverage 实测回填，留约 1 点 V8 / 平台方差：

- `src/vue/agentTurn.ts`：`branches: 60` → **90**（实测 91.07%）
- `src/vue/agentForeground.ts`：`branches: 77` → **79**（实测 79.68%）
- `src/vue/agentLane.ts`：`branches: 81` → **83**（实测 83.83%）
- 三处注释同步（写实测值 + 「只升不降」）。

### 仍缺

- 无组件测试；E2E 仍是单文件 3.7k 行（未拆）。
- 其它地板（如 `actionExec` 85 / 实测 86.17、`contextRead` 82 / 实测 82.05）未动。
- `vitest run --coverage` 全量 **exit 0**（3368 通过 / 2 跳过）。

---

## 审计 P2-6（一）：Dependabot + CodeQL + 生产依赖 npm audit 门禁（2026-12-21）

> 体检：无 `npm audit` / `cargo audit` / Dependabot / CodeQL / SBOM。这一刀先上**零风险、
> 不需要升依赖**的部分；devDependencies 的 5 条已知漏洞要升级 vite / puppeteer-core 等，
> 留到单独一刀。

- `.github/dependabot.yml`：npm（root + `packages/engine`）、cargo（`src-tauri`）、
  github-actions 四个 ecosystem，weekly（周一），minor/patch 分组、limit 3–5；major 升级单独出
  PR 人工看。
- `.github/workflows/codeql.yml`：JavaScript / TypeScript 的 CodeQL（init `build-mode: none` +
  analyze，SARIF 上传）；push 全分支 / PR / 每周一 cron / 手工派发；`security-events: write`。
  Rust 未上（CodeQL Rust 仍偏新，且需可用的构建环境）。
- `.github/workflows/ci.yml` verify job：`npm ci` 后加
  `npm audit --omit=dev --audit-level=high`（生产依赖为 0 → 本地实跑 exit 0）。
- 三个 YAML 用 PyYAML 解析通过。

### 仍缺

- **全量 npm audit 没进门禁**：本地实跑 5 条（vite 8.3.x critical、puppeteer-core / chromium-bidi /
  ws high、zod high）——需要升依赖（部分跨 major）并复跑 E2E，单独一刀。
- `cargo audit` / SBOM 未做；desktop job 仍每次 push 跑 35 分钟（未做路径过滤）。

---

## 审计 P2-3 / P2-4（一）：STATUS.md + 定位口径校正 + 文档入口（2026-12-21）

> 体检：README / PRODUCT / ARCHITECTURE 定位互相打架（「通用 agent 应用」vs layout-first），
> 没有一页「现在能做什么」；PRODUCT §1.2 的判据状态表停在 2026-12-03。这一刀只做入口与口径，
> 不重写长文。

- **`docs/STATUS.md`（新，一页）**：一句话定位（「本地优先、**通向**通用 agent 的工作台」）→
  现在能做什么（工作台 / AI loop / 任务 / 上下文 / 流式 / checkpoint / 后台调度 / 历史）→
  不能做与明确边界（不是通用 agent；标准工具消息只在内存 turns；checkpoint 是文本提示；
  幂等只盖继承 sig；四态状态机；审批只在应用内 / 无 OS 沙箱；历史坏档无 UI 提示；无签名…）→
  验证现状（3368 通过 / 2 跳过；Rust 只本机 mini-crate）→ 读哪几篇。
- `README.md`：顶部加「现状与边界先看 STATUS」；文档索引把 STATUS 放第一、PRODUCT 描述改为定位正本
  （旧状态表以 STATUS 为准）、AGENT-COORD 标「给协作者，不是入门材料」。
- `docs/PRODUCT.md`：顶部加 **2026-12-21 口径校正**（「通用 agent 应用」是方向不是现状，
  对外用「本地优先、通向通用 agent 的工作台」）；§1.1 一句话定位后加现状口径；§1.2 旧判据表
  标 ⚠️ 已过期（自 2026-12-03 未更新），仅作历史证据。
- `docs/ARCHITECTURE.md`：开头「设计定稿，待开工」改为「长期设计文档（2026-09-30 初稿；现状只认
  STATUS）」；layout-first 限定为引擎 / 版面层的设计口径，产品定位指向 PRODUCT / STATUS。
- 顺带修掉 `docs:check` 的红：ARCHITECTURE 两处 `<!-- facts -->` 规模行原先有 12 处不符
  （单测条数 / 文件数 / 逐文件条数 / 文件行数 / JS 体积 / Rust 条数）→ 两行重写成 2026-12-21
  实测的简洁事实行（单测 3370 条 / 181 文件、E2E 249 条、覆盖 ≥95%（实测 95.45%）、
  JS 843.12 kB、55 种卡、CI 4 个 job、Rust 276 条）；`node scripts/docs-check.mjs` 绿。

### 仍缺

- 只标了过期，没有重写 PRODUCT §1.2 / AGENT-APP-PIVOT 的状态表（大工程，留给后续）。
- 文档重复 / ARCH 8.9k 行拆分 / 其它历史数字残留未动；只是给了「先读 STATUS」的入口。

---

## 审计 P2-6（二）：全量 npm audit 归零 + 门禁扩到全量（2026-12-21）

> 第 P2-6（一）刀时 devDependencies 还有 5 条已知漏洞（vite critical、puppeteer-core /
> chromium-bidi / ws / zod high），当时只守了 `--omit=dev`。这一刀用 `npm audit fix` 把它们清掉了。

- `npm audit fix`（`package.json` 未改，`package-lock.json` 19 个 change / 34 个 add）：
  vite 8.3.1 → **8.4.5**、puppeteer-core 25.12.0 → **25.19.0**、
  chromium-bidi 17.0.2 → **157.0.8090-0**、ws 8.22.0 → **8.23.4**、zod 3.25.76 → **4.6.7**
  （另有 @puppeteer/browsers / rolldown / oxc / postcss 等同批小版本）。
- `npm audit`：**0 vulnerabilities**（info/low/moderate/high/critical 全 0）。
- `.github/workflows/ci.yml`：门禁从 `npm audit --omit=dev --audit-level=high` 扩到
  **全量 `npm audit --audit-level=high`**（全量已 0，退回去即红）；注释同步。
- 回退回归：`typecheck` ✅、`npx vitest run` **3368 通过 / 2 跳过**（3370 条 / 181 文件）、
  `vite build` ✅（vite 8.4.5 / rolldown）；构建变快（~0.25s），JS 体积 843.12 → **835.20 kB**
  → `docs-ARCHITECTURE` 两处 facts 数字同步更新，`node scripts/docs-check.mjs` 绿。

### 仍缺

- **E2E 未在本机跑**（puppeteer-core / chromium-bidi 换了版本，CI 的 verify job 会跑 E2E；
  本机没有 Chrome 运行环境）。
- `cargo audit` / SBOM 仍未做；desktop job 路径过滤未做。

---

## 审计 P2-6（三）：SBOM + cargo audit 现状（发现 21 个 Rust 依赖包有公告，未修）（2026-12-22）

- **SBOM**：新增 `scripts/sbom.mjs`（`npm run sbom`）→ 读 `package-lock.json` + `src-tauri/Cargo.lock`
  生成 CycloneDX 1.5 `sbom/modulo.cdx.json`（**812 个组件**：npm 148 / cargo 664，按 purl 排序，
  serial 由内容哈希得出；不联网、不改锁文件）。已入库（112K）；ci.yml verify job 在 docs:check 后
  `npm run sbom` 并 `upload-artifact` 为 `modulo-sbom`。
- **cargo audit 现状**：本机 `cargo install cargo-audit` 失败（crates 镜像 504 / 默认 rustc 1.75 太旧）。
  改用 OSV `querybatch` 扫 `src-tauri/Cargo.lock` 的 664 个 registry crate → **21 个包命中公告**：
  chrono、cookie、ctutils、glib、proc-macro-error、rustix、rustls、rustls-webpki、serde_json、tokio、
  url、webpki-root-certs、webpki-roots、zbus_names、zip（2.4.2 与 4.6.1 两条）、zstd、zstd-safe、
  zstd-sys、zvariant、zvariant_derive。
  - 用 rustup 的 cargo 1.98 跑 `cargo update`（新索引，exit 0）→ **Cargo.lock 无变化**：当前锁已在
    semver 兼容范围内最新；要修得跨 major 升 Tauri / gtk / rustls / zip 链，是单独一刀。
  - 因此 **cargo audit 门禁暂未接**（接了 CI 会红）；P2-6 的 cargo audit 一项仍未闭环。
- 验证：`npm run sbom` 本地跑通（812 组件）；`sbom/modulo.cdx.json` JSON 可解析。

---

## 审计 P2-6（四）：Rust 依赖升级 —— 21 个包公告降到 4 个（9 条）；cargo audit 门禁接入（2026-12-22）

- 用 rustup 的 cargo 1.98 + 临时 `CARGO_HOME`（直连 crates.io）在 `src-tauri` 副本里跑
  `cargo update`：**255 个包**升到 semver 兼容最新（crates 665 → 636），`Cargo.lock` 919+/1269-。
  更新后 OSV 复扫：**21 个包 → 4 个包（9 条公告）**。修掉 17 个（rustls / tokio / serde_json /
  chrono / url / rustix / cookie / zstd* / glib / zip 4.x 等）。
- 剩余 9 条都记在 **`src-tauri/.cargo/audit.toml`** 的 ignore（逐条理由）：
  - **zip 2.6.1 的 6 条 RUSTSEC**（2026-0367 / 0368 / 0369 / 0429 / 0545 / 0548）—— zip 只来自
    `sherpa-onnx-sys 1.13.8` 的 `[build-dependencies]`：构建期解我们自己下载 + sha256 钉死的归档，
    不接收用户 zip；修复在 zip **9.x**，而 sherpa-onnx-sys 仍要求 `^2` → 等它升级。
  - **3 条 unmaintained 警告**（不是漏洞）：zbus_names / zvariant / zvariant_derive
    （RUSTSEC-2026-0370 / 0371 / 0372），zbus 5.19 拉入（tauri-plugin-notification / keyring
    secret-service，Linux 用），无修复版本。
- 本机装到 cargo-audit 0.23（rustup cargo 1.98 + 临时 CARGO_HOME）：`cd src-tauri && cargo audit`
  在 ignore 配置下 **exit 0**（无 vulnerabilities found）；不带 ignore 时是 `6 vulnerabilities + 3 warnings`。
- CI 新增 **`audit` job**（ubuntu-latest，timeout 20）：checkout → rust stable →
  `cargo install cargo-audit --locked` → `cargo audit`（working-directory: src-tauri，读
  `.cargo/audit.toml`）。CI job 数 4 → **5**（ARCH facts 同步）；SBOM 重新生成 812 → **784 组件**
  （npm 148 / cargo 636）。

### 仍缺

- zip 2.x 的升级（等 sherpa-onnx 换 zip 9）；zbus / zvariant unmaintained 的上游替换。
- 本机无 Windows/cargo 全量构建：Cargo.lock 升级只过了 `cargo tree` / `cargo audit`，没有
  `cargo test` / `cargo build` 验证 —— 需 CI desktop job 真跑。
- E2E 未在本机跑（CI 有）。

---

## 审计 P2-6（五）：sherpa-onnx 1.13.8 → 2.0.4（zip 2.6.1 → 9.10.0），真实漏洞归零（2026-12-22）

- 在 `/tmp` 副本里把 `sherpa-onnx = "=2.0.4"`（保留 `default-features = false, features = ["shared"]`），
  cargo 1.98 `cargo update`：sherpa-onnx / sherpa-onnx-sys 2.0.4，**zip 2.6.1 → 9.10.0**，
  zstd 0.13→0.14，移除 xz2；`Cargo.lock` crates 637 → 620。
  crates.io dependencies API 确认：`sherpa-onnx-sys 2.0.4` 的 `[build-dependencies]` 改成了 `zip ^9`。
- OSV 复扫：只剩 `zbus_names` / `zvariant` / `zvariant_derive` 3 条 **unmaintained 警告**（无真实漏洞）。
  `.cargo/audit.toml` 删掉 zip 的 6 条 ignore，只留这 3 条。
- 本机 `cargo audit`（cargo-audit 0.23 + 缓存 advisory-db + `--no-fetch`）：exit 0，无 vulnerabilities。
- CI：`SHERPA_ONNX_VERSION` 1.13.8 → **2.0.4**；archive 名 + sha256 →
  `895a0160132486804490370626028fc97eac9c2fa3fcf6284b838ebbe4d15050`（取自 GitHub release API 的
  asset digest；asset 8,720,908 字节，HTTP 200 已探）。SBOM 重生成：**767 组件**（npm 148 / cargo 619）。

### 仍缺（风险）

- 推送前补强（2026-12-22）：重下 v2.0.4 预编译归档 → sha256 与 ci.yml 的 digest 一致
  （895a0160…），归档 9 项 = 2 个目录 + lib 下正好 7 个文件（3 .lib + 4 .dll，文件名与 CI 清单
  逐个对上）；读源码对比 1.13.8 vs 2.0.4：`get_result()` / `add_punctuation()` / VadModelConfig /
  OfflineRecognizerConfig / diarization config 的字段均在。**仍未编译。**
- **本机无法编译验证**：2.0.4 只做了符号存在检查（VoiceActivityDetector / OfflineRecognizer /
  OfflinePunctuation / OfflineSpeakerDiarization 仍在）；API 签名 / 预编译归档里 7 个文件是否
  仍在（CI 的 DLL 门禁硬编码 3 个 .lib + 4 个 .dll）—— 要 CI 的 Windows desktop job 真跑
  `cargo test` / `tauri build` / 安装包检查才知道。若 2.0.4 破坏兼容，回退此提交的 3 处
  （Cargo.toml / Cargo.lock / ci.yml 的 version+sha）。
- zbus 系 3 条 unmaintained 仍只能等上游；E2E 本机未跑（CI 有）。
