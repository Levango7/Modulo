/**
 * `useCron` 的胶水层单测（PR-F2）：调度判定在 `cron.test.ts`，这里钉的是"必须活在
 * 组件层"的那几条 —— invoke 只代表受理、跑完以 done 帧为准、超时发停止、错过不补跑、
 * 翻天清空调度状态。invoke 与 Channel 都是 mock（shell.test.ts 同款：vi.hoisted + vi.mock）。
 *
 * 两个夹具纪律：
 * - 种子必须在 `createCron` **之前**写进 storage（构造时就读档，事后写它看不见）；
 * - `start()` 自带第一次对表 —— 想观察"这一次对表发生了什么"，直接调 `tick()`。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

const { invoke, FakeChannel } = vi.hoisted(() => {
  const invoke = vi.fn()
  class FakeChannel {
    static last: FakeChannel | null = null
    onmessage: ((c: { delta?: string; done?: boolean; error?: string | null }) => void) | null = null
    constructor() {
      FakeChannel.last = this
    }
  }
  return { invoke, FakeChannel }
})
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: FakeChannel }))

import { createCron, RUN_TIMEOUT_MS } from '../../src/vue/useCron'
import { CRON_DOC_KEY } from '../../src/vue/cron'
import { memoryStorage } from '../../src/vue/store'
import { createTasks, type TasksApi } from '../../src/vue/useTasks'
import type { ScheduledRunAgent } from '../../src/vue/scheduledAgent'

const NINE = new Date(2026, 10, 8, 9, 0, 0, 0)
let fake = new Date(NINE.getTime())

interface MakeOpts {
  /** 建组件前写进 CRON_DOC_KEY 的种子（tasks/runs/调度状态） */
  seed?: unknown
  providers?: () => { id: string }[]
  canRun?: () => boolean
  /** 「智囊笔」（第三十九笔）：只读版面简报注入缝 */
  brief?: () => string
  /** 调度统一第一刀：给 cron 一份任务账本 */
  tasks?: TasksApi
  /** 调度统一第 2 小步：注入后台 agent runner */
  runAgent?: ScheduledRunAgent
}

function makeCron(opts: MakeOpts = {}) {
  const storage = memoryStorage()
  if (opts.seed !== undefined) {
    storage.set(CRON_DOC_KEY, JSON.stringify({ schemaVersion: 1, ...opts.seed }))
  }
  const cron = createCron({
    storage,
    now: () => new Date(fake.getTime()),
    providers: opts.providers ?? (() => [{ id: 'p1' }]),
    ...(opts.canRun ? { canRun: opts.canRun } : {}),
    ...(opts.brief ? { brief: opts.brief } : {}),
    ...(opts.tasks ? { tasks: opts.tasks } : {}),
    ...(opts.runAgent ? { runAgent: opts.runAgent } : {}),
  })
  return { cron, storage }
}

const seedTask = (over: Partial<{ time: string; enabled: boolean; prompt: string }> = {}) => ({
  tasks: [
    { id: 'c1', prompt: '早安整理', time: '09:00', providerId: 'p1', enabled: true, createdAt: 0, ...over },
  ],
  runs: [],
})

describe('调度统一第 2 小步：runAgent 走后台宿主（不直连 ai_chat）', () => {
  it('注入 runAgent 后 invoke 不调用；runner 结果记 ok + conversationId', async () => {
    const runner = vi.fn(async () => ({ text: '后台答复', conversationId: 'conv-bg' }))
    const { cron } = makeCron({ seed: seedTask(), runAgent: runner })
    cron.tick()
    await vi.waitFor(() => expect(cron.runs.value).toHaveLength(1))
    expect(invoke).not.toHaveBeenCalled()
    expect(runner).toHaveBeenCalledWith('早安整理', 'p1')
    expect(cron.runs.value[0]).toMatchObject({
      taskId: 'c1',
      status: 'ok',
      text: '后台答复',
      convId: 'conv-bg',
    })
  })

  it('runAgent 返回 error / 抛错 → 都记 error', async () => {
    const r1 = vi.fn(async () => ({ text: '半截', error: '后台失败', conversationId: null }))
    const { cron } = makeCron({ seed: seedTask(), runAgent: r1 })
    cron.tick()
    await vi.waitFor(() => expect(cron.runs.value).toHaveLength(1))
    expect(cron.runs.value[0]).toMatchObject({ status: 'error', error: '后台失败', text: '半截' })

    const r2 = vi.fn(async () => {
      throw new Error('直接炸了')
    })
    const h2 = makeCron({ seed: seedTask(), runAgent: r2 })
    h2.cron.tick()
    await vi.waitFor(() => expect(h2.cron.runs.value).toHaveLength(1))
    expect(h2.cron.runs.value[0]!.status).toBe('error')
    expect(h2.cron.runs.value[0]!.error ?? '').toContain('直接炸了')
  })
})

beforeEach(() => {
  fake = new Date(NINE.getTime())
  invoke.mockReset()
  invoke.mockResolvedValue({ conversationId: 'conv-1' })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useCron：执行（跑完的判据是 done 帧，不是 await）', () => {
  it('到点 tick 按任务的提示词发了 ai_chat；done 帧后记 ok 并落盘', async () => {
    const { cron, storage } = makeCron({ seed: seedTask() })
    const started = cron.tick()
    expect(started.map((t) => t.id)).toEqual(['c1'])
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke.mock.calls[0][0]).toBe('ai_chat')
    expect((invoke.mock.calls[0][1] as { messages: { content: string }[] }).messages[0].content).toBe('早安整理')
    // invoke 已 resolve，但流还没完 —— 此刻不能有记录（await 只代表"受理了"）
    await Promise.resolve()
    expect(cron.runs.value).toHaveLength(0)
    FakeChannel.last!.onmessage!({ delta: '你好', done: false })
    FakeChannel.last!.onmessage!({ delta: '，整理好了', done: true })
    expect(cron.runs.value).toHaveLength(1)
    expect(cron.runs.value[0]).toMatchObject({
      taskId: 'c1',
      status: 'ok',
      text: '你好，整理好了',
      // 第四十三笔：运行记录带上那次对话的会话 id —— 「看全文」据此直达
      convId: 'conv-1',
    })
    // 落盘的是整份文档（任务 + 记录 + 当天调度状态）
    const round = JSON.parse(storage.get(CRON_DOC_KEY) ?? '{}')
    expect(round.tasks).toHaveLength(1)
    expect(round.fired).toEqual(['c1'])
  })

  it('错误帧记 error（人话由 Rust 给，这里不加工）', () => {
    const { cron } = makeCron({ seed: seedTask() })
    cron.tick()
    FakeChannel.last!.onmessage!({ delta: '', done: true, error: 'API key 无效，去设置里重新填入' })
    expect(cron.runs.value[0]).toMatchObject({ status: 'error', error: 'API key 无效，去设置里重新填入' })
  })

  it('先出文本后出错：text 与 error 都在记录里（界面要把失败原因单独显示）', () => {
    const { cron } = makeCron({ seed: seedTask() })
    cron.tick()
    FakeChannel.last!.onmessage!({ delta: '写了一', done: false })
    FakeChannel.last!.onmessage!({ delta: '半', done: false })
    FakeChannel.last!.onmessage!({ delta: '', done: true, error: '上游断了' })
    expect(cron.runs.value[0]).toMatchObject({ status: 'error', text: '写了一半', error: '上游断了' })
  })

  it('invoke 直接拒绝（网页/凭据类失败）也记 error', async () => {
    invoke.mockRejectedValueOnce(new Error('boom'))
    const { cron } = makeCron({ seed: seedTask() })
    cron.tick()
    await Promise.resolve()
    await Promise.resolve()
    expect(cron.runs.value[0]).toMatchObject({ status: 'error', error: expect.stringContaining('boom') })
  })

  it('超时：等满 3 分钟记失败，并对那次对话发 ai_chat_cancel', async () => {
    vi.useFakeTimers()
    const { cron } = makeCron({ seed: seedTask() })
    cron.tick()
    await vi.advanceTimersByTimeAsync(RUN_TIMEOUT_MS + 1_000)
    expect(cron.runs.value[0].status).toBe('error')
    expect(cron.runs.value[0].error).toContain('放弃等待')
    const cancel = invoke.mock.calls.find((c) => c[0] === 'ai_chat_cancel')
    expect(cancel, '超时后对那次对话发了停止').toBeTruthy()
    expect((cancel![1] as { conversationId: string }).conversationId).toBe('conv-1')
  })

  it('没有模型服务：记 error，不发请求', () => {
    const { cron } = makeCron({ seed: seedTask(), providers: () => [] })
    cron.tick()
    expect(invoke).not.toHaveBeenCalled()
    expect(cron.runs.value[0]).toMatchObject({ status: 'error', error: expect.stringContaining('模型服务') })
  })

  it('已 fired 的任务不再跑（先记账后执行的那一半）：第二次 tick 不重发', () => {
    const { cron } = makeCron({ seed: seedTask() })
    expect(cron.tick()).toHaveLength(1)
    expect(cron.tick()).toEqual([])
    expect(invoke).toHaveBeenCalledTimes(1)
  })
})

describe('useCron：错过与翻新（错过不补跑，是新的一天才重新算）', () => {
  it('过点的任务第一次对表记 missed；第二次不再记（不重复刷屏）', () => {
    fake = new Date(2026, 10, 8, 12, 0, 0, 0)
    const { cron } = makeCron({ seed: seedTask() })
    expect(cron.tick()).toEqual([])
    const first = cron.runs.value.filter((r) => r.status === 'missed')
    expect(first).toHaveLength(1)
    expect(first[0].error).toContain('不补跑')
    cron.tick()
    expect(cron.runs.value.filter((r) => r.status === 'missed')).toHaveLength(1)
  })

  /**
   * missed 文案回归钉（2026-11-29，定时页迁真实页的同刀必修项）。
   *
   * 原文案是「错过了（几点，应用当时没在跑）—— 不补跑，**要看就手动跑一次**」，
   * 两处失实：
   * ① 「要看就手动跑一次」承诺了一个**界面上根本没有的按钮**（`CronApi` 没有
   *    `runNow`，全仓也没有这个入口）⇒ 用户照着做会发现做不到；
   * ② 「应用当时没在跑」把触发条件说窄了 —— 机器睡眠、窗口最小化后浏览器把 60s
   *    定时器节流，都会让那一分钟没 tick，那一刻应用其实开着。
   *
   * 定稿：「错过了（几点，**到点那一刻没跑成**）—— 不补跑，这次没跑成」。
   *
   * 注意：**历史已落盘的 missed 记录照旧显示旧文案，不改写**（本条只钉新产生的记录）。
   */
  it('错过记录的新文案：说清「到点那一刻没跑成」，不承诺「手动跑一次」', () => {
    fake = new Date(2026, 10, 8, 12, 0, 0, 0)
    const { cron } = makeCron({ seed: seedTask() })
    cron.tick()
    const missed = cron.runs.value.filter((r) => r.status === 'missed')
    expect(missed).toHaveLength(1)
    const err = missed[0].error ?? ''
    expect(err, '新文案要说清那一刻没跑成').toContain('到点那一刻没跑成')
    expect(err, '不承诺界面上没有的「手动跑一次」').not.toContain('手动跑一次')
    expect(err, '不把触发条件说窄成「应用当时没在跑」').not.toContain('应用当时没在跑')
    expect(err, '仍然说清不补跑').toContain('不补跑')
  })

  it('翻到第二天：状态清空，同一任务再过点就再记一条（每天各自的错过）', () => {
    fake = new Date(2026, 10, 8, 12, 0, 0, 0)
    const { cron } = makeCron({ seed: seedTask() })
    cron.tick()
    fake = new Date(2026, 10, 9, 12, 0, 0, 0)
    cron.tick()
    expect(cron.runs.value.filter((r) => r.status === 'missed')).toHaveLength(2)
  })

  it('canRun=false（网页版）start() 不开表：怎么等都不会发请求', () => {
    vi.useFakeTimers()
    const { cron } = makeCron({ seed: seedTask(), canRun: () => false })
    cron.start()
    vi.advanceTimersByTime(10 * 60_000)
    expect(invoke).not.toHaveBeenCalled()
    expect(cron.runs.value).toHaveLength(0)
  })
})

describe('useCron：智囊笔 —— 只读版面简报（第三十九笔）', () => {
  it('注入 brief：system 块在前（含只读边界与简报），user 仍是提示词原样', async () => {
    const { cron } = makeCron({ seed: seedTask(), brief: () => '- 待办：把投影跑绿' })
    cron.tick()
    const args = invoke.mock.calls[0][1] as { messages: { role: string; content: string }[] }
    expect(args.messages).toHaveLength(2)
    expect(args.messages[0].role).toBe('system')
    expect(args.messages[0].content).toContain('- 待办：把投影跑绿')
    expect(args.messages[0].content).toContain('@@act')
    expect(args.messages[1]).toEqual({ role: 'user', content: '早安整理' })
    // 请求不带 tools —— 定时任务没有任何写通道
    expect('tools' in (args as unknown as Record<string, unknown>)).toBe(false)
    FakeChannel.last!.onmessage!({ delta: '报告', done: true })
    expect(cron.runs.value[0]).toMatchObject({ status: 'ok', text: '报告' })
  })

  it('简报生成抛错不弄死任务：降级成一句话，照常记 ok', () => {
    const { cron } = makeCron({
      seed: seedTask(),
      brief: () => {
        throw new Error('boom')
      },
    })
    cron.tick()
    const args = invoke.mock.calls[0][1] as { messages: { role: string; content: string }[] }
    expect(args.messages[0].content).toContain('（版面简报生成失败）')
    FakeChannel.last!.onmessage!({ delta: '照常', done: true })
    expect(cron.runs.value[0].status).toBe('ok')
  })

  it('不注入 brief：messages 只有一条 user（逐字退回旧行为）', () => {
    const { cron } = makeCron({ seed: seedTask() })
    cron.tick()
    const args = invoke.mock.calls[0][1] as { messages: { role: string; content: string }[] }
    expect(args.messages).toHaveLength(1)
    expect(args.messages[0]).toEqual({ role: 'user', content: '早安整理' })
    expect('tools' in (args as unknown as Record<string, unknown>)).toBe(false)
  })
})

describe('useCron：增删改与落盘', () => {
  it('toggle 落盘（重启还读得回来靠 DATA_KEYS，这里钉写入面）', () => {
    const { cron, storage } = makeCron()
    cron.add({ prompt: '早安', time: '09:00', providerId: 'p1' })
    const id = cron.tasks.value[0].id
    cron.toggle(id)
    expect(JSON.parse(storage.get(CRON_DOC_KEY) ?? '{}').tasks[0].enabled).toBe(false)
    cron.toggle(id)
    expect(JSON.parse(storage.get(CRON_DOC_KEY) ?? '{}').tasks[0].enabled).toBe(true)
  })

  it('remove 连它的运行记录一起清（挂着死任务的记录只会让人误会还能点）', () => {
    fake = new Date(2026, 10, 8, 12, 0, 0, 0)
    const { cron } = makeCron({ seed: seedTask() })
    cron.tick()
    expect(cron.runs.value.length).toBeGreaterThan(0)
    cron.remove('c1')
    expect(cron.tasks.value).toHaveLength(0)
    expect(cron.runs.value).toHaveLength(0)
  })

  it('add 的拒收逐条透传（带合法 provider 时仍走 addTask 自己的闸门），不入库就不写盘', () => {
    const { cron, storage } = makeCron()
    const before = storage.get(CRON_DOC_KEY)
    expect(cron.add({ prompt: '   ', time: '09:00', providerId: 'p1' })).toEqual(['提示词不能为空'])
    expect(storage.get(CRON_DOC_KEY)).toBe(before)
  })
})

describe('useCron 硬化接线：坏档不花钱、provider 不换家', () => {
  it('坏档从 storage 读入：坏 weekday / 超长 prompt / 重复 (time,prompt) 都不进任务，tick 只跑该跑的那条', () => {
    const { cron } = makeCron({
      seed: {
        tasks: [
          { id: 'bad-wd', prompt: '坏周几', time: '09:00', weekday: ['x'], providerId: 'p1', enabled: true },
          { id: 'long', prompt: 'x'.repeat(4001), time: '09:00', providerId: 'p1', enabled: true },
          { id: 'dup1', prompt: '周报', time: '09:00', providerId: 'p1', enabled: true },
          { id: 'dup2', prompt: ' 周报 ', time: '09:00', providerId: 'p1', enabled: true },
        ],
        runs: [],
      },
    })
    // 这条断言钉的是**接线**：把 createCron 里的 parseCronDoc 换成裸 JSON.parse 会红
    expect(cron.tasks.value.map((t) => t.id)).toEqual(['dup1'])
    expect(cron.tick().map((t) => t.id)).toEqual(['dup1'])
    expect(invoke.mock.calls.filter((c) => c[0] === 'ai_chat')).toHaveLength(1)
  })

  it('tick 在发请求前就把 fired 落盘（先记账；不等 done 帧）', () => {
    const { cron, storage } = makeCron({ seed: seedTask() })
    cron.tick()
    // 没有任何 done 帧也要能读到 fired —— 删掉 tick 里那一句 persist 会红
    const round = JSON.parse(storage.get(CRON_DOC_KEY) ?? '{}')
    expect(round.fired).toEqual(['c1'])
  })

  it('任务指向的 provider 已删除：零 ai_chat、记 error、不回落第一个（批 2）', () => {
    const { cron } = makeCron({
      seed: {
        tasks: [{ id: 'c1', prompt: '周报', time: '09:00', providerId: 'p9', enabled: true, createdAt: 0 }],
        runs: [],
      },
      providers: () => [{ id: 'p1' }],
    })
    expect(cron.tick().map((t) => t.id)).toEqual(['c1'])
    expect(invoke).not.toHaveBeenCalled()
    expect(cron.runs.value[0]).toMatchObject({ taskId: 'c1', status: 'error' })
    expect(cron.runs.value[0]!.error).toContain('已不存在')
  })

  it('执行用任务自己存的服务：providers [p1,p2] + task p2 ⇒ ai_chat providerId=p2（正向接线）', () => {
    const { cron } = makeCron({
      seed: {
        tasks: [{ id: 'c1', prompt: '周报', time: '09:00', providerId: 'p2', enabled: true, createdAt: 0 }],
        runs: [],
      },
      providers: () => [{ id: 'p1' }, { id: 'p2' }],
    })
    cron.tick()
    expect(invoke.mock.calls[0]![1]).toMatchObject({ providerId: 'p2' })
  })

  it('add 合法任务把 providerId 原样落库', () => {
    const { cron } = makeCron({ providers: () => [{ id: 'p1' }, { id: 'p2' }] })
    expect(cron.add({ prompt: '周报', time: '10:00', providerId: 'p2' })).toEqual([])
    expect(cron.tasks.value[0]!.providerId).toBe('p2')
  })

  it('add：未知 / 空 providerId 拒收、不落盘（批 2）', () => {
    const { cron } = makeCron()
    expect(cron.add({ prompt: '周报', time: '10:00', providerId: 'p9' }).join()).toContain('已不存在')
    expect(cron.add({ prompt: '周报', time: '10:01', providerId: '' }).join()).toContain('还没指定')
    expect(cron.tasks.value).toHaveLength(0)
  })

  it('invoke 拒绝的长 / 带路径错误：进运行记录前已截断且隐去路径（批 3）', async () => {
    invoke.mockRejectedValueOnce(new Error(`读 C:\\Users\\alice\\secret.json 失败 ${'x'.repeat(400)}`))
    const { cron } = makeCron({ seed: seedTask() })
    cron.tick()
    await Promise.resolve()
    await Promise.resolve()
    const err = cron.runs.value[0]!.error ?? ''
    expect(err).not.toContain('alice')
    expect(err).toContain('路径已隐去')
    expect(err.length).toBeLessThan(400)
  })
})

describe('调度统一第一刀：定时执行也落任务账本（2026-12-21）', () => {
  it('tick 触发建任务；usage 记到任务 run；done 后 settle done 并 attachRun 会话', async () => {
    const ledger = createTasks(memoryStorage(), () => 1000)
    const { cron } = makeCron({ seed: seedTask(), tasks: ledger })
    cron.tick()
    expect(ledger.tasks.value).toHaveLength(1)
    expect(ledger.tasks.value[0]!.goal).toBe('早安整理')
    expect(ledger.tasks.value[0]!.status).toBe('running')
    await Promise.resolve()
    const push = FakeChannel.last!.onmessage as (ev: unknown) => void
    push({ t: 'usage', usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } })
    push({ t: 'text', delta: '早安' })
    push({ t: 'done', reason: 'stop' })
    await Promise.resolve()
    const t = ledger.tasks.value[0]!
    expect(t.status).toBe('done')
    expect(t.conversationId).toBe('conv-1')
    expect(t.runs[0]!.conversationId).toBe('conv-1')
    expect(t.runs[0]!.usage).toEqual({
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
      calls: 1,
    })
  })

  it('找不到 provider ⇒ 也落一条 failed 的任务；有 provider 时错误帧 ⇒ settle failed', async () => {
    const ledger = createTasks(memoryStorage(), () => 1000)
    makeCron({ seed: seedTask(), providers: () => [], tasks: ledger }).cron.tick()
    expect(ledger.tasks.value[0]!.status).toBe('failed')

    const ledger2 = createTasks(memoryStorage(), () => 1000)
    const { cron } = makeCron({ seed: seedTask(), tasks: ledger2 })
    cron.tick()
    await Promise.resolve()
    const push = FakeChannel.last!.onmessage as (ev: unknown) => void
    push({ t: 'error', message: '模型服务报错' })
    push({ t: 'done', reason: 'error' })
    expect(ledger2.tasks.value[0]!.status).toBe('failed')
  })
})
