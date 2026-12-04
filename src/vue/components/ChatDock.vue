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
 *    过滤、提议状态随时间线的映射 —— 这里只做 Channel / invoke / 焦点 / 滚动这些
 *    "必须活在组件里"的事。
 * 2. **不探测、不预加载**：provider 列表读的是启动时 hydrate 的 `ai-settings.v1` 镜像；
 *    发一条消息 = 一次 `ai_chat`。没配就当场提示并把入口指到「设置 → 实验室」。
 * 3. **历史由 Rust 单点落盘**：本组件只在流结束时刷新列表，不自己存一份。
 * 4. **附件不落历史**：文件正文只随这一轮请求发出去，历史里只留问答本身。
 *
 * 拆件（F-15 P0 §三.2）：时间线 / composer / 空态各自成组件（`ChatTimeline` /
 * `ChatComposer` / `ChatEmpty`）。这一层留的是**状态机本身** —— 发送、流式、token 作废、
 * 提议执行 —— 它仨互相咬合，拆成 composable 会在四份 ref 之间来回传，风险大于收益。
 */
import { computed, inject, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import * as E from '@levango7/engine'
import { createAgentStream } from '../agentStream'
import type { CardDataApi } from '../cardData'
import type { AiSessionsApi } from '../useAiSessions'
import type { CommandBus } from '../commandBus'
import type { LayoutStore, StorageAdapter } from '../store'
import { AI_DOC_KEY, parseAiDoc } from '../aiSettings'
import {
  applyEvent,
  applyToolEvent,
  settleToolSteps,
  toolRows,
  ATTACH_MAX_BYTES,
  addFiles,
  attachmentLine,
  buildMessages,
  compactHistory,
  contextUsage,
  cardChoices,
  excerptFor,
  filesSummary,
  filterChoices,
  fullContentFor,
  mentionQuery,
  permNote,
  redactTraceError,
  stripMention,
  summaryText,
  toolArgsHint,
  toolResultLine,
  turnsFromHistory,
  type CardChoice,
  type AiEvent,
  type ChatTurn,
  type ToolResult,
  type ToolState,
  type ToolStep,
  type MountedFile,
  type PickedText,
} from '../aiChat'
import { docChoices, docExcerpt, excerptWithDocs } from '../knowledge'
import { skillChoices, excerptWithSkills, skillExcerpt } from '../skills'
import type { KnowledgeApi } from '../useKnowledge'
import type { MemoryApi } from '../useMemory'
import type { SkillsApi } from '../useSkills'
import {
  ACTION_READ_FULL_MAX,
  ACTION_READ_MAX,
  ACTION_SEARCH_MAX,
  ACTION_SEARCH_RADIUS,
  actionLabel,
  actionResultLines,
  actionResultText,
  actionsNote,
  actStepStatuses,
  artifactOf,
  isActionResult,
  parseActions,
  proposalLabels,
  runActions,
  timelineRows,
  toolResultText,
  toolSpecs,
  type ActionContext,
  type ActStep,
  type AiAction,
  type ToolSpecLite,
} from '../aiActions'
import type { McpApi } from '../useMcp'
import type { McpExecutionApi } from '../useMcpExecution'
import { mergeToolLists, routeToolCall } from '../mcpTools'
import { isDesktop } from '../useShell'
import { localDay } from '../reminders'
import { habitOf, stickyOf, todosOf, writeCountdown, writeHabit, writeSticky } from '../instanceData'
import ChatTimeline from './ChatTimeline.vue'
import { createToolExecutor, toolElapsedMs, type ToolAsk } from '../toolExec'
import { MCP_TOOL_META, toolEntryOf, toolEntryOfAction } from '../toolRegistry'
import type { TasksApi } from '../useTasks'
import { pickCurrentTask, taskSummary, type TaskResumeRequest, type ToolTrace } from '../tasks'
import type { TraceDecision } from '../toolTrace'
import {
  planStatusOf,
  planStepDraft,
  planStepsFromDrafts,
  type PlanStep,
  type PlanStepDraft,
} from '../plan'
import type { TaskQueueApi } from '../useTaskQueue'
import { queueGate, TASK_QUEUE_MAX } from '../taskQueue'
import { createAgentRunControl } from '../agentRun'
import ChatComposer from './ChatComposer.vue'
import ChatEmpty from './ChatEmpty.vue'

const props = defineProps<{ expanded: boolean; full?: boolean }>()
const emit = defineEmits<{ (e: 'update:expanded', v: boolean): void }>()

const storage = inject<StorageAdapter>('storage')!
const store = inject<LayoutStore>('store')!
const cardDataApi = inject<CardDataApi>('cardData')!
const commandBus = inject<CommandBus>('commandBus')!
const sessions = inject<AiSessionsApi>('aiSessions')!
const knowledge = inject<KnowledgeApi>('knowledge')!
const memory = inject<MemoryApi>('memory')!
const skills = inject<SkillsApi>('skills')!
/**
 * MCP 的两份应用级单例（J1 执行半）。**必须是 App 那一份**（`App.vue` 的
 * `provide('mcp')` / `provide('mcpExecution')`）：设置页与坞各 new 一份的话，
 * 用户在设置里刚「允许本会话使用」的服务，坞这边看不见（两份 ref），
 * 而确认态更严重 —— Rust `McpState.confirmed` 只认那一次 `mcp_confirm`，两端会永久分叉。
 */
const mcp = inject<McpApi>('mcp')!
const mcpExec = inject<McpExecutionApi>('mcpExecution')!

/**
 * 一轮对话。比 `ChatTurn` 多一样东西：**逐条执行状态**。
 *
 * 为什么加在本地类型上而不是 `aiChat.ts` 的 `ChatTurn` 里：① 契约 §三.4 划了"P0 不碰
 * aiChat.ts"（P1a 要往那儿加事件类型，同一个文件两人同时改必撞）；② 这是纯内存派生量，
 * 不落盘、不进历史，`turnsFromHistory` 也造不出来。
 *
 * 为什么不从 `actionsNote` 里正则抠"第 N 个没做成"：那是句人话，改一次文案就静默失效。
 * 状态的来源只能是执行那一刻的 `RunResult`（同一次 `runActions` 的返回值）。
 */
type Turn = ChatTurn & {
  actSteps?: ActStep[]
  /** C5：这一轮所属的 task id —— `@@act` 在任务结算后仍能定位计划归属 */
  taskId?: string | null
  /**
   * F-16：这一轮**产生提议时所属的那一次运行**（`run.startedAt`）。
   *
   * 只记 task id 不够：同一会话发下一条消息会 `reopen` 追加新 run，旧提议再点「照做」
   * 会被写进"最近一次运行"，计划/轨迹归属错位。采纳与写回都按这个坐标定位；
   * 那次运行已被挤出账本时就不落盘（执行仍照常，用户已点头）。
   */
  runStartedAt?: number
  /**
   * 结构化工具事件摊成的时间线状态（P1a）。**与 `actSteps` 各存一份**：
   * 一个来自「照做」的 `RunResult`，一个来自流里的 `toolStart`/`toolEnd`，
   * 合成一份就会出现"照做之后工具那几行被冲掉"。
   */
  tools?: ToolState
}

const draft = ref('')
const turns = ref<Turn[]>([])
const conversationId = sessions.activeId
/** C11.1：执行控制（token / busy / stoppable / 停止 / 审批等待者）抽到可复用原语 */
const run = createAgentRunControl()
/** C11.2：一轮 ai_chat 的传输层（Channel / 归一 / token 过滤 / done 记账） */
const agentStream = createAgentStream()
/** 正在流式输出的那个会话 id —— 「停止」按的就是它 */
const streamConv = run.streamConv
const busy = run.busy
const stoppable = run.stoppable
const notice = run.notice

/** 挂着的审批一律按「拒绝」收尾（token 前移 / 停止 / 卸载共用） */
const flushApprovals = (): void => run.flushApprovals()

/** 作废旧的这一轮：token 前移 + 清挂起的审批（顺序不能反 —— 先清再前移也行，但不许只前移） */
const bumpToken = (): number => run.bump()

/** 等用户点「允许 / 拒绝」。resolve 的时机只有两处：用户点了，或者这一轮被作废（`flushApprovals`）。 */
const waitApproval = (id: string): Promise<boolean> => run.waitApproval(id)

/** 时间线上的「允许 / 拒绝」按钮走这里（`ChatTimeline` 的 `tool-allow` / `tool-deny`） */
function resolveToolApproval(id: string, ok: boolean): void {
  run.resolveApproval(id, ok)
}

/** 把某一步的时间线状态改掉（审批前先落 `pending`，批准后回 `running`） */
function setToolStepState(idx: number, id: string, step: ActStep): void {
  const cur = turns.value[idx]
  if (!cur?.tools) return
  turns.value[idx] = {
    ...cur,
    tools: { ...cur.tools, steps: cur.tools.steps.map((x) => (x.id === id ? { ...x, step } : x)) },
  }
}

/**
 * 任务账本（C3，2026-11-30）：对话坞是**任务的唯一创建者**。
 *
 * 一条委托 = 一段对话的第一条消息；这里只记目标（那一句）与状态，
 * 不复制消息正文 —— 全文在那次对话自己的历史里。
 *
 * `currentTaskId` 是"这一轮记在哪条任务上"：由 `runTurn` 立、由结算清。
 * 迟到的帧不会误结算 —— 那几条路都在前面有 token 守卫。
 */
const tasks = inject<TasksApi | null>('tasks', null)
/** C10：串行任务队列（App 一份） */
const taskQueue = inject<TaskQueueApi | null>('taskQueue', null)
/** C10：设置/模板/命令面板/引导等全屏遮罩打开时暂停队列（chat 坞不会卸载） */
const overlayOpen = inject<Ref<boolean> | null>('overlayOpen', null)
watch(
  () => overlayOpen?.value ?? false,
  (v) => {
    // 遮罩暂停不算「用户手动暂停」：关闭后入队/继续仍可恢复自动执行
    if (v) taskQueue?.pause(false)
  },
  { immediate: true },
)
let currentTaskId: string | null = null

/** 这一轮开始：老对话挂已有任务（没有就补建一条），新对话建一条 */
function beginTask(goal: string): void {
  if (!tasks) return
  const conv = conversationId.value
  if (conv) {
    // C9：交接要求的是别的会话 = 用户在载入期间切走了 —— 这次发送按当前会话的普通消息
    // 处理，并如实说一句，免得用户以为还在接着原任务。
    if (resumeTaskId !== null && conv !== resumeConvId) {
      notice.value = '已切换到其他会话，这次不再接回原任务'
    }
    // 会话已给出权威归属：C9 的临时指针无论用没用上都必须作废。
    resumeTaskId = null
    resumeConvId = null
    const found = tasks.findByConversation(conv)
    if (found) {
      // 同一会话的后续消息：追加一次 run、状态回 running（C3.1，reviewer I-3）——
      // 不这样的话任务一旦终态，后续的 stop / error 全是 no-op。
      tasks.reopen(found.id)
      currentTaskId = found.id
    } else {
      currentTaskId = tasks.start(goal).id
    }
    return
  }
  /**
   * C9：任务页「继续」一条**首轮就失败、没有会话 id** 的任务。
   * 只认交接时那条任务（可能已被删）；找不到就照常新建，绝不把消息挂到别的任务上。
   */
  if (resumeTaskId) {
    const target = tasks.tasks.value.find((t) => t.id === resumeTaskId)
    const resumedConv = resumeConvId
    resumeTaskId = null
    resumeConvId = null
    resumeText = ''
    if (target) {
      // 原会话没打开（已删 / 瞬时失败）：如实说一句，别让它看起来像无声换会话
      if (resumedConv !== null) notice.value = '原会话未能打开，将在新会话继续'
      // 新 run 从 null 起跑：目标会话可能已被删，不能把旧 id 复制进来；
      // `ai_chat` 返回后 attachConversation 会把任务与新 run 一起接到新会话。
      tasks.reopen(target.id, null)
      currentTaskId = target.id
      return
    }
  }
  currentTaskId = tasks.start(goal).id
}

/**
 * `ai_chat` 返回会话 id 后，把它挂到**本轮**任务的这次运行上。
 *
 * 用本轮捕获的 `turnTaskId` 而不是可变的 `currentTaskId`：`done` 可能先于响应到达
 * （桩的 `__STUB_AI_DONE_BEFORE_RESOLVE__` 与 Rust spawn 后立刻返回都允许这种时序），
 * 那时 `settleCurrentTask` 已经把 `currentTaskId` 清空 —— 再读它就永远挂不上会话
 * （reviewer I-2：任务页没有「查看会话」、下次还会建出第二条任务）。
 */
function attachTaskConversation(turnTaskId: string | null, convId: string): void {
  if (!tasks || !turnTaskId) return
  tasks.attachRun(turnTaskId, convId)
}

/** 结算这一轮的任务（幂等：已终态的任务在 `settleTask` 里原样返回） */
function settleCurrentTask(status: 'done' | 'failed' | 'cancelled'): void {
  if (!tasks || !currentTaskId) return
  tasks.settle(currentTaskId, status)
  currentTaskId = null
}
/**
 * 用户按了「停止」。F4c-1 起工具是在**流结束之后**才执行的，那时 `ai_chat_cancel`
 * 已经没有在跑的请求可取消 —— 光靠它拦不住执行与续跑，所以单独记一个标志。
 * 每次用户主动发新消息时清掉（`run.clearAbort()`）。
 */
/** C5：`@@act` 同步执行期间的本轮 task id（`runActs` 设置 / 清空；不跨轮存活） */
let actTaskId: string | null = null
/**
 * **一轮对话**下发的工具清单与它的路由索引（J1 执行半）。
 *
 * 为什么必须按「一轮」缓存、而不是每次 `streamTurn` 现算：`runToolPhase` 执行完工具后
 * 会带着同一轮继续 `streamTurn(…, round + 1)`。若第 0 轮与第 n 轮各算一次，模型看到的是
 * **工具在消失**（哪怕只是 gather 里某个服务这次慢了一点）—— 它会以为自己没调好。
 * 所以生命周期钉死在一轮上：`runTurn` 开头清空（用户又发了话 = 新的一轮），
 * 这一轮的所有收尾路径（正常结束 / 出错 / 停止 / 轮次用尽）也清空。
 *
 * `turnIndex` 与 `turnTools` **同生同死**：一个是发给模型的清单，一个是"这个工具名归哪个
 * 服务"的路由表。两者不同源的话，模型调一个刚被从清单里拿掉的工具，就会路由到不存在的服务。
 */
let turnTools: ToolSpecLite[] | null = null
let turnIndex: ReadonlyMap<string, string> = new Map()
/**
 * 一轮对话里最多几次工具往返。真源是单源 `net-policy.json` 的 `limits.mcpMaxRounds`
 * （生成产物 `packages/engine/src/netPolicy.generated.ts` 带过来），这里不另写数字。
 */
const MAX_TOOL_ROUNDS = E.MCP_MAX_ROUNDS

const chips = ref<CardChoice[]>([])
const picker = ref<CardChoice[]>([])
const pickerIndex = ref(0)
/** 思考档位是**偏好**：换会话也留着（用户的说话习惯不该每条对话重设一遍） */
const thinking = ref('off')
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
/** 本次草稿要接回的任务（只在「没有会话 id」的首轮失败任务上用到，见 beginTask） */
let resumeTaskId: string | null = null
/** 交接里那次的会话 id：发送时若已切到别的会话，就不接回（C9 安全回执 N-2） */
let resumeConvId: string | null = null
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
    resumeTaskId = v.taskId
    resumeConvId = v.conversationId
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

/** provider 列表**每次发送时现读**（用户可能刚在设置里加了服务；读的是镜像，零 IO） */
const providers = computed(() => parseAiDoc(storage.get(AI_DOC_KEY)))
const providerId = ref('')
const providerModel = computed<string>(() => {
  const p = providers.value.find((x) => x.id === providerId.value) ?? providers.value[0]
  /* model 与 id 都可能为空（用户新建了服务但没填模型名）——兜到一句人话，界面不出现空白控件 */
  return p?.model || p?.id || '未配置模型'
})

/** 引用摘录的**唯一入口**：技能 → 资料 → 卡片三层薄壳叠成一个函数，四处的口径因此同源 */
const excerptOf = (c: CardChoice): string =>
  excerptWithSkills(
    skills.skills.value,
    excerptWithDocs(knowledge.docs.value, (x) => excerptFor(x, cardDataApi.state)),
  )(c)
const chipsDocs = computed(() => chips.value.filter((c) => c.module === 'knowledge').length)
const chipsSkills = computed(() => chips.value.filter((c) => c.module === 'skills').length)
const usage = computed(() => contextUsage(chips.value, excerptOf))
/** C8：较早历史被自动压缩时的提示（按当前气泡现算，与 buildMessages 同源） */
const historyNote = computed(() => {
  const compacted = compactHistory(turns.value)
  return compacted.compressed ? `已压缩 ${compacted.compressed} 轮` : null
})
const permLine = computed(() =>
  permNote(chips.value.length - chipsDocs.value - chipsSkills.value, chipsDocs.value, chipsSkills.value),
)
const filesNote = computed(() => filesSummary(files.value))

/** 选中的 provider 掉了（被删）就回落到第一条，避免发出去必失败 */
watch(
  providers,
  (list) => {
    if (!list.some((p) => p.id === providerId.value)) providerId.value = list[0]?.id ?? ''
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
/** 栏里点了一条会话 ⇒ 把气泡换成那条的消息（system 不进界面），顺手展开 */
watch(sessions.lastLoaded, (v) => {
  if (!v) return
  turns.value = turnsFromHistory(v.messages)
  chips.value = []
  files.value = []
  // C3：切会话 = 上一轮对前端作废 —— 任务如实记「已停止」，不能永远挂着「运行中」
  settleCurrentTask('cancelled')
  // C10：手动切会话 = 队列暂停，不能把下一条自动开进用户刚点开的会话
  taskQueue?.pause()
  bumpToken()
  busy.value = false
  streamConv.value = null
  stoppable.value = false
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

/** 发送前的最后一道：没配 provider 就当场说清去哪配，并给一个能点的入口 */
function missingProvider(): boolean {
  if (providerId.value) return false
  notice.value = '还没有可用的模型服务：先去「设置 → 实验室」添加一个并点「测试连接」'
  return true
}

/**
 * 用户主动发起一轮（手打的 `send`，以及「照做」之后的自动续轮）。
 * 引用与附件都是**调用方在那一刻的快照**：发出去之后用户再删，不改已发出的请求；
 * 续轮沿用产生那批动作的那一轮的引用快照（`usedChips` 存在助手占位上）。
 */
async function runTurn(
  text: string,
  usedChips: CardChoice[],
  usedFiles: MountedFile[],
  origin: 'user' | 'auto' = 'user',
): Promise<void> {
  if (!text || busy.value) return
  // 用户又发了话：上一轮的「停止」不再作数（F4c-1 的工具循环读这个标志）
  run.clearAbort()
  // 新的**一轮**：工具清单与路由表重新算（用户可能刚在设置里允许了一个服务）——
  // 生命周期见 `turnTools` 的注释。这里清、`prepareTurnTools` 里算，一线到底。
  endTurnTools()
  await streamTurn(text, usedChips, usedFiles, 1, origin)
}

/**
 * 这一轮要下发给模型的工具清单（J1 执行半）：本地白名单在前（保序），已确认服务的
 * MCP 工具随后（逐条过闸门的活全在 `mergeToolLists` 里）。
 *
 * 三种情况**逐字退回旧行为**：provider 没开 `supportsTools`（调用点压根不进这里）、
 * 总开关关着、不是桌面壳。后两种连 `gather` 都不跑 —— **一个子进程都不许起**：
 * 用户没允许的服务，拉起来这一步本身就是要防的事。
 */
async function prepareTurnTools(): Promise<ToolSpecLite[]> {
  const local = toolSpecs()
  if (!mcp.gate.value || !isDesktop) return local
  const { entries, skipped } = await mcpExec.gather(mcp.servers.value)
  const merged = mergeToolLists(local, entries)
  // 路由表与清单同源（见 `turnIndex` 的注释）
  turnIndex = merged.index
  // gather 的（某个服务的清单没拉下来）与 merge 的（某条工具没进清单）都是"没拿全"，
  // 同一种话一起说。未确认 / 已停用的服务**不在这里**：那是用户自己摆的状态，界面上写着。
  const why = [...skipped, ...merged.skipped]
  if (why.length) notice.value = skippedNote(why)
  return merged.tools
}

/**
 * 「没列全」的一行提示：**最多三条 + 一句总数**。
 * `notice` 是给用户看的一行字（不是给模型的），一个服务挂掉就能带出好几条 ——
 * 全糊上去等于什么都没说，还会把输入框顶走。
 */
function skippedNote(lines: readonly string[]): string {
  const head = lines.slice(0, 3).join('；')
  return lines.length > 3 ? `${head}；等 ${lines.length} 条` : head
}

/** 一轮对话收尾：清掉这一轮的清单缓存（下一轮由 `runTurn` 重新算，见 `turnTools`） */
function endTurnTools(): void {
  turnTools = null
  turnIndex = new Map()
}

/**
 * 一轮流式请求本身 —— **不查 `busy`**。
 *
 * 为什么和 `runTurn` 分成两个：`done{reason:'tool'}` 之后，「执行工具 → 回灌 → 续跑」
 * 整个过程要一直占着 `busy`（停止按钮得在、输入框得锁），而续跑又不能再过一遍
 * `busy` 闸门 —— 那道闸门拦的是"用户又发了一条"，不是"循环自己往下走"。
 *
 * `round` 由前端交上去（Rust 只把它回显成 `round` 事件），循环的计数权在这一侧。
 */
async function streamTurn(
  text: string,
  usedChips: CardChoice[],
  usedFiles: MountedFile[],
  round: number,
  origin: 'user' | 'auto' = 'user',
): Promise<void> {
  if (missingProvider()) return
  // C3：**只有用户真正发话的第一轮**才建 / 复用任务（续跑轮与「照做」的自动续轮都不建 ——
  // 自动续轮的 text 是机器拼的工具结果，建任务会把机器文本当「你那条消息」）。
  // 放在 provider 闸门之后：没有可用模型服务时这一轮根本没发生，不能留一条「运行中」。
  if (round === 1 && origin === 'user') beginTask(text)
  /** 本轮的 task id：`done` 可能先于 `ai_chat` 响应到达，那时全局 id 已被结算清空 */
  const turnTaskId = currentTaskId
  /**
   * F-16：这一轮的**运行坐标**。自动续轮没有 `currentTaskId`（结算后清空），
   * 但仍属于同一任务的那一次运行 —— 用会话反查任务，把 `startedAt` 固化在 turn 上。
   * 之后用户再发消息（reopen 追加新 run）时，旧提议的采纳/写回仍落回这一次。
   */
  const turnTask =
    (turnTaskId ? tasks?.tasks.value.find((t) => t.id === turnTaskId) : undefined) ??
    (streamConv.value && tasks ? tasks.findByConversation(streamConv.value) : undefined)
  const turnRunStartedAt = turnTask?.runs[turnTask.runs.length - 1]?.startedAt
  turns.value = [
    ...turns.value,
    { role: 'user', content: text, status: 'done', error: null },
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
  const token = bumpToken()
  const idx = turns.value.length - 1
  scrollDown()

  /**
   * 流的分发口。**这里只做分发，不做归并**：
   * 气泡状态交给 `applyEvent`、时间线状态交给 `applyToolEvent`（两个纯函数，各有单测），
   * 组件这层只剩"哪一帧归哪一半"。
   *
   * 收尾**只认 `done`**（契约 §2.2 的不变量）：`error` 只是"这条通道破了"，
   * 它后面一定还跟着 `done{reason:'error'}` —— 在那儿收尾，停止按钮与忙碌态才不会漏清。
   *
   * C11.2：Channel / 归一 / token 过滤已经交给 `agentStream.run`；这里收到的是
   * **一帧归一后的全部事件**（旧形状一帧可能拆成 error / text / done 多条）。
   */
  const onStreamEvents = (events: AiEvent[]): void => {
    for (const ev of events) {
      const cur = turns.value[idx]
      if (ev.t === 'toolStart' || ev.t === 'toolEnd' || ev.t === 'round') {
        turns.value[idx] = { ...cur, tools: applyToolEvent(cur.tools, ev) }
        continue
      }
      turns.value[idx] = applyEvent(cur, ev)
      if (ev.t !== 'done') continue
      const t = turns.value[idx]
      if (ev.reason === 'tool' && t.status !== 'error') {
        // 流结束了，活没干完：工具还在排队（契约 §2.2 的 `done{tool}`）。
        // **这里既不结 running 行、也不清 busy** —— `settleToolSteps` 结的是"没人会去执行"
        // 的那种情况，而这一轮恰恰有人执行（`runToolPhase` 接棒）。
        attachActions(idx)
        streamConv.value = null
        stoppable.value = true
        void runToolPhase(idx, usedChips, round, token, turnTaskId)
        scrollDown()
        continue
      }
      // 顺序不能反：`settleToolSteps` 那一行是**整轮 spread**，先结行再解析；
      // 反了就会拿着解析前的 `t` 覆盖回去，把刚解出来的动作行静默吃掉。
      turns.value[idx] = { ...t, tools: settleToolSteps(t.tools) }
      if (t.status !== 'error') attachActions(idx)
      // C3：一轮走完 —— 任务按显式事件结算（模型输出改不了状态）
      // C10：流级失败（401/429/断网等 done{reason:'error'}）也要暂停队列，不能连续烧
      const failed = t.status === 'error' || ev.reason === 'error'
      settleCurrentTask(failed ? 'failed' : 'done')
      busy.value = false
      streamConv.value = null
      stoppable.value = false
      // 这一轮到此为止：清掉本轮的工具清单缓存（下一轮由 `runTurn` 重算）
      endTurnTools()
      void sessions.refresh()
      // C10：只有正常结束才自动跑下一条；真实失败暂停，用户处理后再继续。
      // `aborted` = 用户停止：stop() 已 pause；取消产生的 error+done 不能再覆盖用户刚点的继续。
      if (failed && !run.aborted) taskQueue?.pause()
      else void dispatchQueuedTask()
    }
    scrollDown()
  }

  try {
    const messages = buildMessages(turns.value, usedChips, excerptOf, memory.entries.value)
    const supportsTools = providers.value.find((x) => x.id === providerId.value)?.supportsTools ?? false
    /**
     * 清单合并（J1 执行半）：**一轮只算一次**，续跑轮复用同一份（见 `turnTools` 的注释）。
     * 不满足条件时 `turnTools` 保持 null，下面那个三元就落回 `toolSpecs()` —— 与这笔之前逐字一致。
     */
    if (supportsTools && !turnTools) {
      turnTools = await prepareTurnTools()
      // 等待期间世界可能已经变了（新对话 / 切会话 / 组件卸载）：这一趟请求作废，别再发出去
      if (!run.isCurrent(token)) return
    }
    const r = await agentStream.run(
      {
        providerId: providerId.value,
        conversationId: conversationId.value,
        messages,
        thinking: thinking.value,
        attachments: usedFiles.map((f) => ({ name: f.name, content: f.content })),
        // F4c-1：工具清单由前端从动作白名单生成（`toolSpecs`），与 `@@act` 文字约定同一份口径。
        // 契约 §2.3（P1b）：仅在 provider 的 supportsTools 为真时附带 —— 键整条不出现 = 退回 @@act 文字约定
        // （`request::chat_body` 也把空清单当没传，两处口径一致）。
        // J1 起这张表多了已确认服务的 MCP 工具（`mergeToolLists` 合出来的那一张）。
        ...(supportsTools ? { tools: turnTools ?? toolSpecs() } : {}),
        round,
      },
      token,
      run,
      onStreamEvents,
    )
    if (!run.isCurrent(token)) {
      // 迟到响应只跳过 UI 回写，但任务账本仍要挂上这次会话（C3 的「查看会话」）
      attachTaskConversation(turnTaskId, r.conversationId)
      return
    }
    conversationId.value = r.conversationId
    // C3：把这次会话挂到任务的那次运行上（任务页的「查看会话」靠这条链接）
    attachTaskConversation(turnTaskId, r.conversationId)
    if (!r.streamEnded) {
      streamConv.value = r.conversationId
      stoppable.value = true
    }
  } catch (err) {
    if (!run.isCurrent(token)) return
    turns.value[idx] = { ...turns.value[idx], status: 'error', error: String(err) }
    // C3：发都没发出去 / 通道炸了 —— 任务记失败
    settleCurrentTask('failed')
    busy.value = false
    streamConv.value = null
    stoppable.value = false
    // 发都没发出去（多半是 gather / invoke 失败）：这一轮结束，清单缓存跟着清
    endTurnTools()
    // C10：失败不自动重试、也不自动跑下一条 —— 队列暂停，用户处理后再继续
    taskQueue?.pause()
  }
}

/**
 * 工具执行阶段（F4c-1 的闭环）。
 *
 * 顺序执行所有还在 `running` 的步骤 —— 一期**不并行**：每条动作都会写用户数据，
 * 并行会让"哪一步先落盘"变成竞态，而时间线上根本看不出来。
 *
 * 四条不变量（契约之外的补充，都落在这里）：
 * 1. **同一 `id` 只执行一次**：`toolStart` 可能因重连/重放来两次，执行前查集合。
 * 2. **失败不终止循环**：失败结果照常回灌，让模型自己决定下一步（它可能换个做法）。
 * 3. **停止立即生效**：每一步之前都查 `aborted` 与 token。已经写下去的不回滚（卡片改动
 *    走撤销栈；记忆 / 资料 / 技能的新增本就不可撤销），但绝不再往下走一步。
 * 4. **收尾只有一条路**：要么续跑（`streamTurn`），要么清掉 `busy` 并说明为什么停 ——
 *    不许出现"界面在转、实际没人干活"。
 */
async function runToolPhase(
  idx: number,
  usedChips: CardChoice[],
  round: number,
  token: number,
  turnTaskId: string | null,
): Promise<void> {
  const steps = (turns.value[idx]?.tools?.steps ?? []).filter((s) => s.step === 'running')
  const results: ToolResult[] = []
  const executed = new Set<string>()
  // F-18：产物来源的运行坐标要在 await 之前固化（回来时 turns 可能已被整份换掉）
  const runStartedAt = turns.value[idx]?.runStartedAt
  for (const s of steps) {
    if (!run.isCurrent(token) || run.aborted) break
    if (executed.has(s.id)) continue
    executed.add(s.id)
    /**
     * C2 / C2.2 审批闸门（2026-11-30 / 12-01）：**写与外部逐次确认**。
     * 判定与执行都在 `toolExec`：`runStep(step, ask)` 自己按注册表判断要不要点头，
     * 需要时**必定**先 `await ask`（拒绝 / 撤回一律不执行）。这里只负责「怎么问」：
     * 落 pending、等用户按钮、批准后回 running。**不能跳过问的环节** —— 执行器不给那条路。
     *
     * 只读工具（`context.read`）照旧自动执行 —— 用户不该为看一眼点五次。
     * 拒绝**不终止**这一批：拒绝结果照常回灌（与工具失败同一条通道），模型可以换个做法。
     * 这与 `@@act` 批量「首败即停」是两种语义，别混；
     * `@@act` 那条路（`runActs`）不经这里：用户点过「照做」= 整批批准，不二次弹确认。
     */
    let askedAborted = false
    let askWaitMs = 0
    /** C4.1：这一步实际走了哪条审批结果 —— 没被问过 = 只读自动；问过 = 允许 / 拒绝 */
    let askDecision: TraceDecision = 'auto'
    const ask = async (): Promise<boolean> => {
      setToolStepState(idx, s.id, 'pending')
      const waitFrom = Date.now()
      const ok = await waitApproval(s.id)
      askWaitMs += Date.now() - waitFrom
      // 等答案期间被顶掉 / 按了停止：既不执行，也不补 ToolEnd（收尾统一由 stop 路径结算）
      if (!run.isCurrent(token) || run.aborted) {
        askedAborted = true
        return false
      }
      askDecision = ok ? 'allowed' : 'denied'
      if (ok) setToolStepState(idx, s.id, 'running')
      return ok
    }
    const runFrom = Date.now()
    const r = await executeToolStep(s, ask)
    // C4：纯执行耗时（扣除等用户确认的时间）；结果正文不复制，只记审计轨迹
    const elapsedMs = toolElapsedMs(runFrom, Date.now(), askWaitMs)
    /**
     * C4（reviewer I-2c）：**这一条已经真的执行了** —— 即使随后发现这一轮被顶掉，
     * 审计也必须落账（否则副作用在、轨迹却没了）。等待审批期间被顶掉的（未执行）
     * 不记。归因优先用本轮 task id，`done` 先于会话 id 回来的时序也不丢。
     */
    if (!askedAborted) {
      const convId = streamConv.value ?? sessions.activeId.value
      // C4.1：来源 / 风险 / 审批策略 / 实际审批结果一起入账（旧档四字段照旧可读）
      const entry = toolEntryOf(s.name)
      const trace: ToolTrace = {
        name: s.name,
        argsHint: toolArgsHint(s.args) ?? '',
        ok: r.ok,
        ms: elapsedMs,
        source: entry?.source ?? MCP_TOOL_META.source,
        risk: entry?.risk ?? MCP_TOOL_META.risk,
        approval: entry?.approval ?? MCP_TOOL_META.approval,
        decision: askDecision,
        ...(r.ok || !r.error ? {} : { error: redactTraceError(r.error) }),
      }
      if (turnTaskId) tasks?.recordToolForTask(turnTaskId, trace)
      else if (convId) tasks?.recordTool(convId, trace)
      // C7：原生工具写成功时同样落产物
      const artifact = r.ok && r.action ? artifactOf(r.action) : null
      if (artifact && tasks) {
        const meta = {
          via: 'tool' as const,
          tool: s.name,
          ...(runStartedAt !== undefined ? { runStartedAt } : {}),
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
     * `executeToolStep` 现在会 `await`（MCP 调用是一次真 IPC，可能几秒）—— **回来之后
     * 世界可能已经变了**，两种变化要分开处理，混成一条判据会各自错一半：
     *
     * ① **这一轮被顶掉了**（`token` 前移：新对话 / 切会话 / 卸载）：`turns` 已被整份换掉，
     *    还按 `idx` 写回去就是写进别人的对话里（`turns.value[idx]` 甚至可能是 undefined，
     *    spread 出一行没有 role 的幽灵气泡）。所以结果**丢弃**，一步都不再走。
     * ② **用户按了停止**（`token` 没变、`aborted` 为真）：这一步**已经跑完了**，
     *    副作用就在那儿（写进去的账、发出去的命令都收不回）。此时不记这一行，用户会看到
     *    「这一步没拿到结果」—— 那是假的。所以如实记下来，然后立刻停手：
     *    不再执行下一步、也不再回灌续跑（下面的 `if (run.aborted)` 收尾）。
     */
    if (!run.isCurrent(token)) break
    results.push(r)
    // 回写时间线：这一步的结论。仍走 `applyToolEvent`，不另造一条写状态的路
    const cur = turns.value[idx]
    turns.value[idx] = {
      ...cur,
      tools: applyToolEvent(cur.tools, { t: 'toolEnd', id: r.id, ok: r.ok, result: r.result, error: r.error }),
    }
    if (run.aborted) break
  }

  // 被新对话顶掉：那一轮已经收过尾，这里什么都不许动
  if (!run.isCurrent(token)) return
  if (run.aborted) {
    finishToolPhase(idx)
    return
  }
  if (!results.length) {
    // `done{tool}` 却一条可跑的都没有 —— 这种事只会发生在 Rust 侧已经逐条拒收之后
    // （工具名不在这次提供的清单里，`ToolEnd{ok:false}` 已经到过了）。那些行在时间线上
    // 就是明摆着的失败，再补一句 notice 只是噪音；**关键是别空转**（不再发请求）。
    // C3.1：这一轮没有任何可执行步骤 ⇒ 任务记失败（不能留在「运行中」）。
    finishToolPhase(idx, 'failed')
    return
  }
  if (round >= MAX_TOOL_ROUNDS) {
    // 用尽：把话说明白，**不再发请求** —— 放开就是模型自己跟自己聊，
    // 把上下文和账单一起撑爆（这也是单源里那个 4 的来由）
    notice.value = `工具已经连续用了 ${round} 轮，到上限了（最多 ${MAX_TOOL_ROUNDS} 轮）—— 先停在这儿，做过的都留着了`
    // C3.1：轮次用尽 = 这次委托没走到收尾答复 ⇒ 任务记失败
    finishToolPhase(idx, 'failed')
    return
  }
  await streamTurn(toolResultText(results.map(toolResultLine)), usedChips, [], round + 1)
}

/** 工具阶段的收尾（三条"不再续跑"的路共用）：结掉剩余 running 行、清 busy、刷历史 */
function finishToolPhase(idx: number, status: 'failed' | null = null): void {
  // C3.1（reviewer C-1）：工具阶段的两条**正常终止**路径（无可执行步骤 / 轮次用尽）
  // 也必须结算任务 —— 否则任务永远停在「运行中」。aborted 那条已在 `stop()` 里记过
  // 「已停止」，这里传 null 不重复结算（settleTask 本身也幂等）。
  if (status) settleCurrentTask(status)
  turns.value[idx] = { ...turns.value[idx], tools: settleToolSteps(turns.value[idx].tools) }
  busy.value = false
  streamConv.value = null
  stoppable.value = false
  // 这一轮到此为止（三条收尾路径都不续跑）：清掉本轮的工具清单缓存
  endTurnTools()
  void sessions.refresh()
  // C10：失败 / 停止都不自动跑下一条；只有正常结束才交回 dispatch（见 done 分支）
  if (status || run.aborted) taskQueue?.pause()
}

/**
 * 执行一步工具调用 → 一步的结算。**不抛**（异常一律折成 `ok:false`）。
 *
 * C2.1 起这里只是**委托**：分流（MCP / 本地 / 未知名）、校验闸门、参数快照、截断与人话
 * 失败全在 `toolExec.createToolExecutor` 的唯一路由里 —— 组件不再直调写入口或 MCP 通道。
 * C2.2 起审批也在这条路由里：`runStep(step, ask)` 需要点头时必定先 `await ask`。
 */
async function executeToolStep(s: ToolStep, ask: ToolAsk): Promise<ToolResult> {
  return toolRunner.runStep(s, ask)
}

async function send(): Promise<void> {
  const text = draft.value.trim()
  // C9 安全回执 M-1：会话正在载入时不许发 —— 否则 beginTask 读到的是旧 activeId，
  // 而随后的 `lastLoaded` 又会 bumpToken 把这一轮掐掉（消息与任务两边都对不上）。
  // 用 `loadingConversation` 而不是 `loading`：后者是列表刷新，语义不同。
  if (!text) return
  /**
   * C10：当前任务在跑时再发一条 = **排队为新任务**（独立会话 + 独立 Task）。
   * 摘要等非流式 busy 不接队列；引用 / 附件不排队（不把正文写进队列文档）。
   */
  if (busy.value || sessions.loadingConversation.value) {
    if (!busy.value || !stoppable.value || !taskQueue) {
      if (busy.value && taskQueue) notice.value = '这一轮还在准备，稍后再排队'
      return
    }
    if (chips.value.length || files.value.length) {
      notice.value = '排队暂不支持引用卡片或附件：等当前任务结束再发'
      return
    }
    if (!taskQueue.enqueue({ goal: text, providerId: providerId.value, thinking: thinking.value })) {
      notice.value = `队列已满（最多 ${TASK_QUEUE_MAX} 条）：等前面跑完再排`
      return
    }
    draft.value = ''
    picker.value = []
    // 自动暂停（遮罩等）可以被入队解除；用户手动暂停 / 失败暂停必须显式继续
    if (!taskQueue.manualPaused.value) taskQueue.resume()
    notice.value = taskQueue.paused.value
      ? `已排队：第 ${taskQueue.items.value.length} 位（队列暂停中，点「继续队列」执行）`
      : `已排队：第 ${taskQueue.items.value.length} 位`
    return
  }
  const usedChips = chips.value.slice()
  const usedFiles = files.value.slice()
  draft.value = ''
  chips.value = []
  picker.value = []
  notice.value = ''
  await runTurn(text, usedChips, usedFiles)
}

/** C10：串行调度 —— 当前轮真正结束后才取下一项；切会话 / 停止 / 卸载一律暂停。 */
let queueDispatching = false
/** 组件卸载后旧实例的 finally 不许再碰共享队列（否则会和返回后的新实例并发 drain） */
let dockDisposed = false
async function dispatchQueuedTask(): Promise<void> {
  if (dockDisposed || !taskQueue || queueDispatching) return
  // 遮罩是 level-trigger 硬门闩：不依赖 watch 是否看到某次 false→true 跳变
  if (overlayOpen?.value) {
    taskQueue.pause(false)
    return
  }
  const gate = queueGate({
    busy: busy.value,
    loadingConversation: sessions.loadingConversation.value,
    paused: taskQueue.paused.value,
    depth: taskQueue.items.value.length,
    resumeArmed: resumeTaskId !== null || (taskResume?.value ?? null) !== null,
  })
  if (gate) {
    // 载入中 / C9 交接未消费：不能自动调度，但必须把 UI 拉回「暂停」而不是假装在跑
    if (gate === 'loading' || gate === 'resume_armed') {
      taskQueue.pause()
      notice.value =
        gate === 'loading' ? '会话载入中：队列已暂停' : '先发送接续任务，再继续队列'
    }
    return
  }
  const item = taskQueue.peek()
  if (!item) return
  const provider = providers.value.find((p) => p.id === item.providerId)
  if (!provider) {
    taskQueue.pause()
    notice.value = '队列已暂停：这条任务的模型服务不存在了；请在队列条删除后重新发送'
    return
  }
  queueDispatching = true
  try {
    taskQueue.takeNext()
    // 每条排队任务 = 新会话（独立 Task）；startNew 的 epoch watcher 会重置上一轮状态
    sessions.startNew()
    await nextTick()
    providerId.value = provider.id
    thinking.value = item.thinking
    const left = taskQueue.items.value.length
    notice.value = left ? `队列执行中，还有 ${left} 条` : null
    await runTurn(item.goal, [], [])
  } finally {
    queueDispatching = false
    // 普通 done 时，done 回调里的 dispatch 会因为 `queueDispatching` 还被占着而跳过；
    // 这里在 finally 补一脚，链式队列才可能跑第 3 条及以后。
    // 卸载后的旧实例不许补这一脚：共享队列会由返回后的新实例接管。
    if (!dockDisposed) void dispatchQueuedTask()
  }
}

/** 用户点「继续队列」：只放开 paused，真正取下一项仍要过 dispatch 的门闩 */
function resumeQueue(): void {
  if (!taskQueue) return
  taskQueue.resume()
  void dispatchQueuedTask()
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

/** 找卡片段：关键词前后各留 `ACTION_SEARCH_RADIUS` 字，超出两端画省略号 */
function snippetAround(text: string, at: number, len: number): string {
  const from = Math.max(0, at - ACTION_SEARCH_RADIUS)
  const to = Math.min(text.length, at + len + ACTION_SEARCH_RADIUS)
  return `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`
}

/** 一条可搜的东西（v1.7）：来源前缀 + 名字 + 全文 */
interface Searchable {
  /** 展示名（资料名 / 技能名 / 卡名） */
  label: string
  /** 来源前缀：「资料」/「技能」；卡片留空（卡名本身已经说明了） */
  source: string
  /** 全文 —— 匹配用 */
  text: string
}

/**
 * 按内容找东西（v1.6 找卡 → v1.7 找我的东西）：**卡片 / 资料 / 技能**三类一起搜，
 * 多个词**全部命中**才算（AND，大小写不敏感）；每条给「来源 + 名字 + 关键词前后一小段」。
 * 最多 `ACTION_SEARCH_MAX` 条，超了明说还有几条没列 —— 找东西是为了定位，不是读完。
 * **只读**：与读类其他分支一样不写任何东西。
 */
function searchMine(query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const cards = cardChoices(store.doc.value.items, (m) => E.findModule(store.reg, m)?.title ?? m)
  const all: Searchable[] = [
    ...knowledge.docs.value.map((d) => ({ label: d.name, source: '资料', text: d.text })),
    ...skills.skills.value.map((s) => ({ label: s.name, source: '技能', text: s.text })),
    ...cards.map((c) => ({ label: c.label, source: '', text: fullContentFor(c, cardDataApi.state) })),
  ]
  const hits: string[] = []
  for (const it of all) {
    const hay = it.text.toLowerCase()
    const name = it.label.toLowerCase()
    // 每个词都要出现（内容里或名字里，大小写不敏感）
    if (!words.every((w) => hay.includes(w) || name.includes(w))) continue
    // 片段锚点取最早出现的那个词（只在名字里对上时用说明句）
    let at = -1
    let len = 0
    for (const w of words) {
      const i = hay.indexOf(w)
      if (i >= 0 && (at < 0 || i < at)) {
        at = i
        len = w.length
      }
    }
    const snippet = at >= 0 ? snippetAround(it.text, at, len) : '（名字对得上，里面没有可读正文）'
    hits.push(`${it.source ? `${it.source}「${it.label}」` : it.label}：「${snippet}」`)
  }
  const shown = hits.slice(0, ACTION_SEARCH_MAX)
  if (hits.length > shown.length) shown.push(`（另有 ${hits.length - shown.length} 条也提到了，没列出来）`)
  return shown
}

/**
 * 读类动作的执行体（第十六笔起；第十八笔起可带 instanceId 定点读第二实例；
 * 第十九笔起可带 moduleIds 一次读一组、full 读全卡不截断；第二十笔起可带 query 按内容找东西；
 * 第二十三笔起可带 docId / skillId 单读一份资料 / 一条技能）：
 * **只取不写**，走与 `@卡片` 同一套读路径。
 * query = 按内容找东西（卡片 / 资料 / 技能，多词全部命中才算）；无 query / moduleId /
 * instanceId / moduleIds / docId / skillId = 版面清单（卡 / 资料 / 技能三类，各带 id）；
 * 有 moduleIds = 一组卡（一条结果消息逐张列出）；有 instanceId = 那一张实例的摘录；
 * 有 moduleId 无 instanceId = 那张卡第一实例的摘录；有 docId / skillId = 那份资料 / 那条技能
 * （资料走 `docExcerpt` 同口径、技能走 `skillExcerpt` 全文）。默认走 `excerptFor`（单条封顶
 * `ACTION_READ_MAX`）；`full` 走 `fullContentFor` / `ACTION_READ_FULL_MAX`（超长注明全文字数）。
 * 版面上没有那张卡 / 那份资料 / 那条技能 ⇒ 抛（首败即停会把它写进结果）。
 */
function readContext(a: {
  moduleId?: string
  instanceId?: string
  moduleIds?: string[]
  full?: boolean
  query?: string
  docId?: string
  skillId?: string
}): string {
  const cards = cardChoices(store.doc.value.items, (m) => E.findModule(store.reg, m)?.title ?? m)
  // v1.7 按内容找东西：三类来源一起搜，与「读某一张」互斥，回喂一条
  if (a.query) return searchMine(a.query).join('\n') || `卡片、资料、技能里都没有写到「${a.query}」的`
  // v1.8 单读资料 / 技能：与读卡互斥（纯层已拦），id 是资料 / 技能自己的 id
  if (a.docId) {
    const d = knowledge.docs.value.find((x) => x.id === a.docId)
    if (!d) throw new Error(`版面上没有「${a.docId}」这份资料（可能刚被删了）`)
    const text = docExcerpt(d, a.full ? ACTION_READ_FULL_MAX : ACTION_READ_MAX).trim()
    return text || '这份资料里没有可读的文字内容'
  }
  if (a.skillId) {
    const s = skills.skills.value.find((x) => x.id === a.skillId)
    if (!s) throw new Error(`版面上没有「${a.skillId}」这条技能（可能刚被删了）`)
    const text = skillExcerpt(s).trim()
    if (!text) return '这条技能里没有可读的文字内容'
    return text.length > ACTION_READ_FULL_MAX ? `${text.slice(0, ACTION_READ_FULL_MAX)}…（全文共 ${text.length} 字）` : text
  }
  if (!a.moduleId && !a.instanceId && !a.moduleIds) {
    // v1.8 版面清单三类一起列：卡 / 资料 / 技能，各带 id（读资料用 docId、读技能用 skillId）
    const lines: string[] = []
    if (cards.length) lines.push(`卡：${cards.map((c) => `${c.label}（id ${c.id}）`).join('、')}`)
    const docs = knowledge.docs.value
    if (docs.length) lines.push(`资料：${docs.map((d) => `「${d.name}」（id ${d.id}）`).join('、')}`)
    const sk = skills.skills.value
    if (sk.length) lines.push(`技能：${sk.map((x) => `「${x.name}」（id ${x.id}）`).join('、')}`)
    return lines.length ? lines.join('\n') : '版面上没有卡，也没有资料和技能'
  }
  const cap = a.full ? ACTION_READ_FULL_MAX : ACTION_READ_MAX
  const readOne = (c: CardChoice): string => {
    const text = (a.full ? fullContentFor(c, cardDataApi.state) : excerptFor(c, cardDataApi.state)).trim()
    if (!text) return `${c.label}：这张卡里没有可读的文字内容`
    return text.length > cap ? `${text.slice(0, cap)}…（全卡共 ${text.length} 字）` : text
  }
  if (a.moduleIds) {
    return a.moduleIds
      .map((id) => {
        const c = cards.find((x) => x.module === id)
        if (!c) throw new Error(`版面上没有「${titleOf(id) ?? id}」这张卡`)
        return `${titleOf(id) ?? id}：${readOne(c)}`
      })
      .join('\n')
  }
  const c = a.instanceId ? cards.find((x) => x.id === a.instanceId) : cards.find((x) => x.module === a.moduleId)
  if (!c) throw new Error(`版面上没有「${titleOf(a.moduleId ?? a.instanceId ?? '') ?? a.instanceId ?? a.moduleId}」这张卡`)
  return readOne(c)
}

/** 流正常收尾时把动作行解析出来；剥掉动作行之后的正文才是给人看的（坏行也留着，界面要说） */
function attachActions(i: number): void {
  const t = turns.value[i]
  if (!t || t.role !== 'assistant' || !t.content) return
  const r = parseActions(t.content, actionCtx())
  if (!r.actions.length && !r.bad.length) return
  // 动作计划（F-16）：步骤已内联在 `r.actions` 里，这里只带上"哪一段是计划"的位置
  turns.value[i] = {
    ...t,
    content: r.clean,
    actions: r.actions,
    badActions: r.bad,
    actionsState: 'pending',
    ...(r.plan ? { plan: r.plan } : {}),
  }
}

/**
 * 动作校验的上下文（纯层要的那几个量）。提议解析与工具调用**共用这一份** ——
 * 两处各建一份，迟早出现"文字约定能过、工具调用过不了"这种只有模型才碰得到的偏差。
 */
function actionCtx(): ActionContext {
  return {
    moduleIds: store.reg.map((m) => m.id),
    today: localDay(new Date()),
    instances: store.doc.value.items.map((it) => ({ id: it.id, module: it.module ?? it.id })),
    docIds: knowledge.docs.value.map((d) => d.id),
    skillIds: skills.skills.value.map((x) => x.id),
    // v1.9：标题清单与 context.read 回喂同一份 cardChoices（标签串同源，模型抄标题不会抄错）
    titles: cardChoices(store.doc.value.items, (m) => E.findModule(store.reg, m)?.title ?? m).map((c) => ({
      title: c.label,
      moduleId: c.module,
      ...(c.id !== c.module ? { instanceId: c.id } : {}),
    })),
  }
}

/**
 * 执行一条**已校验**的动作，返回它的产出（读类动作才有）。
 *
 * **唯一的写入口**：提议「照做」与工具调用两条路都走它。两条路各写一份，
 * 就会出现"照着做能撤销、工具做的撤不掉"这种最难查的分叉 —— 底下的**卡片类**
 * `write*` 都进内容历史，撤销栈才认得。记忆 / 资料 / 技能走各自清单的存储
 * （v1.3 起 memory 如此，v1.10 起资料 / 技能同款：不进撤销栈，删除走清单里的两步）——
 * 这是既有取舍，别在这里替它们另造一层，也别让两条路各写各的。
 *
 * 失败一律 `throw`（不返回错误值）：调用方是 `runActions` / `runOneAction`，
 * 它俩把异常转成 `ok:false` 并继续/中止，那是它们的事。
 */
function writeAction(a: AiAction): string | undefined {
  // 多实例定点：instanceId 先解析成板上那个 item 的 (module, instance)，找不到就如实报错
  const instId = 'instanceId' in a ? a.instanceId : undefined
  const inst = instId ? store.doc.value.items.find((it) => it.id === instId) : undefined
  if (instId && !inst) throw new Error(`它想定点写到「${instId}」，但版面上没有这张卡（可能刚被删了）`)
  const mId = inst ? inst.module ?? inst.id : undefined
  if (a.type === 'addCard') store.add(a.moduleId, 0, 0, a.variant)
  else if (a.type === 'todo.add') cardDataApi.addTodo(a.text, mId, instId)
  else if (a.type === 'ledger.add') cardDataApi.addLedger(a.date, a.cents, a.category, a.note ?? '', mId, instId)
  else if (a.type === 'sticky.append') {
    // 追加不覆盖：便签是用户的原文，AI 只往上添
    const cur = stickyOf(cardDataApi.state, mId, instId)
    writeSticky(cardDataApi.state, mId, instId, cur ? `${cur}\n${a.text}` : a.text)
  } else if (a.type === 'countdown.set') {
    writeCountdown(cardDataApi.state, mId, instId, { label: a.label, date: a.date })
  } else if (a.type === 'habit.check') {
    // 幂等：今天已打过就不重复加
    const h = habitOf(cardDataApi.state, mId, instId)
    writeHabit(cardDataApi.state, mId, instId, {
      name: h.name,
      days: [...new Set([...h.days, localDay(new Date())])].sort(),
    })
  } else if (a.type === 'todo.done') {
    // 第四十一笔「跨卡批处理」：勾掉这张卡**第一条没做完**的待办。
    // 幂等语义：全都做完了 = 用户的目标已经达成，安静成功（不报「没有待办」的错）
    const open = todosOf(cardDataApi.state, mId, instId).find((t) => !t.done)
    if (open) cardDataApi.toggleTodo(open.id, mId, instId)
  } else if (a.type === 'todo.done_many' || a.type === 'habit.check_many') {
    // 批量：titles 已在纯层折成 instanceIds（标题对不上的整条都被拒了，到这里每条都有效）。
    // id 可能是实例 id 也可能是模块 id（单实例折叠的产物）—— 逐条解，与写入口头部同口径。
    const today = localDay(new Date())
    for (const cardId of a.instanceIds) {
      const it = store.doc.value.items.find((x) => x.id === cardId)
      const oneId = it?.id
      const oneM = it ? it.module ?? it.id : cardId
      if (a.type === 'todo.done_many') {
        const open = todosOf(cardDataApi.state, oneM, oneId).find((t) => !t.done)
        if (open) cardDataApi.toggleTodo(open.id, oneM, oneId)
      } else {
        const h = habitOf(cardDataApi.state, oneM, oneId)
        if (!h.days.includes(today)) {
          writeHabit(cardDataApi.state, oneM, oneId, {
            name: h.name,
            days: [...h.days, today].sort(),
          })
        }
      }
    }
  } else if (a.type === 'memory.add') {
    const rejected = memory.add(a.text)
    if (rejected.length) throw new Error(rejected.join('；'))
  } else if (a.type === 'knowledge.add') {
    // v1.10：走资料自己的入库闸门（同名 / 份数 / 空 / 二进制都在 addDocs 里）——
    // 拒收理由逐条回给回喂那条消息，不在这里另写第二套判据
    const rejected = knowledge.add([{ name: a.name, text: a.text }])
    if (rejected.length) throw new Error(rejected.join('；'))
  } else if (a.type === 'skill.add') {
    // v1.10：同款 —— 技能闸门（同名 / 名字帽 / 正文帽 / 二进制）在 addSkills 里
    const rejected = skills.add([{ name: a.name, text: a.text }])
    if (rejected.length) throw new Error(rejected.join('；'))
  } else if (a.type === 'context.read') {
    return readContext(a)
  } else if (a.type === 'task.current') {
    // A1 只读：**以当前会话为准**解析任务（`@@act` 的「照做」发生在流结束、任务已结算之后，
    // currentTaskId 已被清空；只信临时指针会对这类 provider 一直说「没有任务」）。
    // 会话 id 兜底：本轮流 → 坞当前会话 → 最后才回落到本轮临时指针；找不到就如实说。
    const convId = streamConv.value ?? sessions.activeId.value
    const list = tasks?.tasks.value ?? []
    const found =
      (convId && tasks ? tasks.findByConversation(convId) : undefined) ??
      pickCurrentTask(actTaskId ?? currentTaskId, list)
    return taskSummary(found)
  } else if (a.type === 'task.plan') {
    // C5：计划写的是任务账本，不写用户卡片内容。按当前会话找任务；
    // `done{tool}` 可能先于 `ai_chat` 响应（会话 id 未挂），回落到本轮临时 task id / @@act 轮次 id。
    const convId = streamConv.value ?? sessions.activeId.value
    const found =
      (convId && tasks ? tasks.findByConversation(convId) : undefined) ??
      (tasks ? pickCurrentTask(actTaskId ?? currentTaskId, tasks.tasks.value) : undefined)
    if (!found || !tasks) throw new Error('这条会话还没有任务，计划无处可放')
    tasks.setPlan(found.id, a.steps)
    return `计划已更新（${a.steps.length} 步）`
  }
  return undefined
}

/**
 * **唯一执行路由**（C2.1，reviewer I-2；C2.2 审批成为入口前置条件）：组件只在这里把
 * 「写入口」与「MCP 通道」交给执行层一次 —— 之后不再有写入口 / MCP 通道的直调。
 * 判定、审批、执行、结算都在 `toolExec` 里，组件只剩 `await` 与界面。
 */
const localToolNames = toolSpecs().map((t) => t.name)
const toolRunner = createToolExecutor({
  route: (name) => routeToolCall(name, localToolNames, turnIndex),
  actionCtx,
  apply: writeAction,
  mcpCall: mcpExec.callTool,
})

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
function runActs(i: number): void {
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
    currentTaskId
  if (t.plan && planTaskId && tasks) tasks.adoptPlan(planTaskId, planStepsOf(t), t.runStartedAt)
  const tracedApply = (a: AiAction): string | void | undefined => {
    const from = Date.now()
    let ok = false
    let failure: string | null = null
    try {
      const out = toolRunner.apply(a)
      ok = true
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
        }
        // 优先按本轮 task id 记：会话 id 可能还没挂上（done 先于 ai_chat 响应）
        if (turnTaskId) tasks.recordToolForTask(turnTaskId, trace)
        else if (convId) tasks.recordTool(convId, trace)
        // C7：成功的写入同时落一条产物标签（读 / 计划不算产物）
        const artifact = ok ? artifactOf(a) : null
        if (artifact) {
          const meta = {
            via: 'act' as const,
            ...(entry?.wireName ? { tool: entry.wireName } : {}),
            ...(t.runStartedAt !== undefined ? { runStartedAt: t.runStartedAt } : {}),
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
  actTaskId = turnTaskId
  const r = (() => {
    try {
      return runActions(t.actions, tracedApply)
    } finally {
      actTaskId = null
    }
  })()
  const note = actionsNote(t.actions, r)
  const actSteps = actStepStatuses(t.actions, r)
  // 计划逐步写回：**状态来自同一份 `actSteps`**（不另算一遍），计划的一段对应批次的一段
  if (t.plan && planTaskId && tasks) {
    const slice = actSteps.slice(t.plan.start, t.plan.start + t.plan.count)
    tasks.updatePlan(
      planTaskId,
      slice.map(planStatusOf),
      slice.map((s) => (s === 'fail' && r.error ? redactTraceError(r.error) : null)),
      t.runStartedAt,
    )
  }
  turns.value[i] = { ...t, actionsState: 'done', actionsNote: note, actSteps }
  // v1.2（agent 循环）：把逐条结果回喂给模型，让它接着往下办。**只续这一轮** ——
  // 它再提议，还是要等下一次点头（循环由"确认"这件事自然限流）。
  void runTurn(
    actionResultText(actionResultLines(t.actions, r, (a) => actionLabel(a, idLabel, instanceLabelOf))),
    t.usedChips ?? [],
    [],
    'auto',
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
  if (missingProvider()) return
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
    // 新对话/卸载会让 token 前移：那时这轮已作废，别再动 busy（它属于下一轮）
    if (run.isCurrent(token)) {
      busy.value = false
      // C10：摘要结束也要给队列一次机会（resume 可能发生在摘要窗口里）
      void dispatchQueuedTask()
    }
  }
}

async function stop(): Promise<void> {
  // C10：用户按停止 = 停当前任务并暂停队列（不能停完立刻又跑下一条）
  taskQueue?.pause()
  // 先立牌子再取消：F4c-1 起工具是在流结束之后执行的，那时已经没有在跑的请求可取消，
  // 只有这个标志能拦住「执行下一步」和「回灌续跑」（`runToolPhase` 每步都查它）。
  run.abort()
  // C2：正停在「等你允许」的那一步也要收尾 —— 不主动 resolve，那个 await 会一直挂着
  flushApprovals()
  // C3：用户主动停下 = 任务记「已停止」（不是失败：失败是通道 / 服务的问题）
  settleCurrentTask('cancelled')
  const id = streamConv.value
  if (!id) return
  // C9：取消是异步的；若期间用户开了新对话（token 已前移），失败提示不许写进新会话
  const token = run.token
  try {
    await invoke('ai_chat_cancel', { conversationId: id })
  } catch (err) {
    if (run.isCurrent(token)) notice.value = String(err)
  }
}

/**
 * C9：两个「新对话」入口（坞头部 / 会话栏）共用的会话重置。
 * **不调 `sessions.startNew()`** —— 本函数会被 `newChatEpoch` watcher 调用，再调会递归。
 */
function resetConversationState(): void {
  if (busy.value) void stop()
  bumpToken()
  // C3：新对话 = 下一条任务；旧任务已经在上一轮结算过（没结算的由 stop 收）
  currentTaskId = null
  // C9：上一屏的「继续」意图与未改写草稿一并作废
  resumeTaskId = null
  resumeConvId = null
  if (resumeText && draft.value === resumeText) draft.value = ''
  resumeText = ''
  turns.value = []
  chips.value = []
  picker.value = []
  // 附件属于"这次对话"：新开一条就该清空（思考档位是偏好，留着）
  files.value = []
  streamConv.value = null
  busy.value = false
  stoppable.value = false
  notice.value = ''
}

function newConversation(): void {
  // C10：手动新对话 = 队列暂停（与「停止」同一条语义）
  taskQueue?.pause()
  resetConversationState()
  // C9：走共享入口（会递增 epoch），会话栏与坞头部两个「新对话」同一条清理链
  sessions.startNew()
  void nextTick(() => composerRef.value?.focus())
}

onBeforeUnmount(() => {
  dockDisposed = true
  // 组件被撤掉（切视图/开设置）还在流式：**不自动取消** —— 用户只是打开了设置，
  // 回来时回答应该还在。迟到的帧由 token 挡住写入。
  bumpToken()
  // C3：但任务不能永远挂着「运行中」—— 这一轮对前端到此结束，如实记「已停止」
  settleCurrentTask('cancelled')
  // C10：执行器卸载 = 队列暂停；但**冷启动的瞬态挂载/卸载**（视图还没落定、队列空）
  // 不该留下「用户手动暂停」的闩。只有真的跑过东西或队列里还有待跑项才 pause。
  if (busy.value || streamConv.value || (taskQueue?.items.value.length ?? 0) > 0) {
    taskQueue?.pause()
  }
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
        <button class="link" data-chat-new title="开一段新对话" @click="newConversation">新对话</button>
        <button v-if="!full" class="link" data-chat-collapse title="收起（Esc）" @click="collapse">收起</button>
      </header>

      <!-- 会话层错误也要在坞上看得见（reviewer I-2）：读某次对话失败时用户人被切到这一页，
           而会显示 `sessions.error` 的会话栏在真实页上整块 `v-show` 隐藏 ⇒ 不在这儿说就等于没说 -->
      <p v-if="sessions.error.value" class="err" data-chat-load-error>{{ sessions.error.value }}</p>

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
        :provider-model="providerModel"
        :usage="usage"
        :history-note="historyNote"
        :perm-line="permLine"
        :files-note="filesNote"
        :can-summarize="canSummarize"
        :notice="notice"
        :queue="taskQueue?.items.value ?? []"
        :queue-paused="taskQueue?.paused.value ?? true"
        @update:draft="draft = $event"
        @update:thinking="thinking = $event"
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
