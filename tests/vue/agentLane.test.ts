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
    supportsTools: true,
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
    expect(seen.req?.messages[0]?.content).toContain('context_read')
    expect(seen.req?.messages[0]?.content).not.toContain('不提供任何工具')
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
    expect(lane.notice.value).toContain('没有开启工具调用')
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

  it('C11.4b context_read：只读工具执行一次，结果回灌后续跑', async () => {
    const requests: AgentStreamRequest[] = []
    let call = 0
    const read = vi.fn(() => '交周报')
    const stream: AgentStreamApi = {
      async run(req, _token, _control, emit) {
        requests.push(req)
        call += 1
        if (call === 1) {
          emit([
            { t: 'round', n: 1 },
            { t: 'toolStart', id: 's1', name: 'context_read', args: { moduleId: 'todo' } },
            { t: 'done', reason: 'tool' },
          ])
          return { conversationId: 'c1', streamEnded: true }
        }
        emit([{ t: 'round', n: 2 }, { t: 'text', delta: '答案' }, { t: 'done', reason: 'stop' }])
        return { conversationId: 'c1', streamEnded: true }
      },
    }
    const lane = createAgentLane(laneInput(), {
      stream,
      readTool: { name: 'context_read', description: '读版面', parameters: {} },
      readContext: read,
    })

    await vi.waitFor(() => expect(lane.status.value).toBe('done'))
    expect(read).toHaveBeenCalledWith({ moduleId: 'todo' })
    expect(requests[0]?.tools).toEqual([
      { name: 'context_read', description: '读版面', parameters: {} },
    ])
    expect(requests[1]?.conversationId).toBe('c1')
    expect(requests[1]?.messages.at(-1)?.content).toContain('交周报')
    expect(lane.turns.value.at(-1)?.content).toContain('答案')
    expect(lane.reads.value).toBe(1)
  })

  it('C11.4b 未允许的工具：判失败，不执行读取', async () => {
    const read = vi.fn(() => '不该执行')
    const stream: AgentStreamApi = {
      async run(_req, _token, _control, emit) {
        emit([
          { t: 'round', n: 1 },
          { t: 'toolStart', id: 's1', name: 'todo.add', args: {} },
          { t: 'done', reason: 'tool' },
        ])
        return { conversationId: 'c1', streamEnded: true }
      },
    }
    const lane = createAgentLane(laneInput(), {
      stream,
      readTool: { name: 'context_read', description: '读版面', parameters: {} },
      readContext: read,
    })
    await vi.waitFor(() => expect(lane.status.value).toBe('failed'))
    expect(read).not.toHaveBeenCalled()
    expect(lane.notice.value).toContain('只允许 context_read')
  })

  it('C11.4b context_read 抛错：错误结果照常回灌，模型还能收尾', async () => {
    const requests: AgentStreamRequest[] = []
    let call = 0
    const stream: AgentStreamApi = {
      async run(req, _token, _control, emit) {
        requests.push(req)
        call += 1
        if (call === 1) {
          emit([
            { t: 'round', n: 1 },
            { t: 'toolStart', id: 's1', name: 'context_read', args: {} },
            { t: 'done', reason: 'tool' },
          ])
          return { conversationId: 'c1', streamEnded: true }
        }
        emit([{ t: 'round', n: 2 }, { t: 'text', delta: '仍然回答' }, { t: 'done', reason: 'stop' }])
        return { conversationId: 'c1', streamEnded: true }
      },
    }
    const lane = createAgentLane(laneInput(), {
      stream,
      readTool: { name: 'context_read', description: '读版面', parameters: {} },
      readContext: () => {
        throw new Error('读取器炸了')
      },
    })
    await vi.waitFor(() => expect(lane.status.value).toBe('done'))
    expect(requests[1]?.messages.at(-1)?.content).toContain('读取器炸了')
    expect(lane.turns.value.at(-1)?.content).toContain('仍然回答')
  })

  it('C11.4b done{tool} 没有任何可执行步骤：判失败，不空转', async () => {
    const stream: AgentStreamApi = {
      async run(_req, _token, _control, emit) {
        emit([{ t: 'round', n: 1 }, { t: 'done', reason: 'tool' }])
        return { conversationId: 'c1', streamEnded: true }
      },
    }
    const lane = createAgentLane(laneInput(), {
      stream,
      readTool: { name: 'context_read', description: '读版面', parameters: {} },
      readContext: () => 'x',
    })
    await vi.waitFor(() => expect(lane.status.value).toBe('failed'))
    expect(lane.notice.value).toContain('没有可执行')
  })

  it('C11.4b 没有读取器：收到工具事件直接失败', async () => {
    const stream: AgentStreamApi = {
      async run(_req, _token, _control, emit) {
        emit([
          { t: 'round', n: 1 },
          { t: 'toolStart', id: 's1', name: 'context_read', args: {} },
          { t: 'done', reason: 'tool' },
        ])
        return { conversationId: 'c1', streamEnded: true }
      },
    }
    const lane = createAgentLane(laneInput(), {
      stream,
      readTool: { name: 'context_read', description: '读版面', parameters: {} },
    })
    await vi.waitFor(() => expect(lane.status.value).toBe('failed'))
    expect(lane.notice.value).toContain('没有可用的上下文读取器')
  })

  it('C11.4b 非法参数：不执行读取，错误结果回灌', async () => {
    const requests: AgentStreamRequest[] = []
    let call = 0
    const read = vi.fn(() => '不该读')
    const stream: AgentStreamApi = {
      async run(req, _token, _control, emit) {
        requests.push(req)
        call += 1
        if (call === 1) {
          emit([
            { t: 'round', n: 1 },
            { t: 'toolStart', id: 's1', name: 'context_read', args: { title: '待办' } },
            { t: 'done', reason: 'tool' },
          ])
          return { conversationId: 'c1', streamEnded: true }
        }
        emit([{ t: 'round', n: 2 }, { t: 'done', reason: 'stop' }])
        return { conversationId: 'c1', streamEnded: true }
      },
    }
    const lane = createAgentLane(laneInput(), {
      stream,
      readTool: { name: 'context_read', description: '读版面', parameters: {} },
      readContext: read,
    })
    await vi.waitFor(() => expect(lane.status.value).toBe('done'))
    expect(read).not.toHaveBeenCalled()
    expect(requests[1]?.messages.at(-1)?.content).toContain('参数不对')
  })

  it('C11.4b 超长读取结果：按 TOOL_RESULT_MAX 截断并标记', async () => {
    const requests: AgentStreamRequest[] = []
    let call = 0
    const stream: AgentStreamApi = {
      async run(req, _token, _control, emit) {
        requests.push(req)
        call += 1
        if (call === 1) {
          emit([
            { t: 'round', n: 1 },
            { t: 'toolStart', id: 's1', name: 'context_read', args: { moduleId: 'todo' } },
            { t: 'done', reason: 'tool' },
          ])
          return { conversationId: 'c1', streamEnded: true }
        }
        emit([{ t: 'round', n: 2 }, { t: 'done', reason: 'stop' }])
        return { conversationId: 'c1', streamEnded: true }
      },
    }
    const lane = createAgentLane(laneInput(), {
      stream,
      readTool: { name: 'context_read', description: '读版面', parameters: {} },
      readContext: () => 'x'.repeat(9000),
    })
    await vi.waitFor(() => expect(lane.status.value).toBe('done'))
    expect(requests[1]?.messages.at(-1)?.content).toContain('结果过长')
  })

  it('C11.4b 单轮调用数上限：超过 5 条 toolStart 判失败', async () => {
    const stream: AgentStreamApi = {
      async run(_req, _token, _control, emit) {
        emit([
          { t: 'round', n: 1 },
          ...Array.from({ length: 6 }, (_, i) => ({
            t: 'toolStart' as const,
            id: `s${i}`,
            name: 'context_read',
            args: {},
          })),
          { t: 'done', reason: 'tool' },
        ])
        return { conversationId: 'c1', streamEnded: true }
      },
    }
    const lane = createAgentLane(laneInput(), {
      stream,
      readTool: { name: 'context_read', description: '读版面', parameters: {} },
      readContext: () => 'x',
    })
    await vi.waitFor(() => expect(lane.status.value).toBe('failed'))
    expect(lane.notice.value).toContain('最多执行 5 次')
  })

  it('C11.4b 工具轮次上限：连续 context_read 到 4 轮后停止', async () => {
    let call = 0
    const stream: AgentStreamApi = {
      async run(_req, _token, _control, emit) {
        call += 1
        emit([
          { t: 'round', n: call },
          { t: 'toolStart', id: `s${call}`, name: 'context_read', args: {} },
          { t: 'done', reason: 'tool' },
        ])
        return { conversationId: 'c1', streamEnded: true }
      },
    }
    const read = vi.fn(() => '内容')
    const lane = createAgentLane(laneInput(), {
      stream,
      readTool: { name: 'context_read', description: '读版面', parameters: {} },
      readContext: read,
    })
    await vi.waitFor(() => expect(lane.status.value).toBe('failed'))
    expect(lane.notice.value).toContain('轮')
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('C11.4b 多余 toolEnd 帧：忽略，不影响正常收尾', async () => {
    const stream: AgentStreamApi = {
      async run(_req, _token, _control, emit) {
        emit([
          { t: 'round', n: 1 },
          { t: 'toolEnd', id: 's1', ok: true, result: 'x', error: null },
          { t: 'text', delta: '答案' },
          { t: 'done', reason: 'stop' },
        ])
        return { conversationId: 'c1', streamEnded: true }
      },
    }
    const lane = createAgentLane(laneInput(), {
      stream,
      readTool: { name: 'context_read', description: '读版面', parameters: {} },
      readContext: () => 'x',
    })
    await vi.waitFor(() => expect(lane.status.value).toBe('done'))
    expect(lane.turns.value.at(-1)?.content).toBe('答案')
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
