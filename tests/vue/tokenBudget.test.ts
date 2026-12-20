import { describe, expect, it } from 'vitest'
import type { ChatTurn } from '../../src/vue/aiChat'
import {
  budgetBlockedReason,
  budgetState,
  normalizeUsage,
  tokenNoteText,
  usageSummary,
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
