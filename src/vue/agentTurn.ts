/**
 * C11.3：一轮 agent 的**运行循环**（2026-12-05）。
 *
 * C11.1 抽走了执行控制（token / 审批 / 停止），C11.2 抽走了 `ai_chat` 传输层；
 * 这一刀把夹在两者中间的「流事件分发 → 工具执行 → 回灌 → 续跑 → 收尾」搬出 ChatDock。
 * 组件只保留 UI 状态（turns / chips / 焦点 / 滚动）与这些动作的业务回调。
 *
 * **边界**：
 * - 不碰 `ai_chat` wire / 任务账本 schema / 审批语义 / 动作校验；这些仍由原模块决定。
 * - 任务创建 / 结算 / 会话挂接、动作解析（`attachActions`）、工具执行器、工具清单
 *   （本地 + MCP 合并）都由调用方注入 —— 组件仍是这些业务状态的唯一所有者。
 * - 这里只拥有「这一轮的工具清单缓存」与循环计数；没有 UI 引用、没有 DOM。
 */
import type { ComputedRef, Ref } from 'vue'
import * as E from '@levango7/engine'
import {
  applyEvent,
  applyToolEvent,
  buildMessages,
  applyNativeToolProtocol,
  contextReceipt,
  redactTraceError,
  settleToolSteps,
  toolArgsHint,
  toolResultLine,
  type AiEvent,
  type CardChoice,
  type ChatTurn,
  type MountedFile,
  type ToolResult,
  type ToolSourceTag,
  type ToolState,
  type ToolStep,
} from './aiChat'
import {
  artifactOf,
  toolResultText,
  type ActStep,
  type ToolSpecLite,
} from './aiActions'
import type { AgentRunControl } from './agentRun'
import type { AgentStreamApi } from './agentStream'
import type { AiProvider } from './aiSettings'
import type { MemoryEntry } from './aiMemory'
import type { AiSessionsApi } from './useAiSessions'
import type { TasksApi } from './useTasks'
import type { TaskQueueApi } from './useTaskQueue'
import { MCP_TOOL_META, toolEntryOf } from './toolRegistry'
import { buildAgentStatus, oneLine } from './agentStatus'
import { verifyTaskCompletion } from './taskVerify'
import { selfCorrectPrompt, shouldSelfCorrect } from './selfCorrect'
import { toolElapsedMs, type ToolAsk } from './toolExec'
import { historyCharsOf } from './historyPolicy'
import type { TokenUsage } from './tokenBudget'
import type { TraceDecision } from './toolTrace'
import { estimateTokens, fitMessagesToWindow } from './tokenBudget'
import { toolCallKey, toolCallLegacySigKey, toolCallSigKey, TASK_RUN_CHECKPOINT_MAX, checkpointRestoreText } from './tasks'

/** 一轮对话。比 `ChatTurn` 多的是纯内存派生量（不落盘、不进历史）。 */
export type Turn = ChatTurn & {
  actSteps?: ActStep[]
  /** C5：这一轮所属的 task id —— `@@act` 在任务结算后仍能定位计划归属 */
  taskId?: string | null
  /** F-16：这一轮产生提议时所属运行（`run.startedAt`） */
  runStartedAt?: number
  /** 结构化工具事件摊成的时间线状态（P1a） */
  tools?: ToolState
}

/**
 * 组件的业务接口。**只收「组件知道、这里不知道」的东西**：
 * 任务归属 / 动作解析 / 工具执行 / 工具清单 / 滚动与队列都留在 ChatDock。
 */
export interface AgentTurnDeps {
  run: AgentRunControl
  turns: Ref<Turn[]>
  busy: Ref<boolean>
  streamConv: Ref<string | null>
  stoppable: Ref<boolean>
  notice: Ref<string | null>
  conversationId: Ref<string | null>
  providers: ComputedRef<AiProvider[]>
  providerId: Ref<string>
  thinking: Ref<string>
  memoryEntries: Ref<MemoryEntry[]>
  excerptOf: (c: CardChoice) => string
  sessions: Pick<AiSessionsApi, 'activeId' | 'refresh'>
  tasks: TasksApi | null
  taskQueue: TaskQueueApi | null
  agentStream: AgentStreamApi
  /** 本轮 task id 的现读值（由 `beginTask` 立、`settleCurrentTask` 清） */
  currentTaskId(): string | null
  beginTask(goal: string): void
  settleCurrentTask(status: 'done' | 'failed' | 'cancelled', taskId?: string | null): void
  attachTaskConversation(turnTaskId: string | null, convId: string): void
  /**
   * B2b：当前 token 的这一轮实际落在哪个会话。只在 token 仍有效时回调；
   * 旧轮迟到响应不许改写宿主「正在跑的会话」（任务页查看/换会话判定依赖它）。
   */
  noteConversation?(convId: string, token: number): void
  attachActions(idx: number): void
  setToolStepState(idx: number, id: string, step: ActStep): void
  runStep(step: ToolStep, ask: ToolAsk): Promise<ToolResult>
  /** 组件侧合并工具清单（本地 + 已确认 MCP）；同时会更新组件里的路由索引 */
  prepareTools(): Promise<ToolSpecLite[]>
  /** provider 不支持工具时逐字退回的本地清单 */
  fallbackTools(): ToolSpecLite[]
  /** 一轮收尾：组件清掉工具路由索引（与这里的清单缓存在同一生命周期） */
  endTurnTools(): void
  scrollDown(): void
  dispatchQueuedTask(): void | Promise<void>
  missingProvider(): boolean
  /** F-20：用户是否打开了「核验未通过自动补一轮」（默认关；每个任务仍只补一次） */
  autoCorrect(): boolean
  /** S1：工具名 → 来源（内置 / MCP / 未知不标），给时间线徽标用 */
  toolSource(name: string): ToolSourceTag | null
  /** F-34：每收到一条带 usage 的 done 时回调（刷新全局/月度用量统计） */
  usageSeen?(usage: TokenUsage): void
}

export interface AgentTurnApi {
  /**
   * 用户主动发起一轮（手打 `send`，以及「照做」之后的自动续轮）。
   * 引用与附件是调用方在那一刻的快照；续轮复用同一份引用。
   */
  runTurn(
    text: string,
    usedChips: CardChoice[],
    usedFiles: MountedFile[],
    origin?: 'user' | 'auto',
    /** 自动续轮「照做」时带上原任务的 id；没有 currentTaskId 也要能归属/核验 */
    taskId?: string | null,
  ): Promise<void>
}

/** 一轮对话里最多几次工具往返（单源 `net-policy.json` 的 `limits.mcpMaxRounds`） */
const MAX_TOOL_ROUNDS = E.MCP_MAX_ROUNDS

/**
 * Loop v2：轮次用尽后的收尾请求。不是新的工具轮 —— 不带 tools，只让模型把
 * 「做过的 / 还没做的 / 建议下一步」说清楚，然后停手（任务记 failed 以便「继续任务」）。
 */
const WRAP_UP_PROMPT = `工具轮次已达到上限（${MAX_TOOL_ROUNDS} 轮）。不要再调用任何工具。请用简洁的中文向用户总结：① 已经完成并留下的结果 / 产物；② 尚未完成或未验证的事项；③ 建议的下一步。用户可以在任务页点「继续任务」接着做。`

export function createAgentTurn(deps: AgentTurnDeps): AgentTurnApi {
  const {
    run,
    turns,
    busy,
    streamConv,
    stoppable,
    notice,
    conversationId,
    providers,
    providerId,
    thinking,
    memoryEntries,
    excerptOf,
    sessions,
    tasks,
    taskQueue,
    agentStream,
  } = deps

  /**
   * **一轮对话**下发的工具清单。续跑轮复用同一份：如果每轮现算，模型会看到工具在消失
   * （某个服务这次慢了一点），它会以为自己没调好。生命周期钉死在一轮：`runTurn` 清、
   * 这一轮所有收尾路径也清。
   */
  let turnTools: ToolSpecLite[] | null = null
  /**
   * Loop v2 语义级幂等（2026-12-21）：只放「恢复时从上一 run 继承来的 `sig:` 键」。
   * 同一 run 里同名同参数的重复调用（例如连续 context_read{}）照常执行 —— 不能误杀。
   */
  let inheritedSigs: Set<string> = new Set()

  function endTurnTools(): void {
    turnTools = null
    deps.endTurnTools()
  }

  /** 用户轮由 currentTaskId 结算（旧调用形状不变）；自动续轮才显式带原任务 id。 */
  function settleIdArg(taskId: string | null): string | undefined {
    return deps.currentTaskId() ? undefined : (taskId ?? undefined)
  }

  function settleTask(status: 'done' | 'failed' | 'cancelled', taskId: string | null): void {
    const id = settleIdArg(taskId)
    if (id) deps.settleCurrentTask(status, id)
    else deps.settleCurrentTask(status)
  }

  async function runTurn(
    text: string,
    usedChips: CardChoice[],
    usedFiles: MountedFile[],
    origin: 'user' | 'auto' = 'user',
    taskId: string | null = null,
  ): Promise<void> {
    if (!text || busy.value) return
    // 用户又发了话：上一轮的「停止」不再作数（F4c-1 的工具循环读这个标志）
    run.clearAbort()
    endTurnTools()
    await streamTurn(text, usedChips, usedFiles, 1, origin, taskId)
  }

  /**
   * 一轮流式请求本身 —— **不查 `busy`**。
   *
   * `done{reason:'tool'}` 之后「执行工具 → 回灌 → 续跑」要一直占着 `busy`（停止按钮在、
   * 输入框锁），而续跑不能再过一遍 `busy` 闸门 —— 那道闸门拦的是"用户又发了一条"。
   * `round` 由前端交上去（Rust 只回显），循环计数权在客户端。
   */
  async function streamTurn(
    text: string,
    usedChips: CardChoice[],
    usedFiles: MountedFile[],
    round: number,
    origin: 'user' | 'auto' = 'user',
    pinnedTaskId: string | null = null,
    /** Loop v2：轮次用尽后的收尾总结请求 —— 不带工具、强制按 failed 收尾（给「继续任务」留口） */
    wrapUp: boolean = false,
  ): Promise<void> {
    if (deps.missingProvider()) return
    // C3：只有用户真正发话的第一轮才建 / 复用任务（续跑与自动续轮的 text 是机器拼的）
    if (round === 1 && origin === 'user') deps.beginTask(text)
    /** 本轮的 task id：`done` 可能先于 `ai_chat` 响应，那时全局 id 已被结算清空 */
    const turnTaskId = deps.currentTaskId() ?? pinnedTaskId
    /**
     * F-16：这一轮运行坐标。自动续轮没有 `currentTaskId`（结算后清空），但仍属于同一任务
     * 的那次运行 —— 用会话反查任务，把 `startedAt` 固化在 turn 上。
     */
    const turnTask =
      (turnTaskId ? tasks?.tasks.value.find((t) => t.id === turnTaskId) : undefined) ??
      (streamConv.value && tasks ? tasks.findByConversation(streamConv.value) : undefined)
    const turnRunStartedAt = turnTask?.runs[turnTask.runs.length - 1]?.startedAt
    // F-31：用户首轮记下这一轮注入的上下文来源（会话内；自动续轮 / 工具回喂不重复记）
    const sources =
      round === 1 && origin === 'user'
        ? contextReceipt(usedChips, usedFiles, memoryEntries.value, excerptOf)
        : null
    // Loop v2 checkpoint 恢复（2026-12-21）：续任务的新 run 开头把上一 run 还没回灌的工具结果
    // 带进首条 user 文本（只有 round 1 / 用户输入 / 上一 run 有 checkpoint 时）。
    const prevCheckpoint =
      round === 1 && origin === 'user' ? turnTask?.runs[turnTask.runs.length - 2]?.checkpoint : undefined
    // Loop v2 跨 run 幂等（2026-12-21 / F-62）：恢复时把上一 run 的成功幂等键并进新 run —— 同一
    // (round, id) 的重放不再执行第二次；`sig:` 语义键则从**所有更早 run** 收集，不再要求存在
    // checkpoint、也不再只看紧邻上一 run（多轮续任务 / 早先 run 成功过的同名同参调用都能命中）；
    // 同一 run 内的重复同名同参数仍照常执行。
    if (round === 1 && origin === 'user') {
      const priorRuns = turnTask?.runs.slice(0, -1) ?? []
      inheritedSigs = new Set(
        priorRuns.flatMap((r) => r.executedCalls ?? []).filter((k) => k.startsWith('sig:')),
      )
    }
    if (prevCheckpoint && turnTaskId) deps.tasks?.inheritExecuted?.(turnTaskId)
    const firstText = prevCheckpoint ? `${text}\n\n${checkpointRestoreText(prevCheckpoint)}` : text
    turns.value = [
      ...turns.value,
      {
        role: 'user',
        content: firstText,
        status: 'done',
        error: null,
        ...(sources ? { sources } : {}),
      },
      {
        role: 'assistant',
        content: '',
        status: 'streaming',
        error: null,
        usedChips,
        taskId: turnTaskId ?? turnTask?.id ?? null,
        ...(turnRunStartedAt !== undefined ? { runStartedAt: turnRunStartedAt } : {}),
      },
    ]
    busy.value = true
    const token = run.bump()
    // 补跑只许落在**同一个** provider 上：providerId 在间隙里被清空 / 回落到别的
    // provider 时（设置删了原服务），不许静默换模型重发整段历史。
    const providerAtStart = providerId.value
    const idx = turns.value.length - 1
    deps.scrollDown()

    /** Loop v2：同一条流里 `done{tool}` 只交棒一次（重复的 done 事件不能把同一轮工具跑第二遍） */
    let toolHandedOff = false

    /**
     * 流的分发口：气泡状态交给 `applyEvent`、时间线状态交给 `applyToolEvent`。
     * 收尾只认 `done`（`error` 只是通道破了，后面一定跟 `done{error}`）。
     */
    const onStreamEvents = (events: AiEvent[]): void => {
      for (const ev of events) {
        const cur = turns.value[idx]
        // F-55：warning 只落提示条（例如历史写盘失败）——不中止流、不把这一轮标错
        if (ev.t === 'warning') {
          notice.value = ev.message
          continue
        }
        if (ev.t === 'toolStart' || ev.t === 'toolEnd' || ev.t === 'round') {
          turns.value[idx] = { ...cur, tools: applyToolEvent(cur.tools, ev, deps.toolSource) }
          continue
        }
        turns.value[idx] = applyEvent(cur, ev)
        if (ev.t !== 'done') continue
        // F-34：任务级累计 token + 通知宿主刷新全局/月度统计（只认服务端真报的 total）
        if (ev.usage) {
          const tid = turnTaskId ?? pinnedTaskId
          if (tid && ev.usage.totalTokens !== null) {
            deps.tasks?.recordUsage(tid, { totalTokens: ev.usage.totalTokens })
          }
          deps.usageSeen?.(ev.usage)
        }
        const t = turns.value[idx]
        if (ev.reason === 'tool' && t.status !== 'error') {
          if (wrapUp) {
            // 不带 tools 的收尾请求理论上不会有 done{tool}；真出现也不再起工具阶段（防无限套娃）
            notice.value = `工具轮次已用到上限（${MAX_TOOL_ROUNDS} 轮），已停止继续调用工具 —— 到任务页点「继续任务」可接着做`
            finishToolPhase(idx, 'failed', turnTaskId)
            continue
          }
          if (toolHandedOff) continue
          toolHandedOff = true
          // 流结束了、活没干完：交棒给工具阶段；不结 running 行、不清 busy
          deps.attachActions(idx)
          streamConv.value = null
          stoppable.value = true
          void runToolPhase(idx, usedChips, round, token, turnTaskId, pinnedTaskId)
          deps.scrollDown()
          continue
        }
        // 先结行再解析：`settleToolSteps` 是整轮 spread，反过来会吃掉刚解出的动作行
        turns.value[idx] = { ...t, tools: settleToolSteps(t.tools) }
        if (t.status !== 'error') deps.attachActions(idx)
        const aborted = run.aborted
        let failed = t.status === 'error' || ev.reason === 'error'
        // Harness Verify：模型说完成只是「最终答复」；任务这条要按本次运行的
        // 计划/工具证据核验。没通过就结算 failed 并把原因交给用户（可继续任务）。
        //
        // 用户已按停止 / 任务已被别处结算（cancelled）时**不核验**：那不是“模型假完成”，
        // 也不该给已停止的任务写一条 verification=false。
        if (aborted) {
          settleTask('cancelled', turnTaskId)
        } else if (!failed && turnTaskId && deps.tasks) {
          const fresh = deps.tasks.tasks.value.find((x) => x.id === turnTaskId)
          if (fresh && fresh.status === 'running') {
            if (wrapUp) {
              // Loop v2：轮次用尽的收尾总结不算「自然完成」—— 不写核验、按 failed 收尾，
              // 给任务页「继续任务」留口（继续时会新开一次 run）。
              failed = true
              notice.value = `工具轮次已用到上限（${MAX_TOOL_ROUNDS} 轮），已让模型总结现状 —— 做过的都留在账本里；到任务页点「继续任务」或再发一句可以接着做`
            } else {
              const verdict = verifyTaskCompletion(fresh)
              if (!verdict.ok) {
                // F-20：只对「验收缺证据」补一轮；plan_open 不在内（计划层只有用户重新采纳
                // 才会变，补跑必然再次 plan_open）。轮次给补跑留「工具轮 + 最终答复轮」两格。
                const retry =
                  !deps.missingProvider() &&
                  round + 2 <= MAX_TOOL_ROUNDS &&
                  shouldSelfCorrect({ enabled: deps.autoCorrect(), task: fresh, verdict })
                if (retry) {
                  notice.value = `完成前核验未通过，已自动补一轮：${oneLine(verdict.reason ?? '原因未知', 120)}`
                  // 不结算、不清 busy / 会话：下一轮流仍在同一任务 / 同一会话里。
                  // 也**不写 verification**：这还不是终态 —— 补跑被用户停止时，已停止任务
                  // 不该留一条「核验未通过」（与既有停止语义一致）；终态由最后一轮写。
                  endTurnTools()
                  // 从当前 streamTurn 的回调里再进 streamTurn：推到下一轮事件循环，
                  // 避免在旧流的 onmessage 栈里重入同一份 turns / token。
                  setTimeout(() => {
                    // 新一轮已经接管 busy：不要再碰
                    if (!run.isCurrent(token)) return
                    const live = deps.tasks?.tasks.value.find((x) => x.id === turnTaskId)
                    const providerGone =
                      providerId.value !== providerAtStart ||
                      !providers.value.some((p) => p.id === providerAtStart)
                    // 停止 / 任务在间隙被结算或删除 / 模型服务被删或换掉 ⇒ 不起跑。
                    // 这些路径不能再直接 return：旧 done 分支已经 continue，终态清理被跳过，
                    // 直接 return 会把 busy 永久留在 true（reviewer Critical 1）。
                    if (run.aborted || !live || live.status !== 'running' || providerGone) {
                      if (!run.aborted && live && live.status === 'running' && providerGone) {
                        notice.value = '完成前核验未通过：模型服务已变化，不再自动补跑'
                        settleTask('failed', turnTaskId)
                        taskQueue?.pause()
                      }
                      busy.value = false
                      streamConv.value = null
                      stoppable.value = false
                      endTurnTools()
                      void sessions.refresh()
                      return
                    }
                    // 额度在真正起跑前才盖章：被停止 / 删除打断的补跑不吃额度
                    deps.tasks?.markSelfCorrected(live.id)
                    // 轮次接在原轮之后：脚本模型 / 状态栏的「剩余轮次」都按同一序列推进，
                    // 不在旧轮次里假装又从 1 开始。附件沿用首轮，不丢上下文。
                    void streamTurn(selfCorrectPrompt(live, verdict.reason), usedChips, usedFiles, round + 1, 'auto', turnTaskId)
                  }, 0)
                  deps.scrollDown()
                  continue
                }
              }
              // 终态核验记录：补跑分支已在上面 continue，这里写的一定是最后一轮
              deps.tasks.recordVerification(fresh.id, verdict.ok, verdict.reason)
              if (!verdict.ok) {
                failed = true
                notice.value = `完成前核验未通过：${oneLine(verdict.reason ?? '原因未知', 120)}`
              }
            }
          }
        }
        settleTask(failed ? 'failed' : 'done', turnTaskId)
        busy.value = false
        streamConv.value = null
        stoppable.value = false
        endTurnTools()
        void sessions.refresh()
        // 只有正常结束才自动跑下一条；真实失败暂停；用户停止已由 stop() 暂停
        if (aborted) {
          // stop() 已经 pause；这里不再 dispatch，避免停止后又开下一条
        } else if (failed) taskQueue?.pause()
        else void deps.dispatchQueuedTask()
      }
      deps.scrollDown()
    }

    try {
      const provider = providers.value.find((x) => x.id === providerId.value)
      const statusTask =
        deps.tasks?.tasks.value.find((x) => x.id === turnTaskId) ??
        (turnTaskId ? undefined : turnTask)
      const supportsTools = provider?.supportsTools ?? false
      // 收尾总结请求不带 tools；buildMessages 的 toolsEnabled 仍按 supportsTools（省略 @@act 说明）
      const toolsOn = supportsTools && !wrapUp
      const agentStatus = buildAgentStatus({
        task: statusTask,
        round,
        maxRounds: MAX_TOOL_ROUNDS,
        pendingApprovals: run.pendingApprovals(),
      })
      if (toolsOn && !turnTools) {
        turnTools = await deps.prepareTools()
        // 等待期间世界可能已经变了（新对话 / 切会话 / 卸载）：这一趟请求作废
        if (!run.isCurrent(token)) return
      }
      const activeTools = toolsOn ? (turnTools ?? deps.fallbackTools()) : []
      const buildFor = (chars: number): ReturnType<typeof buildMessages> => {
        const built = buildMessages(
          turns.value,
          usedChips,
          excerptOf,
          memoryEntries.value,
          chars,
          agentStatus,
          supportsTools,
        )
        // 2026-12-21 标准工具消息：supportsTools 的续轮把合成的工具 user 消息投成 assistant.tool_calls
        // + role:"tool"；不支持工具的 provider / 普通轮逐字不变。
        return supportsTools ? applyNativeToolProtocol(built, turns.value) : built
      }
      const configuredChars = historyCharsOf(provider)
      let messages = buildFor(configuredChars)
      if (provider?.contextWindow) {
        // 上下文预算 v2：配了窗口才启用 token-aware 裁剪（没配 = 老行为逐字不变）。
        // 二分只改历史字符预算；system / 工具 / 状态栏照旧。最小档仍超 ⇒ 抛错不发请求。
        const fit = fitMessagesToWindow(buildFor, {
          contextWindow: provider.contextWindow,
          maxOutputTokens: provider.maxOutputTokens,
          configuredChars,
          toolTokens: activeTools.length ? estimateTokens(JSON.stringify(activeTools)) : 0,
        })
        messages = fit.messages
        if (fit.over) {
          throw new Error(
            `估算输入 ${fit.promptTokens} tokens 超过可用预算 ${fit.allowedTokens}（上下文窗口 ${provider.contextWindow}，已压到最小历史仍放不下）—— 调大上下文窗口、调小输出上限，或减少引用 / 记忆后重试`,
          )
        }
      }
      // Loop v2：把这一轮请求的轮次号落账（任务页显示「已跑 N 轮」；崩溃后也留得下跑到哪）。
      if (turnTaskId) deps.tasks?.recordRound?.(turnTaskId, round)
      const r = await agentStream.run(
        {
          providerId: providerId.value,
          conversationId: conversationId.value,
          messages,
          thinking: thinking.value,
          attachments: usedFiles.map((f) => ({ name: f.name, content: f.content })),
          ...(toolsOn ? { tools: activeTools } : {}),
          round,
        },
        token,
        run,
        onStreamEvents,
      )
      // Loop v2 checkpoint：这一轮请求已把待回灌工具结果交给模型 —— 中间态消费掉。
      if (turnTaskId) deps.tasks?.clearCheckpoint?.(turnTaskId)
      if (!run.isCurrent(token)) {
        // 迟到响应只跳过 UI 回写，但任务账本仍要挂上这次会话（C3 的「查看会话」）
        deps.attachTaskConversation(turnTaskId, r.conversationId)
        return
      }
      conversationId.value = r.conversationId
      deps.noteConversation?.(r.conversationId, token)
      deps.attachTaskConversation(turnTaskId, r.conversationId)
      if (!r.streamEnded) {
        streamConv.value = r.conversationId
        stoppable.value = true
      }
    } catch (err) {
      if (!run.isCurrent(token)) return
      turns.value[idx] = { ...turns.value[idx], status: 'error', error: String(err) }
      settleTask('failed', turnTaskId)
      busy.value = false
      streamConv.value = null
      stoppable.value = false
      endTurnTools()
      taskQueue?.pause()
    }
  }

  /**
   * 工具执行阶段：顺序执行所有还在 `running` 的步骤 —— 一期**不并行**。
   *
   * 四条不变量：同一 id 只执行一次；失败不终止循环（回灌让模型换做法）；停止立即生效
   * （已写下的不回滚，但不再走下一步）；收尾只有一条路（续跑或清 busy 并说明原因）。
   */
  async function runToolPhase(
    idx: number,
    usedChips: CardChoice[],
    round: number,
    token: number,
    turnTaskId: string | null,
    pinnedTaskId: string | null,
  ): Promise<void> {
    const steps = (turns.value[idx]?.tools?.steps ?? []).filter((s) => s.step === 'running')
    const results: ToolResult[] = []
    const executed = new Set<string>()
    // Loop v2：本运行已成功执行过的 (round, call id) 幂等账 —— 重复事件 / 重放不再执行第二次。
    const taskNow = turnTaskId ? deps.tasks?.tasks.value.find((t) => t.id === turnTaskId) : undefined
    const doneKeys = new Set(taskNow?.runs[taskNow.runs.length - 1]?.executedCalls ?? [])
    // F-18：产物来源的运行坐标要在 await 之前固化（回来时 turns 可能已被整份换掉）
    const runStartedAt = turns.value[idx]?.runStartedAt
    for (const s of steps) {
      if (!run.isCurrent(token) || run.aborted) break
      if (executed.has(s.id)) continue
      executed.add(s.id)
      const callKey = toolCallKey(round, s.id)
      // 语义级幂等（2026-12-21 / F-62）：同名同参数（键序无关）也算「同一个调用」；
      // 旧版 32 位 sig 键（升级前落盘的）也认，避免升级后重复执行一次已成功过的调用。
      const sigKey = toolCallSigKey(s.name, s.args)
      const legacySigKey = toolCallLegacySigKey(s.name, s.args)
      if ((callKey && doneKeys.has(callKey)) || inheritedSigs.has(sigKey) || inheritedSigs.has(legacySigKey)) {
        // 幂等命中：之前已成功执行过 —— 不再调 runStep（没有第二次副作用），
        // 但给模型与时间线一个明确结果，不让这一步悬着。
        const skipped: ToolResult = {
          id: s.id,
          name: s.name,
          ok: true,
          result: '（同一次调用已成功执行过，按幂等跳过，没有再次执行）',
          error: null,
          truncated: false,
        }
        results.push(skipped)
        turns.value[idx] = {
          ...turns.value[idx],
          tools: applyToolEvent(
            turns.value[idx].tools,
            { t: 'toolEnd', id: s.id, ok: true, result: skipped.result, error: null },
            deps.toolSource,
          ),
        }
        continue
      }
      /**
       * C2 / C2.2 审批闸门：写与外部逐次确认。判定与执行都在 `toolExec`；这里只负责
       * 「怎么问」：落 pending、等用户按钮、批准后回 running。拒绝不终止这一批。
       */
      let askedAborted = false
      let askWaitMs = 0
      let askDecision: TraceDecision = 'auto'
      const ask = async (): Promise<boolean> => {
        deps.setToolStepState(idx, s.id, 'pending')
        const waitFrom = Date.now()
        const ok = await run.waitApproval(s.id)
        askWaitMs += Date.now() - waitFrom
        if (!run.isCurrent(token) || run.aborted) {
          askedAborted = true
          return false
        }
        askDecision = ok ? 'allowed' : 'denied'
        if (ok) deps.setToolStepState(idx, s.id, 'running')
        return ok
      }
      const runFrom = Date.now()
      // B2b/security：审批或 MCP 调用在途时用户可能切走；归属必须在 await 前固化，
      // 否则工具名/参数摘要/产物会按「完成时的 activeId」记到另一条会话账本上。
      const runConvId = streamConv.value ?? sessions.activeId.value
      const r = await deps.runStep(s, ask)
      const elapsedMs = toolElapsedMs(runFrom, Date.now(), askWaitMs)
      /**
       * C4（reviewer I-2c）：这一条**已经真的执行了** —— 即使随后发现这一轮被顶掉，
       * 审计也必须落账；等待审批期间被顶掉的（未执行）不记。归因优先本轮 task id。
       */
      if (!askedAborted) {
        const convId = runConvId
        const entry = toolEntryOf(s.name)
        // S1：来源以**实际执行结果**为准；未知路由不填，不再回退成 MCP（那会把
        // 模型捏造的工具名写成「MCP 外部」的假来源）。
        const traceSource = r.source ?? entry?.source
        const trace = {
          name: s.name,
          argsHint: toolArgsHint(s.args) ?? '',
          ok: r.ok,
          ms: elapsedMs,
          ...(traceSource ? { source: traceSource } : {}),
          risk: entry?.risk ?? MCP_TOOL_META.risk,
          approval: entry?.approval ?? MCP_TOOL_META.approval,
          decision: askDecision,
          ...(r.ok || !r.error ? {} : { error: redactTraceError(r.error) }),
          /**
           * F-23 v2：结果摘要给**内置与 MCP 外部**来源的成功工具（含只读）。
           * 无来源的结果不落账；记之前先过与失败原因同一套值级脱敏，落盘清洗层还会再截一次。
           */
          ...(r.ok && (r.source === 'builtin' || r.source === 'mcp') && r.result
            ? { resultHint: redactTraceError(r.result) }
            : {}),
          /** F-27：完整结果正文只给**本机内置**；MCP / 外部来源仍只有摘要。 */
          ...(r.ok && r.source === 'builtin' && r.result
            ? { resultBody: redactTraceError(r.result) }
            : {}),
        }
        if (turnTaskId) tasks?.recordToolForTask(turnTaskId, trace)
        else if (convId) tasks?.recordTool(convId, trace)
        // C7 / F-18 / F-21：原生工具写成功落产物（带来源 meta 与真实目标）
        const artifact = r.ok && r.action ? artifactOf(r.action) : null
        if (artifact && tasks) {
          const meta = {
            via: 'tool' as const,
            tool: s.name,
            ...(runStartedAt !== undefined ? { runStartedAt } : {}),
            ...(r.target ? { target: r.target } : {}),
          }
          if (turnTaskId) tasks.recordArtifact(turnTaskId, artifact, meta)
          else if (convId) {
            const found = tasks.findByConversation(convId)
            if (found) tasks.recordArtifact(found.id, artifact, meta)
          }
        }
      }
      if (!run.isCurrent(token)) break
      if (askedAborted) break
      /**
       * `runStep` 会 `await`（MCP 是几秒的真 IPC）；回来时世界可能变了：
       * ① token 前移（新对话 / 切会话 / 卸载）⇒ 结果丢弃，一步都不再走；
       * ② 用户按停止（token 没变、aborted）⇒ 这一步已经跑完，副作用在，如实记行后停手。
       */
      if (!run.isCurrent(token)) break
      results.push(r)
      const cur = turns.value[idx]
      turns.value[idx] = {
        ...cur,
        tools: applyToolEvent(
          cur.tools,
          {
            t: 'toolEnd',
            id: r.id,
            ok: r.ok,
            result: r.result,
            error: r.error,
          },
          deps.toolSource,
        ),
      }
      if (r.ok && callKey && turnTaskId) {
        doneKeys.add(callKey)
        deps.tasks?.markToolCall?.(turnTaskId, round, s.id)
      }
      if (r.ok && turnTaskId) {
        doneKeys.add(sigKey)
        deps.tasks?.markToolSignature?.(turnTaskId, sigKey)
      }
      if (run.aborted) break
    }

    // 被新对话顶掉：那一轮已经收过尾，这里什么都不许动
    if (!run.isCurrent(token)) return
    if (run.aborted) {
      finishToolPhase(idx, null, turnTaskId)
      return
    }
    if (!results.length) {
      // `done{tool}` 却一条可跑的都没有 ⇒ 工具行已由 ToolEnd 标失败；别空转，任务记失败
      finishToolPhase(idx, 'failed', turnTaskId)
      return
    }
    if (round >= MAX_TOOL_ROUNDS) {
      // Loop v2：不直接掐掉 —— 用一次不带工具的收尾请求让模型总结，再由 done 分支按 failed 收尾。
      notice.value = `工具轮次已用到上限（${MAX_TOOL_ROUNDS} 轮），正在让模型收尾总结…`
      await streamTurn(WRAP_UP_PROMPT, usedChips, [], round + 1, 'auto', pinnedTaskId ?? turnTaskId, true)
      return
    }
    // Loop v2 checkpoint（2026-12-21）：上一轮的 tool 已执行、结果还没回灌 —— 把「下一轮 round +
    // 待回灌的工具结果行」落账；请求受理 / 结算后清除。
    if (turnTaskId) {
      deps.tasks?.saveCheckpoint?.(turnTaskId, {
        round: round + 1,
        pending: results.map(toolResultLine).slice(0, TASK_RUN_CHECKPOINT_MAX),
        at: Date.now(),
      })
    }
    await streamTurn(
      toolResultText(results.map(toolResultLine)),
      usedChips,
      [],
      round + 1,
      'user',
      pinnedTaskId ?? turnTaskId,
    )
  }

  /** 工具阶段收尾（三条「不再续跑」的路共用）：结行、清 busy、刷历史、暂停队列 */
  function finishToolPhase(
    idx: number,
    status: 'failed' | null = null,
    taskId: string | null = null,
  ): void {
    if (status) settleTask(status as 'done'|'failed'|'cancelled', taskId)
    turns.value[idx] = { ...turns.value[idx], tools: settleToolSteps(turns.value[idx].tools) }
    busy.value = false
    streamConv.value = null
    stoppable.value = false
    endTurnTools()
    void sessions.refresh()
    if (status || run.aborted) taskQueue?.pause()
  }

  return { runTurn }
}
