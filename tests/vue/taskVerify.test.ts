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

  it('F-19：声明条件但没有任何运行记录 ⇒ 无本次证据，不放行；未声明仍按旧路径通过', () => {
    const declared = verifyTaskCompletion(task({ runs: [], accept: { kind: 'any_tool' } }))
    expect(declared).toEqual({
      ok: false,
      code: 'accept_missing',
      reason: '验收条件未满足：没有本次运行记录',
    })
    expect(verifyTaskCompletion(task({ runs: [] })).ok).toBe(true)
  })

  it('F-19：声明 any_tool 后，零工具的「已完成」不再按纯聊天放行', () => {
    const v = verifyTaskCompletion(task({ accept: { kind: 'any_tool' } }))
    expect(v).toEqual({
      ok: false,
      code: 'accept_missing',
      reason: '验收条件未满足：本次运行没有一次成功的工具调用',
    })
  })

  it('F-19：any_tool 接受一次成功只读，但不接受只有失败/拒绝', () => {
    const ok = task({
      accept: { kind: 'any_tool' },
      runs: [run({ tools: [trace({ name: 'context_read', risk: 'read' })] })],
    })
    expect(verifyTaskCompletion(ok).ok).toBe(true)
    const failed = task({
      accept: { kind: 'any_tool' },
      runs: [run({ tools: [trace({ name: 'context_read', risk: 'read', ok: false })] })],
    })
    expect(verifyTaskCompletion(failed).code).toBe('accept_missing')
  })

  it('F-19：指定工具必须成功；没调与调用失败给出不同理由', () => {
    const accept = { kind: 'tool', tool: 'todo_add' } as const
    const missing = verifyTaskCompletion(task({ accept }))
    expect(missing.code).toBe('accept_missing')
    expect(missing.reason).toContain('还没有调用「todo_add」')
    const failed = verifyTaskCompletion(
      task({ accept, runs: [run({ tools: [trace({ name: 'todo_add', ok: false })] })] }),
    )
    expect(failed.reason).toContain('本次调用都失败或被拒绝')
    const ok = verifyTaskCompletion(
      task({ accept, runs: [run({ tools: [trace({ name: 'todo_add', ok: true, risk: 'write' })] })] }),
    )
    expect(ok).toEqual({ ok: true, code: 'ok', reason: null })
  })

  it('F-19：成功工具被 20 条轨迹环挤出后，okTools 汇总仍能替验收作证', () => {
    const tools = Array.from({ length: 20 }, (_, i) => trace({ name: `fail${i}`, ok: false, risk: 'read' }))
    const runWithRollup = run({ tools, okTools: ['todo_add'] })
    expect(verifyTaskCompletion(task({ accept: { kind: 'any_tool' }, runs: [runWithRollup] })).ok).toBe(true)
    expect(
      verifyTaskCompletion(task({ accept: { kind: 'tool', tool: 'todo_add' }, runs: [runWithRollup] })).ok,
    ).toBe(true)
    expect(
      verifyTaskCompletion(task({ accept: { kind: 'tool', tool: 'other' }, runs: [runWithRollup] })).code,
    ).toBe('accept_missing')
  })

  it('F-19：artifact 只认本次运行的同类产物，旧产物不能凑数', () => {
    const accept = { kind: 'artifact', artifact: 'todo.add' } as const
    const old = task({
      accept,
      runs: [run({ startedAt: 200 })],
      artifacts: [{ id: 'a1', kind: 'todo.add', label: '旧产物', at: 101, runStartedAt: 100 }],
    })
    expect(verifyTaskCompletion(old).code).toBe('accept_missing')
    const current = task({
      accept,
      artifacts: [{ id: 'a2', kind: 'todo.add', label: '新产物', at: 101, runStartedAt: 100 }],
    })
    expect(verifyTaskCompletion(current).ok).toBe(true)
    const other = task({
      accept,
      artifacts: [{ id: 'a3', kind: 'memory.add', label: '别类产物', at: 101, runStartedAt: 100 }],
    })
    expect(verifyTaskCompletion(other).code).toBe('accept_missing')
  })
})
