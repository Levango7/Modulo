# 调度统一 · 第 2 小步：后台 agent 宿主 + 串行队列（2026-12-21，设计）

> 上游：`docs/reviews/2026-12-20-project-audit.md` P1-5「调度统一」。上一小步：cron 的
> 执行已落任务账本（`LOOP-V2.md` 第 4 刀），但仍自己 `invoke('ai_chat')`，没有工具 / 轮次 /
> usage ledger / 队列。

## 为什么不能直接把 cron 接到前台 `agentForeground.runTurn`

`agentForeground` 的 `turns` / `busy` / `providerId` / `streamConv` / `run`（审批 resolver）与
`deps.sessions.activeId` 是**用户当前对话**的一份状态：

- `runTurn` 把消息追加进 `turns` → 定时任务会写进用户正在看的对话；
- 它用 `deps.sessions.activeId` 去找/建任务 → `beginTask` 会 `reopen` 用户当前任务；
- `providerId` 是用户当前选择，cron 任务自己存了 `providerId`；
- 写工具的审批只经前台的 `resolveApproval(id)`，后台的审批没人能点；
- 前台 `busy` 时 `runTurn` 直接返回 —— 不能把「用户在聊天」当丢弃定时任务的理由。

所以「真正接到 agentTurn runTurn」= **为调度单独建一个后台宿主**（同一个 `createAgentForeground`
工厂、同一份 tasks/usageLedger/providers/actionExec/mcp，却有独立的 turns/run/busy/streamConv），
再用一个**并发度 1 的串行队列**把任务喂给它。

## 目标形态

```
cron 到点 / workflow 一步
        └─ runScheduled(prompt, providerId)   （替代直连 invoke ai_chat）
              └─ createScheduledRunner(host).run(...)   // FIFO，后台并发度 1
                    ├─ host.reset()（每次从空 turns 开始）
                    ├─ host.providerId = providerId
                    ├─ await host.runTurn(prompt, [], [], 'user')   // 真正的 agentTurn 循环
                    ├─ await busy === false（工具续轮 / 收尾总结都跑完）
                    └─ 读 turns 最后一条 assistant → { text, error?, conversationId? }
```

- 后台宿主自己会 `beginTask` → `tasks.start`（任务账本、usage、run.rounds、executedCalls
  全自动有）；cron 上一刀的 `tasks.start/settle/recordUsage/attachRun` 在走 runner 的分支
  **不再重复做**（只保留在 fallback / 找不到 provider 的路径）。
- 前台 busy 不阻塞后台队列；后台队列自己串行（同一时刻只跑一个后台 run）。
- 后台 host 用完即 `reset()`（清 turns / 会话指针），下一个任务不会接到上一个任务的上下文。

## 阶段

1. **（本刀）** `src/vue/scheduledAgent.ts`：`createScheduledRunner(host)` —— 串行队列、
   FIFO、`pending` / `running` 计数、每个 job resolve `{ text, error?, conversationId? }`、
   `runTurn` 抛错转成 error 结果（队列不因一个 job 抛死）、等待 `busy` 回 false。
   单测用假 host（独立 refs）验证：两次 submit 不并发、FIFO、失败不卡队列、空 turns 判定。
2. **（已完成，第 5 刀）** App.vue：`createAiSessions()`（后台独立）+ `createAgentForeground({...同 deps,
   sessions: bg, taskQueue: null, taskResume: null})` → `createScheduledRunner(host)` →
   在 cron / workflow 的 options 里注入 `runAgent`，去掉它们的直连 `ai_chat` 分支（保留测试 / 老调用方
   fallback）。当时先强制 `supportsTools=false`。
3. **（已完成，第 6 刀）** 后台工具开启：provider 原样 → 只读工具照跑；写工具挂起审批由
   `denyBackgroundApprovals(host)` 监听 `run.approvalCount` 立即 `flushApprovals()` 按拒绝收尾
   （复用 agentRun 的按拒绝语义，不冒充用户允许；回喂文案仍是 TOOL_DENY_TEXT）。
4. **（已完成，第 7 刀）** 后台审批推给 UI：`pendingScheduledApprovals(host.turns)` →
   App `provide('scheduledApprovals')` → **任务页「后台运行等你同意」**（允许 / 拒绝 按钮 →
   `scheduledHost.resolveApproval(id, ok)`）。删掉 `denyBackgroundApprovals` 的自动拒绝。
   仍缺：任务页才看得到（侧栏 badge 只数前台）；等审批时后台队列整条等待；无等待超时。
5. **（仍缺）** workflow 每步的任务链接与错误展示、后台与前台并发时的 chat 信号量 /
   限流策略、E2E。

## 验收（阶段 1）

- 同一 runner 连续 `run(a)` `run(b)`：a 未结束前 b 不开始；顺序 a→b；`pending` 计数正确；
- 每个 `run` 都 resolve（不 reject）；`runTurn` 抛错 → `{ text: '', error }`，后续 job 继续；
- `host.busy` 在 `runTurn` resolve 后仍为 true（工具续轮中）时，run 要等到 false 才读结果；
- 每次 run 前 `host.reset()`；`host.providerId` 被设为该 job 的 providerId；
- 结束时读最后一条 assistant 的 `content` / `status === 'error'` 的 `error`；conversationId 来自
  `host.currentConversationId()`。
