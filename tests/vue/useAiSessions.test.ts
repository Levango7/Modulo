/**
 * `useAiSessions` 的状态机单测（backlog ①「composable 层补测」第三十三笔）。
 *
 * 这一层不判定什么，它的全部价值就是「什么时候改状态 / 失败折成哪句话 / 参数名对不对」，
 * 所以下面钉的都是具体事实，不是「调用过」这种弱断言：
 * ① refresh 在途（loading=true）重复调用直接 return —— 防双击，第二次不触发新 invoke；
 * ② load 成功才写 activeId / lastLoaded，失败写 error **并重新抛出**（调用方要能接住）；
 * ③ remove 删的是当前会话 ⇒ activeId 归 null，之后 refresh；clearAll 同理归零；
 * ④ startNew 只把 activeId 归 null，不调后端；
 * ⑤ 所有 catch 把错误落人话 `String(err)`，不静默吞；
 * ⑥ invoke 参数是**对象**不是字符串（`{ id }`，Tauri 2 camelCase）。
 *
 * 夹具照 `useCron.test.ts` 第 12–23 行：`vi.hoisted` + `vi.mock` 顶替 Tauri core，
 * node 环境无 jsdom 也能跑；beforeEach 里 `mockReset` 清调用与实现。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HistoryItem, HistoryMsg } from '../../src/vue/aiChat'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('../../src/vue/fileIo', () => ({ downloadText: vi.fn() }))

import { createAiSessions } from '../../src/vue/useAiSessions'
import { downloadText } from '../../src/vue/fileIo'

const item = (over: Partial<HistoryItem> = {}): HistoryItem => ({
  id: 'conv-1',
  title: '第一次会话',
  updatedAt: 1_700_000_000_000,
  messageCount: 2,
  ...over,
})

const msg = (over: Partial<HistoryMsg> = {}): HistoryMsg => ({
  role: 'user',
  content: '你好',
  ts: 1_700_000_000_000,
  ...over,
})

const detail = (id: string, messages: HistoryMsg[] = [msg()]) => ({ id, messages })

beforeEach(() => {
  invoke.mockReset()
  vi.mocked(downloadText).mockClear()
})

describe('useAiSessions：refresh 与防双击', () => {
  it('refresh 调 ai_history_list（无参），写 items、清 error、loading 归位', async () => {
    const list = [item({ id: 'conv-1' }), item({ id: 'conv-2', title: '第二次会话' })]
    invoke.mockResolvedValueOnce(list)
    const s = createAiSessions()
    s.error.value = '旧错误'
    await s.refresh()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke.mock.calls[0]).toEqual(['ai_history_list'])
    expect(s.items.value).toEqual(list)
    expect(s.error.value).toBeNull()
    expect(s.loading.value).toBe(false)
  })

  it('refresh 在途时重复调用直接 return：第二次不触发新 invoke，一次动画做完才放行', async () => {
    let resolveList!: (rows: HistoryItem[]) => void
    const pending = new Promise<HistoryItem[]>((r) => {
      resolveList = r
    })
    invoke.mockReturnValueOnce(pending)
    const s = createAiSessions()
    const first = s.refresh()
    expect(s.loading.value).toBe(true)
    const second = s.refresh()
    expect(second, '在途刷新返回同一笔 promise（restore 后 await 不会被提前丢回）').toBe(first)
    expect(invoke).toHaveBeenCalledTimes(1)
    resolveList([item()])
    await Promise.all([first, second])
    expect(s.loading.value).toBe(false)
    expect(s.items.value).toHaveLength(1)
  })

  it('refresh 失败：error 落人话、loading 归位、items 不动（不静默吞）', async () => {
    invoke.mockRejectedValueOnce('列表服务没连上')
    const s = createAiSessions()
    const original = [item()]
    s.items.value = original
    await s.refresh()
    expect(s.error.value).toContain('列表服务没连上')
    expect(s.loading.value).toBe(false)
    expect(s.items.value).toEqual(original)
  })
})

describe('useAiSessions：load 的成功与失败两条路', () => {
  it('load 成功：调 ai_history_get {id}，写 activeId / lastLoaded，清 error，原样返回详情', async () => {
    const d = detail('conv-7', [msg({ role: 'assistant', content: '在的' })])
    invoke.mockResolvedValueOnce(d)
    const s = createAiSessions()
    s.error.value = '旧错误'
    const got = await s.load('conv-7')
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke.mock.calls[0]).toEqual(['ai_history_get', { id: 'conv-7' }])
    expect(s.activeId.value).toBe('conv-7')
    expect(s.lastLoaded.value).toEqual(d)
    expect(s.error.value).toBeNull()
    expect(got).toBe(d)
  })

  it('F-64 load 透传 trimmed（被裁剪会话的累计省略条数）', async () => {
    const d = { ...detail('conv-trim', [msg({ role: 'user', content: '末段' })]), trimmed: 12 }
    invoke.mockResolvedValueOnce(d)
    const s = createAiSessions()
    const got = await s.load('conv-trim')
    expect(s.lastLoaded.value).toEqual(d)
    expect(s.lastLoaded.value?.trimmed).toBe(12)
    expect(got).toEqual(d)
  })

  it('load 在途：loadingConversation=true（与列表 loading 分开），完成即归位', async () => {
    let settle!: (v: { id: string; messages: HistoryMsg[] }) => void
    const pending = new Promise<{ id: string; messages: HistoryMsg[] }>((r) => {
      settle = r
    })
    invoke.mockReturnValueOnce(pending)
    const s = createAiSessions()
    const p = s.load('conv-7')
    expect(s.loadingConversation.value).toBe(true)
    // 列表刷新语义不被占用：C9 的 send 守卫只认这一条
    expect(s.loading.value).toBe(false)
    settle(detail('conv-7'))
    await p
    expect(s.loadingConversation.value).toBe(false)
    expect(s.activeId.value).toBe('conv-7')
  })

  it('并发 load：后发起的胜，旧响应晚到不覆盖 activeId / lastLoaded', async () => {
    let settleA!: (v: { id: string; messages: HistoryMsg[] }) => void
    let settleB!: (v: { id: string; messages: HistoryMsg[] }) => void
    invoke
      .mockReturnValueOnce(new Promise((r) => { settleA = r }))
      .mockReturnValueOnce(new Promise((r) => { settleB = r }))
    const s = createAiSessions()
    const before = s.loadEpoch.value
    const a = s.load('conv-a')
    expect(s.loadEpoch.value).toBe(before + 1)
    const b = s.load('conv-b')
    // 调用方靠 epoch 判断「我之后又有人发起过载入」（C9 reviewer I-1）
    expect(s.loadEpoch.value).toBe(before + 2)
    settleB(detail('conv-b', [msg({ content: 'B' })]))
    await b
    expect(s.activeId.value).toBe('conv-b')
    settleA(detail('conv-a', [msg({ content: 'A' })]))
    await a
    // 旧请求（seq 1）晚到：只把详情返回给调用方，不写共享状态
    expect(s.activeId.value).toBe('conv-b')
    expect(s.lastLoaded.value?.id).toBe('conv-b')
    expect(s.loadingConversation.value).toBe(false)
  })

  it('startNew 让在途 load 作废：旧请求失败不写 error、不碰 loadingConversation', async () => {
    let rejectA!: (e: Error) => void
    invoke.mockReturnValueOnce(new Promise((_, r) => { rejectA = r }))
    const s = createAiSessions()
    const a = s.load('conv-a')
    s.startNew()
    rejectA(new Error('旧请求失败'))
    await expect(a).rejects.toThrow('旧请求失败')
    expect(s.error.value).toBeNull()
    expect(s.loadingConversation.value).toBe(false)
    expect(s.activeId.value).toBeNull()
  })

  it('删除会话先作废在途 load：delete 之后旧 load 才 resolve，也不许写回 activeId', async () => {
    let settleLoad!: (v: { id: string; messages: HistoryMsg[] }) => void
    invoke
      .mockReturnValueOnce(new Promise((r) => { settleLoad = r }))
      .mockResolvedValueOnce(undefined) // ai_history_delete
      .mockResolvedValueOnce([]) // refresh 列表
    const s = createAiSessions()
    const p = s.load('conv-c')
    const r = s.remove('conv-c')
    // load 在 delete 返回后才 resolve：epoch 已前移，只能把详情返回调用方
    settleLoad(detail('conv-c'))
    await p
    await r
    expect(s.activeId.value).toBeNull()
    expect(s.lastLoaded.value).toBeNull()
    expect(s.loadingConversation.value).toBe(false)
  })

  it('load 失败：写 error 且重新抛出，activeId / lastLoaded 不被写脏', async () => {
    invoke.mockRejectedValueOnce(new Error('读不到这条会话'))
    const s = createAiSessions()
    s.activeId.value = 'conv-old'
    await expect(s.load('conv-x')).rejects.toThrow('读不到这条会话')
    expect(s.error.value).toContain('读不到这条会话')
    expect(s.activeId.value).toBe('conv-old')
    expect(s.lastLoaded.value).toBeNull()
  })
})

describe('useAiSessions：remove / clearAll 的归零与回刷', () => {
  it('remove 当前会话：调 delete {id} 后 activeId 归零，并 refresh 拉回新列表', async () => {
    invoke
      .mockResolvedValueOnce(detail('conv-1')) // load
      .mockResolvedValueOnce(undefined) // ai_history_delete
      .mockResolvedValueOnce([item({ id: 'conv-2', title: '下一条' })]) // refresh 的 list
    const s = createAiSessions()
    await s.load('conv-1')
    expect(s.activeId.value).toBe('conv-1')
    await s.remove('conv-1')
    expect(invoke.mock.calls[1]).toEqual(['ai_history_delete', { id: 'conv-1' }])
    expect(s.activeId.value).toBeNull()
    expect(invoke.mock.calls[2][0]).toBe('ai_history_list')
    expect(s.items.value[0]!.id).toBe('conv-2')
  })

  it('remove 非当前会话：activeId 保持不动（仍回刷）', async () => {
    invoke
      .mockResolvedValueOnce(detail('conv-1'))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([])
    const s = createAiSessions()
    await s.load('conv-1')
    await s.remove('conv-2')
    expect(s.activeId.value).toBe('conv-1')
    expect(invoke.mock.calls[1]).toEqual(['ai_history_delete', { id: 'conv-2' }])
    expect(invoke.mock.calls[2][0]).toBe('ai_history_list')
  })

  it('clearAll：调 ai_history_clear（无参）后 activeId 归零并 refresh', async () => {
    invoke
      .mockResolvedValueOnce(detail('conv-1'))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([])
    const s = createAiSessions()
    await s.load('conv-1')
    await s.clearAll()
    expect(invoke.mock.calls[1]).toEqual(['ai_history_clear'])
    expect(s.activeId.value).toBeNull()
    expect(invoke.mock.calls[2][0]).toBe('ai_history_list')
  })

  it('remove / clearAll 失败都把错误落人话，且不回刷（不静默吞）', async () => {
    const s1 = createAiSessions()
    s1.activeId.value = 'conv-1'
    invoke.mockRejectedValueOnce(new Error('删不掉'))
    await s1.remove('conv-1')
    expect(s1.error.value).toContain('删不掉')
    expect(s1.activeId.value).toBe('conv-1')
    expect(invoke).toHaveBeenCalledTimes(1)

    const s2 = createAiSessions()
    invoke.mockRejectedValueOnce(new Error('清不掉'))
    await s2.clearAll()
    expect(s2.error.value).toContain('清不掉')
    expect(invoke).toHaveBeenCalledTimes(2)
  })
})

describe('useAiSessions：startNew 与命令形状', () => {
  it('startNew 只把 activeId 归零，不调后端、不碰 items / lastLoaded', async () => {
    invoke.mockResolvedValueOnce(detail('conv-1'))
    const s = createAiSessions()
    await s.load('conv-1')
    const loaded = s.lastLoaded.value
    invoke.mockClear()
    s.startNew()
    expect(s.activeId.value).toBeNull()
    // C9：两个「新对话」入口靠这条共享信号清一次性交接
    expect(s.newChatEpoch.value).toBe(1)
    // load + startNew 各推进一次
    expect(s.loadEpoch.value).toBe(2)
    expect(invoke).not.toHaveBeenCalled()
    expect(s.items.value).toEqual([])
    expect(s.lastLoaded.value).toBe(loaded)
  })

  it('四个后端命令名与参数形状都对：参数是对象不是字符串（camelCase id）', async () => {
    invoke.mockImplementation((cmd: string) => {
      if (cmd === 'ai_history_list') return Promise.resolve([])
      if (cmd === 'ai_history_get') return Promise.resolve(detail('conv-9'))
      return Promise.resolve(undefined)
    })
    const s = createAiSessions()
    await s.refresh()
    await s.load('conv-9')
    await s.remove('conv-9')
    await s.clearAll()
    const names = invoke.mock.calls.map((c) => c[0])
    expect(names).toContain('ai_history_list')
    expect(names).toContain('ai_history_get')
    expect(names).toContain('ai_history_delete')
    expect(names).toContain('ai_history_clear')
    const getCall = invoke.mock.calls.find((c) => c[0] === 'ai_history_get')!
    expect(typeof getCall[1]).toBe('object')
    expect(getCall[1]).toEqual({ id: 'conv-9' })
    const delCall = invoke.mock.calls.find((c) => c[0] === 'ai_history_delete')!
    expect(delCall[1]).toEqual({ id: 'conv-9' })
    const clearCall = invoke.mock.calls.find((c) => c[0] === 'ai_history_clear')!
    expect(clearCall).toHaveLength(1)
  })
})

describe('F-47：历史坏档留档的列表 / 恢复 / 导出', () => {
  it('refreshCorrupt 调 ai_history_corrupt_list 更新列表；失败清列表并落提示', async () => {
    const rows = [{ name: 'history.corrupt-1700000000.json', at: 1_700_000_000, size: 42 }]
    invoke.mockResolvedValueOnce(rows)
    const s = createAiSessions()
    await s.refreshCorrupt()
    expect(invoke.mock.calls[0]).toEqual(['ai_history_corrupt_list'])
    expect(s.corrupt.value).toEqual(rows)
    expect(s.historyNotice.value).toBeNull()

    invoke.mockRejectedValueOnce(new Error('目录读不到'))
    await s.refreshCorrupt()
    expect(s.corrupt.value).toEqual([])
    expect(s.historyNotice.value).toContain('坏档留档列表读取失败')
    expect(s.historyNotice.value).toContain('目录读不到')
  })

  it('restoreCorrupt 调 ai_history_corrupt_restore {name}，成功后刷列表与坏档并写成功提示', async () => {
    invoke
      .mockResolvedValueOnce({ restored: 2, existing: 0, dropped: 0, malformed: 0, total: 3 })
      .mockResolvedValueOnce([item({ id: 'c1' }), item({ id: 'c2' }), item({ id: 'c3' })])
      .mockResolvedValueOnce([])
    const s = createAiSessions()
    s.error.value = '旧错误'
    s.corrupt.value = [{ name: 'history.corrupt-1700000000.json', at: 1_700_000_000, size: 42 }]
    await s.restoreCorrupt('history.corrupt-1700000000.json')
    expect(invoke.mock.calls[0]).toEqual([
      'ai_history_corrupt_restore',
      { name: 'history.corrupt-1700000000.json' },
    ])
    expect(invoke.mock.calls[1]).toEqual(['ai_history_list'])
    expect(invoke.mock.calls[2]).toEqual(['ai_history_corrupt_list'])
    expect(s.historyNotice.value).toBe('已从留档恢复 2 条对话（当前共 3 条）')
    expect(s.items.value).toHaveLength(3)
    expect(s.corrupt.value).toEqual([])
    expect(s.error.value).toBeNull()
    expect(s.historyBusy.value).toBe(false)
  })

  it('restoreCorrupt 恢复 0 条也有如实提示；失败写提示且不动当前列表 / 坏档', async () => {
    const s = createAiSessions()
    const cases: Array<{ out: Record<string, number>; want: string }> = [
      {
        out: { restored: 0, existing: 1, dropped: 0, malformed: 0, total: 1 },
        want: '留档里的对话都已存在（当前共 1 条）',
      },
      {
        out: { restored: 1, existing: 1, dropped: 2, malformed: 1, total: 5 },
        want: '已从留档恢复 1 条对话（当前共 5 条），另有 1 条已存在，1 条解析失败，2 条因 200 条上限被丢弃；留档仍保留，可导出原文',
      },
      {
        out: { restored: 0, existing: 0, dropped: 0, malformed: 0, total: 0 },
        want: '没有并入新对话（当前共 0 条）',
      },
      {
        out: { restored: 0, existing: 1, dropped: 0, malformed: 1, total: 2 },
        want: '没有并入新对话（当前共 2 条），其中 1 条已存在，1 条解析失败；留档仍保留，可导出原文',
      },
      {
        out: { restored: 0, existing: 1, dropped: 1, malformed: 0, total: 3 },
        want: '没有并入新对话（当前共 3 条），其中 1 条已存在，1 条因 200 条上限被丢弃；留档仍保留，可导出原文',
      },
    ]
    for (const [i, c] of cases.entries()) {
      invoke
        .mockResolvedValueOnce(c.out)
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
      await s.restoreCorrupt(`history.corrupt-${i}.json`)
      expect(s.historyNotice.value, `case ${i}`).toBe(c.want)
    }

    invoke.mockReset()
    invoke.mockRejectedValueOnce('这份留档不是能解析的对话历史')
    const beforeItems = s.items.value
    s.corrupt.value = [{ name: 'history.corrupt-2.json', at: 2, size: 9 }]
    await s.restoreCorrupt('history.corrupt-2.json')
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(s.historyNotice.value).toContain('恢复留档失败')
    expect(s.historyNotice.value).toContain('不是能解析的对话历史')
    expect(s.items.value).toBe(beforeItems)
    expect(s.corrupt.value).toHaveLength(1)
    expect(s.historyBusy.value).toBe(false)
  })

  it('exportCorrupt 读原文并 downloadText；失败写提示、不下载', async () => {
    invoke.mockResolvedValueOnce('{"conversations":[')
    const s = createAiSessions()
    await s.exportCorrupt('history.corrupt-1700000000.json')
    expect(invoke.mock.calls[0]).toEqual([
      'ai_history_corrupt_read',
      { name: 'history.corrupt-1700000000.json' },
    ])
    expect(vi.mocked(downloadText)).toHaveBeenCalledWith(
      'history.corrupt-1700000000.json',
      '{"conversations":[',
      'text/plain;charset=utf-8',
    )
    expect(s.historyNotice.value).toBe('已导出坏档留档：history.corrupt-1700000000.json')

    vi.mocked(downloadText).mockClear()
    invoke.mockRejectedValueOnce(new Error('读不到'))
    await s.exportCorrupt('history.corrupt-2.json')
    expect(vi.mocked(downloadText)).not.toHaveBeenCalled()
    expect(s.historyNotice.value).toContain('导出留档失败')
    expect(s.historyNotice.value).toContain('读不到')
    expect(s.historyBusy.value).toBe(false)
  })
})
