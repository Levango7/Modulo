/**
 * AI 模型服务配置的**纯函数层**（F-12 一期，设计稿 `docs/design/F-12-AI-WIRING.md` §4）。
 *
 * 为什么单独成文件：地址判据、文档解析、增删改、密钥草稿这四件事都不碰 IO，也不碰组件状态，
 * 满足本仓受测层的纳入判据（「不开浏览器也能断言」）。留在 `AiLabSection.vue` 里的话，
 * 「填 `http://ai.example.com` 该不该拒」这种判据就只能靠 E2E 兜底 —— 而 E2E 一跑十几分钟。
 *
 * 三条纪律：
 * 1. **地址判据与 Rust 同一张表**：私网/保留地址的名单不在这里另抄一份，直接用
 *    `@levango7/engine/watch` 的 `blockedReason`（与 `src-tauri/src/net.rs` 已经对齐两轮）。
 *    这里的文案只是输入时的即时反馈，真值与最终裁决都在 Rust（`ai::protocol::validate_base_url`）。
 * 2. **文档解析不可信输入**：盘上的 JSON 可能是手改的、旧版的、写坏的。逐条清洗，
 *    坏条目丢弃而不是整份报废 —— 一条坏数据不该让用户另外三条配置一起消失。
 * 3. **密钥不进这份文档**（AC-09）：这里只有 `keyConfigured` 布尔与输入框草稿，
 *    真正的密钥从 `AiLabSection` 直接交给 `ai_set_key`，不经过任何序列化。
 */

import { blockedReason } from '@levango7/engine/watch'
import {
  HISTORY_CHARS_DEFAULT,
  HISTORY_CHARS_MAX,
  HISTORY_CHARS_MIN,
} from './historyPolicy'
import {
  CONTEXT_WINDOW_MAX,
  CONTEXT_WINDOW_MIN,
  MAX_OUTPUT_TOKENS_MAX,
  MAX_OUTPUT_TOKENS_MIN,
} from './tokenBudget'
import type { PriceConfig } from './tokenBudget'

/** 配置文档名。**必须与 Rust 的 `ai::settings::SETTINGS_DOC` 一字不差** —— 它按名字读盘 */
export const AI_DOC_KEY = 'ai-settings.v1'

/** 契约枚举（与 Rust `ProviderCfg.kind` 同名） */
export type ProviderKind = 'openai-compatible' | 'ollama'
export const PROVIDER_KINDS: readonly ProviderKind[] = ['openai-compatible', 'ollama']

/** F-32：单会话 token 上限范围（前端配置字段；0 / 缺省 = 不限） */
export const TOKEN_BUDGET_MIN = 100
export const TOKEN_BUDGET_MAX = 10_000_000

export interface AiProvider {
  id: string
  kind: ProviderKind
  baseUrl: string
  model: string
  /** P1b（契约 §2.3）：这位为真，`ai_chat` 才带 `tools`；盘上缺键 = false（老条目零改动） */
  supportsTools: boolean
  /**
   * C12：本 provider 的历史字符预算。缺省 = 8000；越大保留的最近轮数越多。
   * 前端配置字段（Rust `ProviderCfg` 不消费、按未知键忽略），不影响 `ai_chat` wire。
   */
  historyChars?: number
  /**
   * F-32：单会话 token 预算上限（缺省 = 不限）。前端配置字段（Rust 按未知键忽略）；
   * 只在当前会话内累计 usage 判断，超限拒绝发起新消息。
   */
  tokenBudget?: number
  /**
   * F-33：流式请求是否带 `stream_options.include_usage`（缺省 true；写 false 才落盘）。
   * 关掉可兼容不认该字段的服务商，代价是这一路对话用量记未知。
   */
  usageStream?: boolean
  /** F-34：费用估算单价（每百万 token，非负数字；两项都填才算费用；仅前端展示用） */
  currency?: 'CNY' | 'USD'
  inputPricePerM?: number
  outputPricePerM?: number
  /** 上下文预算 v2：模型窗口（tokens）；缺省 = 不启用 token-aware 裁剪（老行为） */
  contextWindow?: number
  /** 上下文预算 v2：单次输出上限（tokens）；配了才发 max_tokens 并从窗口里预留 */
  maxOutputTokens?: number
}

/** `ai_providers` 的返回条目（Rust `ProviderView`，camelCase） */
export interface ProviderView {
  id: string
  kind: string
  baseUrl: string
  model: string
  keyConfigured: boolean
  ready: boolean
  supportsTools: boolean
}

/** 编辑表单里正在敲的那份（保存前不落盘） */
export interface ProviderDraft {
  kind: ProviderKind
  baseUrl: string
  model: string
  supportsTools: boolean
  /** 可空 = 默认 8000；给值就必须在 HISTORY_CHARS_MIN..MAX 内 */
  historyChars?: number
  /** F-32：单会话 token 上限；可空 = 不限，给值必须在 TOKEN_BUDGET_MIN..MAX 内 */
  tokenBudget?: number
  /** F-33：是否请求流式 usage 统计（缺省 true；仅 false 落盘） */
  usageStream?: boolean
  /** F-34：费用估算单价（两项同时给才生效；货币留空 = CNY） */
  currency?: 'CNY' | 'USD'
  inputPricePerM?: number
  outputPricePerM?: number
  /** 上下文预算 v2：模型窗口（tokens，可空 = 不启用） */
  contextWindow?: number
  /** 上下文预算 v2：输出上限（tokens，可空 = 不设 max_tokens） */
  maxOutputTokens?: number
}

/** 本机三个写法：Ollama / LM Studio 就住这儿，明文 http 也放行（与 Rust 的 `is_local_host` 同集） */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])

/**
 * 从 authority 段取主机：去 userinfo、去端口、去 IPv6 的方括号，统一小写。
 *
 * **userinfo 必须先剥**：`https://evil.com@169.254.169.254/` 的实际主机是后面那个，
 * 不剥就按 `evil.com` 判成公网地址放行 —— 而请求会打到云元数据端点。Rust 侧同样的剥法。
 */
function hostOf(authority: string): string {
  const at = authority.lastIndexOf('@')
  const bare = at < 0 ? authority : authority.slice(at + 1)
  if (bare.startsWith('[')) {
    const end = bare.indexOf(']')
    // 未闭合的畸形串整段当主机（与 Rust 的 extract_host 同处置）：剥掉方括号后
    // 引擎的 blockedReason 仍会把它认成 `::1` 并拒掉
    return (end < 0 ? bare : bare.slice(1, end)).toLowerCase()
  }
  const colon = bare.indexOf(':')
  return (colon < 0 ? bare : bare.slice(0, colon)).toLowerCase()
}

/**
 * 地址判据。返回 `null` 表示放行，否则是给人看的一句话。
 *
 * 与 Rust `validate_base_url` 逐条对齐（空格、大小写、本机豁免、黑名单），
 * 差别只有一处：空输入这里给"不能为空"，Rust 那边落到 scheme 那条 —— 两边结论都是拒。
 */
export function checkBaseUrl(input: string): string | null {
  const raw = input.trim()
  if (!raw) return '模型服务地址不能为空'
  // 只认小写 scheme：Rust 的 strip_prefix 是大小写敏感的，这里放宽就会出现
  // 「前端放行、Rust 拒绝」那种最难解释的分叉
  const m = /^(https?):\/\//.exec(raw)
  if (!m) return '模型服务地址必须以 https:// 或 http:// 开头'
  const authority = raw.slice(m[0].length).split('/')[0]
  const host = hostOf(authority)
  if (m[1] === 'http') {
    return LOCAL_HOSTS.has(host) ? null : '明文 http 只允许本机地址（localhost / 127.0.0.1），云端必须用 https'
  }
  if (!host) return '模型服务地址缺少主机名'
  if (LOCAL_HOSTS.has(host)) return null
  const reason = blockedReason(host)
  return reason ? `${reason}（${host}）—— 模型服务要么是公网 https 地址，要么是本机地址` : null
}

/** 表单整体校验：地址先过判据，模型名必填（Rust 侧不校验模型名，它只影响服务端 404） */
export function checkDraft(draft: ProviderDraft): string | null {
  const urlError = checkBaseUrl(draft.baseUrl)
  if (urlError) return urlError
  if (!draft.model.trim()) return '模型名不能为空（例如 gpt-4o-mini 或 qwen2.5:7b）'
  if (
    draft.historyChars !== undefined &&
    (!Number.isInteger(draft.historyChars) ||
      draft.historyChars < HISTORY_CHARS_MIN ||
      draft.historyChars > HISTORY_CHARS_MAX)
  ) {
    return `历史预算需为 ${HISTORY_CHARS_MIN}–${HISTORY_CHARS_MAX} 的整数（留空 = 默认 ${HISTORY_CHARS_DEFAULT}）`
  }
  if (
    draft.contextWindow !== undefined &&
    (!Number.isInteger(draft.contextWindow) ||
      draft.contextWindow < CONTEXT_WINDOW_MIN ||
      draft.contextWindow > CONTEXT_WINDOW_MAX)
  ) {
    return `上下文窗口需为 ${CONTEXT_WINDOW_MIN}–${CONTEXT_WINDOW_MAX} tokens 的整数（留空 = 不启用 token 预算）`
  }
  if (
    draft.maxOutputTokens !== undefined &&
    (!Number.isInteger(draft.maxOutputTokens) ||
      draft.maxOutputTokens < MAX_OUTPUT_TOKENS_MIN ||
      draft.maxOutputTokens > MAX_OUTPUT_TOKENS_MAX)
  ) {
    return `输出上限需为 ${MAX_OUTPUT_TOKENS_MIN}–${MAX_OUTPUT_TOKENS_MAX} tokens 的整数（留空 = 不设 max_tokens）`
  }
  if (
    draft.contextWindow !== undefined &&
    draft.maxOutputTokens !== undefined &&
    draft.maxOutputTokens >= draft.contextWindow
  ) {
    return '输出上限必须小于上下文窗口'
  }
  if (
    draft.tokenBudget !== undefined &&
    (!Number.isInteger(draft.tokenBudget) ||
      draft.tokenBudget < TOKEN_BUDGET_MIN ||
      draft.tokenBudget > TOKEN_BUDGET_MAX)
  ) {
    return `token 上限需为 ${TOKEN_BUDGET_MIN}–${TOKEN_BUDGET_MAX} 的整数（留空 = 不限）`
  }
  const hasInputPrice = draft.inputPricePerM !== undefined
  const hasOutputPrice = draft.outputPricePerM !== undefined
  if (hasInputPrice || hasOutputPrice) {
    if (!hasInputPrice || !hasOutputPrice) {
      return '输入 / 输出单价需同时填写（每百万 token 价格，都留空 = 不显示费用）'
    }
    if (
      !Number.isFinite(draft.inputPricePerM) ||
      !Number.isFinite(draft.outputPricePerM) ||
      draft.inputPricePerM! < 0 ||
      draft.outputPricePerM! < 0 ||
      draft.inputPricePerM! > 1_000_000 ||
      draft.outputPricePerM! > 1_000_000
    ) {
      return '单价需为 0–1,000,000 的数字（每百万 token）'
    }
  }
  return null
}

function asKind(v: unknown): ProviderKind {
  return typeof v === 'string' && (PROVIDER_KINDS as readonly string[]).includes(v) ? (v as ProviderKind) : 'openai-compatible'
}

function asText(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/** C12：历史预算只认范围内的整数；缺键 / 坏值 / 超界都不猜，回落默认 */
function asHistoryChars(v: unknown): number | undefined {
  return asIntInRange(v, HISTORY_CHARS_MIN, HISTORY_CHARS_MAX)
}

/** 可选整数字段：只收范围内的整数；缺键 / 坏值 / 超界 / 小数都不猜 */
function asIntInRange(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v)) return undefined
  if (v < min || v > max) return undefined
  return v
}

/** F-32：token 上限只认范围内的整数；缺键 / 坏值 / 超界都不猜，按不限处理 */
function asTokenBudget(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v)) return undefined
  if (v < TOKEN_BUDGET_MIN || v > TOKEN_BUDGET_MAX) return undefined
  return v
}

/** F-34：单价只认 0..1e6 的有限数（允许小数，如 0.5 元/百万）；否则 undefined */
function asPrice(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1_000_000) return undefined
  return v
}

function asCurrency(v: unknown): 'CNY' | 'USD' | undefined {
  return v === 'USD' ? 'USD' : v === 'CNY' ? 'CNY' : undefined
}

/** F-34：价格字段只在输入 / 输出单价都合法时成组返回（单边/坏值整组丢弃） */
function priceFields(src: {
  currency?: unknown
  inputPricePerM?: unknown
  outputPricePerM?: unknown
} | null | undefined): Pick<AiProvider, 'currency' | 'inputPricePerM' | 'outputPricePerM'> {
  if (!src) return {}
  const inputPricePerM = asPrice(src.inputPricePerM)
  const outputPricePerM = asPrice(src.outputPricePerM)
  if (inputPricePerM === undefined || outputPricePerM === undefined) return {}
  const currency = asCurrency(src.currency)
  return { inputPricePerM, outputPricePerM, ...(currency ? { currency } : {}) }
}

/** F-34：provider 的可用单价配置（给费用估算用；没配返回 null） */
export function providerPrice(
  p: Pick<AiProvider, 'currency' | 'inputPricePerM' | 'outputPricePerM'> | null | undefined,
): PriceConfig | null {
  const f = priceFields(p)
  if (f.inputPricePerM === undefined || f.outputPricePerM === undefined) return null
  return {
    currency: f.currency === 'USD' ? 'USD' : 'CNY',
    inputPerM: f.inputPricePerM,
    outputPerM: f.outputPricePerM,
  }
}

/** F-34：顶层预算配置（存在同一份 AI 文档；与 provider 列表读侧分开） */
export interface AiBudgetConfig {
  globalTokenBudget?: number
  monthlyTokenBudget?: number
  taskTokenBudget?: number
}

/** F-34：读顶层预算（坏值 / 缺键都丢；范围同 TOKEN_BUDGET_MIN..MAX） */
export function parseAiBudget(raw: string | null): AiBudgetConfig {
  if (!raw) return {}
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {}
  const o = obj as Record<string, unknown>
  const out: AiBudgetConfig = {}
  const g = asTokenBudget(o.globalTokenBudget)
  const m = asTokenBudget(o.monthlyTokenBudget)
  const t = asTokenBudget(o.taskTokenBudget)
  if (g !== undefined) out.globalTokenBudget = g
  if (m !== undefined) out.monthlyTokenBudget = m
  if (t !== undefined) out.taskTokenBudget = t
  return out
}

/**
 * 读配置文档。坏条目逐条丢弃：
 * - 没有非空 `id` 的条目**没法寻址**（密钥、探测、删除全按 id），留着只会变成点不动的行；
 * - 重复 id 只留第一条（后一条会覆盖前一条的密钥，两种结果都错）；
 * - `kind` 缺省/不认识 → `openai-compatible`（契约枚举的第一个，也是存量文档的形状）。
 */
export function parseAiDoc(raw: string | null): AiProvider[] {
  if (!raw) return []
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch {
    return []
  }
  if (typeof obj !== 'object' || obj === null) return []
  const list = (obj as { providers?: unknown }).providers
  if (!Array.isArray(list)) return []
  const out: AiProvider[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue
    const o = item as Record<string, unknown>
    const id = asText(o.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const historyChars = asHistoryChars(o.historyChars)
    const contextWindow = asIntInRange(o.contextWindow, CONTEXT_WINDOW_MIN, CONTEXT_WINDOW_MAX)
    const maxOutputTokens = asIntInRange(o.maxOutputTokens, MAX_OUTPUT_TOKENS_MIN, MAX_OUTPUT_TOKENS_MAX)
    const tokenBudget = asTokenBudget(o.tokenBudget)
    out.push({
      id,
      kind: asKind(o.kind),
      baseUrl: asText(o.baseUrl),
      model: asText(o.model),
      supportsTools: o.supportsTools === true,
      ...(historyChars !== undefined ? { historyChars } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(tokenBudget !== undefined ? { tokenBudget } : {}),
      ...(o.usageStream === false ? { usageStream: false } : {}),
      ...priceFields(o),
    })
  }
  return out
}

/**
 * F-20：读顶层「核验未通过自动补一轮」开关。缺省 / 坏文档 = false（默认关闭）；
 * 开关与 provider 列表同存一份文档，但读侧分开——老的 `parseAiDoc` 调用方零改动。
 */
export function parseAiAutoCorrect(raw: string | null): boolean {
  if (!raw) return false
  try {
    const obj: unknown = JSON.parse(raw)
    return (
      typeof obj === 'object' &&
      obj !== null &&
      (obj as { autoCorrect?: unknown }).autoCorrect === true
    )
  } catch {
    return false
  }
}

/**
 * 写配置文档。字段逐个点名而不是展开对象：盘上多出来的键（将来的、手改的）不该被
 * 悄悄带回去。`historyChars` 是 C12 的前端配置字段（Rust `ProviderCfg` 按未知键忽略），
 * 只有设置过才写 —— 老文档的形状逐字不变。`autoCorrect`（F-20）同理：只在打开时写 true。
 */
export function serializeAiDoc(
  list: readonly AiProvider[],
  autoCorrect = false,
  budget: AiBudgetConfig = {},
): string {
  const globalTokenBudget = asTokenBudget(budget.globalTokenBudget)
  const monthlyTokenBudget = asTokenBudget(budget.monthlyTokenBudget)
  const taskTokenBudget = asTokenBudget(budget.taskTokenBudget)
  return JSON.stringify({
    providers: list.map((p) => {
      const historyChars = asHistoryChars(p.historyChars)
      const contextWindow = asIntInRange(p.contextWindow, CONTEXT_WINDOW_MIN, CONTEXT_WINDOW_MAX)
      const maxOutputTokens = asIntInRange(p.maxOutputTokens, MAX_OUTPUT_TOKENS_MIN, MAX_OUTPUT_TOKENS_MAX)
      const tokenBudget = asTokenBudget(p.tokenBudget)
      return {
        id: p.id,
        kind: p.kind,
        baseUrl: p.baseUrl,
        model: p.model,
        supportsTools: p.supportsTools,
        ...(historyChars !== undefined ? { historyChars } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        ...(tokenBudget !== undefined ? { tokenBudget } : {}),
        ...(p.usageStream === false ? { usageStream: false } : {}),
        ...priceFields(p),
      }
    }),
    ...(autoCorrect ? { autoCorrect: true } : {}),
    ...(globalTokenBudget !== undefined ? { globalTokenBudget } : {}),
    ...(monthlyTokenBudget !== undefined ? { monthlyTokenBudget } : {}),
    ...(taskTokenBudget !== undefined ? { taskTokenBudget } : {}),
  })
}

/**
 * 新 provider 的 id：`p-<36 进制毫秒>`。Rust 只按 id 查找、不校验格式，但**密钥库**那边
 * 要求 id 只含小写字母/数字/连字符（`keys::validate_provider_id`），36 进制正好满足。
 * 毫秒撞车（同一毫秒点两次）加 `-2`、`-3` 后缀，保证文档内唯一。
 */
export function makeProviderId(nowMs: number, existing: readonly AiProvider[]): string {
  const base = `p-${Math.max(0, Math.floor(nowMs)).toString(36)}`
  let id = base
  let n = 2
  while (existing.some((p) => p.id === id)) {
    id = `${base}-${n}`
    n += 1
  }
  return id
}

/** 追加一条。地址与模型先去首尾空格 —— 用户从文档里复制过来常带 */
export function addProvider(list: readonly AiProvider[], id: string, draft: ProviderDraft): AiProvider[] {
  const historyChars = asHistoryChars(draft.historyChars)
  const contextWindow = asIntInRange(draft.contextWindow, CONTEXT_WINDOW_MIN, CONTEXT_WINDOW_MAX)
  const maxOutputTokens = asIntInRange(draft.maxOutputTokens, MAX_OUTPUT_TOKENS_MIN, MAX_OUTPUT_TOKENS_MAX)
  const tokenBudget = asTokenBudget(draft.tokenBudget)
  return [
    ...list,
    {
      id,
      kind: draft.kind,
      baseUrl: draft.baseUrl.trim(),
      model: draft.model.trim(),
      supportsTools: draft.supportsTools,
      ...(historyChars !== undefined ? { historyChars } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(tokenBudget !== undefined ? { tokenBudget } : {}),
      ...(draft.usageStream === false ? { usageStream: false } : {}),
      ...priceFields(draft),
    },
  ]
}

/**
 * 就地改一条（id 不变）。找不到就原样返回 —— 并发删掉后再保存不该凭空复活一条。
 * **整条替换**：`historyChars` 缺省按“清空”处理；UI 的 openEdit 会回显旧值，
 * 所以正常编辑不会静默丢预算。若未来有只改单个字段的调用方，必须自己带上完整草稿。
 */
export function updateProvider(list: readonly AiProvider[], id: string, draft: ProviderDraft): AiProvider[] {
  const historyChars = asHistoryChars(draft.historyChars)
  const contextWindow = asIntInRange(draft.contextWindow, CONTEXT_WINDOW_MIN, CONTEXT_WINDOW_MAX)
  const maxOutputTokens = asIntInRange(draft.maxOutputTokens, MAX_OUTPUT_TOKENS_MIN, MAX_OUTPUT_TOKENS_MAX)
  const tokenBudget = asTokenBudget(draft.tokenBudget)
  return list.map((p) =>
    p.id === id
      ? {
          id,
          kind: draft.kind,
          baseUrl: draft.baseUrl.trim(),
          model: draft.model.trim(),
          supportsTools: draft.supportsTools,
          ...(historyChars !== undefined ? { historyChars } : {}),
          ...(contextWindow !== undefined ? { contextWindow } : {}),
          ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
          ...(tokenBudget !== undefined ? { tokenBudget } : {}),
          ...(draft.usageStream === false ? { usageStream: false } : {}),
          ...priceFields(draft),
        }
      : p,
  )
}

export function removeProvider(list: readonly AiProvider[], id: string): AiProvider[] {
  return list.filter((p) => p.id !== id)
}

/**
 * 列表上显示的那行字：地址里的主机名（本仓没有"名称"字段）。Rust `ProviderCfg` 只认
 * id/kind/baseUrl/model/supportsTools；C12 的 `historyChars` 是前端配置字段，Rust 按未知键
 * 忽略，不是第二套执行 schema。
 */
export function providerHost(baseUrl: string): string {
  const m = /^https?:\/\//.exec(baseUrl.trim())
  if (!m) return baseUrl.trim() || '（未填地址）'
  return hostOf(baseUrl.trim().slice(m[0].length).split('/')[0]) || '（未填地址）'
}

/**
 * 把 `ai_providers` 的返回折成两张按 id 查的表。
 *
 * 状态**不落盘**：它是一次探测的结果，重启后回到「未测试」，不假装记得。
 */
export function mergeProbe(views: readonly ProviderView[]): {
  ready: Record<string, boolean>
  keys: Record<string, boolean>
} {
  const ready: Record<string, boolean> = {}
  const keys: Record<string, boolean> = {}
  for (const v of views) {
    ready[v.id] = v.ready
    keys[v.id] = v.keyConfigured
  }
  return { ready, keys }
}

/**
 * 保存密钥这一步的裁决（纯函数，方便断言）：空密钥不保存 —— Rust 那边也会拒，
 * 但让它走到 IPC 再弹错，用户看到的是"点了保存没反应"之后的一条红字。
 * 成功时输入框**立刻清空**，草稿不留在任何地方（口令不回显）。
 */
export function keySaveOutcome(input: string): { ok: boolean; error: string | null; draftAfter: string } {
  if (!input.trim()) return { ok: false, error: '密钥不能为空', draftAfter: input }
  return { ok: true, error: null, draftAfter: '' }
}
