/**
 * 工具执行链的**文本口径**（C4.1，2026-12-03；沿自千问分支的 C4 富轨迹）。
 *
 * 这一层只做两件事：把参数对象折成一行可审计的摘要（`formatTraceArgs`），
 * 以及给「这一步走了哪条审批结果」一个稳定枚举（`TraceDecision`）。
 * 轨迹的落盘形状与清洗仍在 `tasks.ts`（旧档 `{name,argsHint,ok,ms}` 原样兼容）。
 *
 * 三条纪律（与 `tasks.ts` 同源）：
 * 1. **纯函数**：不碰存储、不碰界面；
 * 2. **参数只留摘要**：按码点截断，不落全量正文（工具参数可能含用户不想留盘的内容）；
 * 3. **摘要失败不许连累整条记录**：序列化失败（循环引用）留空串，执行链照记。
 */

/** 这一步实际走了哪条审批结果：自动执行 / 用户允许 / 用户拒绝 */
export type TraceDecision = 'auto' | 'allowed' | 'denied'

/** 参数 / 失败原因摘要的上限（码点） */
export const TRACE_TEXT_MAX = 160

/** 码点截断（中文与 emoji 各算一个字；与 `tasks.ts` 的 `cutGoal` 同一口径） */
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
