import { describe, expect, it } from 'vitest'
import { newTask, type Task, type ToolTrace } from '../../src/vue/tasks'
import { verifyTaskCompletion } from '../../src/vue/taskVerify'

function task(patch: Partial<Task> = {}): Task {
  const t = newTask('把本月开销记上', 't1', 100)
  return { ...t, ...patch }
}

function run(patch: Partial<Task['runs'][number]> = {}) {
  return { conversationId: 'c1', startedAt: 100, endedAt: null, status: 'running' as const, ...patch }
}

const trace = (patch: Partial<ToolTrace> = {}): ToolTrace => ({
  name: 'ledger_add',
  argsHint: '',
  ok: true,
  ms: 1,
  ...patch,
})

describe('verifyTaskCompletion：完成要有本次运行的可核对证据', () => {
  it('纯聊天（无计划、无工具）直接通过 —— 不制造假失败', () => {
    expect(verifyTaskCompletion(task()).ok).toBe(true)
    expect(verifyTaskCompletion(undefined).ok).toBe(true)
  })

  it('本次运行计划还有 proposed / failed 步 ⇒ 不通过，理由带步数', () => {
    const t = task({
      runs: [
        run({
          plan: [
            { n: 1, title: '打开账本', actionType: 'ledger.add', argsText: '', status: 'done', error: null },
            { n: 2, title: '记三笔', actionType: 'ledger.add', argsText: '', status: 'proposed', error: null },
          ],
        }),
      ],
    })
    const v = verifyTaskCompletion(t)
    expect(v.ok).toBe(false)
    expect(v.code).toBe('plan_open')
    expect(v.reason).toContain('1 步未完成')
    expect(v.reason).toContain('记三笔')
  })

  it('计划全部收尾 ⇒ 通过（done / skipped 都算收尾）', () => {
    const t = task({
      runs: [
        run({
          plan: [
            { n: 1, title: '打开账本', actionType: 'ledger.add', argsText: '', status: 'done', error: null },
            { n: 2, title: '记三笔', actionType: 'ledger.add', argsText: '', status: 'skipped', error: null },
          ],
        }),
      ],
    })
    expect(verifyTaskCompletion(t).ok).toBe(true)
  })

  it('本次工具全部失败/被拒且无产物 ⇒ 不通过', () => {
    const t = task({
      runs: [
        run({
          tools: [
            trace({ name: 'todo_add', ok: false, error: '没开' }),
            trace({ name: 'mcp_call', ok: false, decision: 'denied' }),
          ],
        }),
      ],
    })
    const v = verifyTaskCompletion(t)
    expect(v.ok).toBe(false)
    expect(v.code).toBe('tools_all_failed')
    expect(v.reason).toContain('全部失败或被拒绝')
  })

  it('成功只读 + 写失败 ⇒ 不通过：成功读不能替写失败作证', () => {
    const t = task({
      runs: [
        run({
          tools: [
            trace({ name: 'context_read', risk: 'read', ok: true }),
            trace({ name: 'todo_add', risk: 'write', ok: false, error: '没开' }),
          ],
        }),
      ],
    })
    const v = verifyTaskCompletion(t)
    expect(v.ok).toBe(false)
    expect(v.code).toBe('write_failed')
  })

  it('旧档没有 risk 的失败工具按写处理（宁可让人继续，不假通过）', () => {
    const t = task({
      runs: [
        run({
          tools: [
            trace({ name: 'context_read', risk: 'read', ok: true }),
            trace({ name: 'old_tool', risk: undefined, ok: false }),
          ],
        }),
      ],
    })
    expect(verifyTaskCompletion(t).code).toBe('write_failed')
  })

  it('至少一个成功工具（只读 or 写）⇒ 通过', () => {
    const read = task({ runs: [run({ tools: [trace({ name: 'context_read', risk: 'read' })] })] })
    expect(verifyTaskCompletion(read).ok).toBe(true)
    const write = task({ runs: [run({ tools: [trace({ risk: 'write' })] })] })
    expect(verifyTaskCompletion(write).ok).toBe(true)
  })

  it('本次运行有产物 ⇒ 即使工具全失败也通过（有可核对的状态）', () => {
    const t = task({
      runs: [run({ tools: [trace({ ok: false })] })],
      artifacts: [{ id: 'a1', kind: 'todo.add', label: '买牛奶', at: 101, runStartedAt: 100 }],
    })
    expect(verifyTaskCompletion(t).ok).toBe(true)
  })

  it('旧运行的产物不能替本次运行作证', () => {
    const t = task({
      runs: [run({ startedAt: 200, tools: [trace({ ok: false })] })],
      artifacts: [{ id: 'a1', kind: 'todo.add', label: '旧产物', at: 101, runStartedAt: 100 }],
    })
    expect(verifyTaskCompletion(t).ok).toBe(false)
  })
})
