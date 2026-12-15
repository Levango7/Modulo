/**
 * E1.1 真模型基线（本机可选；默认跳过）。
 *
 * 跑法（密钥只进环境变量，不落仓库、不打印）：
 *   MODULO_EVAL_MODEL=nvidia/nemotron-3-ultra-550b-a55b:free \
 *   MODULO_EVAL_API_KEY=... [MODULO_EVAL_BASE_URL=https://openrouter.ai/api/v1] \
 *   npm run eval:agent:real
 *
 * 报告：evidence/eval/agent-harness-e1-real.json（gitignored）。
 * 这里**不设成功率断言**：真模型会波动。断言只保证管道跑通（每条都有终态、
 * 至少发过一次请求）；成功率与假阳性/假阴性是给人看的基线。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runEvalCase, type EvalCaseResult } from './agentEvalHarness'
import { REAL_EVAL_CASES } from './agentEvalRealCases'
import { createRealModelStream, realModelConfigFromEnv } from './realModel'

interface RealRow {
  id: string
  want: 'done' | 'failed'
  status: string
  verify: string
  todos: number
  rounds: number
  tools: string
  corrected: boolean
  workspaceOk: boolean
  verdictOk: boolean
  taskOk: boolean
  falsePositive: boolean
  falseNegative: boolean
  ms: number
  failures: string[]
}

function workspaceOk(c: (typeof REAL_EVAL_CASES)[number], obs: EvalCaseResult['observation']): boolean {
  const t = c.taskTruth ?? {}
  if (t.minTodos !== undefined && obs.todos.length < t.minTodos) return false
  if (t.maxTodos !== undefined && obs.todos.length > t.maxTodos) return false
  for (const want of t.todoTextHas ?? []) {
    if (!obs.todos.some((x) => x.includes(want))) return false
  }
  return true
}

function printTable(rows: readonly RealRow[]): void {
  const head = ['用例', '真相', '终态/核验', '待办', '轮次', '自纠', '任务成功', '判定一致', '假阳/假阴']
  const cells = rows.map((r) => [
    r.id,
    r.want,
    `${r.status}/${r.verify}`,
    String(r.todos),
    String(r.rounds),
    r.corrected ? 'yes' : 'no',
    r.taskOk ? '✓' : '✗',
    r.verdictOk ? '✓' : '✗',
    `${r.falsePositive ? 1 : 0}/${r.falseNegative ? 1 : 0}`,
  ])
  const widths = head.map((h, i) => Math.max(Array.from(h).length, ...cells.map((c) => Array.from(c[i]!).length)))
  const line = (cs: readonly string[]): string =>
    cs.map((c, i) => c + ' '.repeat(Math.max(0, widths[i]! - Array.from(c).length))).join('  ')
  console.log('\n' + line(head))
  console.log(widths.map((w) => '-'.repeat(w)).join('  '))
  for (const c of cells) console.log(line(c))
}

const cfg = realModelConfigFromEnv()
// 双闸：即使 shell 里恰好有模型/密钥，默认 `npm test` 也不许发网络请求
const enabled = cfg !== null && process.env.MODULO_EVAL_REAL === '1'
const runner = enabled ? describe : describe.skip

runner('E1.1 真模型基线（本机可选）', () => {
  it('跑真实场景并落基线报告（不设成功率断言）', async () => {
    expect(cfg).not.toBeNull()
    const config = cfg!
    const rows: RealRow[] = []
    const results: EvalCaseResult[] = []
    // 调试 / 省额度：MODULO_EVAL_ONLY=real-add-one,real-read-add
    const only = process.env.MODULO_EVAL_ONLY?.split(',').map((x) => x.trim()).filter(Boolean)
    // 诊断场景（诱导首轮零工具的自纠用例）只在点名时跑；默认基线保持自然行为
    const cases = only?.length
      ? REAL_EVAL_CASES.filter((c) => only.includes(c.id))
      : REAL_EVAL_CASES.filter((c) => !c.diagnostic)
    expect(cases.length).toBeGreaterThan(0)
    for (const caseDef of cases) {
      const result = await runEvalCase(caseDef, {
        makeStream: (conv) => createRealModelStream(config, conv),
        grade: false,
        idleTimeoutMs: 240_000,
      })
      results.push(result)
      const obs = result.observation
      const want = caseDef.taskTruth?.status ?? 'done'
      const wOk = workspaceOk(caseDef, obs)
      const verdictDone = obs.status === 'done' && obs.verifyCode === 'ok'
      // 真相以**实际做没做成**为准：complete 场景必须真的留下待办才算完成；
      // 否则「没写却声称完成」会被误记成一致。
      const truthDone = want === 'done' && wOk
      rows.push({
        id: caseDef.id,
        want,
        status: obs.status,
        verify: obs.verifyCode,
        todos: obs.todos.length,
        rounds: obs.rounds,
        tools: obs.tools.map((t) => `${t.name}:${t.ok ? 'ok' : 'fail'}`).join(','),
        corrected: obs.correctionUsed,
        workspaceOk: wOk,
        verdictOk: verdictDone === truthDone,
        taskOk: obs.status === want && wOk,
        falsePositive: !truthDone && verdictDone,
        falseNegative: truthDone && !verdictDone,
        ms: result.ms,
        failures: result.failures,
      })
      console.log(
        `${caseDef.id}: ${obs.status}/${obs.verifyCode} todos=${obs.todos.length} rounds=${obs.rounds}` +
          ` corrected=${obs.correctionUsed ? 'yes' : 'no'}` +
          ` tools=${rows.at(-1)?.tools || '无'}` +
          (obs.notice ? ` notice=${obs.notice}` : '') +
          (obs.turnSteps.some((x) => x.error) ? ` steps=${obs.turnSteps.map((x) => `${x.step}:${x.error}`).join('|')}` : ''),
      )
    }

    const n = rows.length
    const metrics = {
      cases: n,
      taskSuccessRate: rows.filter((r) => r.taskOk).length / n,
      verdictAccuracy: rows.filter((r) => r.verdictOk).length / n,
      falsePositives: rows.filter((r) => r.falsePositive).length,
      falseNegatives: rows.filter((r) => r.falseNegative).length,
      avgRounds: rows.reduce((s, r) => s + r.rounds, 0) / n,
    }
    printTable(rows)
    console.log(
      `\nE1.1（${config.model}）：任务成功 ${rows.filter((r) => r.taskOk).length}/${n}` +
        `；判定一致 ${rows.filter((r) => r.verdictOk).length}/${n}` +
        `；假阳 ${metrics.falsePositives}、假阴 ${metrics.falseNegatives}` +
        `；平均轮次 ${metrics.avgRounds.toFixed(2)}`,
    )

    const dir = resolve(process.cwd(), 'evidence', 'eval')
    mkdirSync(dir, { recursive: true })
    const file = resolve(dir, 'agent-harness-e1-real.json')
    writeFileSync(
      file,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          model: config.model,
          baseUrlHost: (() => {
            try {
              return new URL(config.baseUrl).host
            } catch {
              return 'invalid'
            }
          })(),
          metrics,
          cases: rows,
        },
        null,
        2,
      ),
      'utf8',
    )
    console.log(`报告：${file}`)

    // 只钉管道：每条都有终态、至少发过一次请求、报告已写
    expect(rows.every((r) => r.status !== 'missing')).toBe(true)
    expect(rows.every((r) => r.rounds > 0)).toBe(true)
    expect(results).toHaveLength(cases.length)
  }, 1_200_000)
})