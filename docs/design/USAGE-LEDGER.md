# 本地用量台账 + 月预算（v3，2026-12-20）

> 状态：**v3 已实现**（2026-12-20）。前作：`USAGE-ACCOUNTING.md`（v1：单次调用 → TaskRun）、
> `TOKEN-BUDGET.md`（v2：事前估算与窗口裁剪）。
> v1 的任务用量会随任务被删 / 被上限挤出而消失，也只覆盖有任务 id 的调用；
> v3 用**独立的本地月台账**回答「这个月一共用了多少」。

## 一、这一刀做什么

1. **纯模块 `src/vue/usageLedger.ts`** + **存储胶水 `src/vue/useUsageLedger.ts`**：
   - 新落盘键 `modulo.usage.v1`（进 `DATA_KEYS`，否则桌面重启读不到）；
   - 文档形状：`{ schemaVersion: 1, months: { "YYYY-MM": {promptTokens, completionTokens,
     totalTokens, calls} }, budgetTokens?: number }`，**按本地月份**分桶（不是 UTC）；
   - 读档清洗：坏月份键 / 坏桶丢弃、数字只收非负整数并钳到 1e12、只留最近 12 个月；
     `budgetTokens` 只收 10,000–1,000,000,000 的整数，缺键 / 坏值不猜；
   - `addUsage(doc, atMs, usage)` 纯函数：当月累计（calls +1），跨月自动换桶并裁剪旧月份；
   - `withBudget(doc, n | null)`：设 / 清月预算（返回同引用 = 非法 / 无变化）；
   - `budgetStateOf(doc, nowMs)`：`{ used, budget, over, usedPercent }`，
     `over = 当月 totalTokens ≥ budget`（达到预算即算超），`usedPercent` 封顶 100；
   - `monthUsageOf(doc, nowMs)`：当月桶或 null（没有就是没有，不造 0）。
2. **全量计量**：`agentTurn` 收到 `usage` 事件时，除 task 累计外同时
   `deps.usageLedger?.record(ev.usage)` —— **没有任务 id 的纯聊天也计入月台账**；
   `agentForeground` → `App.vue` 把 App 级同一份 ledger 传下去 / `provide('usageLedger')`。
3. **展示与提示**（都只读 / 只写 v3 自己的文档）：
   - 设置 → 实验室「AI 模型服务」顶部显示 **本月累计**（复用 `usageText` 人话）；
     新增「月预算（tokens，可空）」输入 + 保存（`data-usage-budget`）；
     超预算时显示醒目提示（`data-usage-over`），写清这是**提示**不是硬拦截。
   - 任务页顶部同样显示本月累计 / 预算状态（`data-month-usage`）；
   - 没有任何数据时不显示 0（不装「读到了」）。
4. **测试**：`usageLedger.test.ts`（解析 / 清洗 / 跨月 / 裁剪 / 预算状态）、
   `useUsageLedger.test.ts`（落盘 + 重开读回 + 设预算）、agentTurn 的 usage 事件写 ledger；
   新模块进覆盖率棘轮。

## 二、不做什么

- **不做价格 / 金额**：没有可信的单价表，硬编码单价会给出假账单；v3 只记 tokens；
- **不做硬拦截**：超预算只警告，不阻止发送（硬停会让用户被自己的设置锁死，等有「本月还可用」的
  更好 UI 再说）；写清楚提示的性质；
- 不改 v1 的 usage 契约 / v2 的 token 预算；不把台账同步进备份 / 多端（`DATA_KEYS` 登记即可，
  与任务账本同一条取舍）；
- 不做历史回填：v3 上线前的任务用量不倒灌进月台账（之前没记月份，不编）；
- `ai_summarize` / cron / workflow 的 `ai_chat` 仍不计 usage（它们没有 `usage` 事件消费口，
  v1 已声明）；月台账只记前台 agentTurn 收到的 usage。

## 三、验收

1. 同月两次 record：tokens 相加、calls=2；跨月自动落新桶，旧桶保留（最近 12 个月，更早裁掉）；
2. 坏档：非 JSON / 缺 months / 非法月键 / 负数 / 小数 → 逐项丢弃或取整，不整份炸；
3. `budgetStateOf`：无预算 → over=false、usedPercent=null；达预算 → over=true、percent=100；
4. `createUsageLedger` 同一份 storage 重开读得回；`record` 不改别的月；`setBudget(null)` 清掉；
5. `agentTurn` 的 usage 事件：有任务时既进 TaskRun 也进 ledger；无任务时也进 ledger；
6. typecheck / build / 单测 / 覆盖率门禁全绿（Rust 无改动）。
