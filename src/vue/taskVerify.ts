/**
 * 完成前核验（Harness 的 Verify 层，2026-12-08）。
 *
 * 来源：`bojieli/ai-agent-book` 第 1 章「Harness 工程」与第 7 章「最终状态与最终答复
 * 分别验收」——模型说“做完了”只是最终答复；任务是否完成要看**可核对的证据**：
 * 本次运行的计划是否收尾、工具是否全部失败/被拒、有没有产物。
 *
 * 这一层只做**判定**，不重试、不改模型输出。判定失败由 `agentTurn` 把任务结算成
 * `failed` 并在通知里说明原因；用户可以在任务页「继续任务」把目标与失败原因带回输入框。
 * **自动重试等评估集有基线后再开**——没有基线就自动重试，只是把同类错误再烧一遍。
 *
 * 四条纪律：
 * 1. 纯函数、只读任务账本；不碰存储 / 界面 / 网络。
 * 2. **只认本次运行**：旧运行的计划/产物不能替本次运行作证。
 * 3. 宁可不判：未声明验收条件的纯聊天（无计划、无工具）直接通过，不制造假失败；
 *    声明了验收条件就必须见到对应证据，不能再按纯聊天放行（F-19）。
 * 4. 理由必须是人话，且只含任务账本里的脱敏字段（工具名 / 计划标题），不带本机路径。
 */

import type { Task, TaskAcceptance, TaskRun } from './tasks'

export type TaskVerifyCode = 'ok' | 'accept_missing' | 'plan_open' | 'write_failed' | 'tools_all_failed'

export interface TaskVerifyResult {
  ok: boolean
  code: TaskVerifyCode
  /** 失败时给用户/模型看的一句话；通过时为 null */
  reason: string | null
}

const OK: TaskVerifyResult = { ok: true, code: 'ok', reason: null }

/** 本次运行是否留下了可核对的写证据（产物或成功的写/未知风险工具）。 */
function hasWriteEvidence(task: Task, runStartedAt: number): boolean {
  const artifactInRun = (task.artifacts ?? []).some((a) => a.runStartedAt === runStartedAt)
  if (artifactInRun) return true
  const tools = task.runs[task.runs.length - 1]?.tools ?? []
  return tools.some((t) => t.ok && (t.risk === 'write' || t.risk === 'unknown'))
}

/** 验收条件缺哪一句证据；满足返回 null。只认本次运行，旧运行不能替本次作证。 */
function acceptanceGap(task: Task, run: TaskRun, accept: TaskAcceptance): string | null {
  const tools = run.tools ?? []
  // okTools 是成功工具名的滚动汇总：环形轨迹只留最近 20 条，成功证据被挤出后仍能作证
  const okNames = new Set([...(run.okTools ?? []), ...tools.filter((t) => t.ok).map((t) => t.name)])
  if (accept.kind === 'any_tool') {
    return okNames.size ? null : '本次运行没有一次成功的工具调用'
  }
  if (accept.kind === 'tool') {
    if (okNames.has(accept.tool)) return null
    return tools.some((t) => t.name === accept.tool)
      ? `工具「${accept.tool}」本次调用都失败或被拒绝`
      : `还没有调用「${accept.tool}」`
  }
  return (task.artifacts ?? []).some((a) => a.kind === accept.artifact && a.runStartedAt === run.startedAt)
    ? null
    : `本次运行还没有产生「${accept.artifact}」产物`
}

/**
 * 判定一次运行结束时任务是否真的完成。
 *
 * 规则（保守，先钉住最常见的“假完成”）：
 * - 本次运行动作计划还有 `proposed` / `failed` 步 ⇒ 未完成；
 * - 声明了验收条件但本次运行没有对应成功工具 / 产物 ⇒ 未完成；
 * - 本次有写/外部工具失败/被拒，且没有成功写入/产物 ⇒ 未完成（成功只读不能抵）；
 * - 本次工具全部失败/被拒，且无写成功/产物 ⇒ 未完成；
 * - 其余（纯聊天、只读成功、至少一个成功写、有计划且已收尾）⇒ 通过。
 */
export function verifyTaskCompletion(task: Task | null | undefined): TaskVerifyResult {
  if (!task) return OK
  const run = task.runs[task.runs.length - 1]
  if (!run) {
    // 没有运行记录就没有任何本次证据；声明了验收条件时不能按纯聊天放行
    if (task.accept) {
      return { ok: false, code: 'accept_missing', reason: '验收条件未满足：没有本次运行记录' }
    }
    return OK
  }
  const plan = run.plan ?? []
  const open = plan.filter((s) => s.status === 'proposed' || s.status === 'failed')
  if (open.length) {
    const first = open[0]
    return {
      ok: false,
      code: 'plan_open',
      reason: `本次计划还有 ${open.length} 步未完成${first ? `（「${first.title}」）` : ''}`,
    }
  }
  // F-19：声明了验收条件时，「没调工具直接说完成」不再走纯聊天 fail-open。
  // 计划未收尾仍优先报 plan_open；这里只补「完成所需的最低证据」。
  if (task.accept) {
    const gap = acceptanceGap(task, run, task.accept)
    if (gap) return { ok: false, code: 'accept_missing', reason: `验收条件未满足：${gap}` }
  }
  const tools = run.tools ?? []
  if (!tools.length) return OK
  if (hasWriteEvidence(task, run.startedAt)) return OK
  const anyToolOk = tools.some((t) => t.ok) || (run.okTools?.length ?? 0) > 0
  if (!anyToolOk) {
    return {
      ok: false,
      code: 'tools_all_failed',
      reason: `本次 ${tools.length} 次工具调用全部失败或被拒绝，完成没有证据`,
    }
  }
  // 有一项成功（可能只是只读）还不够：写 / 外部工具失败或被拒时，不能宣称完成。
  // 工具没有 risk（旧档）时按最严处理，宁可让用户继续，也不假通过。
  const riskyFailed = tools.some(
    (t) => !t.ok && (t.risk === 'write' || t.risk === 'unknown' || t.risk === undefined),
  )
  if (riskyFailed) {
    return {
      ok: false,
      code: 'write_failed',
      reason: '本轮有写/外部工具失败或被拒绝，且没有成功的写入证据',
    }
  }
  return OK
}
