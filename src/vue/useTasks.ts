/**
 * 任务账本的存储胶水（通用 agent 应用转型 C3，2026-11-30）。
 *
 * 与 `useMemory` 同一条纪律：构造时读档、每次变更落盘；清洗 / 限长 / 状态机全在 `tasks.ts`。
 * App 级一份（`provide('tasks')`）：任务页与对话坞读的必须是**同一条**账本 ——
 * 各 new 一份 ref 的症状是「聊天里建了任务、任务页看不见」。
 */
import { ref, type Ref } from 'vue'
import type { StorageAdapter } from './store'
import {
  appendToolTrace,
  attachConversation,
  findTaskByConversation,
  newTask,
  normalizeTasks,
  parseTasksDoc,
  removeTask,
  serializeTasks,
  settleTask,
  startRun,
  TASKS_DOC_KEY,
  type Task,
  type TaskEndStatus,
} from './tasks'
import type { ToolTraceEntry } from './toolTrace'

export interface TasksApi {
  tasks: Ref<Task[]>
  /** 起一条任务（新对话首条消息）；返回刚建的那条（id 由调用方要，UI 要拿它回填会话） */
  start(goal: string): Task
  /** `ai_chat` 返回会话 id 后回填 */
  attachRun(id: string, conversationId: string): void
  /** 结算（只在 running 上生效；重复结算幂等） */
  settle(id: string, status: TaskEndStatus): void
  /** 按会话 id 反查任务（「这条会话属于哪条任务」） */
  findByConversation(conversationId: string): Task | undefined
  /** 同一会话的后续消息：追加一次运行、状态回 running（C3.1，reviewer I-3） */
  reopen(id: string): void
  /**
   * 记一条工具执行记录（C4）：落到这条任务**最近一次运行**的执行链上，并落盘。
   *
   * 找不到任务就**什么都不做**（不新建任务、不落盘）—— 没有任务就没有链可挂。
   */
  recordTrace(id: string, entry: ToolTraceEntry): void
  /** 两步删除的第二下 */
  remove(id: string): void
}

export function createTasks(storage: StorageAdapter, now: () => number = () => Date.now()): TasksApi {
  const stamp = (): number => Math.floor(now() / 1000)
  // 盘上的文档不可信：解析与逐条清洗都在 parseTasksDoc 里（坏条目丢弃，不整份报废）
  let list = parseTasksDoc(storage.get(TASKS_DOC_KEY))
  /**
   * **上次运行留下的 `running` 一律收为「已停止」**（C3）：流只活在内存里，这次启动时
   * 不可能还有一轮在跑 —— 留着它只会让任务页永远显示「运行中」（对用户撒谎）。
   * 只在前端这里收，不改写历史；**带节点归属的（`owner` / `externalRunId`）跳过** ——
   * 那种任务的权威在节点，前端不该替它下结论（reviewer M-13）。
   */
  let stale = false
  for (const t of list) {
    if (t.status !== 'running' || t.owner || t.externalRunId) continue
    list = settleTask(list, t.id, 'cancelled', stamp())
    stale = true
  }
  const tasks = ref<Task[]>(normalizeTasks(list))
  const save = (): void => storage.set(TASKS_DOC_KEY, serializeTasks(tasks.value))
  /** 每次变更后都过一遍「排序 + 封顶」—— 页面读的内存这一份必须与盘上同口径（reviewer M-10） */
  const commit = (next: Task[]): void => {
    tasks.value = normalizeTasks(next)
    save()
  }
  if (stale) save()
  let seq = 0

  return {
    tasks,
    start(goal) {
      const at = stamp()
      // 秒级时间戳 + 自增序 + 随机后缀：同秒内连建两条不会撞，两个实例同秒也不会撞
      const id = `t${at.toString(36)}${(seq++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`
      const t = newTask(goal, id, at)
      commit([t, ...tasks.value])
      return t
    },
    attachRun(id, conversationId) {
      commit(attachConversation(tasks.value, id, conversationId, stamp()))
    },
    settle(id, status) {
      commit(settleTask(tasks.value, id, status, stamp()))
    },
    reopen(id) {
      commit(startRun(tasks.value, id, stamp()))
    },
    recordTrace(id, entry) {
      // 没有目标任务就**不写盘**：一次没有归属的写会把整份文档重写一遍，
      // 而内容一个字节都没变 —— 那是白写，还把「写盘频率」这条纪律弄脏了。
      if (!tasks.value.some((t) => t.id === id)) return
      commit(appendToolTrace(tasks.value, id, entry))
    },
    findByConversation(conversationId) {
      return findTaskByConversation(tasks.value, conversationId)
    },
    remove(id) {
      commit(removeTask(tasks.value, id))
    },
  }
}
