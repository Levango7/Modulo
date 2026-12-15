/**
 * F-20 纯层：该不该自动补一轮、补的那一轮说什么。
 * 边界只认两类核验码；开关缺省关；额度每任务一张。
 */
import { describe, expect, it } from 'vitest'
import { selfCorrectPrompt, shouldSelfCorrect } from '../../src/vue/selfCorrect'
import { newTask, type Task } from '../../src/vue/tasks'
import type { TaskVerifyCode, TaskVerifyResult } from '../../src/vue/taskVerify'

const task = (patch: Partial<Task> = {}): Task => ({
  ...newTask('加一条待办：周五交周报', 't1', 1000, { kind: 'any_tool' }),
  ...patch,
})

const verdict = (code: TaskVerifyCode): TaskVerifyResult => ({
  ok: code === 'ok',
  code,
  reason: code === 'ok' ? null : '验收条件未满足：本次运行没有一次成功的工具调用',
})

describe('F-20 shouldSelfCorrect', () => {
  it('开关打开 + accept_missing ⇒ 补一次；plan_open 不补（计划层补跑改不了）', () => {
    expect(shouldSelfCorrect({ enabled: true, task: task(), verdict: verdict('accept_missing') })).toBe(true)
    expect(shouldSelfCorrect({ enabled: true, task: task(), verdict: verdict('plan_open') })).toBe(false)
  })

  it('其余核验码不补：写失败 / 工具全失败 / 通过', () => {
    for (const code of ['write_failed', 'tools_all_failed', 'ok'] as TaskVerifyCode[]) {
      expect(shouldSelfCorrect({ enabled: true, task: task(), verdict: verdict(code) }), code).toBe(false)
    }
  })

  it('默认关：enabled=false 一律不补', () => {
    expect(shouldSelfCorrect({ enabled: false, task: task(), verdict: verdict('accept_missing') })).toBe(false)
  })

  it('额度用完 / 任务不在 running / 没有任务 ⇒ 不补', () => {
    expect(
      shouldSelfCorrect({ enabled: true, task: task({ correctionUsed: true }), verdict: verdict('accept_missing') }),
    ).toBe(false)
    expect(
      shouldSelfCorrect({ enabled: true, task: task({ status: 'failed' }), verdict: verdict('accept_missing') }),
    ).toBe(false)
    expect(shouldSelfCorrect({ enabled: true, task: null, verdict: verdict('accept_missing') })).toBe(false)
  })

  it('accept_missing 但本次工具全军覆没 ⇒ 按 tools_all_failed 处理，不补', () => {
    const t = task()
    const failed = {
      ...t,
      runs: [
        {
          ...t.runs[0]!,
          tools: [{ name: 'todo_add', argsHint: '{}', ok: false, ms: 5 }],
        },
      ],
    }
    expect(shouldSelfCorrect({ enabled: true, task: failed, verdict: verdict('accept_missing') })).toBe(false)
  })

  it('成功只读不能抵失败写：轨迹环挤出成功证据也不补', () => {
    const t = task()
    const rolled = {
      ...t,
      runs: [
        {
          ...t.runs[0]!,
          tools: [{ name: 'todo_add', argsHint: '{}', ok: false, ms: 5 }],
          okTools: ['context_read'],
        },
      ],
    }
    expect(shouldSelfCorrect({ enabled: true, task: rolled, verdict: verdict('accept_missing') })).toBe(false)
  })

  it('被拒的写即使有成功只读也不补（用户拒绝过的审批不自动再弹）', () => {
    const t = task()
    const denied = {
      ...t,
      runs: [
        {
          ...t.runs[0]!,
          tools: [
            { name: 'context_read', argsHint: '{}', ok: true, ms: 2, risk: 'read' as const },
            { name: 'todo_add', argsHint: '{}', ok: false, ms: 0, risk: 'write' as const, decision: 'denied' as const },
          ],
        },
      ],
    }
    expect(shouldSelfCorrect({ enabled: true, task: denied, verdict: verdict('accept_missing') })).toBe(false)
  })

  it('失败只读 + 成功写（有写证据）⇒ 仍可补：只读失败不重复副作用', () => {
    const t = task()
    const readFail = {
      ...t,
      runs: [
        {
          ...t.runs[0]!,
          tools: [
            { name: 'context_read', argsHint: '{}', ok: false, ms: 2, risk: 'read' as const },
            { name: 'todo_add', argsHint: '{}', ok: true, ms: 5, risk: 'write' as const },
          ],
        },
      ],
    }
    expect(shouldSelfCorrect({ enabled: true, task: readFail, verdict: verdict('accept_missing') })).toBe(true)
  })

  it('有本次运行产物作写证据 ⇒ 失败写也仍可补（与 write_failed 判据同源）', () => {
    const t = task()
    const runStartedAt = t.runs[0]!.startedAt
    const withArtifact = {
      ...t,
      artifacts: [{ id: 'a1', kind: 'todo.add', label: '待办：交周报', at: 1000, runStartedAt }],
      runs: [
        {
          ...t.runs[0]!,
          tools: [{ name: 'todo_add', argsHint: '{}', ok: false, ms: 5, risk: 'write' as const }],
        },
      ],
    }
    expect(
      shouldSelfCorrect({ enabled: true, task: withArtifact, verdict: verdict('accept_missing') }),
    ).toBe(true)
  })

  it('节点权威任务不替远端自动重跑', () => {
    expect(
      shouldSelfCorrect({ enabled: true, task: task({ owner: 'node-1' }), verdict: verdict('accept_missing') }),
    ).toBe(false)
    expect(
      shouldSelfCorrect({ enabled: true, task: task({ externalRunId: 'ext-1' }), verdict: verdict('accept_missing') }),
    ).toBe(false)
  })
})

describe('F-20 selfCorrectPrompt', () => {
  it('沿用「继续任务」那句话：目标 + 计划进度 + 自动补一轮的边界', () => {
    const t = task({
      plan: [
        { id: 's1', title: '看版面', status: 'done' },
        { id: 's2', title: '加待办', status: 'doing' },
      ],
    })
    const text = selfCorrectPrompt(t, '验收条件未满足：本次运行没有一次成功的工具调用')
    expect(text).toContain('自动纠正（只补一次，不要重复已经成功的步骤）')
    expect(text).toContain('加一条待办：周五交周报')
    expect(text).toContain('计划 1/2 步已完成')
    expect(text).toContain('下一步：加待办')
    expect(text).toContain('上次核验未通过：验收条件未满足')
  })

  it('核验理由已经在 resumePrompt 里时只说一遍', () => {
    const reason = '验收条件未满足：本次运行没有一次成功的工具调用'
    const t = task({ verification: { ok: false, reason, at: 2000 } })
    const text = selfCorrectPrompt(t, reason)
    expect(text.split(reason).length - 1, '同一句理由只出现一次').toBe(1)
  })

  it('没有核验理由时不追加尾巴', () => {
    const text = selfCorrectPrompt(task(), null)
    expect(text).toContain('自动纠正（只补一次')
    expect(text).not.toContain('上次核验未通过')
  })

  it('理由里的换行 / 超长先折单行再封顶（不让它另起一段指令）', () => {
    const why = `第一行\n第二行\r\n${'很长'.repeat(300)}`
    const text = selfCorrectPrompt(task(), why)
    expect(text, '补跑消息保持单行').not.toContain('\n')
    expect(text.length, '理由封顶 200 字').toBeLessThan(600)
    expect(text).toContain('第一行 第二行')
  })

  it('理由里的 bidi / 零宽 / Tag 区 / 尖括号按状态栏同一口径清掉', () => {
    const why = '前\u202e反向\u200b零宽\u{e0001}标签<关闭>后'
    const text = selfCorrectPrompt(task(), why)
    expect(text).not.toMatch(/[\u202a-\u202e\u200b-\u200f\u{e0001}\u{e0020}-\u{e007f}]/u)
    expect(text).not.toContain('<')
    expect(text).toContain('前反向零宽标签')
  })
})
