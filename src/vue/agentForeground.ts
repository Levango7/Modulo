/**
 * B2a：App 级前台运行宿主（2026-12-06）。
 *
 * 把 ChatDock 里的 `turns` / 执行控制 / `ai_chat` 传输 / `agentTurn` 循环 /
 * 任务账本胶水 / 工具清单与工具执行委托 / 队列调度搬到这里；组件只留输入、气泡
 * 渲染、时间线、`@@act` 的用户点击（「照做 / 算了」仍由 UI 发起）。
 *
 * 硬边界：
 * - 不 import 任何组件、不碰 DOM；滚动由 UI 注册一个可选回调。
 * - `@@act` 的写入口（`actionExec.apply`）仍只由 ChatDock 调用；本宿主只替工具通道
 *   调 `runStep`（审批/校验/执行都在 toolExec）。这保持 B1 的「UI 不持执行器」结构，
 *   同时不把用户点击批量写入搬到后台。
 * - 任务账本 schema、`ai_chat` wire、审批语义不改；B2a 的卸载行为与旧 ChatDock
 *   逐字一致（detachDock = bump + 任务 cancelled + 按条件暂停队列）。
 */
import { computed, nextTick, ref, watch, type Ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { AiProvider } from './aiSettings'
import type { CardChoice, MountedFile, ToolResult, ToolStep } from './aiChat'
import { turnsFromHistory } from './aiChat'
import type { MemoryEntry } from './aiMemory'
import { parseActions, toolSpecs, type ActStep, type ToolSpecLite } from './aiActions'
import type { ActionExecApi, ActionScope } from './actionExec'
import { createAgentRunControl, type AgentRunControl } from './agentRun'
import { createAgentStream, type AgentStreamApi } from './agentStream'
import { createAgentTurn, type Turn } from './agentTurn'
import { mergeToolLists } from './mcpTools'
import type { McpApi } from './useMcp'
import type { McpExecutionApi } from './useMcpExecution'
import type { TasksApi } from './useTasks'
import type { TaskQueueApi } from './useTaskQueue'
import type { AiSessionsApi } from './useAiSessions'
import type { TaskResumeRequest } from './tasks'
import { queueGate, TASK_QUEUE_MAX } from './taskQueue'
import { isDesktop } from './useShell'
import type { ToolAsk } from './toolExec'

export interface AgentForegroundDeps {
  sessions: AiSessionsApi
  tasks: TasksApi | null
  taskQueue: TaskQueueApi | null
  overlayOpen: Ref<boolean> | null
  providers: () => AiProvider[]
  memoryEntries: Ref<MemoryEntry[]>
  excerptOf: (c: CardChoice) => string
  actionExec: ActionExecApi
  mcp: McpApi
  mcpExec: McpExecutionApi
  taskResume: Ref<TaskResumeRequest | null> | null
  /** 停止时取消当前会话；默认真 IPC */
  cancel?: (conversationId: string) => Promise<void>
  /** 测试注入；默认真实传输层 */
  stream?: AgentStreamApi
}

export type ForegroundSendResult = 'started' | 'queued' | 'ignored'

export interface AgentForegroundApi {
  turns: Ref<Turn[]>
  run: AgentRunControl
  busy: Ref<boolean>
  streamConv: Ref<string | null>
  stoppable: Ref<boolean>
  notice: Ref<string | null>
  providers: Ref<AiProvider[]>
  providerId: Ref<string>
  thinking: Ref<string>
  /** UI 的摘录入口与 chips/usage 同源 */
  excerptOf: (c: CardChoice) => string
  /** B2a：复刻旧 ChatDock 的卸载语义；B2b 会换成真正的跨页存活 */
  detachDock(): void
  attachDock(): void
  /** 启停用户轮 / 当前任务 */
  send(text: string, chips: CardChoice[], files: MountedFile[]): Promise<ForegroundSendResult>
  runTurn(text: string, chips: CardChoice[], files: MountedFile[], origin?: 'user' | 'auto'): Promise<void>
  stop(): Promise<void>
  reset(): void
  /** 新对话（含队列暂停与 session.startNew） */
  newConversation(): void
  armResume(taskId: string, conversationId: string | null): void
  resumeArmed(): boolean
  /** UI 的「照做」用它做任务归属记录；写仍由 UI 自己 actionExec.apply */
  currentTaskId(): string | null
  actionScope(actTaskId: string | null): ActionScope
  resolveApproval(id: string, ok: boolean): void
  /** 时间线单步状态（审批前 pending / 批准后 running） */
  setToolStepState(idx: number, id: string, step: ActStep): void
  /** 摘要结束 / 用户「继续队列」：给串行调度一次机会 */
  dispatchQueuedTask(): Promise<void>
  /** 发送前兜底：没有可用服务就写 notice 并返回 true */
  missingProvider(): boolean
  /** UI 注册滚动；卸载后可置 no-op */
  setScrollDown(fn: (() => void) | null): void
  dispose(): void
}

export function createAgentForeground(deps: AgentForegroundDeps): AgentForegroundApi {
  const turns = ref<Turn[]>([])
  const run = createAgentRunControl()
  const agentStream = deps.stream ?? createAgentStream()
  const providers = computed(() => deps.providers())
  const providerId = ref('')
  const thinking = ref('off')
  const busy = run.busy
  const streamConv = run.streamConv
  const stoppable = run.stoppable
  const notice = run.notice
  let currentTaskId: string | null = null
  let turnIndex: ReadonlyMap<string, string> = new Map()
  let resumeTaskId: string | null = null
  let resumeConvId: string | null = null
  /** B2a：初始=未挂载（旧世界没有 ChatDock 就没有这些 watcher）；挂载由 attachDock 置 false */
  let dockDisposed = true
  /**
   * 挂载代（B2a）：detach/attach 都自增。队列 dispatch 的 continuation 只在同一代里
   * 复位标志 / 补下一脚 —— 否则旧一轮在卸载后完成，会把返回后的新坞调度挡住或重入。
   */
  let mountGen = 0
  let queueDispatching = false
  let scrollDown: () => void = () => {}

  const cancelRemote = (conversationId: string): Promise<void> =>
    (deps.cancel ?? ((id: string) => invoke('ai_chat_cancel', { conversationId: id })))(conversationId)

  const actionScope = (actTaskId: string | null): ActionScope => ({
    conversationId: streamConv.value ?? deps.sessions.activeId.value,
    taskId: currentTaskId,
    actTaskId,
  })

  function beginTask(goal: string): void {
    if (!deps.tasks) return
    const conv = deps.sessions.activeId.value
    if (conv) {
      if (resumeTaskId !== null && conv !== resumeConvId) {
        notice.value = '已切换到其他会话，这次不再接回原任务'
      }
      resumeTaskId = null
      resumeConvId = null
      const found = deps.tasks.findByConversation(conv)
      if (found) {
        deps.tasks.reopen(found.id)
        currentTaskId = found.id
      } else {
        currentTaskId = deps.tasks.start(goal).id
      }
      return
    }
    if (resumeTaskId) {
      const target = deps.tasks.tasks.value.find((t) => t.id === resumeTaskId)
      const resumedConv = resumeConvId
      resumeTaskId = null
      resumeConvId = null
      if (target) {
        if (resumedConv !== null) notice.value = '原会话未能打开，将在新会话继续'
        deps.tasks.reopen(target.id, null)
        currentTaskId = target.id
        return
      }
    }
    currentTaskId = deps.tasks.start(goal).id
  }

  function attachTaskConversation(turnTaskId: string | null, convId: string): void {
    if (!deps.tasks || !turnTaskId) return
    deps.tasks.attachRun(turnTaskId, convId)
  }

  function settleCurrentTask(status: 'done' | 'failed' | 'cancelled'): void {
    if (!deps.tasks || !currentTaskId) return
    deps.tasks.settle(currentTaskId, status)
    currentTaskId = null
  }

  function attachActions(idx: number): void {
    const t = turns.value[idx]
    if (!t || t.role !== 'assistant' || !t.content) return
    const r = parseActions(t.content, deps.actionExec.actionCtx())
    if (!r.actions.length && !r.bad.length) return
    turns.value[idx] = {
      ...t,
      content: r.clean,
      actions: r.actions,
      badActions: r.bad,
      actionsState: 'pending',
      ...(r.plan ? { plan: r.plan } : {}),
    }
  }

  function setToolStepState(idx: number, id: string, step: ActStep): void {
    const cur = turns.value[idx]
    if (!cur?.tools) return
    turns.value[idx] = {
      ...cur,
      tools: { ...cur.tools, steps: cur.tools.steps.map((x) => (x.id === id ? { ...x, step } : x)) },
    }
  }

  async function prepareTurnTools(): Promise<ToolSpecLite[]> {
    const local = toolSpecs()
    if (!deps.mcp.gate.value || !isDesktop) return local
    const token = run.token
    const { entries, skipped } = await deps.mcpExec.gather(deps.mcp.servers.value)
    // 卸载 / 新对话 / 切会话都会 bump token；旧组件已销毁，这里不许再写 App 级 ref
    if (dockDisposed || !run.isCurrent(token)) return local
    const merged = mergeToolLists(local, entries)
    turnIndex = merged.index
    // gather 的（某个服务的清单没拉下来）与 merge 的（某条工具没进清单）都是"没拿全"，
    // 同一种话一起说。未确认 / 已停用的服务**不在这里**：那是用户自己摆的状态，界面上写着。
    const why = [...skipped, ...merged.skipped]
    if (why.length) notice.value = skippedNote(why)
    return merged.tools
  }

  function skippedNote(lines: readonly string[]): string {
    const head = lines.slice(0, 3).join('；')
    return lines.length > 3 ? `${head}；等 ${lines.length} 条` : head
  }

  function endTurnTools(): void {
    turnIndex = new Map()
  }

  async function executeToolStep(s: ToolStep, ask: ToolAsk): Promise<ToolResult> {
    return deps.actionExec.runStep(s, ask, { ...actionScope(null), turnIndex })
  }

  function missingProvider(): boolean {
    if (providerId.value) return false
    notice.value = '还没有可用的模型服务：先去「设置 → 实验室」添加一个并点「测试连接」'
    return true
  }

  async function dispatchQueuedTask(): Promise<void> {
    if (dockDisposed || !deps.taskQueue || queueDispatching) return
    const gen = mountGen
    if (deps.overlayOpen?.value) {
      deps.taskQueue.pause(false)
      return
    }
    const gate = queueGate({
      busy: busy.value,
      loadingConversation: deps.sessions.loadingConversation.value,
      paused: deps.taskQueue.paused.value,
      depth: deps.taskQueue.items.value.length,
      resumeArmed: resumeTaskId !== null || (deps.taskResume?.value ?? null) !== null,
    })
    if (gate) {
      if (gate === 'loading' || gate === 'resume_armed') {
        deps.taskQueue.pause()
        notice.value = gate === 'loading' ? '会话载入中：队列已暂停' : '先发送接续任务，再继续队列'
      }
      return
    }
    const item = deps.taskQueue.peek()
    if (!item) return
    const provider = providers.value.find((p) => p.id === item.providerId)
    if (!provider) {
      deps.taskQueue.pause()
      notice.value = '队列已暂停：这条任务的模型服务不存在了；请在队列条删除后重新发送'
      return
    }
    queueDispatching = true
    try {
      deps.taskQueue.takeNext()
      deps.sessions.startNew()
      await nextTick()
      // nextTick 窗口里可能已经卸载 / 重新挂载：这一条不再属于当前坞
      if (dockDisposed || gen !== mountGen) return
      providerId.value = provider.id
      thinking.value = item.thinking
      const left = deps.taskQueue.items.value.length
      notice.value = left ? `队列执行中，还有 ${left} 条` : null
      await runTurn(item.goal, [], [], 'user')
    } finally {
      // 旧代的 continuation 不许复位新坞的闩，也不许替新坞补调度
      if (gen === mountGen) queueDispatching = false
      if (!dockDisposed && gen === mountGen) void dispatchQueuedTask()
    }
  }

  async function runTurn(
    text: string,
    chips: CardChoice[],
    files: MountedFile[],
    origin: 'user' | 'auto' = 'user',
  ): Promise<void> {
    if (!text || busy.value) return
    const turn = createAgentTurn({
      run,
      turns,
      busy,
      streamConv,
      stoppable,
      notice,
      conversationId: deps.sessions.activeId,
      providers,
      providerId,
      thinking,
      memoryEntries: deps.memoryEntries,
      excerptOf: deps.excerptOf,
      sessions: deps.sessions,
      tasks: deps.tasks,
      taskQueue: deps.taskQueue,
      agentStream,
      currentTaskId: () => currentTaskId,
      beginTask,
      settleCurrentTask,
      attachTaskConversation,
      attachActions,
      setToolStepState,
      runStep: (s, ask) => executeToolStep(s, ask),
      prepareTools: () => prepareTurnTools(),
      fallbackTools: () => toolSpecs(),
      endTurnTools,
      scrollDown: () => scrollDown(),
      dispatchQueuedTask,
      missingProvider,
    })
    await turn.runTurn(text, chips, files, origin)
  }

  async function send(text: string, chips: CardChoice[], files: MountedFile[]): Promise<ForegroundSendResult> {
    const goal = text.trim()
    if (!goal) return 'ignored'
    if (busy.value || deps.sessions.loadingConversation.value) {
      if (!busy.value || !stoppable.value || !deps.taskQueue) {
        if (busy.value && deps.taskQueue) notice.value = '这一轮还在准备，稍后再排队'
        return 'ignored'
      }
      if (chips.length || files.length) {
        notice.value = '排队暂不支持引用卡片或附件：等当前任务结束再发'
        return 'ignored'
      }
      if (!deps.taskQueue.enqueue({ goal, providerId: providerId.value, thinking: thinking.value })) {
        notice.value = `队列已满（最多 ${TASK_QUEUE_MAX} 条）：等前面跑完再排`
        return 'ignored'
      }
      if (!deps.taskQueue.manualPaused.value) deps.taskQueue.resume()
      notice.value = deps.taskQueue.paused.value
        ? `已排队：第 ${deps.taskQueue.items.value.length} 位（队列暂停中，点「继续队列」执行）`
        : `已排队：第 ${deps.taskQueue.items.value.length} 位`
      return 'queued'
    }
    notice.value = ''
    // 启动即返回：调用方要马上清草稿/候选；runTurn 在后台跑（与旧 send 的时序一致）
    void runTurn(goal, chips.slice(), files.slice(), 'user')
    return 'started'
  }

  async function stop(): Promise<void> {
    deps.taskQueue?.pause()
    run.abort()
    run.flushApprovals()
    settleCurrentTask('cancelled')
    const id = streamConv.value
    if (!id) return
    const token = run.token
    try {
      await cancelRemote(id)
    } catch (err) {
      if (run.isCurrent(token)) notice.value = String(err)
    }
  }

  function reset(): void {
    if (busy.value) void stop()
    run.bump()
    currentTaskId = null
    resumeTaskId = null
    resumeConvId = null
    turns.value = []
    streamConv.value = null
    busy.value = false
    stoppable.value = false
    notice.value = ''
    turnIndex = new Map()
  }

  function newConversation(): void {
    deps.taskQueue?.pause()
    reset()
    deps.sessions.startNew()
  }

  function detachDock(): void {
    // B2a：与旧 ChatDock 的 onBeforeUnmount 逐字一致 —— 这一轮对前端作废，
    // 但**不取消远端**；B2b 才改成跨页存活。
    dockDisposed = true
    mountGen += 1
    queueDispatching = false
    run.bump()
    settleCurrentTask('cancelled')
    if (busy.value || streamConv.value || (deps.taskQueue?.items.value.length ?? 0) > 0) {
      deps.taskQueue?.pause()
    }
    turns.value = []
    streamConv.value = null
    busy.value = false
    stoppable.value = false
    notice.value = null
    // 旧行为：新挂载的 ChatDock 是新的 ref('')/ref('off')；B2a 复刻
    providerId.value = ''
    thinking.value = 'off'
    resumeTaskId = null
    resumeConvId = null
    turnIndex = new Map()
  }

  function attachDock(): void {
    dockDisposed = false
    mountGen += 1
    // 旧组件挂载时是一个全新的 run 控制：上一段的「用户按过停止」不再作数
    run.clearAbort()
    if (!providerId.value) providerId.value = providers.value[0]?.id ?? ''
    // 旧 ChatDock 的 overlay watch 是 immediate：挂载那一刻若遮罩已开，队列当场暂停
    if (deps.overlayOpen?.value) deps.taskQueue?.pause(false)
  }

  // provider 回落 / 队列调度 / 遮罩暂停 / 新对话 epoch 收口
  watch(
    providers,
    (list) => {
      if (!list.some((p) => p.id === providerId.value)) providerId.value = list[0]?.id ?? ''
    },
    { immediate: true },
  )
  watch(
    () => deps.overlayOpen?.value ?? false,
    (v) => {
      if (dockDisposed) return
      if (v) deps.taskQueue?.pause(false)
    },
    { immediate: true },
  )
  watch(deps.sessions.lastLoaded, (v) => {
    if (!v || dockDisposed) return
    turns.value = turnsFromHistory(v.messages)
    settleCurrentTask('cancelled')
    deps.taskQueue?.pause()
    run.bump()
    busy.value = false
    streamConv.value = null
    stoppable.value = false
    turnIndex = new Map()
  })
  watch(deps.sessions.newChatEpoch, () => {
    if (dockDisposed) return
    reset()
  })

  return {
    turns,
    run,
    busy,
    streamConv,
    stoppable,
    notice,
    providers,
    providerId,
    thinking,
    excerptOf: deps.excerptOf,
    detachDock,
    attachDock,
    send,
    runTurn,
    stop,
    reset,
    newConversation,
    armResume(taskId, conversationId) {
      resumeTaskId = taskId
      resumeConvId = conversationId
    },
    resumeArmed() {
      return resumeTaskId !== null || (deps.taskResume?.value ?? null) !== null
    },
    currentTaskId() {
      return currentTaskId
    },
    actionScope,
    resolveApproval(id, ok) {
      run.resolveApproval(id, ok)
    },
    setToolStepState,
    dispatchQueuedTask,
    missingProvider,
    setScrollDown(fn) {
      scrollDown = fn ?? (() => {})
    },
    dispose() {
      dockDisposed = true
      mountGen += 1
      queueDispatching = false
      run.bump()
      run.flushApprovals()
      settleCurrentTask('cancelled')
      // 与 detach 同一条件：冷启动瞬态卸载不留「用户手动暂停」的闩
      if (busy.value || streamConv.value || (deps.taskQueue?.items.value.length ?? 0) > 0) {
        deps.taskQueue?.pause()
      }
    },
  }
}
