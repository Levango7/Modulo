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
  it('开关打开 + accept_missing / plan_open ⇒ 补一次', () => {
    expect(shouldSelfCorrect({ enabled: true, task: task(), verdict: verdict('accept_missing') })).toBe(true)
    expect(shouldSelfCorrect({ enabled: true, task: task(), verdict: verdict('plan_open') })).toBe(true)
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

  it('理由里的换行 / 超长先折单行再封顶（不让它另起一段指令）', () => {
    const why = `第一行\n第二行\r\n${'很长'.repeat(300)}`
    const text = selfCorrectPrompt(task(), why)
    expect(text, '补跑消息保持单行').not.toContain('\n')
    expect(text.length, '理由封顶 200 字').toBeLessThan(600)
    expect(text).toContain('第一行 第二行')
  })
})
