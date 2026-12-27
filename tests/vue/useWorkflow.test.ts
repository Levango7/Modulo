/**
 * `useWorkflow` 的胶水层单测（PR-F3）：串接判定在 `workflow.test.ts`，这里钉的是"必须活在
 * 组件层"的那几条 —— invoke 只代表受理、跑完以 done 帧为准、首败即停、一次只跑一个、
 * 超时发停止、跑完才落盘。invoke 与 Channel 都是 mock（useCron.test.ts 同款：vi.hoisted + vi.mock）。
 *
 * 夹具纪律：种子必须在 `createWorkflow` **之前**写进 storage（构造时就读档，事后写它看不见）。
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

import {
  cleanAuthoritative,
  createWorkflow,
  STEP_TIMEOUT_MS,
  tauriWorkflowBridge,
  type WorkflowBridge,
  type WorkflowSnapshot,
} from '../../src/vue/useWorkflow'
import { WORKFLOW_DOC_KEY } from '../../src/vue/workflow'
import { memoryStorage } from '../../src/vue/store'
import type { ScheduledRunAgent } from '../../src/vue/scheduledAgent'
import { createTasks, type TasksApi } from '../../src/vue/useTasks'

const NINE = new Date(2026, 10, 8, 9, 0, 0, 0)
let fake = new Date(NINE.getTime())

interface MakeOpts {
  /** 建组件前写进 WORKFLOW_DOC_KEY 的种子（flows/runs） */
  seed?: { flows?: unknown[]; runs?: unknown[] }
  providers?: () => { id: string }[]
  /** 调度统一第 2 小步：注入后台 agent runner */
  runAgent?: ScheduledRunAgent
  tasks?: TasksApi
  bridge?: WorkflowBridge
  onWriteError?: (message: string | null) => void
}

function makeWorkflow(opts: MakeOpts = {}) {
  const storage = memoryStorage()
  if (opts.seed !== undefined) {
    storage.set(
      WORKFLOW_DOC_KEY,
      JSON.stringify({ schemaVersion: 1, flows: opts.seed.flows ?? [], runs: opts.seed.runs ?? [] }),
    )
  }
  const workflow = createWorkflow({
    storage,
    now: () => new Date(fake.getTime()),
    providers: opts.providers ?? (() => [{ id: 'p1' }]),
    ...(opts.bridge ? { bridge: opts.bridge } : {}),
    ...(opts.onWriteError ? { onWriteError: opts.onWriteError } : {}),
    ...(opts.runAgent ? { runAgent: opts.runAgent } : {}),
    ...(opts.tasks ? { tasks: opts.tasks } : {}),
  })
  return { workflow, storage }
}

const seedFlow = (over: Record<string, unknown> = {}) => ({
  flows: [
    {
      id: 'w1',
      name: '搜集再归纳',
      steps: [
        { id: 's1', prompt: '搜一搜' },
        { id: 's2', prompt: '归纳成三条' },
      ],
      providerId: 'p1',
      createdAt: 0,
      ...over,
    },
  ],
  runs: [],
})

/** 把微任务队列冲干净（串行跑下一步是在 await 之后才建 Channel 的） */
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

const contentOf = (call: unknown): string =>
  (call as { messages: { content: string }[] }).messages[0].content

beforeEach(() => {
  fake = new Date(NINE.getTime())
  invoke.mockReset()
  invoke.mockResolvedValue({ conversationId: 'conv-1' })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useWorkflow：顺次执行（跑完的判据是 done 帧，不是 await）', () => {
  it('两步顺次跑：第二步的提示词里带着第一步的产出', async () => {
    const { workflow } = makeWorkflow({ seed: seedFlow() })
    expect(workflow.run('w1')).toBe(true)
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(contentOf(invoke.mock.calls[0][1])).toBe('搜一搜')
    // invoke 已 resolve，但第一步的流还没完 —— 此刻不能有记录
    await Promise.resolve()
    expect(workflow.runs.value).toHaveLength(0)
    expect(workflow.running.value).toBe('w1')
    FakeChannel.last!.onmessage!({ delta: '搜到的原文', done: true })
    await flush()
    expect(invoke).toHaveBeenCalledTimes(2)
    expect(contentOf(invoke.mock.calls[1][1])).toContain('归纳成三条')
    expect(contentOf(invoke.mock.calls[1][1])).toContain('搜到的原文')
    FakeChannel.last!.onmessage!({ delta: '三条结论', done: true })
    await flush()
    expect(workflow.runs.value).toHaveLength(1)
    expect(workflow.runs.value[0]).toMatchObject({ flowId: 'w1', status: 'ok' })
    expect(workflow.runs.value[0].steps).toHaveLength(2)
    expect(workflow.runs.value[0].steps[0].text).toBe('搜到的原文')
    expect(workflow.runs.value[0].steps[1].text).toBe('三条结论')
    expect(workflow.running.value).toBeNull()
  })

  it('首败即停：第一步没跑通，后面几步不再发请求', async () => {
    const { workflow } = makeWorkflow({ seed: seedFlow() })
    workflow.run('w1')
    FakeChannel.last!.onmessage!({ delta: '', done: true, error: 'API key 无效，去设置里重新填入' })
    await flush()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(workflow.runs.value).toHaveLength(1)
    expect(workflow.runs.value[0].status).toBe('error')
    expect(workflow.runs.value[0].error).toContain('第 1 步没跑通')
    expect(workflow.runs.value[0].error).toContain('API key 无效')
    expect(workflow.runs.value[0].steps).toHaveLength(1)
  })

  it('第二步没跑通：错误里说的是第 2 步', async () => {
    const { workflow } = makeWorkflow({ seed: seedFlow() })
    workflow.run('w1')
    FakeChannel.last!.onmessage!({ delta: '搜到的原文', done: true })
    await flush()
    FakeChannel.last!.onmessage!({ delta: '', done: true, error: '模型服务不可用' })
    await flush()
    expect(invoke).toHaveBeenCalledTimes(2)
    expect(workflow.runs.value[0].status).toBe('error')
    expect(workflow.runs.value[0].error).toContain('第 2 步没跑通')
  })

  it('invoke 直接拒绝（凭据类失败）也记 error，并同样首败即停', async () => {
    invoke.mockRejectedValueOnce(new Error('boom'))
    const { workflow } = makeWorkflow({ seed: seedFlow() })
    workflow.run('w1')
    await flush()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(workflow.runs.value[0]).toMatchObject({ status: 'error', error: expect.stringContaining('boom') })
  })

  it('超时：等满 3 分钟记失败，并对那次对话发 ai_chat_cancel', async () => {
    vi.useFakeTimers()
    const { workflow } = makeWorkflow({ seed: seedFlow() })
    workflow.run('w1')
    await vi.advanceTimersByTimeAsync(STEP_TIMEOUT_MS + 1_000)
    expect(workflow.runs.value[0].status).toBe('error')
    expect(workflow.runs.value[0].error).toContain('放弃等待')
    const cancel = invoke.mock.calls.find((c) => c[0] === 'ai_chat_cancel')
    expect(cancel, '超时后对那次对话发了停止').toBeTruthy()
    expect((cancel![1] as { conversationId: string }).conversationId).toBe('conv-1')
  })

  it('没有模型服务：记 error，不发请求', async () => {
    const { workflow } = makeWorkflow({ seed: seedFlow(), providers: () => [] })
    workflow.run('w1')
    await flush()
    expect(invoke).not.toHaveBeenCalled()
    expect(workflow.runs.value[0]).toMatchObject({ status: 'error', error: expect.stringContaining('模型服务') })
  })

  it('流程里存的模型服务没了：不回落，零请求、记 error（与 cron 同口径）', async () => {
    const { workflow } = makeWorkflow({ seed: seedFlow({ providerId: 'gone' }), providers: () => [{ id: 'p9' }] })
    workflow.run('w1')
    await flush()
    expect(invoke).not.toHaveBeenCalled()
    expect(workflow.runs.value[0]).toMatchObject({ status: 'error' })
    expect(workflow.runs.value[0].error).toContain('已不存在')
  })

  it('执行用流程自己存的服务（providers [p1,p9] + flow p9 ⇒ providerId=p9）', () => {
    const { workflow } = makeWorkflow({
      seed: seedFlow({ providerId: 'p9' }),
      providers: () => [{ id: 'p1' }, { id: 'p9' }],
    })
    workflow.run('w1')
    expect((invoke.mock.calls[0][1] as { providerId: string }).providerId).toBe('p9')
  })

  it('invoke 拒绝的长 / 带路径错误：运行记录与步骤错误都收窄（批 3 相邻面）', async () => {
    invoke.mockRejectedValueOnce(new Error(`读 C:\\Users\\alice\\secret.json 失败 ${'x'.repeat(400)}`))
    const { workflow } = makeWorkflow({ seed: seedFlow() })
    workflow.run('w1')
    await flush()
    const run = workflow.runs.value[0]!
    expect(run.status).toBe('error')
    expect(run.error).not.toContain('alice')
    expect(run.error).toContain('路径已隐去')
    const stepErr = run.steps[0]?.error ?? ''
    expect(stepErr).not.toContain('alice')
    expect(stepErr).toContain('路径已隐去')
  })

  it('一次只跑一个：已经有在跑的时候，第二次直接被拒（并发跑 = 双倍花钱）', () => {
    const { workflow } = makeWorkflow({ seed: seedFlow() })
    expect(workflow.run('w1')).toBe(true)
    expect(workflow.run('w1')).toBe(false)
    expect(workflow.run('nope')).toBe(false)
    expect(invoke).toHaveBeenCalledTimes(1)
  })
})

describe('useWorkflow：增删改与落盘', () => {
  it('种子在构造时读档（事后写 storage 它看不见）', () => {
    const { workflow, storage } = makeWorkflow({ seed: seedFlow() })
    expect(workflow.flows.value).toHaveLength(1)
    storage.set(WORKFLOW_DOC_KEY, JSON.stringify({ flows: [], runs: [] }))
    expect(workflow.flows.value).toHaveLength(1)
  })

  it('add 落盘；拒收时清单不动也不写盘', () => {
    const { workflow, storage } = makeWorkflow()
    expect(workflow.add({ name: '搜集再归纳', prompts: ['搜一搜', '归纳成三条'], providerId: 'p1' })).toHaveLength(0)
    expect(workflow.flows.value).toHaveLength(1)
    expect(JSON.parse(storage.get(WORKFLOW_DOC_KEY) ?? '{}').flows).toHaveLength(1)
    const before = storage.get(WORKFLOW_DOC_KEY)
    expect(workflow.add({ name: '  ', prompts: ['a', 'b'] })).toHaveLength(1)
    expect(storage.get(WORKFLOW_DOC_KEY)).toBe(before)
  })

  it('remove 连它的运行记录一起清（挂着死流程的记录只会让人误会还能点）', async () => {
    const { workflow } = makeWorkflow({ seed: seedFlow() })
    workflow.run('w1')
    FakeChannel.last!.onmessage!({ delta: '搜到的原文', done: true })
    await flush()
    FakeChannel.last!.onmessage!({ delta: '三条结论', done: true })
    await flush()
    expect(workflow.runs.value.length).toBeGreaterThan(0)
    workflow.remove('w1')
    expect(workflow.flows.value).toHaveLength(0)
    expect(workflow.runs.value).toHaveLength(0)
  })

  it('跑的过程中不落盘：跑完（或中途失败）才写一次整份文档', async () => {
    const { workflow, storage } = makeWorkflow({ seed: seedFlow() })
    const before = storage.get(WORKFLOW_DOC_KEY)
    workflow.run('w1')
    expect(storage.get(WORKFLOW_DOC_KEY)).toBe(before)
    FakeChannel.last!.onmessage!({ delta: '搜到的原文', done: true })
    await flush()
    expect(storage.get(WORKFLOW_DOC_KEY)).toBe(before)
    FakeChannel.last!.onmessage!({ delta: '三条结论', done: true })
    await flush()
    const onDisk = JSON.parse(storage.get(WORKFLOW_DOC_KEY) ?? '{}')
    expect(onDisk.runs).toHaveLength(1)
    expect(onDisk.runs[0].status).toBe('ok')
  })
})

describe('调度统一第 2 小步：runAgent 走后台宿主（不直连 ai_chat）', () => {
  it('注入后两步依次交给 runner，invoke 不调用，最终记 ok', async () => {
    const calls: string[] = []
    const runner = vi.fn(async (prompt: string) => {
      calls.push(prompt)
      return { text: `答:${prompt}` }
    })
    const { workflow } = makeWorkflow({ seed: seedFlow(), runAgent: runner })
    expect(workflow.run('w1')).toBe(true)
    await vi.waitFor(() => expect(workflow.runs.value).toHaveLength(1))
    expect(invoke).not.toHaveBeenCalled()
    expect(calls).toHaveLength(2)
    expect(calls[0]).toContain('搜一搜')
    expect(workflow.runs.value[0]!.status).toBe('ok')
  })

  it('runAgent 返回 error → 首败即停并记 error', async () => {
    const runner = vi.fn(async () => ({ text: '半截', error: '后台失败' }))
    const { workflow } = makeWorkflow({ seed: seedFlow(), runAgent: runner })
    workflow.run('w1')
    await vi.waitFor(() => expect(workflow.runs.value).toHaveLength(1))
    expect(runner).toHaveBeenCalledTimes(1)
    expect(workflow.runs.value[0]!.status).toBe('error')
    expect(workflow.runs.value[0]!.error ?? '').toContain('后台失败')
  })
})

describe('调度统一：整条 workflow = 一条任务（每步一条 run）', () => {
  it('每步 runAgent 收到同一个 taskId；只建一条 task（goal=工作流：<name>，runs: [] 壳）', async () => {
    const ledger = createTasks(memoryStorage(), () => 1000)
    const seen: Array<string | undefined> = []
    const runner = vi.fn(async (_prompt: string, _provider: string, o?: { taskId?: string }) => {
      seen.push(o?.taskId)
      return { text: 'ok' }
    })
    const { workflow } = makeWorkflow({ seed: seedFlow(), runAgent: runner, tasks: ledger })
    workflow.run('w1')
    await vi.waitFor(() => expect(workflow.runs.value).toHaveLength(1))
    expect(ledger.tasks.value).toHaveLength(1)
    const t = ledger.tasks.value[0]!
    expect(t.goal).toBe('工作流：搜集再归纳')
    expect(t.runs).toEqual([])
    expect(seen).toHaveLength(2)
    expect(seen[0]).toBe(t.id)
    expect(seen[1]).toBe(t.id)
  })

  it('runAgent 返回 error → workflow 把任务按 failed 收尾（未结算时）', async () => {
    const ledger = createTasks(memoryStorage(), () => 1000)
    const runner = vi.fn(async () => ({ text: '半截', error: '后台失败' }))
    const { workflow } = makeWorkflow({ seed: seedFlow(), runAgent: runner, tasks: ledger })
    workflow.run('w1')
    await vi.waitFor(() => expect(workflow.runs.value).toHaveLength(1))
    expect(ledger.tasks.value[0]!.status).toBe('failed')
  })

  it('每步 run 打上「第 N 步 · prompt」标签（fake runner 里 reopen 模拟 armResume）', async () => {
    const ledger = createTasks(memoryStorage(), () => 1000)
    const runner = vi.fn(async (_prompt: string, _provider: string, o?: { taskId?: string }) => {
      if (o?.taskId) ledger.reopen(o.taskId)
      return { text: 'ok' }
    })
    const { workflow } = makeWorkflow({ seed: seedFlow(), runAgent: runner, tasks: ledger })
    workflow.run('w1')
    await vi.waitFor(() => expect(workflow.runs.value).toHaveLength(1))
    expect(ledger.tasks.value[0]!.runs.map((r) => r.label)).toEqual([
      '第 1 步 · 搜一搜',
      '第 2 步 · 归纳成三条',
    ])
  })
})

describe('F-45：桌面端经 Rust 命令落盘', () => {
  it('add / remove 走 bridge 串行落盘并回填权威快照；不写本地 storage', async () => {
    const calls: WorkflowSnapshot[] = []
    const bridge: WorkflowBridge = {
      save: async (snap) => {
        calls.push(snap)
        return {
          flows: snap.flows.map((f) => ({ ...f, providerId: 'p-from-rust' })),
          runs: snap.runs,
        }
      },
    }
    const { workflow, storage } = makeWorkflow({ bridge })
    expect(workflow.add({ name: '两步流程', prompts: ['甲', '乙'], providerId: 'p1' })).toEqual([])
    await flush()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.flows[0]!.name).toBe('两步流程')
    expect(calls[0]!.flows[0]!.providerId).toBe('p1')
    expect(workflow.flows.value[0]!.providerId, '回填 Rust 权威值').toBe('p-from-rust')
    expect(storage.get(WORKFLOW_DOC_KEY), '远端路径不写本地 storage').toBeNull()

    workflow.remove(workflow.flows.value[0]!.id)
    await flush()
    expect(calls).toHaveLength(2)
    expect(calls[1]!.flows).toEqual([])
    expect(workflow.flows.value).toEqual([])
  })

  it('连续两次 add 串行写；旧回传不回填', async () => {
    const pending: Array<(s: WorkflowSnapshot) => void> = []
    const calls: WorkflowSnapshot[] = []
    const bridge: WorkflowBridge = {
      save: (snap) => {
        calls.push(snap)
        return new Promise<WorkflowSnapshot>((resolve) => pending.push(resolve))
      },
    }
    const { workflow } = makeWorkflow({ bridge })
    workflow.add({ name: '第一条', prompts: ['甲', '乙'] })
    workflow.add({ name: '第二条', prompts: ['丙', '丁'] })
    await flush()
    expect(calls, '第二次写排队等第一次落盘').toHaveLength(1)
    expect(calls[0]!.flows).toHaveLength(1)

    pending[0]!({ flows: calls[0]!.flows.map((f) => ({ ...f, name: '旧回传' })), runs: [] })
    await flush()
    expect(workflow.flows.value.map((f) => f.name)).toEqual(['第一条', '第二条'])
    expect(calls).toHaveLength(2)
    expect(calls[1]!.flows.map((f) => f.name)).toEqual(['第一条', '第二条'])

    pending[1]!({ flows: calls[1]!.flows, runs: calls[1]!.runs })
    await flush()
    expect(workflow.flows.value.map((f) => f.name)).toEqual(['第一条', '第二条'])
    expect(calls).toHaveLength(2)
  })

  it('bridge 抛错 / 坏响应不脏镜像，错误经 onWriteError 报出并可清除', async () => {
    const errors: (string | null)[] = []
    let mode: 'throw' | 'bad' | 'ok' = 'throw'
    const seen: WorkflowSnapshot[] = []
    const bridge: WorkflowBridge = {
      save: async (snap) => {
        seen.push(snap)
        if (mode === 'throw') throw new Error('磁盘只读')
        if (mode === 'bad') return null as never
        return { flows: snap.flows, runs: snap.runs }
      },
    }
    const { workflow } = makeWorkflow({ bridge, onWriteError: (m) => errors.push(m) })
    workflow.add({ name: '第一条', prompts: ['甲', '乙'] })
    await flush()
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('「modulo.workflow.v1」没能写入磁盘')
    expect(errors[0]).toContain('磁盘只读')
    expect(workflow.flows.value).toHaveLength(1)

    mode = 'bad'
    workflow.remove(workflow.flows.value[0]!.id)
    await flush()
    expect(seen).toHaveLength(2)
    expect(workflow.flows.value).toHaveLength(0)
    expect(errors[1]).toBeNull()

    mode = 'ok'
    workflow.add({ name: '第三条', prompts: ['丙', '丁'] })
    await flush()
    expect(seen).toHaveLength(3)
    expect(errors[2]).toBeNull()
  })

  it('旧写的失败不报给用户', async () => {
    const pending: Array<{ resolve: (s: WorkflowSnapshot) => void; reject: (e: Error) => void }> = []
    const calls: WorkflowSnapshot[] = []
    const errors: (string | null)[] = []
    const bridge: WorkflowBridge = {
      save: (snap) => {
        calls.push(snap)
        return new Promise<WorkflowSnapshot>((resolve, reject) => pending.push({ resolve, reject }))
      },
    }
    const { workflow } = makeWorkflow({ bridge, onWriteError: (m) => errors.push(m) })
    workflow.add({ name: '第一条', prompts: ['甲', '乙'] })
    workflow.add({ name: '第二条', prompts: ['丙', '丁'] })
    await flush()
    expect(calls).toHaveLength(1)
    pending[0]!.reject(new Error('旧写失败'))
    await flush()
    expect(errors).toEqual([])
    expect(calls).toHaveLength(2)
    pending[1]!.resolve({ flows: calls[1]!.flows, runs: calls[1]!.runs })
    await flush()
    expect(errors).toEqual([null])
  })

  it('execute 跑完的 run 记录经 bridge 落盘', async () => {
    const seen: WorkflowSnapshot[] = []
    const bridge: WorkflowBridge = {
      save: async (snap) => {
        seen.push(snap)
        return { flows: snap.flows, runs: snap.runs }
      },
    }
    const runner = vi.fn(async () => ({ text: '答', error: '失败原因' }))
    const { workflow } = makeWorkflow({ seed: seedFlow(), runAgent: runner, bridge })
    workflow.run('w1')
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    expect(seen[0]!.runs[0]!.status).toBe('error')
    expect(seen[0]!.runs[0]!.steps[0]!.text).toBe('答')
  })

  it('cleanAuthoritative：形状守卫 + 深层复用 parseWorkflowDoc', () => {
    expect(cleanAuthoritative(null)).toBeNull()
    expect(cleanAuthoritative('x')).toBeNull()
    expect(cleanAuthoritative({})).toBeNull()
    expect(cleanAuthoritative({ flows: 'no', runs: [] })).toBeNull()
    expect(cleanAuthoritative({ flows: [], runs: 'no' })).toBeNull()

    const doc = cleanAuthoritative({
      flows: [
        {
          id: 'w1',
          name: '  x  ',
          steps: [
            { id: 's1', prompt: 'a' },
            { id: 's2', prompt: 'b' },
          ],
          providerId: 1,
          createdAt: 'bad',
        },
        { id: 'bad', name: 'y', steps: [] },
      ],
      runs: [{ id: '', flowId: 'w1', status: 'ok', steps: [] }],
    })
    expect(doc?.flows).toHaveLength(1)
    expect(doc?.flows[0]!.name).toBe('x')
    expect(doc?.flows[0]!.providerId).toBe('')
    expect(doc?.flows[0]!.createdAt).toBe(0)
    expect(doc?.runs[0]!.id).toBe('wf-run-fallback-0')

    const cyclic: Record<string, unknown> = { flows: [], runs: [] }
    cyclic.self = cyclic
    expect(cleanAuthoritative(cyclic)).toBeNull()
  })

  it('tauriWorkflowBridge 字面 invoke workflow_save，参数同形', async () => {
    invoke.mockReset()
    const snapshot: WorkflowSnapshot = {
      flows: [
        {
          id: 'w1',
          name: '两步',
          steps: [
            { id: 's1', prompt: '甲' },
            { id: 's2', prompt: '乙' },
          ],
          providerId: 'p1',
          createdAt: 0,
        },
      ],
      runs: [],
    }
    const returned: WorkflowSnapshot = { flows: snapshot.flows, runs: snapshot.runs }
    invoke.mockResolvedValueOnce(returned)
    await expect(tauriWorkflowBridge.save(snapshot)).resolves.toEqual(returned)
    expect(invoke.mock.calls[0]).toEqual(['workflow_save', { flows: snapshot.flows, runs: [] }])
  })
})
