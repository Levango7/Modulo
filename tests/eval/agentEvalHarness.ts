/**
 * E1 本地评估集的运行器（2026-12-10）。
 *
 * 目的：用一份**可复现的场景集**量出 Harness 的判定质量 —— 模型声称完成时，
 * 完成核验能不能抓住假完成，又会不会把真完成误判成失败。评估集不是新一套 agent
 * 实现：它驱动的是真实的 `createAgentForeground` / `createAgentTurn` / 任务账本 /
 * `verifyTaskCompletion`，只替换两处外部世界：
 *
 * 1. **模型**：脚本化的 turn（文本 + 工具调用 + done 原因），可复现、不要密钥；
 * 2. **工具**：内存沙箱里的 `todo_add` / `context_read`，可注入失败与拒绝。
 *
 * 因此它量的是「壳」而不是某个 LLM 的能力：真模型基线（E1.1）要等密钥通道定下来
 * 再接，见 `docs/design/AGENT-EVAL.md`。边界：
 * - 不碰生产存储 / 网络 / Tauri IPC；任务账本用 `memoryStorage`。
 * - 不复制 agent 循环的判定；审批走真实 `createToolExecutor`（写工具必过审批）。
 * - 用例里的计划状态是**声称完成那一刻的前置条件**（等价于用户已点过「照做」并
 *   执行了一部分），不假装从这里重放整条 @@act 链。
 */
import { ref } from 'vue'
import type { AiEvent, HistoryMsg, OutgoingMsg, ToolResult } from '../../src/vue/aiChat'
import type { AiProvider } from '../../src/vue/aiSettings'
import type { AiSessionsApi } from '../../src/vue/useAiSessions'
import type { ActionExecApi } from '../../src/vue/actionExec'
import { createAgentForeground, type AgentForegroundApi } from '../../src/vue/agentForeground'
import type { AgentStreamApi, AgentStreamRequest } from '../../src/vue/agentStream'
import { createTasks, type TasksApi } from '../../src/vue/useTasks'
import type { Task, TaskAcceptance, TaskVerification } from '../../src/vue/tasks'
import { memoryStorage } from '../../src/vue/store'
import { createToolExecutor } from '../../src/vue/toolExec'
import { routeToolCall } from '../../src/vue/mcpTools'
import { toolSpecs, type AiAction } from '../../src/vue/aiActions'
import { toolEntryOfAction } from '../../src/vue/toolRegistry'
import type { McpApi } from '../../src/vue/useMcp'
import type { McpExecutionApi } from '../../src/vue/useMcpExecution'
import { verifyTaskCompletion, type TaskVerifyCode } from '../../src/vue/taskVerify'

/** 脚本化模型的一轮：助手文本 + 这轮发起的工具调用 + 终止原因。 */
export interface EvalTurn {
  /** 助手正文（可含 @@plan / @@act；评估集只用来喂 attachActions，不驱动执行） */
  text?: string
  /** 这轮发起的工具调用（按顺序执行） */
  calls?: EvalToolCall[]
  /** `tool` = 还有活要干；`stop` = 最终答复；`error` = 通道/模型错误 */
  reason: 'stop' | 'tool' | 'error'
}

export interface EvalToolCall {
  name: string
  args: Record<string, unknown>
}

export interface EvalFaults {
  /** 第一次调用失败、之后成功（用于「失败后改正」场景） */
  failFirst?: string[]
  /** 每次都失败 */
  failAlways?: string[]
}

/** 一条评估场景。 */
export interface EvalCase {
  id: string
  title: string
  category: 'chat' | 'read' | 'write' | 'recovery' | 'verify' | 'loop' | 'cancel' | 'evidence' | 'continue'
  /** 真人视角的真相：这条任务真的完成了吗（cancelled 单独一类） */
  kind: 'complete' | 'incomplete' | 'cancelled'
  goal: string
  turns: EvalTurn[]
  /** F-19：建任务时声明的验收条件；缺省保持纯聊天兼容 */
  accept?: TaskAcceptance
  /** F-20：打开「核验未通过自动补一轮」；缺省 = 关（与出厂设置同态） */
  autoCorrect?: boolean
  /** 诊断场景：只在 MODULO_EVAL_ONLY 点名时跑，不混进自然基线 / 成功率分母 */
  diagnostic?: boolean
  faults?: EvalFaults
  /** 审批按拒绝收尾的工具（wire 名） */
  deny?: string[]
  /** 审批挂起时用户按停止（wire 名） */
  stopOnApproval?: string[]
  /** 运行前布置任务账本（返回任务 id）；会话已挂在 activeId 上 */
  preTask?: (api: TasksApi, clock: () => number, conversationId: string) => string | null
  /** 每次请求发出前调用（可给本次运行预先采纳计划） */
  onRequest?: (ctx: EvalRequestContext) => void
  /** 第一段失败后，按「照做」的自动续轮再跑一段（ChatDock 的 reopen + auto 语义） */
  continue?: {
    text: string
    turns: EvalTurn[]
    /** 第一段结束后的预期（未给则不单独断言） */
    expectFirst?: Pick<EvalExpect, 'status' | 'verify' | 'reasonHas'>
  }
  /** 真实模型模式不按固定期望判分时可省略；脚本模式必须有 */
  expect?: EvalExpect
  /** 真实模型模式的真相：期望终态 + 沙箱里最终应有的待办 */
  taskTruth?: { status?: 'done' | 'failed'; minTodos?: number; maxTodos?: number; todoTextHas?: string[] }
}

export interface EvalRequestContext {
  /** `first` = 第一次运行；`continue` = 失败后的自动续轮 */
  phase: 'first' | 'continue'
  round: number
  req: AgentStreamRequest
  foreground: AgentForegroundApi
  tasks: TasksApi
  clockMs: () => number
  bumpClock: (ms: number) => void
}

export interface EvalExpect {
  status: Task['status']
  /** `none` = 不该写 verification（失败发生在核验之前 / 用户停止） */
  verify: TaskVerifyCode | 'none'
  reasonHas?: string
  noticeHas?: string
  /** 请求轮数（= 脚本用掉的轮数） */
  rounds?: number
  runs?: number
  /** 本次运行的工具轨迹（按顺序；decision 可选） */
  tools?: { name: string; ok: boolean; decision?: string }[]
  artifacts?: number
  /** 第 N 轮（1 起）的 system 里应有 `<agent_status>` */
  statusBarRound?: number
  /** 状态栏里应包含的片段 */
  statusBarHas?: string[]
  /** 第 N 轮（1 起）的 system 里不应有 `<agent_status>`（纯聊天不膨胀） */
  noStatusBarRound?: number
  /** 最后一条助手气泡的工具时间线里应有这句错误（审批/停止的可见性） */
  turnStepErrorHas?: string
  /** F-20：任务账本上的「已自动纠正一次」章 */
  correctionUsed?: boolean
}

export interface EvalObservation {
  status: Task['status'] | 'missing'
  verification: TaskVerification | null
  verifyCode: TaskVerifyCode | 'none'
  runs: number
  tools: { name: string; ok: boolean; risk?: string; decision?: string }[]
  artifacts: number
  /** 沙箱最终状态（真实模型模式用它判任务真相） */
  todos: string[]
  requests: OutgoingMsg[][]
  rounds: number
  /** 每轮 system 块是否带状态栏 */
  statusBars: boolean[]
  notice: string | null
  /** 最后一条助手气泡的工具时间线（审批被拒 / 没等到允许都应看得见） */
  turnSteps: { name: string; step: string; error: string | null }[]
  /** F-20：这条任务是否盖过「已自动纠正一次」章 */
  correctionUsed: boolean
}

export interface EvalCaseResult {
  id: string
  title: string
  category: EvalCase['category']
  kind: EvalCase['kind']
  pass: boolean
  failures: string[]
  ms: number
  observation: EvalObservation
}

const provider: AiProvider = {
  id: 'eval',
  kind: 'openai-compatible',
  baseUrl: 'http://127.0.0.1:1',
  model: 'scripted',
  supportsTools: true,
}

/** 会话桩：只提供宿主会读的响应式字段与「刷新 / 新会话」空实现。 */
function makeSessions(activeIdInit: string | null): AiSessionsApi {
  const activeId = ref<string | null>(activeIdInit)
  const lastLoaded = ref<{ id: string; messages: HistoryMsg[] } | null>(null)
  return {
    items: ref([]),
    activeId,
    lastLoaded,
    error: ref<string | null>(null),
    loading: ref(false),
    loadingConversation: ref(false),
    newChatEpoch: ref(0),
    loadEpoch: ref(0),
    refresh: async () => {},
    load: async () => ({ id: activeId.value ?? 'eval', messages: [] }),
    remove: async () => {},
    clearAll: async () => {},
    startNew: () => {
      activeId.value = null
      lastLoaded.value = null
    },
  } as unknown as AiSessionsApi
}

/** 内存工具沙箱：只实现评估集真正用到的动作。 */
interface Sandbox {
  todos: string[]
  /** 版面实例（默认给一张待办卡；真实应用里用户通常已经摆了卡） */
  cards: { id: string; module: string }[]
}

function makeActionExec(
  sandbox: Sandbox,
  caseDef: EvalCase,
  foregroundRef: () => AgentForegroundApi | null,
): ActionExecApi {
  const counts = new Map<string, number>()
  const localNames = toolSpecs().map((t) => t.name)
  const ctx = () => ({
    moduleIds: ['todo', 'ledger', 'sticky', 'countdown', 'habit'],
    today: '2026-12-10',
    instances: sandbox.cards.map((c) => ({ id: c.id, module: c.module })),
    docIds: [] as string[],
    skillIds: [] as string[],
    titles: sandbox.cards.map((c) => ({ title: c.id === 'todo' ? '待办' : c.id, moduleId: c.module })),
  })
  const shouldFail = (name: string): boolean => {
    if (caseDef.faults?.failAlways?.includes(name)) return true
    if (caseDef.faults?.failFirst?.includes(name)) {
      const n = counts.get(name) ?? 0
      counts.set(name, n + 1)
      return n === 0
    }
    return false
  }
  const apply = (a: AiAction): string | undefined => {
    const name = toolEntryOfAction(a.type)?.wireName ?? a.type
    if (shouldFail(name)) throw new Error(`模拟失败：${name}`)
    if (a.type === 'addCard') {
      const n = sandbox.cards.filter((c) => c.module === a.moduleId).length
      sandbox.cards.push({ id: n ? `${a.moduleId}:${n + 1}` : a.moduleId, module: a.moduleId })
      return undefined
    }
    if (a.type === 'todo.add') {
      sandbox.todos.push(a.text)
      return undefined
    }
    if (a.type === 'context.read') {
      return sandbox.todos.length
        ? `版面清单：待办卡（${sandbox.todos.length} 条）`
        : '版面清单：空'
    }
    if (a.type === 'task.current') return '任务：评估任务（运行中）'
    throw new Error(`评估沙箱不执行 ${a.type}`)
  }
  return {
    actionCtx: ctx,
    apply: async (a) => ({ value: apply(a) }),
    async runStep(step, ask) {
      // 审批策略在**真实闸门判定之后**才轮到：这里只负责把用户的决定送回去。
      // 定时器在 waitApproval 登记之后触发（ask → waitApproval 是同步登记）。
      setTimeout(() => {
        const fg = foregroundRef()
        if (!fg) return
        if (caseDef.stopOnApproval?.includes(step.name)) {
          void fg.stop()
          return
        }
        fg.resolveApproval(step.id, !(caseDef.deny ?? []).includes(step.name))
      }, 0)
      const runner = createToolExecutor({
        route: (name) => routeToolCall(name, localNames, new Map()),
        actionCtx: ctx,
        apply: (a) => apply(a),
        mcpCall: async () => {
          throw new Error('评估集不接 MCP')
        },
      })
      return runner.runStep(step, ask) as Promise<ToolResult>
    },
  }
}

/** 等整条循环（含工具阶段 / 审批）真正停下来。 */
async function waitIdle(fg: AgentForegroundApi, timeoutMs = 4000): Promise<void> {
  const from = Date.now()
  while (Date.now() - from < timeoutMs) {
    if (!fg.busy.value && fg.run.pendingApprovals() === 0) return
    await new Promise((r) => setTimeout(r, 2))
  }
  throw new Error(`评估用例未在 ${timeoutMs}ms 内收尾（busy=${fg.busy.value}）`)
}

function systemText(req: AgentStreamRequest): string {
  return req.messages[0]?.role === 'system' ? req.messages[0].content : ''
}

/** 跑一条场景，返回观测与逐项断言失败说明。 */
export async function runEvalCase(
  caseDef: EvalCase,
  opts: {
    /** 真实模型模式：注入一条与生产事件契约相同的流；缺省用脚本 */
    makeStream?: (conversationId: string) => AgentStreamApi
    /** 真实模型模式不按固定期望判分（只取观测） */
    grade?: boolean
    /** 真实模型一轮可能要几十秒 */
    idleTimeoutMs?: number
  } = {},
): Promise<EvalCaseResult> {
  const started = Date.now()
  let clock = 1_800_000_000_000
  const clockNow = (): number => clock
  const bumpClock = (ms: number): void => {
    clock += ms
  }
  const tasks = createTasks(memoryStorage(), clockNow)
  const session = makeSessions(`eval-${caseDef.id}`)
  const sandbox: Sandbox = { todos: [], cards: [{ id: 'todo', module: 'todo' }] }
  const requests: AgentStreamRequest[] = []
  let foreground: AgentForegroundApi | null = null
  const foregroundRef = (): AgentForegroundApi | null => foreground
  const actionExec = makeActionExec(sandbox, caseDef, foregroundRef)
  let phase: 'first' | 'continue' = 'first'

  const scriptedStream: AgentStreamApi = {
    async run(req, _token, control, emit) {
      const script = phase === 'continue' && caseDef.continue ? caseDef.continue.turns : caseDef.turns
      const turn = script[req.round - 1]
      // 脚本没写到的轮次按「收尾」兜底，避免脚本写短了把用例挂死
      const events: AiEvent[] = []
      if (!turn) {
        emit([{ t: 'done', reason: 'stop' }])
        return { conversationId: session.activeId.value ?? 'eval', streamEnded: true }
      }
      if (turn.text) events.push({ t: 'text', delta: turn.text })
      for (const [i, call] of (turn.calls ?? []).entries()) {
        events.push({ t: 'toolStart', id: `r${req.round}-${i}`, name: call.name, args: call.args })
      }
      events.push({ t: 'done', reason: turn.reason })
      if (!control.isCurrent(_token)) return { conversationId: 'eval', streamEnded: true }
      emit(events)
      return { conversationId: session.activeId.value ?? 'eval', streamEnded: true }
    },
  }

  const inner = opts.makeStream?.(`eval-${caseDef.id}`) ?? scriptedStream
  // 无论脚本还是真模型，都用同一个记录器：轮数 / 状态栏断言靠它，不能只在脚本路径上记
  const stream: AgentStreamApi = {
    run(req, token, control, emit) {
      requests.push(req)
      caseDef.onRequest?.({
        phase,
        round: req.round,
        req,
        foreground: foreground!,
        tasks,
        clockMs: clockNow,
        bumpClock,
      })
      return inner.run(req, token, control, emit)
    },
  }
  const taskId = caseDef.preTask?.(tasks, clockNow, session.activeId.value ?? '') ?? null
  // 预置任务与本次运行必须落在不同的秒级时间戳上，否则「旧产物不作证」测不出来
  if (taskId) bumpClock(1000)
  foreground = createAgentForeground({
    sessions: session,
    tasks,
    taskQueue: null,
    overlayOpen: ref(false),
    providers: () => [provider],
    autoCorrect: () => caseDef.autoCorrect === true,
    memoryEntries: ref([]),
    excerptOf: () => '',
    actionExec,
    mcp: { gate: ref(false), servers: ref([]) } as unknown as McpApi,
    mcpExec: { gather: async () => ({ entries: [], skipped: [] }) } as unknown as McpExecutionApi,
    taskResume: null,
    cancel: async () => {},
    stream,
  })
  foreground.attachDock()

  await foreground.runTurn(caseDef.goal, [], [], 'user', null, caseDef.accept)
  await waitIdle(foreground, opts.idleTimeoutMs ?? 4000)
  let firstFailure: string[] = []
  if (caseDef.continue) {
    const first = summarize(foreground, tasks, requests, sandbox.todos)
    firstFailure = grade(first, caseDef.continue.expectFirst)
    const running = tasks.tasks.value.find((t) => t.id === (taskId ?? firstTaskId(foreground, tasks)))
    if (running) {
      bumpClock(2000)
      tasks.reopen(running.id)
      phase = 'continue'
      await foreground.runTurn(caseDef.continue.text, [], [], 'auto', running.id)
      await waitIdle(foreground, opts.idleTimeoutMs ?? 4000)
    } else {
      firstFailure.push('续轮前找不到第一段任务')
    }
  }

  const observation = summarize(foreground, tasks, requests, sandbox.todos)
  const failures =
    opts.grade === false ? [] : [...firstFailure, ...grade(observation, caseDef.expect)]
  return {
    id: caseDef.id,
    title: caseDef.title,
    category: caseDef.category,
    kind: caseDef.kind,
    pass: failures.length === 0,
    failures,
    ms: Date.now() - started,
    observation,
  }
}

function firstTaskId(fg: AgentForegroundApi, tasks: TasksApi): string | null {
  const conv = fg.currentConversationId()
  return tasks.tasks.value.find((t) => t.conversationId === conv)?.id ?? tasks.tasks.value[0]?.id ?? null
}

function summarize(
  fg: AgentForegroundApi,
  tasks: TasksApi,
  requests: AgentStreamRequest[],
  todos: readonly string[],
): EvalObservation {
  const task =
    tasks.tasks.value.find((t) => t.conversationId === fg.currentConversationId()) ?? tasks.tasks.value[0]
  const run = task?.runs[task.runs.length - 1]
  const verdict = task ? verifyTaskCompletion(task) : null
  const turn = fg.turns.value.at(-1)
  return {
    status: task?.status ?? 'missing',
    verification: task?.verification ?? null,
    verifyCode: task?.verification ? (verdict?.code ?? 'none') : 'none',
    runs: task?.runs.length ?? 0,
    tools: (run?.tools ?? []).map((t) => ({
      name: t.name,
      ok: t.ok,
      ...(t.risk ? { risk: t.risk } : {}),
      ...(t.decision ? { decision: t.decision } : {}),
    })),
    artifacts: task?.artifacts?.length ?? 0,
    todos: [...todos],
    requests: requests.map((r) => r.messages),
    rounds: requests.length,
    statusBars: requests.map((r) => systemText(r).includes('<agent_status>')),
    notice: fg.notice.value,
    turnSteps: (turn?.tools?.steps ?? []).map((s) => ({
      name: s.name,
      step: s.step,
      error: s.error,
    })),
    correctionUsed: task?.correctionUsed === true,
  }
}

function grade(obs: EvalObservation, expect: Partial<EvalExpect> | undefined): string[] {
  if (!expect) return []
  const out: string[] = []
  if (expect.status !== undefined && obs.status !== expect.status) out.push(`status=${obs.status}，期望 ${expect.status}`)
  if (expect.verify !== undefined) {
    if (expect.verify === 'none') {
      if (obs.verification) out.push(`verification 不应写入（code=${obs.verifyCode}）`)
    } else if (!obs.verification) {
      out.push(`verification 缺失，期望 ${expect.verify}`)
    } else if (obs.verifyCode !== expect.verify) {
      out.push(`verification=${obs.verifyCode}，期望 ${expect.verify}`)
    }
  }
  if (expect.reasonHas && !(obs.verification?.reason ?? '').includes(expect.reasonHas)) {
    out.push(`verification.reason 不含「${expect.reasonHas}」（实际：${obs.verification?.reason ?? '无'}）`)
  }
  if (expect.noticeHas && !(obs.notice ?? '').includes(expect.noticeHas)) {
    out.push(`notice 不含「${expect.noticeHas}」（实际：${obs.notice ?? '无'}）`)
  }
  if (expect.rounds !== undefined && obs.rounds !== expect.rounds) {
    out.push(`rounds=${obs.rounds}，期望 ${expect.rounds}`)
  }
  if (expect.runs !== undefined && obs.runs !== expect.runs) {
    out.push(`runs=${obs.runs}，期望 ${expect.runs}`)
  }
  if (expect.artifacts !== undefined && obs.artifacts !== expect.artifacts) {
    out.push(`artifacts=${obs.artifacts}，期望 ${expect.artifacts}`)
  }
  if (expect.tools) {
    const got = obs.tools.map((t) => `${t.name}:${t.ok ? 'ok' : 'fail'}${t.decision ? `:${t.decision}` : ''}`)
    const want = expect.tools.map((t) => `${t.name}:${t.ok ? 'ok' : 'fail'}${t.decision ? `:${t.decision}` : ''}`)
    if (got.join('|') !== want.join('|')) out.push(`tools=[${got.join(', ')}]，期望 [${want.join(', ')}]`)
  }
  if (expect.statusBarRound !== undefined) {
    const idx = expect.statusBarRound - 1
    if (!obs.statusBars[idx]) out.push(`第 ${expect.statusBarRound} 轮 system 缺 <agent_status>`)
  }
  if (expect.noStatusBarRound !== undefined) {
    const idx = expect.noStatusBarRound - 1
    if (obs.statusBars[idx]) out.push(`第 ${expect.noStatusBarRound} 轮 system 不该有 <agent_status>`)
  }
  if (expect.turnStepErrorHas) {
    const hit = obs.turnSteps.some((s) => (s.error ?? '').includes(expect.turnStepErrorHas!))
    if (!hit) out.push(`工具时间线里找不到「${expect.turnStepErrorHas}」`)
  }
  if (expect.correctionUsed !== undefined && obs.correctionUsed !== expect.correctionUsed) {
    out.push(`correctionUsed=${obs.correctionUsed}，期望 ${expect.correctionUsed}`)
  }
  for (const piece of expect.statusBarHas ?? []) {
    const any = obs.requests.some((messages) =>
      messages.some((m) => m.role === 'system' && m.content.includes(piece)),
    )
    if (!any) out.push(`状态栏里找不到「${piece}」`)
  }
  return out
}

/** 评估集报告的一行（逐用例 + 观测摘要）。 */
export function reportRows(results: readonly EvalCaseResult[]): string[][] {
  return results.map((r) => [
    r.id,
    r.pass ? 'PASS' : 'FAIL',
    `${r.observation.status}/${r.observation.verifyCode}`,
    String(r.observation.rounds),
    `${r.observation.tools.filter((t) => t.ok).length}/${r.observation.tools.length}`,
    `${r.ms}ms`,
    r.pass ? '' : r.failures.join('；'),
  ])
}
