<script setup lang="ts">
/**
 * 底部 AI 对话坞。两种形态同一个组件：
 * - **浮坞**（`view === 'workbench'`）：常驻页面正下方的一条输入条，聚焦或 `Ctrl+J`
 *   展开成浮在画布之上的面板，`Esc` 收起（F-12 二期）。
 * - **主轴**（`view === 'chat'`，`:full="true"`）：对话就是这一屏的主体，面板撑满内容列，
 *   右侧另有一块 `ArtifactPanel` 放版面（F-15 P0）。收起条与 Esc 在 full 下没有意义
 *   （左栏永远能切走），所以 App 传 `:expanded="true"` 并忽略 update 事件。
 *
 * 四条纪律：
 * 1. **判定全在 `aiChat.ts` / `aiActions.ts`**：流式三态、`@` 解析、引用块预算、历史气泡
 *    过滤、提议状态随时间线的映射；B2a 起 `ai_chat` 传输与运行循环在 `agentForeground`，
 *    这里只做摘要 invoke / 焦点 / 滚动 / 渲染这些"必须活在组件里"的事。
 * 2. **不探测、不预加载**：provider 列表读的是启动时 hydrate 的 `ai-settings.v1` 镜像；
 *    发一条消息 = 一次 `ai_chat`。没配就当场提示并把入口指到「设置 → 实验室」。
 * 3. **历史由 Rust 单点落盘**：本组件只在流结束时刷新列表，不自己存一份。
 * 4. **附件不落历史**：文件正文只随这一轮请求发出去，历史里只留问答本身。
 *
 * 拆件（F-15 P0 §三.2）：时间线 / composer / 空态各自成组件（`ChatTimeline` /
 * `ChatComposer` / `ChatEmpty`）。B2a 起**运行态**（turns / `ai_chat` 传输 / agentTurn 循环 /
 * 任务账本胶水 / 工具委托 / 队列调度）已搬进 App 级 `agentForeground`；这一层只留
 * UI 状态机 —— 草稿 / 引用 / 附件、输入与 `@`、滚动、渲染、「照做·算了」与摘要入口。
 * `@@act` 的用户点击仍由这里发起并直调 `actionExec.apply`（B1 安全边界）。
 */
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import * as E from '@levango7/engine'
import type { Turn } from '../agentTurn'
import type { AiSessionsApi } from '../useAiSessions'
import type { CommandBus } from '../commandBus'
import type { LayoutStore } from '../store'
import {
  ATTACH_MAX_BYTES,
  addFiles,
  attachmentLine,
  compactHistory,
  contextBlock,
  contextUsage,
  cardChoices,
  filesSummary,
  filterChoices,
  mentionQuery,
  permNote,
  redactTraceError,
  stripMention,
  summaryText,
  toolArgsHint,
  toolRows,
  type CardChoice,
  type MountedFile,
  type PickedText,
} from '../aiChat'
import { docChoices } from '../knowledge'
import { skillChoices } from '../skills'
import type { KnowledgeApi } from '../useKnowledge'
import type { SkillsApi } from '../useSkills'
import {
  actionLabel,
  actionResultLines,
  actionResultText,
  actionsNote,
  actStepStatuses,
  artifactOf,
  isActionResult,
  proposalLabels,
  runActions,
  timelineRows,
  type AiAction,
  type ApplyOutcome,
} from '../aiActions'
import ChatTimeline from './ChatTimeline.vue'
import { toolElapsedMs } from '../toolExec'
import { toolEntryOfAction } from '../toolRegistry'
import type { TasksApi } from '../useTasks'
import type { ArtifactTarget, TaskAcceptance, TaskResumeRequest, ToolTrace } from '../tasks'
import {
  planStatusOf,
  planStepDraft,
  planStepsFromDrafts,
  type PlanStep,
  type PlanStepDraft,
} from '../plan'
import type { TaskQueueApi } from '../useTaskQueue'
import type { AgentRuntimeApi } from '../agentRuntime'
import type { ActionExecApi } from '../actionExec'
import type { AgentForegroundApi } from '../agentForeground'
import AgentLanePanel from './AgentLanePanel.vue'
import { historyCharsOf, historyMaxFor, historyNoteText } from '../historyPolicy'
import { providerPrice } from '../aiSettings'
import {
  budgetBlockedReason,
  budgetState,
  globalBudgetBlockedReason,
  globalBudgetNote,
  globalBudgetState,
  tokenNoteText,
  usageCost,
} from '../tokenBudget'
import ChatComposer from './ChatComposer.vue'
import ChatEmpty from './ChatEmpty.vue'

const props = defineProps<{ expanded: boolean; full?: boolean }>()
const emit = defineEmits<{ (e: 'update:expanded', v: boolean): void }>()

const store = inject<LayoutStore>('store')!
const commandBus = inject<CommandBus>('commandBus')!
const sessions = inject<AiSessionsApi>('aiSessions')!
const knowledge = inject<KnowledgeApi>('knowledge')!
const skills = inject<SkillsApi>('skills')!
/** B2a：台前运行宿主（App 级）；坞只读它的状态、调它的动作 */
const foreground = inject<AgentForegroundApi>('agentForeground')!
/** F-31：上下文来源回执里的 chip 点击 → 复用 F-21/F-22 的深链窄口（App 提供） */
const artifactTarget = inject<{
  has: (t: ArtifactTarget) => boolean
  open: (t: ArtifactTarget) => boolean
} | null>('artifactTarget', null)

type SourceKind = 'card' | 'knowledge' | 'skill'
const SOURCE_KIND_LABEL: Record<SourceKind, string> = { card: '卡片', knowledge: '资料', skill: '技能' }
function sourceKindOf(c: CardChoice): SourceKind {
  if (c.module === 'knowledge') return 'knowledge'
  if (c.module === 'skills') return 'skill'
  return 'card'
}
function sourceLabel(c: CardChoice): string {
  return `${SOURCE_KIND_LABEL[sourceKindOf(c)]}《${c.label}》`
}
function openSource(c: CardChoice): void {
  artifactTarget?.open({ kind: sourceKindOf(c), id: c.id })
}

/**
 * C11.3：一轮对话的类型随运行循环搬到 `agentTurn.ts`（`Turn`）。
 * `actSteps` 来自「照做」的 `RunResult`，`tools` 来自流里的 `toolStart/toolEnd`，两份不合并。
 */

const draft = ref('')
/** F-19：本次发送声明的最低完成证据；发送成功后回默认，避免误带到下一条任务 */
const acceptKind = ref('none')
const turns = foreground.turns
const run = foreground.run
const streamConv = foreground.streamConv
const busy = foreground.busy
const stoppable = foreground.stoppable
const notice = foreground.notice
const providers = foreground.providers
const providerId = foreground.providerId
const thinking = foreground.thinking
const budgetConfig = foreground.budgetConfig
const usageStats = foreground.usageStats
const excerptOf = foreground.excerptOf

/** 作废旧的这一轮：token 前移 + 清挂起的审批（顺序不能反 —— 先清再前移也行，但不许只前移） */
const bumpToken = (): number => run.bump()

/** 时间线上的「允许 / 拒绝」按钮走这里（`ChatTimeline` 的 `tool-allow` / `tool-deny`） */
function resolveToolApproval(id: string, ok: boolean): void {
  foreground.resolveApproval(id, ok)
}

/**
 * 任务账本（C3）/ 串行队列（C10）/ 只读旁路（C11.4a）/ 执行服务（B1）都是 App 级单例。
 * B2a 起任务的创建与结算随运行循环进 `agentForeground`；坞只读任务页要用的列表，
 * 以及在「照做」时把本轮 task id 交给执行服务做归属。
 */
const tasks = inject<TasksApi | null>('tasks', null)
/** C10：串行任务队列（App 一份） */
const taskQueue = inject<TaskQueueApi | null>('taskQueue', null)
/** C11.4a：App 级只读旁路宿主（切页卸载本组件后 lane 仍活） */
const agentRuntime = inject<AgentRuntimeApi | null>('agentRuntime', null)
/** B1：动作执行服务（App 级；唯一写入口 + 工具路由装配，组件不再持执行器） */
const actionExec = inject<ActionExecApi>('actionExec')!

const chips = ref<CardChoice[]>([])
const picker = ref<CardChoice[]>([])
const pickerIndex = ref(0)
/** 附件属于**这次对话**：新对话 / 切会话就清空（文件正文不进历史） */
const files = ref<MountedFile[]>([])

const miniEl = ref<HTMLInputElement | null>(null)
const composerRef = ref<InstanceType<typeof ChatComposer> | null>(null)
const threadEl = ref<HTMLElement | null>(null)

/**
 * C9：任务页「继续任务」带回的目标。**只填输入框、不自动发送** —— 发出去要花用户的钱、
 * 也替用户把话说了（与空态引子 `pickIdea` 同一条纪律）。
 *
 * 取走即清空：草稿只该生效一次；否则下次开坞又冒出来，用户还得手动删。
 * `immediate` 覆盖「交接先写好、坞后挂载」；TaskPanel 也可能在挂载后才写，watch 同样收得到。
 */
const taskResume = inject<Ref<TaskResumeRequest | null> | null>('taskResume', null)
/** 交接原文：新对话时只在草稿仍是这段原文的情况下清掉（不误删用户改过的字） */
let resumeText = ''
watch(
  () => taskResume?.value ?? null,
  (v) => {
    if (!v || !props.full) return
    if (taskResume) taskResume.value = null
    // 用户已在输入框里写东西：不覆盖他的字，但「接续 A」的意图仍要 arm —— 发送时
    // 由会话归属决定（M-2 的既有取舍：改写草稿仍算接续）。
    const keep = draft.value.trim() !== ''
    if (!keep) draft.value = v.text
    foreground.armResume(v.taskId, v.conversationId)
    resumeText = v.text
    if (keep) return
    expand()
    void nextTick(() => composerRef.value?.focus())
  },
  { immediate: true },
)
/**
 * C9：会话栏的「新对话」只调 `sessions.startNew()`，拿不到坞的局部变量 ——
 * 用共享 epoch 作信号，保证两个入口都能把一次性交接清掉（reviewer I-①）。
 */
watch(sessions.newChatEpoch, () => {
  // 与坞头部「新对话」同一套重置：作废在途流 / 结算旧任务 / 清气泡与指针。
  // 不在 watcher 里再调 startNew（会递归 epoch）。
  resetConversationState()
})

/** provider 列表在宿主里每次发送时现读；这里只做模型名兜底 */
const providerModel = computed<string>(() => {
  const p = providers.value.find((x) => x.id === providerId.value) ?? providers.value[0]
  /* model 与 id 都可能为空（用户新建了服务但没填模型名）——兜到一句人话，界面不出现空白控件 */
  return p?.model || p?.id || '未配置模型'
})

const chipsDocs = computed(() => chips.value.filter((c) => c.module === 'knowledge').length)
const chipsSkills = computed(() => chips.value.filter((c) => c.module === 'skills').length)
const usage = computed(() => contextUsage(chips.value, excerptOf))
/** C11.4a：已有一条只读旁路在跑时，入口禁用（runtime 仍会二次校验） */
const laneRunning = computed(
  () => (agentRuntime?.lanes.value ?? []).some((l) => l.status.value === 'running'),
)
/** C12：当前 provider 的历史预算（未设置 = 8000；越大保留的最近轮数越多） */
const currentProvider = computed(() => providers.value.find((p) => p.id === providerId.value))
const historyBudget = computed(() => historyCharsOf(currentProvider.value))
/** C8 / C12：较早历史被自动压缩时的提示（与 agentTurn 的 buildMessages 同源） */
const historyNote = computed(() => {
  const budget = historyBudget.value
  const compacted = compactHistory(turns.value, budget, historyMaxFor(budget))
  return historyNoteText(compacted.compressed)
})
const permLine = computed(() =>
  permNote(chips.value.length - chipsDocs.value - chipsSkills.value, chipsDocs.value, chipsSkills.value),
)
const filesNote = computed(() => filesSummary(files.value))
/** F-32：当前 provider 的单会话 token 上限 + 本会话已用（只认服务端返回的 usage） */
const tokenBudget = computed(
  () => (providers.value.find((p) => p.id === providerId.value) ?? providers.value[0])?.tokenBudget ?? null,
)
const budget = computed(() => budgetState(turns.value, tokenBudget.value))
const tokenNote = computed(() => tokenNoteText(budget.value))
/** F-34：全局 / 月度预算（按历史落盘 usage 聚合；未加载时如实提示，不假装 0） */
const globalBudget = computed(() =>
  globalBudgetState(usageStats.value, budgetConfig.value.globalTokenBudget, budgetConfig.value.monthlyTokenBudget),
)
const globalNote = computed(() => globalBudgetNote(usageStats.value, globalBudget.value))
const globalBlocked = computed(() => globalBudgetBlockedReason(usageStats.value, globalBudget.value))
const globalOver = computed(() => globalBudget.value.globalOver || globalBudget.value.monthlyOver)
/** F-34：当前 provider 的单价配置 → 本会话估算费用（不做汇率换算；实际以服务商账单为准） */
const costNote = computed(() => {
  const price = providerPrice(currentProvider.value)
  const c = price ? usageCost(turns.value, price) : null
  if (!price || !c) return null
  const sym = price.currency === 'CNY' ? '¥' : '$'
  const amount = c.cost === 0 ? '0' : c.cost < 0.01 ? c.cost.toFixed(4) : c.cost.toFixed(2)
  const unknown = c.unknownTurns > 0 ? `（${c.unknownTurns} 轮缺 prompt/completion）` : ''
  return `估算 ${sym}${amount}（${c.turns} 轮，按配置单价）${unknown}`
})
/** F-34：单任务预算预检（当前会话已绑定任务的累计用量；接回任务由宿主 runTurn 兜底） */
function taskBudgetBlocked(): string | null {
  const limit = budgetConfig.value.taskTokenBudget
  if (limit === undefined) return null
  const conv = sessions.activeId.value
  const target = conv ? tasks?.findByConversation(conv) : undefined
  const used = target?.usage?.totalTokens ?? 0
  if (used >= limit) {
    return `本任务 token 已用 ${used} / 上限 ${limit} —— 请到设置里提高上限，或开始新任务再继续`
  }
  return null
}
watch(
  budgetConfig,
  (b) => {
    if (b.globalTokenBudget !== undefined || b.monthlyTokenBudget !== undefined) {
      void foreground.refreshUsageStats()
    }
  },
  { immediate: true },
)

/** `@` 能引用的东西：资料 / 技能在前、版面卡片在后（三者同一形状，选择/删除/预算一条路） */
const choices = computed(() => [
  ...docChoices(knowledge.docs.value),
  ...skillChoices(skills.skills.value),
  ...cardChoices(store.doc.value.items, (m) => E.findModule(store.reg, m)?.title ?? m),
])

function expand(): void {
  if (!props.expanded) emit('update:expanded', true)
}
function collapse(): void {
  picker.value = []
  emit('update:expanded', false)
}
watch(
  () => props.expanded,
  (v) => {
    if (v) return void nextTick(() => composerRef.value?.focus())
    picker.value = []
    miniEl.value?.blur()
  },
)
/** 栏里点了一条会话 ⇒ 气泡由宿主换；这里只清这次会话的输入态并展开 */
watch(sessions.lastLoaded, (v) => {
  if (!v) return
  chips.value = []
  files.value = []
  expand()
  scrollDown()
})

/** 新内容一来就贴底：流式时用户看的永远是最后一行 */
function scrollDown(): void {
  void nextTick(() => {
    if (threadEl.value) threadEl.value.scrollTop = threadEl.value.scrollHeight
  })
}

function onInput(e: Event): void {
  const el = e.target as HTMLTextAreaElement
  draft.value = el.value
  const hit = mentionQuery(draft.value, el.selectionStart ?? draft.value.length)
  if (!hit) {
    picker.value = []
    return
  }
  pickerIndex.value = 0
  picker.value = filterChoices(choices.value, hit.query)
}

function choose(c: CardChoice): void {
  const caret = composerRef.value?.caret() ?? draft.value.length
  const hit = mentionQuery(draft.value, caret)
  if (hit) {
    const next = stripMention(draft.value, hit.start, caret)
    draft.value = next.text
    void nextTick(() => composerRef.value?.setCaret(next.caret))
  }
  if (!chips.value.some((x) => x.id === c.id)) chips.value = [...chips.value, c]
  picker.value = []
}

function removeChip(id: string): void {
  chips.value = chips.value.filter((c) => c.id !== id)
}

/**
 * 读选中的文件 → 交给 `addFiles` 合并。**读之前**先按体积拦一道（20MB 日志读进内存
 * 只为取前 8000 字不值当）。拒收理由逐条进 notice，成功挂上的不吭声 —— file chip 就是回执。
 */
async function onFilesPicked(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const picked = Array.from(input.files ?? [])
  input.value = ''
  const read: PickedText[] = []
  const rejected: string[] = []
  for (const f of picked) {
    if (f.size > ATTACH_MAX_BYTES) {
      rejected.push(`${f.name} 超过 ${Math.round(ATTACH_MAX_BYTES / 1000)}KB，先别带`)
      continue
    }
    try {
      read.push({ name: f.name, text: await f.text() })
    } catch {
      rejected.push(`${f.name} 读不出来（可能不是文本文件）`)
    }
  }
  const merged = addFiles(files.value, read)
  files.value = merged.files
  const why = [...rejected, ...merged.rejected]
  notice.value = why.length ? why.join('；') : null
}

function removeFile(name: string): void {
  files.value = files.value.filter((f) => f.name !== name)
}

/**
 * textarea 里的键：候选开着时方向键/回车/退出归候选；`Enter` 发送、`Shift+Enter` 换行。
 * 候选那支要 `stopPropagation` —— 否则 Esc 会同时被应用层级联看到，坞整个收起。
 */
function onKey(e: KeyboardEvent): void {
  if (picker.value.length) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      pickerIndex.value = (pickerIndex.value + 1) % picker.value.length
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      pickerIndex.value = (pickerIndex.value - 1 + picker.value.length) % picker.value.length
      return
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      e.stopPropagation()
      choose(picker.value[pickerIndex.value])
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      picker.value = []
      return
    }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void send()
  }
}

function openSettings(): void {
  commandBus.dispatch('app.settings')
}

/** C11.4a：把当前草稿 + 引用冻结成只读旁路（不建任务、不进队列、仅带 context_read） */
function startReadOnlyLane(): void {
  const prompt = draft.value.trim()
  if (!prompt || !agentRuntime) return
  const r = agentRuntime.startReadOnly({
    prompt,
    providerId: providerId.value,
    thinking: thinking.value,
    contextBlock: contextBlock(chips.value, excerptOf),
  })
  if (!r.ok) {
    notice.value = r.reason
    return
  }
  draft.value = ''
  picker.value = []
  notice.value = '已开只读旁路（仅带 context_read 一张只读工具、不改版面）；切页后回来仍能看到结果'
}

function stopReadOnlyLane(id: string): void {
  void agentRuntime?.stopLane(id)
}

function dismissReadOnlyLane(id: string): void {
  agentRuntime?.dismissLane(id)
}

/** v1 只暴露两个稳定选项；tool / artifact 的完整类型仍可由任务 API 声明。 */
function selectedAcceptance(): TaskAcceptance | undefined {
  if (acceptKind.value === 'any_tool') return { kind: 'any_tool' }
  if (acceptKind.value === 'todo_add') return { kind: 'tool', tool: 'todo_add' }
  return undefined
}

/**
 * 发送（B2a）：排队判定、provider 缺失、任务创建全在 App 级宿主里；这里只交草稿与
 * 本次引用/附件，并在宿主接受后清输入态（`ignored` 时保留原样，错误已写 notice）。
 */
async function send(): Promise<void> {
  const text = draft.value.trim()
  if (!text) return
  // F-32 / F-34：本会话 / 全局 / 本月 / 单任务预算任一超限 → 拒绝发起新请求（保留草稿，给出人话原因）
  if (budgetConfig.value.globalTokenBudget !== undefined || budgetConfig.value.monthlyTokenBudget !== undefined) {
    await foreground.refreshUsageStats()
  }
  const blocked = budgetBlockedReason(budget.value) ?? globalBlocked.value ?? taskBudgetBlocked()
  if (blocked) {
    notice.value = blocked
    return
  }
  // 没有可用服务：先让宿主写 notice 并保留草稿/验收选择，别清掉一个根本没发出去的声明
  if (foreground.missingProvider()) return
  // C9：宿主 beginTask 消费掉交接后拿不到 UI 的 resumeText；这里按同一条件补清
  // （无会话 + 交接已 arm + 确实建/接上了任务 = 宿主走过了消费分支）
  const hadConv = sessions.activeId.value !== null
  const resumeArmed = foreground.resumeArmed()
  const r = await foreground.send(text, chips.value.slice(), files.value.slice(), selectedAcceptance())
  if (r === 'ignored') return
  if (r === 'started' && resumeArmed && !hadConv && foreground.currentTaskId() !== null) {
    resumeText = ''
  }
  draft.value = ''
  acceptKind.value = 'none'
  chips.value = []
  picker.value = []
}

/** 用户点「继续队列」：只放开 paused，真正取下一项仍要过宿主的调度门闩 */
function resumeQueue(): void {
  if (!taskQueue) return
  taskQueue.resume()
  void foreground.dispatchQueuedTask()
}

/** 空态那条引子：**只填进输入框，不发送**（发出去就花了钱、也替用户把话说了） */
function pickIdea(text: string): void {
  draft.value = text
  void nextTick(() => composerRef.value?.focus())
}

/** 卡的中文名（提议列表里的人话）；查不到落回 id */
const titleOf = (id: string): string | undefined => store.reg.find((m) => m.id === id)?.title
/**
 * 动作人话的 id → 名字（第二十三笔起）：卡 / 资料 / 技能三类共用一条解析 ——
 * `actionLabel` 只收一个回调，谁的名字归谁管在这里分（卡名查不到落回 id）。
 */
const idLabel = (id: string): string | undefined =>
  titleOf(id) ?? knowledge.docs.value.find((d) => d.id === id)?.name ?? skills.skills.value.find((s) => s.id === id)?.name

/** 实例 id → 人话：定点动作的前缀里要让人看清是哪一张 */
const instanceLabelOf = (id: string): string => {
  const it = store.doc.value.items.find((x) => x.id === id)
  const title = it ? titleOf(it.module ?? it.id) : undefined
  return title ? `${title}（${id}）` : id
}


/**
 * B1：动作校验上下文、唯一写入口与工具执行器都已搬到 App 级 `actionExec.ts`。
 * B2a：动作行解析（`attachActions`）随运行循环进 `agentForeground.ts`；
 * 组件只保留用户点击后的批量「照做」。
 */

/** 提议块顶上一句话（按状态变；只有坏行时单独一句 —— 别写成"等你点头"） */
function actsHead(t: Turn): string {
  if (!t.actions?.length) {
    // 只有坏行 ⇒ 那句"这一版还照做不了"；**只有工具行 ⇒ 不写标题**（工具块自带轮次标题）
    return t.badActions?.length ? '它想做点事，但这一版还照做不了：' : ''
  }
  // F-16：计划的标题是模型给的"这份清单叫什么"；有就显示（否则一排步骤缺上下文）
  const named = t.plan?.title ? `「${t.plan.title}」` : ''
  if (t.actionsState === 'done') return `它想这么做${named} —— 已照做：`
  if (t.actionsState === 'dismissed') return `它想这么做${named} —— 已忽略：`
  return `它想这么做${named}（等你点头）：`
}

/**
 * 「照做」：顺次执行（首败即停），全部走唯一执行路由的写入口 —— `store.add` 进版面历史、
 * `cardData` 的写进内容历史 ⇒ **卡片改动 Ctrl+Z 撤得掉**；记忆 / 资料 / 技能的新增不进
 * 撤销栈，提示里要说真话（`actionsNote` → `undoHint`）。往哪写在那里，"能不能做"在纯层。
 */
async function runActs(i: number): Promise<void> {
  const t = turns.value[i]
  // `busy` 门：新轮流式期间旧提议块不许点（否则执行/记账会与正在跑的 run 交叠）
  if (!t?.actions?.length || t.actionsState !== 'pending' || busy.value) return
  /**
   * C4 reviewer C-1：`@@act` 不走 `runToolPhase`，但用户点「照做」= 整批已批准、
   * 这里就是真正的工具执行点。逐条包一层记录（首败即停的语义仍由 `runActions` 管）：
   * 成功 / 抛错都留一条，结果正文不入账。
   */
  const convId = streamConv.value ?? sessions.activeId.value
  const turnTaskId = t.taskId ?? null
  /**
   * 动作计划（F-16）：**先采纳落盘，再执行**。
   *
   * 采纳 = 用户点「照做」的那一刻 —— 这一刻"用户批准了这份计划"已经成立，
   * 把它记下来（执行之前）是为了执行途中崩了也留得下这条计划。
   * 计划记的是"批准过什么"，"跑成了什么"由 C4 执行链负责。
   */
  const planTaskId =
    turnTaskId ??
    (convId && tasks ? tasks.findByConversation(convId)?.id : undefined) ??
    foreground.currentTaskId()
  // 「照做」发生在上一轮已 done 之后；任务若已结算，先开一次新 run，
  // 让动作轨迹/产物/自动续轮的核验都落在 **running** 的本次运行上。
  let actionRunStartedAt = t.runStartedAt
  if (planTaskId && tasks) {
    const existing = tasks.tasks.value.find((x) => x.id === planTaskId)
    if (existing && existing.status !== 'running') {
      tasks.reopen(planTaskId)
      actionRunStartedAt = tasks.tasks.value.find((x) => x.id === planTaskId)?.runs.at(-1)?.startedAt
    }
  }
  if (t.plan && planTaskId && tasks) {
    tasks.adoptPlan(planTaskId, planStepsOf(t), actionRunStartedAt)
  }
  // 整批「照做」属于同一条任务；actTaskId 固定为本轮 task id，逐条动作共用
  const actionTaskId = turnTaskId ?? planTaskId ?? null
  const writeScope = foreground.actionScope(actionTaskId)
  const tracedApply = async (a: AiAction): Promise<ApplyOutcome | void> => {
    const from = Date.now()
    let ok = false
    let failure: string | null = null
    let target: ApplyOutcome['target']
    let readOut: string | undefined
    try {
      const out = await actionExec.apply(a, writeScope)
      ok = true
      target = out.target
      readOut = out.value
      return out
    } catch (err) {
      // MCP 服务端错误可能带路径 / 回显凭据：与 argsHint 同一套值级脱敏后才入账
      failure = redactTraceError(String(err))
      throw err
    } finally {
      if (tasks) {
        const { type, ...rest } = a
        const entry = toolEntryOfAction(type)
        const trace: ToolTrace = {
          name: entry?.wireName ?? type,
          argsHint: toolArgsHint(rest) ?? '',
          ok,
          ms: toolElapsedMs(from, Date.now(), 0),
          // C4.1：来源 / 风险 / 审批策略 / 实际审批结果（整批「照做」= 用户已允许；
          // 只读项本来就不需要点头，如实记 auto）
          ...(entry ? { source: entry.source, risk: entry.risk, approval: entry.approval } : {}),
          decision: entry?.approval === 'auto' ? 'auto' : 'allowed',
          ...(failure ? { error: failure } : {}),
          /**
           * F-23：@@act 的读类动作有产出（写类没有）——只给本机内置来源记结果摘要，
           * 值级脱敏后落账；MCP 在 @@act 里不存在，但清洗层仍会按 source 再挡一次。
           */
          ...(ok && readOut && entry?.source === 'builtin'
            ? { resultHint: redactTraceError(readOut) }
            : {}),
          /** F-27：@@act 读类产出的完整正文（本机内置；MCP 不经过这条路）。 */
          ...(ok && readOut && entry?.source === 'builtin'
            ? { resultBody: redactTraceError(readOut) }
            : {}),
        }
        // 优先按本轮 task id 记：会话 id 可能还没挂上（done 先于 ai_chat 响应）
        if (turnTaskId) tasks.recordToolForTask(turnTaskId, trace)
        else if (convId) tasks.recordTool(convId, trace)
        // C7 / F-21：成功的写入同时落一条产物标签与真实目标（读 / 计划不算产物）
        const artifact = ok ? artifactOf(a) : null
        if (artifact) {
          const meta = {
            via: 'act' as const,
            ...(entry?.wireName ? { tool: entry.wireName } : {}),
            ...(actionRunStartedAt !== undefined ? { runStartedAt: actionRunStartedAt } : {}),
            ...(target ? { target } : {}),
          }
          if (turnTaskId) tasks.recordArtifact(turnTaskId, artifact, meta)
          else if (convId) {
            const found = tasks.findByConversation(convId)
            if (found) tasks.recordArtifact(found.id, artifact, meta)
          }
        }
      }
    }
  }
  const r = await runActions(t.actions, tracedApply)
  const note = actionsNote(t.actions, r)
  const actSteps = actStepStatuses(t.actions, r)
  // 计划逐步写回：**状态来自同一份 `actSteps`**（不另算一遍），计划的一段对应批次的一段
  if (t.plan && planTaskId && tasks) {
    const slice = actSteps.slice(t.plan.start, t.plan.start + t.plan.count)
    tasks.updatePlan(
      planTaskId,
      slice.map(planStatusOf),
      slice.map((s) => (s === 'fail' && r.error ? redactTraceError(r.error) : null)),
      actionRunStartedAt,
    )
  }
  turns.value[i] = { ...t, actionsState: 'done', actionsNote: note, actSteps }
  // v1.2（agent 循环）：把逐条结果回喂给模型，让它接着往下办。**只续这一轮** ——
  // 它再提议，还是要等下一次点头（循环由"确认"这件事自然限流）。
  void foreground.runTurn(
    actionResultText(actionResultLines(t.actions, r, (a) => actionLabel(a, idLabel, instanceLabelOf))),
    t.usedChips ?? [],
    [],
    'auto',
    planTaskId ?? actionTaskId,
  )
}

/** 这一轮的动作计划 → 落盘形态（草稿 → PlanStep；序号从 1 起） */
function planStepsOf(t: Turn): PlanStep[] {
  const plan = t.plan
  if (!plan) return []
  const drafts: PlanStepDraft[] = []
  for (let k = 0; k < plan.count; k++) {
    const a = t.actions?.[plan.start + k]
    if (!a) continue
    // Critical（reviewer）：模型可以省略步骤标题；落盘**绝不留空标题**
    // （读档 sanitizePlanStep 会丢空标题，刷新后步骤就少了）。回退到动作人话。
    const title = plan.stepTitles[k] || actionLabel(a, idLabel, instanceLabelOf)
    drafts.push(planStepDraft(a.type, title, a))
  }
  return planStepsFromDrafts(drafts)
}

/** 「算了」：只是把提议标掉，不写任何东西 */
function skipActs(i: number): void {
  const t = turns.value[i]
  if (!t || t.actionsState !== 'pending') return
  turns.value[i] = { ...t, actionsState: 'dismissed' }
}

/** 这一轮的时间线行。`following` = 它已经照做、而回喂那轮还在流式（末尾补一行「执行中」） */
function rowsOf(t: Turn, i: number): ReturnType<typeof timelineRows> {
  return timelineRows({
    // 计划的步骤带「计划 N/M」前缀（F-16）：它们是"一份计划里的第几步"，不是散着的动作
    labels: proposalLabels(t.actions ?? [], t.plan, idLabel, instanceLabelOf),
    state: t.actionsState,
    steps: t.actSteps,
    following: busy.value && t.actionsState === 'done' && i === turns.value.length - 1,
  })
}

/** 收起态里直接回车：先把面板展开再发 —— 答案得让人看得见 */
function sendFromBar(): void {
  expand()
  void send()
}

/** 「摘要」可用条件：有引用卡片，或输入框里有字（与 `summaryText` 的空判定同源） */
const canSummarize = computed(() => chips.value.length > 0 || draft.value.trim().length > 0)

/** 一次性摘要：走 `ai_summarize` 的 `plain` 档，无 Channel。结果**不写历史** */
async function summarize(): Promise<void> {
  if (busy.value || !canSummarize.value) return
  if (budgetConfig.value.globalTokenBudget !== undefined || budgetConfig.value.monthlyTokenBudget !== undefined) {
    await foreground.refreshUsageStats()
  }
  const blocked = budgetBlockedReason(budget.value) ?? globalBlocked.value
  if (blocked) {
    notice.value = blocked
    return
  }
  if (foreground.missingProvider()) return
  const text = summaryText(chips.value, draft.value, excerptOf)
  if (!text) return
  const asked = draft.value.trim()
  turns.value = [
    ...turns.value,
    ...(asked ? [{ role: 'user' as const, content: asked, status: 'done' as const, error: null }] : []),
    { role: 'assistant' as const, content: '', status: 'streaming' as const, error: null, summary: true },
  ]
  draft.value = ''
  chips.value = []
  picker.value = []
  notice.value = ''
  busy.value = true
  const token = bumpToken()
  const idx = turns.value.length - 1
  scrollDown()

  try {
    const r = await invoke<{ summary: string }>('ai_summarize', {
      providerId: providerId.value,
      text,
      style: 'plain',
    })
    if (!run.isCurrent(token)) return
    turns.value[idx] = { ...turns.value[idx], content: r.summary, status: 'done' }
  } catch (err) {
    if (!run.isCurrent(token)) return
    turns.value[idx] = { ...turns.value[idx], status: 'error', error: String(err) }
  } finally {
    // 新对话 / 显式切会话会让 token 前移（页面隐藏不会）：那时这轮已作废，别再动 busy
    if (run.isCurrent(token)) {
      busy.value = false
      // C10：摘要结束也要给队列一次机会（resume 可能发生在摘要窗口里）
      void foreground.dispatchQueuedTask()
    }
  }
}

/** 用户按「停止」：取消、审批收尾、任务结算、队列暂停都归宿主 */
async function stop(): Promise<void> {
  await foreground.stop()
}

/**
 * C9：新对话时清掉坞自己的输入态。运行态（turns / 任务 / token / 队列）由
 * `agentForeground` 的 epoch watcher 收口；这里不再重复 stop/bump。
 */
function resetConversationState(): void {
  if (resumeText && draft.value === resumeText) draft.value = ''
  resumeText = ''
  chips.value = []
  picker.value = []
  // 附件属于"这次对话"：新开一条就该清空（思考档位是偏好，留着）
  files.value = []
}

function newConversation(): void {
  // C9：走共享入口（会递增 epoch）；暂停队列 / 作废在途轮 / 清 turns 全在宿主里
  foreground.newConversation()
  void nextTick(() => composerRef.value?.focus())
}

onMounted(() => {
  foreground.attachDock()
  foreground.setScrollDown(scrollDown)
})

onBeforeUnmount(() => {
  foreground.setScrollDown(null)
  // B2b：页面隐藏只把「开始下一条」交给宿主暂停，在飞轮 / 审批继续；
  // 作废本轮的是显式切会话 / 新对话 / App 退出，不在这里。
  foreground.detachDock()
})
</script>

<template>
  <div class="dock" :data-open="expanded ? '1' : '0'" :data-full="full ? '1' : '0'">
    <section v-if="expanded" class="panel" data-chat-panel aria-label="AI 对话">
      <header class="head">
        <span class="tag">AI</span>
        <select
          v-if="providers.length > 1"
          v-model="providerId"
          class="provider"
          data-chat-provider
          aria-label="模型服务"
        >
          <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.model || p.id }}</option>
        </select>
        <span v-else-if="providers.length === 1" class="provider-name" data-chat-provider-name>
          {{ providers[0].model || providers[0].id }}
        </span>
        <span class="grow" />
        <button
          v-if="agentRuntime"
          class="link"
          data-chat-lane
          :disabled="!draft.trim() || laneRunning"
          title="把当前输入另起一条只读问答：仅带 context_read 一张只读工具，不改版面，可在切页后继续"
          @click="startReadOnlyLane"
        >
          只读旁路
        </button>
        <button class="link" data-chat-new title="开一段新对话" @click="newConversation">新对话</button>
        <button v-if="!full" class="link" data-chat-collapse title="收起（Esc）" @click="collapse">收起</button>
      </header>

      <!-- 会话层错误也要在坞上看得见（reviewer I-2）：读某次对话失败时用户人被切到这一页，
           而会显示 `sessions.error` 的会话栏在真实页上整块 `v-show` 隐藏 ⇒ 不在这儿说就等于没说 -->
      <p v-if="sessions.error.value" class="err" data-chat-load-error>{{ sessions.error.value }}</p>

      <AgentLanePanel
        v-for="lane in agentRuntime?.lanes.value ?? []"
        :key="lane.id"
        :lane="lane"
        @stop="stopReadOnlyLane(lane.id)"
        @dismiss="dismissReadOnlyLane(lane.id)"
      />

      <div ref="threadEl" class="thread" data-chat-thread>
        <ChatEmpty v-if="!turns.length" @pick="pickIdea" />
        <div
          v-for="(t, i) in turns"
          :key="i"
          class="msg"
          :data-role="t.role"
          :data-status="t.status"
          :data-kind="t.summary ? 'summary' : undefined"
        >
          <p v-if="t.role === 'user' && isActionResult(t.content)" class="tool-note" data-chat-tool-note>
            工具结果已回喂给模型（它接着往下办）
          </p>
          <p v-else class="bubble">
            <span v-if="t.summary" class="summary-tag" data-chat-summary-tag>摘要 · 不保存</span>
            <span v-if="t.content">{{ t.content }}</span>
            <span v-else-if="t.status === 'streaming'" class="muted">{{ t.summary ? '摘要中…' : '…' }}</span>
          </p>
          <!-- F-31：这一轮注入给模型的上下文来源回执（会话内；不声称模型实际引用了哪条） -->
          <div v-if="t.sources" class="ctx-sources" data-chat-sources>
            <span class="ctx-sources-head">本轮上下文来源</span>
            <button
              v-for="c in t.sources.chips"
              :key="'src-' + c.module + '-' + c.id"
              class="ctx-source ctx-source-link"
              :data-source-kind="sourceKindOf(c)"
              :data-source-id="c.id"
              :title="`打开来源：${sourceLabel(c)}`"
              @click="openSource(c)"
            >
              {{ sourceLabel(c) }}
            </button>
            <span
              v-for="f in t.sources.files"
              :key="'file-' + f.name"
              class="ctx-source"
              data-source-kind="file"
              :title="`${f.chars} 字${f.truncated ? '（原文件更长，已截断）' : ''}`"
            >
              文件《{{ f.name }}》{{ f.truncated ? '（截断）' : '' }}
            </span>
            <span
              v-if="t.sources.memory.total > 0"
              class="ctx-source"
              data-source-kind="memory"
              :title="`按预算注入 ${t.sources.memory.included} / ${t.sources.memory.total} 条（新的优先）`"
            >
              常驻记忆 {{ t.sources.memory.included }} 条<template v-if="t.sources.memory.included < t.sources.memory.total">（较早 {{ t.sources.memory.total - t.sources.memory.included }} 条未注入）</template>
            </span>
            <span v-if="t.sources.truncated" class="ctx-source-warn" data-source-truncated>
              引用内容过长，已截断
            </span>
          </div>
          <p v-if="t.error" class="err" data-chat-error>{{ t.error }}</p>
          <ChatTimeline
            v-if="t.actions?.length || t.badActions?.length || t.tools?.steps.length"
            :rows="rowsOf(t, i)"
            :tools="toolRows(t.tools)"
            :head="actsHead(t)"
            :bad-text="t.badActions?.join('；')"
            :state="t.actionsState"
            :note="t.actionsNote"
            @run="runActs(i)"
            @skip="skipActs(i)"
            @tool-allow="resolveToolApproval($event, true)"
            @tool-deny="resolveToolApproval($event, false)"
          />
        </div>
      </div>

      <div v-if="chips.length" class="chips" data-chat-chips>
        <button
          v-for="c in chips"
          :key="c.id"
          class="chip"
          :data-chip="c.id"
          :title="`不再引用「${c.label}」`"
          @click="removeChip(c.id)"
        >
          @{{ c.label }} ×
        </button>
      </div>
      <!-- 附件与卡片 chip 同一类（"这次对话能读到的内容"）；区别在文件正文不落历史 -->
      <div v-if="files.length" class="files" data-chat-files>
        <button
          v-for="f in files"
          :key="f.name"
          class="file"
          :data-file="f.name"
          :title="`${attachmentLine(f)}（点一下从这次对话里移除）`"
          @click="removeFile(f.name)"
        >
          {{ f.name }} ×
        </button>
      </div>

      <ChatComposer
        ref="composerRef"
        :draft="draft"
        :picker="picker"
        :picker-index="pickerIndex"
        :busy="busy"
        :stoppable="stoppable"
        :thinking="thinking"
        :accept-kind="acceptKind"
        :provider-model="providerModel"
        :usage="usage"
        :token-note="tokenNote"
        :token-over="budget.over"
        :global-token-note="globalNote"
        :global-token-over="globalOver"
        :cost-note="costNote"
        :budget-blocked="budget.over || globalBlocked !== null"
        :history-note="historyNote"
        :perm-line="permLine"
        :files-note="filesNote"
        :can-summarize="canSummarize"
        :notice="notice"
        :queue="taskQueue?.items.value ?? []"
        :queue-paused="taskQueue?.paused.value ?? true"
        @update:draft="draft = $event"
        @update:thinking="thinking = $event"
        @update:accept-kind="acceptKind = $event"
        @input="onInput"
        @keydown="onKey"
        @pick="choose"
        @hover="pickerIndex = $event"
        @files-picked="onFilesPicked"
        @send="send"
        @stop="stop"
        @summarize="summarize"
        @queue-resume="resumeQueue"
        @queue-pause="taskQueue?.pause()"
        @queue-remove="taskQueue?.remove($event)"
        @open-settings="openSettings"
      />
    </section>

    <div v-else class="bar" data-chat-bar @click="expand">
      <span class="tag">AI</span>
      <input
        ref="miniEl"
        v-model="draft"
        class="mini"
        data-chat-mini
        placeholder="问我点什么…"
        aria-label="问 AI（回车展开并发送）"
        @focus="expand"
        @keydown.enter.prevent="sendFromBar"
      />
      <span class="kbd">Ctrl+J</span>
    </div>
  </div>
</template>

<style scoped>
.dock {
  position: relative;
  flex: none;
  /* 收起条与展开面板共用这 46px：展开时若把它撤掉，画布会在开合之间上下跳一下 */
  height: 46px;
}
.bar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 46px;
  padding: 0 var(--space-3);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--border-soft) 14%, transparent);
  cursor: text;
}
.bar:hover {
  border-color: var(--accent);
}
.tag {
  font-size: 11px;
  font-weight: 600;
  color: var(--accent);
  letter-spacing: 0.04em;
}
.mini {
  flex: 1;
  border: 0;
  background: none;
  color: var(--text-1);
  font-size: 13px;
  outline: none;
}
.kbd {
  font-size: 11px;
  color: var(--text-3);
}
.panel {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  max-height: 45vh;
  /* 主轴形态（chat 视图）：面板从浮层变成撑满容器的一块，composer 因此贴底 */
  .dock[data-full='1'] & {
    position: static;
    max-height: none;
    height: 100%;
    box-shadow: none;
    border-radius: var(--radius-lg);
  }
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
  background: var(--panel-bg, var(--bg-1, #fff));
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.16);
  overflow: hidden;
  z-index: 30;
}
.head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--border-soft);
  font-size: 12px;
}
.grow {
  flex: 1;
}
.provider,
.provider-name {
  font-size: 12px;
  color: var(--text-3);
}
.provider {
  padding: 2px var(--space-1);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--input-bg);
  color: var(--text-1);
}
/* 对话区吃掉剩下的高度并自己滚：composer 因此永远贴在面板底部（§1.3） */
.thread {
  flex: 1;
  min-height: 80px;
  overflow-y: auto;
  padding: var(--space-2) var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.msg {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-width: 92%;
}
.msg[data-role='user'] {
  align-self: flex-end;
}
.bubble {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--border-soft) 22%, transparent);
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
.msg[data-role='user'] .bubble {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
}
.msg[data-status='error'] .bubble {
  border: 1px solid color-mix(in srgb, var(--c-red) 40%, transparent);
}
.err {
  margin: 0;
  font-size: 12px;
  color: var(--c-red);
}
/* F-31：用户气泡下的本轮上下文来源回执（只读事实；chip 可点开来源） */
.ctx-sources {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 4px;
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--text-3);
}
.ctx-sources-head {
  opacity: 0.9;
}
.ctx-source {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border: 1px solid var(--border-soft);
  border-radius: 5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.ctx-source-link {
  background: none;
  font: inherit;
  font-size: 10.5px;
  color: var(--text-2);
  cursor: pointer;
}
.ctx-source-link:hover {
  border-color: var(--accent);
  color: var(--text-1);
}
.ctx-source-warn {
  color: var(--warn, #8a5a20);
}
/* 「工具结果」回喂的合成消息：不是用户说的话，渲染成一条小注而不是气泡 */
.tool-note {
  margin: 0;
  font-size: 12px;
  color: var(--text-3);
  font-style: italic;
}
.chips,
.files {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-3) 0;
}
.chip {
  padding: 2px var(--space-2);
  border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  color: var(--accent);
  font-size: 11px;
  cursor: pointer;
}
/* 虚线边框：卡片 chip 是实线（长期引用），文件是一次对话里的材料，视觉上轻一档 */
.file {
  padding: 2px var(--space-2);
  border: 1px dashed color-mix(in srgb, var(--accent) 45%, transparent);
  border-radius: 999px;
  background: none;
  color: var(--text-2);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}
.file:hover {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, transparent);
}
.summary-tag {
  display: block;
  margin-bottom: 2px;
  font-size: 10px;
  color: var(--text-3);
}
button.link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-size: 11px;
  cursor: pointer;
}
.muted {
  color: var(--text-3);
}
/**
 * 窄屏（≤767px）：底栏让位给 AppDock，而 Dock 是 fixed 在底部、高各由令牌说了算
 * ⇒ 视口底部那一段被它占住。全高坞（`data-full='1'`）的 composer 贴在面板底边，
 * 不让位就会被压掉顶沿（实测 390×844：composer 762–815，Dock 708–770）。
 * 让位量 = Dock 离底 + Dock 自身高，两值都引 `tokens.css` 的 `--dock-bottom/--dock-h`
 * （reviewer M-3：此前这里写死 136px、Dock 那边写死 74px，改一处忘另一处就错位）。
 */
@media (max-width: 767px) {
  .dock[data-full='1'] .panel {
    padding-bottom: calc(var(--dock-bottom) + var(--dock-h));
  }
}
</style>
