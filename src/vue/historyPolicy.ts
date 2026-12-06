/**
 * 历史预算策略（C12 / 2026-12-06）。
 *
 * 解决的是 C8 的固定 6000 字符 / 12 条在小模型上够用、在长上下文模型上过早压缩的问题：
 * **预算按 provider 可配，默认 8000 字符；预算越大，允许保留的轮数越多（上限 200）。**
 * 这不是「把模型上下文塞满」——真正发出去的仍是有界摘录；原文一直在会话历史 / `turns`
 * 里，压缩只影响发给模型的那一份请求（UI 的「原文仍在会话历史」就是这句话）。
 * Rust 历史落盘按 `merge_messages` 增量合并，压缩请求不会覆盖更早的完整 transcript。
 *
 * 为什么放在独立纯模块：`aiSettings`（配置清洗）、`aiChat`（压缩）、`agentTurn`（组装
 * 请求）三处要共用同一套范围与夹取规则；放在任何一处都会让另外两处各写一份。
 */

/** 允许设置的最小预算（再小会把一整轮都压掉，摘要没有意义） */
export const HISTORY_CHARS_MIN = 2_000
/** 允许设置的最大预算（200k 字符；再大请先考虑模型真实上下文与费用，不是本模块替用户决定） */
export const HISTORY_CHARS_MAX = 200_000
/** 缺省预算：老配置 / 新 provider 没填时用它 */
export const HISTORY_CHARS_DEFAULT = 8_000
/** 至少保留的最近轮数（与 C8 原来的 12 条同值） */
export const HISTORY_TURNS_BASE = 12
/** 预算很大时最多保留的轮数；与最大预算同量级（200k / 1k），避免「预算没用完却先被条数压掉」 */
export const HISTORY_TURNS_MAX = 200

/**
 * provider 的**有效**历史预算：缺省 / 坏值回落默认，超出范围夹到边界。
 * 读盘清洗（`parseAiDoc`）已经挡过一遍；这里再夹一次，是因为调用方可能直接构造 provider
 * 对象（测试、将来的后台宿主），不该让一个坏值把请求撑爆。
 */
export function historyCharsOf(provider?: { historyChars?: number } | null): number {
  const n = provider?.historyChars
  if (typeof n !== 'number' || !Number.isFinite(n)) return HISTORY_CHARS_DEFAULT
  return Math.min(HISTORY_CHARS_MAX, Math.max(HISTORY_CHARS_MIN, Math.round(n)))
}

/**
 * 与预算匹配的最近轮数：默认 8000 → 12 条；16000 → 16 条；200000 → 200 条。
 * 保留轮数随预算线性放宽，但不低于 C8 的 12、不超过 200。
 */
export function historyMaxFor(budget: number): number {
  const b = Number.isFinite(budget) ? budget : HISTORY_CHARS_DEFAULT
  return Math.min(HISTORY_TURNS_MAX, Math.max(HISTORY_TURNS_BASE, Math.ceil(b / 1000)))
}

/** 压缩提示的唯一文案：没有压缩就是 null；有压缩时明确说原文仍在历史里 */
export function historyNoteText(compressed: number): string | null {
  return compressed > 0
    ? `已压缩 ${compressed} 轮（原文仍在会话历史，可向上滚动查看）`
    : null
}
