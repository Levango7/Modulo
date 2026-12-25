import { describe, expect, it } from 'vitest'
import {
  DEFAULT_OUTPUT_RESERVE_TOKENS,
  MESSAGE_OVERHEAD_TOKENS,
  estimateMessagesTokens,
  estimateTokens,
  fitMessagesToWindow,
  outputReserveTokens,
} from '../../src/vue/tokenBudget'

/**
 * 上下文预算 v2 的离线估算与窗口裁剪（2026-12-20）。
 * 估算是启发式，不是 tokenizer；这里钉的是「确定性、单调、边界不骗人」。
 */

type M = { content: string }
const msg = (content: string): M => ({ content })
/** 固定 system「系统」+ chars 个 x 的 user；估算 = 10 + ceil(chars / 4)（含两条消息开销） */
const build = (chars: number): M[] => [msg('系统'), msg('x'.repeat(chars))]

describe('estimateTokens：离线启发式', () => {
  it('空串 0；ASCII 每 4 字符 1 token 向上取整；非 ASCII 每码点 1 token', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcde')).toBe(2)
    expect(estimateTokens('你好')).toBe(2)
    expect(estimateTokens('😀')).toBe(1)
    expect(estimateTokens('hi你好')).toBe(3)
  })

  it('消息估算 = Σ(content 估算 + 每消息 4 开销)', () => {
    expect(estimateMessagesTokens([])).toBe(0)
    expect(estimateMessagesTokens([{ content: 'abcd' }])).toBe(1 + MESSAGE_OVERHEAD_TOKENS)
    expect(estimateMessagesTokens([{ content: 'abcd' }, { content: '你好' }])).toBe(
      1 + MESSAGE_OVERHEAD_TOKENS + 2 + MESSAGE_OVERHEAD_TOKENS,
    )
  })

  it('outputReserveTokens：正数用配置值（向下取整）；undefined / null / 0 / NaN 用默认 1024', () => {
    expect(outputReserveTokens(2048)).toBe(2048)
    expect(outputReserveTokens(1024.9)).toBe(1024)
    expect(outputReserveTokens(undefined)).toBe(DEFAULT_OUTPUT_RESERVE_TOKENS)
    expect(outputReserveTokens(null)).toBe(DEFAULT_OUTPUT_RESERVE_TOKENS)
    expect(outputReserveTokens(0)).toBe(DEFAULT_OUTPUT_RESERVE_TOKENS)
    expect(outputReserveTokens(Number.NaN)).toBe(DEFAULT_OUTPUT_RESERVE_TOKENS)
  })
})

describe('fitMessagesToWindow：在窗口里找最大可容纳的历史字符预算', () => {
  it('配置的字符预算本来就装得下 ⇒ 原样返回、不裁剪', () => {
    const fit = fitMessagesToWindow(build, {
      contextWindow: 1000,
      maxOutputTokens: 500,
      configuredChars: 400,
    })
    expect(fit.over).toBe(false)
    expect(fit.chars).toBe(400)
    expect(fit.allowedTokens).toBe(500)
    expect(fit.promptTokens).toBe(10 + Math.ceil(400 / 4))
    expect(fit.messages).toEqual(build(400))
  })

  it('装不下 → 二分到最大可容纳档（10 + ceil(chars/4) ≤ 100 → chars=360）', () => {
    const fit = fitMessagesToWindow(build, {
      contextWindow: 300,
      maxOutputTokens: 200,
      configuredChars: 400,
    })
    expect(fit.over).toBe(false)
    expect(fit.allowedTokens).toBe(100)
    expect(fit.chars).toBe(360)
    expect(fit.promptTokens).toBe(100)
    expect(fit.messages).toEqual(build(360))
    // 再多 1 个字符就超 —— 这个结果不是「碰巧能塞」而是最大档
    expect(estimateMessagesTokens(build(361))).toBeGreaterThan(fit.allowedTokens)
  })

  it('工具 schema 的估算也计入（toolTokens 50 → 只剩 40 给历史 → chars=160）', () => {
    const fit = fitMessagesToWindow(build, {
      contextWindow: 300,
      maxOutputTokens: 200,
      configuredChars: 400,
      toolTokens: 50,
    })
    expect(fit.over).toBe(false)
    expect(fit.chars).toBe(160)
    expect(fit.promptTokens).toBe(100)
  })

  it('窗口连输出预留都覆盖不了 ⇒ over=true，chars=0，promptTokens 仍是实际最小档估算', () => {
    const fit = fitMessagesToWindow(build, {
      contextWindow: 100,
      maxOutputTokens: 200,
      configuredChars: 400,
    })
    expect(fit.over).toBe(true)
    expect(fit.allowedTokens).toBe(-100)
    expect(fit.chars).toBe(0)
    expect(fit.promptTokens).toBe(10)
    expect(fit.messages).toEqual(build(0))
  })
})

import type { ChatTurn } from '../../src/vue/aiChat'
import {
  budgetBlockedReason,
  budgetState,
  globalBudgetBlockedReason,
  globalBudgetNote,
  globalBudgetState,
  monthStartSec,
  normalizeUsage,
  normalizeUsageStats,
  tokenNoteText,
  usageCost,
  usageSummary,
  type GlobalUsageStats,
  type TokenUsage,
} from '../../src/vue/tokenBudget'

const usage = (over: Partial<TokenUsage> = {}): TokenUsage => ({
  promptTokens: 20,
  completionTokens: 10,
  totalTokens: 30,
  ...over,
})

const assistant = (over: Partial<ChatTurn> = {}): ChatTurn => ({
  role: 'assistant',
  content: '答',
  status: 'done',
  error: null,
  ...over,
})

describe('F-32 normalizeUsage：只认服务端报出来的合法整数', () => {
  it('非对象 / 数组 / 空值 → null', () => {
    for (const bad of [null, undefined, 'x', 42, [], {}]) {
      expect(normalizeUsage(bad)).toBeNull()
    }
  })

  it('完整 usage 原样收；缺 total 用 prompt+completion 精确相加（非估算）', () => {
    expect(normalizeUsage({ promptTokens: 12, completionTokens: 5, totalTokens: 17 })).toEqual({
      promptTokens: 12,
      completionTokens: 5,
      totalTokens: 17,
    })
    expect(normalizeUsage({ promptTokens: 10, completionTokens: 4 })).toEqual({
      promptTokens: 10,
      completionTokens: 4,
      totalTokens: 14,
    })
    expect(normalizeUsage({ totalTokens: 9 })).toEqual({
      promptTokens: null,
      completionTokens: null,
      totalTokens: 9,
    })
  })

  it('坏字段逐项变 null；全部无效才整份 null；溢出和不算 total', () => {
    expect(normalizeUsage({ promptTokens: -1, completionTokens: 2.5, totalTokens: '9' })).toBeNull()
    expect(normalizeUsage({ promptTokens: 8, completionTokens: null, totalTokens: null })).toEqual({
      promptTokens: 8,
      completionTokens: null,
      totalTokens: null,
    })
    // 两个安全整数之和溢出安全整数范围 → 不瞎算 total（但字段本身仍如实保留）
    const huge = normalizeUsage({
      promptTokens: Number.MAX_SAFE_INTEGER,
      completionTokens: 1,
    })
    expect(huge).toEqual({
      promptTokens: Number.MAX_SAFE_INTEGER,
      completionTokens: 1,
      totalTokens: null,
    })
  })
})

describe('F-32 usageSummary：只算当前会话已 done 的非摘要助手轮', () => {
  it('空 / 非助手 / 流式中 / 摘要 / 错误轮都不计入', () => {
    const turns: ChatTurn[] = [
      { role: 'user', content: '问', status: 'done', error: null },
      assistant({ status: 'streaming' }),
      assistant({ summary: true }),
      assistant({ status: 'error', error: 'x' }),
    ]
    expect(usageSummary(turns)).toEqual({ total: 0, knownTurns: 0, unknownTurns: 0 })
  })

  it('有 usage 的累计；没有 usage / total 为 null 的记 unknown', () => {
    const turns: ChatTurn[] = [
      assistant({ usage: usage({ totalTokens: 30 }) }),
      assistant({ usage: usage({ promptTokens: 5, completionTokens: 5, totalTokens: 10 }) }),
      assistant(), // 没返回 usage
      assistant({ usage: usage({ totalTokens: null }) }), // total 不可用
    ]
    expect(usageSummary(turns)).toEqual({ total: 40, knownTurns: 2, unknownTurns: 2 })
  })
})

describe('F-32 budgetState：预算上限与超限/接近判定', () => {
  it('budget 缺省 / null / 0 / 负数 / 非有限数 → 按不限处理', () => {
    for (const b of [undefined, null, 0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const s = budgetState([], b)
      expect(s.budget, String(b)).toBeNull()
      expect(s.over).toBe(false)
      expect(s.near).toBe(false)
    }
  })

  it('80% 接近上限，≥上限 over；不是整数按 floor', () => {
    const t = [assistant({ usage: usage({ totalTokens: 800 }) })]
    expect(budgetState(t, 1000)).toMatchObject({ budget: 1000, over: false, near: true })
    expect(budgetState([assistant({ usage: usage({ totalTokens: 999 }) })], 1000)).toMatchObject({
      over: false,
      near: true,
    })
    expect(budgetState([assistant({ usage: usage({ totalTokens: 1000 }) })], 1000)).toMatchObject({
      over: true,
      near: false,
    })
    expect(budgetState([], 1000)).toMatchObject({ budget: 1000, total: 0, over: false, near: false })
    expect(budgetState([], 999.9).budget).toBe(999)
  })
})

describe('F-32 tokenNoteText / budgetBlockedReason：人话与拒绝理由', () => {
  it('没有预算也没有轮次 → null；无预算的三种情况', () => {
    expect(tokenNoteText(budgetState([], null))).toBeNull()
    expect(tokenNoteText(budgetState([assistant({ usage: usage({ totalTokens: 30 }) })], null))).toBe(
      '已用 30 token',
    )
    expect(tokenNoteText(budgetState([assistant()], null))).toBe('用量未知：1 轮未返回 usage')
    expect(
      tokenNoteText(
        budgetState([assistant({ usage: usage({ totalTokens: 30 }) }), assistant()], null),
      ),
    ).toBe('已用 30 token（1 轮未返回用量）')
  })

  it('有预算：0 用量 / 正常 / 接近 / 已达上限；有未知轮时补说明', () => {
    expect(tokenNoteText(budgetState([], 1000))).toBe('已用 0 / 1000 token')
    expect(
      tokenNoteText(budgetState([assistant({ usage: usage({ totalTokens: 30 }) })], 1000)),
    ).toBe('已用 30 / 1000 token')
    expect(
      tokenNoteText(budgetState([assistant({ usage: usage({ totalTokens: 850 }) })], 1000)),
    ).toBe('已用 850 / 1000 token · 接近上限')
    expect(
      tokenNoteText(budgetState([assistant({ usage: usage({ totalTokens: 1000 }) })], 1000)),
    ).toBe('已用 1000 / 1000 token · 已达上限')
    expect(
      tokenNoteText(
        budgetState(
          [assistant({ usage: usage({ totalTokens: 1000 }) }), assistant()],
          1000,
        ),
      ),
    ).toBe('已用 1000 / 1000 token（1 轮未返回用量） · 已达上限')
    expect(tokenNoteText(budgetState([assistant()], 1000))).toBe(
      '用量未知 / 上限 1000 token（1 轮未返回用量）',
    )
  })

  it('budgetBlockedReason：未超 null；超限带数字；有未知轮时如实补一句', () => {
    expect(budgetBlockedReason(budgetState([], null))).toBeNull()
    expect(
      budgetBlockedReason(budgetState([assistant({ usage: usage({ totalTokens: 500 }) })], 1000)),
    ).toBeNull()
    expect(
      budgetBlockedReason(budgetState([assistant({ usage: usage({ totalTokens: 1000 }) })], 1000)),
    ).toBe('本会话 token 已用 1000 / 上限 1000 —— 请到设置里提高上限，或开一段新对话再继续')
    expect(
      budgetBlockedReason(
        budgetState([assistant({ usage: usage({ totalTokens: 1000 }) }), assistant()], 1000),
      ),
    ).toBe(
      '本会话 token 已用 1000 / 上限 1000，另有 1 轮未返回 usage —— 请到设置里提高上限，或开一段新对话再继续',
    )
  })
})

const stats = (over: Partial<GlobalUsageStats> = {}): GlobalUsageStats => ({
  totalTokens: 1000,
  sinceTokens: 400,
  knownMessages: 3,
  unknownMessages: 1,
  ...over,
})

describe('F-34 normalizeUsageStats / monthStartSec：历史聚合口径', () => {
  it('坏形状 / 任一字段非合法非负整数 → null；合法对象原样归一', () => {
    for (const bad of [
      null,
      undefined,
      'x',
      [],
      {},
      { totalTokens: 1, sinceTokens: 1, knownMessages: 1 },
      { totalTokens: -1, sinceTokens: 0, knownMessages: 0, unknownMessages: 0 },
      { totalTokens: 1.5, sinceTokens: 0, knownMessages: 0, unknownMessages: 0 },
      { totalTokens: 0, sinceTokens: null, knownMessages: 0, unknownMessages: 0 },
      { totalTokens: 0, sinceTokens: 0, knownMessages: 0, unknownMessages: '1' },
    ]) {
      expect(normalizeUsageStats(bad), JSON.stringify(bad)).toBeNull()
    }
    expect(normalizeUsageStats(stats())).toEqual(stats())
  })

  it('monthStartSec 是本机时区当月 1 日 00:00:00 的 Unix 秒', () => {
    const now = new Date(2026, 11, 21, 15, 30, 45, 123).getTime()
    expect(monthStartSec(now)).toBe(Math.floor(new Date(2026, 11, 1).getTime() / 1000))
    const jan = new Date(2027, 0, 5, 23, 59).getTime()
    expect(monthStartSec(jan)).toBe(Math.floor(new Date(2027, 0, 1).getTime() / 1000))
  })
})

describe('F-34 globalBudgetState / Note / BlockedReason：全局与月度预算', () => {
  it('未设预算 / stats=null：over 与 near 一律 false；非法预算按不限处理', () => {
    expect(globalBudgetState(null, undefined, undefined)).toEqual({
      globalBudget: null,
      monthlyBudget: null,
      globalOver: false,
      monthlyOver: false,
      globalNear: false,
      monthlyNear: false,
    })
    expect(globalBudgetState(stats(), 0, -1)).toMatchObject({
      globalBudget: null,
      monthlyBudget: null,
      globalOver: false,
      monthlyOver: false,
    })
    expect(globalBudgetState(null, 100, 200)).toMatchObject({
      globalOver: false,
      monthlyOver: false,
      globalNear: false,
      monthlyNear: false,
    })
  })

  it('全局 / 本月各自按 80% near、≥上限 over，互不串账', () => {
    expect(globalBudgetState(stats({ totalTokens: 1000, sinceTokens: 400 }), 1000, 500)).toMatchObject({
      globalOver: true,
      globalNear: false,
      monthlyOver: false,
      monthlyNear: true,
    })
    expect(globalBudgetState(stats({ totalTokens: 800, sinceTokens: 499 }), 1000, 500)).toMatchObject({
      globalOver: false,
      globalNear: true,
      monthlyOver: false,
      monthlyNear: true,
    })
    expect(globalBudgetState(stats({ totalTokens: 10, sinceTokens: 500 }), 1000, 500)).toMatchObject({
      globalOver: false,
      globalNear: false,
      monthlyOver: true,
      monthlyNear: false,
    })
  })

  it('globalBudgetNote：没设预算 null；未加载如实说；数字与未知条数；超限尾注', () => {
    expect(globalBudgetNote(null, globalBudgetState(null, undefined, undefined))).toBeNull()
    expect(globalBudgetNote(null, globalBudgetState(null, 100, 200))).toBe(
      '全局用量未加载 / 上限 100 token · 本月用量未加载 / 上限 200 token',
    )
    expect(globalBudgetNote(stats({ sinceTokens: 399 }), globalBudgetState(stats({ sinceTokens: 399 }), 2000, 500))).toBe(
      '全局 1000 / 2000 token（1 条无 usage） · 本月 399 / 500 token（1 条无 usage）',
    )
    expect(globalBudgetNote(stats(), globalBudgetState(stats(), 2000, 500))).toBe(
      '全局 1000 / 2000 token（1 条无 usage） · 本月 400 / 500 token（1 条无 usage） · 接近上限',
    )
    const over = stats({ totalTokens: 1000, sinceTokens: 600 })
    expect(globalBudgetNote(over, globalBudgetState(over, 1000, 500))).toBe(
      '全局 1000 / 1000 token（1 条无 usage） · 已达上限 · 本月 600 / 500 token（1 条无 usage） · 已达上限',
    )
    const near = stats({ totalTokens: 800, sinceTokens: 400, unknownMessages: 0 })
    expect(globalBudgetNote(near, globalBudgetState(near, 1000, 500))).toBe(
      '全局 800 / 1000 token · 接近上限 · 本月 400 / 500 token · 接近上限',
    )
    // 只有全局预算、没有月度预算：月度分支不追加（空串组成仅全局段）
    expect(
      globalBudgetNote(stats({ unknownMessages: 0 }), globalBudgetState(stats({ unknownMessages: 0 }), 2000, undefined)),
    ).toBe('全局 1000 / 2000 token')
  })

  it('globalBudgetBlockedReason：未超 null；设了预算但统计未加载也拒绝；超限带对应数字', () => {
    expect(globalBudgetBlockedReason(null, globalBudgetState(null, undefined, undefined))).toBeNull()
    expect(globalBudgetBlockedReason(stats(), globalBudgetState(stats(), 2000, 500))).toBeNull()
    expect(globalBudgetBlockedReason(null, globalBudgetState(null, 100, undefined))).toContain('还没加载好')
    const g = stats({ totalTokens: 1000, sinceTokens: 100 })
    expect(globalBudgetBlockedReason(g, globalBudgetState(g, 1000, 500))).toBe(
      '全局 token 已用 1000 / 上限 1000 —— 请到设置里提高上限，或开一段新对话再继续',
    )
    const m = stats({ totalTokens: 100, sinceTokens: 500 })
    expect(globalBudgetBlockedReason(m, globalBudgetState(m, 2000, 500))).toBe(
      '本月 token 已用 500 / 上限 500 —— 请到设置里提高上限，或开一段新对话再继续',
    )
  })
})

describe('F-34 usageCost：按配置单价估算当前会话费用（不做汇率换算）', () => {
  const price = { currency: 'CNY' as const, inputPerM: 2, outputPerM: 8 }
  const turn = (p: number | null, c: number | null) =>
    assistant({
      usage: { promptTokens: p, completionTokens: c, totalTokens: p !== null && c !== null ? p + c : null },
    })

  it('价格非法 → null；无可算轮次 → null；正常按每百万 token 计', () => {
    expect(usageCost([turn(1, 1)], { currency: 'CNY', inputPerM: -1, outputPerM: 0 })).toBeNull()
    expect(usageCost([turn(1, 1)], { currency: 'USD', inputPerM: 0, outputPerM: Number.NaN })).toBeNull()
    expect(usageCost([], price)).toBeNull()
    expect(usageCost([{ role: 'user', content: '问', status: 'done', error: null }], price)).toBeNull()
    expect(usageCost([turn(1000, 500)], price)).toEqual({ cost: 0.006, turns: 1, unknownTurns: 0 })
    expect(usageCost([turn(1_000_000, 1_000_000)], price)).toEqual({
      cost: 10,
      turns: 1,
      unknownTurns: 0,
    })
  })

  it('只算已 done 的非摘要助手轮；缺 prompt 或 completion 记 unknown；零单价也算可算', () => {
    const turns: ChatTurn[] = [
      assistant({ usage: usage({ promptTokens: 1000, completionTokens: 1000, totalTokens: 2000 }) }),
      assistant({ status: 'streaming', usage: usage({ promptTokens: 999, completionTokens: 999 }) }),
      assistant({ summary: true, usage: usage({ promptTokens: 999, completionTokens: 999 }) }),
      turn(1000, null),
      turn(null, 1000),
      assistant({ usage: { promptTokens: null, completionTokens: null, totalTokens: 50 } }),
    ]
    expect(usageCost(turns, price)).toEqual({ cost: 0.01, turns: 1, unknownTurns: 3 })
    expect(usageCost([turn(1000, 1000)], { currency: 'USD', inputPerM: 0, outputPerM: 0 })).toEqual({
      cost: 0,
      turns: 1,
      unknownTurns: 0,
    })
  })
})
