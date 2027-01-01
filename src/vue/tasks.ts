/**
 * 任务账本（通用 agent 应用转型 C3，2026-11-30）。正本 `docs/design/AGENT-APP-PIVOT.md` §3.1。
 *
 * 为什么不塞进 `ai/history`：会话是 **transcript**（Rust 单写、`ai_history_clear` 会整份清空），
 * 任务是**状态**（目标 / 状态 / 运行）。两者寿命不同：清空聊天历史不该把任务一起清掉。
 *
 * 基数：**1 条任务 = 1 个主会话 + N 次 runs**。链接方向只从 Task → Conversation
 * （存 `conversationId`），**不改 history 的 schema**。
 *
 * 状态机（纯函数、事件驱动；模型输出不能直接改状态）：
 *
 *   running → done / failed / cancelled
 *
 * 只认显式事件：`settleTask` 只在 `running` 上生效，重复结算幂等。
 * `awaiting_approval`（正本 §3.1 里的中间态）**v1 不落账本**：审批等待发生在一次运行内部，
 * 记进账本会造出第二个真相源；它只在消息的时间线上可见。登记见 §12.118「没做的就写没做」。
 *
 * `owner` / `revision` / `externalRunId` 是**给节点执行预留的字段**：v1 只读不清，
 * 将来任务权威在节点时靠它们做双向同步，避免「界面说跑着、节点说没跑」。
 */

import { sanitizePlan, setPlanStatuses, type PlanStep, type PlanStepStatus } from './plan'
import type { TraceDecision } from './toolTrace'
import type { ToolApproval, ToolRisk, ToolSource } from './toolRegistry'

export const TASKS_DOC_KEY = 'modulo.tasks.v1'
/** 账本上限：超了按 `updatedAt` 丢最旧的（任务不是日志，留太多只是噪音） */
export const TASKS_MAX = 50
/** 单条任务最多留几次运行（重试的历史） */
export const TASK_RUNS_MAX = 10
/** 单次运行最多留多少条工具轨迹（环形保留最近） */
export const TASK_RUN_TOOLS_MAX = 20
/** 单次运行记住多少个成功工具名（环形轨迹被挤掉后，验收仍有证据；去重后封顶） */
export const TASK_RUN_OK_TOOLS_MAX = 32
/** 读取旧台账时的扫描上限：损坏文件塞十万条也只走最后 200 条 */
const TOOL_TRACE_SCAN_MAX = 200
/** 工具名 / 参数摘要的展示上限（摘要只用于审计，不存结果正文） */
export const TOOL_TRACE_NAME_MAX = 64
export const TOOL_TRACE_HINT_MAX = 80
/** F-23 v2：内置 / MCP 工具的结果摘要上限（比参数摘要略宽；仍不存正文） */
export const TOOL_TRACE_RESULT_MAX = 160
/** F-27：本机内置工具的结果正文上限（MCP / 外部来源仍只存摘要） */
export const TOOL_TRACE_BODY_MAX = 2000
/** 目标（首条消息）截到多少字 —— 任务页一行放得下 */
export const TASK_GOAL_MAX = 200
/** C5：任务计划最多几步 / 每步标题上限（计划是给人看的，不写正文） */
export const TASK_PLAN_STEPS_MAX = 12
export const TASK_PLAN_TITLE_MAX = 120
/** C7：任务产物账本上限 / 单条标签上限（只记「产出了什么」，不复制结果正文） */
export const TASK_ARTIFACTS_MAX = 30
export const TASK_ARTIFACT_KIND_MAX = 48
export const TASK_ARTIFACT_LABEL_MAX = 120
/** 产物来源的工具名帽（注册表 wire 名最长 64） */
export const TASK_ARTIFACT_TOOL_MAX = 64
/** F-21：产物目标 id 帽（实例 id / 行 id / 文档 id 都远短于此；只做坏档防御） */
export const TASK_ARTIFACT_TARGET_ID_MAX = 64
/** F-28：追加式更正的上限与正文帽（不改原产物，只在后面追一条） */
export const TASK_CORRECTIONS_MAX = 20
export const TASK_CORRECTION_TEXT_MAX = 120
/** Loop v2：run.rounds（最后一次请求的轮次号，1 起）的钳制上限（只防坏档） */
export const TASK_RUN_ROUNDS_MAX = 1_000_000
/** Loop v2：单次运行保留多少条「已成功执行的 tool call」幂等键（环形保留最近的） */
export const TASK_RUN_EXECUTED_MAX = 120
/** 幂等键长度上限（`round:id`；id 由模型给，防坏档 / 超长） */
export const TASK_RUN_EXECUTED_KEY_MAX = 160
/** 调度统一（2026-12-21）：run 标签（workflow 步骤名）的码点上限 */
export const TASK_RUN_LABEL_MAX = 80
/** Loop v2 checkpoint（2026-12-21）：待回灌工具结果最多留多少条 / 每条最多多少码点 */
export const TASK_RUN_CHECKPOINT_MAX = 20
export const TASK_RUN_CHECKPOINT_TEXT_MAX = 8000
/** Loop v2 checkpoint 恢复文本的码点上限（恢复不是把所有上下文再灌一遍） */
export const TASK_RUN_CHECKPOINT_RESTORE_MAX = 12000

export type TaskStatus = 'running' | 'done' | 'failed' | 'cancelled'
/** 终态（结算只认这三个） */
export type TaskEndStatus = Exclude<TaskStatus, 'running'>

export type TaskStepStatus = 'todo' | 'doing' | 'done'
/** 计划里的一步（id 由账本按顺序生成，模型不填 id） */
export interface TaskStep {
  id: string
  title: string
  status: TaskStepStatus
}

export const TASK_STEP_STATUS_LABEL: Record<TaskStepStatus, string> = {
  todo: '待办',
  doing: '进行中',
  done: '完成',
}

/** F-18：产物的执行通道（只有调用点知道；`artifactOf` 不猜） */
export type ArtifactVia = 'act' | 'tool'

/**
 * F-21：产物目标 —— 这次写入真正落在哪一份东西上（**只有写入路径拿得到才填，不猜**）。
 *
 * `kind: 'card'` 是版面卡（便签 / 倒数日 / 新摆的卡）本身；行类目标（待办 / 记账）
 * 与记忆 / 资料 / 技能是各自清单里的一行，`card` 只在这次写入落在某张版面卡上时给出
 * （待办 / 记账的第二实例）。id 是持久化里的真实 id：卡片实例 id、待办 / 记账行 id、
 * 记忆 / 资料 / 技能 id —— 不是运行序号，也不是标签序号。
 */
export type ArtifactTargetKind = 'card' | 'todo' | 'ledger' | 'memory' | 'knowledge' | 'skill'

export interface ArtifactTarget {
  kind: ArtifactTargetKind
  id: string
  /** 行类目标所在的那张卡（卡片类目标它自己就是卡，不重复填） */
  card?: string
}

/**
 * F-18：产物来源的单次附加信息。**全部可选**：旧档没有就是未知，不迁移、不补默认值。
 * `runStartedAt` 与 `Turn.runStartedAt` 同口径，是那次运行的坐标（不是 run 索引 ——
 * `TASK_RUNS_MAX` 会把旧 run 挤出，索引不稳定）。
 */
export interface ArtifactMeta {
  via?: ArtifactVia
  /** 注册表 wire 名；与 `runs[].tools[].name` 可 join */
  tool?: string
  runStartedAt?: number
  /** F-21：真实目标（写入路径当场拿到的 id） */
  target?: ArtifactTarget
}

/** C7：一次写入在任务账本里留下的产物（只有标签，不复制正文 / 不存结果） */
export interface TaskArtifact extends ArtifactMeta {
  id: string
  /** 动作类型（`todo.add` / `memory.add` / `knowledge.add` …） */
  kind: string
  label: string
  at: number
  /**
   * F-21：同一目标的上一条产物 —— 只有「再写一次同一个东西」才连
   * （便签追加 / 倒数日重设）。新条目每次都是新目标，不产生修订链；
   * 版本号沿这条链数出来，**不用 run 序号冒充**。
   */
  revises?: string
}

/**
 * F-28：产物账本的**追加式更正 / 备注**。账本条目只增不改（审计记录不可被改写）；
 * 用户发现某条产物写错了或想补充说明时，追加一条指向该产物的更正记录 ——
 * 原产物与其来源 / 目标 / 时间原样保留。
 */
export interface TaskCorrection {
  id: string
  /** 被更正的那条产物 id（必须仍在当前保留窗口里） */
  artifactId: string
  text: string
  at: number
}

/** F-34：任务级累计 token 用量（只累计服务端返回的 usage；没有 total 的轮次不计） */
export interface TaskUsage {
  totalTokens: number
}

/**
 * 完成前核验的结果（Harness Verify，2026-12-08）。挂在 Task 上而不是 run 上：
 * 任务页只需回答「这条任务最近一次核验过没有」；历史 run 的计划/工具仍在 `runs[]`。
 */
export interface TaskVerification {
  ok: boolean
  /** 失败时的人话理由；通过时为 null */
  reason: string | null
  at: number
}

const STEP_STATUSES: readonly TaskStepStatus[] = ['todo', 'doing', 'done']

const STATUSES: readonly TaskStatus[] = ['running', 'done', 'failed', 'cancelled']

const isRec = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null

/** 码点截断（中文与 emoji 各算一个字）；同一口径见 `knowledge.ts` / `aiMemory.ts` */
export function cutGoal(s: string): string {
  const chars = Array.from(s.trim())
  return chars.length <= TASK_GOAL_MAX ? chars.join('') : chars.slice(0, TASK_GOAL_MAX).join('')
}

/** 一次工具调用的审计轨迹（C4）：只存名 / 脱敏参数摘要 / 成败 / 耗时，不存结果正文 */
export interface ToolTrace {
  /** wire 名（`todo_add` / `task_current` / MCP 工具名） */
  name: string
  /** 参数摘要（沿用 `toolArgsHint` 的脱敏规则；空串 = 没有可展示参数） */
  argsHint: string
  ok: boolean
  /** 纯执行耗时（毫秒；等待用户确认的时间已扣除） */
  ms: number
  /**
   * C4.1 富字段（全部可选；旧档 `{name,argsHint,ok,ms}` 原样兼容）：
   * 来源 / 风险 / 审批策略 / 实际审批结果 / 失败原因。
   */
  source?: ToolSource
  risk?: ToolRisk
  approval?: ToolApproval
  /** 这一步实际走了哪条审批结果（自动 / 用户允许 / 用户拒绝） */
  decision?: TraceDecision
  /** 失败原因摘要（成功时缺省；与 argsHint 同一截断口径） */
  error?: string
  /**
   * F-23 v2：结果摘要（**只在 `source === 'builtin' | 'mcp'` 时才被接受**）。
   * 隐私口径：只收本机内置与 MCP 外部来源的单行短摘要，未知来源 / 无来源 / 坏类型
   * 或脱敏后为空的结果一律不落账。
   */
  resultHint?: string
  /**
   * F-27：**本机内置工具**的结果正文（≤2000 字；MCP / 外部来源仍只存摘要）。
   * 保留换行；落盘前只做安全归一（CRLF→LF、去 NUL/控制符/bidi/零宽）。
   */
  resultBody?: string
  /** F-27：结果正文被上限截断过（回看时必须说；没有正文时缺省） */
  resultTruncated?: boolean
}

/**
 * 任务级验收条件（F-19，2026-12-11）。
 *
 * 为什么要有：完成核验只看得见「计划 / 工具 / 产物」。如果模型**一个工具都不调**、
 * 直接回一句「做完了」，就没有任何证据可核，核验按纯聊天规则 fail-open。
 * 这条字段让调用方在**建任务时**声明「这条任务算完成的最低证据」，核验按它判。
 *
 * v1 三种（都只看本次运行）：
 * - `any_tool`：至少一次成功工具调用；
 * - `tool`：指定的 wire 名工具成功调用过；
 * - `artifact`：产生了指定 kind 的产物（`todo.add` 等）。
 *
 * 纪律：只声明证据，不解析模型自然语言；不改变审批语义；旧档没有字段 = 不启用。
 */
export type TaskAcceptance =
  | { kind: 'any_tool' }
  | { kind: 'tool'; tool: string }
  | { kind: 'artifact'; artifact: string }

/** 验收条件里的人话名字上限（与工具 wire 名 / 产物 kind 同一量级） */
export const ACCEPT_NAME_MAX = 64

/** 验收条件 → 一句人话（任务页、状态栏、核验理由共用） */
export function acceptanceText(a: TaskAcceptance): string {
  if (a.kind === 'any_tool') return '至少一次成功的工具调用'
  if (a.kind === 'tool') return `成功调用「${a.tool}」`
  return `产生「${a.artifact}」产物`
}

/**
 * 盘上 / 调用方给的验收条件 → 合法值；坏形状丢成 undefined（旧档兼容）。
 *
 * 名字按**安全标识符**收窄（wire 名 / 产物 kind 的实际字符集）：任务页与核验理由会
 * 原样展示这个名字，不能让盘上/未来调用方借换行、bidi、零宽字符伪装验收条件。
 * `kind` 只看自己那个字段，**不跨字段猜**（`{kind:'tool', artifact:'x'}` 是坏形状）。
 */
const ACCEPT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/

export function cleanAcceptance(v: unknown): TaskAcceptance | undefined {
  if (!isRec(v)) return undefined
  if (v.kind === 'any_tool') return { kind: 'any_tool' }
  if (v.kind !== 'tool' && v.kind !== 'artifact') return undefined
  const raw = v.kind === 'tool' ? v.tool : v.artifact
  if (typeof raw !== 'string') return undefined
  const name = raw.trim()
  if (!name || name.length > ACCEPT_NAME_MAX || !ACCEPT_NAME_RE.test(name)) return undefined
  return v.kind === 'tool' ? { kind: 'tool', tool: name } : { kind: 'artifact', artifact: name }
}

/** 两份验收条件是否同一份（复用任务时用来区分「重复选择」与「想改条件」）。 */
export function sameAcceptance(a: TaskAcceptance | undefined, b: TaskAcceptance | undefined): boolean {
  if (!a || !b || a.kind !== b.kind) return false
  if (a.kind === 'any_tool') return true
  return a.kind === 'tool' ? (b.kind === 'tool' && a.tool === b.tool) : b.kind === 'artifact' && a.artifact === b.artifact
}

export interface TaskRun {
  conversationId: string | null
  startedAt: number
  endedAt: number | null
  status: TaskStatus
  /** C4：这次运行里执行过的工具轨迹（可选；旧档没有字段 = 空，逐字兼容） */
  tools?: ToolTrace[]
  /**
   * F-19：本次运行成功过的工具 wire 名（去重、封顶；旧档没有 = 只从 `tools` 推）。
   * 环形轨迹只留最近 20 条，成功证据被挤出后这里仍能替验收作证。
   */
  okTools?: string[]
  /** F-16：这次运行里被采纳的动作计划（可选；旧档没有字段 = 无计划） */
  plan?: PlanStep[]
  /** Loop v2：本次运行最后一次请求的 round 号（1 起；含收尾总结轮）——旧档没有 = 未知 */
  rounds?: number
  /**
   * Loop v2：本运行已**成功执行**过的 tool call 幂等键（`round:id`；环形保留最近
   * `TASK_RUN_EXECUTED_MAX` 条）。重复的 done/事件重放命中它就不再执行第二次。
   */
  executedCalls?: string[]
  /** 调度统一（2026-12-21）：这次运行的标签（workflow 的「第 N 步 · …」）；旧档没有 = 无 */
  label?: string
  /**
   * Loop v2 checkpoint（2026-12-21）：工具循环的中间态 —— 上一轮工具**已执行完、结果还没
   * 回灌给模型**时落账，下一步请求被受理 / 任务结算后清除。崩溃后据此知道「停在哪一轮、
   * 有哪些工具结果没回灌」。
   */
  checkpoint?: TaskRunCheckpoint
}

export interface TaskRunCheckpoint {
  /** 下一步要发的请求 round（1 起） */
  round: number
  /** 待回灌到模型的工具结果行（`toolResultLine` 行文；最多 20 条） */
  pending: string[]
  /** 落账时刻（毫秒） */
  at: number
}

export interface Task {
  id: string
  /** 用户那条消息（截到 TASK_GOAL_MAX）—— 任务页只显示它，不复制消息正文 */
  goal: string
  createdAt: number
  updatedAt: number
  status: TaskStatus
  /** 主会话（`runs` 里最近一次有 id 的那条同源） */
  conversationId: string | null
  runs: TaskRun[]
  /** C5：agent 提议、用户「照做」后落账的计划（可选；旧档没有字段 = 无计划） */
  plan?: TaskStep[]
  /** C7：任务写入过的产物（只记标签；可选，旧档没有字段 = 空） */
  artifacts?: TaskArtifact[]
  /** F-28：产物的追加式更正 / 备注（只增不改；可选，旧档没有字段 = 无） */
  corrections?: TaskCorrection[]
  /** F-34：任务级累计 token 用量（可选，旧档没有字段 = 未记录） */
  usage?: TaskUsage
  /** 2026-12-08：最近一次完成前核验（可选，旧档没有字段 = 未核验） */
  verification?: TaskVerification
  /** F-19：任务级验收条件（可选，旧档没有字段 = 不启用） */
  accept?: TaskAcceptance
  /** F-20：这条任务已经自动纠正过一次（只写 true；旧档缺省 = 没纠过） */
  correctionUsed?: boolean
  /** 节点权威预留：v1 不写，只做往返保留 */
  owner?: string
  revision?: number
  externalRunId?: string
}

/** 状态的人话（任务页与 agent 的 task.current 共用同一份） */
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  running: '运行中',
  done: '完成',
  failed: '失败',
  cancelled: '已停止',
}

/**
 * 一次运行的耗时（C6 任务页运行详情）：秒级、人话；时钟倒挂按 0。
 * `endedAt === null` 时只有 running 能说「进行中」，其它状态如实说「未记录结束」。
 */
export function runDuration(run: TaskRun): string {
  if (run.endedAt === null) return run.status === 'running' ? '进行中' : '未记录结束'
  const sec = Math.max(0, run.endedAt - run.startedAt)
  if (sec < 60) return `${sec} 秒`
  const min = Math.floor(sec / 60)
  const rest = sec % 60
  return rest ? `${min} 分 ${rest} 秒` : `${min} 分`
}

/**
 * 一次运行的工具链（C6 任务页运行详情）：只给名字与成败，不显示参数 / 结果正文。
 * 轨迹本身有 20 条上限 —— 到顶时如实说「仅显示最近 20 步」，不装作完整。
 */
export function formatRunTools(tools: readonly ToolTrace[] | undefined): string {
  if (!tools?.length) return '没有工具记录'
  const chain = tools.map((x) => `${x.ok ? '✓' : '✗'} ${x.name}`).join(' · ')
  return tools.length >= TASK_RUN_TOOLS_MAX ? `${chain} · 仅显示最近 ${TASK_RUN_TOOLS_MAX} 步` : chain
}

/** 运行列表的标题：到封顶时说「最近 N 次」，不把截断后的条数装作全部（C6 reviewer I-2） */
export function runListLabel(count: number): string {
  return count >= TASK_RUNS_MAX ? `最近 ${count} 次运行` : `运行 ${count} 次`
}

/**
 * 当前任务的只读摘要（agent 工具 `task.current` 用）：
 * 只给目标 / 状态 / 运行次数与最近一次状态 —— **不读消息正文、不跨会话**。
 * 空态如实说「还没有任务」，不编。目标折成单行：工具结果按 `- ` 逐行拼装，
 * 裸换行会让后续行脱离框架。
 */
export function taskSummary(task: Task | undefined): string {
  if (!task) return '这条会话还没有任务（新对话的第一条消息会建一条）'
  const last = task.runs[task.runs.length - 1]
  const tail = last
    ? `；最近一次运行：${TASK_STATUS_LABEL[last.status]}（记录 ${task.runs.length} 次运行）`
    : '；还没有运行记录'
  const goal = task.goal.replace(/\s+/g, ' ').trim()
  const plan = task.plan?.length
    ? `\n计划：${task.plan.length} 步（${task.plan.filter((s) => s.status === 'done').length} 完成 / ${
        task.plan.filter((s) => s.status === 'doing').length
      } 进行中）`
    : ''
  return `当前任务：${goal}\n状态：${TASK_STATUS_LABEL[task.status]}${tail}${plan}`
}

/** C9：继续任务时带回输入框的那句话的上限（只带回目标与计划进度，不复制历史） */
export const TASK_RESUME_MAX = 280

/**
 * C9：任务页 → 对话坞的一次性交接（App 级共享）。
 *
 * 带 `taskId` 是为了**首轮就失败、没有会话 id** 的任务：坞拿到它以后，下一次发送
 * 会 `reopen` 这条任务，而不是另建一条新任务（否则「继续」会变成「重开一条」）。
 */
export interface TaskResumeRequest {
  text: string
  taskId: string
  /** 交接时任务的会话 id；坞用它校验「发送时还在同一段会话」——载入期间切走就不接回 */
  conversationId: string | null
}

/** C9：只有被中断的任务才提供「继续」—— 完成的没有下一程，运行中的已经有输入框 */
export function canResume(task: Task): boolean {
  // 节点权威的任务（owner / externalRunId）状态不归前端解释，也不该由前端续跑。
  if (task.owner || task.externalRunId) return false
  return task.status === 'failed' || task.status === 'cancelled'
}

/**
 * C9：草稿的一行净化 —— 折空白之外，去掉 C0/C1 控制字符、bidi 覆盖与零宽字符。
 * 目标由用户输入、计划标题由模型提议：后者可能带这些字符，让「看到的顺序」与
 * 「实际发送的码点顺序」不一致（安全回执 M-3）。不做 NFC —— 不改用户原文的可见码点。
 */
function resumeOneLine(s: string): string {
  return s
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    // bidi 覆盖 / 零宽 / 软连字符 / ALM / 蒙古文元音分隔符 / WORD JOINER 家族 / BOM
    .replace(/[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g, '')
    // Unicode Tag 区（隐藏指令载体）
    .replace(/[\u{e0001}\u{e0020}-\u{e007f}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 长任务恢复（C9）：把「要继续什么」折成一句可以放回输入框的话。
 *
 * 三条边界：
 * 1. **只读账本**：目标 + 计划进度（下一步标题），不读消息正文、不带工具结果；
 * 2. **不改状态**：点「继续」只预填草稿，任务仍在原状态 —— 用户真发出去时
 *    `beginTask` 才会 `reopen`（避免"点了继续但没发"就留下一次假运行）；
 * 3. 单行 + 码点封顶：目标里可能有换行，输入框只该看到一句。
 */
export function resumePrompt(task: Task, nowMs: number = Date.now()): string {
  const goal = resumeOneLine(task.goal)
  const steps = task.plan ?? []
  const left = steps.filter((s) => s.status !== 'done')
  const next = left.find((s) => s.status === 'doing') ?? left[0]
  // 计划标题来自模型提议；读档只做了 trim 与码点截断 —— 这里再折一次单行，
  // 否则带换行 / bidi 的标题会把「一句话草稿」拆开或重排。
  const nextTitle = next ? resumeOneLine(next.title) : ''
  const tail = steps.length
    ? `；计划 ${steps.length - left.length}/${steps.length} 步已完成${nextTitle ? `，下一步：${nextTitle}` : ''}`
    : ''
  const verify =
    task.verification && !task.verification.ok && task.verification.reason
      ? `；上次核验未通过：${resumeOneLine(task.verification.reason)}`
      : ''
  // Loop v2 checkpoint：上次工具循环停在哪一轮、还有多少条结果没回灌模型
  const ck = task.runs[task.runs.length - 1]?.checkpoint
  const ckAge = ck ? checkpointAge(ck.at, nowMs) : null
  const checkpoint = ck
    ? `；上次停在工具循环第 ${ck.round} 轮，有 ${ck.pending.length} 条工具结果没回灌（${ckAge!.text}${ckAge!.stale ? '，可能已过期' : ''}）`
    : ''
  const head = goal ? `继续完成这个任务：${goal}` : '继续完成这个任务'
  const suffixChars = Array.from(`${tail}${verify}${checkpoint}`)
  const suffix =
    suffixChars.length <= TASK_RESUME_MAX ? suffixChars.join('') : suffixChars.slice(0, TASK_RESUME_MAX).join('')
  const maxHead = Math.max(0, TASK_RESUME_MAX - Array.from(suffix).length)
  const headChars = Array.from(head)
  const headCut = headChars.length <= maxHead ? head : headChars.slice(0, maxHead).join('')
  return headCut + suffix
}

/**
 * 「当前这一条」的选择器（纯函数）：只按传入的 id 找，**绝不回落到列表第一条**。
 * 抽出来是为了让「两个会话 / 两条任务时只取当前那条」有行为判据（security review）。
 */
export function pickCurrentTask(
  currentTaskId: string | null,
  tasks: readonly Task[],
): Task | undefined {
  if (!currentTaskId) return undefined
  return tasks.find((t) => t.id === currentTaskId)
}

const clipTrace = (s: string, max: number): string => {
  if (s.length <= max) return s
  // 先按 UTF-16 窗口截断再按码点收口：损坏/手改台账里塞超长串时不整份展开
  return Array.from(s.slice(0, max * 4)).slice(0, max).join('')
}

/** 落在清单里就返回它，不在就 undefined（枚举字段不许猜；C4.1 富字段用） */
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T | undefined =>
  allowed.includes(v as T) ? (v as T) : undefined

const TRACE_SOURCES: readonly ToolSource[] = ['builtin', 'mcp']
const TRACE_RISKS: readonly ToolRisk[] = ['read', 'write', 'unknown']
const TRACE_APPROVALS: readonly ToolApproval[] = ['auto', 'always']
const TRACE_DECISIONS: readonly TraceDecision[] = ['auto', 'allowed', 'denied']

/** 工具轨迹清洗：坏条目丢弃；名 / 摘要截断；ms 只认非负有限数；富字段错了就省掉那一个 */
function cleanToolTrace(v: unknown): ToolTrace | null {
  if (!isRec(v)) return null
  if (typeof v.name !== 'string' || !v.name.trim()) return null
  if (typeof v.ok !== 'boolean') return null
  const ms = num(v.ms)
  if (ms === null) return null
  const trace: ToolTrace = {
    name: clipTrace(v.name.trim(), TOOL_TRACE_NAME_MAX),
    argsHint: typeof v.argsHint === 'string' ? clipTrace(v.argsHint, TOOL_TRACE_HINT_MAX) : '',
    ok: v.ok,
    ms: Math.round(ms),
  }
  // C4.1 富字段：**旧档没有这些键 = 原样通过**（不是坏条目）。形状不对就省掉那一个。
  const source = oneOf(v.source, TRACE_SOURCES)
  if (source) trace.source = source
  /**
   * F-23 v2：结果摘要只认 `builtin` 与 `mcp` 两种来源。没有 source 的旧档 / 未知来源
   * 即便盘上有这个键也丢掉 —— 隐私边界在清洗层再钉一遍，不靠调用方自觉。
   * 坏类型、脱敏清洗后为空同样不留。
   */
  if (
    (trace.source === 'builtin' || trace.source === 'mcp') &&
    typeof v.resultHint === 'string' &&
    v.resultHint.trim()
  ) {
    const hint = clipTrace(artifactOneLine(v.resultHint), TOOL_TRACE_RESULT_MAX)
    if (hint) trace.resultHint = hint
  }
  /**
   * F-27：结果正文**只给本机内置**；MCP / 外部来源即便盘上有 resultBody 也丢掉。
   * 保留换行（正文不是摘要），只做安全归一 + 码点截断；截断过要标记。
   */
  if (trace.source === 'builtin' && typeof v.resultBody === 'string' && v.resultBody.trim()) {
    const bodyText = traceBodyText(v.resultBody)
    const body = clipTrace(bodyText, TOOL_TRACE_BODY_MAX)
    if (body) {
      trace.resultBody = body
      // 重读已截断的正文时长度恰好等于上限：标记必须原样保留，不能重算成「没截断」
      if (v.resultTruncated === true || Array.from(bodyText).length > TOOL_TRACE_BODY_MAX) {
        trace.resultTruncated = true
      }
    }
  }
  const risk = oneOf(v.risk, TRACE_RISKS)
  if (risk) trace.risk = risk
  const approval = oneOf(v.approval, TRACE_APPROVALS)
  if (approval) trace.approval = approval
  const decision = oneOf(v.decision, TRACE_DECISIONS)
  if (decision) trace.decision = decision
  if (typeof v.error === 'string' && v.error.trim()) {
    trace.error = clipTrace(v.error.trim(), TOOL_TRACE_HINT_MAX)
  }
  return trace
}

/** Loop v2 checkpoint 读档清洗：坏形状 / 坏 round / 空 pending ⇒ undefined（丢字段不丢 run）。 */
function cleanRunCheckpoint(v: unknown): TaskRunCheckpoint | undefined {
  if (!isRec(v)) return undefined
  const round = num(v.round)
  const at = num(v.at)
  if (round === null || round < 1 || at === null) return undefined
  const pending: string[] = []
  if (Array.isArray(v.pending)) {
    for (const x of v.pending) {
      if (typeof x !== 'string') continue
      const clean = Array.from(x).slice(0, TASK_RUN_CHECKPOINT_TEXT_MAX).join('')
      if (!clean.trim()) continue
      pending.push(clean)
      if (pending.length >= TASK_RUN_CHECKPOINT_MAX) break
    }
  }
  if (!pending.length) return undefined
  return { round: Math.min(TASK_RUN_ROUNDS_MAX, Math.floor(round)), pending, at: Math.floor(at) }
}

function cleanRun(v: unknown): TaskRun | null {
  if (!isRec(v)) return null
  const startedAt = num(v.startedAt)
  if (startedAt === null) return null
  const status = STATUSES.includes(v.status as TaskStatus) ? (v.status as TaskStatus) : null
  if (!status) return null
  const conv = typeof v.conversationId === 'string' && v.conversationId ? v.conversationId : null
  const endedAt = num(v.endedAt)
  const tools: ToolTrace[] = []
  const rawTools = Array.isArray(v.tools) ? v.tools.slice(-TOOL_TRACE_SCAN_MAX) : []
  for (const x of rawTools) {
    const one = cleanToolTrace(x)
    if (one) tools.push(one)
  }
  // F-16：坏步骤丢它自己、序号重排；旧档没有 plan 键 = 无计划（不是坏 run）
  const plan = sanitizePlan(v.plan)
  const rawRounds = num(v.rounds)
  const rawLabel = typeof v.label === 'string' ? v.label.replace(/\s+/g, ' ').trim() : ''
  const label = Array.from(rawLabel).slice(0, TASK_RUN_LABEL_MAX).join('')
  const executedCalls: string[] = []
  for (const x of Array.isArray(v.executedCalls) ? v.executedCalls.slice(-TOOL_TRACE_SCAN_MAX) : []) {
    if (typeof x !== 'string') continue
    const key = x.trim()
    if (!key || key.length > TASK_RUN_EXECUTED_KEY_MAX) continue
    if (executedCalls.includes(key)) continue
    executedCalls.push(key)
  }
  const okTools: string[] = []
  for (const x of Array.isArray(v.okTools) ? v.okTools.slice(-TOOL_TRACE_SCAN_MAX) : []) {
    if (typeof x !== 'string') continue
    const name = x.trim()
    if (name && name.length <= TOOL_TRACE_NAME_MAX && ACCEPT_NAME_RE.test(name)) okTools.push(name)
  }
  const okUnique = [...new Set(okTools)].slice(-TASK_RUN_OK_TOOLS_MAX)
  const checkpoint = cleanRunCheckpoint(v.checkpoint)
  return {
    conversationId: conv,
    startedAt,
    endedAt,
    status,
    ...(tools.length ? { tools: tools.slice(-TASK_RUN_TOOLS_MAX) } : {}),
    ...(okUnique.length ? { okTools: okUnique } : {}),
    ...(plan.length ? { plan } : {}),
    ...(rawRounds !== null && rawRounds >= 1
      ? { rounds: Math.min(TASK_RUN_ROUNDS_MAX, Math.floor(rawRounds)) }
      : {}),
    ...(executedCalls.length ? { executedCalls: executedCalls.slice(-TASK_RUN_EXECUTED_MAX) } : {}),
    ...(label ? { label } : {}),
    ...(checkpoint ? { checkpoint } : {}),
  }
}

/** 计划标题按码点截断；空白标题丢弃 */
function clipStepTitle(s: string): string {
  const chars = Array.from(s.trim())
  return chars.length <= TASK_PLAN_TITLE_MAX ? chars.join('') : chars.slice(0, TASK_PLAN_TITLE_MAX).join('')
}

/** 产物标签 / 类型按码点截断 */
function clipArtifact(s: string, max: number): string {
  const chars = Array.from(s.trim())
  return chars.length <= max ? chars.join('') : chars.slice(0, max).join('')
}

/** 产物标签的一行归一：折空白 + 去控制 / bidi / 零宽；中文冒号两侧不收多余空白 */
function artifactOneLine(s: string): string {
  return resumeOneLine(s.replace(/\s*：\s*/g, '：'))
}

/**
 * F-27：工具结果正文的安全归一 —— CRLF 归一、去掉 NUL / 控制符 / bidi / 零宽，
 * **保留换行**（正文不是一行标签）。不在这里截断；截断与标记由调用方按上限做。
 */
function traceBodyText(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069\u200B-\u200F\uFEFF]/g, '')
}

/** F-21：产物身份的形状（旧档 a1 / 新档 a7 都认；不符合的按坏值重发） */
const ARTIFACT_ID_RE = /^a[1-9][0-9]{0,8}$/

const TARGET_KINDS: readonly ArtifactTargetKind[] = ['card', 'todo', 'ledger', 'memory', 'knowledge', 'skill']

/** F-21：目标字段清洗 —— 只收已知 kind + 合法 id；坏值丢字段，不丢整条产物 */
function cleanTarget(v: unknown): ArtifactTarget | undefined {
  if (!isRec(v)) return undefined
  const kind = TARGET_KINDS.includes(v.kind as ArtifactTargetKind) ? (v.kind as ArtifactTargetKind) : null
  if (!kind || typeof v.id !== 'string') return undefined
  const id = v.id.trim()
  if (!id || id.length > TASK_ARTIFACT_TARGET_ID_MAX || !ACCEPT_NAME_RE.test(id)) return undefined
  const target: ArtifactTarget = { kind, id }
  if (typeof v.card === 'string') {
    const card = v.card.trim()
    // 卡片类目标自己就是卡，不重复记一遍；行类目标只在真的落了某张卡时才填
    if (card && card !== id && card.length <= TASK_ARTIFACT_TARGET_ID_MAX && ACCEPT_NAME_RE.test(card)) {
      target.card = card
    }
  }
  return target
}

/**
 * 读档 / 写盘共用的产物清洗：坏条目丢弃、上限、**身份稳定**。
 *
 * F-21 起不再按顺序重发 id：旧档的 `a1..aN` 原样保留，新条目接着最大序号往下发。
 * 只在 id 缺失 / 形状不对 / 重号时才补发 —— 追加与封顶挤出都不改写已有条目的身份。
 */
function cleanArtifacts(v: unknown): TaskArtifact[] | undefined {
  if (!Array.isArray(v)) return undefined
  const raw = v.slice(-TASK_ARTIFACTS_MAX)
  // 第一遍：认领所有合法 id（含已被封顶挤出范围的？不 —— 只认这一份保留窗口里的）
  const used = new Set<string>()
  let maxN = 0
  for (const x of raw) {
    if (!isRec(x) || typeof x.id !== 'string' || !ARTIFACT_ID_RE.test(x.id) || used.has(x.id)) continue
    used.add(x.id)
    maxN = Math.max(maxN, Number(x.id.slice(1)))
  }
  const out: TaskArtifact[] = []
  /** 原档里写的 `revises`（第二轮确认引用真的存在于前面、且目标相同才保留） */
  const claimed: (string | undefined)[] = []
  for (const x of raw) {
    if (!isRec(x) || typeof x.kind !== 'string' || typeof x.label !== 'string') continue
    const kind = clipArtifact(x.kind, TASK_ARTIFACT_KIND_MAX)
    const label = clipArtifact(artifactOneLine(x.label), TASK_ARTIFACT_LABEL_MAX)
    const at = num(x.at)
    if (!kind || !label || at === null) continue
    // 身份优先用原 id；缺失 / 坏形状 / 重号才补发（补发序号只会往后长，不回填空洞）
    let id = typeof x.id === 'string' && ARTIFACT_ID_RE.test(x.id) && !out.some((a) => a.id === x.id) ? x.id : ''
    if (!id) {
      do {
        maxN += 1
      } while (used.has(`a${maxN}`))
      id = `a${maxN}`
      used.add(id)
    }
    const item: TaskArtifact = { id, kind, label, at }
    // F-18：来源字段有才写；坏值只丢该字段，不丢整条（旧档照常读）
    if (x.via === 'act' || x.via === 'tool') item.via = x.via
    if (typeof x.tool === 'string') {
      const tool = clipArtifact(artifactOneLine(x.tool), TASK_ARTIFACT_TOOL_MAX)
      if (tool) item.tool = tool
    }
    const runStartedAt = num(x.runStartedAt)
    if (runStartedAt !== null && runStartedAt > 0) item.runStartedAt = runStartedAt
    const target = cleanTarget(x.target)
    if (target) item.target = target
    claimed.push(typeof x.revises === 'string' ? x.revises : undefined)
    out.push(item)
  }
  // 第二遍：修订链只许指向前面的、同目标的产物 —— 坏链丢字段，不丢条目
  const byId = new Map(out.map((a, i) => [a.id, i]))
  for (let i = 0; i < out.length; i++) {
    const prevId = claimed[i]
    const item = out[i]!
    if (!prevId || !item.target) continue
    const prevIdx = byId.get(prevId)
    if (prevIdx === undefined || prevIdx >= i) continue
    const prev = out[prevIdx]!
    if (!prev.target || prev.target.kind !== item.target.kind || prev.target.id !== item.target.id) continue
    item.revises = prevId
  }
  return out.length ? out : undefined
}

const CORRECTION_ID_RE = /^c[1-9][0-9]{0,8}$/

/**
 * F-28：更正记录的清洗（与产物同一套身份稳定纪律）：
 *  - 只认指向**当前保留窗口内产物**的记录 —— 产物被上限挤出后孤儿更正一并丢；
 *  - 空文本 / 坏时间丢弃；正文走单行 + 码点截断（不存换行与控制符）；
 *  - id 保留合法原值，缺失 / 重号才补发，补发只往后长；
 *  - 上限 `TASK_CORRECTIONS_MAX`，超出丢最旧的。
 */
function cleanCorrections(v: unknown, artifactIds: ReadonlySet<string>): TaskCorrection[] | undefined {
  if (!Array.isArray(v)) return undefined
  const raw = v.slice(-TASK_CORRECTIONS_MAX)
  const used = new Set<string>()
  let maxN = 0
  for (const x of raw) {
    if (!isRec(x) || typeof x.id !== 'string' || !CORRECTION_ID_RE.test(x.id) || used.has(x.id)) continue
    used.add(x.id)
    maxN = Math.max(maxN, Number(x.id.slice(1)))
  }
  const out: TaskCorrection[] = []
  for (const x of raw) {
    if (!isRec(x) || typeof x.artifactId !== 'string' || typeof x.text !== 'string') continue
    if (!artifactIds.has(x.artifactId)) continue
    const text = clipArtifact(artifactOneLine(x.text), TASK_CORRECTION_TEXT_MAX)
    const at = num(x.at)
    if (!text || at === null) continue
    let id = typeof x.id === 'string' && CORRECTION_ID_RE.test(x.id) && !out.some((c) => c.id === x.id) ? x.id : ''
    if (!id) {
      do {
        maxN += 1
      } while (used.has(`c${maxN}`))
      id = `c${maxN}`
      used.add(id)
    }
    out.push({ id, artifactId: x.artifactId, text, at })
  }
  return out.length ? out : undefined
}

/** 读档清洗：任务用量只认非负安全整数的 totalTokens；坏值整个丢掉。 */
function cleanTaskUsage(v: unknown): TaskUsage | undefined {
  if (!isRec(v)) return undefined
  const total = v.totalTokens
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) return undefined
  return { totalTokens: total }
}

/**
 * F-34：给任务累加一笔 token 用量（只增不减；找不到任务 / 坏值 / 合计溢出安全整数 ⇒ 原样返回）。
 */
export function addTaskUsage(
  tasks: readonly Task[],
  id: string,
  usage: TaskUsage,
  at: number,
): readonly Task[] {
  if (!id) return tasks
  const one = cleanTaskUsage(usage)
  if (!one) return tasks
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  const total = (task.usage?.totalTokens ?? 0) + one.totalTokens
  if (!Number.isSafeInteger(total)) return tasks
  const next: Task = { ...task, usage: { totalTokens: total }, updatedAt: at }
  return tasks.map((t, i) => (i === idx ? next : t))
}

/** 读档：核验结果只认 `{ok, reason, at}` 形状；坏值整个丢掉（旧档没有字段 = 未核验）。 */
function cleanVerification(v: unknown): TaskVerification | undefined {
  if (!isRec(v) || typeof v.ok !== 'boolean') return undefined
  const at = num(v.at)
  if (at === null) return undefined
  const reason =
    typeof v.reason === 'string' && v.reason.trim()
      ? clipArtifact(artifactOneLine(v.reason), TASK_ARTIFACT_LABEL_MAX)
      : null
  return { ok: v.ok, reason, at }
}

/** 读档 / 写盘共用的计划清洗：坏步丢弃、上限、状态只认三值（缺省待办） */
function cleanPlan(v: unknown): TaskStep[] | undefined {
  if (!Array.isArray(v)) return undefined
  const steps: TaskStep[] = []
  const seen = new Set<string>()
  for (const x of v.slice(0, TASK_PLAN_STEPS_MAX)) {
    if (!isRec(x) || typeof x.title !== 'string') continue
    const title = clipStepTitle(x.title)
    if (!title || seen.has(title)) continue
    seen.add(title)
    const status = STEP_STATUSES.includes(x.status as TaskStepStatus)
      ? (x.status as TaskStepStatus)
      : 'todo'
    steps.push({ id: `s${steps.length + 1}`, title, status })
  }
  return steps.length ? steps : undefined
}

/** 模型面交来的计划步 → 账本形状（id 由顺序生成；空标题丢弃） */
export function normalizePlanSteps(
  steps: readonly { title: string; status?: TaskStepStatus }[],
): TaskStep[] {
  return cleanPlan(steps) ?? []
}

/**
 * 用一份新计划替换任务计划（C5）。计划是 agent 的元数据，状态由用户在「照做」时批准；
 * 找不到任务 / 计划为空 ⇒ 原样返回同一引用（调用方据此跳过落盘）。
 */
export function setTaskPlan(
  tasks: readonly Task[],
  taskId: string,
  steps: readonly { title: string; status?: TaskStepStatus }[],
  at: number,
): readonly Task[] {
  const plan = normalizePlanSteps(steps)
  if (!taskId || !plan.length) return tasks
  const idx = tasks.findIndex((t) => t.id === taskId)
  if (idx < 0) return tasks
  return tasks.map((t, i) => (i === idx ? { ...t, plan, updatedAt: at } : t))
}

/**
 * 追加一条任务产物（C7）。只存 kind / label / at，不复制结果正文；
 * 找不到任务 / 标签为空 ⇒ 原样返回同一引用（调用方据此跳过落盘）。
 *
 * F-21：`meta.target` 是写入路径当场拿到的真实目标；同一任务里目标重复出现时，
 * 新条目自动挂 `revises` 指向上一条同目标产物（便签追加 / 倒数日重设）。
 */
export function appendTaskArtifact(
  tasks: readonly Task[],
  taskId: string,
  artifact: { kind: string; label: string },
  at: number,
  meta?: ArtifactMeta,
): readonly Task[] {
  if (!taskId) return tasks
  const idx = tasks.findIndex((t) => t.id === taskId)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  const prev = task.artifacts ?? []
  const target = meta?.target
  const prior = target
    ? [...prev].reverse().find((x) => x.target?.kind === target.kind && x.target.id === target.id)
    : undefined
  // 整表重新清洗：已认领的 id 原样保留（F-21），只给新条目发新号，同时封顶
  const artifacts = cleanArtifacts([...prev, { ...artifact, ...meta, at, ...(prior ? { revises: prior.id } : {}) }])
  if (!artifacts) return tasks
  return tasks.map((t, i) => {
    if (i !== idx) return t
    const nextTask: Task = { ...t, artifacts, updatedAt: at }
    // F-28：产物被封顶挤出时，挂在它上面的更正一并丢（读档同口径）
    if (t.corrections) {
      const kept = cleanCorrections(t.corrections, new Set(artifacts.map((a) => a.id)))
      if (kept) nextTask.corrections = kept
      else delete nextTask.corrections
    }
    return nextTask
  })
}

/**
 * F-28：给某条产物追加一条更正 / 备注。**不改原产物**（账本只增不改），
 * 只往 `task.corrections` 后面追一条带时间的记录。
 * 找不到任务 / 产物不在保留窗口里 / 文本清洗后为空 ⇒ 原样返回同一引用。
 */
export function addTaskCorrection(
  tasks: readonly Task[],
  taskId: string,
  artifactId: string,
  text: string,
  at: number,
): readonly Task[] {
  if (!taskId || !artifactId) return tasks
  const idx = tasks.findIndex((t) => t.id === taskId)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  const artifacts = task.artifacts ?? []
  const ids = new Set(artifacts.map((a) => a.id))
  if (!ids.has(artifactId)) return tasks
  const clean = clipArtifact(artifactOneLine(text), TASK_CORRECTION_TEXT_MAX)
  if (!clean) return tasks
  const prev = task.corrections ?? []
  let maxN = 0
  for (const c of prev) {
    const n = Number(c.id.slice(1))
    if (Number.isFinite(n)) maxN = Math.max(maxN, n)
  }
  const next = cleanCorrections([...prev, { id: `c${maxN + 1}`, artifactId, text: clean, at }], ids)
  if (!next) return tasks
  return tasks.map((t, i) => (i === idx ? { ...t, corrections: next, updatedAt: at } : t))
}

/**
 * F-21.1：同一目标的第几条产物（**按当前任务保留窗口里的同目标条数数**）。
 *
 * 为什么不再沿 `revises` 回溯：F-21 之前的旧产物没有链，升级后第一条新写入
 * 只会连到最近一条旧条目 —— 沿链数会把「第 3 次」报成「第 2 次」。`revises`
 * 仍是同一产物血缘的身份（清洗 / 数据），但**计数**不能依赖它是否齐全。
 * 口径与封顶一致：窗口外的旧条目不追认，数到窗口起点为止；不是 run 序号。
 */
export function artifactVersion(list: readonly TaskArtifact[], id: string): number {
  const idx = list.findIndex((a) => a.id === id)
  if (idx < 0) return 1
  const target = list[idx]!.target
  if (!target) return 1
  let n = 0
  for (let i = 0; i <= idx; i++) {
    const t = list[i]!.target
    if (t && t.kind === target.kind && t.id === target.id) n += 1
  }
  return n
}

function cleanTask(v: unknown): Task | null {
  if (!isRec(v)) return null
  const id = typeof v.id === 'string' && v.id.trim() ? v.id.trim() : null
  const goal = typeof v.goal === 'string' ? cutGoal(v.goal) : ''
  const createdAt = num(v.createdAt)
  if (!id || !goal || createdAt === null) return null
  const status = STATUSES.includes(v.status as TaskStatus) ? (v.status as TaskStatus) : null
  if (!status) return null
  const updatedAt = num(v.updatedAt) ?? createdAt
  const conv = typeof v.conversationId === 'string' && v.conversationId ? v.conversationId : null
  const runs: TaskRun[] = []
  for (const r of Array.isArray(v.runs) ? v.runs : []) {
    const one = cleanRun(r)
    if (one) runs.push(one)
  }
  const task: Task = {
    id,
    goal,
    createdAt,
    updatedAt,
    status,
    conversationId: conv,
    runs: runs.slice(-TASK_RUNS_MAX),
  }
  const plan = cleanPlan(v.plan)
  if (plan) task.plan = plan
  const artifacts = cleanArtifacts(v.artifacts)
  if (artifacts) task.artifacts = artifacts
  const corrections = cleanCorrections(v.corrections, new Set((artifacts ?? []).map((a) => a.id)))
  if (corrections) task.corrections = corrections
  const usage = cleanTaskUsage(v.usage)
  if (usage) task.usage = usage
  const verification = cleanVerification(v.verification)
  if (verification) task.verification = verification
  const accept = cleanAcceptance(v.accept)
  if (accept) task.accept = accept
  // F-20：只认 true；false / 缺省都不写字段（旧档形状不变）
  if (v.correctionUsed === true) task.correctionUsed = true
  // 节点权威预留字段：原样往返（只认对形状的），不认识就丢
  if (typeof v.owner === 'string' && v.owner) task.owner = v.owner
  if (typeof v.revision === 'number' && Number.isFinite(v.revision)) task.revision = v.revision
  if (typeof v.externalRunId === 'string' && v.externalRunId) task.externalRunId = v.externalRunId
  return task
}

/** 新在前：`updatedAt` 降序，同刻按 `createdAt` 降序（排序稳定，UI 不会跳） */
function byRecent(a: Task, b: Task): number {
  return b.updatedAt - a.updatedAt || b.createdAt - a.createdAt
}

/**
 * 盘上的文档 → 任务清单。**坏条目逐条丢弃，不整份报废**（与 `aiMemory` 同一条纪律）；
 * 条数超上限时按排序丢最旧的。
 */
export function parseTasksDoc(raw: string | null): Task[] {
  if (!raw) return []
  let doc: unknown
  try {
    doc = JSON.parse(raw)
  } catch {
    return []
  }
  if (!isRec(doc) || !Array.isArray(doc.tasks)) return []
  const out: Task[] = []
  for (const v of doc.tasks) {
    const t = cleanTask(v)
    if (t) out.push(t)
  }
  return out.sort(byRecent).slice(0, TASKS_MAX)
}

export function serializeTasks(tasks: readonly Task[]): string {
  return JSON.stringify({ schemaVersion: 1, tasks: [...tasks].sort(byRecent).slice(0, TASKS_MAX) })
}

/**
 * F-53：Rust `tasks_save` 的权威回传守卫。桥是外部输入，不信任 —— 非数组 / 任一条
 * 被 parseTasksDoc 丢掉（清洗后会少条）都返回 null，不拿坏响应覆盖内存与镜像。
 */
export function cleanAuthoritative(next: unknown): Task[] | null {
  if (!Array.isArray(next)) return null
  const parsed = parseTasksDoc(JSON.stringify({ schemaVersion: 1, tasks: next }))
  if (parsed.length !== next.length) return null
  return parsed
}

/** 新任务：`running` + 一条还没挂上会话的 run（会话 id 由 `ai_chat` 返回后回填） */
export function newTask(goal: string, id: string, at: number, accept?: TaskAcceptance): Task {
  const clean = cleanAcceptance(accept)
  return {
    id,
    goal: cutGoal(goal),
    createdAt: at,
    updatedAt: at,
    status: 'running',
    conversationId: null,
    runs: [{ conversationId: null, startedAt: at, endedAt: null, status: 'running' }],
    ...(clean ? { accept: clean } : {}),
  }
}

/**
 * F-19：给一条**已有任务**补写验收条件。
 *
 * 只补空位，**绝不覆盖**已有条件 —— 复用任务时用户新选的条件若是独立的声明面，
 * 覆盖可能把更强的条件悄悄换成更弱的（审查发现的反向绕过面）。已有条件时返回原引用，
 * 由调用方把「本次选择未生效」说给用户听。
 */
export function declareTaskAcceptance(
  tasks: readonly Task[],
  id: string,
  accept: TaskAcceptance,
  at: number,
): readonly Task[] {
  const clean = cleanAcceptance(accept)
  if (!clean || !id) return tasks
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  if (task.accept) return tasks
  const next: Task = { ...task, accept: clean, updatedAt: at }
  return tasks.map((t, i) => (i === idx ? next : t))
}

/**
 * F-20：给任务盖上「已自动纠正一次」的章。**只写 true、永不清除** ——
 * 纠正额度是每任务一次，重开任务 / 继续任务都不发第二张。
 * 找不到 / 已盖过 ⇒ 返回原引用（调用方据此不空写盘）。
 */
export function markSelfCorrected(tasks: readonly Task[], id: string, at: number): readonly Task[] {
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  if (task.correctionUsed) return tasks
  const next: Task = { ...task, correctionUsed: true, updatedAt: at }
  return tasks.map((t, i) => (i === idx ? next : t))
}

/**
 * 同一条任务里**再跑一次**（同一会话的后续消息）：追加一次 run、状态回 `running`。
 *
 * 这是「1 条任务 = 1 个主会话 + N 次 runs」的落地点（reviewer I-3）：不追加 run 的话，
 * 任务一旦终态，后续消息里的 stop / error 全是 no-op —— 页面会一直显示「完成」。
 */
export function startRun(
  tasks: readonly Task[],
  id: string,
  at: number,
  /** C9：覆盖新 run 的会话 id（`null` = 旧会话已删，别再复制死链接）；省略 = 沿用任务当前会话 */
  conversationId?: string | null,
): Task[] {
  return tasks.map((t) => {
    if (t.id !== id) return t
    // 运行坐标必须在本任务内严格单调：秒级 `at` 在同一秒重开时会让两次 run 撞键，
    // 旧产物就能替本次运行作证（F-19 审查发现）。往未来借 1 秒，时长口径不变。
    const last = t.runs[t.runs.length - 1]
    const startedAt = last ? Math.max(at, last.startedAt + 1) : at
    const runs = [
      ...t.runs,
      {
        conversationId: conversationId === undefined ? t.conversationId : conversationId,
        startedAt,
        endedAt: null,
        status: 'running' as const,
      },
    ].slice(-TASK_RUNS_MAX)
    return { ...t, runs, status: 'running', verification: undefined, updatedAt: at }
  })
}

/** 排序 + 封顶的不变量（每次变更后都过一遍：页面读的是内存里的这一份） */
export function normalizeTasks(tasks: readonly Task[]): Task[] {
  return [...tasks].sort(byRecent).slice(0, TASKS_MAX)
}

/** 回填会话 id：任务与它最近一次「还没挂上会话」的 run 一起写 */
export function attachConversation(tasks: readonly Task[], id: string, conversationId: string, at: number): Task[] {
  return tasks.map((t) => {
    if (t.id !== id) return t
    const runs = t.runs.map((r, i) =>
      i === t.runs.length - 1 && !r.conversationId ? { ...r, conversationId } : r,
    )
    return { ...t, conversationId, runs, updatedAt: at }
  })
}

/**
 * 结算：**只在 `running` 上生效**（重复结算 / 已终态 = 原样返回），
 * 同时把最近一次未收尾的 run 收掉。
 */
export function settleTask(
  tasks: readonly Task[],
  id: string,
  status: TaskEndStatus,
  at: number,
): Task[] {
  return tasks.map((t) => {
    if (t.id !== id || t.status !== 'running') return t
    const runs = t.runs.map((r, i) => {
      if (i !== t.runs.length - 1 || r.status !== 'running') return r
      // 终态不保留「还有工具结果待回灌」的中间态
      const copy: TaskRun = { ...r, status, endedAt: at }
      delete copy.checkpoint
      return copy
    })
    return { ...t, status, runs, updatedAt: at }
  })
}

/**
 * 记一次完成前核验（Harness Verify，2026-12-08）。
 * 只更新任务上的 `verification`，**不改 status** —— 结算由 `settleTask` 单独决定，
 * 这样「核验结果」与「任务终态」是两个可分别断言的事实。
 */
export function recordVerification(
  tasks: readonly Task[],
  id: string,
  ok: boolean,
  reason: string | null,
  at: number,
): Task[] {
  // 理由可能含模型计划标题（bidi / 控制符）；写入前就清洗，别等下次读档。
  const cleanReason =
    !ok && reason ? clipArtifact(artifactOneLine(reason), TASK_ARTIFACT_LABEL_MAX) : null
  return tasks.map((t) =>
    t.id === id
      ? {
          ...t,
          verification: { ok, reason: cleanReason, at },
          updatedAt: at,
        }
      : t,
  )
}

/**
 * 启动时的陈旧运行收口（C6 reviewer I-1）：任务标「已停止」、run 标 cancelled，
 * 但**不写 endedAt** —— 上次进程是被关机带走的，结束时间未知；写重启时刻会把
 * 停机时长算成运行时长，运行详情会说谎。`runDuration` 对 null 如实说「未记录结束」。
 */
export function settleStaleTask(tasks: readonly Task[], id: string, at: number): Task[] {
  return tasks.map((t) => {
    if (t.id !== id || t.status !== 'running' || t.owner || t.externalRunId) return t
    const runs = t.runs.map((r, i) =>
      i === t.runs.length - 1 && r.status === 'running' ? { ...r, status: 'cancelled' as const } : r,
    )
    return { ...t, status: 'cancelled', runs, updatedAt: at }
  })
}

export function findTaskByConversation(tasks: readonly Task[], conversationId: string): Task | undefined {
  return tasks.find((t) => t.conversationId === conversationId || t.runs.some((r) => r.conversationId === conversationId))
}

/** 成功工具名滚动汇总：去重后只留最近 N 个；失败/拒绝不入账。 */
function rollOkTools(run: TaskRun, one?: ToolTrace): string[] {
  const names = [...(run.okTools ?? [])]
  if (one?.ok && ACCEPT_NAME_RE.test(one.name)) names.push(one.name)
  return [...new Set(names)].slice(-TASK_RUN_OK_TOOLS_MAX)
}

/**
 * 向「当前会话最近一次运行」追加一条工具轨迹（C4）。
 * 找不到任务 / 会话没有对应 run ⇒ **原样返回同一引用**（调用方据此跳过落盘）。
 */
export function appendToolTrace(
  tasks: readonly Task[],
  conversationId: string,
  trace: ToolTrace,
  at: number,
): readonly Task[] {
  const one = cleanToolTrace(trace)
  if (!one || !conversationId) return tasks
  const idx = tasks.findIndex((t) => t.runs.some((r) => r.conversationId === conversationId))
  if (idx < 0) return tasks
  const task = tasks[idx]!
  // 从最近一次往前找这次会话的 run（idx 已保证至少有一个）
  const runIdx = task.runs.map((r) => r.conversationId).lastIndexOf(conversationId)
  const run = task.runs[runIdx]!
  const tools = [...(run.tools ?? []), one].slice(-TASK_RUN_TOOLS_MAX)
  const okTools = rollOkTools(run, one)
  const runs = task.runs.map((r, i) =>
    i === runIdx ? { ...r, tools, ...(okTools.length ? { okTools } : {}) } : r,
  )
  return tasks.map((t, i) => (i === idx ? { ...t, runs, updatedAt: at } : t))
}

/**
 * 向指定任务的**最近一次运行**追加一条工具轨迹（C4 reviewer I-2）。
 *
 * 工具可能在 `ai_chat` 响应回来之前就执行完（`done` 先到的时序），这时会话 id 还没挂到
 * run 上；按本轮捕获的 task id 记录，轨迹就不会静默丢失。找不到任务 / 没有 run ⇒
 * **原样返回同一引用**（调用方据此跳过落盘）。
 */
export function appendToolTraceToTask(
  tasks: readonly Task[],
  taskId: string,
  trace: ToolTrace,
  at: number,
): readonly Task[] {
  const one = cleanToolTrace(trace)
  if (!one || !taskId) return tasks
  const idx = tasks.findIndex((t) => t.id === taskId)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  if (!task.runs.length) return tasks
  const runIdx = task.runs.length - 1
  const run = task.runs[runIdx]!
  const tools = [...(run.tools ?? []), one].slice(-TASK_RUN_TOOLS_MAX)
  const okTools = rollOkTools(run, one)
  const runs = task.runs.map((r, i) =>
    i === runIdx ? { ...r, tools, ...(okTools.length ? { okTools } : {}) } : r,
  )
  return tasks.map((t, i) => (i === idx ? { ...t, runs, updatedAt: at } : t))
}

/**
 * Loop v2：把「这次运行最后一次请求的轮次号」记在最近一次 run 上（`streamTurn` 发请求前调）。
 * 只增不减（同 run 重试不会把轮次写小）；找不到任务 / 没有 run / 轮次没变大 / 非法轮次 ⇒ 原引用。
 */
export function recordRunRound(
  tasks: readonly Task[],
  id: string,
  round: number,
  at: number,
): readonly Task[] {
  if (!Number.isFinite(round) || round < 1) return tasks
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  const runIdx = task.runs.length - 1
  const run = task.runs[runIdx]
  if (!run || round <= (run.rounds ?? 0)) return tasks
  const runs = task.runs.map((r, i) => (i === runIdx ? { ...r, rounds: round } : r))
  return tasks.map((t, i) => (i === idx ? { ...t, runs, updatedAt: at } : t))
}

/**
 * 调度统一（2026-12-21）：给最近一次 run 贴标签（workflow 的「第 N 步 · …」）。
 * 折空白 / trim / 码点封顶 80；空标签 / 找不到任务 / 没有 run / 标签没变 / 非法 ⇒ 原引用。
 */
export function labelLastRun(tasks: readonly Task[], id: string, label: string, at: number): readonly Task[] {
  const clean = Array.from(label.replace(/\s+/g, ' ').trim()).slice(0, TASK_RUN_LABEL_MAX).join('')
  if (!clean) return tasks
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  const runIdx = task.runs.length - 1
  if (runIdx < 0) return tasks
  if (task.runs[runIdx]!.label === clean) return tasks
  const runs = task.runs.map((r, i) => (i === runIdx ? { ...r, label: clean } : r))
  return tasks.map((t, i) => (i === idx ? { ...t, runs, updatedAt: at } : t))
}

/**
 * Loop v2 checkpoint（2026-12-21）：把「工具续轮前」的中间态写到最近一次 run 上。
 * 找不到任务 / 没有 run ⇒ 原引用；写的是调用方给的 checkpoint（已截断）。
 */
export function setRunCheckpoint(
  tasks: readonly Task[],
  id: string,
  checkpoint: TaskRunCheckpoint,
): readonly Task[] {
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  const runIdx = task.runs.length - 1
  if (runIdx < 0) return tasks
  const runs = task.runs.map((r, i) => (i === runIdx ? { ...r, checkpoint } : r))
  return tasks.map((t, i) => (i === idx ? { ...t, runs, updatedAt: checkpoint.at } : t))
}

/** 清除最近一次 run 的 checkpoint（续跑请求被受理 / 任务结算时）；没有 ⇒ 原引用。 */
export function clearRunCheckpoint(tasks: readonly Task[], id: string): readonly Task[] {
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  const runIdx = task.runs.length - 1
  if (runIdx < 0 || !task.runs[runIdx]!.checkpoint) return tasks
  const runs = task.runs.map((r, i) => {
    if (i !== runIdx) return r
    const copy: TaskRun = { ...r }
    delete copy.checkpoint
    return copy
  })
  return tasks.map((t, i) => (i === idx ? { ...t, runs } : t))
}

/** F-63：checkpoint 记录时间的人话年龄（at 缺失/坏值不猜；旧 checkpoint 只提示不丢弃） */
export function checkpointAge(at: number, nowMs: number): { text: string; stale: boolean } {
  if (!Number.isFinite(at) || at <= 0 || !Number.isFinite(nowMs)) {
    return { text: '记录时间未知', stale: false }
  }
  const diff = Math.max(0, nowMs - at)
  if (diff < 60_000) return { text: '刚刚', stale: false }
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) return { text: `${mins} 分钟前`, stale: false }
  const hours = Math.floor(mins / 60)
  if (hours < 24) return { text: `${hours} 小时前`, stale: false }
  // 到这里已满 24 小时（hours >= 24）⇒ 一定 stale；只提示不丢弃
  return { text: `${Math.floor(hours / 24)} 天前`, stale: true }
}

/**
 * Loop v2 checkpoint 恢复（2026-12-21）：把上一 run 的待回灌工具结果折成一段 user 文本
 * （接在「继续任务」的新输入后面）。超长按码点截断。
 * F-63：标注 checkpoint 年龄；超过 24h 给出「可能已过期」提醒（不自动丢弃）。
 */
export function checkpointRestoreText(cp: TaskRunCheckpoint, nowMs: number = Date.now()): string {
  const age = checkpointAge(cp.at, nowMs)
  const head = `（checkpoint 恢复）上次工具循环停在第 ${cp.round} 轮前（记录于${age.text}），下面 ${cp.pending.length} 条工具结果已经执行但还没回灌给你：`
  const all = cp.pending.map((s) => `- ${s}`).join('\n')
  const chars = Array.from(all)
  const body = chars.slice(0, TASK_RUN_CHECKPOINT_RESTORE_MAX).join('')
  const cut = chars.length > TASK_RUN_CHECKPOINT_RESTORE_MAX ? '…（已截断）' : ''
  const stale = age.stale
    ? `\n注意：这份 checkpoint 记录于${age.text}，可能已经过时；继续前先用只读工具核对当前状态，不要盲目相信旧结果。`
    : ''
  return `${head}\n${body}${cut}\n请基于这些结果接着做；已经执行过的操作不要重复做。${stale}`
}

/**
 * Loop v2 跨 run 幂等（2026-12-21）：续任务恢复时，把**上一 run** 已成功执行过的幂等键
 * 并进最近一次 run（并集 + 环形保留）。只挡同 `round:id` 的重放 —— 模型新起的调用（新 id）
 * 不在内。找不到任务 / 不足两条 run / 上一 run 没有键 / 没新增 ⇒ 原引用。
 */
export function inheritExecutedCalls(tasks: readonly Task[], id: string): readonly Task[] {
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  if (task.runs.length < 2) return tasks
  const runIdx = task.runs.length - 1
  const prev = task.runs[runIdx - 1]!.executedCalls
  if (!prev?.length) return tasks
  const cur = task.runs[runIdx]!.executedCalls ?? []
  const merged = [...new Set([...cur, ...prev])].slice(-TASK_RUN_EXECUTED_MAX)
  if (merged.length === cur.length) return tasks
  const runs = task.runs.map((r, i) => (i === runIdx ? { ...r, executedCalls: merged } : r))
  return tasks.map((t, i) => (i === idx ? { ...t, runs } : t))
}

/**
 * Loop v2 工具幂等键：`round:id`。id 是模型给的 call id（trim、最长 80 码点）；
 * 空 id 或空 round 无效 ⇒ 返回空串（调用方据此跳过幂等判定）。
 */
export function toolCallKey(round: number, id: string): string {
  if (!Number.isFinite(round) || round < 1) return ''
  const one = Array.from(id.trim()).slice(0, 80).join('')
  return one ? `${Math.floor(round)}:${one}` : ''
}

/** 最近一次 run 里，这个 (round, call id) 是否已经成功执行过（重复事件 / 重放的幂等判据） */
export function hasExecutedToolCall(task: Task | undefined, round: number, callId: string): boolean {
  const key = toolCallKey(round, callId)
  if (!key) return false
  const run = task?.runs[task.runs.length - 1]
  return !!run?.executedCalls?.includes(key)
}

/**
 * 记一条「已成功执行」的幂等键到最近一次 run（只增、去重、环形保留最近
 * `TASK_RUN_EXECUTED_MAX` 条）。空 key / 找不到任务 / 没有 run / 已有 ⇒ 原引用（不写盘）。
 */
export function markToolCallExecuted(
  tasks: readonly Task[],
  id: string,
  round: number,
  callId: string,
  at: number,
): readonly Task[] {
  const key = toolCallKey(round, callId)
  if (!key) return tasks
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  const runIdx = task.runs.length - 1
  const run = task.runs[runIdx]
  if (!run) return tasks
  const prev = run.executedCalls ?? []
  if (prev.includes(key)) return tasks
  const executedCalls = [...prev, key].slice(-TASK_RUN_EXECUTED_MAX)
  const runs = task.runs.map((r, i) => (i === runIdx ? { ...r, executedCalls } : r))
  return tasks.map((t, i) => (i === idx ? { ...t, runs, updatedAt: at } : t))
}

/** canonical JSON：对象键排序（同参不同键序 = 同签名） */
function stableJsonValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stableJsonValue)
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(o).sort()) out[k] = stableJsonValue(o[k])
    return out
  }
  return v
}

/** F-62：旧版 32 位单 hash（只用于读取历史 run 里已落盘的旧 `sig:` 键做兼容匹配） */
function shortHash32(s: string): string {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

/**
 * F-62：双 32 位（约 64 位）签名 hash —— 两条独立 FNV 变体拼接，降低 32 位碰撞风险；
 * 不用 BigInt 以保持与旧运行时 / 测试环境一致的纯 32 位运算路径。
 */
function shortHash64(s: string): string {
  let h1 = 2166136261
  let h2 = 0x9747b28c
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 16777619)
    h2 ^= c
    h2 = Math.imul(h2, 2246822519)
  }
  return `${(h1 >>> 0).toString(36).padStart(7, '0')}${(h2 >>> 0).toString(36).padStart(7, '0')}`
}

/** 规范化的工具参数正文（对象键排序；序列化不了折 `{}`） */
function sigBody(args: unknown): string {
  try {
    return JSON.stringify(stableJsonValue(args ?? {})) ?? '{}'
  } catch {
    return '{}'
  }
}

/**
 * Loop v2 语义级幂等（2026-12-21）：同名同参数（键序无关）→ 同一个 `sig:` 键。
 * F-62：改用双 32 位签名；序列化不了（循环引用）折成 `{}` —— 宁可当空参数签名，不让它抛。
 */
export function toolCallSigKey(name: string, args: unknown): string {
  return `sig:${name}#${shortHash64(sigBody(args))}`
}

/**
 * F-62：旧版本落盘的 32 位 `sig:` 键兼容形态（只用于匹配历史 run 里的键，不再写入新键）。
 * 升级前成功过的调用在新代码里仍能命中幂等，不必因 hash 换形重复执行一次。
 */
export function toolCallLegacySigKey(name: string, args: unknown): string {
  return `sig:${name}#${shortHash32(sigBody(args))}`
}

/** 记一条语义级幂等键到最近一次 run（环形口径同 markToolCallExecuted；key 是 `sig:` 形式） */
export function markToolSigExecuted(
  tasks: readonly Task[],
  id: string,
  key: string,
  at: number,
): readonly Task[] {
  if (!key || key.length > TASK_RUN_EXECUTED_KEY_MAX) return tasks
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  const runIdx = task.runs.length - 1
  const run = task.runs[runIdx]
  if (!run) return tasks
  const prev = run.executedCalls ?? []
  if (prev.includes(key)) return tasks
  const executedCalls = [...prev, key].slice(-TASK_RUN_EXECUTED_MAX)
  const runs = task.runs.map((r, i) => (i === runIdx ? { ...r, executedCalls } : r))
  return tasks.map((t, i) => (i === idx ? { ...t, runs, updatedAt: at } : t))
}

/**
 * 计划应当落到哪一次运行：给了 `runStartedAt` 就**只认那一次**（提议产生时的运行），
 * 找不到 = -1（调用方原样返回，不退回最近一次 —— 那会把旧提案写进别人的 run）。
 * 不给则沿用旧口径：最近一次运行。
 */
function targetRunIndex(task: Task, runStartedAt?: number): number {
  if (runStartedAt === undefined) return task.runs.length - 1
  for (let i = task.runs.length - 1; i >= 0; i--) {
    if (task.runs[i]!.startedAt === runStartedAt) return i
  }
  return -1
}

/**
 * **采纳一份动作计划**（F-16）：落到这条任务的**那一次运行**上。
 *
 * 时机：**用户点「照做」的那一刻**（在执行之前）—— 那正是"用户批准了这份计划"的时刻。
 * 先落盘再执行，执行途中崩了也留得下这条计划（它记录的是"用户批准过什么"，
 * 不是"跑成了什么"，后者由执行链负责）。
 *
 * **写入前过 `sanitizePlan`**（长度上限 / 坏步丢弃 / 序号重排）：调用方给的是已校验的
 * 动作，但落盘边界仍按不可信输入对待 —— 防御性清洗不能只在读档做一遍。
 * 没给标题的步骤用动作类型兜底，**绝不落空标题**（读档会丢空标题，刷新后步骤就少了）。
 *
 * **不动 `updatedAt`**：与执行链同一口径 —— 过程记录不顶掉任务列表的排序。
 * 找不到任务 / 运行 / 空计划 ⇒ 原样返回同一引用（调用方据此跳过落盘）。
 */
export function adoptPlan(
  tasks: readonly Task[],
  id: string,
  steps: readonly PlanStep[],
  runStartedAt?: number,
): readonly Task[] {
  if (!id || !steps.length) return tasks
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  const runIdx = targetRunIndex(task, runStartedAt)
  if (runIdx < 0) return tasks
  const plan = sanitizePlan(steps.map((s) => (s.title.trim() ? s : { ...s, title: s.actionType })))
  if (!plan.length) return tasks
  const runs = task.runs.map((r, i) => (i === runIdx ? { ...r, plan } : r))
  return tasks.map((t, i) => (i === idx ? { ...t, runs } : t))
}

/**
 * **把执行结果写回计划**（F-16）：逐步状态由**同一份执行结果**算出来，不另算一遍
 * （与 `actStepStatuses` 同一口径 —— 两处各算一遍迟早有一处改漏）。
 *
 * 状态与步骤**按序对应**（第 i 个状态给第 i 步）；对不上的部分**不猜、不补**。
 * `runStartedAt` 口径与 `adoptPlan` 相同：**只写提议所属的那一次运行**。
 * 找不到任务 / 运行 / 计划为空 ⇒ 原样返回同一引用。
 */
export function updatePlan(
  tasks: readonly Task[],
  id: string,
  statuses: readonly PlanStepStatus[],
  errors: readonly (string | null)[] = [],
  runStartedAt?: number,
): readonly Task[] {
  if (!id || !statuses.length) return tasks
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return tasks
  const task = tasks[idx]!
  const runIdx = targetRunIndex(task, runStartedAt)
  if (runIdx < 0) return tasks
  const run = task.runs[runIdx]!
  if (!run.plan?.length) return tasks
  const plan = setPlanStatuses(run.plan, statuses, errors)
  const runs = task.runs.map((r, i) => (i === runIdx ? { ...r, plan } : r))
  return tasks.map((t, i) => (i === idx ? { ...t, runs } : t))
}

export function removeTask(tasks: readonly Task[], id: string): Task[] {
  return tasks.filter((t) => t.id !== id)
}
