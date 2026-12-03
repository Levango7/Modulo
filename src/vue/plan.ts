/**
 * 动作计划（F-16）的纯层（2026-12-03；正本 `docs/design/F-16-PLAN.md`）。
 *
 * 计划是什么：**模型给出的一份有序步骤清单**，每一步都是一个已过校验闸门的动作。
 * 判据①「目标进、计划出」要的就是这个 —— 给一个目标，它不只回一段话，
 * 而是给出一份"打算这么做"的**可执行清单**。
 *
 * 与任务级计划（C5，`Task.plan`）的分工：C5 记的是**意图**（todo/doing/done，
 * 由 `task.plan` 动作随时更新）；这一层记的是**这一次运行要按顺序执行的动作批**
 * （proposed/done/failed/skipped，采纳后不再改计划本身）。两者都在任务页可见，
 * 但一个回答"整体做到哪了"，一个回答"这一批具体跑了哪几步"。
 *
 * 四条纪律（与 `tasks.ts` / `toolTrace.ts` 同源）：
 *
 * 1. **纯函数**：不碰存储、不碰界面、不发请求 —— "该不该留、留多少、怎么算完成"
 *    全是判定，不开浏览器也能断言。
 * 2. **计划与执行链一一对应**（B(a) 粒度）：一步 = 一次动作 = C4 执行链里的一条。
 *    这样"这一步做完了吗"**不需要另定判据** —— 看执行链就行。
 * 3. **上限**：一份计划最多 `PLAN_MAX_STEPS` 步，标题最多 `PLAN_TITLE_MAX` 字。
 * 4. **提议不落盘**（`F-13-AI-ACTIONS.md:64`）：等点头期间计划只活在提议块里；
 *    **采纳之后**才进任务 —— 与 C3「`awaiting_approval` v1 不落账本」同一口径。
 *
 * **为什么这一层不认识 `AiAction`**：`aiActions.ts` 要 import 这一层（解析计划要用它的
 * 上限与形状），反过来这一层再 import `AiAction` 就成了循环依赖。所以这一层只认
 * **动作类型名 + 标题 + 参数摘要**这三样纯数据 —— 需要 `AiAction` 的地方由调用方
 * （`aiActions.ts`）在边界上转一道。
 */

import { formatTraceArgs, TRACE_TEXT_MAX } from './toolTrace'

/** 一份计划最多几步（与"一次回复最多 5 个动作"同一量级） */
export const PLAN_MAX_STEPS = 5
/** 计划标题 / 步骤标题的字数上限 */
export const PLAN_TITLE_MAX = 60
/** 动作类型名上限（`AiAction['type']` 实际都很短；读档时防手改超长） */
const PLAN_ACTION_MAX = 60

/** 码点截断（不追加省略号：落盘字段必须真的≤上限；中文与 emoji 各算一个字） */
const clipPlanText = (s: string, max: number): string => {
  const chars = Array.from(s)
  return chars.length <= max ? chars.join('') : chars.slice(0, max).join('')
}

/**
 * 一步的状态：
 * - `proposed`：已采纳，还没跑；
 * - `done`：跑成了；
 * - `failed`：这一步没做成（**后续步骤是 `skipped`，不是 `failed`**）；
 * - `skipped`：因为前面失败所以没跑。
 *
 * **没有 `running`**：v1 的执行是**同步**的（一口气跑完，没有可观察的"正在跑"窗口）——
 * 与 `aiActions.ActStep` 注释里那条「单个动作的执行是同步的」同款。
 * 写一个永远观察不到的状态，等于给界面留一个假的进度条。
 */
export type PlanStepStatus = 'proposed' | 'done' | 'failed' | 'skipped'

/** 状态的人话（任务页显示用） */
export const PLAN_STATUS_LABEL: Record<PlanStepStatus, string> = {
  proposed: '待执行',
  done: '已完成',
  failed: '失败',
  skipped: '未执行',
}

/** 计划里的一步（落盘形态） */
export interface PlanStep {
  /** 步骤序号（1 起；在一次运行的计划内唯一） */
  n: number
  /** 这一步要做什么（人话，界面直接显示） */
  title: string
  /** 这一步是哪种动作（`AiAction['type']`；只存名字，不存整个动作） */
  actionType: string
  /** 参数摘要（码点截断；与 C4 执行链同口径） */
  argsText: string
  /** 状态 */
  status: PlanStepStatus
  /** 失败原因（成功时为 null） */
  error: string | null
}

/**
 * 解析期的一步草稿（动作已过校验闸门，但还没执行、还没有状态）。
 * 与落盘形态的差别只有 `n` / `status` / `error` 三个字段。
 */
export interface PlanStepDraft {
  /** 模型给的人话标题；没给就是空串（界面落回动作的人话） */
  title: string
  /** 动作类型名 */
  actionType: string
  /** 参数摘要 */
  argsText: string
}

/** 造一份草稿（参数摘要走 C4 的同一把尺子） */
export function planStepDraft(actionType: string, title: string, args: unknown): PlanStepDraft {
  return { title, actionType, argsText: formatTraceArgs(args) }
}

/** 草稿 → 落盘形态（序号从 1 起；状态一律 `proposed`） */
export function planStepsFromDrafts(drafts: readonly PlanStepDraft[]): PlanStep[] {
  return drafts.slice(0, PLAN_MAX_STEPS).map((d, i) => ({
    n: i + 1,
    title: d.title,
    actionType: d.actionType,
    argsText: d.argsText,
    status: 'proposed' as const,
    error: null,
  }))
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

/** 非空字符串（去首尾空白）；不是就当没有 */
const str = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.trim() : '')

/** 非负整数；不是就当没有 */
const int = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null

const STATUSES: readonly PlanStepStatus[] = ['proposed', 'done', 'failed', 'skipped']

/**
 * 盘上的一步 → 合法步骤；**坏步骤返回 null（丢弃那一步）**。
 *
 * 盘上的东西可能被手改、被旧版本写过、被写坏 —— 逐条校验，坏的不连累好的
 * （与 `tasks.cleanToolTrace` 同款纪律）。
 */
export function sanitizePlanStep(v: unknown): PlanStep | null {
  if (!isRec(v)) return null
  const n = int(v.n)
  const title = clipPlanText(str(v.title), PLAN_TITLE_MAX)
  const actionType = clipPlanText(str(v.actionType), PLAN_ACTION_MAX)
  const status = STATUSES.includes(v.status as PlanStepStatus) ? (v.status as PlanStepStatus) : null
  if (n === null || n < 1 || !title || !actionType || !status) return null
  const error = v.error === null || v.error === undefined ? null : str(v.error)
  if (v.error !== null && v.error !== undefined && !error) return null
  return {
    n,
    title,
    actionType,
    argsText: clipPlanText(typeof v.argsText === 'string' ? v.argsText : '', TRACE_TEXT_MAX),
    status,
    error: error === null ? null : clipPlanText(error, TRACE_TEXT_MAX),
  }
}

/** 盘上的计划 → 合法步骤清单（坏步骤丢它自己；**先本数封顶、再序号重排**） */
export function sanitizePlan(v: unknown): PlanStep[] {
  if (!Array.isArray(v)) return []
  const out: PlanStep[] = []
  for (const e of v) {
    const one = sanitizePlanStep(e)
    if (one) out.push(one)
  }
  return capPlan(out).map((s, i) => ({ ...s, n: i + 1 }))
}

/** 步数上限（留最近的） */
export function capPlan(list: readonly PlanStep[]): PlanStep[] {
  return list.length <= PLAN_MAX_STEPS ? [...list] : list.slice(list.length - PLAN_MAX_STEPS)
}

/**
 * 逐步写回状态。**与执行链同源**：状态由同一份执行结果算出来，不另算一遍。
 *
 * 长度对不上（执行结果比步骤多 / 少）时**只按已有步骤写** —— 多的状态没有对应步骤，
 * 少的步骤保持原样。**不猜、不补**。
 */
export function setPlanStatuses(
  list: readonly PlanStep[],
  statuses: readonly PlanStepStatus[],
  errors: readonly (string | null)[] = [],
): PlanStep[] {
  return list.map((s, i) => {
    const status = statuses[i]
    if (!status) return s
    const raw = status === 'failed' ? (errors[i] ?? s.error) : null
    return { ...s, status, error: raw === null || raw === '' ? null : clipPlanText(raw, TRACE_TEXT_MAX) }
  })
}

/** 执行时间线的一步（与 `aiActions.ActStep` 同形；这里不 import 它，避免纯层反向依赖） */
export type PlanVerdict = 'pending' | 'running' | 'ok' | 'fail' | 'skipped'

/**
 * 执行结果的一步 → 计划里的一步状态。
 *
 * **与 `actStepStatuses` 同源**：`ok` 才算完成，`fail` 这一条失败，`skipped` 是前面失败
 * 所以没跑。`pending` / `running` 在执行结束后的写回里不会出现（v1 同步执行），
 * 但类型上保留并落回 `proposed` —— 不写一个永远观察不到的状态。
 */
export function planStatusOf(s: PlanVerdict): PlanStepStatus {
  if (s === 'ok') return 'done'
  if (s === 'fail') return 'failed'
  if (s === 'skipped') return 'skipped'
  return 'proposed'
}

/** 计划的一眼汇总（任务页那行小字用） */
export interface PlanSummary {
  /** 总步数 */
  count: number
  /** 跑成的步数 */
  done: number
  /** 没做成的步数 */
  failed: number
  /** 因前面失败而没跑的步数 */
  skipped: number
  /** 还没跑的步数 */
  proposed: number
}

export function planSummary(list: readonly PlanStep[]): PlanSummary {
  let done = 0
  let failed = 0
  let skipped = 0
  let proposed = 0
  for (const s of list) {
    if (s.status === 'done') done += 1
    else if (s.status === 'failed') failed += 1
    else if (s.status === 'skipped') skipped += 1
    else proposed += 1
  }
  return { count: list.length, done, failed, skipped, proposed }
}
