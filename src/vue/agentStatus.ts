/**
 * Agent 状态栏（Harness 的上下文层，2026-12-08）。
 *
 * 来源：`bojieli/ai-agent-book` 第 2 章「Agent 状态栏」——**反复使用的统计与进度应由代码
 * 增量维护**，不要让模型从长历史里自己数。这里只做纯函数：输入任务账本与当前轮次，
 * 输出一小段 `<agent_status>`，由 `agentTurn` 在每次请求时重新生成。
 *
 * 三条纪律：
 * 1. **只读账本**：不读消息正文、不带工具结果原文；只取目标、计划、工具计数、审批数。
 * 2. **有界**：整块 ≤ `STATUS_MAX` 字；目标 / 计划标题 / 错误都折单行并截断。
 * 3. **不可注入**：用户目标与模型计划标题都可能带 `</agent_status>`、控制符或 bidi；
 *    进状态块前统一清洗，避免它们把运行时状态块提前闭合。
 */

import { acceptanceText, TASK_STATUS_LABEL, type Task } from './tasks'

/** 整块上限（常驻请求的东西必须有界；比记忆 800 略宽，含工具统计） */
export const STATUS_MAX = 1200

export interface AgentStatusInput {
  task: Task | null | undefined
  /** 当前工具轮次（1 起） */
  round: number
  /** 单轮最多工具往返（与 `net-policy.json` 同源） */
  maxRounds: number
  /** 当前挂起的审批数 */
  pendingApprovals: number
}

/** 折单行 + 去控制符 / bidi / 零宽 / Tag 区 / 尖括号；尖括号替换是为了不让内容提前闭合状态标签。 */
export function oneLine(s: string, max: number): string {
  const clean = s
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g, '')
    .replace(/[\u{e0001}\u{e0020}-\u{e007f}]/gu, '')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(clean)
  // 截断只在末尾放一个省略号：原先的 `slice(0, max).join('…')` 会在**每个字之间**插省略号，
  // 状态栏 / 自纠理由被截断时读起来像乱码（F-20 审查时发现）。
  return chars.length <= max ? chars.join('') : chars.slice(0, max).join('') + '…'
}

/** F-19：把任务声明的完成条件告诉模型；名字同样走单行清洗，不能闭合状态块。 */
function acceptLine(task: Task): string | null {
  return task.accept ? `验收条件：${oneLine(acceptanceText(task.accept), 100)}（未满足不能声称完成）` : null
}

/** 计划进度：任务级意图计划（C5）与本次运行动作计划（F-16）都显示，两个都可核验。 */
function planLine(task: Task): string | null {
  const lines: string[] = []
  const plan = task.plan ?? []
  if (plan.length) {
    const done = plan.filter((s) => s.status === 'done').length
    const next = plan.find((s) => s.status === 'doing') ?? plan.find((s) => s.status === 'todo')
    lines.push(`计划：${done}/${plan.length} 步完成${next ? `，下一步「${oneLine(next.title, 40)}」` : ''}`)
  }
  const run = task.runs[task.runs.length - 1]
  const steps = run?.plan ?? []
  if (steps.length) {
    const done = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length
    const open = steps.find((s) => s.status === 'proposed' || s.status === 'failed')
    lines.push(`本批计划：${done}/${steps.length} 步已收尾${open ? `，未完成「${oneLine(open.title, 40)}」` : ''}`)
  }
  return lines.length ? lines.join('；') : null
}

/** 工具统计 + 重复调用告警 + 最近错误（只取账本里的脱敏摘要）。 */
function toolLines(task: Task): string[] {
  const tools = task.runs[task.runs.length - 1]?.tools ?? []
  if (!tools.length) return []
  const ok = tools.filter((t) => t.ok).length
  const denied = tools.filter((t) => t.decision === 'denied').length
  const failed = tools.filter((t) => !t.ok && t.decision !== 'denied').length
  const counts = new Map<string, number>()
  for (const t of tools) counts.set(t.name, (counts.get(t.name) ?? 0) + 1)
  const repeated = [...counts.entries()]
    .filter(([, n]) => n >= 3)
    .map(([name, n]) => `${name} ×${n}`)
  const lastError = [...tools].reverse().find((t) => !t.ok && t.error)?.error
  const lines = [`本轮工具：${tools.length} 次（成功 ${ok} / 失败 ${failed}${denied ? ` / 拒绝 ${denied}` : ''}）`]
  if (repeated.length) lines.push(`重复调用：${oneLine(repeated.join('、'), 80)} —— 同一工具连续多次可能没有进展`)
  // 工具错误文本可能来自 MCP / 外部服务，属于不可信内容；不把它搬进 system 状态块
  // （避免外部文本获得 system 权限）。模型要看原文，工具结果本来就在历史里。
  if (lastError) lines.push('最近错误：有（原因见本轮工具结果，不在此重复）')
  return lines
}

/**
 * 生成状态块；没有值得常驻的运行时信息（无计划、无工具、无审批）时返回 `null`，
 * 纯聊天不额外膨胀 system 块。
 */
export function buildAgentStatus(input: AgentStatusInput): string | null {
  const { task, round, maxRounds, pendingApprovals } = input
  if (!task) return null
  const lines = [acceptLine(task), planLine(task), ...toolLines(task)]
  if (pendingApprovals > 0) lines.push(`待审批：${pendingApprovals} 项（用户在决定前不会执行）`)
  const hasRuntimeInfo = lines.some((x): x is string => !!x)
  if (!hasRuntimeInfo && !task.verification) return null
  const remaining = Math.max(0, maxRounds - round + 1)
  // Loop v2：轮次快用完时明确提醒收尾（不是等撞上限直接中止 —— agentTurn 会在用尽后
  // 发一次不带工具的收尾总结请求，再按 failed 停手，用户可在任务页「继续任务」。
  const wrapHint =
    remaining <= 2
      ? '轮次提示：工具轮次即将用尽 —— 不要再开新的工具调用；先用文字总结已完成 / 未完成 / 建议的下一步（用户可以点「继续任务」接着做）。'
      : null
  const verifyLine =
    task.verification && !task.verification.ok
      ? `上次核验：未通过${task.verification.reason ? `（${oneLine(task.verification.reason, 80)}）` : ''}`
      : null
  const header = [
    '<agent_status>',
    `任务目标：${oneLine(task.goal, 120)}`,
    `任务状态：${TASK_STATUS_LABEL[task.status]}`,
  ]
  const footer = [
    `剩余工具轮次：${remaining}`,
    ...(wrapHint ? [wrapHint] : []),
    '完成规则：只有本次计划已完成、且没有未处理的写/外部工具失败/拒绝时，才可以声称完成；否则继续执行或如实说明阻塞，不要编造完成。',
    '</agent_status>',
  ]
  const inner = [...lines.filter((x): x is string => !!x), ...(verifyLine ? [verifyLine] : [])]
  const full = [...header, ...inner, ...footer].join('\n')
  if (Array.from(full).length <= STATUS_MAX) return full
  // 超限时保留头尾（标签与完成规则），只截中间正文；绝不切掉闭合标签。
  // 预留：头/尾与正文之间 2 个换行 + 省略标记 `\n…` 的 2 个码点，严格 ≤ STATUS_MAX。
  const fixed = Array.from([...header, ...footer].join('\n')).length + 4
  const budget = Math.max(0, STATUS_MAX - fixed)
  const clipped = Array.from(inner.join('\n')).slice(0, budget).join('') + '\n…'
  return [...header, clipped, ...footer].join('\n')
}
