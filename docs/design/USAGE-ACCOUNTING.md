# 用量计量 v1（2026-12-20）

> 状态：**v1 已实现**（2026-12-20，审计分支 `audit/agent-review-1220`）。
> 上游缺口：`docs/reviews/2026-12-20-project-audit.md` §4.9。
> 目标是把「上下文 / token 解析与控制」从 0 到 0.5：**先诚实记录模型说用了多少**，
> 不急着做价格、预算与窗口。没有计量就没有后面所有控制。

## 一、这一刀做什么（v1 范围）

1. **Rust 解析 provider 的 `usage`**（OpenAI 兼容末块常见：
   `usage: {prompt_tokens, completion_tokens, total_tokens}`），转成契约事件
   `{"t":"usage","usage":{"promptTokens":…,"completionTokens":…,"totalTokens":…}}`。
   只在服务端真的返回时发；不编造数字。
2. **按 provider 的可选开关请求 usage**：设置里新增「流式用量（usage）」勾选框，
   对应 provider 字段 `streamUsage: true`。开时 `chat_body` 带
   `stream_options: { include_usage: true }`；默认关（老配置与不支持该字段的网关零变化）。
   即使开关没开，服务端若自己带了 usage，也照常解析。
3. **按运行累计**：`TaskRun.usage = {promptTokens, completionTokens, totalTokens, calls}`。
   一次「运行」（run）里的多次模型调用（工具续轮、自纠补轮）累加。
   读档清洗：坏形状整个丢弃；上限 `RUN_USAGE_MAX = 1e12`；`calls` 缺省按 1 计。
4. **展示**：任务页每次运行的头部显示该 run 的用量；任务行显示所有 run 的累计用量。
   没有数据时不显示（不显示 0 装作知道）。
5. **测试**：Rust 契约 / SSE / 请求体三处单测；TS `aiChat` / `tasks` / `agentTurn` /
   `aiSettings` 各补单测。不新增 E2E（已有 TaskPanel 的 E2E 不破坏即可）。

## 二、不做什么（v1 明确的非目标）

- 不做价格 / 费用（没有可靠的价目表，也避免把错误单价当事实）；
- 不做月预算、上下文窗口配置与 token-aware 预算（下次切片）；
- 不改 `historyPolicy` / `compactHistory`；
- 不改 `ai_summarize` 的 usage（它是一次性摘要，暂不进任务账本）；
- 不解析 `cached_tokens` / reasoning tokens 等扩展字段（先忽略未知字段）；
- 不因 usage 改变任何预算行为 —— v1 只是**如实记录与展示**。

## 三、契约

```jsonc
// 新增 AiEvent 变体（events.rs 的黄金测试逐字锁死）
{ "t": "usage", "usage": { "promptTokens": 120, "completionTokens": 30, "totalTokens": 150 } }

// TaskRun 新增字段（旧档没有 = 无用量，逐字兼容）
"usage": { "promptTokens": 100, "completionTokens": 25, "totalTokens": 125, "calls": 1 }
```

- 一帧 SSE 可能**只有 usage、没有 choices/delta**（OpenAI `include_usage` 的末块就是这样）。
  `parse_sse_data_line` 不能再因 `choices` 为空返回 `None` —— 这是本次要改的解析形状。
- `usage` 三个数字允许缺省/坏值：缺省按 0；整条全是坏形状则不产事件（不产 usage 帧）。
  `total_tokens` 缺省时用 prompt + completion 补齐；`calls` 每次 record 加 1。
- wire 字段是 camelCase（与现有 AiEvent 一致）；Rust 结构体是 snake_case + `rename_all`。
- `stream_options` 只在 `streamUsage === true` 时出现；`ai_summarize` 永不带（非流式）。

## 四、改动落点（逐文件）

| 文件 | 改动 |
|---|---|
| `src-tauri/src/ai/events.rs` | `TokenUsage` 结构 + `AiEvent::Usage` + 黄金测试 |
| `src-tauri/src/ai/sse.rs` | `SseFrame.usage`；Wire `usage` 解析；choices 为空但 usage 有值时也返回帧 |
| `src-tauri/src/ai/request.rs` | `chat_body(..., stream_usage: bool)`；带 `stream_options` |
| `src-tauri/src/ai/settings.rs` | `ProviderCfg.stream_usage`（serde default false）+ `ProviderView.stream_usage` |
| `src-tauri/src/ai/openai_compat.rs` | `ai_chat` 传 `cfg.stream_usage` → `run_chat`；发 `AiEvent::Usage` |
| `src/vue/aiChat.ts` | `TokenUsage` 类型、`AiEvent` 新变体、`normalizeEvent` 校验 + 测试 |
| `src/vue/tasks.ts` | `RunUsage`、`cleanRunUsage`、`addRunUsage`、`taskUsageTotal`、`usageText` |
| `src/vue/useTasks.ts` | `recordUsage(taskId, usage)` |
| `src/vue/agentTurn.ts` | `onStreamEvents` 收到 `usage` → `tasks.recordUsage(turnTaskId, …)` |
| `src/vue/aiSettings.ts` | `AiProvider.streamUsage?` + 解析 / 序列化 / add / update |
| `src/vue/components/AiLabSection.vue` | 勾选框（默认不勾） |
| `src/vue/components/TaskPanel.vue` | run 行显示用量 + 任务行显示累计 |

## 五、验收判据

1. Rust 黄金测试出现 `usage` 事件逐字形状；`parse_sse_data_line` 对
   `data: {"choices":[],"usage":{...}}` 返回带 usage 的帧；`request::chat_body(..., true)`
   出现 `stream_options.include_usage` 且 `false` 时没有该字段。
2. TS `normalizeEvent({t:'usage',...})` 产出合法 usage；坏数字回 0；
   未知/坏形状不产事件；`applyEvent` 不因 usage 改气泡。
3. `addRunUsage` 对同一 run 累加、`calls` 累加；找不到任务/没有 run 返回原引用；
   `parseTasksDoc` 丢坏 usage、旧档无 usage 照常读、上限截断。
4. `agentTurn` 收到 usage 事件调用 `tasks.recordUsage`（带当前 task id），
   多轮 / 补轮都落到同一条任务本次 run。
5. `typecheck` 干净；全量 vitest 通过且覆盖率门禁不掉。
6. 无 usage 数据（服务端没返回 / 开关未开）时界面不显示用量，不制造 0。

## 六、后续（不在本次）

- **2026-12-20 后续**：`contextWindow` / `maxOutputTokens` / token-aware 裁剪已作为 v2 落地，
  见 [TOKEN-BUDGET.md](TOKEN-BUDGET.md)；本地月台账 + 月预算（仅提示）作为 v3 落地，
  见 [USAGE-LEDGER.md](USAGE-LEDGER.md)。成本表 / 费用上限仍未做。
  本节下面几行写于 v1 时点，保留作历史。

- v2：provider `contextWindow` + `maxOutputTokens`；`max_tokens` 只在配置了时发；
- v2：请求前预算检查 + 超限提示；按 token 压缩 / 裁剪；
- v3：本地月累计、成本表（需可维护价目）、费用上限；
- 以上都要等 v1 的真实 usage 数据出现之后再定阈值。
