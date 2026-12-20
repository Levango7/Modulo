# 上下文预算 v2：contextWindow / maxOutputTokens / token-aware 裁剪（2026-12-20）

> 状态：**v2 已实现**（2026-12-20）。上游：`docs/reviews/2026-12-20-project-audit.md` §4.9；前作：
> `docs/design/USAGE-ACCOUNTING.md`（v1，已实现 —— 如实记录与展示）。
> v1 让我们知道「用了多少」；v2 要在**发出去之前**知道「够不够」。

## 一、这一刀做什么

1. **provider 两个可选数字**（tokens，留空 = 不知道 / 不启用）：
   - `contextWindow`：模型上下文窗口（1024–2,000,000）；
   - `maxOutputTokens`：单次回答上限（16–131,072，且必须小于 contextWindow）；
   - 读档 / 表单校验 / 序列化 / 增改全部走既有 `aiSettings` 清洗路径；老文档零变化。
2. **Rust 的 `max_tokens`**：只有 `maxOutputTokens` 配了才在 `chat_body` 里出现；
   `ai_summarize`（非流式）永远不带；没配时请求体逐字不变。
3. **离线 token 估算**：新纯模块 `src/vue/tokenBudget.ts`：
   - 逐码点启发式（不是 tokenizer）：ASCII 约 4 字符 / token，非 ASCII 1 字符 / token，
     每条消息 +4 开销；`estimateTokens` / `estimateMessagesTokens`；界面 / 文案一律称「估算」。
4. **token-aware 历史裁剪**：当 `contextWindow` 配了时，`agentTurn` 用
   `fitMessagesToWindow` 在不改历史原文的前提下，把「发给模型的历史字符预算」在
   `[最小 2000 字符, 用户 historyChars]` 之间二分，找到能塞进预算的最大一档：
   - 预算 = `contextWindow − 输出预留 − 工具 schema 估算`；
   - 输出预留 = `maxOutputTokens`（没配则 `DEFAULT_OUTPUT_RESERVE_TOKENS = 1024`）；
   - 估算包括 system、被保留的历史、工具 JSON、每条消息开销；
   - 未配 `contextWindow` ⇒ 走原逻辑（逐字不变，老行为）。
5. **超限提示**：二分到最小（2000 字符，`buildMessages` 的下限）仍塞不下 →
   `agentTurn` 在发请求**之前**抛错（气泡显示 error + 任务 failed、队列暂停），消息里给出
   估算 tokens、窗口、输出预留与可操作的改法；**不发请求**、不烧钱。
6. **测试**：tokenBudget 纯函数专用用例；aiSettings 新字段清洗；agentTurn 裁剪 / 超限路径；
   Rust request 的 `max_tokens` 开关。覆盖率棘轮把新模块纳入。

## 二、不做什么（v2 非目标）

- 不做真正的 tokenizer（tiktoken / 模型分词器）；启发式是**粗估**，UI 与报错文案必须写「估算」；
- 不做费用 / 价格 / 月预算（v3）；
- 不改 historyPolicy 的 MIN/MAX / 默认 8000 字符（仍是用户可配的「字符」预算）；
- 不自动改 provider 的 `maxOutputTokens` 去迎合窗口（用户配错是输入错误，提示改法）；
- 不做对历史原文的进一步摘要改写（仍是 `compactHistory` 的首尾摘录）；
- `ai_summarize` 仍不计 usage、不带 max_tokens。

## 三、公式与边界

```
allowedPromptTokens = contextWindow − outputReserve(maxOutputTokens ?? 1024)
estimate(messages, tools) = Σ estimateTokens(content) + 4 × 消息条数 + estimateTokens(JSON(tools))
fit：在 historyChars ∈ [0, 配置的 historyChars] 里二分找最大且 estimate ≤ allowedPromptTokens 的档
     （buildMessages 内部把 0 夹到 HISTORY_CHARS_MIN=2000，所以实际最小即 2000 字符）
若最小档仍超 ⇒ over=true，报错不发
```

- 估算值只用于**预算比较**，不是账单；`estimateTokens` 对 ASCII 偏保守（÷4 向上取整），对
  CJK 按 1 字 1 token（与主流模型相近，个别模型 1 字 ≈ 0.5–2 token 会有误差 —— 文档与提示写明）；
- 只看 `contextWindow` 是否配置来启用；**只配 `maxOutputTokens` 不会启用裁剪**（窗口未知），
  但 `max_tokens` 仍会发（会体现在 v1 的 usage / 以后成本里）；
- `buildMessages` 的字符预算语义不变（`historyCharsOf` 仍把 provider 值夹在 2000–200k），
  因此 token 预算用它作为搜索上界。

## 四、改动落点

| 文件 | 改动 |
|---|---|
| `src/vue/tokenBudget.ts`（新） | 估算、输出预留、`fitMessagesToWindow`、上下限常量 |
| `src/vue/aiSettings.ts` | `AiProvider.contextWindow?` / `maxOutputTokens?`；解析 / 序列化 / add / update；`checkDraft` 校验 |
| `src/vue/components/AiLabSection.vue` | 两个可选输入框（`data-ai-context-window` / `data-ai-max-output-tokens`） |
| `src/vue/agentTurn.ts` | 配了窗口时用 `fitMessagesToWindow` 组 messages；over ⇒ 抛错（不发请求） |
| `src-tauri/src/ai/settings.rs` | `ProviderCfg.max_output_tokens: Option<u32>`（serde default，old configs untouched） |
| `src-tauri/src/ai/request.rs` | `chat_body(..., max_tokens: Option<u32>)`；`Some(n>0)` 时加 `max_tokens` |
| `src-tauri/src/ai/openai_compat.rs` | `ai_chat` 传 `cfg.max_output_tokens` → `run_chat` → `chat_body`；summarize 传 None |
| `vitest.config.ts` | 新模块纳入受测层 + 逐文件地板 |
| `tests/vue/tokenBudget.test.ts`（新）、`aiSettings.test.ts`、`agentTurn.test.ts`、Rust request 测试 | 用例 |

## 五、验收判据

1. `estimateTokens('') === 0`；ASCII 4 字符 1 token；中文 1 字 1 token；混合与 emoji 可复现；
2. `fitMessagesToWindow`：未超预算时原样；超时二分到最大可容纳档并标 `over:false`；
   `toolTokens` 计入预算；窗口小于预留 ⇒ `over:true`；返回 `messages` 随 chars 单调；
3. `agentTurn`：配了 `contextWindow` 的超长历史请求被裁剪且仍发送、`messages` 总量下降；
   即使最小档也超 → 抛错显示「上下文窗口」、**零请求**、turn error；
   没配 `contextWindow` ⇒ 请求与改动前逐字一致；
4. `aiSettings`：两个字段 0 起往返；缺键不长字段；坏值丢弃；`checkDraft` 拒小数 / 越界 /
   maxOutputTokens ≥ contextWindow；
5. Rust：`chat_body(..., Some(128))` 出现 `max_tokens:128`；None 没有这个键；summarize 不带；
6. typecheck / build / 覆盖率门禁（新模块纳入）全绿（Rust 由 mini-crate 单测 + rustfmt 验证）。
