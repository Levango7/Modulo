/**
 * 上下文预算 v2 的纯函数（2026-12-20）。
 *
 * v1 的 usage 只是**事后**记账；这里是**事前**的粗估与裁剪：
 * - `estimateTokens` 是离线启发式（**不是 tokenizer**）：ASCII 约 4 字符 / token，
 *   其余码点 1 字符 / token，另加每条消息 4 token 的开销。它只用于**预算比较**，
 *   不是账单；UI 与报错一律称「估算」。
 * - `fitMessagesToWindow` 在给定的 `contextWindow` 下，对「历史字符预算」做二分：
 *   调用方给一个 build(historyChars) → 消息数组的纯回调，找到能塞进
 *   `contextWindow − 输出预留 − 工具 schema` 的最大一档；最小档仍超 ⇒ `over: true`。
 *   没配 `contextWindow` 的 provider 根本不调用这里（老行为逐字不变）。
 */

/** 上下文窗口的合法范围（tokens；给表单校验与读档清洗共用） */
export const CONTEXT_WINDOW_MIN = 1_024
export const CONTEXT_WINDOW_MAX = 2_000_000
/** 输出上限的合法范围（tokens） */
export const MAX_OUTPUT_TOKENS_MIN = 16
export const MAX_OUTPUT_TOKENS_MAX = 131_072
/** 没配 maxOutputTokens 时，从窗口里给回答预留的估算空间（tokens） */
export const DEFAULT_OUTPUT_RESERVE_TOKENS = 1_024
/** 每条消息的固定开销（角色、分隔等），粗略值 */
export const MESSAGE_OVERHEAD_TOKENS = 4

/**
 * 文本 → 估算 token 数。逐**码点**（不是 UTF-16 code unit）：
 * ASCII（< 0x80）累计后每 4 个算 1 token（向上取整）；非 ASCII 每个算 1 token。
 * 空串为 0。结果只用于预算比较、只增不减的确定性函数。
 */
export function estimateTokens(text: string): number {
  let ascii = 0
  let wide = 0
  for (const ch of text) {
    if (ch.codePointAt(0)! < 0x80) ascii += 1
    else wide += 1
  }
  return Math.ceil(ascii / 4) + wide
}

/** 一组消息的估算（含每条消息的固定开销）。不看 role —— 旧消息结构只有 content 是公共字段 */
export function estimateMessagesTokens(messages: readonly { content: string }[]): number {
  let total = 0
  for (const m of messages) total += estimateTokens(m.content) + MESSAGE_OVERHEAD_TOKENS
  return total
}

/** 回答的预留：配了 maxOutputTokens 就用它，否则用保守的默认值（1024） */
export function outputReserveTokens(maxOutputTokens?: number | null): number {
  return typeof maxOutputTokens === 'number' && Number.isFinite(maxOutputTokens) && maxOutputTokens > 0
    ? Math.floor(maxOutputTokens)
    : DEFAULT_OUTPUT_RESERVE_TOKENS
}

export interface FitWindowOptions {
  /** provider 配的上下文窗口（tokens）。只有调用方确认配了才进来 */
  contextWindow: number
  maxOutputTokens?: number | null
  /** 用户字符预算（historyCharsOf 的结果）—— 二分的上界 */
  configuredChars: number
  /** `estimateTokens(JSON.stringify(tools))`；没开工具就是 0 */
  toolTokens?: number
}

export interface FitWindowResult<M extends { content: string }> {
  messages: M[]
  /** 实际传给 build 的历史字符预算 */
  chars: number
  /** 估算的总输入（messages + 工具 schema） */
  promptTokens: number
  /** 允许的输入上限 = contextWindow − 输出预留（含工具 schema） */
  allowedTokens: number
  /** 最小档仍然超（调用方应当不发请求并给用户看原因） */
  over: boolean
}

/**
 * 在 contextWindow 内找最大可容纳的「历史字符预算」。
 *
 * `build(chars)` 必须是同一条纯构建（通常是 buildMessages 的闭包）——
 * 二分只改历史预算、不改 system / 工具 / 状态栏；估算随 chars 单调不减时结果稳定。
 * 预算比较用 `estimateMessagesTokens(messages) + toolTokens`。
 */
export function fitMessagesToWindow<M extends { content: string }>(
  build: (historyChars: number) => M[],
  opts: FitWindowOptions,
): FitWindowResult<M> {
  const allowedTokens = opts.contextWindow - outputReserveTokens(opts.maxOutputTokens)
  const toolTokens = opts.toolTokens ?? 0
  const evaluate = (chars: number): { messages: M[]; chars: number; promptTokens: number } => {
    const messages = build(chars)
    return { messages, chars, promptTokens: estimateMessagesTokens(messages) + toolTokens }
  }
  const top = evaluate(opts.configuredChars)
  if (top.promptTokens <= allowedTokens) return { ...top, allowedTokens, over: false }
  // 上界装不下：二分找「装得下的最大字符预算」；找不到 ⇒ 最小档也不行 ⇒ over
  let lo = 0
  let hi = opts.configuredChars
  let best: ReturnType<typeof evaluate> | null = null
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2)
    const ev = evaluate(mid)
    if (ev.promptTokens <= allowedTokens) {
      best = ev
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  if (best) return { ...best, allowedTokens, over: false }
  return { ...evaluate(0), allowedTokens, over: true }
}

/**
 * F-32：用量（token）与预算上限 v1 的纯判定层。
 *
 * 三条诚实口径（不要越界）：
 * 1. **只认服务端真正报出来的 `usage`**：不按字数估 token、不换算货币、不猜缺失字段
 *    （缺 total 但有 prompt+completion 时用两者精确相加）；没有 usage 的轮次记 unknown。
 * 2. **预算按当前会话内累计**：只统计当前 turns 里已成功收尾（done）且非摘要的助手轮；
 *    失败 / 流式中 / 摘要轮不计入（摘要走非流式接口、没有 usage）。
 * 3. **超限只拦「发起新请求」**：已开始的一轮（工具往返 / 自动续轮）不中途截断 ——
 *    这是 v1 的边界，不是「成本上限」的完整实现。
 */
import type { ChatTurn } from './aiChat'

/** 一轮请求的 token 用量（来自服务端 usage；字段缺失 = null） */
export interface TokenUsage {
  promptTokens: number | null
  completionTokens: number | null
  totalTokens: number | null
}

const asCount = (v: unknown): number | null =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null

/**
 * 归一一个线上 `usage` 对象：未知 / 非对象 / 三个字段全无效 → null（=没有用量）。
 * 字段名是 camelCase（Rust 事件契约）；坏值逐项变 null，不让一个坏字段毒掉整份。
 */
export function normalizeUsage(raw: unknown): TokenUsage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const promptTokens = asCount(o.promptTokens)
  const completionTokens = asCount(o.completionTokens)
  let totalTokens = asCount(o.totalTokens)
  if (totalTokens === null && promptTokens !== null && completionTokens !== null) {
    const sum = promptTokens + completionTokens
    totalTokens = Number.isSafeInteger(sum) ? sum : null
  }
  if (promptTokens === null && completionTokens === null && totalTokens === null) return null
  return { promptTokens, completionTokens, totalTokens }
}

export interface UsageSummary {
  /** 已确认用量之和（只含 totalTokens 可用的轮次） */
  total: number
  knownTurns: number
  unknownTurns: number
}

/** 当前 turns 里的 token 用量汇总（只算当前会话已 done 的非摘要助手轮） */
export function usageSummary(turns: readonly ChatTurn[]): UsageSummary {
  let total = 0
  let knownTurns = 0
  let unknownTurns = 0
  for (const t of turns) {
    if (t.role !== 'assistant' || t.status !== 'done' || t.summary) continue
    if (t.usage && t.usage.totalTokens !== null) {
      total += t.usage.totalTokens
      knownTurns += 1
    } else {
      unknownTurns += 1
    }
  }
  return { total, knownTurns, unknownTurns }
}

export interface BudgetState extends UsageSummary {
  budget: number | null
  /** 已确认用量 ≥ 上限 ⇒ 拒绝发起新请求 */
  over: boolean
  /** 已到 80% 但未超 ⇒ 提前提醒 */
  near: boolean
}

const asBudget = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : null

/** 预算状态：budget 非法 / 缺省 / <=0 一律按「不设上限」处理 */
export function budgetState(turns: readonly ChatTurn[], tokenBudget: number | null | undefined): BudgetState {
  const summary = usageSummary(turns)
  const budget = asBudget(tokenBudget)
  const over = budget !== null && summary.total >= budget
  const near = budget !== null && !over && summary.total >= budget * 0.8
  return { ...summary, budget, over, near }
}

/** 控件行上的用量短句；没有可说的（无预算、无轮次）返回 null 不占地方 */
export function tokenNoteText(s: BudgetState): string | null {
  if (s.budget === null && s.knownTurns === 0 && s.unknownTurns === 0) return null
  const unknown = s.unknownTurns > 0 ? `（${s.unknownTurns} 轮未返回用量）` : ''
  if (s.budget === null) {
    if (s.knownTurns === 0) return `用量未知：${s.unknownTurns} 轮未返回 usage`
    return `已用 ${s.total} token${unknown}`
  }
  const tail = s.over ? ' · 已达上限' : s.near ? ' · 接近上限' : ''
  if (s.knownTurns === 0 && s.unknownTurns > 0) {
    return `用量未知 / 上限 ${s.budget} token${unknown}${tail}`
  }
  return `已用 ${s.total} / ${s.budget} token${unknown}${tail}`
}

/** 超预算时给用户的人话理由；未超返回 null */
export function budgetBlockedReason(s: BudgetState): string | null {
  if (!s.over) return null
  const unknown = s.unknownTurns > 0 ? `，另有 ${s.unknownTurns} 轮未返回 usage` : ''
  return `本会话 token 已用 ${s.total} / 上限 ${s.budget}${unknown} —— 请到设置里提高上限，或开一段新对话再继续`
}

/** F-34：历史里全部会话的 usage 汇总（由 Rust `ai_usage_stats` 按 since 月界算） */
export interface GlobalUsageStats {
  /** 全部历史 assistant 消息的已确认 token 之和 */
  totalTokens: number
  /** ts >= since（本月起点）的 assistant 消息已确认 token 之和 */
  sinceTokens: number
  knownMessages: number
  unknownMessages: number
}

export function normalizeUsageStats(raw: unknown): GlobalUsageStats | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const totalTokens = asCount(o.totalTokens)
  const sinceTokens = asCount(o.sinceTokens)
  const knownMessages = asCount(o.knownMessages)
  const unknownMessages = asCount(o.unknownMessages)
  if (totalTokens === null || sinceTokens === null || knownMessages === null || unknownMessages === null) {
    return null
  }
  return { totalTokens, sinceTokens, knownMessages, unknownMessages }
}

/** 本机时区的「本月起点」Unix 秒（给 Rust `ai_usage_stats` 的 since） */
export function monthStartSec(nowMs: number): number {
  const d = new Date(nowMs)
  return Math.floor(new Date(d.getFullYear(), d.getMonth(), 1).getTime() / 1000)
}

export interface GlobalBudgetState {
  globalBudget: number | null
  monthlyBudget: number | null
  globalOver: boolean
  monthlyOver: boolean
  globalNear: boolean
  monthlyNear: boolean
}

/** F-34：全局 / 月度预算状态（stats=null 时不可核验，over 一律 false 由文案层说「未加载」） */
export function globalBudgetState(
  stats: GlobalUsageStats | null,
  globalBudget: number | null | undefined,
  monthlyBudget: number | null | undefined,
): GlobalBudgetState {
  const g = asBudget(globalBudget)
  const m = asBudget(monthlyBudget)
  const total = stats?.totalTokens ?? 0
  const since = stats?.sinceTokens ?? 0
  const globalOver = stats !== null && g !== null && total >= g
  const monthlyOver = stats !== null && m !== null && since >= m
  const globalNear = stats !== null && g !== null && !globalOver && total >= g * 0.8
  const monthlyNear = stats !== null && m !== null && !monthlyOver && since >= m * 0.8
  return { globalBudget: g, monthlyBudget: m, globalOver, monthlyOver, globalNear, monthlyNear }
}

/** F-34：控件行上的全局 / 月度用量短句；没设任何全局预算返回 null */
export function globalBudgetNote(stats: GlobalUsageStats | null, s: GlobalBudgetState): string | null {
  if (s.globalBudget === null && s.monthlyBudget === null) return null
  const parts: string[] = []
  const unknown = stats && stats.unknownMessages > 0 ? `（${stats.unknownMessages} 条无 usage）` : ''
  if (s.globalBudget !== null) {
    const tail = s.globalOver ? ' · 已达上限' : s.globalNear ? ' · 接近上限' : ''
    parts.push(
      stats
        ? `全局 ${stats.totalTokens} / ${s.globalBudget} token${unknown}${tail}`
        : `全局用量未加载 / 上限 ${s.globalBudget} token`,
    )
  }
  if (s.monthlyBudget !== null) {
    const tail = s.monthlyOver ? ' · 已达上限' : s.monthlyNear ? ' · 接近上限' : ''
    parts.push(
      stats
        ? `本月 ${stats.sinceTokens} / ${s.monthlyBudget} token${unknown}${tail}`
        : `本月用量未加载 / 上限 ${s.monthlyBudget} token`,
    )
  }
  return parts.join(' · ')
}

/** F-34：全局 / 月度预算超限（或已设预算但统计未加载）时的拒绝理由；否则 null */
export function globalBudgetBlockedReason(
  stats: GlobalUsageStats | null,
  s: GlobalBudgetState,
): string | null {
  if (s.globalBudget === null && s.monthlyBudget === null) return null
  if (stats === null) {
    return '全局/月度 token 预算已设，但用量统计还没加载好 —— 稍等重试，或到设置里提高上限'
  }
  const suffix = ' —— 请到设置里提高上限，或开一段新对话再继续'
  if (s.globalOver) {
    return `全局 token 已用 ${stats.totalTokens} / 上限 ${s.globalBudget}${suffix}`
  }
  if (s.monthlyOver) {
    return `本月 token 已用 ${stats.sinceTokens} / 上限 ${s.monthlyBudget}${suffix}`
  }
  return null
}

/** F-34：费用估算的单价配置（每百万 token，币种为展示单位；不做汇率换算） */
export interface PriceConfig {
  currency: 'CNY' | 'USD'
  inputPerM: number
  outputPerM: number
}

/**
 * F-34：当前会话的估算费用（按配置单价算；需要 promptTokens 与 completionTokens 都有值）。
 * 返回 null = 没有可算的轮次；cost=0 且 unknownTurns>0 也如实返回供文案说明。
 * 这是估算：单价由用户填，实际计费以服务商账单为准。
 */
export function usageCost(
  turns: readonly ChatTurn[],
  price: PriceConfig,
): { cost: number; turns: number; unknownTurns: number } | null {
  if (!Number.isFinite(price.inputPerM) || !Number.isFinite(price.outputPerM)) return null
  if (price.inputPerM < 0 || price.outputPerM < 0) return null
  let cost = 0
  let priced = 0
  let unknownTurns = 0
  for (const t of turns) {
    if (t.role !== 'assistant' || t.status !== 'done' || t.summary) continue
    const p = t.usage?.promptTokens
    const c = t.usage?.completionTokens
    if (p === null || p === undefined || c === null || c === undefined) {
      unknownTurns += 1
      continue
    }
    cost += (p * price.inputPerM + c * price.outputPerM) / 1_000_000
    priced += 1
  }
  return priced === 0 && unknownTurns === 0 ? null : { cost, turns: priced, unknownTurns }
}
