import { describe, expect, it } from 'vitest'
import {
  USAGE_BUDGET_MAX,
  USAGE_BUDGET_MIN,
  USAGE_MONTHS_KEEP,
  USAGE_TOKEN_MAX,
  addUsage,
  budgetStateOf,
  cleanBudget,
  emptyUsageLedger,
  monthKeyOf,
  monthUsageOf,
  parseUsageLedger,
  serializeUsageLedger,
  withBudget,
  type UsageLedgerDoc,
  type UsageMonth,
} from '../../src/vue/usageLedger'
import type { UsageDelta } from '../../src/vue/tasks'

/**
 * 本地用量台账（v3）：按月桶的累计、读档清洗、月预算状态。
 * 全是纯函数 —— 坏档逐项丢弃、不整份炸；月份按**本地时区**算（Date 的 getFullYear/getMonth）。
 */

const at = (y: number, m: number, d = 15): number => new Date(y, m - 1, d, 12, 0, 0).getTime()
const delta = (p: number, c: number, t = p + c): UsageDelta => ({
  promptTokens: p,
  completionTokens: c,
  totalTokens: t,
})
const month = (p: number, c: number, t: number, calls = 1): UsageMonth => ({
  promptTokens: p,
  completionTokens: c,
  totalTokens: t,
  calls,
})

describe('monthKeyOf：本地月份键', () => {
  it('补零；年 / 月边界按本地时间；12 月 31 日仍是本月', () => {
    expect(monthKeyOf(new Date(2026, 0, 5, 0, 0, 0).getTime())).toBe('2026-01')
    expect(monthKeyOf(new Date(2026, 11, 31, 23, 59, 59).getTime())).toBe('2026-12')
    expect(monthKeyOf(new Date(2027, 0, 1, 0, 0, 0).getTime())).toBe('2027-01')
    expect(monthKeyOf(at(2024, 2, 29))).toBe('2024-02')
  })
})

describe('parseUsageLedger / serializeUsageLedger：坏档逐项清洗', () => {
  it('空 / 坏 JSON / 非对象 → 空台账', () => {
    expect(parseUsageLedger(null)).toEqual(emptyUsageLedger())
    expect(parseUsageLedger('')).toEqual(emptyUsageLedger())
    expect(parseUsageLedger('{oops')).toEqual(emptyUsageLedger())
    expect(parseUsageLedger('[]')).toEqual(emptyUsageLedger())
    expect(parseUsageLedger('42')).toEqual(emptyUsageLedger())
    expect(parseUsageLedger('{}')).toEqual(emptyUsageLedger())
    expect(parseUsageLedger('{"months":[]}')).toEqual(emptyUsageLedger())
  })

  it('坏月份键 / 坏桶丢；小数向下取整、缺 calls 或 calls=0 按 1；越界数字钳到上限', () => {
    const raw = JSON.stringify({
      months: {
        '2026-13': month(1, 1, 2),
        bad: month(1, 1, 2),
        '2026-12': 'nope',
        '2026-11': { promptTokens: -1, completionTokens: 2, totalTokens: 3, calls: 2 },
        '2026-10': { promptTokens: 1, totalTokens: 3, calls: 2 },
        '2026-09': { promptTokens: 1, completionTokens: 2, calls: 2 },
        '2026-08': { promptTokens: 1, completionTokens: 2, totalTokens: 3, calls: 0 },
        '2026-07': { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
        '2026-06': {
          promptTokens: USAGE_TOKEN_MAX + 100,
          completionTokens: 7.9,
          totalTokens: USAGE_TOKEN_MAX * 2,
          calls: USAGE_TOKEN_MAX + 2,
        },
      },
    })
    const doc = parseUsageLedger(raw)
    expect(Object.keys(doc.months).sort()).toEqual(['2026-06', '2026-07', '2026-08'])
    expect(doc.months['2026-07']).toEqual(month(1, 2, 3, 1))
    expect(doc.months['2026-08']).toEqual(month(1, 2, 3, 1))
    expect(doc.months['2026-06']).toEqual({
      promptTokens: USAGE_TOKEN_MAX,
      completionTokens: 7,
      totalTokens: USAGE_TOKEN_MAX,
      calls: USAGE_TOKEN_MAX,
    })
    expect(doc.months['2026-11']).toBeUndefined() // 负数 → 整桶丢
    expect(doc.months['2026-10']).toBeUndefined() // 缺 completion
    expect(doc.months['2026-09']).toBeUndefined() // 缺 total
    expect(doc.months['2026-12']).toBeUndefined()
    expect(doc.months['2026-13']).toBeUndefined()
    expect(doc.months.bad).toBeUndefined()
  })

  it('只留最近 12 个月（月份键排序后取尾部）；budgetTokens 只收范围内整数', () => {
    const months: Record<string, UsageMonth> = {}
    for (let i = 0; i < 14; i++) {
      const d = new Date(2025, i, 10)
      months[`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`] = month(i + 1, 0, i + 1)
    }
    months['2026-03'] = month(9, 9, 18)
    const doc = parseUsageLedger(JSON.stringify({ months, budgetTokens: 500_000 }))
    expect(Object.keys(doc.months)).toHaveLength(USAGE_MONTHS_KEEP)
    expect(doc.months['2025-01']).toBeUndefined()
    expect(doc.months['2025-02']).toBeUndefined()
    expect(doc.months['2025-03']).toBeUndefined()
    expect(doc.months['2025-04']).toBeDefined()
    expect(doc.months['2026-03']).toEqual(month(9, 9, 18, 1))
    expect(doc.budgetTokens).toBe(500_000)
    for (const bad of [undefined, null, '500000', 9_999, USAGE_BUDGET_MAX + 1, 100_000.5, Number.NaN]) {
      const raw = JSON.stringify({ months: {}, budgetTokens: bad })
      expect(parseUsageLedger(raw).budgetTokens, String(bad)).toBeUndefined()
    }
  })

  it('序列化只写点名字段、预算可缺省；往返一致', () => {
    const doc: UsageLedgerDoc = { schemaVersion: 1, months: { '2026-12': month(10, 5, 15) } }
    expect(parseUsageLedger(serializeUsageLedger(doc))).toEqual(doc)
    expect(JSON.parse(serializeUsageLedger(doc))).not.toHaveProperty('budgetTokens')
    const withB = withBudget(doc, 100_000)
    expect(parseUsageLedger(serializeUsageLedger(withB))).toEqual(withB)
    expect(JSON.parse(serializeUsageLedger(withB)).budgetTokens).toBe(100_000)
  })
})

describe('addUsage：按月累计、换桶、裁剪', () => {
  it('同月累加三数与 calls；跨月进新桶；不改原对象', () => {
    const start = emptyUsageLedger()
    const a = addUsage(start, at(2026, 12), delta(100, 20))
    expect(start.months).toEqual({})
    const b = addUsage(a, at(2026, 12), delta(50, 5))
    expect(monthUsageOf(b, at(2026, 12))).toEqual(month(150, 25, 175, 2))
    const c = addUsage(b, at(2027, 1), delta(7, 3))
    expect(monthUsageOf(c, at(2026, 12))).toEqual(month(150, 25, 175, 2))
    expect(monthUsageOf(c, at(2027, 1))).toEqual(month(7, 3, 10, 1))
    expect(monthUsageOf(c, at(2027, 2))).toBeNull()
  })

  it('钳到 USAGE_TOKEN_MAX；超过 12 个月裁最旧', () => {
    let doc = addUsage(emptyUsageLedger(), at(2026, 12), {
      promptTokens: USAGE_TOKEN_MAX,
      completionTokens: USAGE_TOKEN_MAX,
      totalTokens: USAGE_TOKEN_MAX,
    })
    doc = addUsage(doc, at(2026, 12), delta(1, 1, 2))
    expect(monthUsageOf(doc, at(2026, 12))).toEqual({
      promptTokens: USAGE_TOKEN_MAX,
      completionTokens: USAGE_TOKEN_MAX,
      totalTokens: USAGE_TOKEN_MAX,
      calls: 2,
    })
    let many = emptyUsageLedger()
    for (let i = 0; i < USAGE_MONTHS_KEEP + 2; i++) {
      const d = new Date(2025, i, 10).getTime()
      many = addUsage(many, d, delta(1, 1, 2))
    }
    expect(Object.keys(many.months)).toHaveLength(USAGE_MONTHS_KEEP)
    expect(many.months[monthKeyOf(new Date(2025, 0, 10).getTime())]).toBeUndefined()
    expect(many.months[monthKeyOf(new Date(2025, 1, 10).getTime())]).toBeUndefined()
  })
})

describe('月预算：cleanBudget / withBudget / budgetStateOf', () => {
  it('cleanBudget 只收范围内整数', () => {
    expect(cleanBudget(USAGE_BUDGET_MIN)).toBe(USAGE_BUDGET_MIN)
    expect(cleanBudget(USAGE_BUDGET_MAX)).toBe(USAGE_BUDGET_MAX)
    for (const bad of [undefined, null, '10000', USAGE_BUDGET_MIN - 1, USAGE_BUDGET_MAX + 1, 50_000.5, Number.NaN]) {
      expect(cleanBudget(bad), String(bad)).toBeUndefined()
    }
  })

  it('withBudget：设 / 同值同引用 / 非法同引用 / 清（无预算时同引用）', () => {
    const base = emptyUsageLedger()
    const set = withBudget(base, 500_000)
    expect(set.budgetTokens).toBe(500_000)
    expect(base.budgetTokens).toBeUndefined()
    expect(withBudget(set, 500_000)).toBe(set)
    expect(withBudget(set, 1)).toBe(set)
    expect(withBudget(set, 100_000.5)).toBe(set)
    const cleared = withBudget(set, null)
    expect(cleared.budgetTokens).toBeUndefined()
    expect(withBudget(cleared, null)).toBe(cleared)
  })

  it('budgetStateOf：无预算 / 无用量 / 达预算 / 超预算（百分比封顶 100）', () => {
    const used = addUsage(emptyUsageLedger(), at(2026, 12), delta(150, 50))
    const noBudget = budgetStateOf(used, at(2026, 12))
    expect(noBudget).toEqual({ used: month(150, 50, 200), budget: null, over: false, usedPercent: null })
    const budgeted = withBudget(used, 100_000)
    expect(budgetStateOf(budgeted, at(2026, 12))).toEqual({
      used: month(150, 50, 200),
      budget: 100_000,
      over: false,
      usedPercent: 0,
    })
    const empty = withBudget(emptyUsageLedger(), 50_000)
    expect(budgetStateOf(empty, at(2026, 12))).toEqual({
      used: null,
      budget: 50_000,
      over: false,
      usedPercent: 0,
    })
    const atBudget = addUsage(empty, at(2026, 12), delta(40_000, 10_000))
    expect(budgetStateOf(atBudget, at(2026, 12))).toMatchObject({ over: true, usedPercent: 100 })
    const over = addUsage(atBudget, at(2026, 12), delta(100_000, 0))
    expect(budgetStateOf(over, at(2026, 12))).toMatchObject({ over: true, usedPercent: 100 })
  })
})
