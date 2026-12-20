/**
 * 上下文预算 v2 的纯函数（2026-12-20）。
 *
 * v1 的 usage 只是**事后**记账；这里是**事前**的粗估与裁剪：
 * - `estimateTokens` 是离线启发式（**不是 tokenizer**）：ASCII 约 4 字符 / token，
 *   其余码点 1 字符 / token，另加每条消息 4 token 的开销。它只用于**预算比较**，
 *   不是账单；UI 与报错一律称「估算」。
 * - `fitMessagesToWindow` 在给定的 `contextWindow` 下，对「历史字符预算」做二分：
 *   调用方给一个 build(historyChars) → 消息数组的纯回调，找到能塞进
 *   `contextWindow − 输出预留 − 工具 schema` 的最大一档；最小档仍超 ⇒ `over: true`。
 *   没配 `contextWindow` 的 provider 根本不调用这里（老行为逐字不变）。
 */

/** 上下文窗口的合法范围（tokens；给表单校验与读档清洗共用） */
export const CONTEXT_WINDOW_MIN = 1_024
export const CONTEXT_WINDOW_MAX = 2_000_000
/** 输出上限的合法范围（tokens） */
export const MAX_OUTPUT_TOKENS_MIN = 16
export const MAX_OUTPUT_TOKENS_MAX = 131_072
/** 没配 maxOutputTokens 时，从窗口里给回答预留的估算空间（tokens） */
export const DEFAULT_OUTPUT_RESERVE_TOKENS = 1_024
/** 每条消息的固定开销（角色、分隔等），粗略值 */
export const MESSAGE_OVERHEAD_TOKENS = 4

/**
 * 文本 → 估算 token 数。逐**码点**（不是 UTF-16 code unit）：
 * ASCII（< 0x80）累计后每 4 个算 1 token（向上取整）；非 ASCII 每个算 1 token。
 * 空串为 0。结果只用于预算比较、只增不减的确定性函数。
 */
export function estimateTokens(text: string): number {
  let ascii = 0
  let wide = 0
  for (const ch of text) {
    if (ch.codePointAt(0)! < 0x80) ascii += 1
    else wide += 1
  }
  return Math.ceil(ascii / 4) + wide
}

/** 一组消息的估算（含每条消息的固定开销）。不看 role —— 旧消息结构只有 content 是公共字段 */
export function estimateMessagesTokens(messages: readonly { content: string }[]): number {
  let total = 0
  for (const m of messages) total += estimateTokens(m.content) + MESSAGE_OVERHEAD_TOKENS
  return total
}

/** 回答的预留：配了 maxOutputTokens 就用它，否则用保守的默认值（1024） */
export function outputReserveTokens(maxOutputTokens?: number | null): number {
  return typeof maxOutputTokens === 'number' && Number.isFinite(maxOutputTokens) && maxOutputTokens > 0
    ? Math.floor(maxOutputTokens)
    : DEFAULT_OUTPUT_RESERVE_TOKENS
}

export interface FitWindowOptions {
  /** provider 配的上下文窗口（tokens）。只有调用方确认配了才进来 */
  contextWindow: number
  maxOutputTokens?: number | null
  /** 用户字符预算（historyCharsOf 的结果）—— 二分的上界 */
  configuredChars: number
  /** `estimateTokens(JSON.stringify(tools))`；没开工具就是 0 */
  toolTokens?: number
}

export interface FitWindowResult<M extends { content: string }> {
  messages: M[]
  /** 实际传给 build 的历史字符预算 */
  chars: number
  /** 估算的总输入（messages + 工具 schema） */
  promptTokens: number
  /** 允许的输入上限 = contextWindow − 输出预留（含工具 schema） */
  allowedTokens: number
  /** 最小档仍然超（调用方应当不发请求并给用户看原因） */
  over: boolean
}

/**
 * 在 contextWindow 内找最大可容纳的「历史字符预算」。
 *
 * `build(chars)` 必须是同一条纯构建（通常是 buildMessages 的闭包）——
 * 二分只改历史预算、不改 system / 工具 / 状态栏；估算随 chars 单调不减时结果稳定。
 * 预算比较用 `estimateMessagesTokens(messages) + toolTokens`。
 */
export function fitMessagesToWindow<M extends { content: string }>(
  build: (historyChars: number) => M[],
  opts: FitWindowOptions,
): FitWindowResult<M> {
  const allowedTokens = opts.contextWindow - outputReserveTokens(opts.maxOutputTokens)
  const toolTokens = opts.toolTokens ?? 0
  const evaluate = (chars: number): { messages: M[]; chars: number; promptTokens: number } => {
    const messages = build(chars)
    return { messages, chars, promptTokens: estimateMessagesTokens(messages) + toolTokens }
  }
  const top = evaluate(opts.configuredChars)
  if (top.promptTokens <= allowedTokens) return { ...top, allowedTokens, over: false }
  // 上界装不下：二分找「装得下的最大字符预算」；找不到 ⇒ 最小档也不行 ⇒ over
  let lo = 0
  let hi = opts.configuredChars
  let best: ReturnType<typeof evaluate> | null = null
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2)
    const ev = evaluate(mid)
    if (ev.promptTokens <= allowedTokens) {
      best = ev
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  if (best) return { ...best, allowedTokens, over: false }
  return { ...evaluate(0), allowedTokens, over: true }
}
