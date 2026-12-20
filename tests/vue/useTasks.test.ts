import { describe, expect, it } from 'vitest'
import { createTasks } from '../../src/vue/useTasks'
import { memoryStorage } from '../../src/vue/store'
import { TASKS_DOC_KEY, TASKS_MAX } from '../../src/vue/tasks'
import type { PlanStep } from '../../src/vue/plan'

/**
 * 任务账本的存储胶水（C3，2026-11-30）：构造时读档、每次变更落盘。
 *
 * 这一层只钉"盘 ⇄ ref 这座桥"：清洗与状态机在 `tasks.test.ts`。
 * 两条最容易犯的假：
 * ① 写了不落盘（重开就没了）；② 落了盘但读不回来（键名/形状不对）。
 * 所以每条用例都**用同一份 storage 重新构造一次**，看新实例读到了什么。
 */

const at = (s: number) => () => s * 1000

describe('start：建任务并落盘', () => {
  it('同一份 storage 重开读得到；新任务当场是 running，重开时被收为已停止（见 stale 规则）', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('整理今天的待办')
    expect(t.id).toMatch(/^t[0-9a-z]+$/)
    expect(t.status).toBe('running')
    const b = createTasks(storage, at(100))
    expect(b.tasks.value).toHaveLength(1)
    expect(b.tasks.value[0]).toMatchObject({ goal: '整理今天的待办', status: 'cancelled', conversationId: null })
    expect(b.tasks.value[0]!.runs).toHaveLength(1)
  })

  it('上次运行留下的 running：这次启动收为已停止，并落盘（流只在内存里，不可能还在跑）', () => {
    const storage = memoryStorage()
    createTasks(storage, at(100)).start('半路关掉的那条')
    const reopened = createTasks(storage, at(200))
    expect(reopened.tasks.value[0]!.status).toBe('cancelled')
    // C6 reviewer I-1：关机带走的那次运行不知道何时结束，不能把重启时刻写成 endedAt
    expect(reopened.tasks.value[0]!.runs.at(-1)!.status).toBe('cancelled')
    expect(reopened.tasks.value[0]!.runs.at(-1)!.endedAt).toBeNull()
    // 已经写回盘上：再开一次仍是 cancelled（不会每次启动重复结算时间戳）
    const third = createTasks(storage, at(300))
    expect(third.tasks.value[0]!.status).toBe('cancelled')
  })

  it('同一秒内连建两条也不会撞 id（seq 兜底）', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    const a = api.start('第一条')
    const b = api.start('第二条')
    expect(a.id).not.toBe(b.id)
    expect(api.tasks.value.map((t) => t.id)).toEqual([b.id, a.id])
  })
})

describe('F-19 declareAcceptance：复用任务只补空位并落盘', () => {
  it('空条件补写后重开可见；已有条件时不再改写', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    const t = api.start('整理待办')
    api.declareAcceptance(t.id, { kind: 'any_tool' })
    expect(api.tasks.value[0]!.accept).toEqual({ kind: 'any_tool' })
    const reopened = createTasks(storage, at(100))
    expect(reopened.tasks.value[0]!.accept).toEqual({ kind: 'any_tool' })
    reopened.declareAcceptance(t.id, { kind: 'tool', tool: 'todo_add' })
    expect(reopened.tasks.value[0]!.accept).toEqual({ kind: 'any_tool' })
  })
})

describe('attachRun / settle：状态与链接都落盘', () => {
  it('回填会话 id 后重开可见（任务 + 最近一次 run）', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    const t = api.start('写一份周报')
    api.attachRun(t.id, 'conv-1')
    const reopened = createTasks(storage, at(100))
    expect(reopened.tasks.value[0]).toMatchObject({ conversationId: 'conv-1' })
    expect(reopened.tasks.value[0]!.runs[0]!.conversationId).toBe('conv-1')
  })

  it('C9 reopen(id,null)：新 run 不复制死会话，attach 回填新会话', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    const t = api.start('整理旅行清单')
    api.attachRun(t.id, 'conv-gone')
    api.reopen(t.id, null)
    // 任务上的旧链接要等新会话回来才覆盖；但新 run 从 null 起跑
    expect(api.tasks.value[0]!.conversationId).toBe('conv-gone')
    expect(api.tasks.value[0]!.runs.at(-1)!.conversationId).toBeNull()
    api.attachRun(t.id, 'conv-new')
    expect(api.tasks.value[0]!.conversationId).toBe('conv-new')
    expect(api.tasks.value[0]!.runs.at(-1)!.conversationId).toBe('conv-new')
    // 省略覆盖参数时保持旧行为：同一会话再跑一次，新 run 沿用当前会话
    api.reopen(t.id)
    expect(api.tasks.value[0]!.runs.at(-1)!.conversationId).toBe('conv-new')
  })

  it('结算成 done 后重开仍是 done（终态不会因为没人记得而回退）', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    const t = api.start('整理待办')
    api.settle(t.id, 'done')
    const reopened = createTasks(storage, at(200))
    expect(reopened.tasks.value[0]!.status).toBe('done')
  })

  it('按会话反查（任务页「查看会话」的反向链接）', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    const t = api.start('找点东西')
    api.attachRun(t.id, 'conv-7')
    expect(api.findByConversation('conv-7')?.id).toBe(t.id)
    expect(api.findByConversation('conv-none')).toBeUndefined()
  })
})

describe('remove：删了就是删了（重开看不见）', () => {
  it('两步删除的第二下落盘', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    const a = api.start('甲')
    api.start('乙')
    api.remove(a.id)
    expect(api.tasks.value).toHaveLength(1)
    expect(createTasks(storage, at(100)).tasks.value).toHaveLength(1)
  })
})

describe('同一会话的后续消息：reopen 追加一次运行', () => {
  it('done 之后 reopen 回 running 并多一次 run；盘上也是这一份', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    const t = api.start('写周报')
    api.attachRun(t.id, 'conv-1')
    api.settle(t.id, 'done')
    api.reopen(t.id)
    expect(api.tasks.value[0]!.status).toBe('running')
    expect(api.tasks.value[0]!.runs).toHaveLength(2)
    expect(api.tasks.value[0]!.runs[1]).toMatchObject({ conversationId: 'conv-1', status: 'running' })
    // 盘上同样是 running + 两次 run（重开时由 stale 规则收为已停止 —— 那是另一条规则，这里只看落盘）
    const doc = JSON.parse(storage.get(TASKS_DOC_KEY) ?? '{}')
    expect(doc.tasks[0]).toMatchObject({ status: 'running' })
    expect(doc.tasks[0].runs).toHaveLength(2)
  })
})

describe('启动清理的边界', () => {
  it('带节点归属的 running 不替节点下结论（owner / externalRunId 跳过）', () => {
    const storage = memoryStorage()
    storage.set(
      TASKS_DOC_KEY,
      JSON.stringify({
        schemaVersion: 1,
        tasks: [
          { id: 'local', goal: '本地', createdAt: 1, updatedAt: 1, status: 'running', conversationId: null, runs: [] },
          { id: 'node', goal: '节点', createdAt: 1, updatedAt: 1, status: 'running', conversationId: null, runs: [], owner: 'node-1' },
        ],
      }),
    )
    const api = createTasks(storage, at(100))
    const byId = Object.fromEntries(api.tasks.value.map((t) => [t.id, t.status]))
    expect(byId.local).toBe('cancelled')
    expect(byId.node, '节点权威的任务保持运行中').toBe('running')
  })

  it('内存里的账本也封顶（连建 51 条只留 50，且新的在前）', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    for (let i = 0; i < TASKS_MAX + 1; i++) api.start(`第 ${i} 条`)
    expect(api.tasks.value).toHaveLength(TASKS_MAX)
    expect(api.tasks.value[0]!.goal).toBe(`第 ${TASKS_MAX} 条`)
  })
})

describe('坏档', () => {
  it('盘上写着坏 JSON：构造不抛、清单为空（不整份报废成白屏）', () => {
    const storage = memoryStorage()
    storage.set(TASKS_DOC_KEY, '{oops')
    const api = createTasks(storage, at(100))
    expect(api.tasks.value).toEqual([])
    // 再建一条会把好档写回去
    api.start('重新开始')
    const reopened = createTasks(storage, at(100))
    expect(reopened.tasks.value).toHaveLength(1)
  })

  it('不注入时钟也能用（默认走 Date.now，生产路径）', () => {
    const storage = memoryStorage()
    const api = createTasks(storage)
    const t = api.start('用真时钟建一条')
    expect(t.createdAt).toBeGreaterThan(0)
    expect(createTasks(storage).tasks.value).toHaveLength(1)
  })
})

describe('C4：recordTool 落盘', () => {
  it('按会话追加到最近一次运行并落盘；重开读得到', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('看工具轨迹')
    a.attachRun(t.id, 'conv-1')
    a.recordTool('conv-1', { name: 'todo_add', argsHint: 'text: 买牛奶', ok: true, ms: 5 })
    const b = createTasks(storage, at(200))
    // stale 规则会把这轮收为已停止，但轨迹不受影响
    expect(b.tasks.value[0]!.runs.at(-1)!.tools).toEqual([
      { name: 'todo_add', argsHint: 'text: 买牛奶', ok: true, ms: 5 },
    ])
  })

  it('没有对应会话：不写盘、不崩（保持旧内容逐字节不变）', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(1))
    a.start('x')
    const before = storage.get(TASKS_DOC_KEY)
    a.recordTool('nope', { name: 'x', argsHint: '', ok: true, ms: 1 })
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
  })
})

describe('调度统一：startShell 任务壳（runs: []）', () => {
  it('建一条 running 的 task 但 runs 为空；reopen 后才有第一条 run；落盘', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.startShell('工作流：周报')
    expect(t.goal).toBe('工作流：周报')
    expect(t.runs).toEqual([])
    expect(a.tasks.value[0]!.status).toBe('running')
    a.reopen(t.id)
    expect(a.tasks.value[0]!.runs).toHaveLength(1)
    expect(createTasks(storage, at(200)).tasks.value[0]!.runs).toHaveLength(1)
  })
})

describe('调度统一：labelRun 落盘', () => {
  it('给最近一次 run 贴标签并落盘；重复 / 找不到不写盘', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('整理')
    a.labelRun(t.id, '第 1 步 · 搜一搜')
    expect(a.tasks.value[0]!.runs[0]!.label).toBe('第 1 步 · 搜一搜')
    expect(createTasks(storage, at(200)).tasks.value[0]!.runs[0]!.label).toBe('第 1 步 · 搜一搜')
    const before = storage.get(TASKS_DOC_KEY)
    a.labelRun(t.id, '第 1 步 · 搜一搜')
    a.labelRun('missing', 'x')
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
  })
})

describe('C4：recordToolForTask（done 先于会话 id 的时序）', () => {
  it('会话还没挂上时按 task id 记，重开读得到', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('先跑工具再挂会话')
    a.recordToolForTask(t.id, { name: 'todo_add', argsHint: 'text: 先记一笔', ok: true, ms: 9 })
    const b = createTasks(storage, at(200))
    expect(b.tasks.value[0]!.runs.at(-1)!.tools).toEqual([
      { name: 'todo_add', argsHint: 'text: 先记一笔', ok: true, ms: 9 },
    ])
  })

  it('任务不存在：不写盘', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(1))
    a.start('x')
    const before = storage.get(TASKS_DOC_KEY)
    a.recordToolForTask('nope', { name: 'x', argsHint: '', ok: true, ms: 1 })
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
  })
})

describe('C5：setPlan 落盘', () => {
  it('计划写盘、重开读得到（id 按顺序生成）', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('先定计划')
    a.setPlan(t.id, [{ title: '读工作区', status: 'doing' }, { title: '写结论' }])
    const b = createTasks(storage, at(200))
    expect(b.tasks.value[0]!.plan).toEqual([
      { id: 's1', title: '读工作区', status: 'doing' },
      { id: 's2', title: '写结论', status: 'todo' },
    ])
  })

  it('任务不存在 / 空计划：不写盘', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(1))
    const t = a.start('x')
    const before = storage.get(TASKS_DOC_KEY)
    a.setPlan('nope', [{ title: 'x' }])
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
    a.setPlan(t.id, [])
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
  })
})

describe('C7：recordArtifact 落盘', () => {
  it('产物写盘、重开读得到', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('记产物')
    a.recordArtifact(t.id, { kind: 'todo.add', label: '待办：买牛奶' })
    const b = createTasks(storage, at(200))
    expect(b.tasks.value[0]!.artifacts).toEqual([
      { id: 'a1', kind: 'todo.add', label: '待办：买牛奶', at: 100 },
    ])
  })

  it('F-18：来源 meta（via / tool / runStartedAt）随产物落盘并可读回', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('记产物')
    a.recordArtifact(
      t.id,
      { kind: 'todo.add', label: '待办：买牛奶' },
      { via: 'tool', tool: 'todo_add', runStartedAt: 1234 },
    )
    const b = createTasks(storage, at(200))
    expect(b.tasks.value[0]!.artifacts).toEqual([
      {
        id: 'a1',
        kind: 'todo.add',
        label: '待办：买牛奶',
        at: 100,
        via: 'tool',
        tool: 'todo_add',
        runStartedAt: 1234,
      },
    ])
  })

  it('任务不存在 / 空标签：不写盘', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(1))
    const t = a.start('x')
    const before = storage.get(TASKS_DOC_KEY)
    a.recordArtifact('nope', { kind: 'todo.add', label: 'x' })
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
    a.recordArtifact(t.id, { kind: 'todo.add', label: ' ' })
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
  })
})

const STEP = (n: number): PlanStep => ({
  n,
  title: `第 ${n} 步`,
  actionType: 'ledger.add',
  argsText: '{"cents":1234}',
  status: 'proposed',
  error: null,
})

/**
 * 动作计划的落盘胶水（F-16）：采纳 → 落盘 → 逐步写回。
 *
 * 与执行链同款纪律：**没有目标任务就一个字节都不写**。
 */
describe('F-16：adoptPlan / updatePlan', () => {
  it('采纳 → 盘上有 → 重开读得到', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    const t = api.start('整理三月账')
    api.adoptPlan(t.id, [STEP(1), STEP(2)])
    const doc = JSON.parse(storage.get(TASKS_DOC_KEY) ?? '{}')
    expect(doc.tasks[0].runs[0].plan).toHaveLength(2)
    const reopened = createTasks(storage, at(100))
    expect(reopened.tasks.value[0]!.runs[0]!.plan!.map((s) => s.title)).toEqual(['第 1 步', '第 2 步'])
  })

  it('写回状态：盘上跟着变（成功 / 失败带原因）', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    const t = api.start('整理三月账')
    api.adoptPlan(t.id, [STEP(1), STEP(2)])
    api.updatePlan(t.id, ['done', 'failed'], [null, '版面上没有这张卡'])
    const doc = JSON.parse(storage.get(TASKS_DOC_KEY) ?? '{}')
    expect(doc.tasks[0].runs[0].plan[0]).toMatchObject({ status: 'done' })
    expect(doc.tasks[0].runs[0].plan[1]).toMatchObject({ status: 'failed', error: '版面上没有这张卡' })
  })

  it('目标任务不在 → **一个字节都不写**', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    api.start('唯一那条')
    const before = storage.get(TASKS_DOC_KEY)
    api.adoptPlan('nope', [STEP(1)])
    api.updatePlan('nope', ['done'])
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
  })

  it('updatePlan 不带错误列表时也落盘（默认空表）', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    const t = api.start('整理三月账')
    api.adoptPlan(t.id, [STEP(1)])
    api.updatePlan(t.id, ['done'])
    const doc = JSON.parse(storage.get(TASKS_DOC_KEY) ?? '{}')
    expect(doc.tasks[0].runs[0].plan[0]).toMatchObject({ status: 'done', error: null })
  })

  it('删掉任务 → 计划跟着没（不留孤儿）', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    const t = api.start('待删的')
    api.adoptPlan(t.id, [STEP(1)])
    api.remove(t.id)
    const doc = JSON.parse(storage.get(TASKS_DOC_KEY) ?? '{}')
    expect(doc.tasks).toHaveLength(0)
  })
})

describe('F-20：markSelfCorrected 落盘', () => {
  it('盖章写盘、重开读得到；已盖过 / 找不到任务不重写盘', () => {
    const storage = memoryStorage()
    const api = createTasks(storage, at(100))
    const t = api.start('加一条待办')
    api.recordVerification(t.id, false, '验收条件未满足')
    api.markSelfCorrected(t.id)
    expect(JSON.parse(storage.get(TASKS_DOC_KEY) ?? '{}').tasks[0].correctionUsed).toBe(true)
    expect(createTasks(storage, at(200)).tasks.value[0]!.correctionUsed).toBe(true)
    // 重开任务（继续任务）不清额度：startRun 是整条 spread，correctionUsed 跟着原任务走
    api.reopen(t.id)
    expect(api.tasks.value[0]!.correctionUsed).toBe(true)
    const before = storage.get(TASKS_DOC_KEY)
    api.markSelfCorrected(t.id)
    api.markSelfCorrected('missing')
    expect(storage.get(TASKS_DOC_KEY), '幂等路径不空写盘').toBe(before)
  })
})

describe('F-28：addCorrection 追加式更正落盘', () => {
  it('追加更正并落盘；原产物不变；重开读得到', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('整理')
    a.recordArtifact(t.id, { kind: 'todo.add', label: '待办：买奶' })
    const aid = a.tasks.value[0]!.artifacts![0]!.id
    expect(a.addCorrection(t.id, aid, '实际买的是酸奶')).toBe(true)
    const b = createTasks(storage, at(200))
    expect(b.tasks.value[0]!.artifacts![0]).toMatchObject({ id: aid, label: '待办：买奶' })
    expect(b.tasks.value[0]!.corrections).toEqual([
      { id: 'c1', artifactId: aid, text: '实际买的是酸奶', at: 100 },
    ])
  })

  it('找不到任务 / 产物 / 空文本：返回 false 且不写盘', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('整理')
    a.recordArtifact(t.id, { kind: 'todo.add', label: '待办：买奶' })
    const aid = a.tasks.value[0]!.artifacts![0]!.id
    const before = storage.get(TASKS_DOC_KEY)
    expect(a.addCorrection('nope', aid, 'x')).toBe(false)
    expect(a.addCorrection(t.id, 'a99', 'x')).toBe(false)
    expect(a.addCorrection(t.id, aid, '   ')).toBe(false)
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
  })
})

describe('用量计量 v1：recordUsage 落盘', () => {
  it('记录 usage 并累加；重开读得到；找不到任务不写盘', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('整理')
    a.recordUsage(t.id, { promptTokens: 100, completionTokens: 20, totalTokens: 120 })
    a.recordUsage(t.id, { promptTokens: 50, completionTokens: 10, totalTokens: 60 })
    expect(a.tasks.value[0]!.runs[0]!.usage).toEqual({
      promptTokens: 150,
      completionTokens: 30,
      totalTokens: 180,
      calls: 2,
    })
    const reopened = createTasks(storage, at(200))
    expect(reopened.tasks.value[0]!.runs[0]!.usage).toEqual({
      promptTokens: 150,
      completionTokens: 30,
      totalTokens: 180,
      calls: 2,
    })
    const before = storage.get(TASKS_DOC_KEY)
    a.recordUsage('missing', { promptTokens: 1, completionTokens: 1, totalTokens: 2 })
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
  })
})

describe('Loop v2：recordRound 落盘', () => {
  it('记录轮次并落盘；重开读得回；不写小 / 找不到任务不写盘', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('整理')
    a.recordRound(t.id, 2)
    expect(a.tasks.value[0]!.runs[0]!.rounds).toBe(2)
    expect(createTasks(storage, at(200)).tasks.value[0]!.runs[0]!.rounds).toBe(2)
    const before = storage.get(TASKS_DOC_KEY)
    a.recordRound(t.id, 1)
    a.recordRound('missing', 3)
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
  })
})

describe('Loop v2：markToolCall 幂等键落盘', () => {
  it('记录并落盘；重开读得回；重复 / 找不到任务不写盘', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('整理')
    a.markToolCall(t.id, 1, 'call_1')
    expect(a.tasks.value[0]!.runs[0]!.executedCalls).toEqual(['1:call_1'])
    expect(createTasks(storage, at(200)).tasks.value[0]!.runs[0]!.executedCalls).toEqual(['1:call_1'])
    const before = storage.get(TASKS_DOC_KEY)
    a.markToolCall(t.id, 1, 'call_1')
    a.markToolCall('missing', 1, 'call_2')
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
  })
})

describe('Loop v2 checkpoint 落盘', () => {
  it('saveCheckpoint / clearCheckpoint 落盘重开读得回；重复 / 找不到任务不写盘', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('整理')
    a.saveCheckpoint(t.id, { round: 2, pending: ['调用「x」：ok'], at: 50 })
    expect(a.tasks.value[0]!.runs[0]!.checkpoint!.round).toBe(2)
    expect(createTasks(storage, at(200)).tasks.value[0]!.runs[0]!.checkpoint!.pending).toEqual([
      '调用「x」：ok',
    ])
    const before = storage.get(TASKS_DOC_KEY)
    a.saveCheckpoint('missing', { round: 2, pending: ['x'], at: 50 })
    a.clearCheckpoint('missing')
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
    a.clearCheckpoint(t.id)
    expect(a.tasks.value[0]!.runs[0]!.checkpoint).toBeUndefined()
    const cleared = storage.get(TASKS_DOC_KEY)
    a.clearCheckpoint(t.id)
    expect(storage.get(TASKS_DOC_KEY)).toBe(cleared)
  })
})

describe('Loop v2 跨 run 幂等继承落盘', () => {
  it('inheritExecuted 把上一 run 的键并进最新 run 并落盘；重复 / 找不到不写盘', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('整理')
    a.markToolCall(t.id, 1, 'x1')
    a.reopen(t.id)
    a.inheritExecuted(t.id)
    expect(a.tasks.value[0]!.runs[1]!.executedCalls).toEqual(['1:x1'])
    expect(createTasks(storage, at(200)).tasks.value[0]!.runs[1]!.executedCalls).toEqual(['1:x1'])
    const before = storage.get(TASKS_DOC_KEY)
    a.inheritExecuted(t.id)
    a.inheritExecuted('missing')
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
  })
})

describe('Loop v2 语义级幂等键落盘', () => {
  it('markToolSignature 记 sig: 键并落盘；重复 / 找不到不写盘', () => {
    const storage = memoryStorage()
    const a = createTasks(storage, at(100))
    const t = a.start('整理')
    a.markToolSignature(t.id, 'sig:x#abc')
    expect(a.tasks.value[0]!.runs[0]!.executedCalls).toEqual(['sig:x#abc'])
    expect(createTasks(storage, at(200)).tasks.value[0]!.runs[0]!.executedCalls).toEqual(['sig:x#abc'])
    const before = storage.get(TASKS_DOC_KEY)
    a.markToolSignature(t.id, 'sig:x#abc')
    a.markToolSignature('missing', 'sig:y#def')
    expect(storage.get(TASKS_DOC_KEY)).toBe(before)
  })
})
