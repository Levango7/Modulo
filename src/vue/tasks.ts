/**
 * 任务账本（通用 agent 应用转型 C3，2026-11-30）。正本 `docs/design/AGENT-APP-PIVOT.md` §3.1。
 *
 * 为什么不塞进 `ai/history`：会话是 **transcript**（Rust 单写、`ai_history_clear` 会整份清空），
 * 任务是**状态**（目标 / 状态 / 运行）。两者寿命不同：清空聊天历史不该把任务一起清掉。
 *
 * 基数：**1 条任务 = 1 个主会话 + N 次 runs**。链接方向只从 Task → Conversation
 * （存 `conversationId`），**不改 history 的 schema**。
 *
 * 状态机（纯函数、事件驱动；模型输出不能直接改状态）：
 *
 *   running → done / failed / cancelled
 *
 * 只认显式事件：`settleTask` 只在 `running` 上生效，重复结算幂等。
 * `awaiting_approval`（正本 §3.1 里的中间态）**v1 不落账本**：审批等待发生在一次运行内部，
 * 记进账本会造出第二个真相源；它只在消息的时间线上可见。登记见 §12.118「没做的就写没做」。
 *
 * `owner` / `revision` / `externalRunId` 是**给节点执行预留的字段**：v1 只读不清，
 * 将来任务权威在节点时靠它们做双向同步，避免「界面说跑着、节点说没跑」。
 *
 * **执行链（C4，2026-12-02）**：每次运行里带一条 `toolTrace` —— 工具 / 参数摘要 /
 * 结果摘要 / 成败 / 审批结果 / 耗时。**它与任务同格**（不是另一份文档），
 * 理由与 `cron.ts` / `workflow.ts` 的"定义 + 运行记录同一格"同款：删除任务时
 * 执行链跟着删（不留孤儿），写一次落盘就够（不跨文档对账）。
 */

import { capTrace, sanitizeTrace, TRACE_MAX_TOTAL, type ToolTraceEntry } from './toolTrace'

export const TASKS_DOC_KEY = 'modulo.tasks.v1'
/** 账本上限：超了按 `updatedAt` 丢最旧的（任务不是日志，留太多只是噪音） */
export const TASKS_MAX = 50
/** 单条任务最多留几次运行（重试的历史） */
export const TASK_RUNS_MAX = 10
/** 目标（首条消息）截到多少字 —— 任务页一行放得下 */
export const TASK_GOAL_MAX = 200

export type TaskStatus = 'running' | 'done' | 'failed' | 'cancelled'
/** 终态（结算只认这三个） */
export type TaskEndStatus = Exclude<TaskStatus, 'running'>

const STATUSES: readonly TaskStatus[] = ['running', 'done', 'failed', 'cancelled']

const isRec = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null

/** 码点截断（中文与 emoji 各算一个字）；同一口径见 `knowledge.ts` / `aiMemory.ts` */
export function cutGoal(s: string): string {
  const chars = Array.from(s.trim())
  return chars.length <= TASK_GOAL_MAX ? chars.join('') : chars.slice(0, TASK_GOAL_MAX).join('')
}

export interface TaskRun {
  conversationId: string | null
  startedAt: number
  endedAt: number | null
  status: TaskStatus
  /** 这一次运行里的工具执行链（C4）；旧档没有这个键 = 空链 */
  toolTrace: ToolTraceEntry[]
}

export interface Task {
  id: string
  /** 用户那条消息（截到 TASK_GOAL_MAX）—— 任务页只显示它，不复制消息正文 */
  goal: string
  createdAt: number
  updatedAt: number
  status: TaskStatus
  /** 主会话（`runs` 里最近一次有 id 的那条同源） */
  conversationId: string | null
  runs: TaskRun[]
  /** 节点权威预留：v1 不写，只做往返保留 */
  owner?: string
  revision?: number
  externalRunId?: string
}

/** 状态的人话（任务页与 agent 的 task.current 共用同一份） */
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  running: '运行中',
  done: '完成',
  failed: '失败',
  cancelled: '已停止',
}

/**
 * 当前任务的只读摘要（agent 工具 `task.current` 用）：
 * 只给目标 / 状态 / 运行次数与最近一次状态 —— **不读消息正文、不跨会话**。
 * 空态如实说「还没有任务」，不编。目标折成单行：工具结果按 `- ` 逐行拼装，
 * 裸换行会让后续行脱离框架。
 */
export function taskSummary(task: Task | undefined): string {
  if (!task) return '这条会话还没有任务（新对话的第一条消息会建一条）'
  const last = task.runs[task.runs.length - 1]
  const tail = last
    ? `；最近一次运行：${TASK_STATUS_LABEL[last.status]}（记录 ${task.runs.length} 次运行）`
    : '；还没有运行记录'
  const goal = task.goal.replace(/\s+/g, ' ').trim()
  return `当前任务：${goal}\n状态：${TASK_STATUS_LABEL[task.status]}${tail}`
}

/**
 * 「当前这一条」的选择器（纯函数）：只按传入的 id 找，**绝不回落到列表第一条**。
 * 抽出来是为了让「两个会话 / 两条任务时只取当前那条」有行为判据（security review）。
 */
export function pickCurrentTask(
  currentTaskId: string | null,
  tasks: readonly Task[],
): Task | undefined {
  if (!currentTaskId) return undefined
  return tasks.find((t) => t.id === currentTaskId)
}

function cleanRun(v: unknown): TaskRun | null {
  if (!isRec(v)) return null
  const startedAt = num(v.startedAt)
  if (startedAt === null) return null
  const status = STATUSES.includes(v.status as TaskStatus) ? (v.status as TaskStatus) : null
  if (!status) return null
  const conv = typeof v.conversationId === 'string' && v.conversationId ? v.conversationId : null
  const endedAt = num(v.endedAt)
  // 执行链：逐条清洗，坏条目丢它自己（不许一条坏记录把整次运行作废）
  const trace: ToolTraceEntry[] = []
  if (Array.isArray(v.toolTrace)) {
    for (const e of v.toolTrace) {
      const one = sanitizeTrace(e)
      if (one) trace.push(one)
    }
  }
  return { conversationId: conv, startedAt, endedAt, status, toolTrace: capTrace(trace) }
}

function cleanTask(v: unknown): Task | null {
  if (!isRec(v)) return null
  const id = typeof v.id === 'string' && v.id.trim() ? v.id.trim() : null
  const goal = typeof v.goal === 'string' ? cutGoal(v.goal) : ''
  const createdAt = num(v.createdAt)
  if (!id || !goal || createdAt === null) return null
  const status = STATUSES.includes(v.status as TaskStatus) ? (v.status as TaskStatus) : null
  if (!status) return null
  const updatedAt = num(v.updatedAt) ?? createdAt
  const conv = typeof v.conversationId === 'string' && v.conversationId ? v.conversationId : null
  const runs: TaskRun[] = []
  for (const r of Array.isArray(v.runs) ? v.runs : []) {
    const one = cleanRun(r)
    if (one) runs.push(one)
  }
  const task: Task = {
    id,
    goal,
    createdAt,
    updatedAt,
    status,
    conversationId: conv,
    runs: runs.slice(-TASK_RUNS_MAX),
  }
  // 节点权威预留字段：原样往返（只认对形状的），不认识就丢
  if (typeof v.owner === 'string' && v.owner) task.owner = v.owner
  if (typeof v.revision === 'number' && Number.isFinite(v.revision)) task.revision = v.revision
  if (typeof v.externalRunId === 'string' && v.externalRunId) task.externalRunId = v.externalRunId
  return task
}

/** 新在前：`updatedAt` 降序，同刻按 `createdAt` 降序（排序稳定，UI 不会跳） */
function byRecent(a: Task, b: Task): number {
  return b.updatedAt - a.updatedAt || b.createdAt - a.createdAt
}

/**
 * 盘上的文档 → 任务清单。**坏条目逐条丢弃，不整份报废**（与 `aiMemory` 同一条纪律）；
 * 条数超上限时按排序丢最旧的。
 */
export function parseTasksDoc(raw: string | null): Task[] {
  if (!raw) return []
  let doc: unknown
  try {
    doc = JSON.parse(raw)
  } catch {
    return []
  }
  if (!isRec(doc) || !Array.isArray(doc.tasks)) return []
  const out: Task[] = []
  for (const v of doc.tasks) {
    const t = cleanTask(v)
    if (t) out.push(t)
  }
  return out.sort(byRecent).slice(0, TASKS_MAX)
}

export function serializeTasks(tasks: readonly Task[]): string {
  return JSON.stringify({ schemaVersion: 1, tasks: normalizeTasks(tasks) })
}

/** 新任务：`running` + 一条还没挂上会话的 run（会话 id 由 `ai_chat` 返回后回填） */
export function newTask(goal: string, id: string, at: number): Task {
  return {
    id,
    goal: cutGoal(goal),
    createdAt: at,
    updatedAt: at,
    status: 'running',
    conversationId: null,
    runs: [{ conversationId: null, startedAt: at, endedAt: null, status: 'running', toolTrace: [] }],
  }
}

/**
 * 同一条任务里**再跑一次**（同一会话的后续消息）：追加一次 run、状态回 `running`。
 *
 * 这是「1 条任务 = 1 个主会话 + N 次 runs」的落地点（reviewer I-3）：不追加 run 的话，
 * 任务一旦终态，后续消息里的 stop / error 全是 no-op —— 页面会一直显示「完成」。
 */
export function startRun(tasks: readonly Task[], id: string, at: number): Task[] {
  return tasks.map((t) => {
    if (t.id !== id) return t
    const runs = [
      ...t.runs,
      {
        conversationId: t.conversationId,
        startedAt: at,
        endedAt: null,
        status: 'running' as const,
        toolTrace: [] as ToolTraceEntry[],
      },
    ].slice(-TASK_RUNS_MAX)
    return { ...t, runs, status: 'running', updatedAt: at }
  })
}

/** 排序 + 封顶的不变量（每次变更后都过一遍：页面读的是内存里的这一份） */
export function normalizeTasks(tasks: readonly Task[]): Task[] {
  return capTraceBudget([...tasks].sort(byRecent).slice(0, TASKS_MAX))
}

/**
 * 整份文档的执行链预算（C4）：跨任务、跨运行共算 `TRACE_MAX_TOTAL` 条，**丢最旧的**。
 *
 * "最旧"按时间算：任务清单是**新在前**，所以从**尾**（最旧的任务）、
 * 再从每条任务的**头**（最早的运行）开始丢；丢完放回原来的位置。
 * 单条运行的条数上限另有 `capTrace` 管（读档时逐条清洗后立刻封顶）。
 */
function capTraceBudget(tasks: readonly Task[]): Task[] {
  let total = 0
  for (const t of tasks) for (const r of t.runs) total += r.toolTrace.length
  let drop = total - TRACE_MAX_TOTAL
  if (drop <= 0) return [...tasks]
  const out = tasks.map((t) => ({
    ...t,
    runs: t.runs.map((r) => ({ ...r, toolTrace: [...r.toolTrace] })),
  }))
  for (let i = out.length - 1; i >= 0 && drop > 0; i--) {
    const runs = out[i]!.runs
    for (let j = 0; j < runs.length && drop > 0; j++) {
      const cut = Math.min(drop, runs[j]!.toolTrace.length)
      runs[j]!.toolTrace = runs[j]!.toolTrace.slice(cut)
      drop -= cut
    }
  }
  return out
}

/**
 * 追加一条执行记录（C4）：落到**这条任务最近一次运行**上。
 *
 * 为什么是"最近一次"：一条任务可以有多次运行（同一会话的后续消息），
 * 而工具是在**当前这一轮**里执行的 —— 那就是最近一次。找不到任务就原样返回
 * （**不新建**：没有任务就没有执行链可挂，凭空造一条任务是对用户撒谎）。
 *
 * **不动 `updatedAt`**：执行链是"过程记录"，不是"这条任务有新进展"；
 * 让它顶掉任务列表的排序会让正在跑的任务在列表里乱跳。
 */
export function appendToolTrace(tasks: readonly Task[], id: string, entry: ToolTraceEntry): Task[] {
  return tasks.map((t) => {
    if (t.id !== id) return t
    const runs = t.runs.map((r, i) =>
      i === t.runs.length - 1 ? { ...r, toolTrace: capTrace([...r.toolTrace, entry]) } : r,
    )
    return { ...t, runs }
  })
}

/** 回填会话 id：任务与它最近一次「还没挂上会话」的 run 一起写 */
export function attachConversation(tasks: readonly Task[], id: string, conversationId: string, at: number): Task[] {
  return tasks.map((t) => {
    if (t.id !== id) return t
    const runs = t.runs.map((r, i) =>
      i === t.runs.length - 1 && !r.conversationId ? { ...r, conversationId } : r,
    )
    return { ...t, conversationId, runs, updatedAt: at }
  })
}

/**
 * 结算：**只在 `running` 上生效**（重复结算 / 已终态 = 原样返回），
 * 同时把最近一次未收尾的 run 收掉。
 */
export function settleTask(
  tasks: readonly Task[],
  id: string,
  status: TaskEndStatus,
  at: number,
): Task[] {
  return tasks.map((t) => {
    if (t.id !== id || t.status !== 'running') return t
    const runs = t.runs.map((r, i) =>
      i === t.runs.length - 1 && r.status === 'running' ? { ...r, status, endedAt: at } : r,
    )
    return { ...t, status, runs, updatedAt: at }
  })
}

export function findTaskByConversation(tasks: readonly Task[], conversationId: string): Task | undefined {
  return tasks.find((t) => t.conversationId === conversationId || t.runs.some((r) => r.conversationId === conversationId))
}

export function removeTask(tasks: readonly Task[], id: string): Task[] {
  return tasks.filter((t) => t.id !== id)
}
