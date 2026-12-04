import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createAgentStream,
  type AgentChatArgs,
  type AgentStreamChannel,
  type AgentStreamRequest,
} from '../../src/vue/agentStream'
import { createAgentRunControl } from '../../src/vue/agentRun'

const core = vi.hoisted(() => {
  const channels: Array<{ onmessage: (raw: unknown) => void }> = []
  class FakeChannel {
    onmessage: (raw: unknown) => void = () => {}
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
  args: AgentChatArgs[]
}

/** 注入传输两端的测试夹具：Channel 可喂帧、invoke 参数可断言 */
function harness(
  invokeChat: (args: AgentChatArgs) => Promise<{ conversationId: string }> = () =>
    Promise.resolve({ conversationId: 'conv-1' }),
): Harness {
  const channels: AgentStreamChannel[] = []
  const args: AgentChatArgs[] = []
  const stream = createAgentStream({
    channel: () => {
      const ch: AgentStreamChannel = { onmessage: () => {} }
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
    core.invoke.mockImplementation((cmd, args) => {
      expect(cmd).toBe('ai_chat')
      // Channel 契约：handler 必须在交给 Rust 之前挂好（设置前到达的消息不会重放）
      expect(typeof args.onChunk.onmessage).toBe('function')
      return Promise.resolve({ conversationId: 'conv-default' })
    })
    const stream = createAgentStream()
    const run = createAgentRunControl()
    const seen: unknown[] = []
    const p = stream.run(request, run.token, run, (events) => seen.push(events))
    const ch = core.channels[0]
    expect(typeof ch.onmessage).toBe('function')
    ch.onmessage({ t: 'text', delta: '你' })
    ch.onmessage({ t: 'done', reason: 'stop' })
    await expect(p).resolves.toEqual({ conversationId: 'conv-default', streamEnded: true })
    expect(core.invoke).toHaveBeenCalledWith('ai_chat', {
      providerId: 'deepseek',
      conversationId: null,
      messages: request.messages,
      thinking: 'default',
      attachments: [],
      round: 1,
      onChunk: ch,
    })
    expect(seen).toEqual([
      [{ t: 'text', delta: '你' }],
      [{ t: 'done', reason: 'stop' }],
    ])
  })

  it('只有 text、没有 done：resolve 时 streamEnded 为 false（快照语义）', async () => {
    const h = harness()
    const run = createAgentRunControl()
    const seen: unknown[] = []
    const p = h.stream.run(request, run.token, run, (events) => seen.push(events))
    h.channel.onmessage({ t: 'text', delta: '半句' })
    await expect(p).resolves.toEqual({ conversationId: 'conv-1', streamEnded: false })
    expect(seen).toEqual([[{ t: 'text', delta: '半句' }]])
  })

  it('resolve 之后才到的 done：仍会 emit；返回值仍是那一刻的快照', async () => {
    const h = harness()
    const run = createAgentRunControl()
    const seen: unknown[] = []
    const p = h.stream.run(request, run.token, run, (events) => seen.push(events))
    await expect(p).resolves.toEqual({ conversationId: 'conv-1', streamEnded: false })
    h.channel.onmessage({ t: 'done', reason: 'stop' })
    expect(seen).toEqual([[{ t: 'done', reason: 'stop' }]])
  })

  it('旧帧一帧拆成 error + text + done：整批交给 emit，streamEnded 为真', async () => {
    const h = harness()
    const run = createAgentRunControl()
    const batches: unknown[] = []
    const p = h.stream.run(request, run.token, run, (events) => batches.push(events))
    h.channel.onmessage({ error: '断了', delta: '半句', done: true })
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
    h.channel.onmessage({ t: 'done', reason: 'stop' })
    await expect(p).resolves.toEqual({ conversationId: 'conv-1', streamEnded: false })
    expect(seen).toEqual([])
  })

  it('token 在 run 前就已作废：不建 Channel、不发 IPC，直接拒绝', async () => {
    const h = harness()
    const run = createAgentRunControl()
    const token = run.token
    run.bump()
    await expect(h.stream.run(request, token, run, () => {})).rejects.toThrow('已作废')
    expect(h.args).toEqual([])
    expect(h.channel).toBeUndefined()
  })

  it('done 即终态：重复投递的 done 不再回调（也不会二次进工具阶段）', async () => {
    const h = harness()
    const run = createAgentRunControl()
    const batches: unknown[] = []
    const p = h.stream.run(request, run.token, run, (events) => batches.push(events))
    h.channel.onmessage({ t: 'done', reason: 'stop' })
    h.channel.onmessage({ t: 'done', reason: 'tool' })
    await expect(p).resolves.toEqual({ conversationId: 'conv-1', streamEnded: true })
    expect(batches).toEqual([[{ t: 'done', reason: 'stop' }]])
  })

  it('工具清单：有值才带 tools 键（空数组也算有值），不带时整键不出现', async () => {
    const withTools = harness()
    const withToolsRun = createAgentRunControl()
    await withTools.stream.run(
      { ...request, tools: [] },
      withToolsRun.token,
      withToolsRun,
      () => {},
    )
    expect(withTools.args[0]).toHaveProperty('tools', [])
    // Channel 身份与安装顺序：交给 Rust 的必须是同一个、已挂 handler 的 Channel
    expect(withTools.args[0].onChunk).toBe(withTools.channel)
    expect(typeof withTools.args[0].onChunk.onmessage).toBe('function')

    const withoutTools = harness()
    const withoutToolsRun = createAgentRunControl()
    await withoutTools.stream.run(request, withoutToolsRun.token, withoutToolsRun, () => {})
    expect(withoutTools.args[0]).not.toHaveProperty('tools')
  })

  it('invoke 失败原样抛出（由调用方走失败收尾）', async () => {
    const h = harness(() => Promise.reject(new Error('通道炸了')))
    await expect(
      h.stream.run(request, 0, createAgentRunControl(), () => {}),
    ).rejects.toThrow('通道炸了')
  })
})
