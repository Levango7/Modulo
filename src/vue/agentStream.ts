/**
 * C11.2：一轮 `ai_chat` 的**传输层**。
 *
 * 这一层只做四件事：
 * 1. 建 Channel、把它交给 Rust；
 * 2. 把 Channel 上的原始帧归一到 `AiEvent[]`；
 * 3. 按执行控制里的 token 丢掉作废轮的事件（新对话 / 切会话 / 卸载之后到的帧）；
 * 4. 记下 **resolve 时刻**是否已经收到 `done`。
 *
 * **生命周期**：`run` 在 `ai_chat` 的 IPC 响应返回时 resolve，**不是流结束**；只要 token
 * 仍有效，`emit` 在 resolve 之后仍可能被调用。`streamEnded` 是 resolve 那一刻的快照，
 * false 只表示「当时还没看到 done」。调用方不能把 `await run` 当成流已终结。
 *
 * **判定与业务不在这里**：气泡怎么长、工具怎么执行、任务怎么结算，仍由调用方决定。
 * 这样下一刀（工具循环 / 后台 lane）可以复用同一条传输，而不用把 ChatDock 整个搬走。
 */
import { Channel, invoke } from '@tauri-apps/api/core'
import {
  normalizeEvent,
  type AiEvent,
  type OutgoingAttachment,
  type OutgoingMsg,
} from './aiChat'
import type { ToolSpecLite } from './toolRegistry'
import type { AgentRunControl } from './agentRun'

/** Channel 在测试里可替换的最小面：只要求能挂 `onmessage`（生产路径始终非空） */
export interface AgentStreamChannel {
  onmessage: (raw: unknown) => void
}

export interface AgentStreamRequest {
  providerId: string
  conversationId: string | null
  messages: OutgoingMsg[]
  thinking: string
  attachments: readonly OutgoingAttachment[]
  /** 仅在 provider 支持工具时出现；键不出现 = 退回 @@act 文字约定 */
  tools?: readonly ToolSpecLite[]
  round: number
}

/** 实际发给 Rust 的 `ai_chat` 参数（与旧 ChatDock 内联对象逐字段一致） */
export interface AgentChatArgs {
  /** Tauri `invoke` 要求索引签名；字段本身仍逐个约束 */
  [key: string]: unknown
  providerId: string
  conversationId: string | null
  messages: OutgoingMsg[]
  thinking: string
  attachments: readonly OutgoingAttachment[]
  tools?: readonly ToolSpecLite[]
  round: number
  onChunk: AgentStreamChannel
}

export interface AgentStreamResult {
  conversationId: string
  /** resolve 时刻是否已经收到过 `done`（无论 stop / tool / error） */
  streamEnded: boolean
}

export type AgentStreamEmit = (events: AiEvent[]) => void

/**
 * 依赖只能「全默认」或「全注入」：半个注入会把缺 `id` / `toJSON` 的假 Channel
 * 交给真实 `invoke`，在传输层外才炸。
 */
export type AgentStreamDeps =
  | { channel?: undefined; invokeChat?: undefined }
  | {
      /** 测试注入：返回一个可挂 `onmessage` 的 Channel */
      channel: () => AgentStreamChannel
      /** 测试注入：真正的 IPC 调用（默认 `invoke('ai_chat', …)`） */
      invokeChat: (args: AgentChatArgs) => Promise<{ conversationId: string }>
    }

export interface AgentStreamApi {
  /**
   * 发起一轮传输；在 `ai_chat` 响应返回时 resolve（不是流结束）。
   * `emit` 只在 token 仍有效时被调用；`events` 是这一帧归一后的全部事件
   * （旧形状一帧可能拆成 `error` / `text` / `done` 多条，所以不按单事件回调）。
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
    ((args: AgentChatArgs) => invoke<{ conversationId: string }>('ai_chat', args))

  return {
    async run(req, token, control, emit) {
      // 调用方必须先持有效 token：过期轮不再产生一次真实 IPC（计费 / 落历史 / 建会话）。
      // 抛错而不是返回空 conversationId —— 晚到的空 id 会被任务账本当成真会话挂上。
      if (!control.isCurrent(token)) throw new Error('这一轮已作废：不再发起 ai_chat')
      let streamEnded = false
      let closed = false
      const ch = makeChannel()
      ch.onmessage = (raw) => {
        // token 作废后的迟到帧一律丢弃 —— 调用方拿到的 turns 已经是另一段对话
        if (closed || !control.isCurrent(token)) return
        const events = normalizeEvent(raw)
        const hasDone = events.some((ev) => ev.t === 'done')
        // 先交付再记 done：消费方在 done 之前抛错时，不能反过来报告「这轮流已正常结束」。
        emit(events)
        if (!hasDone) return
        streamEnded = true
        // 契约保证每条流只有一条 done；重放/重复投递的 done 不许再进一次工具阶段。
        // 不把 onmessage 置 null：Tauri 的 Channel 内部仍可能投递帧，直接清空会让
        // 回调调用 null 抛 TypeError；closed 标志足够挡住后续业务分发。
        closed = true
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
