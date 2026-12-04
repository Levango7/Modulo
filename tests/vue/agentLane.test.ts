import { describe, expect, it, vi } from 'vitest'
import { createAgentLane } from '../../src/vue/agentLane'
import type { AgentStreamApi, AgentStreamRequest } from '../../src/vue/agentStream'

function laneInput(over: Partial<Parameters<typeof createAgentLane>[0]> = {}) {
  return {
    id: 'lane-1',
    prompt: '概括一下版面',
    providerId: 'p1',
    thinking: 'off',
    contextBlock: null,
    ...over,
  }
}

describe('C11.4a agentLane：只读旁路', () => {
  it('成功：请求无 tools、system 带只读边界与冻结上下文，done 后落状态', async () => {
    const seen: { req: AgentStreamRequest | null } = { req: null }
    const stream: AgentStreamApi = {
      async run(req, _token, _control, emit) {
        seen.req = req
        emit([{ t: 'round', n: 1 }, { t: 'text', delta: '答案' }, { t: 'done', reason: 'stop' }])
        return { conversationId: 'c1', streamEnded: true }
      },
    }
    const lane = createAgentLane(laneInput({ contextBlock: '便签：买牛奶' }), { stream })

    await vi.waitFor(() => expect(lane.status.value).toBe('done'))
    expect(seen.req?.tools).toBeUndefined()
    expect(seen.req?.messages[0]?.role).toBe('system')
    expect(seen.req?.messages[0]?.content).toContain('只读旁路边界')
    expect(seen.req?.messages[0]?.content).toContain('引用资料开始')
    expect(seen.req?.messages[0]?.content).toContain('便签：买牛奶')
    expect(seen.req?.messages[1]).toEqual({ role: 'user', content: '概括一下版面' })
    expect(lane.turns.value[1]).toMatchObject({ role: 'assistant', content: '答案', status: 'done' })
    expect(lane.conversationId.value).toBe('c1')
  })

  it('流级 error：状态 failed 并保留原因', async () => {
    const stream: AgentStreamApi = {
      async run(_req, _token, _control, emit) {
        emit([
          { t: 'round', n: 1 },
          { t: 'error', message: '401' },
          { t: 'done', reason: 'error' },
        ])
        return { conversationId: 'c1', streamEnded: true }
      },
    }
    const lane = createAgentLane(laneInput(), { stream })
    await vi.waitFor(() => expect(lane.status.value).toBe('failed'))
    expect(lane.notice.value).toContain('401')
    expect(lane.turns.value[1]?.status).toBe('error')
  })

  it('收到工具事件：只读通道判失败并取消该会话，不执行任何工具', async () => {
    const emitRef: { fn: Parameters<AgentStreamApi['run']>[3] | null } = { fn: null }
    const cancel = vi.fn(async () => {})
    const stream: AgentStreamApi = {
      async run(_req, _token, _control, onEvent) {
        emitRef.fn = onEvent
        return { conversationId: 'c-tool', streamEnded: false }
      },
    }
    const lane = createAgentLane(laneInput(), { stream, cancel })
    await vi.waitFor(() => expect(lane.conversationId.value).toBe('c-tool'))
    emitRef.fn?.([{ t: 'toolStart', id: 's1', name: 'todo.add', args: {} }])
    await vi.waitFor(() => expect(lane.status.value).toBe('failed'))
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledWith('c-tool'))
    expect(lane.notice.value).toContain('不支持工具调用')
  })

  it('stop：作废自己的 token、只取消自己的会话；迟到帧不写回', async () => {
    const emitRef: { fn: Parameters<AgentStreamApi['run']>[3] | null } = { fn: null }
    const cancel = vi.fn(async () => {})
    const stream: AgentStreamApi = {
      async run(_req, _token, _control, onEvent) {
        emitRef.fn = onEvent
        return { conversationId: 'c-own', streamEnded: false }
      },
    }
    const lane = createAgentLane(laneInput(), { stream, cancel })
    await vi.waitFor(() => expect(lane.conversationId.value).toBe('c-own'))
    await lane.stop()
    expect(lane.status.value).toBe('cancelled')
    expect(cancel).toHaveBeenCalledWith('c-own')
    const before = lane.turns.value[1]?.content
    emitRef.fn?.([{ t: 'text', delta: '迟到' }])
    expect(lane.turns.value[1]?.content).toBe(before)
  })

  it('stop 发生在响应之前：拿到 conversationId 后补发一次取消', async () => {
    const release: { resolve: ((v: { conversationId: string; streamEnded: boolean }) => void) | null } = {
      resolve: null,
    }
    const cancel = vi.fn(async () => {})
    const stream: AgentStreamApi = {
      run() {
        return new Promise((resolve) => {
          release.resolve = resolve
        })
      },
    }
    const lane = createAgentLane(laneInput(), { stream, cancel })
    await lane.stop()
    expect(cancel).not.toHaveBeenCalled()
    release.resolve?.({ conversationId: 'c-late', streamEnded: false })
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledWith('c-late'))
    expect(lane.status.value).toBe('cancelled')
  })

  it('dispose：作废 token 但不发取消失败噪声', () => {
    const cancel = vi.fn(async () => {})
    const stream: AgentStreamApi = {
      run() {
        return new Promise(() => {})
      },
    }
    const lane = createAgentLane(laneInput(), { stream, cancel })
    lane.dispose()
    expect(lane.status.value).toBe('cancelled')
    expect(cancel).not.toHaveBeenCalled()
  })
})
