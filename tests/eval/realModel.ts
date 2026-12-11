/**
 * E1.1 真模型适配器（2026-12-11）。
 *
 * **决策（用户 2026-12-11 授权拍板）**：E1.1 走**本机环境变量 + OpenAI 兼容适配器**，
 * 不进 CI、不复用生产 Rust 传输。理由：评估需要一条能立刻跑、密钥不落仓库的通道；
 * 应用内评估入口要动产品面与 IPC，等评估变成产品功能再做。
 *
 * 边界（必须保持诚实）：
 * - 这是**测试客户端**，不是生产传输；生产仍走 Rust `ai_chat`（SSE + 限流 + 取消）。
 * - 密钥只从环境变量读，**不落盘、不打印**；错误文本统一脱敏。
 * - 非流式请求（`stream:false`）；对事件契约的输出仍与生产一致：
 *   `text` → `done`，有 `tool_calls` 时 `toolStart*` + `done{tool}`。
 * - 不绕开审批：工具仍由评估集的真实 `createToolExecutor` 执行；本文件只「当模型」。
 */
import type { AiEvent, OutgoingMsg } from '../../src/vue/aiChat'
import type { AgentStreamApi, AgentStreamRequest } from '../../src/vue/agentStream'
import type { ToolSpecLite } from '../../src/vue/aiActions'

export interface RealModelConfig {
  baseUrl: string
  model: string
  apiKey: string
  maxTokens: number
  timeoutMs: number
  temperature: number
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

/** 从环境变量读配置；缺模型（或非本机地址缺密钥）返回 null ⇒ 真实模式跳过。 */
export function realModelConfigFromEnv(): RealModelConfig | null {
  const model = process.env.MODULO_EVAL_MODEL?.trim()
  if (!model) return null
  const baseUrl = (process.env.MODULO_EVAL_BASE_URL?.trim() || 'https://openrouter.ai/api/v1').replace(/\/+$/, '')
  const apiKey = process.env.MODULO_EVAL_API_KEY?.trim() ?? ''
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(baseUrl)
  if (!apiKey && !local) return null
  const temperature = Number(process.env.MODULO_EVAL_TEMPERATURE ?? 0)
  return {
    baseUrl,
    model,
    apiKey,
    maxTokens: positiveInt(process.env.MODULO_EVAL_MAX_TOKENS, 512),
    timeoutMs: positiveInt(process.env.MODULO_EVAL_TIMEOUT_MS, 120_000),
    temperature: Number.isFinite(temperature) ? temperature : 0,
  }
}

interface WireToolCall {
  id?: unknown
  function?: { name?: unknown; arguments?: unknown }
}

interface ChatResponse {
  choices?: { message?: { content?: unknown; tool_calls?: WireToolCall[] }; finish_reason?: unknown }[]
  error?: { message?: unknown }
}

/** 错误文本脱敏：绝不把密钥带进 notice、报告或终端。 */
function redact(text: string, cfg: RealModelConfig): string {
  const key = cfg.apiKey
  return key ? text.split(key).join('[redacted]') : text
}

function parseArgs(raw: unknown): unknown {
  if (raw && typeof raw === 'object') return raw
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const v: unknown = JSON.parse(raw)
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    // 参数不是合法 JSON：交给动作校验闸门按「缺字段」拒收，不在这里猜
    return {}
  }
}

function wireTools(tools: readonly ToolSpecLite[]): unknown[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }))
}

/** 一条请求 → 事件数组。网络/协议错误抛错，由调用方收成 `error + done{error}`。 */
async function requestOnce(req: AgentStreamRequest, cfg: RealModelConfig): Promise<AiEvent[]> {
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: req.messages.map((m: OutgoingMsg) => ({ role: m.role, content: m.content })),
    stream: false,
    temperature: cfg.temperature,
    max_tokens: cfg.maxTokens,
  }
  if (req.tools && req.tools.length) body.tools = wireTools(req.tools)

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs)
  try {
    let last = ''
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      })
      if (res.ok) {
        const j = (await res.json()) as ChatResponse
        const message = j.choices?.[0]?.message
        if (!message) {
          const why = j.error?.message
          throw new Error(`响应里没有 choices[0].message${why ? `（${String(why)}）` : ''}`)
        }
        const events: AiEvent[] = []
        const text = typeof message.content === 'string' ? message.content : ''
        if (text) events.push({ t: 'text', delta: text })
        const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
        for (const [i, call] of calls.entries()) {
          const name = typeof call.function?.name === 'string' ? call.function.name : ''
          if (!name) continue
          const id = typeof call.id === 'string' && call.id ? call.id : `real-${req.round}-${i}`
          events.push({ t: 'toolStart', id, name, args: parseArgs(call.function?.arguments) })
        }
        events.push({ t: 'done', reason: calls.length ? 'tool' : 'stop' })
        return events
      }
      last = `HTTP ${res.status}`
      // 429 / 5xx 才重试；其余 4xx 是请求形态或密钥问题，重试只会再烧一次
      if (!(res.status === 429 || res.status >= 500) || attempt === 2) break
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
    }
    throw new Error(`模型端点拒绝请求（${last}）`)
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`模型请求超时（${Math.round(cfg.timeoutMs / 1000)}s）`)
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 造一条「真模型流」。每轮调用一次非流式接口；`conversationId` 仅用于任务账本挂接。
 * 失败按生产契约先发 `error` 再发 `done{reason:'error'}`，不冒充工具失败。
 */
export function createRealModelStream(cfg: RealModelConfig, conversationId: string): AgentStreamApi {
  return {
    async run(req, token, control, emit) {
      if (!control.isCurrent(token)) throw new Error('这一轮已作废：不再发起模型请求')
      let events: AiEvent[]
      try {
        events = await requestOnce(req, cfg)
      } catch (err) {
        const message = redact(err instanceof Error ? err.message : String(err), cfg)
        events = [
          { t: 'error', message },
          { t: 'done', reason: 'error' },
        ]
      }
      if (!control.isCurrent(token)) return { conversationId, streamEnded: true }
      emit(events)
      return { conversationId, streamEnded: true }
    },
  }
}

export { redact as redactRealModelError }