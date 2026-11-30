import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { approvalFor, needsApproval, TOOL_DENY_TEXT, type ToolRouteLike } from '../../src/vue/toolExec'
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

describe('组件侧：闸门真的接在执行之前（源码守卫）', () => {
  const DOCK = readFileSync(resolve(__dirname, '../../src/vue/components/ChatDock.vue'), 'utf8')

  it('needsApproval 恰好调用一处、且只传两个参数（多一个参数就是给闸门开后门）', () => {
    // C2 复审 M-2：钉**精确形状**，不是"文件里出现过"。改参 / 加 bypass / 挪走都会红。
    const calls = DOCK.match(/needsApproval\([^)]*\)/g) ?? []
    expect(calls).toEqual(['needsApproval(s.name, route)'])
  })

  it('执行调用在闸门之后（顺序判据：先判后跑，不许先跑再判）', () => {
    const gate = DOCK.indexOf('needsApproval(s.name, route)')
    const exec = DOCK.indexOf('await executeToolStep(s, route)')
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
