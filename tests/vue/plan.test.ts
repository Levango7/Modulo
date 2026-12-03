import { describe, expect, it } from 'vitest'
import {
  capPlan,
  planStatusOf,
  planStepDraft,
  planStepsFromDrafts,
  planSummary,
  PLAN_MAX_STEPS,
  PLAN_STATUS_LABEL,
  PLAN_TITLE_MAX,
  sanitizePlan,
  sanitizePlanStep,
  setPlanStatuses,
  type PlanStep,
  type PlanStepStatus,
} from '../../src/vue/plan'

/**
 * 动作计划的纯层（F-16，2026-12-03）。
 *
 * 四组判据：
 * 1. 草稿 → 落盘形态（序号从 1 起；步数封顶）；
 * 2. **盘上的不可信**：坏步骤丢它自己（一条坏的不连累好的）；
 * 3. 上限：留最近的；
 * 4. 状态写回与汇总（**不猜、不补**）。
 */

const D = (over: Partial<PlanStep> = {}): PlanStep => ({
  n: 1,
  title: '把三月餐饮那笔记上',
  actionType: 'ledger.add',
  argsText: '{"cents":1234}',
  status: 'proposed',
  error: null,
  ...over,
})

describe('草稿 → 落盘形态', () => {
  it('序号从 1 起；状态一律 proposed', () => {
    const steps = planStepsFromDrafts([
      planStepDraft('ledger.add', '记一笔', { cents: 1234 }),
      planStepDraft('context.read', '看一眼', {}),
    ])
    expect(steps.map((s) => s.n)).toEqual([1, 2])
    expect(steps.every((s) => s.status === 'proposed')).toBe(true)
    expect(steps[0]!.argsText).toBe('{"cents":1234}')
  })

  it('步数封顶（超出的不进来）', () => {
    const drafts = Array.from({ length: PLAN_MAX_STEPS + 3 }, (_, i) =>
      planStepDraft('todo.add', `第 ${i + 1} 步`, { text: 'x' }),
    )
    expect(planStepsFromDrafts(drafts)).toHaveLength(PLAN_MAX_STEPS)
  })
})

describe('sanitizePlanStep：盘上的不可信', () => {
  it('合法的一条原样通过', () => {
    expect(sanitizePlanStep(D())).toEqual(D())
  })

  it('不是对象 → null', () => {
    expect(sanitizePlanStep(null)).toBeNull()
    expect(sanitizePlanStep('x')).toBeNull()
    expect(sanitizePlanStep([D()])).toBeNull()
  })

  it('序号必须是正整数', () => {
    expect(sanitizePlanStep(D({ n: 0 }))).toBeNull()
    expect(sanitizePlanStep(D({ n: -1 }))).toBeNull()
    expect(sanitizePlanStep(D({ n: 1.5 }))).toBeNull()
    expect(sanitizePlanStep(D({ n: '1' as unknown as number }))).toBeNull()
    expect(sanitizePlanStep(D({ n: undefined as unknown as number }))).toBeNull()
  })

  it('标题 / 动作类型：空或非字符串 → null', () => {
    expect(sanitizePlanStep(D({ title: '' }))).toBeNull()
    expect(sanitizePlanStep(D({ title: 42 as unknown as string }))).toBeNull()
    expect(sanitizePlanStep(D({ actionType: '' }))).toBeNull()
    expect(sanitizePlanStep(D({ actionType: 7 as unknown as string }))).toBeNull()
  })

  it('状态不认识 → null（不许猜）', () => {
    expect(sanitizePlanStep(D({ status: 'weird' as PlanStepStatus }))).toBeNull()
  })

  it('error：null / 缺省 = 没有；非空字符串留下；空串或非字符串 → 丢那条', () => {
    expect(sanitizePlanStep(D({ error: null }))?.error).toBeNull()
    expect(sanitizePlanStep(D({ error: undefined }))?.error).toBeNull()
    expect(sanitizePlanStep(D({ error: '炸了' }))?.error).toBe('炸了')
    expect(sanitizePlanStep(D({ error: '' }))).toBeNull()
    expect(sanitizePlanStep(D({ error: 42 as unknown as string }))).toBeNull()
  })

  it('argsText 不是字符串 → 当空串（不丢这条）', () => {
    expect(sanitizePlanStep(D({ argsText: 42 as unknown as string }))?.argsText).toBe('')
  })

  it('超长字段按码点截断（title / argsText / error 不把损坏档带进任务页）', () => {
    const out = sanitizePlanStep(
      D({
        title: '长'.repeat(PLAN_TITLE_MAX + 10),
        argsText: 'a'.repeat(500),
        error: 'e'.repeat(500),
      }),
    )!
    expect(Array.from(out.title)).toHaveLength(PLAN_TITLE_MAX)
    expect(Array.from(out.argsText).length).toBeLessThanOrEqual(160)
    expect(Array.from(out.error ?? '').length).toBeLessThanOrEqual(160)
  })
})

describe('sanitizePlan：坏步骤丢它自己，序号重排', () => {
  it('不是数组 → 空计划', () => {
    expect(sanitizePlan(null)).toEqual([])
    expect(sanitizePlan('x')).toEqual([])
    expect(sanitizePlan({})).toEqual([])
  })

  it('好的照留、坏的丢掉，序号重排为 1..n', () => {
    const out = sanitizePlan([D({ n: 7 }), { n: 1 }, 'nope', D({ n: 9 })])
    expect(out.map((s) => s.n)).toEqual([1, 2])
    expect(out.map((s) => s.title)).toEqual(['把三月餐饮那笔记上', '把三月餐饮那笔记上'])
  })

  it('步数封顶（留最近的），且序号从 1 重排', () => {
    const many = Array.from({ length: PLAN_MAX_STEPS + 2 }, (_, i) => D({ n: i + 1, title: `第 ${i + 1} 步` }))
    const out = sanitizePlan(many)
    expect(out).toHaveLength(PLAN_MAX_STEPS)
    // 留的是**最近**的 N 步（最后一条就是原来那批里的最后一条）
    expect(out.at(-1)!.title).toBe(`第 ${PLAN_MAX_STEPS + 2} 步`)
    // 封顶后必须重新编号（否则会出现 3..7 这种起点不是 1 的序号）
    expect(out.map((s) => s.n)).toEqual([1, 2, 3, 4, 5])
  })
})

describe('capPlan：步数上限', () => {
  it('不超过就不动（副本）', () => {
    const list = [D({ n: 1 })]
    const out = capPlan(list)
    expect(out).toHaveLength(1)
    expect(out).not.toBe(list)
  })

  it('超过就留最后 N 步', () => {
    const list = Array.from({ length: PLAN_MAX_STEPS + 3 }, (_, i) => D({ n: i + 1 }))
    expect(capPlan(list)).toHaveLength(PLAN_MAX_STEPS)
  })
})

describe('setPlanStatuses：状态写回（不猜、不补）', () => {
  it('按序对应；成功清掉错误、失败带上原因', () => {
    const out = setPlanStatuses(
      [D({ n: 1 }), D({ n: 2 })],
      ['done', 'failed'],
      [null, '版面上没有这张卡'],
    )
    expect(out[0]).toMatchObject({ status: 'done', error: null })
    expect(out[1]).toMatchObject({ status: 'failed', error: '版面上没有这张卡' })
  })

  it('状态比步骤短 → 多的步骤原样保留（不补、不猜）', () => {
    const list = [D({ n: 1 }), D({ n: 2 }), D({ n: 3 })]
    const out = setPlanStatuses(list, ['done'])
    expect(out.map((s) => s.status)).toEqual(['done', 'proposed', 'proposed'])
  })

  it('失败但没给原因 → 保留原来的（不写空串）', () => {
    const out = setPlanStatuses([D({ n: 1, error: '旧原因' })], ['failed'], [])
    expect(out[0]!.error).toBe('旧原因')
  })

  it('失败原因超长 → 落盘前按码点截断', () => {
    const out = setPlanStatuses([D({ n: 1 })], ['failed'], ['e'.repeat(500)])
    expect(Array.from(out[0]!.error ?? '').length).toBeLessThanOrEqual(160)
  })
})

describe('planStatusOf：执行结果的一步 → 计划状态', () => {
  it('ok/fail/skipped 各归各的；未结算的落回 proposed（不造假进度）', () => {
    expect(planStatusOf('ok')).toBe('done')
    expect(planStatusOf('fail')).toBe('failed')
    expect(planStatusOf('skipped')).toBe('skipped')
    expect(planStatusOf('pending')).toBe('proposed')
    expect(planStatusOf('running')).toBe('proposed')
  })
})

describe('planSummary：一眼汇总', () => {
  it('空计划 → 全零', () => {
    expect(planSummary([])).toEqual({ count: 0, done: 0, failed: 0, skipped: 0, proposed: 0 })
  })

  it('四种状态各记各的', () => {
    const s = planSummary([
      D({ n: 1, status: 'done' }),
      D({ n: 2, status: 'failed' }),
      D({ n: 3, status: 'skipped' }),
      D({ n: 4, status: 'proposed' }),
    ])
    expect(s).toEqual({ count: 4, done: 1, failed: 1, skipped: 1, proposed: 1 })
  })
})

describe('常量口径', () => {
  it('状态人话四个都有；标题上限有值', () => {
    expect(Object.keys(PLAN_STATUS_LABEL).sort()).toEqual(['done', 'failed', 'proposed', 'skipped'])
    expect(PLAN_TITLE_MAX).toBeGreaterThan(0)
    expect(PLAN_MAX_STEPS).toBeGreaterThan(0)
  })
})
