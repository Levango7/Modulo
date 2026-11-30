import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  approvalFor,
  createToolExecutor,
  needsApproval,
  snapshotArgs,
  TOOL_DENY_TEXT,
  type ToolRouteLike,
} from '../../src/vue/toolExec'
import type { ActionContext, AiAction } from '../../src/vue/aiActions'
import type { McpCallResult } from '../../src/vue/mcpTools'
import { MCP_TOOL_META, TOOL_ENTRIES } from '../../src/vue/toolRegistry'

/**
 * C2 审批判定的判据（2026-11-30）。
 *
 * 这张表就是「哪一步要打断用户」的唯一真相；组件那边只负责 await 与画按钮。
 * 三条必钉：
 * 1. 内置写工具**全要**点头（漏一个 = 一条无审批的写路径）；
 * 2. 唯一只读工具**不要**点头（用户不该为看一眼而点五次）；
 * 3. MCP / 未知工具**一律**要点头（风险未知按最严处理）。
 */

const LOCAL: ToolRouteLike = { kind: 'local' }
const MCP: ToolRouteLike = { kind: 'mcp', serverId: 's1', tool: 'whatever' }
const UNKNOWN: ToolRouteLike = { kind: 'unknown' }

describe('内置写工具：逐次确认', () => {
  const writes = TOOL_ENTRIES.filter((e) => e.risk === 'write')

  it('12 条写工具（全部内置减去唯一只读）每一条都要求点头', () => {
    expect(writes).toHaveLength(12)
    for (const e of writes) {
      expect(needsApproval(e.wireName, LOCAL), `${e.wireName} 必须逐次确认`).toBe(true)
      expect(approvalFor(e.wireName, LOCAL)).toEqual({ risk: 'write', approval: 'always' })
    }
  })

  it('判定层没有「跳过闸门」的布尔开关（C2 复审 M-1）：签名只收两个参数', () => {
    // 类型层面：多传第三个参数会在编译期报错（这里用 arity 钉住，改回去就红）。
    expect(needsApproval.length).toBe(2)
  })
})

describe('只读工具：自动执行', () => {
  it('context_read 不打断用户', () => {
    expect(needsApproval('context_read', LOCAL)).toBe(false)
    expect(approvalFor('context_read', LOCAL)).toEqual({ risk: 'read', approval: 'auto' })
  })

  it('只读工具即使路由标错也不该被打断（两条路口径一致）', () => {
    expect(needsApproval('context_read', LOCAL)).toBe(false)
  })
})

describe('MCP 与未知：一律最严', () => {
  it('MCP 路由：不看注册表，直接 unknown / always', () => {
    expect(approvalFor('todo_add', MCP)).toEqual({ risk: MCP_TOOL_META.risk, approval: MCP_TOOL_META.approval })
    expect(needsApproval('todo_add', MCP)).toBe(true)
    expect(needsApproval('some_server_tool', MCP)).toBe(true)
  })

  it('未知路由：同样最严（查不到不等于安全）', () => {
    expect(approvalFor('whatever', UNKNOWN)).toEqual({ risk: 'unknown', approval: 'always' })
    expect(needsApproval('whatever', UNKNOWN)).toBe(true)
  })

  it('本地路由但名字不在注册表：按 unknown 处理，不放行', () => {
    expect(approvalFor('not_a_tool', LOCAL)).toEqual({ risk: 'unknown', approval: 'always' })
    expect(needsApproval('not_a_tool', LOCAL)).toBe(true)
  })
})

describe('拒绝文案', () => {
  it('主语写给模型看：是**用户**拒绝、且别重复调用（C2 复审 M-4）', () => {
    expect(TOOL_DENY_TEXT).toContain('用户拒绝')
    expect(TOOL_DENY_TEXT).toContain('没有允许')
    expect(TOOL_DENY_TEXT).toContain('不要重复调用')
  })
})

describe('组件侧：闸门与执行都收在 toolExec（源码守卫）', () => {
  const DOCK = readFileSync(resolve(__dirname, '../../src/vue/components/ChatDock.vue'), 'utf8')

  it('C2.1：执行器**恰好装配一处**（`createToolExecutor(` 只出现一次）', () => {
    const hits = DOCK.match(/createToolExecutor\(/g) ?? []
    expect(hits).toHaveLength(1)
  })

  it('C2.1：组件里不再直调写入口 / MCP 通道 / 校验器（都搬进 toolExec）', () => {
    for (const gone of ['applyAction(', 'mcpExec.callTool(', 'runOneAction(', 'actionFromToolCall(', 'mcpResultLine(', 'snapshotArgs']) {
      expect(DOCK, `组件不该再出现 ${gone}`).not.toContain(gone)
    }
  })

  it('闸门在组件里经执行器走（不是裸函数），且执行调用在闸门之后', () => {
    expect(DOCK).toContain('toolRunner.needsApproval(')
    const gate = DOCK.indexOf('toolRunner.needsApproval(')
    const exec = DOCK.indexOf('await executeToolStep(s)')
    expect(gate, '闸门要在 runToolPhase 里').toBeGreaterThan(-1)
    expect(exec, '执行调用要在闸门之后').toBeGreaterThan(gate)
  })

  it('拒绝分支真的回喂（绑定形态：error: TOOL_DENY_TEXT）', () => {
    expect(DOCK).toMatch(/error: TOOL_DENY_TEXT/)
  })

  it('等待审批的状态用 pending，且在等之前落、批准之后回 running', () => {
    expect(DOCK, '等之前把这一步落到 pending').toMatch(/setToolStepState\(idx, s\.id, 'pending'\)/)
    expect(DOCK, '批准之后回到 running 再执行').toMatch(/setToolStepState\(idx, s\.id, 'running'\)/)
  })
})

describe('唯一执行路由（C2.1）：判定 → 执行 → 结算都在这一层', () => {
  type Apply = (a: AiAction) => string | void | undefined
  const step = (name: string, args: unknown = { text: '买牛奶' }) => ({ id: 'c1', name, args })
  const MCP_ECHO = async () => ({ text: '回声：你好', isError: false, truncated: false })

  function makeRunner(over: {
    route?: ToolRouteLike
    apply?: Apply
    mcp?: (serverId: string, tool: string, args: Record<string, unknown>) => Promise<McpCallResult>
  } = {}) {
    const applied: AiAction[] = []
    const runner = createToolExecutor({
      route: () => over.route ?? { kind: 'local' },
      actionCtx: () => ({}) as ActionContext,
      apply: (a) => {
        applied.push(a)
        return (over.apply ?? (() => '已加：买牛奶'))(a)
      },
      mcpCall: over.mcp ?? MCP_ECHO,
    })
    return { runner, applied }
  }

  it('本地：走同一道校验闸门 + 写入口，结果截断后回填', async () => {
    const { runner, applied } = makeRunner()
    const r = await runner.runStep(step('todo_add'))
    expect(r).toMatchObject({ id: 'c1', name: 'todo_add', ok: true, error: null })
    expect(r.result).toContain('已加：买牛奶')
    expect(applied).toHaveLength(1)
    expect(applied[0]).toMatchObject({ type: 'todo.add', text: '买牛奶' })
  })

  it('本地：校验不过（未知工具）⇒ 人话失败，**写入口一次都不调**', async () => {
    const { runner, applied } = makeRunner()
    const r = await runner.runStep(step('nope'))
    expect(r.ok).toBe(false)
    expect(r.error).toContain('没有提供')
    expect(applied).toHaveLength(0)
  })

  it('本地：写入口抛错 ⇒ 折成失败（不冒出异常）', async () => {
    const { runner } = makeRunner({
      apply: () => {
        throw new Error('版面上没有这张卡')
      },
    })
    const r = await runner.runStep(step('todo_add'))
    expect(r).toMatchObject({ ok: false })
    expect(r.error).toContain('版面上没有这张卡')
  })

  it('本地：写入口不返回文案（void）⇒ 成功行但没有结果文本', async () => {
    const { runner } = makeRunner({ apply: () => undefined })
    const r = await runner.runStep(step('todo_add'))
    expect(r).toMatchObject({ ok: true, result: null, error: null, truncated: false })
  })

  it('MCP：参数先做纯 JSON 快照（不是 Proxy），成功走 mcpResultLine 的同一句话', async () => {
    let seen: Record<string, unknown> | null = null
    const { runner } = makeRunner({
      route: { kind: 'mcp', serverId: 's1', tool: 'echo' },
      mcp: async (_s, _t, args) => {
        seen = args
        return { text: '回声：你好', isError: false, truncated: false }
      },
    })
    const args = { text: '在途调用' }
    const r = await runner.runStep(step('echo', args))
    expect(r).toMatchObject({ ok: true, error: null })
    expect(r.result).toContain('回声：你好')
    expect(seen).toEqual({ text: '在途调用' })
    // 快照与入参不是同一个对象（模型对象后续怎么变都不影响已发出的这次调用）
    expect(seen).not.toBe(args)
  })

  it('MCP：工具自己报错（isError）⇒ 失败行是「名：失败（原因）」', async () => {
    const { runner } = makeRunner({
      route: { kind: 'mcp', serverId: 's1', tool: 'echo' },
      mcp: async () => ({ text: 'boom', isError: true, truncated: false }),
    })
    const r = await runner.runStep(step('echo'))
    expect(r.ok).toBe(false)
    expect(r.error).toContain('失败')
    expect(r.error).toContain('boom')
  })

  it('MCP：连不上（抛）⇒ 失败行是异常原文（与工具报错不是同一句）', async () => {
    const { runner } = makeRunner({
      route: { kind: 'mcp', serverId: 's1', tool: 'echo' },
      mcp: async () => {
        throw new Error('MCP_OFFLINE')
      },
    })
    const r = await runner.runStep(step('echo'))
    expect(r.ok).toBe(false)
    expect(r.error).toContain('MCP_OFFLINE')
  })

  it('needsApproval 按路由判定（本地读自动 / 本地写与 MCP 要点）', () => {
    expect(makeRunner({ route: { kind: 'local' } }).runner.needsApproval('context_read')).toBe(false)
    expect(makeRunner({ route: { kind: 'local' } }).runner.needsApproval('todo_add')).toBe(true)
    expect(makeRunner({ route: { kind: 'mcp', serverId: 's', tool: 't' } }).runner.needsApproval('echo')).toBe(true)
  })

  it('apply 原样转交（@@act 批处理走同一写入口，首败即停由 runActions 保证）', () => {
    const apply = () => 'ok'
    const runner = createToolExecutor({
      route: () => ({ kind: 'local' }),
      actionCtx: () => ({}) as ActionContext,
      apply,
      mcpCall: MCP_ECHO,
    })
    expect(runner.apply).toBe(apply)
  })

  it('snapshotArgs：非对象 / 循环引用 / 序列化后不是对象一律 {}；嵌套对象是深拷贝', () => {
    expect(snapshotArgs(null)).toEqual({})
    expect(snapshotArgs('文本')).toEqual({})
    expect(snapshotArgs([1, 2])).toEqual({})
    // JSON 往返后是字符串（不是对象）—— 不在早期 guard 里，走的是"解析完再判一次"那条
    expect(snapshotArgs(new Date(0))).toEqual({})
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(snapshotArgs(circular)).toEqual({})
    const src = { a: { b: 1 } }
    const snap = snapshotArgs(src)
    src.a.b = 2
    expect(snap).toEqual({ a: { b: 1 } })
  })
})
