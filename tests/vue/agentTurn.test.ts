/**
 * C11.3：`createAgentTurn` 的运行循环单测（2026-12-05）。
 *
 * 这一层不碰 UI / Channel：用 fake deps 直接喂事件与工具结果，钉住
 * 「done{tool} 交棒 → 回灌续跑 → 收尾」「无步骤失败结算」「origin:'auto' 不建任务」
 * 与迟到 resolve 这几条时序。真实浏览器路径仍由 chat-dock E2E 覆盖。
 */
import { computed, ref, type Ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { createAgentRunControl } from '../../src/vue/agentRun'
import type { AgentStreamApi, AgentStreamRequest } from '../../src/vue/agentStream'
import { createAgentTurn, type AgentTurnDeps, type Turn } from '../../src/vue/agentTurn'
import type { AiEvent } from '../../src/vue/aiChat'
import type { AiProvider } from '../../src/vue/aiSettings'
import type { ToolResult } from '../../src/vue/aiChat'
import type { ToolSpecLite } from '../../src/vue/aiActions'
import { createTasks } from '../../src/vue/useTasks'
import { toolCallLegacySigKey, toolCallSigKey } from '../../src/vue/tasks'
import { memoryStorage } from '../../src/vue/store'

const provider = (
  supportsTools = false,
  historyChars?: number,
  contextWindow?: number,
  maxOutputTokens?: number,
): AiProvider => ({
  id: 'p1',
  kind: 'openai-compatible',
  baseUrl: 'http://127.0.0.1:1234',
  model: 'm',
  supportsTools,
  ...(historyChars !== undefined ? { historyChars } : {}),
  ...(contextWindow !== undefined ? { contextWindow } : {}),
  ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
})

const tool = (name = 'todo_add'): ToolSpecLite => ({
  name,
  description: '假工具',
  parameters: { type: 'object', properties: {} },
})

interface Harness {
  api: ReturnType<typeof createAgentTurn>
  turns: Ref<Turn[]>
  run: ReturnType<typeof createAgentRunControl>
  deps: AgentTurnDeps
  calls: AiEvent[][]
  requests: AgentStreamRequest[]
  runStep: ReturnType<typeof vi.fn>
  beginTask: ReturnType<typeof vi.fn>
  settle: ReturnType<typeof vi.fn>
  dispatch: ReturnType<typeof vi.fn>
  tasks: ReturnType<typeof createTasks> | null
}

function make(
  over: {
    supportsTools?: boolean
    historyChars?: number
    contextWindow?: number
    maxOutputTokens?: number
    script?: (call: number) => AiEvent[]
    late?: boolean
    /** 流内模拟用户按停止（done 仍会到达）：核验必须跳过 */
    abortInRun?: boolean
    runStep?: (id: string) => ToolResult
    /** Harness 状态栏 / 完成核验用真实任务账本；默认 null 保持旧用例形状 */
    withTasks?: boolean
    /** F-20：打开自动补一轮 */
    autoCorrect?: boolean
    onBeginTask?: (tasks: ReturnType<typeof createTasks>, id: string) => void
  } = {},
): Harness {
  const run = createAgentRunControl()
  const turns = ref<Turn[]>([])
  const calls: AiEvent[][] = []
  const requests: AgentStreamRequest[] = []
  const tasks = over.withTasks ? createTasks(memoryStorage(), () => 1000) : null
  let taskId: string | null = null
  const runStep = vi.fn(
    async (s: { id: string; name: string }, _ask: unknown) =>
      over.runStep?.(s.id) ?? {
        id: s.id,
        name: s.name,
        ok: true,
        result: 'ok',
        error: null,
        truncated: false,
      },
  )
  const beginTask = vi.fn((goal: string) => {
    if (tasks) {
      const t = tasks.start(goal)
      taskId = t.id
      over.onBeginTask?.(tasks, t.id)
    } else {
      taskId = 't1'
    }
  })
  const settle = vi.fn((status: 'done' | 'failed' | 'cancelled', id?: string | null) => {
    const target = id ?? taskId
    if (tasks && target) tasks.settle(target, status)
    if (target === taskId) taskId = null
  })
  const dispatch = vi.fn()

  const agentStream: AgentStreamApi = {
    async run(req, _token, control, emit) {
      requests.push(req)
      const n = calls.length
      calls.push([])
      const events = over.script?.(n) ?? [{ t: 'text', delta: 'hi' }, { t: 'done', reason: 'stop' }]
      // 迟到 resolve：先把 token 作废，再交付帧（帧会被 transport 过滤，这里模拟空批）
      if (over.late) control.bump()
      else {
        if (over.abortInRun) control.abort()
        emit(events)
      }
      return { conversationId: 'c1', streamEnded: true }
    },
  }

  const deps: AgentTurnDeps = {
    run,
    turns,
    busy: run.busy,
    streamConv: run.streamConv,
    stoppable: run.stoppable,
    notice: run.notice,
    conversationId: ref<string | null>(null),
    providers: computed(() => [
      provider(over.supportsTools, over.historyChars, over.contextWindow, over.maxOutputTokens),
    ]),
    autoCorrect: () => over.autoCorrect === true,
    providerId: ref('p1'),
    thinking: ref('off'),
    memoryEntries: ref([]),
    excerptOf: () => '',
    sessions: { activeId: ref<string | null>(null), refresh: vi.fn() },
    tasks,
    taskQueue: null,
    agentStream,
    currentTaskId: () => taskId,
    beginTask,
    settleCurrentTask: settle,
    attachTaskConversation: vi.fn(),
    attachActions: vi.fn(),
    setToolStepState: vi.fn(),
    runStep,
    prepareTools: vi.fn(async () => [tool()]),
    fallbackTools: () => [],
    endTurnTools: vi.fn(),
    scrollDown: vi.fn(),
    dispatchQueuedTask: dispatch,
    missingProvider: () => false,
    toolSource: () => null,
  }
  return {
    api: createAgentTurn(deps),
    turns,
    run,
    deps,
    calls,
    requests,
    runStep,
    beginTask,
    settle,
    dispatch,
    tasks,
  }
}

describe('C11.3 agentTurn：运行循环', () => {
  it('空文本 / busy：一个请求都不发', async () => {
    const h = make()
    h.run.busy.value = true
    await h.api.runTurn('x', [], [])
    expect(h.calls).toHaveLength(0)
    h.run.busy.value = false
    await h.api.runTurn('   '.trim(), [], [])
    expect(h.calls).toHaveLength(0)
  })

  it('F-31 用户首轮在 user turn 上记上下文来源回执；自动续轮不重复记', async () => {
    const h = make()
    const chip = { id: 'd1', module: 'knowledge', title: '验收清单.md', label: '验收清单.md' }
    h.deps.memoryEntries.value = [{ id: 'm1', text: '偏好', at: 1 }]
    h.deps.excerptOf = () => '资料正文'
    await h.api.runTurn('按资料说', [chip], [])
    const firstUser = h.turns.value.find((t) => t.role === 'user')
    expect(firstUser?.sources).toEqual({
      chips: [chip],
      files: [],
      memory: { included: 1, total: 1 },
      truncated: false,
    })
    await h.api.runTurn('结果回喂', [chip], [], 'auto')
    const users = h.turns.value.filter((t) => t.role === 'user')
    expect(users.at(-1)?.sources, '自动续轮不重复记来源回执').toBeUndefined()
  })

  it('F-55 warning 只落 notice：回复仍 done、不标 error、不中止流', async () => {
    const h = make({
      script: () => [
        { t: 'round', n: 1 },
        { t: 'text', delta: '回复正文' },
        { t: 'warning', message: '这一轮回复已经显示，但没能写入对话历史：磁盘满' },
        { t: 'done', reason: 'stop' },
      ],
    })
    await h.api.runTurn('写点什么', [], [])
    const last = h.turns.value.at(-1)!
    expect(last.content).toBe('回复正文')
    expect(last.status).toBe('done')
    expect(last.error).toBeNull()
    expect(h.run.notice.value).toBe('这一轮回复已经显示，但没能写入对话历史：磁盘满')
    expect(h.settle).toHaveBeenCalledWith('done')
  })

  it('正常收尾：建任务、done 结算、清 busy、交回队列', async () => {
    const h = make()
    await h.api.runTurn('你好', [], [])
    expect(h.beginTask).toHaveBeenCalledWith('你好')
    expect(h.calls).toHaveLength(1)
    expect(h.turns.value.at(-1)?.status).toBe('done')
    expect(h.turns.value.at(-1)?.content).toContain('hi')
    expect(h.settle).toHaveBeenCalledWith('done')
    expect(h.run.busy.value).toBe(false)
    expect(h.dispatch).toHaveBeenCalled()
    expect(h.deps.endTurnTools).toHaveBeenCalled()
  })

  it('done{tool} 交棒：执行工具 → 回灌 → 第二轮续跑，工具清单只算一次', async () => {
    const h = make({
      supportsTools: true,
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'todo_add', args: { text: '买牛奶' } },
              { t: 'done', reason: 'tool' },
            ]
          : [{ t: 'text', delta: '加好了' }, { t: 'done', reason: 'stop' }],
    })
    await h.api.runTurn('加一条', [], [])
    await vi.waitFor(() => expect(h.runStep).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(h.calls).toHaveLength(2), { timeout: 2000 })
    expect(h.runStep.mock.calls[0]![0]).toMatchObject({ id: 'x1', name: 'todo_add' })
    expect(h.turns.value.at(-1)?.status).toBe('done')
    expect(h.turns.value.at(-1)?.content).toContain('加好了')
    expect(h.settle).toHaveBeenCalledWith('done')
    // 第二轮不再 prepare：同一轮清单缓存复用
    expect(h.deps.prepareTools).toHaveBeenCalledTimes(1)
    // S1：本机内置结果不加外部来源前缀
    expect(h.requests[1]!.messages.at(-1)?.content).not.toContain('【来源：MCP 外部】')
  })

  it('原生工具通道：请求 system 不再同时带 @@act 文字协议；文字通道仍带', async () => {
    const native = make({ supportsTools: true })
    await native.api.runTurn('你好', [], [])
    expect(native.calls).toHaveLength(1)
    expect(native.requests[0]!.messages[0]!.content).not.toContain('@@act')
    const textual = make({ supportsTools: false })
    await textual.api.runTurn('你好', [], [])
    expect(textual.requests[0]!.messages[0]!.content).toContain('@@act')
  })

  it('F-34 用量：done.usage 累计进任务总用量、经 usageSeen 通知宿主；气泡照常收尾', async () => {
    const seen: unknown[] = []
    const h = make({
      withTasks: true,
      script: () => [
        { t: 'text', delta: 'hi' },
        { t: 'done', reason: 'stop', usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 } },
      ],
    })
    h.deps.usageSeen = (u) => seen.push(u)
    await h.api.runTurn('你好', [], [])
    const task = h.tasks!.tasks.value[0]!
    expect(task.usage).toEqual({ totalTokens: 120 })
    expect(seen).toEqual([{ promptTokens: 100, completionTokens: 20, totalTokens: 120 }])
    expect(h.turns.value.at(-1)?.content).toBe('hi')
    expect(h.turns.value.at(-1)?.status).toBe('done')
  })

  it('F-34 用量：工具续轮的 done.usage 也累计到同一条任务（两轮合计）', async () => {
    const h = make({
      withTasks: true,
      supportsTools: true,
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'todo_add', args: { text: '买牛奶' } },
              { t: 'done', reason: 'tool', usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } },
            ]
          : [
              { t: 'text', delta: '加好了' },
              { t: 'done', reason: 'stop', usage: { promptTokens: 20, completionTokens: 4, totalTokens: 24 } },
            ],
    })
    await h.api.runTurn('加一条', [], [])
    await vi.waitFor(() => expect(h.calls).toHaveLength(2), { timeout: 2000 })
    await vi.waitFor(() => expect(h.turns.value.at(-1)?.status).toBe('done'))
    const task = h.tasks!.tasks.value[0]!
    expect(task.runs).toHaveLength(1)
    expect(task.usage).toEqual({ totalTokens: 36 })
  })

  it('上下文预算 v2：配了 contextWindow，超长历史被 token-aware 裁剪后仍发送', async () => {
    const h = make({ supportsTools: true, contextWindow: 4000, maxOutputTokens: 500 })
    h.turns.value = Array.from({ length: 8 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `第${i}号 ` + '旧'.repeat(496),
      status: 'done' as const,
      error: null,
    }))
    await h.api.runTurn('新问题', [], [])
    expect(h.calls).toHaveLength(1)
    const req = h.requests[0]!
    const totalChars = req.messages.reduce((n, m) => n + m.content.length, 0)
    // 不裁剪时 8 条旧消息 ≈ 4000 字全在；裁剪后明显更小，但最新消息还在
    expect(totalChars).toBeLessThan(3600)
    expect(req.messages.at(-1)).toEqual({ role: 'user', content: '新问题' })
    expect(h.turns.value.at(-1)?.status).toBe('done')
  })

  it('上下文预算 v2：最小档仍超 ⇒ 报错、零请求、turn error、busy 清掉', async () => {
    const h = make({ supportsTools: true, contextWindow: 1200, maxOutputTokens: 1024 })
    await h.api.runTurn('你好', [], [])
    expect(h.calls).toHaveLength(0)
    expect(h.requests).toHaveLength(0)
    expect(h.turns.value.at(-1)?.status).toBe('error')
    expect(h.turns.value.at(-1)?.error).toContain('上下文窗口')
    expect(h.run.busy.value).toBe(false)
  })

  it('上下文预算 v2：没配 contextWindow ⇒ 不启用裁剪（历史原样保留，老行为）', async () => {
    const h = make({ supportsTools: true, contextWindow: undefined })
    h.turns.value = Array.from({ length: 8 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `第${i}号 ` + '旧'.repeat(496),
      status: 'done' as const,
      error: null,
    }))
    await h.api.runTurn('新问题', [], [])
    const req = h.requests[0]!
    expect(req.messages.length).toBe(10) // system + 8 条旧消息 + 新问题
    expect(req.messages.reduce((n, m) => n + m.content.length, 0)).toBeGreaterThan(4000)
  })

  it('F-21：工具写结果的真实目标随产物落账（目标 id 不从标签猜）', async () => {
    const h = make({
      supportsTools: true,
      withTasks: true,
      runStep: (id) => ({
        id,
        name: 'todo_add',
        ok: true,
        result: 'ok',
        error: null,
        truncated: false,
        action: { type: 'todo.add', text: '买牛奶' },
        target: { kind: 'todo', id: 't9', card: 'todo' },
      }),
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'todo_add', args: { text: '买牛奶' } },
              { t: 'done', reason: 'tool' },
            ]
          : [{ t: 'text', delta: '加好了' }, { t: 'done', reason: 'stop' }],
    })
    await h.api.runTurn('加一条', [], [])
    await vi.waitFor(() => expect(h.runStep).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('done'))
    const task = h.tasks!.tasks.value.find((t) => t.artifacts?.length)
    expect(task!.artifacts![0]).toMatchObject({
      kind: 'todo.add',
      label: '待办：买牛奶',
      via: 'tool',
      tool: 'todo_add',
      target: { kind: 'todo', id: 't9', card: 'todo' },
    })
  })

  it('S1：MCP 结果回灌带来源前缀（续跑请求里也不丢）', async () => {
    const h = make({
      supportsTools: true,
      runStep: (id) => ({
        id,
        name: 'remote_x',
        ok: true,
        result: '回声：你好',
        error: null,
        truncated: false,
        source: 'mcp',
      }),
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'remote_x', args: { text: '你好' } },
              { t: 'done', reason: 'tool' },
            ]
          : [{ t: 'text', delta: '收到' }, { t: 'done', reason: 'stop' }],
    })
    // 生产的 toolSourceOf 会按本轮下发表标 mcp；这个假 deps 原本固定 null，这里补上
    h.deps.toolSource = () => 'mcp'
    await h.api.runTurn('问一下外部服务', [], [])
    await vi.waitFor(() => expect(h.calls).toHaveLength(2), { timeout: 2000 })
    const back = h.requests[1]!.messages.at(-1)!
    expect(back.role, '标准工具消息：role=tool').toBe('tool')
    expect(back.tool_call_id).toBe('x1')
    expect(back.content).toContain('【来源：MCP 外部】')
    expect(back.content).toContain('回声：你好')
    const call = h.requests[1]!.messages.at(-2)!
    expect(call.role).toBe('assistant')
    expect(call.tool_calls?.[0]).toMatchObject({ id: 'x1', type: 'function' })
  })

  it('F-23 v2：结果摘要给内置与 MCP 成功工具；无来源不落账', async () => {
    const builtin = make({
      supportsTools: true,
      withTasks: true,
      runStep: (id) => ({
        id,
        name: 'context_read',
        ok: true,
        result: '版面清单：待办卡（1 条）',
        error: null,
        truncated: false,
        source: 'builtin',
      }),
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'context_read', args: {} },
              { t: 'done', reason: 'tool' },
            ]
          : [{ t: 'text', delta: '看完了' }, { t: 'done', reason: 'stop' }],
    })
    await builtin.api.runTurn('看一眼', [], [])
    await vi.waitFor(() => expect(builtin.runStep).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => {
      const trace = builtin.tasks!.tasks.value.flatMap((t) => t.runs.flatMap((r) => r.tools ?? []))
      const one = trace.find((x) => x.name === 'context_read')
      expect(one?.resultHint).toContain('版面清单')
      // F-27：内置来源同时留完整正文
      expect(one?.resultBody).toContain('版面清单')
    })

    const mcp = make({
      supportsTools: true,
      withTasks: true,
      runStep: (id) => ({
        id,
        name: 'remote_x',
        ok: true,
        result: '外部摘要：已同步3条',
        error: null,
        truncated: false,
        source: 'mcp',
      }),
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'remote_x', args: {} },
              { t: 'done', reason: 'tool' },
            ]
          : [{ t: 'text', delta: '收到' }, { t: 'done', reason: 'stop' }],
    })
    await mcp.api.runTurn('问外部', [], [])
    await vi.waitFor(() => expect(mcp.runStep).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => {
      const trace = mcp.tasks!.tasks.value.flatMap((t) => t.runs.flatMap((r) => r.tools ?? []))
      const one = trace.find((x) => x.name === 'remote_x')
      expect(one).toBeTruthy()
      expect(one!.resultHint).toContain('外部摘要：已同步3条')
      // F-27：MCP 外部来源不落完整正文
      expect(one!.resultBody).toBeUndefined()
    })

    // 无来源：执行结果没带 source 就不记摘要（隐私边界不靠 entry 猜来源）
    const noSource = make({
      supportsTools: true,
      withTasks: true,
      runStep: (id) => ({
        id,
        name: 'context_read',
        ok: true,
        result: '来历不明的摘要',
        error: null,
        truncated: false,
      }),
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'context_read', args: {} },
              { t: 'done', reason: 'tool' },
            ]
          : [{ t: 'text', delta: '收到' }, { t: 'done', reason: 'stop' }],
    })
    await noSource.api.runTurn('无来源', [], [])
    await vi.waitFor(() => expect(noSource.runStep).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => {
      const trace = noSource.tasks!.tasks.value.flatMap((t) => t.runs.flatMap((r) => r.tools ?? []))
      const one = trace.find((x) => x.name === 'context_read')
      expect(one).toBeTruthy()
      expect(one!.resultHint).toBeUndefined()
      expect(one!.resultBody).toBeUndefined()
    })
  })

  it('done{tool} 却无可执行步骤：直接按失败结算，不空转', async () => {
    const h = make({ supportsTools: true, script: () => [{ t: 'done', reason: 'tool' }] })
    await h.api.runTurn('加一条', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('failed'))
    expect(h.runStep).not.toHaveBeenCalled()
    expect(h.run.busy.value).toBe(false)
  })

  it('C12：provider historyChars 真的接到 buildMessages —— 小预算把旧历史压成摘要', async () => {
    const h = make({ historyChars: 2_000 })
    h.turns.value = [
      { role: 'user', content: '旧'.repeat(1500), status: 'done', error: null },
      { role: 'assistant', content: '答'.repeat(1500), status: 'done', error: null },
    ]
    await h.api.runTurn('新问题', [], [], 'auto')
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0]?.messages[0]?.content).toContain('较早对话（已压缩 1 轮）')
  })

  it('origin:auto 不建任务；迟到 resolve 仍把任务会话挂上但不回写 UI', async () => {
    const h = make({ late: true })
    await h.api.runTurn('机器拼的回灌', [], [], 'auto')
    expect(h.beginTask).not.toHaveBeenCalled()
    expect(h.deps.attachTaskConversation).toHaveBeenCalledWith(null, 'c1')
    // 帧一条都没交付：助手气泡停在 streaming，conversationId 不被迟到响应覆盖
    expect(h.turns.value.at(-1)?.status).toBe('streaming')
    expect(h.turns.value.at(-1)?.content).toBe('')
    expect(h.run.busy.value).toBe(true)
  })

  it('Harness 状态栏：有计划时进本次请求的 system 块，历史消息不变', async () => {
    const h = make({
      withTasks: true,
      onBeginTask: (tasks, id) =>
        tasks.adoptPlan(id, [
          {
            n: 1,
            title: '打开账本',
            actionType: 'ledger.add',
            argsText: '',
            status: 'done',
            error: null,
          },
        ]),
    })
    await h.api.runTurn('把开销记上', [], [])
    expect(h.requests).toHaveLength(1)
    const sys = h.requests[0]!.messages[0]!
    expect(sys.role).toBe('system')
    expect(sys.content).toContain('<agent_status>')
    expect(sys.content).toContain('任务目标：把开销记上')
    expect(sys.content).toContain('本批计划：1/1 步已收尾')
    // 状态只进 system；用户那条消息逐字不变
    expect(h.requests[0]!.messages.at(-1)).toEqual({ role: 'user', content: '把开销记上' })
  })

  it('Harness 核验：本次计划未收尾 ⇒ 任务结算 failed，理由落账本并进 notice', async () => {
    const h = make({
      withTasks: true,
      onBeginTask: (tasks, id) =>
        tasks.adoptPlan(id, [
          {
            n: 1,
            title: '记三笔',
            actionType: 'ledger.add',
            argsText: '',
            status: 'proposed',
            error: null,
          },
        ]),
    })
    await h.api.runTurn('把开销记上', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('failed'))
    const task = h.tasks!.tasks.value[0]!
    expect(task.status).toBe('failed')
    expect(task.verification?.ok).toBe(false)
    expect(task.verification?.reason).toContain('1 步未完成')
    expect(h.run.notice.value).toContain('完成前核验未通过')
  })

  it('Harness 核验：纯聊天没有可核对状态 ⇒ 照常 done，并记一条通过', async () => {
    const h = make({ withTasks: true })
    await h.api.runTurn('随便聊聊', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('done'))
    const task = h.tasks!.tasks.value[0]!
    expect(task.status).toBe('done')
    expect(task.verification?.ok).toBe(true)
  })

  it('自动续轮带 taskId：状态栏/核验/结算都落回原任务，不再被清空的 streamConv 吞掉', async () => {
    const h = make({ withTasks: true })
    const task = h.tasks!.start('原任务')
    h.tasks!.adoptPlan(task.id, [
      {
        n: 1,
        title: '打开账本',
        actionType: 'ledger.add',
        argsText: '',
        status: 'done',
        error: null,
      },
    ])
    await h.api.runTurn('动作结果回灌', [], [], 'auto', task.id)
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('done', task.id))
    const after = h.tasks!.tasks.value.find((x) => x.id === task.id)!
    expect(after.status).toBe('done')
    expect(after.verification?.ok).toBe(true)
    expect(h.requests[0]!.messages[0]!.content).toContain('<agent_status>')
    expect(h.requests[0]!.messages[0]!.content).toContain('任务目标：原任务')
  })

  it('自动续轮的计划未收尾：核验失败并结算原任务 failed', async () => {
    const h = make({ withTasks: true })
    const task = h.tasks!.start('原任务')
    h.tasks!.adoptPlan(task.id, [
      {
        n: 1,
        title: '记三笔',
        actionType: 'ledger.add',
        argsText: '',
        status: 'proposed',
        error: null,
      },
    ])
    await h.api.runTurn('动作结果回灌', [], [], 'auto', task.id)
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('failed', task.id))
    const after = h.tasks!.tasks.value.find((x) => x.id === task.id)!
    expect(after.status).toBe('failed')
    expect(after.verification?.ok).toBe(false)
    expect(h.run.notice.value).toContain('完成前核验未通过')
  })

  it('停止后的 done 不写核验、不误报“完成前核验未通过”', async () => {
    const h = make({ withTasks: true, abortInRun: true })
    const task = h.tasks!.start('被停止的任务')
    h.tasks!.adoptPlan(task.id, [
      {
        n: 1,
        title: '记三笔',
        actionType: 'ledger.add',
        argsText: '',
        status: 'proposed',
        error: null,
      },
    ])
    await h.api.runTurn('做一半', [], [], 'auto', task.id)
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('cancelled', task.id))
    const after = h.tasks!.tasks.value.find((x) => x.id === task.id)!
    expect(after.status).toBe('cancelled')
    expect(after.verification).toBeUndefined()
    expect(h.run.notice.value ?? '').not.toContain('核验未通过')
  })

  it('F-20 自动补一轮：accept 缺证据 ⇒ 同任务再跑一轮，补上工具后 done', async () => {
    const h = make({
      withTasks: true,
      supportsTools: true,
      autoCorrect: true,
      onBeginTask: (tasks, id) => tasks.declareAcceptance(id, { kind: 'any_tool' }),
      script: (n) =>
        n === 0
          ? [
              { t: 'text', delta: '做完了。' },
              { t: 'done', reason: 'stop' },
            ]
          : n === 1
            ? [
                { t: 'toolStart', id: 'x1', name: 'todo_add', args: { text: '交周报' } },
                { t: 'done', reason: 'tool' },
              ]
            : [
                { t: 'text', delta: '补好了。' },
                { t: 'done', reason: 'stop' },
              ],
    })
    await h.api.runTurn('加一条待办：周五交周报', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('done'))
    const task = h.tasks!.tasks.value[0]!
    expect(task.status).toBe('done')
    expect(task.correctionUsed).toBe(true)
    expect(task.verification?.ok).toBe(true)
    // 三次请求：首轮 → 自动补一轮 → 工具阶段的续跑
    expect(h.calls).toHaveLength(3)
    const correction = h.requests[1]!.messages.at(-1)!
    expect(correction.role, '补的那轮是同一会话里的机器消息').toBe('user')
    expect(correction.content).toContain('自动纠正（只补一次')
    expect(correction.content).toContain('上次核验未通过')
    expect(h.run.notice.value).toContain('已自动补一轮')
    expect(h.run.busy.value).toBe(false)
    expect(h.dispatch).toHaveBeenCalled()
  })

  it('F-20 只补一次：第二次仍缺证据 ⇒ 结算 failed，不再发第三轮', async () => {
    const h = make({
      withTasks: true,
      autoCorrect: true,
      onBeginTask: (tasks, id) => tasks.declareAcceptance(id, { kind: 'any_tool' }),
      script: () => [
        { t: 'text', delta: '做完了。' },
        { t: 'done', reason: 'stop' },
      ],
    })
    await h.api.runTurn('加一条待办：周五交周报', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('failed'))
    const task = h.tasks!.tasks.value[0]!
    expect(task.status).toBe('failed')
    expect(task.correctionUsed).toBe(true)
    expect(task.verification?.ok).toBe(false)
    expect(h.calls, '补一轮之后不再补第二轮').toHaveLength(2)
    expect(h.run.notice.value).toContain('完成前核验未通过')
  })

  it('F-20 默认关：开关关闭时行为逐字不变（不补、不盖章）', async () => {
    const h = make({
      withTasks: true,
      onBeginTask: (tasks, id) => tasks.declareAcceptance(id, { kind: 'any_tool' }),
    })
    await h.api.runTurn('加一条待办：周五交周报', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('failed'))
    const task = h.tasks!.tasks.value[0]!
    expect(h.calls).toHaveLength(1)
    expect(task.correctionUsed).toBeUndefined()
    expect(h.run.notice.value).toContain('完成前核验未通过')
  })

  it('F-20 停止间隙：done 之后、补跑定时器之前 abort ⇒ 不再发第二次请求', async () => {
    vi.useFakeTimers()
    try {
      const h = make({
        withTasks: true,
        autoCorrect: true,
        onBeginTask: (tasks, id) => tasks.declareAcceptance(id, { kind: 'any_tool' }),
      })
      await h.api.runTurn('加一条待办：周五交周报', [], [])
      expect(h.calls).toHaveLength(1)
      h.run.abort()
      vi.runOnlyPendingTimers()
      await Promise.resolve()
      expect(h.calls, 'stopped=true 时补跑不许起跑').toHaveLength(1)
      expect(h.run.busy.value, '跳过补跑也必须清 busy（不能锁死输入框）').toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('F-20 任务在间隙被结算 ⇒ 不再补跑', async () => {
    vi.useFakeTimers()
    try {
      const h = make({
        withTasks: true,
        autoCorrect: true,
        onBeginTask: (tasks, id) => tasks.declareAcceptance(id, { kind: 'any_tool' }),
      })
      await h.api.runTurn('加一条待办：周五交周报', [], [])
      const id = h.tasks!.tasks.value[0]!.id
      h.tasks!.settle(id, 'cancelled')
      vi.runOnlyPendingTimers()
      await Promise.resolve()
      expect(h.calls, '任务已不是 running ⇒ 不补').toHaveLength(1)
      expect(h.run.busy.value, '任务被结算后也要清 busy').toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('F-20 写失败不补：工具失败走上限内的既有路径，不盖章也不发第三轮', async () => {
    const h = make({
      withTasks: true,
      supportsTools: true,
      autoCorrect: true,
      onBeginTask: (tasks, id) => tasks.declareAcceptance(id, { kind: 'any_tool' }),
      runStep: (id) => ({ id, name: 'todo_add', ok: false, result: null, error: '写失败', truncated: false }),
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'todo_add', args: { text: '交周报' } },
              { t: 'done', reason: 'tool' },
            ]
          : [
              { t: 'text', delta: '没写成。' },
              { t: 'done', reason: 'stop' },
            ],
    })
    await h.api.runTurn('加一条待办：周五交周报', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('failed'))
    const task = h.tasks!.tasks.value[0]!
    expect(h.calls).toHaveLength(2)
    expect(task.correctionUsed).toBeUndefined()
    expect(h.run.notice.value).toContain('完成前核验未通过')
  })

  it('F-20 成功只读 + 失败写 ⇒ 不补（accept_missing 不能盖住写失败）', async () => {
    const h = make({
      withTasks: true,
      supportsTools: true,
      autoCorrect: true,
      onBeginTask: (tasks, id) => tasks.declareAcceptance(id, { kind: 'tool', tool: 'todo_add' }),
      runStep: (id) => ({
        id,
        name: id === 'x1' ? 'context_read' : 'todo_add',
        ok: id === 'x1',
        result: id === 'x1' ? '看过了' : null,
        error: id === 'x1' ? null : '写失败',
        truncated: false,
      }),
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'context_read', args: {} },
              { t: 'toolStart', id: 'x2', name: 'todo_add', args: { text: '交周报' } },
              { t: 'done', reason: 'tool' },
            ]
          : [
              { t: 'text', delta: '读到了，但没写成。' },
              { t: 'done', reason: 'stop' },
            ],
    })
    await h.api.runTurn('先看版面，再加一条待办：周五交周报', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('failed'))
    const task = h.tasks!.tasks.value[0]!
    expect(h.calls).toHaveLength(2)
    expect(task.correctionUsed).toBeUndefined()
    expect(h.run.notice.value).toContain('完成前核验未通过')
  })

  it('F-20 轮次预算：原轮已到第 11 轮（12 轮上限）⇒ 不留「工具轮 + 最终答复轮」两格，不补', async () => {
    const h = make({
      withTasks: true,
      supportsTools: true,
      autoCorrect: true,
      onBeginTask: (tasks, id) => tasks.declareAcceptance(id, { kind: 'tool', tool: 'todo_add' }),
      script: (n) =>
        n < 10
          ? [
              { t: 'toolStart', id: `x${n}`, name: 'context_read', args: {} },
              { t: 'done', reason: 'tool' },
            ]
          : [
              { t: 'text', delta: '看完了，但没加待办。' },
              { t: 'done', reason: 'stop' },
            ],
    })
    await h.api.runTurn('先看版面，再加一条待办：周五交周报', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('failed'))
    const task = h.tasks!.tasks.value[0]!
    expect(h.calls, '第 11 轮失败后不补').toHaveLength(11)
    expect(task.correctionUsed).toBeUndefined()
  })

  it('Loop v2：用满 12 轮工具 → 再发一次不带工具的收尾总结；任务记 failed、提示含上限与继续任务', async () => {
    const h = make({
      withTasks: true,
      supportsTools: true,
      script: (n) =>
        n < 12
          ? [
              { t: 'toolStart', id: `x${n}`, name: 'context_read', args: {} },
              { t: 'done', reason: 'tool' },
            ]
          : [
              { t: 'text', delta: '总结：做了 xx，还差 yy。' },
              { t: 'done', reason: 'stop' },
            ],
    })
    await h.api.runTurn('把这件事做完', [], [])
    await vi.waitFor(() => expect(h.calls).toHaveLength(13), { timeout: 4000 })
    await vi.waitFor(() => expect(h.turns.value.at(-1)?.status).toBe('done'), { timeout: 4000 })
    expect(h.requests).toHaveLength(13)
    expect(h.requests[11]).toHaveProperty('tools')
    expect(h.requests[12]).not.toHaveProperty('tools')
    expect(h.requests[12]!.messages.at(-1)!.content).toContain('工具轮次已达到上限')
    expect(h.turns.value.at(-1)?.content).toContain('总结')
    expect(h.run.notice.value).toContain('上限')
    expect(h.run.notice.value).toContain('继续任务')
    expect(h.settle).toHaveBeenCalledWith('failed')
    expect(h.tasks!.tasks.value[0]!.status).toBe('failed')
    expect(h.tasks!.tasks.value[0]!.runs[0]!.rounds).toBe(13)
    expect(h.run.busy.value).toBe(false)
  })

  it('Loop v2 幂等：同一条流重复的 done{tool} 只交棒一次 —— 工具只执行一次', async () => {
    const h = make({
      supportsTools: true,
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'context_read', args: {} },
              { t: 'done', reason: 'tool' },
              { t: 'done', reason: 'tool' },
            ]
          : [
              { t: 'text', delta: '好了' },
              { t: 'done', reason: 'stop' },
            ],
    })
    await h.api.runTurn('看看版面', [], [])
    await vi.waitFor(() => expect(h.turns.value.at(-1)?.status).toBe('done'))
    expect(h.runStep).toHaveBeenCalledTimes(1)
    expect(h.calls).toHaveLength(2)
  })

  it('Loop v2 幂等：本运行已成功执行过的 (round,id) 再次出现 → 不再 runStep，回灌「幂等跳过」', async () => {
    const h = make({
      withTasks: true,
      supportsTools: true,
      onBeginTask: (tasks, id) => tasks.markToolCall(id, 1, 'x1'),
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'context_read', args: {} },
              { t: 'done', reason: 'tool' },
            ]
          : [
              { t: 'text', delta: '跳过了' },
              { t: 'done', reason: 'stop' },
            ],
    })
    await h.api.runTurn('看看版面', [], [])
    await vi.waitFor(() => expect(h.turns.value.at(-1)?.status).toBe('done'))
    expect(h.runStep).not.toHaveBeenCalled()
    expect(h.calls).toHaveLength(2)
    expect(h.requests[1]!.messages.at(-1)!.content).toContain('幂等')
    expect(h.tasks!.tasks.value[0]!.runs[0]!.executedCalls).toEqual(['1:x1'])
  })

  it('F-20 provider 在间隙被换掉 ⇒ 不静默换模型补跑，清 busy 并失败', async () => {
    vi.useFakeTimers()
    try {
      const h = make({
        withTasks: true,
        autoCorrect: true,
        onBeginTask: (tasks, id) => tasks.declareAcceptance(id, { kind: 'any_tool' }),
      })
      await h.api.runTurn('加一条待办：周五交周报', [], [])
      h.deps.providerId.value = 'p-gone'
      vi.runOnlyPendingTimers()
      await Promise.resolve()
      expect(h.calls, '换了 provider 不补').toHaveLength(1)
      expect(h.run.busy.value).toBe(false)
      expect(h.settle).toHaveBeenCalledWith('failed')
      expect(h.run.notice.value).toContain('模型服务已变化')
    } finally {
      vi.useRealTimers()
    }
  })

  it('Loop v2 checkpoint：工具续轮前落账「下一轮 + 待回灌结果」，请求受理 / 完成后清除', async () => {
    let mid: { round: number; pending: string[] } | null = null
    const h = make({
      withTasks: true,
      supportsTools: true,
      script: (n) => {
        if (n === 1) {
          const run = h.tasks!.tasks.value[0]!.runs[0]!
          mid = run.checkpoint ? { round: run.checkpoint.round, pending: run.checkpoint.pending } : null
        }
        return n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'context_read', args: {} },
              { t: 'done', reason: 'tool' },
            ]
          : [{ t: 'text', delta: '看完了' }, { t: 'done', reason: 'stop' }]
      },
    })
    await h.api.runTurn('看一眼', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('done'))
    expect(mid).not.toBeNull()
    expect(mid!.round).toBe(2)
    expect(mid!.pending).toHaveLength(1)
    expect(mid!.pending[0]).toContain('看一眼卡片')
    expect(h.tasks!.tasks.value[0]!.runs[0]!.checkpoint).toBeUndefined()
  })

  it('Loop v2 checkpoint 恢复：上一 run 有 checkpoint ⇒ 新 run 首条 user 文本带「checkpoint 恢复」+ pending', async () => {
    const h = make({
      withTasks: true,
      supportsTools: true,
      onBeginTask: (tasks, id) => {
        tasks.saveCheckpoint(id, { round: 2, pending: ['调用「看一眼卡片」：ok'], at: 1 })
        tasks.reopen(id)
      },
      script: () => [{ t: 'text', delta: '接着做' }, { t: 'done', reason: 'stop' }],
    })
    await h.api.runTurn('继续做完', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('done'))
    const first = h.requests[0]!.messages.at(-1)!
    expect(first.role).toBe('user')
    expect(first.content).toContain('checkpoint 恢复')
    expect(first.content).toContain('调用「看一眼卡片」：ok')
    expect(first.content).toContain('继续做完')
    expect(h.tasks!.tasks.value[0]!.runs[0]!.checkpoint).toBeDefined()
    expect(h.tasks!.tasks.value[0]!.runs[1]!.checkpoint).toBeUndefined()
  })

  it('Loop v2 跨 run 幂等：恢复时继承上一 run 的 executedCalls → 同 (round,id) 重放不再 runStep', async () => {
    const h = make({
      withTasks: true,
      supportsTools: true,
      onBeginTask: (tasks, id) => {
        tasks.saveCheckpoint(id, { round: 2, pending: ['调用「看一眼卡片」：ok'], at: 1 })
        tasks.markToolCall(id, 1, 'x1')
        tasks.reopen(id)
      },
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'x1', name: 'context_read', args: {} },
              { t: 'done', reason: 'tool' },
            ]
          : [{ t: 'text', delta: '跳过了' }, { t: 'done', reason: 'stop' }],
    })
    await h.api.runTurn('继续', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('done'))
    expect(h.runStep).not.toHaveBeenCalled()
    expect(h.calls).toHaveLength(2)
    expect(h.tasks!.tasks.value[0]!.runs[1]!.executedCalls).toEqual(['1:x1'])
  })

  it('Loop v2 语义级幂等：上一 run 同名同参数（sig: 键）已成功过 → 新 id 同调用也跳过 runStep', async () => {
    const sig = toolCallSigKey('context_read', {})
    const h = make({
      withTasks: true,
      supportsTools: true,
      onBeginTask: (tasks, id) => {
        tasks.saveCheckpoint(id, { round: 2, pending: ['调用「看一眼卡片」：ok'], at: 1 })
        tasks.markToolSignature(id, sig)
        tasks.reopen(id)
      },
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'brand_new_id', name: 'context_read', args: {} },
              { t: 'done', reason: 'tool' },
            ]
          : [{ t: 'text', delta: '跳过了' }, { t: 'done', reason: 'stop' }],
    })
    await h.api.runTurn('继续', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('done'))
    expect(h.runStep).not.toHaveBeenCalled()
    expect(h.calls).toHaveLength(2)
    expect(h.tasks!.tasks.value[0]!.runs[1]!.executedCalls).toContain(sig)
  })

  it('Loop v2 / F-62：sig: 键从所有更早 run 继承（无需 checkpoint，不再只看紧邻上一 run）', async () => {
    const sig = toolCallSigKey('context_read', {})
    const h = make({
      withTasks: true,
      supportsTools: true,
      onBeginTask: (tasks, id) => {
        tasks.markToolSignature(id, sig) // run0：最早一次 run 成功过
        tasks.reopen(id) // run1
        tasks.reopen(id) // run2（本次续任务）
      },
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'brand_new_2', name: 'context_read', args: {} },
              { t: 'done', reason: 'tool' },
            ]
          : [{ t: 'text', delta: '跳过了' }, { t: 'done', reason: 'stop' }],
    })
    await h.api.runTurn('继续', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('done'))
    expect(h.runStep).not.toHaveBeenCalled()
    expect(h.calls).toHaveLength(2)
  })

  it('Loop v2 / F-62：旧 32 位 sig 键（升级前落盘）仍命中语义级幂等', async () => {
    const legacy = toolCallLegacySigKey('context_read', {})
    const h = make({
      withTasks: true,
      supportsTools: true,
      onBeginTask: (tasks, id) => {
        tasks.saveCheckpoint(id, { round: 2, pending: ['调用「看一眼卡片」：ok'], at: 1 })
        tasks.markToolSignature(id, legacy)
        tasks.reopen(id)
      },
      script: (n) =>
        n === 0
          ? [
              { t: 'toolStart', id: 'brand_new_3', name: 'context_read', args: {} },
              { t: 'done', reason: 'tool' },
            ]
          : [{ t: 'text', delta: '跳过了' }, { t: 'done', reason: 'stop' }],
    })
    await h.api.runTurn('继续', [], [])
    await vi.waitFor(() => expect(h.settle).toHaveBeenCalledWith('done'))
    expect(h.runStep).not.toHaveBeenCalled()
    expect(h.calls).toHaveLength(2)
  })
})
