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
