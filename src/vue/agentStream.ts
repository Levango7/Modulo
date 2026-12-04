/**
 * C11.2：一轮 `ai_chat` 的**传输层**。
 *
 * 这一层只做四件事，做完就结束：
 * 1. 建 Channel、把它交给 Rust；
 * 2. 把 Channel 上的原始帧归一到 `AiEvent[]`；
 * 3. 按执行控制里的 token 丢掉作废轮的事件（新对话 / 切会话 / 卸载之后到的帧）；
 * 4. 记下这一轮是否真的收到了 `done`（`ai_chat` 的响应可能晚于流事件）。
 *
 * **判定与业务不在这里**：气泡怎么长、工具怎么执行、任务怎么结算，仍由调用方决定。
 * 这样下一刀（工具循环 / 后台 lane）可以复用同一条传输，而不用把 ChatDock 整个搬走。
 */
import { Channel, invoke } from '@tauri-apps/api/core'
import { normalizeEvent, type AiEvent, type OutgoingMsg } from './aiChat'
import type { AgentRunControl } from './agentRun'

/** Channel 在测试里可替换的最小面：只要求能挂 `onmessage` */
export interface AgentStreamChannel {
  onmessage: ((raw: unknown) => void) | null
}

export interface AgentStreamRequest {
  providerId: string
  conversationId: string | null
  messages: OutgoingMsg[]
  thinking: string
  attachments: readonly { name: string; content: string }[]
  /** 仅在 provider 支持工具时出现；键不出现 = 退回 @@act 文字约定 */
  tools?: readonly unknown[]
  round: number
}

export interface AgentStreamResult {
  conversationId: string
  /** 这一轮是否收到过 `done`（无论 stop / tool / error） */
  streamEnded: boolean
}

export type AgentStreamEmit = (events: AiEvent[]) => void

export interface AgentStreamDeps {
  /** 测试注入：返回一个可挂 `onmessage` 的 Channel */
  channel?: () => AgentStreamChannel
  /** 测试注入：真正的 IPC 调用（默认 `invoke('ai_chat', …)`） */
  invokeChat?: (args: Record<string, unknown>) => Promise<{ conversationId: string }>
}

export interface AgentStreamApi {
  /**
   * 跑完一轮传输。`emit` 只在 token 仍有效时被调用；`events` 是这一帧归一后的全部事件
   * （旧形状一帧会拆成 `error` + `done` 两条，所以不按单事件回调）。
   */
  run(
    req: AgentStreamRequest,
    token: number,
    control: AgentRunControl,
    emit: AgentStreamEmit,
  ): Promise<AgentStreamResult>
}

export function createAgentStream(deps: AgentStreamDeps = {}): AgentStreamApi {
  const makeChannel = deps.channel ?? ((): AgentStreamChannel => new Channel<unknown>())
  const invokeChat =
    deps.invokeChat ??
    ((args: Record<string, unknown>) => invoke<{ conversationId: string }>('ai_chat', args))

  return {
    async run(req, token, control, emit) {
      let streamEnded = false
      const ch = makeChannel()
      ch.onmessage = (raw) => {
        // token 作废后的迟到帧一律丢弃 —— 调用方拿到的 turns 已经是另一段对话
        if (!control.isCurrent(token)) return
        const events = normalizeEvent(raw)
        if (events.some((ev) => ev.t === 'done')) streamEnded = true
        emit(events)
      }
      const r = await invokeChat({
        providerId: req.providerId,
        conversationId: req.conversationId,
        messages: req.messages,
        thinking: req.thinking,
        attachments: req.attachments,
        ...(req.tools ? { tools: req.tools } : {}),
        round: req.round,
        onChunk: ch,
      })
      return { conversationId: r.conversationId, streamEnded }
    },
  }
}
