import { describe, expect, it } from 'vitest'
import { createUsageLedger } from '../../src/vue/useUsageLedger'
import { memoryStorage } from '../../src/vue/store'
import { USAGE_DOC_KEY } from '../../src/vue/usageLedger'

/**
 * v3 本地用量台账的存储胶水：构造读档、每次变更落盘、重开读得回。
 * 清洗 / 累计 / 预算状态在 usageLedger.test.ts 钉死，这里只钉「盘 ⇄ ref 这座桥」。
 */

const at = (y: number, m: number, d = 15): number => new Date(y, m - 1, d, 12, 0, 0).getTime()
const delta = (p: number, c: number) => ({ promptTokens: p, completionTokens: c, totalTokens: p + c })

describe('createUsageLedger：record 落盘与重开', () => {
  it('不传 now 时用系统时钟（Date.now）：record 落进当前月', () => {
    const api = createUsageLedger(memoryStorage())
    api.record(delta(1, 1))
    expect(api.month.value?.totalTokens).toBe(2)
  })

  it('同一月两次 record 累加；重开读得回；换月后 month 反映新月份', () => {
    const storage = memoryStorage()
    let clock = at(2026, 12)
    const api = createUsageLedger(storage, () => clock)
    api.record(delta(100, 20))
    api.record(delta(50, 5))
    expect(api.month.value).toEqual({ promptTokens: 150, completionTokens: 25, totalTokens: 175, calls: 2 })
    const reopened = createUsageLedger(storage, () => at(2026, 12))
    expect(reopened.month.value).toEqual({
      promptTokens: 150,
      completionTokens: 25,
      totalTokens: 175,
      calls: 2,
    })
    // 显式时间戳：记到别的月，不改「当前月」的读数
    api.record(delta(7, 3), at(2027, 1))
    expect(api.month.value?.totalTokens).toBe(175)
    expect(api.doc.value.months['2027-01']).toEqual({
      promptTokens: 7,
      completionTokens: 3,
      totalTokens: 10,
      calls: 1,
    })
    clock = at(2027, 1)
    // computed 以 doc 为依赖：跨月后要有一次 doc 变化（这里是一次新记录）才重算；
    // 这一次 record 不传 atMs，用的正是新时钟 → 落到 2027-01 的桶
    api.record(delta(1, 1))
    expect(api.month.value).toEqual({ promptTokens: 8, completionTokens: 4, totalTokens: 12, calls: 2 })
  })

  it('构造时读档清洗：坏 JSON → 空台账（不抛）', () => {
    const storage = memoryStorage()
    storage.set(USAGE_DOC_KEY, '{oops')
    const api = createUsageLedger(storage, () => at(2026, 12))
    expect(api.month.value).toBeNull()
    expect(api.state.value).toEqual({ used: null, budget: null, over: false, usedPercent: null })
  })
})

describe('createUsageLedger：月预算', () => {
  it('设预算落盘、state 随之变化；超预算 over=true；同值 / 非法不写盘；null 清除', () => {
    const storage = memoryStorage()
    const api = createUsageLedger(storage, () => at(2026, 12))
    expect(api.setBudget(10_000)).toBe(true)
    expect(api.state.value.budget).toBe(10_000)
    expect(api.state.value.usedPercent).toBe(0)
    api.record(delta(15_000, 5_000))
    expect(api.state.value.over).toBe(true)
    expect(api.state.value.usedPercent).toBe(100)
    const reopened = createUsageLedger(storage, () => at(2026, 12))
    expect(reopened.state.value.budget).toBe(10_000)
    expect(reopened.state.value.over).toBe(true)
    // 同值 / 非法：返回 false 且不写盘
    const before = storage.get(USAGE_DOC_KEY)
    expect(api.setBudget(10_000)).toBe(false)
    expect(api.setBudget(500)).toBe(false)
    expect(storage.get(USAGE_DOC_KEY)).toBe(before)
    // 清除
    expect(api.setBudget(null)).toBe(true)
    expect(api.state.value.budget).toBeNull()
    expect(api.state.value.usedPercent).toBeNull()
    expect(api.state.value.over).toBe(false)
    expect(createUsageLedger(storage, () => at(2026, 12)).state.value.budget).toBeNull()
    expect(api.setBudget(null)).toBe(false)
  })
})
