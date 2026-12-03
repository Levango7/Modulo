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
  /** true = 不自动取下一项（启动默认：有落盘项则 true；空队列 false） */
  paused: Ref<boolean>
  /** true = 暂停来自用户/失败等显式动作，入队不得擅自解除；自动遮罩暂停不算 */
  manualPaused: Ref<boolean>
  /** 入队；满员/空文返回 false（调用方保留草稿并说清原因） */
  enqueue(input: EnqueueInput): boolean
  remove(id: string): void
  peek(): QueuedTask | undefined
  /** 取走队首并落盘；没有则 undefined */
  takeNext(): QueuedTask | undefined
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
      if (!items.value.length) {
        paused.value = false
        manualPaused.value = false
      }
      save()
    },
    peek() {
      return peekQueuedTask(items.value)
    },
    takeNext() {
      const head = peekQueuedTask(items.value)
      if (!head) return undefined
      items.value = items.value.slice(1)
      if (!items.value.length) {
        paused.value = false
        manualPaused.value = false
      }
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
