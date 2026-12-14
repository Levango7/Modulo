/**
 * F-20：验收驱动的**单次**自动纠正（2026-12-14）。
 *
 * 为什么要有：F-19 已经能在模型声称完成时按证据判 `accept_missing` / `plan_open`，
 * 但判完只会把任务结算成 failed，让用户点「继续任务」。对这两类失败，缺的往往只是
 * 一轮补做 —— 自动补一次能救回这一类，又不用把「自动重试」开成无底洞。
 *
 * 三条硬边界：
 * 1. **默认关闭**：开关在「实验室 → AI 模型服务」，缺省 false；真实模型基线还小，
 *    默认打开会把同类错误再烧一遍。
 * 2. **只补一次**：额度记在任务账本 `Task.correctionUsed`，跨重开 / 跨继续任务都不发第二张。
 * 3. **只认两类可补失败**：`accept_missing`（缺证据）/ `plan_open`（计划没走完）。
 *    `write_failed`（写失败且无写入证据）、`tools_all_failed`、用户停止、通道错误一律不补 ——
 *    那些不是「再想一轮」能解决的，重试只会重复副作用或掩盖故障。
 *
 * 这一层只做判定与文案；真正的重跑由 `agentTurn` 在同一个任务 / 会话里发起。
 */

import { resumePrompt, type Task } from './tasks'
import type { TaskVerifyResult } from './taskVerify'

/** 可自动补一次的核验码 */
export const SELF_CORRECT_CODES = ['accept_missing', 'plan_open'] as const

export interface SelfCorrectInput {
  /** 用户是否显式打开了开关 */
  enabled: boolean
  /** 刚核验过的任务（读实时账本，不用发送时的快照） */
  task: Task | null | undefined
  verdict: TaskVerifyResult
}

/**
 * 该不该自动补一轮。纯函数，不碰存储 / 界面 / 网络。
 * 任务必须仍在 running（用户停止 / 别处已结算的不补）。
 */
export function shouldSelfCorrect({ enabled, task, verdict }: SelfCorrectInput): boolean {
  if (!enabled) return false
  if (!task || task.status !== 'running') return false
  if (task.correctionUsed === true) return false
  return (SELF_CORRECT_CODES as readonly string[]).includes(verdict.code)
}

/**
 * 自动补的那一轮发什么。沿用「继续任务」的同一句话（目标 + 计划进度 + 上次核验理由），
 * 前面只加一句「这是机器补的一轮」，不另造一套提示词 —— 用户手点继续时看到的就是这句。
 */
export function selfCorrectPrompt(task: Task, reason: string | null): string {
  const base = resumePrompt(task)
  const head = '自动纠正（只补一次，不要重复已经成功的步骤）'
  // 理由里可能有工具名 / 计划标题（模型可控），先折单行再封顶 —— 不让换行或超长文本
  // 在自动补的 user 消息里另起一段“指令”。
  const why = Array.from((reason ?? '').replace(/\s+/g, ' ').trim()).slice(0, 200).join('')
  // resumePrompt 已经带过 verification.reason；这里只在它没带上时补一句，避免同一理由说两遍
  const tail = why && !base.includes(why) ? `；上次核验未通过：${why}` : ''
  return `${head}：${base}${tail}`
}
