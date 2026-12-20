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

/** 预算状态：budget 非法 / 缺省 / <=0 一律按「不设上限」处理 */
export function budgetState(turns: readonly ChatTurn[], tokenBudget: number | null | undefined): BudgetState {
  const summary = usageSummary(turns)
  const budget =
    typeof tokenBudget === 'number' && Number.isFinite(tokenBudget) && tokenBudget > 0
      ? Math.floor(tokenBudget)
      : null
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
