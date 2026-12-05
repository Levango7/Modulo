/**
 * C11.4a：App 级 lane 宿主（最小切片）。
 *
 * 只持有**只读旁路**的注册表与生命周期；前台 turns / 任务账本 / 工具执行 / 队列仍在
 * ChatDock。这样切页卸载 ChatDock 时 lane 仍活着，回来能看到结果。
 *
 * 硬边界：本模块不 import / 不接收 `TasksApi`、`TaskQueueApi`、`AiSessionsApi`、
 * `toolExec`、`mcpExec` 或任何写入口 —— 只读由结构保证，不靠模型自觉。
 */
import { shallowRef, type Ref } from 'vue'
import type { AiProvider } from './aiSettings'
import {
  createAgentLane,
  LANE_PROMPT_MAX,
  type AgentLaneApi,
  type ReadToolSpec,
} from './agentLane'
import type { AgentStreamApi } from './agentStream'
import type { ContextReadArgs } from './contextRead'

/** 同时最多一条**在跑**的只读旁路；终态卡片可累积，需手动 dismiss 关闭 */
export const MAX_ACTIVE_LANES = 1

export interface AgentRuntimeInput {
  prompt: string
  providerId: string
  thinking: string
  contextBlock?: string | null
}

export type AgentRuntimeStart =
  | { ok: true; id: string }
  | { ok: false; reason: string }

export interface AgentRuntimeDeps {
  /** 网页版没有 ai_chat 通道；返回 false 时 start 直接拒绝 */
  canRun: () => boolean
  /** 启动时校验 provider 仍存在；不存在不静默换家 */
  providers: () => AiProvider[]
  /** 测试注入；默认每个 lane 自建真实传输层 */
  stream?: AgentStreamApi
  /** 停止时取消 lane 自己的 conversation；App 注入真实 IPC */
  cancel?: (conversationId: string) => Promise<void>
  /** C11.4b：只允许一张只读工具（context_read）；缺省 = lane 无工具 */
  readTool?: ReadToolSpec
  /** C11.4b：只读工具执行体；缺省时 lane 收到工具事件直接失败 */
  readContext?: (a: ContextReadArgs) => string
  now?: () => number
}

export interface AgentRuntimeApi {
  lanes: Ref<AgentLaneApi[]>
  startReadOnly(input: AgentRuntimeInput): AgentRuntimeStart
  stopLane(id: string): Promise<void>
  dismissLane(id: string): void
  dispose(): void
}

export function createAgentRuntime(deps: AgentRuntimeDeps): AgentRuntimeApi {
  // shallowRef：lane 自身带 refs（status/turns/...），不能 ref 深层解包成普通值
  const lanes = shallowRef<AgentLaneApi[]>([])
  let seq = 0

  function startReadOnly(input: AgentRuntimeInput): AgentRuntimeStart {
    if (!deps.canRun()) return { ok: false, reason: '网页版没有 ai_chat 通道；只读旁路只在桌面壳可用' }
    const prompt = input.prompt.trim()
    if (!prompt) return { ok: false, reason: '先写一句要问的话' }
    if (prompt.length > LANE_PROMPT_MAX) {
      return { ok: false, reason: `旁路问题最多 ${LANE_PROMPT_MAX} 字，先缩短一点` }
    }
    const provider = deps.providers().find((p) => p.id === input.providerId)
    if (!provider) {
      return { ok: false, reason: '当前模型服务不可用：先在「设置 → 实验室」确认一个' }
    }
    if (lanes.value.filter((l) => l.status.value === 'running').length >= MAX_ACTIVE_LANES) {
      return { ok: false, reason: '已有一条只读旁路在跑；等它结束或先停止' }
    }
    seq += 1
    const id = `lane-${seq}`
    const lane = createAgentLane(
      {
        id,
        prompt,
        providerId: input.providerId,
        thinking: input.thinking,
        contextBlock: input.contextBlock ?? null,
        supportsTools: provider.supportsTools === true,
      },
      { stream: deps.stream, cancel: deps.cancel, now: deps.now, readTool: deps.readTool, readContext: deps.readContext },
    )
    lanes.value = [...lanes.value, lane]
    return { ok: true, id }
  }

  async function stopLane(id: string): Promise<void> {
    const lane = lanes.value.find((l) => l.id === id)
    if (!lane) return
    await lane.stop()
  }

  function dismissLane(id: string): void {
    const lane = lanes.value.find((l) => l.id === id)
    if (!lane || lane.status.value === 'running') return
    lanes.value = lanes.value.filter((l) => l.id !== id)
  }

  function dispose(): void {
    for (const lane of lanes.value) lane.dispose()
    lanes.value = []
  }

  return { lanes, startReadOnly, stopLane, dismissLane, dispose }
}
