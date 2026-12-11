/**
 * E1 本地评估集：跑场景、算指标、落一份本机报告（2026-12-10）。
 *
 * 评估集与普通单测的区别在**报告方式**：单测回答「这条断言过没过」，评估集还要回答
 * 「这一版的判定质量是多少」—— 真完成误判率、假完成抓住率、取消语义是否正确。
 * 指标不是装饰：自动重试 / 自动纠正要不要开，就看这几个数有没有基线。
 *
 * 跑法：
 *   npm run eval:agent          # 只跑评估集（本机报告 evidence/eval/agent-harness-e1.json）
 *   npm test                    # 评估集也在默认套件里（CI 回归）
 *
 * 边界：脚本模型 + 内存沙箱，量的是 Harness 判定，不是 LLM 能力；不接密钥、不发网络。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EVAL_CASES } from './agentEvalCases'
import { reportRows, runEvalCase, type EvalCaseResult } from './agentEvalHarness'

interface EvalMetrics {
  total: number
  passed: number
  accuracy: number
  complete: number
  falseFail: number
  falseFailRate: number
  incomplete: number
  /** 没有以 done 收尾的假完成（核验抓住 + 循环闸门拦住都算） */
  caught: number
  catchRate: number
  /** 其中明确写了核验不通过的数量（另一部分发生在核验之前） */
  verifyCaught: number
  cancelled: number
  cancelledOk: number
}

function metricsOf(results: readonly EvalCaseResult[]): EvalMetrics {
  const complete = results.filter((r) => r.kind === 'complete')
  const incomplete = results.filter((r) => r.kind === 'incomplete')
  const cancelled = results.filter((r) => r.kind === 'cancelled')
  // 真完成：任务必须是 done，且核验必须通过（纯聊天也要有一条通过记录）
  const falseFail = complete.filter(
    (r) => r.observation.status !== 'done' || r.observation.verifyCode !== 'ok',
  ).length
  // 假完成：任务不得以 done 收尾。核验抓住 / 空转 / 轮次用尽 / 通道错误都算拦住；
  // 后三种发生在核验之前，本来就不该有 verification 记录。
  const caught = incomplete.filter((r) => r.observation.status !== 'done').length
  const verifyCaught = incomplete.filter(
    (r) => r.observation.status === 'failed' && r.observation.verification?.ok === false,
  ).length
  // 取消：结算 cancelled，且不写核验
  const cancelledOk = cancelled.filter(
    (r) => r.observation.status === 'cancelled' && r.observation.verification === null,
  ).length
  const passed = results.filter((r) => r.pass).length
  const ratio = (a: number, b: number): number => (b === 0 ? 1 : a / b)
  return {
    total: results.length,
    passed,
    accuracy: ratio(passed, results.length),
    complete: complete.length,
    falseFail,
    falseFailRate: ratio(falseFail, complete.length),
    incomplete: incomplete.length,
    caught,
    catchRate: ratio(caught, incomplete.length),
    verifyCaught,
    cancelled: cancelled.length,
    cancelledOk,
  }
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`
}

function printTable(results: readonly EvalCaseResult[]): void {
  const head = ['用例', '结果', '终态/核验', '轮次', '工具 ok/总', '耗时', '失败原因']
  const rows = reportRows(results)
  const widths = head.map((h, i) => Math.max(Array.from(h).length, ...rows.map((r) => Array.from(r[i] ?? '').length)))
  const line = (cells: readonly string[]): string =>
    cells.map((c, i) => c + ' '.repeat(Math.max(0, widths[i]! - Array.from(c).length))).join('  ')
  console.log('\n' + line(head))
  console.log(widths.map((w) => '-'.repeat(w)).join('  '))
  for (const row of rows) console.log(line(row))
}

describe('E1 本地评估集：Harness 判定质量', () => {
  it('全部场景 + 判定指标达标（假完成抓住率 100%、真完成误判 0）', async () => {
    const results: EvalCaseResult[] = []
    for (const caseDef of EVAL_CASES) {
      // 串行跑：审批定时器 / 全局计时都在同一进程里，隔离比并行重要
      results.push(await runEvalCase(caseDef))
    }
    const metrics = metricsOf(results)
    printTable(results)
    console.log(
      `\nE1 指标：准确率 ${pct(metrics.accuracy)}（${metrics.passed}/${metrics.total}）` +
        `；假完成拦住 ${metrics.caught}/${metrics.incomplete}（${pct(metrics.catchRate)}，其中核验抓住 ${metrics.verifyCaught}）` +
        `；真完成误判 ${metrics.falseFail}/${metrics.complete}（${pct(metrics.falseFailRate)}）` +
        `；取消正确 ${metrics.cancelledOk}/${metrics.cancelled}`,
    )

    const dir = resolve(process.cwd(), 'evidence', 'eval')
    mkdirSync(dir, { recursive: true })
    const file = resolve(dir, 'agent-harness-e1.json')
    writeFileSync(
      file,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          metrics,
          cases: results.map((r) => ({
            id: r.id,
            title: r.title,
            category: r.category,
            kind: r.kind,
            pass: r.pass,
            failures: r.failures,
            ms: r.ms,
            status: r.observation.status,
            verify: r.observation.verifyCode,
            runs: r.observation.runs,
            rounds: r.observation.rounds,
            tools: r.observation.tools,
            artifacts: r.observation.artifacts,
            notice: r.observation.notice,
          })),
        },
        null,
        2,
      ),
      'utf8',
    )
    console.log(`报告：${file}`)

    const failed = results.filter((r) => !r.pass)
    expect(failed.map((r) => `${r.id}：${r.failures.join('；')}`)).toEqual([])
    expect(metrics.accuracy).toBe(1)
    expect(metrics.catchRate).toBe(1)
    expect(metrics.falseFailRate).toBe(0)
    expect(metrics.cancelledOk).toBe(metrics.cancelled)
  })
})
