/**
 * C10 v1：串行任务队列的存储胶水。
 *
 * 与 useTasks / useMemory 同一形状：构造时读档、变更落盘；清洗/上限在 `taskQueue.ts`。
 * **paused 不落盘**：队列存在不代表允许自动跑 —— 刷新/重启后一律 paused，必须用户点继续。
 *
 * F-42：桌面端把 enqueue / remove / takeNext 的清洗、截断、id 生成与落盘下沉到 Rust 命令
 * （`taskqueue_*`），Rust 为权威、前端只保留异步镜像；web / 单测仍走本地 `createTaskQueue`。
 * `peek` / `pause` / `resume` 不涉及落盘，仍留在前端同步侧。
 */
import { ref, type Ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { StorageAdapter } from './store'
import {
  enqueueTask,
  parseTaskQueueDoc,
  peekQueuedTask,
  removeQueuedTask,
  serializeTaskQueue,
  TASK_QUEUE_DOC_KEY,
  type EnqueueInput,
  type QueuedTask,
} from './taskQueue'

export interface TaskQueueResult {
  items: QueuedTask[]
  accepted: boolean
}

export interface TaskQueueTakeResult {
  item: QueuedTask | null
  items: QueuedTask[]
}

export interface TaskQueueBridge {
  enqueue(input: EnqueueInput): Promise<TaskQueueResult>
  remove(id: string): Promise<TaskQueueResult>
  takeNext(): Promise<TaskQueueTakeResult>
}

export interface TaskQueueApi {
  items: Ref<QueuedTask[]>
  /** true = 不自动取下一项（启动默认：有落盘项则 true；空队列 false） */
  paused: Ref<boolean>
  /** true = 暂停来自用户/失败等显式动作，入队不得擅自解除；自动遮罩暂停不算 */
  manualPaused: Ref<boolean>
  /** 入队；满员/空文/写失败返回 false（调用方保留草稿并说清原因） */
  enqueue(input: EnqueueInput): Promise<boolean>
  remove(id: string): Promise<void>
  peek(): QueuedTask | undefined
  /** 取走队首并落盘；没有则 undefined */
  takeNext(): Promise<QueuedTask | undefined>
  /** user=false 用于全屏遮罩等自动暂停：不改变「用户手动暂停」标记 */
  pause(user?: boolean): void
  resume(): void
}

export function createTaskQueue(storage: StorageAdapter, now: () => number = () => Date.now()): TaskQueueApi {
  const items = ref<QueuedTask[]>(parseTaskQueueDoc(storage.get(TASK_QUEUE_DOC_KEY)))
  // 队列里有上次没跑完的项 ⇒ 启动暂停，必须用户点继续；全新空队列则允许本次会话排队即跑
  const paused = ref(items.value.length > 0)
  // 落盘项带来的启动暂停也算「需要用户显式继续」，入队不能把它解除
  const manualPaused = ref(items.value.length > 0)
  const stamp = (): number => Math.floor(now() / 1000)
  let seq = 0
  const save = (): void => storage.set(TASK_QUEUE_DOC_KEY, serializeTaskQueue(items.value))
  const resetPauseIfEmpty = (): void => {
    if (!items.value.length) {
      paused.value = false
      manualPaused.value = false
    }
  }

  const id = (at: number): string => {
    let next = ''
    do {
      next = `q${at.toString(36)}${(seq++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`
    } while (items.value.some((x) => x.id === next))
    return next
  }

  return {
    items,
    paused,
    manualPaused,
    async enqueue(input) {
      const at = stamp()
      const next = enqueueTask(items.value, input, id(at), at)
      if (next === items.value) return false
      items.value = [...next]
      save()
      return true
    },
    async remove(itemId) {
      const next = removeQueuedTask(items.value, itemId)
      if (next === items.value) return
      items.value = [...next]
      resetPauseIfEmpty()
      save()
    },
    peek() {
      return peekQueuedTask(items.value)
    },
    async takeNext() {
      const head = peekQueuedTask(items.value)
      if (!head) return undefined
      items.value = items.value.slice(1)
      resetPauseIfEmpty()
      save()
      return head
    },
    pause(user = true) {
      paused.value = true
      // 空队列的导航/失败/卸载暂停没有「待跑项」可保护，不能把未来的入队也锁死
      if (user && items.value.length > 0) manualPaused.value = true
    },
    resume() {
      paused.value = false
      manualPaused.value = false
    },
  }
}

/** 桌面端 Rust 命令桥（字面 invoke —— `scripts/cmd-surface.mjs` 只认字面）。 */
export const tauriTaskQueueBridge: TaskQueueBridge = {
  enqueue: (input) =>
    invoke<TaskQueueResult>('taskqueue_enqueue', {
      goal: input.goal,
      providerId: input.providerId,
      thinking: input.thinking,
      accept: input.accept ?? null,
    }),
  remove: (id) => invoke<TaskQueueResult>('taskqueue_remove', { id }),
  takeNext: () => invoke<TaskQueueTakeResult>('taskqueue_take_next'),
}

function itemsOf(raw: unknown): QueuedTask[] {
  const list =
    raw && typeof raw === 'object' && 'items' in raw
      ? (raw as { items?: unknown }).items
      : undefined
  return parseTaskQueueDoc(
    JSON.stringify({ schemaVersion: 1, items: Array.isArray(list) ? list : [] }),
  )
}

function itemOf(raw: unknown): QueuedTask | undefined {
  if (!raw) return undefined
  return parseTaskQueueDoc(JSON.stringify({ schemaVersion: 1, items: [raw] }))[0]
}

/** F-42：桌面端实现 —— 写与校验都在 Rust，前端只镜像返回的权威 items。 */
export function createTaskQueueRemote(
  storage: Pick<StorageAdapter, 'get'>,
  bridge: TaskQueueBridge = tauriTaskQueueBridge,
): TaskQueueApi {
  const items = ref<QueuedTask[]>(parseTaskQueueDoc(storage.get(TASK_QUEUE_DOC_KEY)))
  const paused = ref(items.value.length > 0)
  const manualPaused = ref(items.value.length > 0)
  const sync = (raw: unknown): void => {
    items.value = itemsOf(raw)
    if (!items.value.length) {
      paused.value = false
      manualPaused.value = false
    }
  }
  return {
    items,
    paused,
    manualPaused,
    async enqueue(input) {
      try {
        const raw = await bridge.enqueue(input)
        sync(raw)
        return !!raw && typeof raw === 'object' && (raw as TaskQueueResult).accepted === true
      } catch {
        return false
      }
    },
    async remove(id) {
      try {
        sync(await bridge.remove(id))
      } catch {
        // 写失败时保持旧镜像
      }
    },
    peek() {
      return peekQueuedTask(items.value)
    },
    async takeNext() {
      try {
        const raw = await bridge.takeNext()
        if (!raw || typeof raw !== 'object') return undefined
        sync(raw)
        return itemOf((raw as TaskQueueTakeResult).item)
      } catch {
        return undefined
      }
    },
    pause(user = true) {
      paused.value = true
      if (user && items.value.length > 0) manualPaused.value = true
    },
    resume() {
      paused.value = false
      manualPaused.value = false
    },
  }
}
