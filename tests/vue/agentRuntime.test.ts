import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createAgentRuntime } from '../../src/vue/agentRuntime'
import type { AgentStreamApi } from '../../src/vue/agentStream'
import type { AiProvider } from '../../src/vue/aiSettings'

const provider = (id = 'p1'): AiProvider => ({
  id,
  kind: 'openai-compatible',
  baseUrl: 'http://127.0.0.1:1234',
  model: 'm',
  supportsTools: false,
})

function pendingStream(): AgentStreamApi {
  return {
    run() {
      return new Promise(() => {})
    },
  }
}

function runtime(over: Partial<Parameters<typeof createAgentRuntime>[0]> = {}) {
  return createAgentRuntime({
    canRun: () => true,
    providers: () => [provider()],
    stream: pendingStream(),
    ...over,
  })
}

describe('C11.4a agentRuntime：App 级 lane 宿主', () => {
  it('startReadOnly：校验 canRun / prompt / provider / 单 lane 上限', () => {
    const web = runtime({ canRun: () => false })
    expect(web.startReadOnly({ prompt: '问', providerId: 'p1', thinking: 'off' })).toEqual({
      ok: false,
      reason: expect.stringContaining('桌面壳'),
    })

    const r = runtime()
    expect(r.startReadOnly({ prompt: '  ', providerId: 'p1', thinking: 'off' }).ok).toBe(false)
    expect(
      r.startReadOnly({ prompt: 'x'.repeat(4001), providerId: 'p1', thinking: 'off' }).ok,
    ).toBe(false)
    expect(r.startReadOnly({ prompt: '问', providerId: 'nope', thinking: 'off' }).ok).toBe(false)

    expect(r.startReadOnly({ prompt: '问', providerId: 'p1', thinking: 'off' }).ok).toBe(true)
    expect(r.lanes.value).toHaveLength(1)
    expect(r.startReadOnly({ prompt: '再问', providerId: 'p1', thinking: 'off' })).toEqual({
      ok: false,
      reason: expect.stringContaining('已有一条'),
    })
  })

  it('stop / dismiss / dispose：运行中不可 dismiss，终态才移除；dispose 清空', async () => {
    const cancel = vi.fn(async () => {})
    const r = runtime({ cancel })
    const started = r.startReadOnly({ prompt: '问', providerId: 'p1', thinking: 'off' })
    expect(started.ok).toBe(true)
    const id = started.ok ? started.id : ''

    r.dismissLane(id)
    expect(r.lanes.value).toHaveLength(1)
    await r.stopLane(id)
    expect(r.lanes.value[0]?.status.value).toBe('cancelled')
    r.dismissLane(id)
    expect(r.lanes.value).toHaveLength(0)

    r.startReadOnly({ prompt: '再问', providerId: 'p1', thinking: 'off' })
    r.dispose()
    expect(r.lanes.value).toHaveLength(0)
  })

  it('provider supportsTools=true 也不会给 lane 传 tools', async () => {
    const seen: { req: Parameters<AgentStreamApi['run']>[0] | null } = { req: null }
    const stream: AgentStreamApi = {
      async run(req, _token, _control, emit) {
        seen.req = req
        emit([{ t: 'done', reason: 'stop' }])
        return { conversationId: 'c', streamEnded: true }
      },
    }
    const r = createAgentRuntime({
      canRun: () => true,
      providers: () => [{ ...provider(), supportsTools: true }],
      stream,
    })
    expect(r.startReadOnly({ prompt: '问', providerId: 'p1', thinking: 'off' }).ok).toBe(true)
    await vi.waitFor(() => expect(seen.req).not.toBeNull())
    expect(seen.req?.tools).toBeUndefined()
  })

  it('宿主与 lane 不依赖任务 / 队列 / 执行器（源码守卫）', () => {
    const runtimeSrc = readFileSync(resolve(__dirname, '../../src/vue/agentRuntime.ts'), 'utf8')
    const laneSrc = readFileSync(resolve(__dirname, '../../src/vue/agentLane.ts'), 'utf8')
    const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    for (const src of [strip(runtimeSrc), strip(laneSrc)]) {
      for (const gone of [
        'TasksApi',
        'TaskQueueApi',
        'AiSessionsApi',
        'createTasks',
        'useTasks',
        'createAiSessions',
        'useAiSessions',
        'createMcpExecution',
        'createToolExecutor',
        'toolExec',
        'toolRunner',
        'writeAction',
        'mcpExec',
        'waitApproval',
        'taskQueue',
        'agentTurn',
        'createAgentTurn',
        'runTurn',
      ]) {
        expect(src).not.toContain(gone)
      }
      // 直接 import 说明符也要钉：别名/重导出不一定带类型名
      const imports = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1])
      for (const mod of [
        './tasks',
        './taskQueue',
        './toolExec',
        './mcpExec',
        './useAiSessions',
        './useMcpExecution',
        './useTasks',
        './useTaskQueue',
        './agentTurn',
        './aiActions',
        './toolRegistry',
      ]) {
        expect(imports).not.toContain(mod)
      }
    }
  })
})
