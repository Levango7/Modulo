/**
 * B2a / B2b：App 级前台运行宿主（2026-12-06 / 12-07）。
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
 * - 任务账本 schema、`ai_chat` wire、审批语义不改；**B2b 起页面隐藏不取消在飞轮**：
 *   `detachDock` 只暂停「开始下一条」，不 bump / 不结算 / 不清 turns；显式切会话、
 *   新对话、停止与 App 退出仍按旧语义收口。
 */
import { computed, nextTick, ref, watch, type ComputedRef, type Ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { AiBudgetConfig, AiProvider } from './aiSettings'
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
import { acceptanceText, sameAcceptance, type Task, type TaskAcceptance, type TaskResumeRequest } from './tasks'
import { queueGate, TASK_QUEUE_MAX } from './taskQueue'
import { isDesktop } from './useShell'
import type { ToolAsk } from './toolExec'
import { toolSourceOf } from './toolRegistry'
import {
  budgetBlockedReason,
  budgetState,
  globalBudgetBlockedReason,
  globalBudgetState,
  monthStartSec,
  normalizeUsageStats,
  type GlobalUsageStats,
} from './tokenBudget'

export interface AgentForegroundDeps {
  sessions: AiSessionsApi
  tasks: TasksApi | null
  taskQueue: TaskQueueApi | null
  overlayOpen: Ref<boolean> | null
  providers: () => AiProvider[]
  /** F-20：核验未通过自动补一轮的开关（读盘，实时） */
  autoCorrect: () => boolean
  /** F-34：顶层预算配置（全局 / 本月 / 单任务；读盘函数，随 settingsVersion 重算） */
  budgetConfig?: () => AiBudgetConfig
  /** F-34：读历史聚合用量（App 注入；缺省不查全局/月度预算） */
  usageStats?: (since: number) => Promise<GlobalUsageStats | null>
  memoryEntries: Ref<MemoryEntry[]>
  excerptOf: (c: CardChoice) => string
  actionExec: ActionExecApi
  mcp: McpApi
  mcpExec: McpExecutionApi
  taskResume: Ref<TaskResumeRequest | null> | null
  /** v3：本地月用量台账（App 级同一份；测试 / 老调用方可不传） */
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
  /** F-34：顶层预算配置（响应式；设置页保存后自动更新） */
  budgetConfig: ComputedRef<AiBudgetConfig>
  /** F-34：历史聚合用量（null = 未加载/不可用，预算文案如实说「未加载」） */
  usageStats: Ref<GlobalUsageStats | null>
  /** F-34：刷新历史聚合用量（挂载 / 发送前 / 每轮带 usage 的 done 后） */
  refreshUsageStats(): Promise<void>
  /** UI 的摘录入口与 chips/usage 同源 */
  excerptOf: (c: CardChoice) => string
  /** B2a：复刻旧 ChatDock 的卸载语义；B2b 会换成真正的跨页存活 */
  detachDock(): void
  attachDock(): void
  /** 启停用户轮 / 当前任务；F-19 的 accept 只在新建任务时写入 */
  send(text: string, chips: CardChoice[], files: MountedFile[], accept?: TaskAcceptance): Promise<ForegroundSendResult>
  runTurn(
    text: string,
    chips: CardChoice[],
    files: MountedFile[],
    origin?: 'user' | 'auto',
    /** 自动续轮接回原任务：优先于 currentTaskId（后者在上一轮 done 后已清空） */
    taskId?: string | null,
    accept?: TaskAcceptance,
  ): Promise<void>
  stop(): Promise<void>
  reset(): void
  /** 新对话（含队列暂停与 session.startNew） */
  newConversation(): void
  armResume(taskId: string, conversationId: string | null): void
  resumeArmed(): boolean
  /** UI 的「照做」用它做任务归属记录；写仍由 UI 自己 actionExec.apply */
  currentTaskId(): string | null
  /** B2b：本轮实际所在会话（页面隐藏/任务页查看时用它判断是不是同一条在飞会话） */
  currentConversationId(): string | null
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
  const budgetConfig = computed<AiBudgetConfig>(() => deps.budgetConfig?.() ?? {})
  const usageStats = ref<GlobalUsageStats | null>(null)
  async function refreshUsageStats(): Promise<void> {
    if (!deps.usageStats) return
    try {
      const s = normalizeUsageStats(await deps.usageStats(monthStartSec(Date.now())))
      if (s) usageStats.value = s
    } catch {
      // 统计读不到时保持旧值 / null —— 预算文案如实说「未加载」，不假装是 0
    }
  }
  const providerId = ref('')
  const thinking = ref('off')
  const busy = run.busy
  const streamConv = run.streamConv
  const stoppable = run.stoppable
  const notice = run.notice
  let currentTaskId: string | null = null
  /** B2b：本轮实际所在的会话 id —— 任务页「查看会话」载入同一条时不能把 live 轮取消 */
  let runConversationId: string | null = null
  let turnIndex: ReadonlyMap<string, string> = new Map()
  let resumeTaskId: string | null = null
  let resumeConvId: string | null = null
  /** B2b：页面隐藏 = 只停「开始下一条」，不打断在飞的一轮；挂载由 attachDock 置 false */
  let dockDisposed = true
  /** 每次 dispatch 的归属；旧 continuation 只负责复位自己的闩，不碰新一次调度 */
  let dispatchSeq = 0
  let queueDispatching = false
  let scrollDown: () => void = () => {}

  const cancelRemote = (conversationId: string): Promise<void> =>
    (deps.cancel ?? ((id: string) => invoke('ai_chat_cancel', { conversationId: id })))(conversationId)

  const actionScope = (actTaskId: string | null): ActionScope => ({
    conversationId: streamConv.value ?? deps.sessions.activeId.value,
    taskId: currentTaskId,
    actTaskId,
  })

  /**
   * 复用已有任务时的验收声明：只补空位，绝不覆盖已有条件；条件冲突时明确告知用户
   * 「本次选择未覆盖」，不让下拉选择变成静默丢弃（F-19 审查发现）。
   */
  function adoptAcceptance(task: Task, accept?: TaskAcceptance): void {
    if (!accept || !deps.tasks) return
    if (!task.accept) {
      deps.tasks.declareAcceptance(task.id, accept)
      return
    }
    if (!sameAcceptance(task.accept, accept)) {
      notice.value = `这条任务已声明验收条件：${acceptanceText(task.accept)}；本次选择未覆盖`
    }
  }

  function beginTask(goal: string, accept?: TaskAcceptance): void {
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
        adoptAcceptance(found, accept)
        deps.tasks.reopen(found.id)
        currentTaskId = found.id
      } else {
        currentTaskId = (accept ? deps.tasks.start(goal, accept) : deps.tasks.start(goal)).id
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
        adoptAcceptance(target, accept)
        deps.tasks.reopen(target.id, null)
        currentTaskId = target.id
        return
      }
    }
    currentTaskId = (accept ? deps.tasks.start(goal, accept) : deps.tasks.start(goal)).id
  }

  function attachTaskConversation(turnTaskId: string | null, convId: string): void {
    if (!deps.tasks || !turnTaskId) return
    deps.tasks.attachRun(turnTaskId, convId)
  }

  function settleCurrentTask(
    status: 'done' | 'failed' | 'cancelled',
    taskId: string | null = currentTaskId,
  ): void {
    if (!deps.tasks || !taskId) return
    deps.tasks.settle(taskId, status)
    if (taskId === currentTaskId) currentTaskId = null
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
    // 显式切会话 / 新对话 / App 卸载都会 bump token；页面隐藏不 bump，
    // 这一轮仍属当前轮（工具清单与 skipped 提示都应该保留）。
    if (!run.isCurrent(token)) return local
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
    const seq = ++dispatchSeq
    queueDispatching = true
    try {
      deps.sessions.startNew()
      await nextTick()
      // B2b：这一跳里页面可能已经隐藏 —— 还没取项，留在队列里等用户回来，不丢
      if (dockDisposed) {
        deps.taskQueue.pause()
        return
      }
      // 取到哪一条就执行哪一条：不要用 peek 的旧快照冒充 takeNext 的结果
      const taken = await deps.taskQueue.takeNext()
      if (!taken) return
      const picked = providers.value.find((p) => p.id === taken.providerId)
      if (!picked) {
        // 极小窗口：入队后 provider 被删。放回队列（顺序可能变）并暂停，不静默换家。
        await deps.taskQueue.enqueue({
          goal: taken.goal,
          providerId: taken.providerId,
          thinking: taken.thinking,
          accept: taken.accept,
        })
        deps.taskQueue.pause()
        notice.value = '队列已暂停：这条任务的模型服务不存在了；请在队列条删除后重新发送'
        return
      }
      providerId.value = picked.id
      thinking.value = taken.thinking
      const left = deps.taskQueue.items.value.length
      notice.value = left ? `队列执行中，还有 ${left} 条` : null
      await runTurn(taken.goal, [], [], 'user', null, taken.accept)
    } finally {
      // 旧 continuation 只复位自己那一闩；隐藏时绝不替新坞补调度
      if (seq === dispatchSeq) queueDispatching = false
      if (!dockDisposed) void dispatchQueuedTask()
    }
  }

  /** F-32/F-34：发起新请求前的预算核验（会话 / 全局 / 本月 / 单任务）；通过返回 null */
  async function budgetBlock(taskId: string | null): Promise<string | null> {
    const budgets = budgetConfig.value
    // F-34：全局 / 月度预算按历史落盘 usage 核验（设了预算就先刷新，避免用旧数放行）
    if (budgets.globalTokenBudget !== undefined || budgets.monthlyTokenBudget !== undefined) {
      await refreshUsageStats()
    }
    // F-32：本会话 token 已达上限 → 拒绝发起新请求（含「照做」自动续轮）；保留原任务状态
    const active = providers.value.find((p) => p.id === providerId.value) ?? providers.value[0]
    const blocked = budgetBlockedReason(budgetState(turns.value, active?.tokenBudget ?? null))
    if (blocked) return blocked
    const gBlocked = globalBudgetBlockedReason(
      usageStats.value,
      globalBudgetState(usageStats.value, budgets.globalTokenBudget, budgets.monthlyTokenBudget),
    )
    if (gBlocked) return gBlocked
    // F-34：单任务预算（按任务账本里的累计 token；新任务 / 找不到任务不拦）
    if (budgets.taskTokenBudget !== undefined && deps.tasks) {
      const conv = deps.sessions.activeId.value
      const byConv = conv ? deps.tasks.findByConversation(conv)?.id : undefined
      const tid: string | null = taskId !== null ? taskId : byConv ?? resumeTaskId
      const target = tid ? deps.tasks.tasks.value.find((t) => t.id === tid) : undefined
      const used = target?.usage?.totalTokens ?? 0
      if (used >= budgets.taskTokenBudget) {
        return `本任务 token 已用 ${used} / 上限 ${budgets.taskTokenBudget} —— 请到设置里提高上限，或开始新任务再继续`
      }
    }
    return null
  }

  async function runTurn(
    text: string,
    chips: CardChoice[],
    files: MountedFile[],
    origin: 'user' | 'auto' = 'user',
    taskId: string | null = null,
    accept?: TaskAcceptance,
  ): Promise<void> {
    if (!text || busy.value) return
    const blocked = await budgetBlock(taskId)
    if (blocked) {
      notice.value = blocked
      return
    }
    // 自动续轮接回原任务：把它设为 currentTaskId，stop()/reset() 才能立即结算它，
    // 而不是等流自己发 done（挂死时任务会永远停在 running）。
    if (taskId) currentTaskId = taskId
    // 本轮开始时的会话（新会话为 null，等 ai_chat 返回后由 attach 补）
    runConversationId = deps.sessions.activeId.value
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
      // 续轮不会新建任务；accept 只随用户首轮进入，复用任务时保留原条件
      beginTask: (goal) => beginTask(goal, accept),
      settleCurrentTask,
      attachTaskConversation,
      noteConversation: (convId, token) => {
        if (run.isCurrent(token) && busy.value) runConversationId = convId
      },
      attachActions,
      setToolStepState,
      runStep: (s, ask) => executeToolStep(s, ask),
      prepareTools: () => prepareTurnTools(),
      fallbackTools: () => toolSpecs(),
      endTurnTools,
      scrollDown: () => scrollDown(),
      dispatchQueuedTask,
      missingProvider,
      autoCorrect: () => deps.autoCorrect(),
      // S1：来源按**本轮真实路由索引**判定；未知名回 null（时间线不冒充 MCP）。
      toolSource: (name) => toolSourceOf(name, turnIndex),
      // F-34：每收到带 usage 的 done 就刷新全局/月度统计（预算核验也有兜底刷新）
      usageSeen: () => {
        if (budgetConfig.value.globalTokenBudget !== undefined || budgetConfig.value.monthlyTokenBudget !== undefined) {
          void refreshUsageStats()
        }
      },
    })
    await turn.runTurn(text, chips, files, origin, taskId)
  }

  async function send(
    text: string,
    chips: CardChoice[],
    files: MountedFile[],
    accept?: TaskAcceptance,
  ): Promise<ForegroundSendResult> {
    const goal = text.trim()
    if (!goal) return 'ignored'
    // F-32/F-34：预算拦截在 send 就返回 ignored（调用方保留草稿），含 busy 排队路径与接回任务
    const blocked = await budgetBlock(null)
    if (blocked) {
      notice.value = blocked
      return 'ignored'
    }
    if (busy.value || deps.sessions.loadingConversation.value) {
      if (!busy.value || !stoppable.value || !deps.taskQueue) {
        if (busy.value && deps.taskQueue) notice.value = '这一轮还在准备，稍后再排队'
        return 'ignored'
      }
      if (chips.length || files.length) {
        notice.value = '排队暂不支持引用卡片或附件：等当前任务结束再发'
        return 'ignored'
      }
      if (!(await deps.taskQueue.enqueue({ goal, providerId: providerId.value, thinking: thinking.value, accept }))) {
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
    void runTurn(goal, chips.slice(), files.slice(), 'user', null, accept)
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
    runConversationId = null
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
    // B2b：页面隐藏只收「开始下一条」——在飞的流 / 工具 / 审批继续跑，
    // 任务不结算、turns 不清、token 不前移；回到坞时看的就是同一轮。
    // 只有真有排队项才暂停：空队列时留下一把「手动暂停」的闩没有意义。
    dockDisposed = true
    if ((deps.taskQueue?.items.value.length ?? 0) > 0) deps.taskQueue?.pause()
  }

  function attachDock(): void {
    dockDisposed = false
    // 不 clearAbort：隐藏期间若用户已按停止，工具循环还要看得见 aborted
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
    if (!v) return
    // 任务页「查看会话」可能载入**正在跑的同一条**：保留 live turns，不按磁盘历史覆盖，
    // 更不能把这一轮取消（B2b）。切到别的会话才走下面的作废路径。
    if (busy.value && runConversationId !== null && v.id === runConversationId) return
    turns.value = turnsFromHistory(v.messages)
    // F-64：历史超过 500 条被裁剪时如实提示省略条数（不生成内容摘要）
    notice.value =
      typeof v.trimmed === 'number' && v.trimmed > 0
        ? `更早的 ${v.trimmed} 条消息已因历史上限（每条对话 500 条）被省略（不生成内容摘要）`
        : ''
    settleCurrentTask('cancelled')
    deps.taskQueue?.pause()
    run.bump()
    runConversationId = null
    busy.value = false
    streamConv.value = null
    stoppable.value = false
    turnIndex = new Map()
  })
  watch(deps.sessions.newChatEpoch, () => {
    // 显式新对话：隐藏时同样收口，不能把旧轮写进新会话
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
    budgetConfig,
    usageStats,
    refreshUsageStats,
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
    currentConversationId() {
      return runConversationId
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
      dispatchSeq += 1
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
