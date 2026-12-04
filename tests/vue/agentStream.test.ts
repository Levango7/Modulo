import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentStream, type AgentStreamChannel, type AgentStreamRequest } from '../../src/vue/agentStream'
import { createAgentRunControl } from '../../src/vue/agentRun'

const core = vi.hoisted(() => {
  const channels: Array<{ onmessage: ((raw: unknown) => void) | null }> = []
  class FakeChannel {
    onmessage: ((raw: unknown) => void) | null = null
    constructor() {
      channels.push(this)
    }
  }
  return { channels, FakeChannel, invoke: vi.fn() }
})

vi.mock('@tauri-apps/api/core', () => ({
  Channel: core.FakeChannel,
  invoke: core.invoke,
}))

const request: AgentStreamRequest = {
  providerId: 'deepseek',
  conversationId: null,
  messages: [{ role: 'user', content: '你好' }],
  thinking: 'default',
  attachments: [],
  round: 1,
}

interface Harness {
  stream: ReturnType<typeof createAgentStream>
  channel: AgentStreamChannel
  args: Array<Record<string, unknown>>
}

/** 注入传输两端的测试夹具：Channel 可喂帧、invoke 参数可断言 */
function harness(
  invokeChat: (args: Record<string, unknown>) => Promise<{ conversationId: string }> = () =>
    Promise.resolve({ conversationId: 'conv-1' }),
): Harness {
  const channels: AgentStreamChannel[] = []
  const args: Array<Record<string, unknown>> = []
  const stream = createAgentStream({
    channel: () => {
      const ch: AgentStreamChannel = { onmessage: null }
      channels.push(ch)
      return ch
    },
    invokeChat: (a) => {
      args.push(a)
      return invokeChat(a)
    },
  })
  return {
    stream,
    get channel() {
      return channels[0]
    },
    args,
  }
}

describe('C11.2 agentStream：传输层', () => {
  beforeEach(() => {
    core.channels.length = 0
    core.invoke.mockReset()
  })

  it('默认依赖：建 Channel、把原始帧归一后成批交给 emit，并回传 done 状态', async () => {
    core.invoke.mockResolvedValue({ conversationId: 'conv-default' })
    const stream = createAgentStream()
    const run = createAgentRunControl()
    const seen: unknown[] = []
    const p = stream.run(request, run.token, run, (events) => seen.push(events))
    const ch = core.channels[0]
    ch.onmessage?.({ t: 'text', delta: '你' })
    ch.onmessage?.({ t: 'done', reason: 'stop' })
    await expect(p).resolves.toEqual({ conversationId: 'conv-default', streamEnded: true })
    expect(core.invoke).toHaveBeenCalledWith(
      'ai_chat',
      expect.objectContaining({
        providerId: 'deepseek',
        conversationId: null,
        round: 1,
        onChunk: ch,
      }),
    )
    expect(seen).toEqual([
      [{ t: 'text', delta: '你' }],
      [{ t: 'done', reason: 'stop' }],
    ])
  })

  it('旧帧一帧拆成 error + text + done：整批交给 emit，streamEnded 为真', async () => {
    const h = harness()
    const run = createAgentRunControl()
    const batches: unknown[] = []
    const p = h.stream.run(request, run.token, run, (events) => batches.push(events))
    h.channel.onmessage?.({ error: '断了', delta: '半句', done: true })
    await expect(p).resolves.toEqual({ conversationId: 'conv-1', streamEnded: true })
    expect(batches).toEqual([
      [
        { t: 'error', message: '断了' },
        { t: 'text', delta: '半句' },
        { t: 'done', reason: 'error' },
      ],
    ])
  })

  it('token 作废后的迟到帧被丢弃；返回的 streamEnded 不受影响', async () => {
    const h = harness()
    const run = createAgentRunControl()
    const seen: unknown[] = []
    const token = run.token
    const p = h.stream.run(request, token, run, (events) => seen.push(events))
    run.bump()
    h.channel.onmessage?.({ t: 'done', reason: 'stop' })
    await expect(p).resolves.toEqual({ conversationId: 'conv-1', streamEnded: false })
    expect(seen).toEqual([])
  })

  it('工具清单：有值才带 tools 键（空数组也算有值），不带时整键不出现', async () => {
    const withTools = harness()
    await withTools.stream.run({ ...request, tools: [] }, 0, createAgentRunControl(), () => {})
    expect(withTools.args[0]).toHaveProperty('tools', [])

    const withoutTools = harness()
    await withoutTools.stream.run(request, 0, createAgentRunControl(), () => {})
    expect(withoutTools.args[0]).not.toHaveProperty('tools')
  })

  it('invoke 失败原样抛出（由调用方走失败收尾）', async () => {
    const h = harness(() => Promise.reject(new Error('通道炸了')))
    await expect(
      h.stream.run(request, 0, createAgentRunControl(), () => {}),
    ).rejects.toThrow('通道炸了')
  })
})
