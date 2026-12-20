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
  addRunUsage,
  appendToolTrace,
  appendToolTraceToTask,
  adoptPlan,
  attachConversation,
  findTaskByConversation,
  newTask,
  normalizeTasks,
  parseTasksDoc,
  appendTaskArtifact,
  addTaskCorrection,
  recordVerification,
  removeTask,
  recordRunRound,
  markToolCallExecuted,
  markToolSigExecuted,
  labelLastRun,
  setRunCheckpoint,
  clearRunCheckpoint,
  inheritExecutedCalls,
  serializeTasks,
  setTaskPlan,
  settleStaleTask,
  settleTask,
  startRun,
  TASKS_DOC_KEY,
  declareTaskAcceptance,
  markSelfCorrected,
  updatePlan,
  type Task,
  type TaskRunCheckpoint,
  type TaskAcceptance,
  type TaskEndStatus,
  type TaskStepStatus,
  type ToolTrace,
  type ArtifactMeta,
  type UsageDelta,
} from './tasks'
import type { PlanStep, PlanStepStatus } from './plan'

export interface TasksApi {
  tasks: Ref<Task[]>
  /** 起一条任务（新对话首条消息）；返回刚建的那条（id 由调用方要，UI 要拿它回填会话） */
  start(goal: string, accept?: TaskAcceptance): Task
  /**
   * 调度统一（2026-12-21）：给工作流建一条「还没开跑」的任务壳（runs: []）。
   * 每一步由 `armResume(taskId, null)` → `reopen` 追加一条 run；不留下空跑的假 run。
   */
  startShell(goal: string): Task
  /** `ai_chat` 返回会话 id 后回填 */
  attachRun(id: string, conversationId: string): void
  /** 结算（只在 running 上生效；重复结算幂等） */
  settle(id: string, status: TaskEndStatus): void
  /** 2026-12-08：记一次完成前核验；只写 verification，不改 status */
  recordVerification(id: string, ok: boolean, reason: string | null): void
  /** F-20：给任务盖「已自动纠正一次」章（幂等；只写 true，永不清除） */
  markSelfCorrected(id: string): void
  /** 按会话 id 反查任务（「这条会话属于哪条任务」） */
  findByConversation(conversationId: string): Task | undefined
  /**
   * F-19：给已有任务**补写**验收条件；已有条件时不覆盖（调用方负责提示未生效）。
   */
  declareAcceptance(id: string, accept: TaskAcceptance): void
  /** 同一会话的后续消息：追加一次运行、状态回 running（C3.1，reviewer I-3）；C9 可传 null 覆盖死会话 */
  reopen(id: string, conversationId?: string | null): void
  /** C4：把一步工具轨迹记到「当前会话最近一次运行」（找不到任务/会话就静默跳过） */
  recordTool(conversationId: string, trace: ToolTrace): void
  /** C4：按本轮任务 id 记轨迹 —— `done` 先于会话 id 落库时也不丢（reviewer I-2） */
  recordToolForTask(taskId: string, trace: ToolTrace): void
  /** 用量计量 v1：把一次模型调用的 usage 累加到最近一次运行（找不到任务静默跳过） */
  recordUsage(taskId: string, usage: UsageDelta): void
  /** Loop v2：把本次运行最后一次请求的轮次号记到最近一次 run 上（只增不减；找不到任务跳过） */
  recordRound(taskId: string, round: number): void
  /** Loop v2：把成功执行过的 tool call 幂等键（round + call id）记到最近一次 run（找不到任务跳过） */
  markToolCall(taskId: string, round: number, callId: string): void
  /** Loop v2 语义级幂等：记一条 `sig:` 键（同名同参数）到最近一次 run */
  markToolSignature(taskId: string, key: string): void
  /** 调度统一（2026-12-21）：给最近一次 run 贴标签（workflow「第 N 步 · …」；只展示用） */
  labelRun(taskId: string, label: string): void
  /** Loop v2 checkpoint：记下工具续轮前的中间态（待回灌工具结果）；找不到任务跳过 */
  saveCheckpoint(taskId: string, checkpoint: TaskRunCheckpoint): void
  /** Loop v2 checkpoint：清除最近一次 run 的 checkpoint（请求受理 / 任务结算） */
  clearCheckpoint(taskId: string): void
  /** Loop v2 跨 run 幂等：把上一 run 的 executedCalls 并进最近一次 run（续任务恢复时用） */
  inheritExecuted(taskId: string): void
  /** C5：用一份新计划替换任务计划（空计划 / 任务不存在时静默跳过） */
  setPlan(taskId: string, steps: readonly { title: string; status?: TaskStepStatus }[]): void
  /**
   * F-16：采纳一份动作计划（用户点「照做」的那一刻落盘，**执行之前**）。
   * `runStartedAt` = 提议所属的那次运行；不给就落到最近一次（旧口径）。
   * 找不到任务 / 运行就什么都不做（同 `recordTool` 的口径）。
   */
  adoptPlan(taskId: string, steps: readonly PlanStep[], runStartedAt?: number): void
  /** F-16：把执行结果写回动作计划（逐步状态由同一份执行结果算出来） */
  updatePlan(
    taskId: string,
    statuses: readonly PlanStepStatus[],
    errors?: readonly (string | null)[],
    runStartedAt?: number,
  ): void
  /** C7 / F-18：给任务追加一条产物（kind/label + 可选来源 meta；不复制正文；找不到任务静默跳过） */
  recordArtifact(
    taskId: string,
    artifact: { kind: string; label: string },
    meta?: ArtifactMeta,
  ): void
  /** F-28：给某条产物追加一条更正 / 备注（不改原产物；找不到任务/产物或文本为空时静默跳过）；返回是否写入 */
  addCorrection(taskId: string, artifactId: string, text: string): boolean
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
    list = settleStaleTask(list, t.id, stamp())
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
    start(goal, accept) {
      const at = stamp()
      // 秒级时间戳 + 自增序 + 随机后缀：同秒内连建两条不会撞，两个实例同秒也不会撞
      const id = `t${at.toString(36)}${(seq++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`
      const t = newTask(goal, id, at, accept)
      commit([t, ...tasks.value])
      return t
    },
    startShell(goal) {
      const at = stamp()
      const id = `t${at.toString(36)}${(seq++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`
      // newTask 会给一条 run；任务壳要等第一步 reopen 才有 run，所以把 runs 清空（仍 running）
      const t: Task = { ...newTask(goal, id, at), runs: [] }
      commit([t, ...tasks.value])
      return t
    },
    attachRun(id, conversationId) {
      commit(attachConversation(tasks.value, id, conversationId, stamp()))
    },
    settle(id, status) {
      commit(settleTask(tasks.value, id, status, stamp()))
    },
    recordVerification(id, ok, reason) {
      commit(recordVerification(tasks.value, id, ok, reason, stamp()))
    },
    markSelfCorrected(id) {
      const next = markSelfCorrected(tasks.value, id, stamp())
      // 已盖过 / 找不到任务 ⇒ 同一引用，不空写盘
      if (next !== tasks.value) commit([...next])
    },
    reopen(id, conversationId) {
      commit(startRun(tasks.value, id, stamp(), conversationId))
    },
    declareAcceptance(id, accept) {
      const next = declareTaskAcceptance(tasks.value, id, accept, stamp())
      if (next !== tasks.value) commit([...next])
    },
    recordTool(conversationId, trace) {
      const next = appendToolTrace(tasks.value, conversationId, trace, stamp())
      // 没有对应任务 / run 时 appendToolTrace 返回同一引用 —— 不空写一遍盘
      if (next !== tasks.value) commit([...next])
    },
    recordToolForTask(taskId, trace) {
      const next = appendToolTraceToTask(tasks.value, taskId, trace, stamp())
      if (next !== tasks.value) commit([...next])
    },
    recordUsage(taskId, usage) {
      const next = addRunUsage(tasks.value, taskId, usage, stamp())
      if (next !== tasks.value) commit([...next])
    },
    recordRound(taskId, round) {
      const next = recordRunRound(tasks.value, taskId, round, stamp())
      if (next !== tasks.value) commit([...next])
    },
    markToolCall(taskId, round, callId) {
      const next = markToolCallExecuted(tasks.value, taskId, round, callId, stamp())
      if (next !== tasks.value) commit([...next])
    },
    markToolSignature(taskId, key) {
      const next = markToolSigExecuted(tasks.value, taskId, key, stamp())
      if (next !== tasks.value) commit([...next])
    },
    labelRun(taskId, label) {
      const next = labelLastRun(tasks.value, taskId, label, stamp())
      if (next !== tasks.value) commit([...next])
    },
    saveCheckpoint(taskId, checkpoint) {
      const next = setRunCheckpoint(tasks.value, taskId, checkpoint)
      if (next !== tasks.value) commit([...next])
    },
    clearCheckpoint(taskId) {
      const next = clearRunCheckpoint(tasks.value, taskId)
      if (next !== tasks.value) commit([...next])
    },
    inheritExecuted(taskId) {
      const next = inheritExecutedCalls(tasks.value, taskId)
      if (next !== tasks.value) commit([...next])
    },
    setPlan(taskId, steps) {
      const next = setTaskPlan(tasks.value, taskId, steps, stamp())
      if (next !== tasks.value) commit([...next])
    },
    adoptPlan(taskId, steps, runStartedAt) {
      const next = adoptPlan(tasks.value, taskId, steps, runStartedAt)
      if (next !== tasks.value) commit([...next])
    },
    updatePlan(taskId, statuses, errors, runStartedAt) {
      const next = updatePlan(tasks.value, taskId, statuses, errors ?? [], runStartedAt)
      if (next !== tasks.value) commit([...next])
    },
    recordArtifact(taskId, artifact, meta) {
      const next = appendTaskArtifact(tasks.value, taskId, artifact, stamp(), meta)
      if (next !== tasks.value) commit([...next])
    },
    addCorrection(taskId, artifactId, text) {
      const next = addTaskCorrection(tasks.value, taskId, artifactId, text, stamp())
      if (next === tasks.value) return false
      commit([...next])
      return true
    },
    findByConversation(conversationId) {
      return findTaskByConversation(tasks.value, conversationId)
    },
    remove(id) {
      commit(removeTask(tasks.value, id))
    },
  }
}
