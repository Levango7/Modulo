import { describe, expect, it } from 'vitest'
import { createAgentRunControl } from '../../src/vue/agentRun'

describe('C11.1 执行控制原语：token', () => {
  it('bump 前移 token；旧 token 不再 current', () => {
    const run = createAgentRunControl()
    const t0 = run.token
    expect(run.isCurrent(t0)).toBe(true)
    const t1 = run.bump()
    expect(t1).toBe(t0 + 1)
    expect(run.isCurrent(t0)).toBe(false)
    expect(run.isCurrent(t1)).toBe(true)
  })

  it('bump 先按拒绝清空挂起审批（作废的一轮不能留 await）', async () => {
    const run = createAgentRunControl()
    const a = run.waitApproval('s1')
    const b = run.waitApproval('s2')
    expect(run.pendingApprovals()).toBe(2)
    run.bump()
    await expect(a).resolves.toBe(false)
    await expect(b).resolves.toBe(false)
    expect(run.pendingApprovals()).toBe(0)
  })
})

describe('C11.1 执行控制原语：审批', () => {
  it('用户点允许 / 拒绝：命中一次，重复点返回 false', async () => {
    const run = createAgentRunControl()
    const p = run.waitApproval('s1')
    expect(run.resolveApproval('s1', true)).toBe(true)
    await expect(p).resolves.toBe(true)
    expect(run.resolveApproval('s1', false)).toBe(false)
  })

  it('同 id 重登记：旧等待者按拒绝收尾，不留永不 resolve 的 await', async () => {
    const run = createAgentRunControl()
    const old = run.waitApproval('s1')
    const next = run.waitApproval('s1')
    await expect(old).resolves.toBe(false)
    expect(run.pendingApprovals()).toBe(1)
    expect(run.resolveApproval('s1', true)).toBe(true)
    await expect(next).resolves.toBe(true)
  })

  it('flushApprovals 全部按拒绝收尾', async () => {
    const run = createAgentRunControl()
    const p = run.waitApproval('s1')
    run.flushApprovals()
    await expect(p).resolves.toBe(false)
    expect(run.pendingApprovals()).toBe(0)
  })

  it('B2b：approvalCount 是响应式 ref，等待 / 允许 / 作废三态都跟手', async () => {
    const run = createAgentRunControl()
    expect(run.approvalCount.value).toBe(0)
    const p = run.waitApproval('s1')
    expect(run.approvalCount.value).toBe(1)
    run.resolveApproval('s1', true)
    await expect(p).resolves.toBe(true)
    expect(run.approvalCount.value).toBe(0)
    const q = run.waitApproval('s2')
    expect(run.approvalCount.value).toBe(1)
    run.bump()
    await expect(q).resolves.toBe(false)
    expect(run.approvalCount.value).toBe(0)
  })
})

describe('C11.1 执行控制原语：停止标志 / UI 状态', () => {
  it('abort / clearAbort 是显式置位；busy / stoppable / streamConv / notice 是独立 ref', () => {
    const run = createAgentRunControl()
    expect(run.aborted).toBe(false)
    run.abort()
    expect(run.aborted).toBe(true)
    run.clearAbort()
    expect(run.aborted).toBe(false)
    run.busy.value = true
    run.stoppable.value = true
    run.streamConv.value = 'conv-1'
    run.notice.value = '提示'
    expect(run.busy.value).toBe(true)
    expect(run.stoppable.value).toBe(true)
    expect(run.streamConv.value).toBe('conv-1')
    expect(run.notice.value).toBe('提示')
  })
})
