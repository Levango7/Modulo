import { describe, expect, it } from 'vitest'
import {
  capTrace,
  clipTraceText,
  formatTraceArgs,
  sanitizeTrace,
  TRACE_MAX_PER_RUN,
  TRACE_TEXT_MAX,
  traceEntryFrom,
  traceSummary,
  type ToolTraceEntry,
} from '../../src/vue/toolTrace'

/**
 * 工具执行链的纯层（C4，2026-12-02）。
 *
 * 这一层回答"该留什么、留多少、怎么截、坏档怎么办"—— 全是纯判定，
 * 所以不开浏览器也能逐条钉住。四组：
 * 1. 文本截断与参数摘要（码点口径、不许因为摘要失败丢整条记录）；
 * 2. 造记录（两个出口同源：形状一样，链才可信）；
 * 3. 盘上清洗（**坏条目丢它自己**，一条坏的不连累好的）；
 * 4. 上限与汇总（审计线索，不是日志仓库）。
 */

const E = (over: Partial<ToolTraceEntry> = {}): ToolTraceEntry => ({
  id: 'c1',
  name: 'todo_add',
  source: 'builtin',
  risk: 'write',
  approval: 'always',
  decision: 'allowed',
  argsText: '{"text":"买牛奶"}',
  resultText: '已加：买牛奶',
  ok: true,
  error: null,
  startedAt: 1000,
  endedAt: 1042,
  durationMs: 42,
  ...over,
})

describe('clipTraceText：码点截断（中文与 emoji 各算一个字）', () => {
  it('不超过上限就原样返回', () => {
    expect(clipTraceText('买牛奶')).toBe('买牛奶')
    expect(clipTraceText('x'.repeat(TRACE_TEXT_MAX))).toBe('x'.repeat(TRACE_TEXT_MAX))
  })

  it('超了截断并加省略号（长度 = 上限 + 1）', () => {
    const out = clipTraceText('x'.repeat(TRACE_TEXT_MAX + 50))
    expect(out).toBe('x'.repeat(TRACE_TEXT_MAX) + '…')
    expect(Array.from(out)).toHaveLength(TRACE_TEXT_MAX + 1)
  })

  it('emoji 算一个字（不是两个码元）', () => {
    const out = clipTraceText('🙂'.repeat(TRACE_TEXT_MAX + 10), 4)
    expect(Array.from(out)).toHaveLength(5)
  })
})

describe('formatTraceArgs：参数摘要', () => {
  it('对象 → JSON 一行 + 截断', () => {
    expect(formatTraceArgs({ text: '买牛奶' })).toBe('{"text":"买牛奶"}')
    const long = formatTraceArgs({ t: 'x'.repeat(TRACE_TEXT_MAX + 20) })
    expect(long.length).toBeLessThanOrEqual(TRACE_TEXT_MAX + 1)
  })

  it('不是对象就当没有参数（null / undefined / 字符串 / 数组）', () => {
    expect(formatTraceArgs(null)).toBe('')
    expect(formatTraceArgs(undefined)).toBe('')
    expect(formatTraceArgs('文本')).toBe('')
    expect(formatTraceArgs([1, 2])).toBe('')
  })

  it('序列化失败（循环引用）→ 留空，而不是丢掉整条记录', () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(formatTraceArgs(circular)).toBe('')
  })

  it('序列化成非字符串（toJSON 返回 undefined）→ 留空', () => {
    expect(formatTraceArgs({ toJSON: () => undefined })).toBe('')
  })
})

describe('traceEntryFrom：造一条记录（两个出口同源）', () => {
  it('成功：结果留摘要、错误为 null、耗时 = 结束 - 开始', () => {
    const e = traceEntryFrom({
      id: 'c1',
      name: 'todo_add',
      source: 'builtin',
      risk: 'write',
      approval: 'always',
      decision: 'allowed',
      args: { text: '买牛奶' },
      result: '已加：买牛奶',
      ok: true,
      startedAt: 1000,
      endedAt: 1042,
    })
    expect(e).toMatchObject({
      id: 'c1',
      argsText: '{"text":"买牛奶"}',
      resultText: '已加：买牛奶',
      error: null,
      ok: true,
      durationMs: 42,
    })
  })

  it('失败：结果留空（失败没有结果可言），错误进摘要', () => {
    const e = traceEntryFrom({
      id: 'c2',
      name: 'todo_add',
      source: 'builtin',
      risk: 'write',
      approval: 'always',
      decision: 'allowed',
      ok: false,
      error: '版面上没有这张卡',
      startedAt: 1000,
      endedAt: 1005,
    })
    expect(e.resultText).toBe('')
    expect(e.error).toBe('版面上没有这张卡')
    expect(e.ok).toBe(false)
  })

  it('成功但没有结果文本（写入口不返回文案）→ 空串，不是 null', () => {
    const e = traceEntryFrom({
      id: 'c3',
      name: 'todo_add',
      source: 'builtin',
      risk: 'write',
      approval: 'always',
      decision: 'allowed',
      result: null,
      ok: true,
      startedAt: 1,
      endedAt: 2,
    })
    expect(e.resultText).toBe('')
  })

  it('错误是空串 → 当作没有错误（null）', () => {
    const e = traceEntryFrom({
      id: 'c4',
      name: 'x',
      source: 'builtin',
      risk: 'unknown',
      approval: 'always',
      decision: 'denied',
      ok: false,
      error: '',
      startedAt: 1,
      endedAt: 2,
    })
    expect(e.error).toBeNull()
  })

  it('耗时不会为负（时钟倒流也不许出现负耗时）', () => {
    const e = traceEntryFrom({
      id: 'c5',
      name: 'x',
      source: 'builtin',
      risk: 'unknown',
      approval: 'always',
      decision: 'auto',
      ok: true,
      startedAt: 200,
      endedAt: 100,
    })
    expect(e.durationMs).toBe(0)
  })
})

describe('sanitizeTrace：盘上的不可信（坏条目丢它自己）', () => {
  it('合法的一条原样通过', () => {
    expect(sanitizeTrace(E())).toEqual(E())
  })

  it('不是对象 → null', () => {
    expect(sanitizeTrace(null)).toBeNull()
    expect(sanitizeTrace('x')).toBeNull()
    expect(sanitizeTrace([E()])).toBeNull()
  })

  it('id / name 缺失或空白 → null', () => {
    expect(sanitizeTrace({ ...E(), id: '' })).toBeNull()
    expect(sanitizeTrace({ ...E(), id: 42 })).toBeNull()
    expect(sanitizeTrace({ ...E(), name: '  ' })).toBeNull()
    expect(sanitizeTrace({ ...E(), name: 7 })).toBeNull()
  })

  it('枚举字段不认识 → null（不许猜）', () => {
    expect(sanitizeTrace({ ...E(), source: 'other' })).toBeNull()
    expect(sanitizeTrace({ ...E(), risk: 'weird' })).toBeNull()
    expect(sanitizeTrace({ ...E(), approval: 'maybe' })).toBeNull()
    expect(sanitizeTrace({ ...E(), decision: 'pending' })).toBeNull()
  })

  it('三个时间字段必须是��负有限数', () => {
    expect(sanitizeTrace({ ...E(), startedAt: Number.NaN })).toBeNull()
    expect(sanitizeTrace({ ...E(), startedAt: -1 })).toBeNull()
    expect(sanitizeTrace({ ...E(), startedAt: Number.POSITIVE_INFINITY })).toBeNull()
    expect(sanitizeTrace({ ...E(), startedAt: '1000' })).toBeNull()
    expect(sanitizeTrace({ ...E(), endedAt: Number.NaN })).toBeNull()
    expect(sanitizeTrace({ ...E(), endedAt: -1 })).toBeNull()
    expect(sanitizeTrace({ ...E(), endedAt: Number.POSITIVE_INFINITY })).toBeNull()
    expect(sanitizeTrace({ ...E(), endedAt: null })).toBeNull()
    expect(sanitizeTrace({ ...E(), durationMs: Number.NaN })).toBeNull()
    expect(sanitizeTrace({ ...E(), durationMs: -1 })).toBeNull()
    expect(sanitizeTrace({ ...E(), durationMs: Number.POSITIVE_INFINITY })).toBeNull()
    expect(sanitizeTrace({ ...E(), durationMs: undefined })).toBeNull()
  })

  it('ok 必须是布尔', () => {
    expect(sanitizeTrace({ ...E(), ok: 'yes' })).toBeNull()
    expect(sanitizeTrace({ ...E(), ok: 1 })).toBeNull()
  })

  it('error：null / 缺省 = 没有；非空字符串留下；空串或非字符串 → 丢那条', () => {
    expect(sanitizeTrace({ ...E(), error: null })?.error).toBeNull()
    expect(sanitizeTrace({ ...E(), error: undefined })?.error).toBeNull()
    expect(sanitizeTrace({ ...E(), error: '炸了' })?.error).toBe('炸了')
    expect(sanitizeTrace({ ...E(), error: '' })).toBeNull()
    expect(sanitizeTrace({ ...E(), error: 42 })).toBeNull()
  })

  it('文本字段不是字符串 → 当空串（不丢这条）', () => {
    const e = sanitizeTrace({ ...E(), argsText: 42, resultText: null })
    expect(e?.argsText).toBe('')
    expect(e?.resultText).toBe('')
  })

  it('盘上的长文本在读的时候再截一次（写进去时截过，盘上可能更长）', () => {
    const e = sanitizeTrace({ ...E(), argsText: 'x'.repeat(TRACE_TEXT_MAX + 30) })
    expect(e?.argsText).toBe('x'.repeat(TRACE_TEXT_MAX) + '…')
  })
})

describe('capTrace：一次运行里的条数上限（留最近的）', () => {
  it('不超过上限 → 原样（副本）', () => {
    const list = [E({ id: 'a' }), E({ id: 'b' })]
    const out = capTrace(list)
    expect(out).toHaveLength(2)
    expect(out).not.toBe(list)
  })

  it('超过上限 → 留最后 N 条（最近的才有用）', () => {
    const list = Array.from({ length: TRACE_MAX_PER_RUN + 5 }, (_, i) => E({ id: `s${i}` }))
    const out = capTrace(list)
    expect(out).toHaveLength(TRACE_MAX_PER_RUN)
    expect(out.at(-1)?.id).toBe(`s${TRACE_MAX_PER_RUN + 4}`)
    expect(out[0]?.id).toBe('s5')
  })
})

describe('traceSummary：一段链的汇总', () => {
  it('空链 → 全零', () => {
    expect(traceSummary([])).toEqual({ count: 0, ok: 0, failed: 0, denied: 0, totalMs: 0 })
  })

  it('成功 / 失败 / 被拒绝各记各的；耗时求和', () => {
    const s = traceSummary([
      E({ ok: true, durationMs: 10, decision: 'auto' }),
      E({ ok: false, durationMs: 20, decision: 'denied' }),
      E({ ok: true, durationMs: 30, decision: 'allowed' }),
    ])
    expect(s).toEqual({ count: 3, ok: 2, failed: 1, denied: 1, totalMs: 60 })
  })
})
