/**
 * 工具执行链（tool trace）的纯层（通用 agent 应用转型 C4，2026-12-02）。
 *
 * 为什么要有这一层：**判据③「执行可追溯」此前完全不存在** —— 任务账本只存状态，
 * 工具调用的名字、参数、结果、成败、耗时全活在内存里，转一圈就没了。
 * 采购公告里这叫"操作日志记录功能，以便记录和追溯"；对产品来说它是
 * "那条任务当时到底调了什么、哪一步被拒绝了"的唯一凭据。
 *
 * 四条纪律（与 `tasks.ts` / `aiMemory.ts` 同源）：
 *
 * 1. **纯函数**：不碰存储、不碰界面、不发请求 —— 这样"该不该留、留多少、怎么截"
 *    这些判定可以不开浏览器就断言。
 * 2. **盘上的不可信**：坏条目**逐条丢弃**（与任务账本同款），一条坏记录不许把
 *    整次运行作废 —— 执行链是线索，不是全有全无的凭证。
 * 3. **有上限**：一次运行 `TRACE_MAX_PER_RUN` 条、整份任务文档 `TRACE_MAX_TOTAL` 条、
 *    文本 `TRACE_TEXT_MAX` 字 —— 执行链是审计线索，不是日志仓库。
 * 4. **参数与结果只留摘要**：按码点截断，不落全量正文（工具结果可能很长，
 *    也可能含用户不想留在盘上的内容）。
 *
 * 两条路的执行都从这里记账：**原生 tool-calling**（`toolExec` 唯一路由）与
 * **`@@act` 提议批处理**（用户点「照做」）。少记一条路，这条链就是假的。
 */

import type { ToolApproval, ToolRisk, ToolSource } from './toolRegistry'

/** 一次运行里最多留多少条执行记录（留最近的） */
export const TRACE_MAX_PER_RUN = 30
/** 整份任务文档里最多留多少条（跨任务、跨运行共算；留最近的） */
export const TRACE_MAX_TOTAL = 300
/** 参数 / 结果 / 错误文本的上限（码点） */
export const TRACE_TEXT_MAX = 160

/**
 * 这一步的审批结果：
 * - `auto`：只读工具自动执行，没打断用户；
 * - `allowed`：用户点了「允许」；
 * - `denied`：用户点了「拒绝」，**这一步没有执行**。
 */
export type TraceDecision = 'auto' | 'allowed' | 'denied'

/** 一条执行记录（落盘形态） */
export interface ToolTraceEntry {
  /** 工具步 id（`@@act` 那条路是动作序号） */
  id: string
  /** 工具 wire 名（`@@act` 那条路是注册表里的 wire 名） */
  name: string
  /** 来源：内置动作 / 外部服务 */
  source: ToolSource
  /** 风险：读 / 写 / 未知 */
  risk: ToolRisk
  /** 审批策略：自动 / 每次都要点头 */
  approval: ToolApproval
  /** 这一步实际走了哪条审批结果 */
  decision: TraceDecision
  /** 参数摘要（码点截断） */
  argsText: string
  /** 结果摘要（码点截断；失败时为空） */
  resultText: string
  /** 成败 */
  ok: boolean
  /** 失败原因（成功时为 null；码点截断） */
  error: string | null
  /** 起止时刻（毫秒） */
  startedAt: number
  endedAt: number
  /** 耗时（毫秒；不早于 0） */
  durationMs: number
}

/** 码点截断（中文与 emoji 各算一个字；同一口径见 `tasks.ts` 的 `cutGoal`） */
export function clipTraceText(s: string, max: number = TRACE_TEXT_MAX): string {
  const chars = Array.from(s)
  if (chars.length <= max) return chars.join('')
  return chars.slice(0, max).join('') + '…'
}

/**
 * 参数摘要：JSON 一行 + 截断。
 *
 * **不是对象就当没有参数**（数组 / 字符串 / null 都一样）—— 工具参数按契约是对象，
 * 收到别的形状说明这一层看到的是别的东西，宁可留空也不要记一段看不懂的东西。
 * 序列化失败（循环引用）同样留空：**执行链不许因为摘要失败而丢整条记录**。
 */
export function formatTraceArgs(args: unknown): string {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return ''
  try {
    const text = JSON.stringify(args)
    return typeof text === 'string' ? clipTraceText(text) : ''
  } catch {
    return ''
  }
}

/** 造一条记录（执行器与 `@@act` 那条路都用它，保证两个出口的形状一致） */
export interface TraceInput {
  id: string
  name: string
  source: ToolSource
  risk: ToolRisk
  approval: ToolApproval
  decision: TraceDecision
  args?: unknown
  result?: string | null
  ok: boolean
  error?: string | null
  startedAt: number
  endedAt: number
}

export function traceEntryFrom(input: TraceInput): ToolTraceEntry {
  const error = input.error ? clipTraceText(input.error) : null
  return {
    id: input.id,
    name: input.name,
    source: input.source,
    risk: input.risk,
    approval: input.approval,
    decision: input.decision,
    argsText: formatTraceArgs(input.args),
    resultText: input.ok ? clipTraceText(input.result ?? '') : '',
    ok: input.ok,
    error,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    durationMs: Math.max(0, input.endedAt - input.startedAt),
  }
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

/** 非空字符串（去首尾空白）；不是就当没有 */
const str = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.trim() : '')

/** 非负有限数；不是就当没有 */
const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null

/** 落在清单里就返回它，不在就 null（枚举字段不许猜） */
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T | null =>
  allowed.includes(v as T) ? (v as T) : null

const SOURCES: readonly ToolSource[] = ['builtin', 'mcp']
const RISKS: readonly ToolRisk[] = ['read', 'write', 'unknown']
const APPROVALS: readonly ToolApproval[] = ['auto', 'always']
const DECISIONS: readonly TraceDecision[] = ['auto', 'allowed', 'denied']

/**
 * 盘上的一条 → 合法记录；**坏条目返回 null（丢弃那一条）**。
 *
 * 盘上的东西可能被手改、被旧版本写过、被写坏 —— 逐条校验，坏的不连累好的。
 * 文本字段在读的时候**再截一次**：写进去时截过，但盘上的可能比这更早、也可能更长。
 */
export function sanitizeTrace(v: unknown): ToolTraceEntry | null {
  if (!isRec(v)) return null
  const id = str(v.id)
  const name = str(v.name)
  const source = oneOf(v.source, SOURCES)
  const risk = oneOf(v.risk, RISKS)
  const approval = oneOf(v.approval, APPROVALS)
  const decision = oneOf(v.decision, DECISIONS)
  const startedAt = num(v.startedAt)
  const endedAt = num(v.endedAt)
  const durationMs = num(v.durationMs)
  if (!id || !name || !source || !risk || !approval || !decision) return null
  if (startedAt === null || endedAt === null || durationMs === null) return null
  if (typeof v.ok !== 'boolean') return null
  // error：null / 缺省 = 没有；否则必须是非空字符串
  const rawError = v.error
  const hasError = rawError !== null && rawError !== undefined
  const error = hasError ? str(rawError) : null
  if (hasError && !error) return null
  return {
    id,
    name,
    source,
    risk,
    approval,
    decision,
    argsText: clipTraceText(typeof v.argsText === 'string' ? v.argsText : ''),
    resultText: clipTraceText(typeof v.resultText === 'string' ? v.resultText : ''),
    ok: v.ok,
    error: error === null ? null : clipTraceText(error),
    startedAt,
    endedAt,
    durationMs,
  }
}

/** 一次运行里的条数上限（留最近的） */
export function capTrace(list: readonly ToolTraceEntry[]): ToolTraceEntry[] {
  return list.length <= TRACE_MAX_PER_RUN ? [...list] : list.slice(list.length - TRACE_MAX_PER_RUN)
}

/** 一段执行链的汇总（任务页那行小字用） */
export interface TraceSummary {
  /** 总条数 */
  count: number
  /** 成功条数 */
  ok: number
  /** 失败条数 */
  failed: number
  /** 被用户拒绝的条数 */
  denied: number
  /** 总耗时（毫秒） */
  totalMs: number
}

export function traceSummary(list: readonly ToolTraceEntry[]): TraceSummary {
  let ok = 0
  let failed = 0
  let denied = 0
  let totalMs = 0
  for (const e of list) {
    if (e.ok) ok += 1
    else failed += 1
    if (e.decision === 'denied') denied += 1
    totalMs += e.durationMs
  }
  return { count: list.length, ok, failed, denied, totalMs }
}
