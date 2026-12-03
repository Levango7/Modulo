/**
 * C10 v1：串行任务队列的存储胶水。
 *
 * 与 useTasks / useMemory 同一形状：构造时读档、变更落盘；清洗/上限在 `taskQueue.ts`。
 * **paused 不落盘**：队列存在不代表允许自动跑 —— 刷新/重启后一律 paused，必须用户点继续。
 */
import { ref, type Ref } from 'vue'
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

export interface TaskQueueApi {
  items: Ref<QueuedTask[]>
  /** true = 不自动取下一项（启动默认 true；用户点「继续队列」才放开） */
  paused: Ref<boolean>
  /** 入队；满员/空文返回 false（调用方保留草稿并说清原因） */
  enqueue(input: EnqueueInput): boolean
  remove(id: string): void
  peek(): QueuedTask | undefined
  /** 取走队首并落盘；没有则 undefined */
  takeNext(): QueuedTask | undefined
  pause(): void
  resume(): void
}

export function createTaskQueue(storage: StorageAdapter, now: () => number = () => Date.now()): TaskQueueApi {
  const items = ref<QueuedTask[]>(parseTaskQueueDoc(storage.get(TASK_QUEUE_DOC_KEY)))
  const paused = ref(true)
  const stamp = (): number => Math.floor(now() / 1000)
  let seq = 0
  const save = (): void => storage.set(TASK_QUEUE_DOC_KEY, serializeTaskQueue(items.value))

  const id = (at: number): string =>
    `q${at.toString(36)}${(seq++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`

  return {
    items,
    paused,
    enqueue(input) {
      const at = stamp()
      const next = enqueueTask(items.value, input, id(at), at)
      if (next === items.value) return false
      items.value = [...next]
      save()
      return true
    },
    remove(itemId) {
      const next = removeQueuedTask(items.value, itemId)
      if (next === items.value) return
      items.value = [...next]
      save()
    },
    peek() {
      return peekQueuedTask(items.value)
    },
    takeNext() {
      const head = peekQueuedTask(items.value)
      if (!head) return undefined
      items.value = items.value.slice(1)
      save()
      return head
    },
    pause() {
      paused.value = true
    },
    resume() {
      paused.value = false
    },
  }
}
