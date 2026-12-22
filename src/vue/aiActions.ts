/**
 * 「AI 动手」的**纯函数层**（改天换地第十二笔，设计稿 `docs/design/F-13-AI-ACTIONS.md`）。
 *
 * 这一层解决的是 README 第一支柱缺的那一半：AI 现在只会说，不会动。模型在回复里写
 * 动作行（`@@act {json}`）只是**提议**；解析、校验、"哪些能做 / 哪些看不懂"全在这里，
 * 真正的写在用户点「照做」之后（胶水层，走既有 store / cardData 写入口 ⇒ 卡片改动进
 * 撤销栈；记忆 / 资料 / 技能的新增走各自清单，**不进撤销栈**，见 `undoHint`）。
 *
 * 三条纪律（与 `aiChat.ts` 同一族）：
 * 1. **AI 永不直接写**：这一层连一个副作用都没有 —— 同一份文本进，同一份结论出。
 * 2. **看不懂的不静默丢**：坏 JSON / 未知动作 / 校验不过的行收进 `bad`，界面必须用人话
 *    说出来（"它想做一件我还不会的事"与"它什么都没想做"是两回事）。
 * 3. **白名单是封闭的**：v1 只有三个动作（`addCard` / `todo.add` / `ledger.add`），
 *    加动作 = 加一个 case + 一条测试；**没有删除类** —— 破坏性动作不进 v1。
 *
 * 为什么走文字约定而不是 tool-calling：各家网关对未知顶层字段的容忍度不同（E3 的教训：
 * 有的直接 400），本仓要同时伺候官方 / DeepSeek / 千问 / vLLM / Ollama。文字约定零协议
 * 面、零 Rust 改动，代价是模型可能写坏 —— 所以解析必须宽容、失败必须可见。
 *
 * F4c-1 起多了第二条入口：模型直接调工具（原生 tool-calling）。它给的是**已解析的对象**，
 * 所以只多一层「工具名 → 动作类型」的桥（`actionFromToolCall`），校验仍回
 * `actionFromObject` 这道同一个闸门 —— 两条路的结论必须一样，测试里有钉子。
 */

import { MEMORY_TEXT_MAX } from './aiMemory'
import {
  TASK_ARTIFACT_LABEL_MAX,
  TASK_PLAN_STEPS_MAX,
  TASK_PLAN_TITLE_MAX,
  TASK_STEP_STATUS_LABEL,
  type ArtifactTarget,
  type TaskStepStatus,
} from './tasks'
import { builtinToolSpecs, TOOL_ENTRIES, type ToolSpecLite } from './toolRegistry'
import { PLAN_MAX_STEPS, PLAN_TITLE_MAX, planStepDraft, type PlanStepDraft } from './plan'
import { ACTION_RESULT_MARK } from './actionResult'

/** 结果标记与回灌格式挪到叶子模块；旧调用方继续从本文件 import */
export { ACTION_RESULT_MARK, isActionResult, toolResultText } from './actionResult'

/** 下发形状的真身在注册表；老调用方继续从本文件 import（类型只此一处定义） */
export type { ToolSpecLite } from './toolRegistry'

/** 动作行的前缀（行首；前后允许空白与代码围栏的 `` ` ``） */
export const ACTION_PREFIX = '@@act'
/**
 * 计划行的前缀（F-16，2026-12-03）。**与 `@@act` 平级但不是同一种东西**：
 * `@@act` 是一步动作，`@@plan` 是**一份有序的步骤清单**（判据①「目标进、计划出」）。
 *
 * 为什么不复用 `@@act` 加一个 `type:"plan.propose"`：那会把"计划"塞进 `AiAction` 联合，
 * 而 `AiAction` 的穷尽表（`UNDO_KIND` / 工具注册表投影）是按**注册表**算的 ——
 * 计划不是注册表里的工具（它没有 wire 名、也不是模型能调用的工具），
 * 塞进去就得给注册表加一条 ⇒ **动 wire**（`toolSpecs.golden.json` 要重出），
 * 而且会顺带把计划暴露给原生 tool-calling 那条路。独立前缀让承诺成立：
 * **零 wire 改动、零注册表改动**。
 */
export const PLAN_PREFIX = '@@plan'
/** 一次回复最多认几个动作（超出的不执行、列出来说明） */
export const ACTION_MAX_PER_REPLY = 5
/** 待办正文上限 */
export const ACTION_TEXT_MAX = 200
/** 记账分类上限 */
export const ACTION_CATEGORY_MAX = 20
/** 记账备注上限 */
export const ACTION_NOTE_MAX = 200
/** 金额上限（单位：分）—— 一千万元，够用且防手滑 */
export const ACTION_CENTS_MAX = 1_000_000_000
/** 倒数日名字上限（v1.1） */
export const ACTION_LABEL_MAX = 20
/** 读类动作带回的内容上限（字）—— 回喂文本里每条读只占这么多 */
export const ACTION_READ_MAX = 200
/** 一次最多读几张卡（v1.5 多卡并行读） */
export const ACTION_READ_MULTI_MAX = 5
/** 读全卡的内容上限（字）—— `full` 也不是无界读（v1.5） */
export const ACTION_READ_FULL_MAX = 2000
/** 找东西的关键词上限（总字数，v1.6；v1.7 起支持多词） */
export const ACTION_QUERY_MAX = 40
/** 一次找东西最多几个词（v1.7；空格分隔、全部命中才算） */
export const ACTION_QUERY_WORDS_MAX = 4
/** 一次最多列几张匹配卡（v1.6） */
export const ACTION_SEARCH_MAX = 5
/** 匹配片段里关键词前后各留多少字（v1.6） */
export const ACTION_SEARCH_RADIUS = 40
/** 标题上限（码点；v1.9：按标题定点 —— 标题要一字不差，太长就别用标题） */
export const ACTION_TITLE_MAX = 40
/** 批量动作一次最多点几张卡（第四十一笔）：一次勾一串待办 / 打一串习惯 —— 比读类的 5 宽一档，
 *  但绝不做成无界（一屏能摆的卡本来就有限，超了大概率是模型在猜） */
export const ACTION_BATCH_MAX = 8
/** 资料 / 技能的名字上限（v1.10；与 `SKILL_NAME_MAX` 同值 —— 名字要进引用块标题，挤占正文预算） */
export const ACTION_DOC_NAME_MAX = 40
/** AI 新建资料的正文上限（v1.10；与读全文 `ACTION_READ_FULL_MAX` 同值 —— 写得进去的，读一次要能带回来） */
export const ACTION_DOC_TEXT_MAX = 2000
/** AI 新建技能的正文上限（v1.10；与入库闸门 `SKILL_TEXT_MAX` 同值 —— 超了这个数入库必拒） */
export const ACTION_SKILL_TEXT_MAX = 1200

export type AiAction =
  | { type: 'addCard'; moduleId: string; variant?: string }
  | { type: 'todo.add'; text: string; instanceId?: string }
  | { type: 'ledger.add'; cents: number; category: string; note?: string; date: string; instanceId?: string }
  | { type: 'sticky.append'; text: string; instanceId?: string }
  | { type: 'countdown.set'; label: string; date: string; instanceId?: string }
  | { type: 'habit.check'; instanceId?: string }
  // 第四十一笔「跨卡批处理」：勾待办（单条 + 批量）与批量打卡。
  //  单条与批量严格对称 —— 没有单条的批量 = 猜测面，所以先把 todo.done 这个缺口补上。
  | { type: 'todo.done'; instanceId?: string; title?: string }
  // 批量（第四十一笔）：**模型面给 titles，纯层折成 instanceIds** —— 折叠逻辑与 v1.9 的
  // foldTitle 同源（0 命中 / 多命中整行坏行说人话，拒绝猜），折完 union 只认实例 id。
  | { type: 'todo.done_many'; instanceIds: string[] }
  | { type: 'habit.check_many'; instanceIds: string[] }
  | { type: 'memory.add'; text: string }
  // v1.10（第二十六笔）：资料 / 技能的新建 —— **只增不改**（既有入口也只有 addDocs / addSkills，
  // 没有覆盖与删除动作；id 由入库闸门生成，动作里不填）
  | { type: 'knowledge.add'; name: string; text: string }
  | { type: 'skill.add'; name: string; text: string }
  // 读类（第十六笔）：**不改任何东西** —— 看一眼版面清单，或某张卡里的内容
  // （第十八笔起可带 instanceId 定点读第二实例；moduleId 与 instanceId 必须指向同一张卡）
  // （第十九笔起可带 moduleIds 一次读一组、full 读全卡不截断）
  | {
      type: 'context.read'
      moduleId?: string
      instanceId?: string
      /** v1.5：一次读这组卡（≤ ACTION_READ_MULTI_MAX），回喂一条结果 */
      moduleIds?: string[]
      /** v1.5：读全卡（上限 ACTION_READ_FULL_MAX）；只对 moduleId / moduleIds / instanceId 有效 */
      full?: boolean
      /** v1.6：按内容找卡（关键词）—— 与 moduleId / moduleIds / instanceId / full 互斥 */
      query?: string
      /** v1.8：读这一份资料（知识库）—— 与读卡 / 搜索互斥 */
      docId?: string
      /** v1.8：读这一条技能（提示词模板）—— 与读卡 / 搜索互斥 */
      skillId?: string
    }
  // A1（通用 agent 转型，2026-12-01）：只读当前任务（目标 / 状态 / 运行次数与最近一次状态）
  // —— 不读消息正文、不跨会话、不列全部任务（正本 §12.127）
  | { type: 'task.current' }
  // C5（通用 agent 转型，2026-12-02）：给当前任务定计划 / 更新计划状态。
  // 仍是「提议」：用户点「照做」才落账；原生工具调用走 C2 审批闸门。
  | { type: 'task.plan'; steps: { title: string; status?: TaskStepStatus }[] }

/**
 * 版面上的一张卡实例（胶水层从板上 items 解析给纯层校验用，第十八笔）。
 * `id` 是板上 item 的 id（`habit` / `habit:2`；第一实例的 id == module id）。
 */
export interface ActionInstance {
  id: string
  /** 它属于哪个模块（item 的 `module` 字段；拿不到时与 id 同） */
  module: string
}

export interface ActionContext {
  /** 已装的模块 id（`addCard` 的校验白名单 —— 注册表里没有的卡不许摆） */
  moduleIds: readonly string[]
  /** 缺省记账日期（今天，`YYYY-MM-DD`；`localDay` 的口径） */
  today: string
  /** 版面上的卡实例清单（多实例定点校验用；可选 —— 旧 ctx 对象照常通过类型检查） */
  instances?: readonly ActionInstance[]
  /** 已入库的资料 id（v1.8：docId 的校验白名单；可选 —— 旧 ctx 照常通过） */
  docIds?: readonly string[]
  /** 已存的技能 id（v1.8：skillId 的校验白名单；可选 —— 旧 ctx 照常通过） */
  skillIds?: readonly string[]
  /** v1.9：版面上每张卡的标题清单（按标题定点用；标签规则与 context.read 回喂的一致） */
  titles?: readonly ActionTitle[]
  /** 覆盖上限（测试用；默认 `ACTION_MAX_PER_REPLY`） */
  max?: number
}

/**
 * v1.9：按标题定点用的清单条目。`title` 是卡在人话里的标签（单实例就是卡名，
 * 多实例是带序号的「卡名（n）」）；`moduleId` 是卡类型 id；`instanceId` 只在非第一
 * 实例才填（第一实例的 id 就等于 module id，折进行为见 `foldTitle`）。
 */
export interface ActionTitle {
  title: string
  moduleId: string
  /** 非第一实例才填（标签是「卡名（n）」的那一张） */
  instanceId?: string
}

/**
 * 一份动作计划在**动作批次里的位置**（F-16）。
 *
 * 计划**不是**另一个动作类型 —— 它的每一步**就是**一个动作（已过校验闸门），
 * 解析时按文本顺序**内联进 `actions`**。于是「首败即停 / 撤销口径 / 逐条状态 / 结果回喂」
 * 全部**原样复用**，不需要第二套执行路径。
 *
 * 这个结构只记"哪一段是计划"：时间线据此把计划的步骤显示成「计划 1/3 · …」，
 * 任务页据此把计划与执行链一一对上。
 */
export interface PlanRange {
  /** 计划标题（模型给的；没给就是空串） */
  title: string
  /** 计划第一步在 `actions` 里的下标 */
  start: number
  /** 步数 */
  count: number
  /** 每一步的人话标题（模型给的；`null` = 没给，界面落回动作的人话） */
  stepTitles: (string | null)[]
}

export interface ParsedActions {
  /** 剥掉动作行之后的展示文本（连续空行折叠、尾部空白清掉） */
  clean: string
  /** 校验通过、可以执行的提议（按出现顺序；**计划的步骤内联在这里**） */
  actions: AiAction[]
  /** 看不懂 / 不合法 / 超量的行 —— 界面用人话说出来，不许静默丢 */
  bad: string[]
  /** 这一份回复里的动作计划（没有就是 undefined） */
  plan?: PlanRange
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const clip = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n)}…`)

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * 第十八笔：在实例清单里找这一张。`instances` 可选（旧 ctx 没有清单）——
 * 没有清单 = 没有可定点的实例，任何 instanceId 都判"不在清单里"。
 */
function findInstance(id: string, ctx: ActionContext): ActionInstance | undefined {
  return ctx.instances?.find((x) => x.id === id)
}

/** 行首判定：允许空白与代码围栏的反引号（模型爱把 JSON 包进 ``` 里） */
function actBody(line: string): string | null {
  const t = line.trim().replace(/^[`\s]+/, '')
  if (!t.startsWith(ACTION_PREFIX)) return null
  return t.slice(ACTION_PREFIX.length).trim().replace(/[`\s]+$/, '')
}

/** 计划行的行首判定（与 `actBody` 同一口径，只是前缀不同） */
function planBody(line: string): string | null {
  const t = line.trim().replace(/^[`\s]+/, '')
  if (!t.startsWith(PLAN_PREFIX)) return null
  return t.slice(PLAN_PREFIX.length).trim().replace(/[`\s]+$/, '')
}

/** 计划标题的人话归一：折单行 + 去控制字符 / bidi 覆盖 / 零宽 / Tag 区（防可视顺序伪装） */
function cleanPlanText(s: string): string {
  return s
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g, '')
    .replace(/[\u{e0001}\u{e0020}-\u{e007f}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 一行计划 → 步骤与标题；或一条"为什么不行"（F-16）。
 *
 * **每一步都过 `actionFromObject` 那道闸门** —— 与 `@@act` 完全同一道。
 * 不另写一份校验：两份校验迟早漂移，而这里每一条都是「能不能写用户数据」的门槛。
 *
 * **一步对不上，整份计划都不执行**（与「批量 ≠ 猜」同纪律）：计划是一个整体，
 * 缺一步的计划不是用户批准过的那份。
 */
function parsePlanLine(
  raw: string,
  ctx: ActionContext,
): { steps: AiAction[]; drafts: PlanStepDraft[]; title: string } | { bad: string } {
  const body = planBody(raw) ?? ''
  let o: unknown = null
  try {
    o = JSON.parse(body)
  } catch {
    return { bad: `有一份计划没看懂（JSON 不合法）：${clip(raw.trim(), 60)}` }
  }
  if (!isRec(o)) return { bad: '有一份计划没看懂（不是对象）' }
  const title = cleanPlanText(str(o.title))
  if (Array.from(title).length > PLAN_TITLE_MAX) {
    return { bad: `计划标题太长（超过 ${PLAN_TITLE_MAX} 字）` }
  }
  const rawSteps = o.steps
  if (!Array.isArray(rawSteps)) return { bad: '它想给一份计划，但没写步骤（steps 要是一组）' }
  if (!rawSteps.length) return { bad: '它给了一份空计划（至少一步）' }
  if (rawSteps.length > PLAN_MAX_STEPS) {
    return { bad: `它给的计划有 ${rawSteps.length} 步，超过 ${PLAN_MAX_STEPS} 步 —— 分批做更稳` }
  }
  const steps: AiAction[] = []
  const drafts: PlanStepDraft[] = []
  for (const rawStep of rawSteps) {
    if (!isRec(rawStep)) return { bad: '计划里有一步不是对象' }
    const stepTitle = cleanPlanText(str(rawStep.title))
    if (Array.from(stepTitle).length > PLAN_TITLE_MAX) {
      return { bad: `计划里有一步的标题太长（超过 ${PLAN_TITLE_MAX} 字）` }
    }
    if (rawStep.action === undefined) return { bad: '计划里有一步没写要做什么（缺 action）' }
    const one = actionFromObject(rawStep.action, ctx)
    if ('bad' in one) return { bad: `计划里的一步照做不了：${one.bad}` }
    steps.push(one)
    drafts.push(planStepDraft(one.type, stepTitle, rawStep.action))
  }
  return { steps, drafts, title }
}

/** v1.9：接受 title 的 7 个动作（都带卡目标；memory.add 没有卡目标，title 一律拒收） */
const TITLE_TYPES: ReadonlySet<string> = new Set([
  'addCard',
  'todo.add',
  'ledger.add',
  'sticky.append',
  'countdown.set',
  'habit.check',
  'todo.done',
  'context.read',
])

/**
 * v1.9：把 `title` 对清单精确折进 `moduleId` / `instanceId` —— 折完后面的校验与执行
 * 路径零改动。标题要一字不差（从 context.read 的清单里抄），0 个 / 多个 / 空 / 非文字 /
 * 太长 / 与 id 类参数共存，都退回一条说人话的坏行。
 */
/** 第四十一笔「跨卡批处理」：走批量 titles 折叠的类型（titles 复数 ⇒ 不能用 title 早返放过） */
const BATCH_TYPES: ReadonlySet<string> = new Set(['todo.done_many', 'habit.check_many'])

function foldTitle(
  o: Record<string, unknown>,
  ctx: ActionContext,
  type: string,
): { bad: string } | { ok: Record<string, unknown> } {
  if (o.title === undefined && !BATCH_TYPES.has(type)) return { ok: o }
  if (type === 'memory.add') {
    return { bad: '它想记住一件事，但这个动作没有能填标题的目标（title 只在卡类动作上接受）' }
  }
  // v1.10：资料 / 技能的新建同样没有卡目标（id 由入库闸门生成，不是版面上的卡）
  if (type === 'knowledge.add' || type === 'skill.add') {
    return { bad: '它想新建资料 / 技能，但这个动作没有能填标题的目标（title 只在卡类动作上接受）' }
  }
  // 第四十一笔「跨卡批处理」：批量 titles 折叠（先于单条 title 分支 —— 两类互斥）。
  // 每条独立精确匹配，**任一条 0 命中 / 多命中 ⇒ 整行坏行**（批量 ≠ 猜）。
  if (BATCH_TYPES.has(type)) {
    const titles = o.titles
    if (!Array.isArray(titles)) return { bad: '它想批量点几张卡，但 titles 不是一组标题（要写成 "titles":["待办","习惯"]）' }
    if (!titles.length) return { bad: '它想批量点几张卡，但一组标题是空的（至少给一个标题）' }
    if (titles.length > ACTION_BATCH_MAX) return { bad: `一次最多点 ${ACTION_BATCH_MAX} 张卡（它给了 ${titles.length} 个标题）—— 分批做更稳` }
    if (!ctx.titles?.length) return { bad: '它想按标题批量定点，但这份上下文没有标题清单（先 context.read 看一眼版面清单）' }
    const ids: string[] = []
    for (const raw of titles) {
      if (typeof raw !== 'string') return { bad: '它想按标题批量定点，但有标题不是文字' }
      const t = raw.trim()
      if (!t) return { bad: '它想按标题批量定点，但有标题是空的（标题要一字不差，从 context.read 的清单里抄）' }
      if (t.length > ACTION_TITLE_MAX) return { bad: `批量定点有标题太长（超过 ${ACTION_TITLE_MAX} 字）—— 用 id 定点更稳` }
      const hits = ctx.titles.filter((x) => x.title === t)
      if (!hits.length) return { bad: `没有叫「${clip(t, 24)}」的卡（批量里有一个标题对不上，整条不执行；先 context.read 看一眼版面清单拿标题）` }
      if (hits.length > 1) return { bad: `「${clip(t, 24)}」对上了多张卡（批量里去掉这个歧义标题，或用 id 定点）` }
      const hit = hits[0]
      ids.push(hit.instanceId ?? hit.moduleId)
    }
    const rest: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(o)) if (k !== 'titles') rest[k] = v
    rest.instanceIds = ids
    return { ok: rest }
  }
  if (!TITLE_TYPES.has(type)) return { ok: o }
  const title = o.title
  if (typeof title !== 'string') return { bad: '它想按标题定点，但 title 不是文字（要写成 "title":"待办"）' }
  const t = title.trim()
  if (!t) return { bad: '它想按标题定点，但标题是空的（标题要一字不差，从 context.read 的清单里抄）' }
  if (t.length > ACTION_TITLE_MAX) return { bad: `它想按标题定点，但标题太长（超过 ${ACTION_TITLE_MAX} 字）—— 用 id 定点更稳` }
  if (
    o.moduleId !== undefined ||
    o.instanceId !== undefined ||
    o.moduleIds !== undefined ||
    (type === 'context.read' && (o.docId !== undefined || o.skillId !== undefined || o.query !== undefined))
  ) {
    return { bad: '它一会儿按标题、一会儿按 id 找（title 与 moduleId / instanceId / moduleIds 只能给一个）' }
  }
  if (!ctx.titles?.length) return { bad: '它想按标题定点，但这份上下文没有标题清单（先 context.read 看一眼版面清单）' }
  const hits = ctx.titles.filter((x) => x.title === t)
  if (!hits.length) return { bad: `没有叫「${clip(t, 24)}」的卡（标题要一字不差；先 context.read 看一眼版面清单拿标题）` }
  if (hits.length > 1) return { bad: `「${clip(t, 24)}」对上了多张卡（用 id 定点更稳）` }
  const hit = hits[0]
  const out: Record<string, unknown> = { ...o }
  delete out.title
  if (hit.instanceId) out.instanceId = hit.instanceId
  else out.moduleId = hit.moduleId
  return { ok: out }
}

/**
 * 已解析好的对象 → 动作或一条"为什么不行"。
 *
 * 这一段是**唯一的校验闸门**：`@@act` 文本（`parseLine`）与模型的原生 tool-calling 参数
 * （`actionFromToolCall`）都从这里过。两份校验迟早漂移，而这里每一条都是
 * 「能不能写用户数据」的门槛 —— 宁可多绕一层，不留第二条路。
 *
 * `raw` 只有文本那条路给：坏行要回显原文，用户才认得出是哪一行（工具调用没有原文，
 * 它就是一张参数表，不带尾巴也不影响定位）。
 */
export function actionFromObject(o: unknown, ctx: ActionContext, raw?: string): AiAction | { bad: string } {
  if (!isRec(o)) return { bad: `有一行动作没看懂（不是对象）${raw === undefined ? '' : `：${clip(raw, 60)}`}` }
  // v1.9：title 先对清单精确折进 moduleId / instanceId，后面的校验与执行路径零改动
  const folded = foldTitle(o, ctx, str(o.type))
  if ('bad' in folded) return folded
  return actionFromFolded(folded.ok, ctx)
}

/**
 * 闸门的后半：title 已在 actionFromObject 折完，本段与 v1.8 逐字一致 ——
 * 只按型校验 + 拒收人话，不碰任何执行路径。
 */
function actionFromFolded(o: Record<string, unknown>, ctx: ActionContext): AiAction | { bad: string } {
  const type = str(o.type)
  if (type === 'addCard') {
    const moduleId = str(o.moduleId).trim()
    if (!moduleId) return { bad: '它想摆一张卡，但没写 moduleId' }
    if (!ctx.moduleIds.includes(moduleId)) {
      return { bad: `它想摆一张「${clip(moduleId, 24)}」卡，但注册表里没有这张卡` }
    }
    const variant = str(o.variant).trim()
    return { type: 'addCard', moduleId, ...(variant ? { variant } : {}) }
  }
  if (type === 'todo.add') {
    const text = str(o.text).trim()
    if (!text) return { bad: '它想加一条待办，但没写内容' }
    if (text.length > ACTION_TEXT_MAX) return { bad: `待办太长（超过 ${ACTION_TEXT_MAX} 字）—— 这一条没有执行` }
    const instanceId = str(o.instanceId).trim()
    if (instanceId && !findInstance(instanceId, ctx)) {
      return { bad: `它想定点到「${clip(instanceId, 24)}」，但实例清单里没有这张卡（先 context.read 看一眼版面清单拿 id）` }
    }
    return { type: 'todo.add', text, ...(instanceId ? { instanceId } : {}) }
  }
  if (type === 'ledger.add') {
    const cents = o.cents
    if (typeof cents !== 'number' || !Number.isInteger(cents) || cents <= 0 || cents > ACTION_CENTS_MAX) {
      return { bad: '它想记一笔账，但金额不是正的整数分（12.34 元要写成 1234）—— 这一条没有执行' }
    }
    const category = str(o.category).trim()
    if (!category) return { bad: '它想记一笔账，但没写分类' }
    if (category.length > ACTION_CATEGORY_MAX) {
      return { bad: `记账分类太长（超过 ${ACTION_CATEGORY_MAX} 字）—— 这一条没有执行` }
    }
    const note = str(o.note).trim()
    if (note.length > ACTION_NOTE_MAX) {
      return { bad: `记账备注太长（超过 ${ACTION_NOTE_MAX} 字）—— 这一条没有执行` }
    }
    let date = ctx.today
    const asked = str(o.date).trim()
    if (asked) {
      if (!DATE_RE.test(asked)) {
        return { bad: `它想按「${clip(asked, 20)}」这个日期记账，但日期写法看不懂（要 YYYY-MM-DD）—— 这一条没有执行` }
      }
      date = asked
    }
    const instanceId = str(o.instanceId).trim()
    if (instanceId && !findInstance(instanceId, ctx)) {
      return { bad: `它想定点到「${clip(instanceId, 24)}」，但实例清单里没有这张卡（先 context.read 看一眼版面清单拿 id）` }
    }
    return { type: 'ledger.add', cents, category, ...(note ? { note } : {}), date, ...(instanceId ? { instanceId } : {}) }
  }
  if (type === 'sticky.append') {
    const text = str(o.text).trim()
    if (!text) return { bad: '它想往便签里加内容，但没写要加什么' }
    if (text.length > ACTION_TEXT_MAX) return { bad: `便签那一段太长（超过 ${ACTION_TEXT_MAX} 字）—— 这一条没有执行` }
    const instanceId = str(o.instanceId).trim()
    if (instanceId && !findInstance(instanceId, ctx)) {
      return { bad: `它想定点到「${clip(instanceId, 24)}」，但实例清单里没有这张卡（先 context.read 看一眼版面清单拿 id）` }
    }
    return { type: 'sticky.append', text, ...(instanceId ? { instanceId } : {}) }
  }
  if (type === 'countdown.set') {
    const label = str(o.label).trim()
    if (!label) return { bad: '它想设倒数日，但没写名字（label）' }
    if (label.length > ACTION_LABEL_MAX) {
      return { bad: `倒数日名字太长（超过 ${ACTION_LABEL_MAX} 字）—— 这一条没有执行` }
    }
    const date = str(o.date).trim()
    if (!DATE_RE.test(date)) {
      return { bad: '它想设倒数日，但日期写法看不懂（要 YYYY-MM-DD）—— 这一条没有执行' }
    }
    const instanceId = str(o.instanceId).trim()
    if (instanceId && !findInstance(instanceId, ctx)) {
      return { bad: `它想定点到「${clip(instanceId, 24)}」，但实例清单里没有这张卡（先 context.read 看一眼版面清单拿 id）` }
    }
    return { type: 'countdown.set', label, date, ...(instanceId ? { instanceId } : {}) }
  }
  if (type === 'habit.check') {
    const instanceId = str(o.instanceId).trim()
    if (instanceId && !findInstance(instanceId, ctx)) {
      return { bad: `它想定点到「${clip(instanceId, 24)}」，但实例清单里没有这张卡（先 context.read 看一眼版面清单拿 id）` }
    }
    return instanceId ? { type: 'habit.check', instanceId } : { type: 'habit.check' }
  }
  // 第四十一笔「跨卡批处理」：勾待办（单条补缺口 + 批量）与批量打卡。
  //  单条与 habit.check 同形；批量 titles 已在 foldTitles 折成 instanceIds（0/多命中
  //  已在折叠层整行拒收），这里只校验数组本身的形状（空 / 超帽 / 重复）。
  if (type === 'todo.done') {
    const instanceId = str(o.instanceId).trim()
    if (instanceId && !findInstance(instanceId, ctx)) {
      return { bad: `它想勾「${clip(instanceId, 24)}」上的待办，但实例清单里没有这张卡（先 context.read 看一眼版面清单拿 id）` }
    }
    return instanceId ? { type: 'todo.done', instanceId } : { type: 'todo.done' }
  }
  if (type === 'todo.done_many' || type === 'habit.check_many') {
    const what = type === 'todo.done_many' ? '待办' : '习惯'
    const raw = o.instanceIds
    if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string' || !x.trim())) {
      return { bad: `它想批量点${what}，但拿到的不是一组实例 id（这是内部折叠的产物 —— 说明标题没折上）` }
    }
    const ids = raw.map((x) => x.trim())
    if (new Set(ids).size !== ids.length) {
      return { bad: `它想批量点${what}，但一组标题里有重复的（同一张卡勾两次没有意义）` }
    }
    if (ids.length > ACTION_BATCH_MAX) {
      return { bad: `它想批量点${what}，但一次最多 ${ACTION_BATCH_MAX} 张（它给了 ${ids.length} 个）` }
    }
    return type === 'todo.done_many'
      ? { type: 'todo.done_many', instanceIds: ids }
      : { type: 'habit.check_many', instanceIds: ids }
  }
  // v1.10：新建一份资料 —— 只增不改（同名会被既有入库闸门拒收），正文超长拒收不截断
  if (type === 'knowledge.add') {
    const name = str(o.name).trim()
    if (!name) return { bad: '它想新建一份资料，但没写名字（name）' }
    if (name.length > ACTION_DOC_NAME_MAX) {
      return { bad: `资料名字太长（超过 ${ACTION_DOC_NAME_MAX} 字）—— 这一条没有执行` }
    }
    const text = str(o.text).trim()
    if (!text) return { bad: '它想新建一份资料，但没写内容（text）' }
    if (text.length > ACTION_DOC_TEXT_MAX) {
      return { bad: `资料内容太长（超过 ${ACTION_DOC_TEXT_MAX} 字）—— 这一条没有执行（先精简再提议）` }
    }
    return { type: 'knowledge.add', name, text }
  }
  // v1.10：存一条技能 —— 正文帽与入库闸门同值（1200），超了入库必拒，纯层先说人话
  if (type === 'skill.add') {
    const name = str(o.name).trim()
    if (!name) return { bad: '它想存一条技能，但没写名字（name）' }
    if (name.length > ACTION_DOC_NAME_MAX) {
      return { bad: `技能名字太长（超过 ${ACTION_DOC_NAME_MAX} 字）—— 这一条没有执行` }
    }
    const text = str(o.text).trim()
    if (!text) return { bad: '它想存一条技能，但没写正文（text）' }
    if (text.length > ACTION_SKILL_TEXT_MAX) {
      return { bad: `技能正文太长（超过 ${ACTION_SKILL_TEXT_MAX} 字）—— 这一条没有执行（先精简再提议）` }
    }
    return { type: 'skill.add', name, text }
  }
  if (type === 'memory.add') {
    const text = str(o.text).trim()
    if (!text) return { bad: '它想记住一件事，但没写要记什么' }
    if (text.length > MEMORY_TEXT_MAX) {
      return { bad: `要记的事太长（超过 ${MEMORY_TEXT_MAX} 字）—— 这一条没有执行` }
    }
    return { type: 'memory.add', text }
  }
  if (type === 'context.read') {
    const moduleId = str(o.moduleId).trim()
    if (moduleId && !ctx.moduleIds.includes(moduleId)) {
      return { bad: `它想看一张「${clip(moduleId, 24)}」卡的内容，但注册表里没有这张卡` }
    }
    const instanceId = str(o.instanceId).trim()
    if (instanceId) {
      const inst = findInstance(instanceId, ctx)
      if (!inst) {
        return { bad: `它想看「${clip(instanceId, 24)}」这张卡，但实例清单里没有这张卡（先 context.read 看一眼版面清单拿 id）` }
      }
      if (moduleId && inst.module !== moduleId) {
        return { bad: `它想看「${clip(moduleId, 24)}」里的「${clip(instanceId, 24)}」，但这张卡是「${clip(inst.module, 24)}」的实例（moduleId 与 instanceId 对不上）` }
      }
    }
    // v1.5 多卡并行读：一组卡（moduleIds）与一张卡（moduleId / instanceId）互斥 ——
    // 混着写就不知道到底读哪张，同「不接受猜」那条纪律。
    let moduleIds: string[] | undefined
    if (o.moduleIds !== undefined) {
      if (!Array.isArray(o.moduleIds)) return { bad: '它想一次读一组卡，但 moduleIds 不是数组（要写成 ["todo","habit"]）' }
      if (moduleId || instanceId) {
        return { bad: '它一会儿说读一张卡、一会儿说读一组卡（moduleIds 与 moduleId / instanceId 只能给一个）' }
      }
      moduleIds = o.moduleIds.map((x) => str(x).trim()).filter(Boolean)
      if (!moduleIds.length) return { bad: '它想一次读一组卡，但 moduleIds 是空的' }
      if (moduleIds.length > ACTION_READ_MULTI_MAX) {
        return { bad: `它想一次读 ${moduleIds.length} 张卡，太多了（最多 ${ACTION_READ_MULTI_MAX} 张）—— 分开几次看` }
      }
      if (new Set(moduleIds).size !== moduleIds.length) {
        return { bad: `它想一次读一组卡，但里面有重复的卡（${clip(moduleIds.join('、'), 40)}）` }
      }
      const unknown = moduleIds.find((id) => !ctx.moduleIds.includes(id))
      if (unknown) return { bad: `它想看一张「${clip(unknown, 24)}」卡的内容，但注册表里没有这张卡` }
    }
    // v1.8 单读资料 / 技能：与「读卡」「搜索」都互斥（同「不接受猜」纪律）——
    // 先是 docId 与 skillId 互斥，再是与卡片三字段互斥，最后过各自白名单
    const docId = str(o.docId).trim()
    const skillId = str(o.skillId).trim()
    if (docId && skillId) {
      return { bad: '它一会儿看一份资料、一会儿看一条技能（docId 与 skillId 只能给一个）' }
    }
    if ((docId || skillId) && (moduleId || instanceId || moduleIds || o.query !== undefined)) {
      return { bad: '它一会儿看卡 / 找东西、一会儿看资料 / 技能（docId / skillId 与 moduleId / moduleIds / instanceId / query 只能给一个）' }
    }
    if (docId) {
      if (!ctx.docIds?.includes(docId)) {
        return { bad: `它想看一份「${clip(docId, 24)}」资料，但资料清单里没有这份（先 context.read 看一眼版面清单拿 id）` }
      }
      return { type: 'context.read', docId, ...(o.full === true ? { full: true as const } : {}) }
    }
    if (skillId) {
      if (!ctx.skillIds?.includes(skillId)) {
        return { bad: `它想看一条「${clip(skillId, 24)}」技能，但技能清单里没有这条（先 context.read 看一眼版面清单拿 id）` }
      }
      return { type: 'context.read', skillId, ...(o.full === true ? { full: true as const } : {}) }
    }
    // v1.6 按内容找 / v1.7 起多词 + 三类来源：与「读某一张」互斥 —— 一个是搜索、一个是读这一张
    if (o.query !== undefined) {
      if (typeof o.query !== 'string') return { bad: '它想找东西，但 query 不是文字（要写成 "体检"）' }
      if (moduleId || instanceId || moduleIds) {
        return { bad: '它一会儿说找东西、一会儿说读某一张（query 与 moduleId / moduleIds / instanceId / docId / skillId 只能给一个）' }
      }
      if (o.full === true) return { bad: '它想读全卡，又想找东西（query 与 full 只能给一个）' }
      const q = o.query.trim()
      if (!q) return { bad: '它想找东西，但 query 是空的（要写关键词，比如 "体检"）' }
      if (q.length > ACTION_QUERY_MAX) {
        return { bad: `它想找的关键词太长了（超过 ${ACTION_QUERY_MAX} 字）—— 换短一点的词，多找几次` }
      }
      // v1.7 多关键词：空格分隔、全部命中才算（AND）。词数设上限 —— 再多请它拆开找。
      const words = q.split(/\s+/).filter(Boolean)
      if (words.length > ACTION_QUERY_WORDS_MAX) {
        return { bad: `它一口气报了 ${words.length} 个词（最多 ${ACTION_QUERY_WORDS_MAX} 个）—— 分成几次找，每次少几个词` }
      }
      return { type: 'context.read', query: words.join(' ') }
    }
    // v1.5 读全卡：只对「读卡内容」有意义 —— 配 roster（看清单）一律拒收
    const full = o.full === true
    if (full && !moduleId && !moduleIds && !instanceId) {
      return { bad: '它想读全卡，但没说读哪张（full 要配 moduleId / moduleIds / instanceId / docId / skillId；看清单用不上）' }
    }
    if (!moduleId && !moduleIds) return instanceId ? { type: 'context.read', instanceId } : { type: 'context.read' }
    const tail = full ? { full: true as const } : {}
    if (moduleIds) return { type: 'context.read', moduleIds, ...tail }
    return instanceId ? { type: 'context.read', moduleId, instanceId, ...tail } : { type: 'context.read', moduleId, ...tail }
  }
  // A1 只读当前任务：无参数（多余字段忽略 —— 与 context.read 看清单同口径）
  if (type === 'task.current') return { type: 'task.current' }
  // C5 计划：steps 是 1–12 步的对象数组；标题非空、状态三值、标题不许重复
  if (type === 'task.plan') {
    const raw = o.steps
    if (!Array.isArray(raw) || raw.length === 0) {
      return { bad: `它想更新计划，但没有给步骤（steps 要是 1–${TASK_PLAN_STEPS_MAX} 个步骤的数组）` }
    }
    if (raw.length > TASK_PLAN_STEPS_MAX) {
      return { bad: `它一次给了 ${raw.length} 步（最多 ${TASK_PLAN_STEPS_MAX} 步）—— 拆成阶段，先给一份短计划` }
    }
    const steps: { title: string; status?: TaskStepStatus }[] = []
    const seen = new Set<string>()
    for (let i = 0; i < raw.length; i++) {
      const one = raw[i]
      if (!isRec(one)) return { bad: `计划的第 ${i + 1} 步不是对象（要 {"title":"…","status":"todo"}）` }
      const title = str(one.title).trim()
      if (!title) return { bad: `计划的第 ${i + 1} 步没有标题` }
      if (Array.from(title).length > TASK_PLAN_TITLE_MAX) {
        return { bad: `计划的第 ${i + 1} 步标题太长（最多 ${TASK_PLAN_TITLE_MAX} 字）` }
      }
      if (seen.has(title)) return { bad: `计划里有重复的步骤「${clip(title, 24)}」—— 每一步要能分开勾选` }
      seen.add(title)
      if (one.status !== undefined) {
        if (one.status !== 'todo' && one.status !== 'doing' && one.status !== 'done') {
          return { bad: `计划的第 ${i + 1} 步状态看不懂（只认 todo / doing / done）` }
        }
        steps.push({ title, status: one.status })
      } else {
        steps.push({ title })
      }
    }
    return { type: 'task.plan', steps }
  }
  return { bad: `它想做「${clip(type || '（没写 type）', 24)}」这件事 —— 这一版还不会` }
}

/**
 * 单行 → 动作或一条"为什么不行"。**不抛** —— 坏行是常态，不是异常。
 * 只剩"取正文 + 解析 JSON"这一层：`JSON 不合法` 那句只有它知道原文，其余全交给闸门。
 */
function parseLine(raw: string, ctx: ActionContext): AiAction | { bad: string } {
  const body = actBody(raw) ?? ''
  let o: unknown = null
  try {
    o = JSON.parse(body)
  } catch {
    return { bad: `有一行动作没看懂（JSON 不合法）：${clip(raw.trim(), 60)}` }
  }
  return actionFromObject(o, ctx, raw.trim())
}

/**
 * 动作类型 → 工具名（**由注册表投影**，2026-11-30 C1）。约束是 OpenAI 的
 * `^[a-zA-Z0-9_-]{1,64}$`，所以点换成下划线；顺序与下发清单同一份（注册表）。
 */
const TOOL_NAME_OF = Object.fromEntries(
  TOOL_ENTRIES.map((e) => [e.actionType as AiAction['type'], e.wireName]),
) as Record<AiAction['type'], string>

/** 反查表（工具名 → 动作类型）。`actionFromToolCall` 用它，不靠遍历猜 */
const TYPE_OF_TOOL: Record<string, AiAction['type']> = Object.fromEntries(
  (Object.keys(TOOL_NAME_OF) as AiAction['type'][]).map((t) => [TOOL_NAME_OF[t], t]),
)

/** 动作类型 → 工具名（对外只有这一个入口，免得调用方自己拼下划线） */
export function toolNameOf(type: AiAction['type']): string {
  return TOOL_NAME_OF[type]
}

/**
 * 工具清单。**与 `@@act` 白名单是同一份** —— 2026-11-30（C1）起这唯一的一份在
 * `toolRegistry.ts` 的 `TOOL_ENTRIES`；这里只做投影，wire 名称 / 顺序 / 描述 / schema
 * 逐字节不变（`tests/vue/fixtures/toolSpecs.golden.json` 钉住）。
 */
export function toolSpecs(): ToolSpecLite[] {
  return builtinToolSpecs()
}

/**
 * 模型给的一次工具调用 → 可执行动作。**走与 `@@act` 完全相同的校验闸门**（`actionFromObject`），
 * 不另写一份 —— 两份校验迟早漂移，而这里每一条都是「能不能写用户数据」的门槛。
 *
 * `type` 放最后展开：模型爱在参数里顺手再写一个 type，那个字段一律以函数名为准。
 */
export function actionFromToolCall(
  name: string,
  args: unknown,
  ctx: ActionContext,
): AiAction | { bad: string } {
  // C2 安全复审 M-6：工具名来自模型，是不可信字符串 —— 查表不许走原型链
  // （`TYPE_OF_TOOL['constructor']` 会命中原型上的函数，`if (!type)` 挡不住）。
  const type = Object.hasOwn(TYPE_OF_TOOL, name) ? TYPE_OF_TOOL[name] : undefined
  if (typeof type !== 'string') return { bad: `模型调了一个这次没有提供的工具「${clip(name, 24)}」` }
  if (!isRec(args)) return { bad: `工具「${clip(name, 24)}」的参数不是一个对象` }
  return actionFromObject({ ...args, type }, ctx)
}

/** 折叠多余空行（剥掉动作行之后容易留下两条连着） */
const tidy = (s: string): string => s.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+$/gm, '').trimEnd()

/** 把一段文本里所有动作行与计划行剥掉（历史回填的展示口径 —— 解析都不做，只去行） */
export function stripActionLines(text: string): string {
  return tidy(
    text
      .split('\n')
      .filter((l) => actBody(l) === null && planBody(l) === null)
      .join('\n'),
  )
}

/**
 * 从一段回复文本里解析动作。返回剥干净之后的展示文本 + 可执行提议 + 坏行说明。
 * 没有动作行时 `clean` 与原文一致（只做尾空白整理）。
 *
 * **动作计划（F-16）**：计划行（`@@plan`）的步骤**按文本顺序内联进 `actions`** ——
 * 于是「一次回复最多 N 个动作」的预算、首败即停、撤销口径、逐条状态、结果回喂
 * 全部原样复用，不需要第二套执行路径。计划本身只多记一段位置（`PlanRange`）。
 */
export function parseActions(text: string, ctx: ActionContext): ParsedActions {
  const max = ctx.max ?? ACTION_MAX_PER_REPLY
  const keep: string[] = []
  const actions: AiAction[] = []
  const bad: string[] = []
  let overflow = 0
  let plan: PlanRange | undefined
  for (const line of text.split('\n')) {
    const isAct = actBody(line) !== null
    const isPlan = planBody(line) !== null
    if (!isAct && !isPlan) {
      keep.push(line)
      continue
    }
    if (isPlan) {
      // 一份回复里只给一份计划（第二份是人话说清，不静默丢）
      if (plan) {
        bad.push('一份回复里只给一份计划（多出来的那份没有执行）')
        continue
      }
      const r = parsePlanLine(line, ctx)
      if ('bad' in r) {
        bad.push(r.bad)
        continue
      }
      // 放不下就**整份不执行**：计划是一个整体，砍掉其中几步就成不了用户批准过的那份
      if (actions.length + r.steps.length > max) {
        bad.push(
          `计划有 ${r.steps.length} 步，放不下（一次最多 ${max} 个动作），整份没有执行`,
        )
        continue
      }
      plan = {
        title: r.title,
        start: actions.length,
        count: r.steps.length,
        stepTitles: r.drafts.map((d) => (d.title ? d.title : null)),
      }
      actions.push(...r.steps)
      continue
    }
    const r = parseLine(line, ctx)
    if ('bad' in r) {
      bad.push(r.bad)
      continue
    }
    if (actions.length >= max) {
      overflow++
      continue
    }
    actions.push(r)
  }
  if (overflow) bad.push(`动作超过 ${max} 个，多出来的 ${overflow} 个没有执行`)
  return { clean: tidy(keep.join('\n')), actions, bad, plan }
}

/**
 * 提议块里每一行的人话（时间线用）。
 *
 * **计划的步骤带「计划 N/M」前缀** —— 这一行是"计划里的第几步"，不是散着的一个动作；
 * 不标出来的话，界面与用户都会把它读成五个互不相干的提议。
 */
export function proposalLabels(
  actions: readonly AiAction[],
  plan: PlanRange | undefined,
  titleOf?: (id: string) => string | undefined,
  instanceLabelOf?: (id: string) => string,
): string[] {
  return actions.map((a, i) => {
    const base = actionLabel(a, titleOf, instanceLabelOf)
    if (!plan) return base
    const k = i - plan.start
    if (k < 0 || k >= plan.count) return base
    const t = plan.stepTitles[k]
    // 审批块必须同时看到**模型给的标题**与**底层动作的人话**：只有标题时，
    // 标题可以写「核对一下版面」而动作实际是 memory.add / skill.add（审批完整性）。
    const shown = t ? (t === base ? t : `${t}（${base}）`) : base
    return `计划 ${k + 1}/${plan.count} · ${shown}`
  })
}

/**
 * 一条提议的人话（界面列表用）。`titleOf` 给卡的中文名，给不了就落回 id；
 * `instanceLabelOf` 把实例 id 成人话（定点前缀「定点「…」 · 」统一在这里加，
 * 调用方不用各自拼；第十八笔）。
 */
export function actionLabel(
  a: AiAction,
  titleOf?: (id: string) => string | undefined,
  instanceLabelOf?: (id: string) => string,
): string {
  const fixed =
    'instanceId' in a && a.instanceId
      ? `定点「${instanceLabelOf ? instanceLabelOf(a.instanceId) : a.instanceId}」 · `
      : ''
  switch (a.type) {
    case 'addCard':
      return `摆一张「${titleOf?.(a.moduleId) || a.moduleId}」卡`
    case 'todo.add':
      return `${fixed}加一条待办：${a.text}`
    case 'ledger.add':
      return `${fixed}记一笔：¥${(a.cents / 100).toFixed(2)} · ${a.category}${a.note ? ` · ${a.note}` : ''}`
    case 'sticky.append':
      return `${fixed}往便签里加一段：${a.text}`
    case 'countdown.set':
      return `${fixed}把倒数日设成「${a.label} · ${a.date}」`
    case 'habit.check':
      return `${fixed}给习惯卡打上今天的卡`
    case 'memory.add':
      return `记住：${a.text}`
    case 'knowledge.add':
      return `新建一份资料「${a.name}」`
    case 'skill.add':
      return `存一条技能「${a.name}」`
    // 第四十一笔「跨卡批处理」
    case 'todo.done':
      return `${fixed}勾掉一条待办`
    case 'todo.done_many':
      return `一次勾掉 ${a.instanceIds.length} 条待办`
    case 'habit.check_many':
      return `一次给 ${a.instanceIds.length} 个习惯打上今天的卡`
    case 'context.read': {
      if (a.query) return `找一找写有「${a.query}」的东西`
      if (a.docId) return `看一眼资料「${titleOf?.(a.docId) || a.docId}」`
      if (a.skillId) return `看一眼技能「${titleOf?.(a.skillId) || a.skillId}」`
      if (a.instanceId) return `${fixed}看一眼这张卡`
      if (a.moduleIds) {
        const names = a.moduleIds.map((id) => titleOf?.(id) || id)
        return `看一眼 ${a.moduleIds.length} 张卡（${names.join('、')}）`
      }
      const name = a.moduleId ? titleOf?.(a.moduleId) || a.moduleId : ''
      if (a.full && name) return `看一眼整张「${name}」`
      return a.moduleId ? `看一眼「${name}」卡` : '看一眼版面清单'
    }
    case 'task.current':
      return '看一眼当前任务'
    case 'task.plan': {
      // 审批行必须让人看见要写什么（C2 安全复审 I-1）：至少给出前几步标题 + 状态。
      // 每个标题按码点先截 12 字，防止第一个长标题把后两步和状态挤出审批行（也避免切开 emoji）。
      const preview = a.steps
        .slice(0, 3)
        .map((s) => {
          const title = Array.from(s.title).slice(0, 12).join('')
          return `${title}（${TASK_STEP_STATUS_LABEL[s.status ?? 'todo']}）`
        })
        .join('、')
      // 最后按码点收口（不是 UTF-16 slice）：三个 12-emoji 标题也不会切代理对 / 丢后两步状态
      return `更新计划（${a.steps.length} 步）：${Array.from(preview).slice(0, 60).join('')}`
    }
  }
}

export interface ArtifactDraft {
  /** 动作类型，例如 `todo.add` / `knowledge.add` */
  kind: string
  /** 一行标签（只记产出了什么，不复制结果正文） */
  label: string
}

const artifactText = (s: string): string =>
  s.replace(/\s+/g, ' ').replace(/\s*：\s*/g, '：').trim()

function artifactLabel(text: string): string {
  return Array.from(artifactText(text)).slice(0, TASK_ARTIFACT_LABEL_MAX).join('')
}

/**
 * 一次「动手」会产出什么（C7 产物账本）。只覆盖**新增内容**的动作：
 * 读 / 计划 / 任务查询不产生产物；卡片 / 待办 / 记账 / 便签 / 倒数日 / 记忆 / 资料 /
 * 技能各给一行标签，**不带结果正文**。
 *
 * 勾选 / 打卡类（`todo.done` / `todo.done_many` / `habit.check` / `habit.check_many`）
 * **不算产物**：它们可能因为「本来就没有待办 / 今天已打卡」而无副作用地成功，
 * 记成产物会让账本说谎。它们是状态变更，不是新增内容（C7 reviewer I-2）。
 */
export function artifactOf(a: AiAction): ArtifactDraft | null {
  switch (a.type) {
    case 'context.read':
    case 'task.current':
    case 'task.plan':
    case 'habit.check':
    case 'todo.done':
    case 'todo.done_many':
    case 'habit.check_many':
      return null
    case 'addCard':
      return { kind: a.type, label: artifactLabel(`摆卡：${a.moduleId}`) }
    case 'todo.add':
      return { kind: a.type, label: artifactLabel(`待办：${a.text}`) }
    case 'ledger.add':
      return {
        kind: a.type,
        label: artifactLabel(`记账：¥${(a.cents / 100).toFixed(2)} · ${a.category}`),
      }
    case 'sticky.append':
      return { kind: a.type, label: artifactLabel(`便签：${a.text}`) }
    case 'countdown.set':
      return { kind: a.type, label: artifactLabel(`倒数日：${a.label} · ${a.date}`) }
    case 'memory.add':
      return { kind: a.type, label: artifactLabel(`记忆：${a.text}`) }
    case 'knowledge.add':
      return { kind: a.type, label: artifactLabel(`资料：${a.name}`) }
    case 'skill.add':
      return { kind: a.type, label: artifactLabel(`技能：${a.name}`) }
  }
}

export interface RunResult {
  ok: boolean
  /** 成功执行了几个（失败时它也是"前几个已经生效"的数） */
  done: number
  /** 第一个失败的原因（人话，直接展示） */
  error?: string
  /** 每个成功动作的产出（人话；**读类动作靠它把看到的内容带进回喂文本**） */
  values?: (string | undefined)[]
}

/**
 * 「工具结果」回喂（v1.2 的 agent 循环）：动作执行完之后，把结果作为一条**合成 user 消息**
 * 发回给模型，让它接着干（继续提议或收尾）—— 主流 agent 应用里这叫 tool result，
 * 本仓协议只有 user / assistant / system 三种角色，所以用这条带标记的 user 消息承载。
 *
 * 两个后果都要照顾到：① 界面按标记把它渲染成"工具结果"小条，而不是用户气泡
 * （用户没说过这句话）；② 它会被 Rust 单点落盘进历史（role=user 照存）——
 * 回填时同一条标记规则让它的样子保持一致。
 */
/** 逐条执行结果的人话行（成功 / 失败 / 因前一步失败而没执行） */
export function actionResultLines(
  actions: readonly AiAction[],
  run: RunResult,
  label: (a: AiAction) => string,
): string[] {
  return actions.map((a, i) => {
    if (i < run.done) {
      // 读类动作把看到的内容带回去；写类动作没有产出，就写「成功」
      const v = run.values?.[i]
      return v ? `${label(a)}：${v}` : `${label(a)}：成功`
    }
    if (i === run.done && !run.ok) return `${label(a)}：失败（${run.error ?? '原因未知'}）`
    return `${label(a)}：没有执行（前一步失败了）`
  })
}

/** 执行结果 → 回喂文本（纯函数，逐字可测） */
export function actionResultText(lines: readonly string[]): string {
  return [
    `${ACTION_RESULT_MARK}刚才你提议的动作已经按用户的点头执行了：`,
    ...lines.map((l) => `- ${l}`),
    '如果还有需要做的，继续按格式提议（不要重复已经做过的）；都完成了就用一两句话收尾。',
  ].join('\n')
}


/**
 * 单步执行的结果（判别联合，2026-11-30 C2.1）：失败**必有** `error`、成功**不背** `error`。
 * 写成联合而不是三个可选字段，是为了让调用方读 `error` 前必须过 `!ok` —— 可选字段曾逼出
 * `run.error ?? '原因未知'` 这种永远走不到的兜底分支（分支覆盖率把这类死防御当缺口）。
 */
export type OneAction =
  | { ok: true; value?: string; target?: ArtifactTarget }
  | { ok: false; error: string }

/**
 * F-21：写入口的返回值。`value` 是读类动作带回的内容（回喂给模型）；
 * `target` 是这次写入真正落到的目标（只有写入路径拿得到 id，`artifactOf` 不猜）。
 * 旧调用方返回裸字符串 / undefined 仍被接受 —— 读类动作与测试替身不必改签名。
 */
export interface ApplyOutcome {
  value?: string
  target?: ArtifactTarget
}

/** 写入口的函数形状（裸字符串 / undefined = 没有目标信息）；F-36 起允许返回 Promise */
export type ApplyActionFn = (
  a: AiAction,
) => ApplyOutcome | string | void | undefined | Promise<ApplyOutcome | string | void | undefined>

/**
 * 执行一步。**不抛** —— 异常（含 Promise 拒绝）在这里转成 `ok:false`，调用方据此继续或中止。
 *
 * 拆出来是为了"逐条可观察"：每一步要能单独回写时间线一行状态，
 * 而 `runActions` 自述是"一口气跑完、没有可观察的单步窗口"。
 */
export async function runOneAction(a: AiAction, apply: ApplyActionFn): Promise<OneAction> {
  try {
    const out = await apply(a)
    // F-21：写入口给出结构化结果时把目标一并带出；裸字符串保持旧语义
    if (out !== null && typeof out === 'object') {
      return { ok: true, value: out.value, ...(out.target ? { target: out.target } : {}) }
    }
    return { ok: true, value: out ?? undefined }
  } catch (err) {
    return { ok: false, error: String(err) }
  }
}

/**
 * 顺次执行提议。**首败即停**（与工作流同一条纪律）：后面几条的前提可能依赖前面，
 * 前一条没落成还往下走，只会留下一串半成品。已执行的不回滚 —— 撤销是用户的事
 * （卡片改动都经过既有写入口，Ctrl+Z 撤得掉；记忆 / 资料 / 技能的新增不进撤销栈，
 * 见 `undoHint`）。
 *
 * 只是 `runOneAction` 的循环外壳：`done` / `values` 的口径与单步那份**同一个判断**，
 * 不在这里另算一遍。F-36：写入口可异步（记忆域 Rust 命令），整批按 await 串行。
 */
export async function runActions(actions: readonly AiAction[], apply: ApplyActionFn): Promise<RunResult> {
  const values: (string | undefined)[] = []
  for (let i = 0; i < actions.length; i++) {
    const one = await runOneAction(actions[i], apply)
    if (!one.ok) return { ok: false, done: i, error: one.error, values }
    values.push(one.value)
  }
  return { ok: true, done: actions.length, values }
}

/**
 * 每种动作的撤销归属（**穷尽映射**：联合类型新增一个动作而不登记会编译报错，
 * 不会静默按「卡片可撤销」处理 —— 这是工具面扩容时最容易复发的假承诺）。
 * - `card-undo`：走 store / cardData 写入口，进撤销栈；
 * - `no-undo`：新增到自有库（记忆 / 资料 / 技能），不进撤销栈；
 * - `readonly`：什么都不改（`context.read`）。
 */
const UNDO_KIND: Record<
  AiAction['type'],
  'card-undo' | 'no-undo' | 'metadata' | 'readonly'
> = {
  addCard: 'card-undo',
  'todo.add': 'card-undo',
  'ledger.add': 'card-undo',
  'sticky.append': 'card-undo',
  'countdown.set': 'card-undo',
  'habit.check': 'card-undo',
  'todo.done': 'card-undo',
  'todo.done_many': 'card-undo',
  'habit.check_many': 'card-undo',
  'memory.add': 'no-undo',
  'knowledge.add': 'no-undo',
  'skill.add': 'no-undo',
  'context.read': 'readonly',
  'task.current': 'readonly',
  'task.plan': 'metadata',
}

/**
 * 「照做」之后的撤销提示（纯函数，按动作类型说真话）。
 *
 * 以前 `runActs` 不管跑了什么都写「Ctrl+Z 可以撤销」—— 但记忆 / 资料 / 技能的新增
 * 不进撤销栈，这是假承诺；纯读批则根本没改动，也不该提撤销。
 */
export function undoHint(actions: readonly AiAction[]): string {
  const kinds = actions.map((a) => UNDO_KIND[a.type])
  if (!kinds.some((k) => k !== 'readonly')) return '这次只读，没有改动'
  if (kinds.includes('metadata')) {
    const parts: string[] = []
    if (kinds.includes('card-undo')) parts.push('卡片改动可以 Ctrl+Z 撤销')
    if (kinds.includes('no-undo')) {
      parts.push('记忆 / 资料 / 技能这类新增不在撤销栈里（可在设置或对应页删除）')
    }
    parts.push('计划变更不进撤销栈')
    return parts.join('；')
  }
  if (kinds.some((k) => k === 'no-undo')) {
    return '卡片改动可以 Ctrl+Z 撤销；记忆 / 资料 / 技能这类新增不在撤销栈里（可在设置或对应页删除）'
  }
  return '卡片改动可以 Ctrl+Z 撤销'
}

/**
 * 「照做」后的整句提示（成功 / 半途失败 / 全失败）—— 组件只负责显示。
 *
 * 半途失败只看**已执行前缀**（`runActions` 的 `done` 是首败前的成功条数）：后面的
 * 没跑就不该被描述成可撤销 / 可删除。用「已执行」而不是「已生效」：写入口返回成功
 * 不等于存储适配器一定落盘。
 */
export function actionsNote(actions: readonly AiAction[], r: RunResult): string {
  if (r.ok) return `做完了 —— ${undoHint(actions)}`
  if (r.done > 0) {
    return `做了一半：第 ${r.done + 1} 个没做成（${r.error}）；前面 ${r.done} 个已经执行 —— ${undoHint(actions.slice(0, r.done))}`
  }
  return `没做成：${r.error}`
}

/**
 * 执行时间线上一步的状态（F-15 P0 §1.5 的五个状态点）。
 *
 * `running` 只出现在末尾那条"回喂给它了、它接着办"上 —— 单个动作的执行是同步的
 * （`runActions` 一口气跑完），没有一个可观察的"正在调工具"窗口；P1a 的结构化事件
 * 到位后才是真的逐条执行中（契约 §1.5 末句写的就是这个顺序）。
 */
export type ActStep = 'pending' | 'running' | 'ok' | 'fail' | 'skipped'

/**
 * `RunResult` → 逐条状态。**与 `actionResultLines` 同源**（同一份 `done` / `ok`）：
 * 回喂文本里写"第 2 个失败"与时间线上把第 2 个点标红，必须是同一个判断 ——
 * 两处各算一遍迟早会有一处改漏。
 */
export function actStepStatuses(actions: readonly AiAction[], run: RunResult): ActStep[] {
  return actions.map((_, i) => {
    if (i < run.done) return 'ok'
    if (i === run.done && !run.ok) return 'fail'
    return 'skipped'
  })
}

/** 时间线上的一行：一条动作 */
export interface TimelineRow {
  label: string
  step: ActStep
}

/**
 * 把「提议 → 照做 → 结果」摊成一条纵向时间线的行（F-15 P0 §1.5）。
 *
 * 只用现有数据：`actions` / `actionsState` / 执行结果的逐条状态。
 * 四种输入的映射：
 * - 还没点头（`pending` / 没状态）⇒ 全部「待确认」；
 * - 「算了」⇒ 全部「未执行」（一条都没写）；
 * - 「照做」⇒ 按 `actStepStatuses` 逐条（成功 / 失败 / 未执行）；
 * - 照做之后那轮还在流式（`following`）⇒ 末尾补一行「执行中」，
 *   因为这时候真在发生的事就是"工具结果已回喂、它接着办"。
 *
 * **坏行不在这里**：它是"这一版根本照做不了"，不是提议的一步，界面上另起一行说明
 * （`data-ai-act-bad`）—— 混进同一列会被读成"它也提议了这个"。
 *
 * 空数组 = 这一轮没有可画的东西（界面整块不出现，而不是画一个空框）。
 */
export function timelineRows(i: {
  labels: readonly string[]
  state?: 'pending' | 'done' | 'dismissed'
  steps?: readonly ActStep[]
  following: boolean
}): TimelineRow[] {
  const rows: TimelineRow[] = i.labels.map((label, n) => ({
    label,
    step:
      i.state === 'dismissed'
        ? 'skipped'
        : i.state === 'done'
          ? (i.steps?.[n] ?? 'ok')
          : 'pending',
  }))
  if (i.state === 'done' && i.following) {
    rows.push({ label: '把结果回喂给它，它接着往下办', step: 'running' })
  }
  return rows
}

/** 常用卡 id：写进指令的"词汇表"。校验仍按注册表全表来 —— 这个清单只是提示 */
const CURATED_IDS = [
  'todo',
  'sticky',
  'notes',
  'ledger',
  'countdown',
  'elapsed',
  'habit',
  'matrix',
  'clock',
  'calendar',
  'chart',
  'meeting',
] as const

/**
 * 拼进 system 块的那段能力说明（纯函数 —— 逐字可测，也方便将来按注册表动态化）。
 * 四句：格式、边界（提议不是执行）、定点写法、词汇表。
 */
export function actionPrompt(): string {
  return [
    `你可以在需要时动手改版面：在正文之后另起一行，一行一个动作。格式是 \`${ACTION_PREFIX} {"type":"…",…}\`，可用的动作：`,
    `- \`${ACTION_PREFIX} {"type":"addCard","moduleId":"todo","variant":"可选"}\` —— 把一张卡摆上版面；`,
    `- \`${ACTION_PREFIX} {"type":"todo.add","text":"…"}\` —— 往待办里加一条；`,
    `- \`${ACTION_PREFIX} {"type":"ledger.add","cents":1234,"category":"餐饮","note":"可选"}\` —— 记一笔账（金额用整数分：12.34 元 = 1234）；`,
    `- \`${ACTION_PREFIX} {"type":"sticky.append","text":"…"}\` —— 往便签里追加一段（不覆盖原有内容）；`,
    // 示例值要和 E2E 夹具的词条错开：这段字**整体进 system 块**，而 chat-dock 的
    // 「@第二张卡」用例钉着系统块里不许出现第一张卡的内容（'发版' / '团建餐' / '跑步'）。
    // 实测逃逸样本：v1.1 初版这里写了 "label":"发版" ⇒ 那条断言当场红（整跑 11 分钟才看见）。
    `- \`${ACTION_PREFIX} {"type":"countdown.set","label":"纪念日","date":"2026-12-01"}\` —— 设一张倒数日（名字 + 日期）；`,
    `- \`${ACTION_PREFIX} {"type":"habit.check"}\` —— 给习惯卡打上今天的卡；`,
    `- \`${ACTION_PREFIX} {"type":"memory.add","text":"…"}\` —— 记住一件关于用户的事（跨对话有效，用户可在设置里删）；`,
    `- \`${ACTION_PREFIX} {"type":"knowledge.add","name":"菜谱","text":"…"}\` —— 新建一份资料（只增不改、不改旧的；名字最多 ${ACTION_DOC_NAME_MAX} 字、正文最多 ${ACTION_DOC_TEXT_MAX} 字；资料库里已有同名会被拒收，拒收理由会回给你）；`,
    `- \`${ACTION_PREFIX} {"type":"skill.add","name":"三步总结","text":"…"}\` —— 存一条技能（可复用的提示词模板；只增不改；名字最多 ${ACTION_DOC_NAME_MAX} 字、正文最多 ${ACTION_SKILL_TEXT_MAX} 字；已有同名会被拒收）；`,
    // 第四十一笔「跨卡批处理」（示例词条错开 E2E 夹具：发版 / 团建餐 / 跑步）
    `- \`${ACTION_PREFIX} {"type":"todo.done","title":"待办"}\` —— 勾掉一条待办（做完一条就勾掉它；不给就第一张，也可以 instanceId 定点）；`,
    `- \`${ACTION_PREFIX} {"type":"todo.done_many","titles":["待办","阅读"]}\` —— 一次勾掉多条待办（最多 ${ACTION_BATCH_MAX} 个标题，每个一字不差；**有一个对不上就整条不执行**，不猜）；`,
    `- \`${ACTION_PREFIX} {"type":"habit.check_many","titles":["早起","阅读"]}\` —— 一次给多个习惯打上今天的卡（规则同上：一个对不上，整条不执行）。`,
    `- \`${ACTION_PREFIX} {"type":"context.read"}\` —— 看一眼版面清单（有哪些卡 / 资料 / 技能，各带 id）；\`${ACTION_PREFIX} {"type":"context.read","moduleId":"todo"}\` —— 看一眼某张卡里的内容（**只读**，不会改任何东西；看到的内容会随执行结果回给你）；`,
    `- \`${ACTION_PREFIX} {"type":"context.read","docId":"k…"}\` —— 看一眼某份资料的内容（**只读**，资料 id 从版面清单抄）；\`${ACTION_PREFIX} {"type":"context.read","skillId":"s…"}\` —— 看一眼某条技能的全文（**只读**）；`,
    `- \`${ACTION_PREFIX} {"type":"context.read","moduleIds":["todo","habit"]}\` —— 一次看一组卡（最多 ${ACTION_READ_MULTI_MAX} 张，看到的内容一条消息带回）；`,
    `- \`${ACTION_PREFIX} {"type":"context.read","moduleId":"sticky","full":true}\` —— 读整张卡不截断（长内容用，最多 ${ACTION_READ_FULL_MAX} 字；不给 full 就只取开头 ${ACTION_READ_MAX} 字）；`,
    `- \`${ACTION_PREFIX} {"type":"context.read","query":"体检"}\` —— 按内容找东西（在**卡片 / 资料 / 技能**里找写到过这些词的那些，最多 ${ACTION_SEARCH_MAX} 条，每条给关键词前后一小段；词与词之间是「都要出现」；与 moduleId / instanceId / full / docId / skillId 互斥）。`,
    `- \`${ACTION_PREFIX} {"type":"task.current"}\` —— 看一眼当前这条任务（目标 / 状态 / 运行次数与最近一次状态；**只读**，不读消息正文，也不列别的会话）。`,
    `- \`${ACTION_PREFIX} {"type":"task.plan","steps":[{"title":"先看工作区","status":"doing"},{"title":"写出结论","status":"todo"}]}\` —— 给当前任务定计划 / 更新进度（1–${TASK_PLAN_STEPS_MAX} 步，状态可选 todo / doing / done；**提案，用户点「照做」才生效**）。开始干活前先给 3–6 步；某一步开始或完成时，提交更新后的整份计划。`,
    `同一张卡开了多张实例时（比如两块「习惯」），在动作里加 \`"instanceId":"habit:2"\` 就能定点写那一张；不给就写第一张。实例 id 从 \`context.read\` 看一眼版面清单里抄。`,
    `不想数 id 也可以：在要定点的动作里加 \`"title":"习惯（2）"\`（单实例写卡名，比如 \`"title":"待办"\`；多实例写带序号的标签，从 \`context.read\` 的清单里一字不差地抄）；title 与 moduleId / instanceId / moduleIds 只能给一个。`,
    `一次最多 ${ACTION_MAX_PER_REPLY} 个。动作只是提议 —— 用户点「照做」才会生效，所以正文里照常把你要做的事说清楚；不需要动手就不要写动作行。`,
    // F-16 动作计划：一条回复里最多一份；计划的每一步都过同一道校验闸门，**一步对不上整份不执行**。
    `要做的事超过两三个、或有先后次序时，可以给一份**动作计划**：一行 \`${PLAN_PREFIX} {"title":"…","steps":[{"title":"这一步做什么","action":{"type":"…",…}},…]}\`；步骤最多 ${PLAN_MAX_STEPS} 步，每一步就是上面那些动作（**任一步对不上，整份计划都不执行**）；一份回复只给一份计划。`,
    `动作计划同样只是提议 —— 用户点「照做」才会按顺序执行（首败即停）；执行中要改计划就重新提议一次（别自己接着往下跑）。`,
    `动作执行之后，系统会把结果以一条「${ACTION_RESULT_MARK}」开头的消息发回来 —— 收到它就接着干：还有要做的继续按格式提议（别重复已经做过的），都完成了就用一两句话收尾。`,
    `常用卡 id：${CURATED_IDS.join(' / ')}（其它卡也能摆，摆不上会说明）。`,
  ].join('\n')
}
