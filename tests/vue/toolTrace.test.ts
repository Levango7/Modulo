import { describe, expect, it } from 'vitest'
import { clipTraceText, formatTraceArgs, TRACE_TEXT_MAX } from '../../src/vue/toolTrace'

/**
 * 工具轨迹的文本口径（C4.1）：码点截断与参数摘要。
 *
 * 判据：
 * 1. 中文与 emoji 各算一个字（不能按 UTF-16 长度截半）；
 * 2. 参数不是对象 / 序列化失败 → 空串（摘要失败不许连累整条记录）；
 * 3. 摘要按 `TRACE_TEXT_MAX` 封顶。
 */
describe('clipTraceText：码点截断（中文与 emoji 各算一个字）', () => {
  it('不超上限原样返回', () => {
    expect(clipTraceText('买牛奶')).toBe('买牛奶')
    expect(clipTraceText('')).toBe('')
  })

  it('超上限按码点截断并加省略号（emoji 不会被截成半个）', () => {
    const s = '🍜'.repeat(5)
    const out = clipTraceText(s, 3)
    expect(Array.from(out)).toEqual(['🍜', '🍜', '🍜', '…'])
  })

  it('默认上限就是 TRACE_TEXT_MAX', () => {
    const out = clipTraceText('x'.repeat(TRACE_TEXT_MAX + 10))
    expect(Array.from(out)).toHaveLength(TRACE_TEXT_MAX + 1)
  })
})

describe('formatTraceArgs：参数摘要', () => {
  it('对象 → JSON 一行', () => {
    expect(formatTraceArgs({ text: '买牛奶' })).toBe('{"text":"买牛奶"}')
    const long = formatTraceArgs({ t: 'x'.repeat(TRACE_TEXT_MAX + 20) })
    expect(long.endsWith('…')).toBe(true)
  })

  it('不是对象 → 空串（不记看不懂的东西）', () => {
    expect(formatTraceArgs(null)).toBe('')
    expect(formatTraceArgs(undefined)).toBe('')
    expect(formatTraceArgs('文本')).toBe('')
    expect(formatTraceArgs([1, 2])).toBe('')
  })

  it('序列化失败（循环引用 / toJSON 返回 undefined）→ 空串', () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(formatTraceArgs(circular)).toBe('')
    expect(formatTraceArgs({ toJSON: () => undefined })).toBe('')
  })
})
