/**
 * B2a：App 级前台宿主（2026-12-06）。
 *
 * 这一层不挂组件：用 fake sessions / tasks / queue / stream 直接钉住
 * 「发送与排队」「任务归属」「切会话 / 新对话 / 卸载的作废语义」「队列调度」。
 * 真正的 `ai_chat` wire 与浏览器路径仍由 agentTurn / chat-dock E2E 覆盖。
 */
import { nextTick, ref, type Ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'

// 宿主只在桌面壳里拉 MCP 清单；单测用真 isDesktop 会永远走 early-return，钉不住 gather 后的守卫
vi.mock('../../src/vue/useShell', () => ({ isDesktop: true }))

import { createAgentForeground, type AgentForegroundDeps } from '../../src/vue/agentForeground'
import type { AgentStreamApi, AgentStreamRequest } from '../../src/vue/agentStream'
import type { AiEvent, HistoryMsg } from '../../src/vue/aiChat'
import type { AiBudgetConfig, AiProvider } from '../../src/vue/aiSettings'
import type { GlobalUsageStats } from '../../src/vue/tokenBudget'
import type { AiSessionsApi } from '../../src/vue/useAiSessions'
import type { TasksApi } from '../../src/vue/useTasks'
import type { TaskQueueApi } from '../../src/vue/useTaskQueue'
import type { Task, TaskResumeRequest } from '../../src/vue/tasks'
import type { ActionExecApi } from '../../src/vue/actionExec'
import type { McpApi } from '../../src/vue/useMcp'
import type { McpExecutionApi } from '../../src/vue/useMcpExecution'
import type { EnqueueInput, QueuedTask } from '../../src/vue/taskQueue'
import type { CardChoice } from '../../src/vue/aiChat'

const provider = (id = 'p1'): AiProvider => ({
  id,
  kind: 'openai-compatible',
  baseUrl: 'http://127.0.0.1:1234',
  model: `m-${id}`,
  supportsTools: false,
})

const chip = (): CardChoice => ({ id: 'c', module: 'knowledge', title: '资料', label: '资料' })

interface SessionsHarness {
  api: AiSessionsApi
  activeId: Ref<string | null>
  lastLoaded: Ref<{ id: string; messages: HistoryMsg[]; trimmed?: number } | null>
  loadingConversation: Ref<boolean>
  newChatEpoch: Ref<number>
}

function makeSessions(): SessionsHarness {
  const activeId = ref<string | null>(null)
  const lastLoaded = ref<{ id: string; messages: HistoryMsg[]; trimmed?: number } | null>(null)
  const error = ref<string | null>(null)
  const loading = ref(false)
  const loadingConversation = ref(false)
  const newChatEpoch = ref(0)
  const loadEpoch = ref(0)
  const items = ref([])
  const startNew = vi.fn(() => {
    activeId.value = null
    newChatEpoch.value += 1
  })
  return {
    api: {
      items,
      lastLoaded,
      activeId,
      error,
      loading,
      loadingConversation,
      newChatEpoch,
      loadEpoch,
      refresh: vi.fn(async () => {}),
      load: vi.fn(async () => ({ id: 'c1', messages: [] })),
      remove: vi.fn(async () => {}),
      clearAll: vi.fn(async () => {}),
      startNew,
    } as unknown as AiSessionsApi,
    activeId,
    lastLoaded,
    loadingConversation,
    newChatEpoch,
  }
}

interface TasksHarness {
  api: TasksApi
  list: ReturnType<typeof ref<Task[]>>
  start: ReturnType<typeof vi.fn>
  attachRun: ReturnType<typeof vi.fn>
  settle: ReturnType<typeof vi.fn>
  reopen: ReturnType<typeof vi.fn>
  declareAcceptance: ReturnType<typeof vi.fn>
  findByConversation: ReturnType<typeof vi.fn>
  recordUsage: ReturnType<typeof vi.fn>
}

function makeTasks(): TasksHarness {
  const list = ref<Task[]>([])
  let seq = 0
  const start = vi.fn((goal: string): Task => {
    const t: Task = {
      id: `t${++seq}`,
      goal,
      createdAt: 0,
      updatedAt: 0,
      status: 'running',
      conversationId: null,
      runs: [],
    }
    list.value = [...list.value, t]
    return t
  })
  const findByConversation = vi.fn(
    (conv: string) => list.value.find((t) => t.conversationId === conv) as Task | undefined,
  )
  const settle = vi.fn((id: string, status: Task['status']) => {
    const t = list.value.find((x) => x.id === id)
    if (t) t.status = status
  })
  const reopen = vi.fn((id: string, conversationId?: string | null) => {
    const t = list.value.find((x) => x.id === id)
    if (t && conversationId !== undefined) t.conversationId = conversationId
  })
  const attachRun = vi.fn((id: string, conversationId: string) => {
    const t = list.value.find((x) => x.id === id)
    if (t) t.conversationId = conversationId
  })
  const declareAcceptance = vi.fn()
  const recordUsage = vi.fn((id: string, usage: { totalTokens: number }) => {
    const t = list.value.find((x) => x.id === id)
    if (t) t.usage = { totalTokens: (t.usage?.totalTokens ?? 0) + usage.totalTokens }
  })
  const api = {
    tasks: list,
    start,
    attachRun,
    settle,
    recordVerification: vi.fn(),
    findByConversation,
    reopen,
    declareAcceptance,
    recordTool: vi.fn(),
    recordToolForTask: vi.fn(),
    recordRound: vi.fn(),
    markToolCall: vi.fn(),
    setPlan: vi.fn(),
    adoptPlan: vi.fn(),
    updatePlan: vi.fn(),
    recordArtifact: vi.fn(),
    recordUsage,
    remove: vi.fn(),
    clear: vi.fn(),
  } as unknown as TasksApi
  return { api, list, start, attachRun, settle, reopen, declareAcceptance, findByConversation, recordUsage }
}

interface QueueHarness {
  api: TaskQueueApi
  items: ReturnType<typeof ref<QueuedTask[]>>
  paused: ReturnType<typeof ref<boolean>>
  manualPaused: ReturnType<typeof ref<boolean>>
  enqueue: ReturnType<typeof vi.fn>
  pause: ReturnType<typeof vi.fn>
  resume: ReturnType<typeof vi.fn>
  takeNext: ReturnType<typeof vi.fn>
  full: { value: boolean }
}

function makeQueue(): QueueHarness {
  const items = ref<QueuedTask[]>([])
  const paused = ref(false)
  const manualPaused = ref(false)
  const full = { value: false }
  let seq = 0
  const enqueue = vi.fn((input: EnqueueInput) => {
    if (full.value) return false
    const q: QueuedTask = {
      id: `q${++seq}`,
      goal: input.goal,
      providerId: input.providerId,
      thinking: input.thinking,
      createdAt: 0,
      ...(input.accept ? { accept: input.accept } : {}),
    }
    items.value = [...items.value, q]
    return true
  })
  const pause = vi.fn((user = true) => {
    paused.value = true
    if (user) manualPaused.value = true
  })
  const resume = vi.fn(() => {
    paused.value = false
    manualPaused.value = false
  })
  const takeNext = vi.fn(() => {
    const q = items.value[0]
    if (q) items.value = items.value.slice(1)
    return q
  })
  return {
    api: {
      items,
      paused,
      manualPaused,
      enqueue,
      remove: vi.fn(),
      peek: vi.fn(() => items.value[0]),
      takeNext,
      pause,
      resume,
    } as unknown as TaskQueueApi,
    items,
    paused,
    manualPaused,
    enqueue,
    pause,
    resume,
    takeNext,
    full,
  }
}

interface Harness {
  fg: ReturnType<typeof createAgentForeground>
  sessions: SessionsHarness
  tasks: TasksHarness
  queue: QueueHarness
  providers: ReturnType<typeof ref<AiProvider[]>>
  overlay: ReturnType<typeof ref<boolean>>
  resume: ReturnType<typeof ref<TaskResumeRequest | null>>
  requests: AgentStreamRequest[]
  cancel: ReturnType<typeof vi.fn>
  startNew: ReturnType<typeof vi.fn>
  actionExec: { apply: ReturnType<typeof vi.fn>; runStep: ReturnType<typeof vi.fn> }
  mcpGate: Ref<boolean>
  gather: ReturnType<typeof vi.fn>
  /** 放行最近一次 hang 的流：推完剩余文本 + done，并让 ai_chat resolve */
  finishHang: () => void
}

function make(
  over: {
    providers?: AiProvider[]
    hang?: boolean
    hangFirst?: boolean
    reply?: string
    script?: (call: number) => AiEvent[]
    overlayOpen?: boolean
    mcpGate?: boolean
    /** S1：本轮 MCP 清单（gather 的返回）；默认空 */
    mcpEntries?: { serverId: string; serverName: string; name: string; inputSchema: unknown }[]
    /** 只推正文、不推 done，且 ai_chat 返回 streamEnded=false：模拟 live 轮仍在跑 */
    openEnded?: boolean
    /** F-34：顶层预算（默认空）；usageStats 返回 null 表示统计未加载 */
    budget?: AiBudgetConfig
    stats?: GlobalUsageStats | null
    /** F-34：包一层 usageStats 便于断言 since 参数 / 模拟失败 */
    usageStats?: (since: number) => Promise<GlobalUsageStats | null>
  } = {},
): Harness {
  const sessions = makeSessions()
  const tasks = makeTasks()
  const queue = makeQueue()
  const providers = ref<AiProvider[]>(over.providers ?? [provider()])
  const overlay = ref(over.overlayOpen ?? false)
  const resume = ref<TaskResumeRequest | null>(null)
  const requests: AgentStreamRequest[] = []
  const cancel = vi.fn(async () => {})
  const startNew = sessions.api.startNew as unknown as ReturnType<typeof vi.fn>
  let call = 0
  let releaseHang: (() => void) | null = null
  const stream: AgentStreamApi = {
    async run(req, _token, _control, _emit) {
      requests.push(req)
      const hang = over.hang || (over.hangFirst && call === 0)
      const n = call++
      if (hang) {
        _emit([{ t: 'text', delta: '写到一半' }])
        return new Promise((resolve) => {
          releaseHang = () => {
            _emit([
              { t: 'text', delta: '续完了' },
              { t: 'done', reason: 'stop' },
            ])
            resolve({ conversationId: 'c1', streamEnded: true })
          }
        })
      }
      const events: AiEvent[] = over.script?.(n) ?? [
        { t: 'text', delta: over.reply ?? 'hi' },
        { t: 'done', reason: 'stop' },
      ]
      if (over.openEnded) {
        _emit([{ t: 'text', delta: '写到一半' }])
        return { conversationId: 'c1', streamEnded: false }
      }
      _emit(events)
      return { conversationId: 'c1', streamEnded: true }
    },
  }
  const apply = vi.fn()
  const runStep = vi.fn(async (s: { id: string; name: string }) => ({
    id: s.id,
    name: s.name,
    ok: true,
    result: 'ok',
    error: null,
    truncated: false,
  }))
  const actionExec = { actionCtx: vi.fn(() => ({})), apply, runStep } as unknown as ActionExecApi
  const mcpGate = ref(over.mcpGate ?? false)
  const gather = vi.fn(async () => ({ entries: over.mcpEntries ?? [], skipped: [] }))
  const mcp = {
    servers: ref([]),
    gate: mcpGate,
  } as unknown as McpApi
  const mcpExec = { gather } as unknown as McpExecutionApi
  const deps: AgentForegroundDeps = {
    sessions: sessions.api,
    tasks: tasks.api,
    taskQueue: queue.api,
    overlayOpen: overlay,
    providers: () => providers.value,
    autoCorrect: () => false,
    budgetConfig: () => over.budget ?? {},
    usageStats:
      over.usageStats ??
      (over.budget?.globalTokenBudget !== undefined || over.budget?.monthlyTokenBudget !== undefined
        ? async () => over.stats ?? null
        : undefined),
    memoryEntries: ref([]),
    excerptOf: () => '',
    actionExec,
    mcp,
    mcpExec,
    taskResume: resume,
    cancel,
    stream,
  }
  const fg = createAgentForeground(deps)
  // 单测代表「坞已挂载」的那一半世界；未挂载语义由 detachDock 用例单独钉
  fg.attachDock()
  return {
    fg,
    sessions,
    tasks,
    queue,
    providers,
    overlay,
    resume,
    requests,
    cancel,
    startNew,
    actionExec: { apply, runStep },
    mcpGate,
    gather,
    finishHang: () => releaseHang?.(),
  }
}

describe('B2b agentForeground：发送与排队', () => {
  it('空文本 / 载入中：不建任务、不发请求', async () => {
    const h = make()
    expect(await h.fg.send('   ', [], [])).toBe('ignored')
    h.sessions.loadingConversation.value = true
    expect(await h.fg.send('你好', [], [])).toBe('ignored')
    expect(h.requests).toHaveLength(0)
    expect(h.tasks.start).not.toHaveBeenCalled()
  })

  it('正常发送：建任务、走同一传输层、完成后结算 done', async () => {
    const h = make()
    expect(await h.fg.send('你好', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.fg.turns.value.at(-1)?.status).toBe('done'))
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0]?.messages.at(-1)?.content).toContain('你好')
    expect(h.tasks.start).toHaveBeenCalledWith('你好')
    expect(h.tasks.settle).toHaveBeenCalledWith('t1', 'done')
    expect(h.queue.enqueue).not.toHaveBeenCalled()
  })

  it('F-19：发送时声明验收条件，新建任务收到同一份；缺省不改变旧调用形状', async () => {
    const h = make()
    const accept = { kind: 'tool', tool: 'todo_add' } as const
    expect(await h.fg.send('加一条', [], [], accept)).toBe('started')
    await vi.waitFor(() => expect(h.fg.turns.value.at(-1)?.status).toBe('done'))
    expect(h.tasks.start).toHaveBeenCalledWith('加一条', accept)
  })

  it('F-19：复用同一会话的任务时，空验收条件补写、已有条件不被覆盖', async () => {
    const h = make()
    h.sessions.activeId.value = 'c1'
    h.tasks.list.value = [
      {
        id: 't9',
        goal: '旧任务',
        createdAt: 0,
        updatedAt: 0,
        status: 'done',
        conversationId: 'c1',
        runs: [{ conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done' }],
      },
    ]
    const accept = { kind: 'any_tool' } as const
    expect(await h.fg.send('补充要求', [], [], accept)).toBe('started')
    await vi.waitFor(() => expect(h.tasks.declareAcceptance).toHaveBeenCalledWith('t9', accept))
    expect(h.tasks.reopen).toHaveBeenCalledWith('t9')

    await vi.waitFor(() => expect(h.fg.busy.value).toBe(false))
    h.tasks.declareAcceptance.mockClear()
    h.tasks.list.value[0]!.accept = { kind: 'tool', tool: 'todo_add' }
    expect(await h.fg.send('再补充', [], [], { kind: 'any_tool' })).toBe('started')
    await vi.waitFor(() => expect(h.tasks.reopen).toHaveBeenCalledTimes(2))
    expect(h.tasks.declareAcceptance).not.toHaveBeenCalled()
  })

  it('忙且可停：入队；引用 / 附件不进队列；满员保留草稿语义（返回 ignored）', async () => {
    const h = make()
    h.fg.run.busy.value = true
    h.fg.run.stoppable.value = true
    expect(await h.fg.send('带引用', [chip()], [])).toBe('ignored')
    expect(h.fg.notice.value).toContain('排队暂不支持引用')
    const accept = { kind: 'any_tool' } as const
    expect(await h.fg.send('先排着', [], [], accept)).toBe('queued')
    expect(h.queue.items.value).toHaveLength(1)
    expect(h.queue.items.value?.[0]?.accept).toEqual(accept)
    expect(h.fg.notice.value).toContain('已排队')
    h.queue.full.value = true
    expect(await h.fg.send('再排', [], [])).toBe('ignored')
    expect(h.fg.notice.value).toContain('队列已满')
  })

  it('没有可用服务：不建任务也不发请求，notice 指向设置页', async () => {
    const h = make({ providers: [] })
    expect(await h.fg.send('你好', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.fg.notice.value).toContain('设置 → 实验室'))
    expect(h.requests).toHaveLength(0)
    expect(h.tasks.start).not.toHaveBeenCalled()
  })

  it('C9 交接：没有会话 id 时接回指定任务，而不是新建', async () => {
    const h = make()
    h.tasks.list.value = [
      {
        id: 't9',
        goal: '旧任务',
        createdAt: 0,
        updatedAt: 0,
        status: 'cancelled',
        conversationId: null,
        runs: [],
      },
    ]
    h.fg.armResume('t9', null)
    expect(h.fg.resumeArmed()).toBe(true)
    expect(await h.fg.send('接着做', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.tasks.reopen).toHaveBeenCalledWith('t9', null))
    expect(h.tasks.start).not.toHaveBeenCalled()
  })
})

describe('B2b agentForeground：停止 / 卸载 / 新对话', () => {
  it('停止：暂停队列、作废本轮、按 reject 收审批、取消远端当前会话', async () => {
    const h = make()
    h.fg.run.busy.value = true
    h.fg.streamConv.value = 'c9'
    await h.fg.stop()
    expect(h.queue.pause).toHaveBeenCalled()
    expect(h.fg.run.aborted).toBe(true)
    expect(h.cancel).toHaveBeenCalledWith('c9')
    expect(h.fg.streamConv.value).toBe('c9')
  })

  it('B2b：切页不打断在飞一轮；不 bump、不结算、不清 turns，回来还能看到完成', async () => {
    const h = make({ hang: true })
    expect(await h.fg.send('跑到一半', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.fg.turns.value.at(-1)?.content).toContain('写到一半'))
    const token = h.fg.run.token
    expect(h.tasks.start).toHaveBeenCalled()
    h.fg.detachDock()
    // 页面隐藏：只暂停「开始下一条」，在飞的一轮原样保留
    expect(h.fg.run.isCurrent(token)).toBe(true)
    expect(h.fg.busy.value).toBe(true)
    expect(h.fg.turns.value.at(-1)?.status).toBe('streaming')
    expect(h.fg.providerId.value).toBe('p1')
    expect(h.queue.pause).not.toHaveBeenCalled()
    expect(h.tasks.settle).not.toHaveBeenCalled()
    expect(h.cancel).not.toHaveBeenCalled()
    // 隐藏期间完成：结果必须写回同一轮、任务按 done 结算
    h.finishHang()
    await vi.waitFor(() => expect(h.fg.turns.value.at(-1)?.status).toBe('done'))
    expect(h.fg.turns.value.at(-1)?.content).toContain('续完了')
    expect(h.tasks.settle).toHaveBeenCalledWith('t1', 'done')
    h.fg.attachDock()
    expect(h.fg.turns.value.at(-1)?.content).toContain('续完了')
    expect(h.fg.providerId.value).toBe('p1')
  })

  it('B2b：隐藏时审批挂起不按拒绝收尾；回来批准后照常执行', async () => {
    const h = make({
      providers: [{ ...provider(), supportsTools: true }],
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'todo_add', args: { text: '买牛奶' } },
              { t: 'done', reason: 'tool' },
            ]
          : [
              { t: 'text', delta: '加好了' },
              { t: 'done', reason: 'stop' },
            ],
    })
    let approved = false
    h.actionExec.runStep.mockImplementationOnce(
      async (s: { id: string; name: string }, ask: () => Promise<boolean>) => {
        approved = await ask()
        return {
          id: s.id,
          name: s.name,
          ok: approved,
          result: 'ok',
          error: null,
          truncated: false,
        }
      },
    )
    expect(await h.fg.send('加一条', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.fg.run.pendingApprovals()).toBe(1))
    h.fg.detachDock()
    expect(h.fg.run.pendingApprovals()).toBe(1)
    expect(h.tasks.settle).not.toHaveBeenCalled()
    h.fg.attachDock()
    h.fg.resolveApproval('x1', true)
    await vi.waitFor(() => expect(approved).toBe(true))
    await vi.waitFor(() => expect(h.requests).toHaveLength(2))
    await vi.waitFor(() => expect(h.tasks.settle).toHaveBeenCalledWith('t1', 'done'))
    expect(h.actionExec.apply).not.toHaveBeenCalled()
  })

  it('newConversation：暂停队列、清空运行态、走共享 startNew', () => {
    const h = make()
    h.fg.turns.value = [{ role: 'assistant', content: '旧', status: 'done', error: null }]
    h.fg.newConversation()
    expect(h.queue.pause).toHaveBeenCalled()
    expect(h.fg.turns.value).toEqual([])
    expect(h.startNew).toHaveBeenCalledTimes(1)
  })

  it('provider 被删：回落到第一条，避免发出必失败的请求', async () => {
    const h = make()
    h.providers.value = [provider('p2')]
    await nextTick()
    expect(h.fg.providerId.value).toBe('p2')
  })

  it('切会话：宿主换气泡 / 结算旧任务 / 暂停队列', async () => {
    const h = make()
    h.sessions.lastLoaded.value = {
      id: 'c1',
      messages: [{ role: 'user', content: '历史问题', ts: 1 }],
    }
    await nextTick()
    expect(h.fg.turns.value.map((t) => t.content)).toEqual(['历史问题'])
    expect(h.queue.pause).toHaveBeenCalled()
  })

  it('F-64 载入被裁剪会话：notice 提示省略条数；未裁剪会话清掉提示', async () => {
    const h = make()
    h.fg.notice.value = '旧提示'
    h.sessions.lastLoaded.value = {
      id: 'c1',
      messages: [{ role: 'user', content: '保留的消息', ts: 1 }],
      trimmed: 12,
    }
    await nextTick()
    expect(h.fg.notice.value).toContain('更早的 12 条消息')
    expect(h.fg.notice.value).toContain('500 条')
    expect(h.fg.notice.value).toContain('不生成内容摘要')
    h.sessions.lastLoaded.value = {
      id: 'c2',
      messages: [{ role: 'user', content: '完整消息', ts: 1 }],
    }
    await nextTick()
    expect(h.fg.notice.value).toBe('')
  })

  it('新对话 epoch：运行态收口（会话栏入口不必知道坞的局部变量）', async () => {
    const h = make()
    h.fg.turns.value = [{ role: 'assistant', content: '旧', status: 'done', error: null }]
    h.sessions.newChatEpoch.value += 1
    await nextTick()
    expect(h.fg.turns.value).toEqual([])
    expect(h.fg.busy.value).toBe(false)
  })

  it('全屏遮罩：level-trigger 暂停队列且不记为手动暂停', async () => {
    const h = make()
    h.overlay.value = true
    await nextTick()
    expect(h.queue.pause).toHaveBeenCalledWith(false)
  })
})

describe('B2b agentForeground：队列调度', () => {
  it('成功取队首：新会话 + 用入队时的 provider / thinking 跑', async () => {
    const h = make()
    const accept = { kind: 'any_tool' } as const
    h.queue.items.value = [
      { id: 'q1', goal: '排队任务', providerId: 'p1', thinking: 'high', createdAt: 0, accept },
    ]
    await h.fg.dispatchQueuedTask()
    await vi.waitFor(() => expect(h.fg.turns.value.at(-1)?.status).toBe('done'))
    expect(h.tasks.start).toHaveBeenCalledWith('排队任务', accept)
    expect(h.startNew).toHaveBeenCalledTimes(1)
    expect(h.queue.takeNext).toHaveBeenCalledTimes(1)
    expect(h.queue.items.value).toEqual([])
    expect(h.fg.thinking.value).toBe('high')
    expect(h.requests[0]?.messages.at(-1)?.content).toContain('排队任务')
  })

  it('会话载入中：暂停队列并说清原因，不取项', async () => {
    const h = make()
    h.queue.items.value = [
      { id: 'q1', goal: '排队任务', providerId: 'p1', thinking: 'off', createdAt: 0 },
    ]
    h.sessions.loadingConversation.value = true
    await h.fg.dispatchQueuedTask()
    expect(h.queue.pause).toHaveBeenCalled()
    expect(h.queue.takeNext).not.toHaveBeenCalled()
    expect(h.fg.notice.value).toContain('会话载入中')
  })

  it('provider 已不存在：暂停并让用户删掉这条队列项', async () => {
    const h = make()
    h.queue.items.value = [
      { id: 'q1', goal: '排队任务', providerId: 'gone', thinking: 'off', createdAt: 0 },
    ]
    await h.fg.dispatchQueuedTask()
    expect(h.queue.pause).toHaveBeenCalled()
    expect(h.queue.takeNext).not.toHaveBeenCalled()
    expect(h.fg.notice.value).toContain('模型服务不存在')
  })

  it('F-19：取项后 provider 才消失，回队仍保留验收条件', async () => {
    const h = make()
    const accept = { kind: 'any_tool' } as const
    h.queue.items.value = [
      { id: 'q1', goal: '排队任务', providerId: 'p1', thinking: 'off', createdAt: 0, accept },
    ]
    // peek 看到 p1 还在；takeNext 返回一条 provider 已消失的快照（极小竞态窗口）
    h.queue.takeNext.mockReturnValueOnce({
      id: 'q1',
      goal: '排队任务',
      providerId: 'gone',
      thinking: 'off',
      createdAt: 0,
      accept,
    })
    await h.fg.dispatchQueuedTask()
    expect(h.queue.enqueue).toHaveBeenCalledWith({
      goal: '排队任务',
      providerId: 'gone',
      thinking: 'off',
      accept,
    })
    expect(h.queue.pause).toHaveBeenCalled()
    expect(h.fg.notice.value).toContain('模型服务不存在')
  })

  it('C9 交接未消费：队列暂停，先让用户发接续消息', async () => {
    const h = make()
    h.queue.items.value = [
      { id: 'q1', goal: '排队任务', providerId: 'p1', thinking: 'off', createdAt: 0 },
    ]
    h.resume.value = { text: '继续', taskId: 't1', conversationId: 'c1' }
    await h.fg.dispatchQueuedTask()
    expect(h.queue.pause).toHaveBeenCalled()
    expect(h.queue.takeNext).not.toHaveBeenCalled()
    expect(h.fg.notice.value).toContain('先发送接续任务')
  })

  it('连续两条：finally 再调度一次，串行跑完而不是只跑队首', async () => {
    const h = make()
    h.queue.items.value = [
      { id: 'q1', goal: '第一条', providerId: 'p1', thinking: 'off', createdAt: 0 },
      { id: 'q2', goal: '第二条', providerId: 'p1', thinking: 'off', createdAt: 0 },
    ]
    await h.fg.dispatchQueuedTask()
    await vi.waitFor(() => expect(h.queue.items.value).toEqual([]))
    await vi.waitFor(() => expect(h.requests).toHaveLength(2))
    expect(h.queue.takeNext).toHaveBeenCalledTimes(2)
    expect(h.startNew).toHaveBeenCalledTimes(2)
  })

  it('B2b：MCP gather 在途切页，当前轮继续并带上工具清单（页面隐藏不是换会话）', async () => {
    const h = make({ providers: [{ ...provider(), supportsTools: true }], mcpGate: true })
    let release!: (v: { entries: []; skipped: string[] }) => void
    h.gather.mockImplementationOnce(
      () => new Promise<{ entries: []; skipped: string[] }>((r) => (release = r)),
    )
    expect(await h.fg.send('查工具', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.gather).toHaveBeenCalledTimes(1))
    h.fg.detachDock()
    release({ entries: [], skipped: [] })
    await vi.waitFor(() => expect(h.requests).toHaveLength(1))
    expect((h.requests[0]?.tools ?? []).length).toBeGreaterThan(0)
    await vi.waitFor(() => expect(h.fg.turns.value.at(-1)?.status).toBe('done'))
  })

  it('B2b：MCP gather 在途显式切会话，旧轮作废且不写 skipped 提示', async () => {
    const h = make({ providers: [{ ...provider(), supportsTools: true }], mcpGate: true })
    let release!: (v: { entries: []; skipped: string[] }) => void
    h.gather.mockImplementationOnce(
      () => new Promise<{ entries: []; skipped: string[] }>((r) => (release = r)),
    )
    expect(await h.fg.send('查工具', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.gather).toHaveBeenCalledTimes(1))
    h.sessions.lastLoaded.value = {
      id: 'c2',
      messages: [{ role: 'user', content: '另一个会话', ts: 1 }],
    }
    await nextTick()
    release({ entries: [], skipped: ['服务 A 的清单没拉全'] })
    await new Promise((r) => setTimeout(r, 0))
    expect(h.fg.notice.value ?? '').not.toContain('清单没拉全')
    expect(h.requests).toHaveLength(0)
  })

  it('B2b：dispatch 在途切页，当前轮继续；完成后队列保持暂停，回来手动继续', async () => {
    const h = make({ hangFirst: true })
    h.queue.items.value = [
      { id: 'q1', goal: '旧队列项', providerId: 'p1', thinking: 'off', createdAt: 0 },
      { id: 'q2', goal: '新队列项', providerId: 'p1', thinking: 'off', createdAt: 0 },
    ]
    const first = h.fg.dispatchQueuedTask()
    await vi.waitFor(() => expect(h.requests).toHaveLength(1))
    h.fg.detachDock()
    // 隐藏期间放行当前轮：它按 done 结算，但不得自动取 q2
    h.finishHang()
    await vi.waitFor(() => expect(h.fg.turns.value.at(-1)?.status).toBe('done'))
    expect(h.queue.items.value.map((x) => x.id)).toEqual(['q2'])
    expect(h.queue.takeNext).toHaveBeenCalledTimes(1)
    h.fg.attachDock()
    h.queue.api.resume()
    await h.fg.dispatchQueuedTask()
    await vi.waitFor(() => expect(h.queue.items.value).toEqual([]))
    expect(h.queue.takeNext).toHaveBeenCalledTimes(2)
    expect(h.requests).toHaveLength(2)
    void first
  })
})

describe('B2b agentForeground：任务归属与工具委托', () => {
  it('已在会话里：续聊挂既有任务（reopen）而不是再建一条，并回填会话', async () => {
    const h = make()
    h.sessions.activeId.value = 'c1'
    h.tasks.list.value = [
      {
        id: 't7',
        goal: '旧任务',
        createdAt: 0,
        updatedAt: 0,
        status: 'running',
        conversationId: 'c1',
        runs: [],
      },
    ]
    expect(await h.fg.send('继续聊', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.tasks.settle).toHaveBeenCalledWith('t7', 'done'))
    expect(h.tasks.reopen).toHaveBeenCalledWith('t7')
    expect(h.tasks.start).not.toHaveBeenCalled()
    expect(h.tasks.attachRun).toHaveBeenCalledWith('t7', 'c1')
  })

  it('动作行解析在宿主：剥掉 @@act 正文、生成提议，但不调用写入口', async () => {
    const h = make({ reply: '好的\n@@act {"type":"todo.add","text":"买牛奶"}' })
    expect(await h.fg.send('加一条', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.fg.turns.value.at(-1)?.status).toBe('done'))
    const t = h.fg.turns.value.at(-1)
    expect(t?.actions).toHaveLength(1)
    expect(t?.content).toBe('好的')
    expect(h.actionExec.apply).not.toHaveBeenCalled()
  })

  it('工具步：宿主只调 actionExec.runStep，scope 带本轮 task id 且 actTaskId=null', async () => {
    const h = make({
      providers: [{ ...provider(), supportsTools: true }],
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'todo_add', args: { text: '买牛奶' } },
              { t: 'done', reason: 'tool' },
            ]
          : [
              { t: 'text', delta: '加好了' },
              { t: 'done', reason: 'stop' },
            ],
    })
    expect(await h.fg.send('加一条', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.actionExec.runStep).toHaveBeenCalledTimes(1))
    const scope = h.actionExec.runStep.mock.calls[0]?.[2] as {
      taskId: string | null
      actTaskId: string | null
    }
    expect(scope.taskId).toBe('t1')
    expect(scope.actTaskId).toBeNull()
    expect(h.actionExec.apply).not.toHaveBeenCalled()
  })

  it('工具执行中途切到别会话：trace 仍记在 await 前的会话，不写进 B', async () => {
    const h = make({
      providers: [{ ...provider(), supportsTools: true }],
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'todo_add', args: { text: '买牛奶' } },
              { t: 'done', reason: 'tool' },
            ]
          : [
              { t: 'text', delta: '加好了' },
              { t: 'done', reason: 'stop' },
            ],
    })
    h.sessions.activeId.value = 'c1'
    h.actionExec.runStep.mockImplementationOnce(async (s: { id: string; name: string }) => {
      // 模拟审批 / MCP 在途时用户切到 B
      h.sessions.activeId.value = 'c2'
      return { id: s.id, name: s.name, ok: true, result: 'ok', error: null, truncated: false }
    })
    await h.fg.runTurn('自动续轮', [], [], 'auto')
    const record = h.tasks.api.recordTool as unknown as ReturnType<typeof vi.fn>
    expect(record).toHaveBeenCalledWith('c1', expect.objectContaining({ name: 'todo_add' }))
    expect(record).not.toHaveBeenCalledWith('c2', expect.anything())
  })

  it('审批：ask 挂起时 runStep 不返回，批准后才放行（宿主不得绕过）', async () => {
    const h = make({
      providers: [{ ...provider(), supportsTools: true }],
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'todo_add', args: { text: '买牛奶' } },
              { t: 'done', reason: 'tool' },
            ]
          : [
              { t: 'text', delta: '加好了' },
              { t: 'done', reason: 'stop' },
            ],
    })
    let resolved = false
    h.actionExec.runStep.mockImplementationOnce(async (s: { id: string; name: string }, ask: () => Promise<boolean>) => {
      await ask()
      resolved = true
      return {
        id: s.id,
        name: s.name,
        ok: true,
        result: 'ok',
        error: null,
        truncated: false,
      }
    })
    expect(await h.fg.send('加一条', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.fg.run.pendingApprovals()).toBe(1))
    expect(resolved).toBe(false)
    expect(h.actionExec.apply).not.toHaveBeenCalled()
    h.fg.resolveApproval('x1', true)
    await vi.waitFor(() => expect(resolved).toBe(true))
    await vi.waitFor(() => expect(h.requests).toHaveLength(2))
  })
})

describe('B2b agentForeground：卸载边界', () => {
  it('冷挂载后立即卸载（无任务无队列）不留下手动暂停', () => {
    const h = make()
    h.fg.detachDock()
    expect(h.queue.pause).not.toHaveBeenCalled()
  })

  it('队列有落盘项但当前空闲：卸载仍按旧条件暂停（不把跑过东西当必要条件）', () => {
    const h = make()
    h.queue.items.value = [
      { id: 'q1', goal: '排队任务', providerId: 'p1', thinking: 'off', createdAt: 0 },
    ]
    h.fg.detachDock()
    expect(h.queue.pause).toHaveBeenCalled()
  })

  it('挂载时遮罩已开：attachDock 等价旧组件 immediate watch，当场 pause(false)', () => {
    const h = make({ overlayOpen: true })
    expect(h.queue.pause).toHaveBeenCalledWith(false)
  })

  it('C9 交接期间切到别的会话：不接回旧任务并如实提示', async () => {
    const h = make()
    h.sessions.activeId.value = 'c2'
    h.tasks.list.value = [
      {
        id: 't9',
        goal: '旧任务',
        createdAt: 0,
        updatedAt: 0,
        status: 'cancelled',
        conversationId: null,
        runs: [],
      },
    ]
    h.fg.armResume('t9', 'c1')
    expect(await h.fg.send('普通消息', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.fg.notice.value).toContain('已切换到其他会话'))
    expect(h.tasks.reopen).not.toHaveBeenCalledWith('t9', null)
    expect(h.tasks.start).toHaveBeenCalledWith('普通消息')
  })

  it('B2b：隐藏时显式切会话仍然作废旧轮（切页面才保留，换会话不保留）', async () => {
    const h = make({ hang: true })
    expect(await h.fg.send('跑到一半', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.fg.turns.value.at(-1)?.status).toBe('streaming'))
    h.fg.detachDock()
    h.sessions.lastLoaded.value = {
      id: 'c1',
      messages: [{ role: 'user', content: '历史问题', ts: 1 }],
    }
    await nextTick()
    expect(h.fg.turns.value.map((t) => t.content)).toEqual(['历史问题'])
    expect(h.tasks.settle).toHaveBeenCalledWith('t1', 'cancelled')
    expect(h.fg.busy.value).toBe(false)
    expect(h.queue.pause).toHaveBeenCalled()
  })

  it('B2b：载入正在跑的同一条会话（任务页「查看会话」）不取消、不覆盖 live turns', async () => {
    const h = make({ hang: true })
    h.sessions.activeId.value = 'c1'
    expect(await h.fg.send('跑到一半', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.fg.turns.value.at(-1)?.status).toBe('streaming'))
    h.fg.detachDock()
    h.sessions.lastLoaded.value = {
      id: 'c1',
      messages: [{ role: 'user', content: '磁盘历史', ts: 1 }],
    }
    await nextTick()
    // 同一会话：保留在飞气泡与任务；不能被历史覆盖/取消
    expect(h.fg.turns.value.map((t) => t.content)).toEqual(['跑到一半', '写到一半'])
    expect(h.fg.busy.value).toBe(true)
    expect(h.tasks.settle).not.toHaveBeenCalled()
    h.finishHang()
    await vi.waitFor(() => expect(h.fg.turns.value.at(-1)?.status).toBe('done'))
    expect(h.tasks.settle).toHaveBeenCalledWith('t1', 'done')
  })

  it('B2b：live 轮在 c1 时载入 c2 —— 必须取消并换成 c2 历史', async () => {
    const h = make({ hang: true })
    h.sessions.activeId.value = 'c1'
    expect(await h.fg.send('c1 在跑', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.fg.turns.value.at(-1)?.status).toBe('streaming'))
    h.sessions.lastLoaded.value = {
      id: 'c2',
      messages: [{ role: 'user', content: '另一个会话', ts: 1 }],
    }
    await nextTick()
    expect(h.fg.turns.value.map((t) => t.content)).toEqual(['另一个会话'])
    expect(h.fg.busy.value).toBe(false)
    expect(h.tasks.settle).toHaveBeenCalledWith('t1', 'cancelled')
  })

  it('B2b：新会话由 ai_chat 响应落 runConversationId 后，同会话 load 也不覆盖', async () => {
    const h = make({ openEnded: true })
    expect(await h.fg.send('新会话在跑', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.fg.currentConversationId()).toBe('c1'))
    expect(h.fg.busy.value).toBe(true)
    h.sessions.lastLoaded.value = {
      id: 'c1',
      messages: [{ role: 'user', content: '磁盘历史', ts: 1 }],
    }
    await nextTick()
    expect(h.fg.turns.value.some((t) => t.content.includes('写到一半'))).toBe(true)
    expect(h.fg.busy.value).toBe(true)
    expect(h.tasks.settle).not.toHaveBeenCalled()
  })

  it('B2b：隐藏时新对话 epoch 仍收口', async () => {
    const h = make({ hang: true })
    expect(await h.fg.send('跑到一半', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.fg.turns.value.at(-1)?.status).toBe('streaming'))
    h.fg.detachDock()
    h.sessions.newChatEpoch.value += 1
    await nextTick()
    expect(h.fg.turns.value).toEqual([])
    expect(h.fg.busy.value).toBe(false)
    expect(h.tasks.settle).toHaveBeenCalledWith('t1', 'cancelled')
  })

  it('B2b：隐藏时 dispatch 不取项；回来后由用户继续', async () => {
    const h = make()
    h.fg.detachDock()
    h.queue.pause.mockClear()
    h.queue.items.value = [
      { id: 'q1', goal: '不该跑', providerId: 'p1', thinking: 'off', createdAt: 0 },
    ]
    await h.fg.dispatchQueuedTask()
    expect(h.queue.takeNext).not.toHaveBeenCalled()
    expect(h.requests).toHaveLength(0)
  })

  it('App 卸载：结算当前任务、暂停队列、不取消远端', async () => {
    const h = make({ hang: true })
    expect(await h.fg.send('跑到一半', [], [])).toBe('started')
    h.fg.dispose()
    expect(h.tasks.settle).toHaveBeenCalledWith('t1', 'cancelled')
    expect(h.queue.pause).toHaveBeenCalled()
    expect(h.cancel).not.toHaveBeenCalled()
  })

  it('App 卸载：挂起的审批按拒绝收尾，工具不执行、也不再续轮', async () => {
    const h = make({
      providers: [{ ...provider(), supportsTools: true }],
      script: () => [
        { t: 'toolStart', id: 'x1', name: 'todo_add', args: { text: '买牛奶' } },
        { t: 'done', reason: 'tool' },
      ],
    })
    h.actionExec.runStep.mockImplementationOnce(async (s: { id: string; name: string }, ask: () => Promise<boolean>) => {
      await ask()
      return { id: s.id, name: s.name, ok: false, result: '', error: '拒绝', truncated: false }
    })
    expect(await h.fg.send('加一条', [], [])).toBe('started')
    await vi.waitFor(() => expect(h.fg.run.pendingApprovals()).toBe(1))
    h.fg.dispose()
    expect(h.fg.run.pendingApprovals()).toBe(0)
    await new Promise((r) => setTimeout(r, 0))
    expect(h.requests).toHaveLength(1)
    expect(h.actionExec.apply).not.toHaveBeenCalled()
  })

  it('停止时取消失败：只有当前 token 仍有效才写 notice', async () => {
    const h = make()
    h.cancel.mockRejectedValueOnce(new Error('IPC 断了'))
    h.fg.run.busy.value = true
    h.fg.streamConv.value = 'c9'
    await h.fg.stop()
    expect(h.fg.notice.value).toContain('IPC 断了')
  })

  it('自动续轮带 task id：runTurn 接管 currentTaskId，done 结算原任务（不依赖 streamConv）', async () => {
    const h = make()
    const t = (h.tasks.start as unknown as (goal: string) => Task)('原任务')
    await h.fg.runTurn('动作结果回灌', [], [], 'auto', t.id)
    expect(h.tasks.settle).toHaveBeenCalledWith(t.id, 'done')
    expect(h.tasks.list.value?.find((x) => x.id === t.id)?.status).toBe('done')
  })

  it('新对话：清运行态并走 startNew（队列暂停一次以上不算错）', async () => {
    const h = make()
    h.fg.turns.value = [{ role: 'assistant', content: '旧', status: 'done', error: null }]
    h.fg.newConversation()
    expect(h.fg.turns.value).toEqual([])
    expect(h.startNew).toHaveBeenCalledTimes(1)
    expect(h.queue.pause).toHaveBeenCalled()
  })

  it('S1：时间线来源走真实路由索引 —— builtin / mcp / 未知不标', async () => {
    const h = make({
      providers: [{ ...provider(), supportsTools: true }],
      mcpGate: true,
      mcpEntries: [
        { serverId: 's1', serverName: 'files', name: 'remote_x', inputSchema: { type: 'object' } },
      ],
      script: () => [
        { t: 'toolStart', id: 'a', name: 'todo_add', args: {} },
        { t: 'toolStart', id: 'b', name: 'remote_x', args: {} },
        { t: 'toolStart', id: 'c', name: 'nope', args: {} },
        { t: 'done', reason: 'stop' },
      ],
    })
    await h.fg.runTurn('看看来源', [], [], 'user')
    const steps = h.fg.turns.value.at(-1)?.tools?.steps ?? []
    expect(steps.map((s) => [s.name, s.source])).toEqual([
      ['todo_add', 'builtin'],
      ['remote_x', 'mcp'],
      ['nope', undefined],
    ])
  })
})

describe('F-32 token 预算：超限拒绝发起新请求', () => {
  it('收到 done.usage 并累计；达上限后 runTurn 不再发请求并写 notice', async () => {
    const h = make({
      providers: [{ ...provider(), tokenBudget: 100 }],
      script: () => [
        { t: 'text', delta: 'hi' },
        { t: 'done', reason: 'stop', usage: { promptTokens: 80, completionTokens: 40, totalTokens: 120 } },
      ],
    })
    await h.fg.runTurn('第一问', [], [])
    expect(h.requests).toHaveLength(1)
    expect(h.fg.turns.value.at(-1)?.usage?.totalTokens).toBe(120)
    await h.fg.runTurn('第二问', [], [])
    expect(h.requests, '超限后不再发起请求').toHaveLength(1)
    expect(h.fg.notice.value).toContain('token 已用 120 / 上限 100')
  })

  it('未到上限放行；没有 usage 的轮次不挡（记 unknown，不估算）', async () => {
    const h = make({ providers: [{ ...provider(), tokenBudget: 1000 }] })
    await h.fg.runTurn('第一问', [], [])
    expect(h.requests).toHaveLength(1)
    expect(h.fg.notice.value ?? '').not.toContain('上限')
  })
})

describe('F-34 全局 / 月度 / 任务级 token 预算与用量累计', () => {
  const stats = (over: Partial<GlobalUsageStats> = {}): GlobalUsageStats => ({
    totalTokens: 0,
    sinceTokens: 0,
    knownMessages: 0,
    unknownMessages: 0,
    ...over,
  })

  it('done.usage 累加进任务账本并触发全局统计刷新（带本机月界 since）', async () => {
    const calls: number[] = []
    const h = make({
      budget: { globalTokenBudget: 10_000 },
      usageStats: async (since) => {
        calls.push(since)
        return stats({ totalTokens: 120, sinceTokens: 120, knownMessages: 1 })
      },
      script: () => [
        { t: 'text', delta: 'hi' },
        { t: 'done', reason: 'stop', usage: { promptTokens: 80, completionTokens: 40, totalTokens: 120 } },
      ],
    })
    await h.fg.runTurn('第一问', [], [])
    expect(h.tasks.recordUsage).toHaveBeenCalledWith('t1', { totalTokens: 120 })
    expect(h.tasks.list.value?.[0]?.usage).toEqual({ totalTokens: 120 })
    await vi.waitFor(() => expect(h.fg.usageStats.value?.totalTokens).toBe(120))
    // 起跑前核验 + done 后刷新各一次，since 都是本月起点（秒）
    expect(calls.length).toBeGreaterThanOrEqual(2)
    expect(calls[0]).toBe(Math.floor(new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime() / 1000))
  })

  it('全局预算超限：拒绝发起请求并写 notice', async () => {
    const h = make({
      budget: { globalTokenBudget: 100 },
      stats: stats({ totalTokens: 100, knownMessages: 2 }),
    })
    await h.fg.runTurn('还要问', [], [])
    expect(h.requests).toHaveLength(0)
    expect(h.fg.notice.value).toContain('全局 token 已用 100 / 上限 100')
  })

  it('月度预算超限：拒绝发起请求并写 notice', async () => {
    const h = make({
      budget: { monthlyTokenBudget: 200 },
      stats: stats({ totalTokens: 500, sinceTokens: 200, knownMessages: 2 }),
    })
    await h.fg.runTurn('还要问', [], [])
    expect(h.requests).toHaveLength(0)
    expect(h.fg.notice.value).toContain('本月 token 已用 200 / 上限 200')
  })

  it('设了预算但统计未加载 / 读取失败：不假装 0 放行，写「还没加载好」', async () => {
    const h = make({
      budget: { globalTokenBudget: 100 },
      usageStats: async () => {
        throw new Error('boom')
      },
    })
    await h.fg.runTurn('问一句', [], [])
    expect(h.requests).toHaveLength(0)
    expect(h.fg.notice.value).toContain('还没加载好')
    expect(h.fg.usageStats.value).toBeNull()
  })

  it('单任务预算：当前会话绑定任务累计已达上限 ⇒ 拒绝；未绑定任务的新会话不拦', async () => {
    const h = make({ budget: { taskTokenBudget: 500 } })
    h.tasks.list.value = [
      {
        id: 't9',
        goal: '旧任务',
        createdAt: 0,
        updatedAt: 0,
        status: 'running',
        conversationId: 'c1',
        runs: [],
        usage: { totalTokens: 500 },
      },
    ]
    h.sessions.activeId.value = 'c1'
    await h.fg.runTurn('继续', [], [])
    expect(h.requests).toHaveLength(0)
    expect(h.fg.notice.value).toContain('本任务 token 已用 500 / 上限 500')

    h.sessions.activeId.value = null
    await h.fg.runTurn('换个新会话', [], [])
    expect(h.requests).toHaveLength(1)
  })

  it('send 就拦预算（含接回任务）：返回 ignored 保留草稿语义，不发请求也不建任务', async () => {
    const h = make({ budget: { taskTokenBudget: 500 } })
    h.tasks.list.value = [
      {
        id: 't9',
        goal: '旧任务',
        createdAt: 0,
        updatedAt: 0,
        status: 'cancelled',
        conversationId: null,
        runs: [],
        usage: { totalTokens: 500 },
      },
    ]
    h.fg.armResume('t9', null)
    expect(await h.fg.send('继续任务', [], [])).toBe('ignored')
    expect(h.fg.notice.value).toContain('本任务 token 已用 500 / 上限 500')
    expect(h.requests).toHaveLength(0)
    expect(h.tasks.start).not.toHaveBeenCalled()
  })
})
