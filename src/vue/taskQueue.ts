/**
 * C10 v1：串行任务队列的**纯层**（2026-12-04）。
 *
 * 队列只存「还没开始的任务」：条目一旦被取走，就由 Task 账本接管 running/done/failed；
 * 不给 Task 增加 `queued` 状态，也不把 `awaiting_approval` 写进任何持久化文档。
 *
 * 三条边界：
 * 1. FIFO；条数与单条原文都有上限，坏条目逐条丢弃；
 * 2. 只存用户原文 + 入队时的 provider/thinking 快照，不存附件 / 卡片引用正文；
 * 3. 队列不自动执行 —— 调度门闩在 ChatDock，刷新/重启后一律 paused。
 */
import { cleanAcceptance, type TaskAcceptance } from './tasks'

export const TASK_QUEUE_DOC_KEY = 'modulo.taskqueue.v1'
export const TASK_QUEUE_MAX = 5
export const TASK_QUEUE_TEXT_MAX = 4000

export interface QueuedTask {
  /** q<time36><seq><rand> */
  id: string
  /** 用户原文（按码点封顶；不是 Task.goal 的 200 字摘要） */
  goal: string
  /** 入队时的模型服务快照；服务被删就暂停，不静默换家 */
  providerId: string
  thinking: string
  createdAt: number
  /** F-19：入队时的验收条件快照；旧队列没有字段 = 不启用 */
  accept?: TaskAcceptance
}

export interface TaskQueueDoc {
  schemaVersion: 1
  items: QueuedTask[]
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

export function cutQueueText(s: string): string {
  const chars = Array.from(s.trim())
  return chars.length <= TASK_QUEUE_TEXT_MAX ? chars.join('') : chars.slice(0, TASK_QUEUE_TEXT_MAX).join('')
}

function cleanItem(v: unknown): QueuedTask | null {
  if (!isRec(v)) return null
  if (typeof v.id !== 'string' || typeof v.goal !== 'string') return null
  if (typeof v.providerId !== 'string' || typeof v.thinking !== 'string') return null
  if (typeof v.createdAt !== 'number' || !Number.isFinite(v.createdAt) || v.createdAt < 0) return null
  const goal = cutQueueText(v.goal)
  if (!v.id.trim() || !goal) return null
  const accept = cleanAcceptance(v.accept)
  return {
    id: v.id,
    goal,
    providerId: v.providerId,
    thinking: v.thinking,
    createdAt: Math.floor(v.createdAt),
    ...(accept ? { accept } : {}),
  }
}

export function parseTaskQueueDoc(raw: string | null): QueuedTask[] {
  if (!raw) return []
  let doc: unknown
  try {
    doc = JSON.parse(raw)
  } catch {
    return []
  }
  if (!isRec(doc) || doc.schemaVersion !== 1 || !Array.isArray(doc.items)) return []
  const out: QueuedTask[] = []
  const seen = new Set<string>()
  for (const v of doc.items) {
    const item = cleanItem(v)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
    if (out.length >= TASK_QUEUE_MAX) break
  }
  return out
}

export function serializeTaskQueue(items: readonly QueuedTask[]): string {
  return JSON.stringify({ schemaVersion: 1, items: [...items].slice(0, TASK_QUEUE_MAX) })
}

export interface EnqueueInput {
  goal: string
  providerId: string
  thinking: string
  accept?: TaskAcceptance
}

/** 入队：空文 / 满员 ⇒ 原样返回同一引用（调用方据此说清为什么没排上） */
export function enqueueTask(
  items: readonly QueuedTask[],
  input: EnqueueInput,
  id: string,
  at: number,
): readonly QueuedTask[] {
  const goal = cutQueueText(input.goal)
  if (!goal || items.length >= TASK_QUEUE_MAX || !id.trim()) return items
  const accept = cleanAcceptance(input.accept)
  return [
    ...items,
    {
      id,
      goal,
      providerId: input.providerId,
      thinking: input.thinking,
      createdAt: Math.floor(at),
      ...(accept ? { accept } : {}),
    },
  ]
}

export function removeQueuedTask(items: readonly QueuedTask[], id: string): readonly QueuedTask[] {
  const idx = items.findIndex((x) => x.id === id)
  if (idx < 0) return items
  return items.filter((_, i) => i !== idx)
}

export function peekQueuedTask(items: readonly QueuedTask[]): QueuedTask | undefined {
  return items[0]
}

export interface QueueGateInput {
  /** 当前有一轮在跑（含工具阶段 / 等审批） */
  busy: boolean
  /** 对话历史正在载入（C9 的 loadingConversation） */
  loadingConversation: boolean
  paused: boolean
  depth: number
  /** C9 交接还没被取走：自动调度会把它清掉 */
  resumeArmed: boolean
}

export type QueueGateReason = 'busy' | 'loading' | 'paused' | 'empty' | 'resume_armed'

/** 调度门闩（纯函数）：返回 null = 可以取下一项；否则是暂停原因 */
export function queueGate(s: QueueGateInput): QueueGateReason | null {
  if (s.resumeArmed) return 'resume_armed'
  if (s.loadingConversation) return 'loading'
  if (s.busy) return 'busy'
  if (s.paused) return 'paused'
  if (s.depth <= 0) return 'empty'
  return null
}
