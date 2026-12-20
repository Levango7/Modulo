/**
 * 本地用量台账（v3，2026-12-20）。
 *
 * v1 的 `TaskRun.usage` 会随任务被删 / 被任务的 50 条上限挤掉而消失；v3 用一张独立的
 * 按月桶的本地台账回答「这个月一共用了多少」。它是**纯函数层**（读档清洗 / 累计 / 预算
 * 状态），存储胶水在 `useUsageLedger.ts`；不碰 UI / IPC。
 *
 * 只记 tokens，不记钱 —— 没有可信的单价表时硬算金额只会给出假账单。
 * 预算只是**提示**（`budgetStateOf().over`），这里不做硬拦截。
 */
import type { UsageDelta } from './tasks'

/** 落盘键（必须进 `DATA_KEYS`，否则桌面重启 get 恒为 null） */
export const USAGE_DOC_KEY = 'modulo.usage.v1'
/** 最多留多少个月（按月份键排序；新月份进来时裁掉最旧的） */
export const USAGE_MONTHS_KEEP = 12
/** 单个数字的钳制上限（防坏档 / 溢出） */
export const USAGE_TOKEN_MAX = 1_000_000_000_000
/** 月预算（tokens）的合法范围 */
export const USAGE_BUDGET_MIN = 10_000
export const USAGE_BUDGET_MAX = 1_000_000_000

export interface UsageMonth {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  calls: number
}

export interface UsageLedgerDoc {
  schemaVersion: 1
  /** 本地月份键 `YYYY-MM` → 该月累计 */
  months: Record<string, UsageMonth>
  /** 月预算（tokens）；缺省 = 没设 */
  budgetTokens?: number
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

/** 非负有限数 → 向下取整并钳到上限；其余（负数 / NaN / 字符串 / null）→ null */
function nonNegInt(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null
  return Math.min(USAGE_TOKEN_MAX, Math.floor(v))
}

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/

/** 本地时区的月份键（`new Date(ms)` 的 getFullYear / getMonth 就是本地口径） */
export function monthKeyOf(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function cleanMonth(v: unknown): UsageMonth | undefined {
  if (!isRec(v)) return undefined
  const promptTokens = nonNegInt(v.promptTokens)
  const completionTokens = nonNegInt(v.completionTokens)
  const totalTokens = nonNegInt(v.totalTokens)
  if (promptTokens === null || completionTokens === null || totalTokens === null) return undefined
  const calls = nonNegInt(v.calls)
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    calls: calls === null || calls < 1 ? 1 : calls,
  }
}

/** 月预算只收范围内的整数；缺键 / 坏值 / 越界 / 小数都不猜 */
export function cleanBudget(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v)) return undefined
  if (v < USAGE_BUDGET_MIN || v > USAGE_BUDGET_MAX) return undefined
  return v
}

export function emptyUsageLedger(): UsageLedgerDoc {
  return { schemaVersion: 1, months: {} }
}

/** 只留最近 `USAGE_MONTHS_KEEP` 个月（月份键按字典序即时间序） */
function pruneMonths(months: Record<string, UsageMonth>): Record<string, UsageMonth> {
  const keys = Object.keys(months).sort()
  if (keys.length <= USAGE_MONTHS_KEEP) return months
  const out: Record<string, UsageMonth> = {}
  for (const k of keys.slice(keys.length - USAGE_MONTHS_KEEP)) out[k] = months[k]!
  return out
}

/** 读档清洗：坏 JSON / 坏形状 → 空台账；坏月份键 / 坏桶逐项丢；只收最近 12 个月 */
export function parseUsageLedger(raw: string | null): UsageLedgerDoc {
  if (!raw) return emptyUsageLedger()
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch {
    return emptyUsageLedger()
  }
  if (!isRec(obj)) return emptyUsageLedger()
  const months: Record<string, UsageMonth> = {}
  if (isRec(obj.months)) {
    for (const [k, v] of Object.entries(obj.months)) {
      if (!MONTH_KEY.test(k)) continue
      const m = cleanMonth(v)
      if (!m) continue
      months[k] = m
    }
  }
  const kept = pruneMonths(months)
  const budget = cleanBudget(obj.budgetTokens)
  return {
    schemaVersion: 1,
    months: kept,
    ...(budget !== undefined ? { budgetTokens: budget } : {}),
  }
}

/** 序列化：只写点名字段（schemaVersion 固定 1） */
export function serializeUsageLedger(doc: UsageLedgerDoc): string {
  return JSON.stringify({
    schemaVersion: 1,
    months: doc.months,
    ...(doc.budgetTokens !== undefined ? { budgetTokens: doc.budgetTokens } : {}),
  })
}

/** 当月的桶；没有就是 null（不造 0） */
export function monthUsageOf(doc: UsageLedgerDoc, ms: number): UsageMonth | null {
  return doc.months[monthKeyOf(ms)] ?? null
}

/**
 * 记一次调用进「`ms` 所在的月」：三数与 calls 都累加（calls +1），钳到 `USAGE_TOKEN_MAX`。
 * 不改传入对象；跨月自动换桶；顺手裁掉超过 12 个月的最旧桶。
 */
export function addUsage(doc: UsageLedgerDoc, ms: number, usage: UsageDelta): UsageLedgerDoc {
  const key = monthKeyOf(ms)
  const prev = doc.months[key] ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0, calls: 0 }
  const add = (a: number, b: number): number => Math.min(USAGE_TOKEN_MAX, Math.max(0, a + b))
  const next: UsageMonth = {
    promptTokens: add(prev.promptTokens, usage.promptTokens),
    completionTokens: add(prev.completionTokens, usage.completionTokens),
    totalTokens: add(prev.totalTokens, usage.totalTokens),
    calls: add(prev.calls, 1),
  }
  return { ...doc, months: pruneMonths({ ...doc.months, [key]: next }) }
}

/**
 * 设 / 清月预算。`null` 清除（没设过时返回同引用）；
 * 非法数字（非整数 / 越界）或与现值相同 → 同引用（调用方据此跳过落盘）。
 */
export function withBudget(doc: UsageLedgerDoc, budget: number | null): UsageLedgerDoc {
  if (budget === null) {
    if (doc.budgetTokens === undefined) return doc
    const next = { ...doc }
    delete next.budgetTokens
    return next
  }
  const b = cleanBudget(budget)
  if (b === undefined || b === doc.budgetTokens) return doc
  return { ...doc, budgetTokens: b }
}

export interface BudgetState {
  used: UsageMonth | null
  budget: number | null
  /** 当月 totalTokens ≥ budget（达到预算即算超） */
  over: boolean
  /** 0–100 的整数百分比；无预算时为 null */
  usedPercent: number | null
}

/** 当月用量 / 预算状态。没有预算 → over=false、usedPercent=null；没有用量按 0 算百分比 */
export function budgetStateOf(doc: UsageLedgerDoc, ms: number): BudgetState {
  const used = monthUsageOf(doc, ms)
  const budget = doc.budgetTokens ?? null
  if (budget === null) return { used, budget: null, over: false, usedPercent: null }
  const total = used?.totalTokens ?? 0
  return {
    used,
    budget,
    over: total >= budget,
    usedPercent: Math.min(100, Math.round((total / budget) * 100)),
  }
}
