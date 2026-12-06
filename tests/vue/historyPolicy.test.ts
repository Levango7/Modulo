import { describe, expect, it } from 'vitest'
import {
  HISTORY_CHARS_DEFAULT,
  HISTORY_CHARS_MAX,
  HISTORY_CHARS_MIN,
  HISTORY_TURNS_BASE,
  HISTORY_TURNS_MAX,
  historyCharsOf,
  historyMaxFor,
  historyNoteText,
} from '../../src/vue/historyPolicy'

describe('C12 historyPolicy：provider 历史预算', () => {
  it('缺省 / null / 坏值回落 8000；范围内原样返回（四舍五入）', () => {
    expect(historyCharsOf()).toBe(HISTORY_CHARS_DEFAULT)
    expect(historyCharsOf(null)).toBe(HISTORY_CHARS_DEFAULT)
    expect(historyCharsOf({})).toBe(HISTORY_CHARS_DEFAULT)
    expect(historyCharsOf({ historyChars: Number.NaN })).toBe(HISTORY_CHARS_DEFAULT)
    expect(historyCharsOf({ historyChars: Number.POSITIVE_INFINITY })).toBe(HISTORY_CHARS_DEFAULT)
    expect(historyCharsOf({ historyChars: 12_345.6 })).toBe(12_346)
  })

  it('超界夹到边界：下限 2000、上限 200000', () => {
    expect(historyCharsOf({ historyChars: 1 })).toBe(HISTORY_CHARS_MIN)
    expect(historyCharsOf({ historyChars: HISTORY_CHARS_MAX + 1 })).toBe(HISTORY_CHARS_MAX)
    expect(historyCharsOf({ historyChars: -5 })).toBe(HISTORY_CHARS_MIN)
  })

  it('轮数随预算放宽：默认 12 条起，上限 200 条', () => {
    expect(historyMaxFor(0)).toBe(HISTORY_TURNS_BASE)
    expect(historyMaxFor(HISTORY_CHARS_DEFAULT)).toBe(12)
    expect(historyMaxFor(16_000)).toBe(16)
    expect(historyMaxFor(200_000)).toBe(HISTORY_TURNS_MAX)
    expect(historyMaxFor(Number.NaN)).toBe(HISTORY_TURNS_BASE)
  })

  it('压缩提示：0 轮为 null；有压缩时明确说原文仍在会话历史', () => {
    expect(historyNoteText(0)).toBeNull()
    expect(historyNoteText(3)).toContain('已压缩 3 轮')
    expect(historyNoteText(3)).toContain('原文仍在会话历史')
  })
})
