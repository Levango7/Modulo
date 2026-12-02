import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  appendToolTrace,
  attachConversation,
  cutGoal,
  findTaskByConversation,
  newTask,
  normalizeTasks,
  parseTasksDoc,
  removeTask,
  serializeTasks,
  settleTask,
  startRun,
  TASK_GOAL_MAX,
  TASK_RUNS_MAX,
  TASKS_MAX,
  TASK_STATUS_LABEL,
  pickCurrentTask,
  taskSummary,
  type Task,
} from '../../src/vue/tasks'
import { TRACE_MAX_PER_RUN, TRACE_MAX_TOTAL, type ToolTraceEntry } from '../../src/vue/toolTrace'

/**
 * 任务账本纯层（C3，2026-11-30）。
 *
 * 三条主线：
 * 1. 盘上的文档不可信 —— 坏条目**逐条丢弃**，不整份报废（与 aiMemory 同一条纪律）；
 * 2. 状态机只认显式事件：`running → done / failed / cancelled`，重复结算幂等；
 * 3. 基数：1 条任务 = 1 个主会话 + N 次 runs（回填会话只写最近一次未挂上的 run）。
 */

const T = (over: Partial<Task> = {}): Task => ({
  id: 't1',
  goal: '整理今天的待办',
  createdAt: 100,
  updatedAt: 100,
  status: 'running',
  conversationId: null,
  runs: [{ conversationId: null, startedAt: 100, endedAt: null, status: 'running', toolTrace: [] }],
  ...over,
})

describe('newTask：起一条 running + 一次未挂会话的 run', () => {
  it('目标按码点截断；会话 id 先留空，等 ai_chat 返回再回填', () => {
    const t = newTask('x'.repeat(TASK_GOAL_MAX + 50), 't9', 7)
    expect(Array.from(t.goal)).toHaveLength(TASK_GOAL_MAX)
    expect(t.status).toBe('running')
    expect(t.conversationId).toBeNull()
    expect(t.runs).toEqual([
      { conversationId: null, startedAt: 7, endedAt: null, status: 'running', toolTrace: [] },
    ])
  })

  it('cutGoal 去首尾空白（目标就是用户那句话，不存两头的空气）', () => {
    expect(cutGoal('  你好  ')).toBe('你好')
  })
})

describe('parseTasksDoc：坏档逐条丢弃', () => {
  it('空 / 坏 JSON / tasks 不是数组 → 空清单（不整份报废，也不报错）', () => {
    expect(parseTasksDoc(null)).toEqual([])
    expect(parseTasksDoc('')).toEqual([])
    expect(parseTasksDoc('{oops')).toEqual([])
    expect(parseTasksDoc('{"tasks":{}}')).toEqual([])
  })

  it('逐条清洗：缺 id / 缺目标 / 状态不认识 → 丢那一条，其余照留', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      tasks: [
        { ...T({ id: 'ok' }), id: 'ok' },
        { ...T(), id: '' },
        { ...T(), id: 'no-goal', goal: '   ' },
        { ...T(), id: 'bad-status', status: 'weird' },
      ],
    })
    const out = parseTasksDoc(raw)
    expect(out.map((t) => t.id)).toEqual(['ok'])
  })

  it('runs 同样逐条清洗，且最多留 TASK_RUNS_MAX 次', () => {
    const runs = Array.from({ length: TASK_RUNS_MAX + 5 }, (_, i) => ({
      conversationId: `c${i}`,
      startedAt: i,
      endedAt: i + 1,
      status: 'done',
    }))
    const raw = JSON.stringify({
      schemaVersion: 1,
      tasks: [{ ...T(), runs: [...runs, { bogus: true }] }],
    })
    const [t] = parseTasksDoc(raw)
    expect(t.runs).toHaveLength(TASK_RUNS_MAX)
    // 留的是最后 N 次（最近的运行才有用）
    expect(t.runs.at(-1)?.conversationId).toBe(`c${TASK_RUNS_MAX + 4}`)
  })

  it('坏的 run 也是逐条丢：缺 startedAt / 状态不认识 / 不是对象', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      tasks: [
        {
          ...T(),
          runs: [
            { conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done', toolTrace: [] },
            { conversationId: 'c2', endedAt: 2, status: 'done', toolTrace: [] },
            { conversationId: 'c3', startedAt: 1, endedAt: 2, status: 'weird', toolTrace: [] },
            'nope',
            null,
          ],
        },
      ],
    })
    const [t] = parseTasksDoc(raw)
    expect(t.runs.map((r) => r.conversationId)).toEqual(['c1'])
  })

  it('目标不是字符串 / createdAt 缺失 / conversationId 不是字符串 → 按各自规则处理', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      tasks: [
        { ...T(), goal: 42 },
        { ...T({ id: 'no-created' }), createdAt: undefined },
        { ...T({ id: 'conv-not-string' }), conversationId: 7 },
        { ...T({ id: 'conv-empty' }), conversationId: '' },
        'not-a-task',
        42,
      ],
    })
    const out = parseTasksDoc(raw)
    expect(out.map((t) => t.id).sort()).toEqual(['conv-empty', 'conv-not-string'])
    for (const t of out) expect(t.conversationId).toBeNull()
  })

  it('条数上限：超了丢最旧的（按 updatedAt 降序保留）', () => {
    const tasks = Array.from({ length: TASKS_MAX + 3 }, (_, i) => ({ ...T(), id: `t${i}`, updatedAt: i }))
    const out = parseTasksDoc(JSON.stringify({ schemaVersion: 1, tasks }))
    expect(out).toHaveLength(TASKS_MAX)
    expect(out[0]!.updatedAt).toBe(TASKS_MAX + 2)
    expect(out.at(-1)!.updatedAt).toBe(3)
  })

  it('字段类型不对时按各自规则处理：id 非字符串丢掉 / 缺 updatedAt 回落 createdAt / runs 非数组当空', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      tasks: [
        { ...T(), id: 123 },
        { ...T({ id: 'no-updated' }), updatedAt: undefined },
        { ...T({ id: 'runs-not-array' }), runs: 'oops' },
        { ...T({ id: 'bad-owner' }), owner: 7, revision: Number.NaN, externalRunId: '' },
      ],
    })
    const out = parseTasksDoc(raw)
    expect(out.map((t) => t.id).sort()).toEqual(['bad-owner', 'no-updated', 'runs-not-array'])
    const noUpd = out.find((t) => t.id === 'no-updated')!
    expect(noUpd.updatedAt).toBe(noUpd.createdAt)
    expect(out.find((t) => t.id === 'runs-not-array')!.runs).toEqual([])
    const badOwner = out.find((t) => t.id === 'bad-owner')!
    expect(badOwner.owner).toBeUndefined()
    expect(badOwner.revision).toBeUndefined()
    expect(badOwner.externalRunId).toBeUndefined()
  })

  it('节点权威预留字段原样往返（owner / revision / externalRunId）', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      tasks: [{ ...T(), owner: 'node-1', revision: 3, externalRunId: 'r-9' }],
    })
    const [t] = parseTasksDoc(raw)
    expect(t).toMatchObject({ owner: 'node-1', revision: 3, externalRunId: 'r-9' })
    expect(JSON.parse(serializeTasks([t!])).tasks[0]).toMatchObject({ owner: 'node-1', revision: 3, externalRunId: 'r-9' })
  })
})

describe('serialize：排序稳定、schemaVersion 固定', () => {
  it('新在前；同刻按 createdAt 降序；序列化可再解析', () => {
    const a = T({ id: 'a', createdAt: 1, updatedAt: 2 })
    const b = T({ id: 'b', createdAt: 2, updatedAt: 2 })
    const c = T({ id: 'c', createdAt: 9, updatedAt: 1 })
    const doc = JSON.parse(serializeTasks([c, a, b]))
    expect(doc.schemaVersion).toBe(1)
    expect(doc.tasks.map((t: Task) => t.id)).toEqual(['b', 'a', 'c'])
    expect(parseTasksDoc(serializeTasks([c, a, b])).map((t) => t.id)).toEqual(['b', 'a', 'c'])
  })
})

describe('状态机：只认显式事件', () => {
  it('running → done：任务与最近一次 run 一起收尾', () => {
    const out = settleTask([T()], 't1', 'done', 200)
    expect(out[0]).toMatchObject({ status: 'done', updatedAt: 200 })
    expect(out[0]!.runs[0]).toMatchObject({ status: 'done', endedAt: 200 })
  })

  it('重复结算幂等（已终态原样返回，不覆盖第一次的结论）', () => {
    const once = settleTask([T()], 't1', 'done', 200)
    const twice = settleTask(once, 't1', 'failed', 300)
    expect(twice[0]!.status).toBe('done')
    expect(twice[0]!.updatedAt).toBe(200)
  })

  it('只动指定的那条（别的任务一个字节都不动）', () => {
    const other = T({ id: 't2', updatedAt: 50 })
    const out = settleTask([T(), other], 't1', 'cancelled', 200)
    expect(out[1]).toBe(other)
  })

  it('settle：最后一次 run 已经收过尾就不再动它（只结还在 running 的那次）', () => {
    const doneRun: Task = {
      ...T(),
      runs: [{ conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done', toolTrace: [] }],
    }
    const out = settleTask([doneRun], 't1', 'failed', 300)
    expect(out[0]!.status).toBe('failed')
    expect(out[0]!.runs[0]).toMatchObject({ status: 'done', endedAt: 2 })
  })

  it('attachConversation：任务与最近一次未挂会话的 run 一起回填', () => {
    const out = attachConversation([T()], 't1', 'conv-9', 150)
    expect(out[0]!.conversationId).toBe('conv-9')
    expect(out[0]!.runs[0]!.conversationId).toBe('conv-9')
    expect(out[0]!.updatedAt).toBe(150)
  })

  it('attachConversation：更早的 run 不动；最后一次已挂过会话也不改它', () => {
    const multi = T({
      runs: [
        { conversationId: 'old', startedAt: 1, endedAt: 2, status: 'cancelled', toolTrace: [] },
        { conversationId: null, startedAt: 3, endedAt: null, status: 'running', toolTrace: [] },
      ],
    })
    const out = attachConversation([multi], 't1', 'conv-new', 200)
    expect(out[0]!.runs[0]!.conversationId).toBe('old')
    expect(out[0]!.runs[1]!.conversationId).toBe('conv-new')

    const already: Task = {
      ...multi,
      runs: [
        { conversationId: 'old', startedAt: 1, endedAt: 2, status: 'cancelled', toolTrace: [] },
        { conversationId: 'done-conv', startedAt: 3, endedAt: 4, status: 'done', toolTrace: [] },
      ],
    }
    const keep = attachConversation([already], 't1', 'conv-ignored', 300)
    expect(keep[0]!.runs[1]!.conversationId).toBe('done-conv')
    expect(keep[0]!.conversationId).toBe('conv-ignored')

    // 不是目标的那条原样返回（同一个引用：不许偷偷更新别人的时间戳）
    const other = T({ id: 't2', updatedAt: 10 })
    const mixed = attachConversation([T(), other], 't1', 'conv-x', 400)
    expect(mixed[1]).toBe(other)
  })
})

describe('同一条任务再跑一次（1 任务 : N runs）', () => {
  it('startRun：追加一次 run、状态回 running、updatedAt 前推；别的任务不动', () => {
    const done = settleTask([T()], 't1', 'done', 200)
    const out = startRun(done, 't1', 300)
    expect(out[0]).toMatchObject({ status: 'running', updatedAt: 300 })
    expect(out[0]!.runs).toHaveLength(2)
    expect(out[0]!.runs[1]).toMatchObject({ status: 'running', endedAt: null, startedAt: 300 })
    const other = T({ id: 't2', updatedAt: 50 })
    expect(startRun([T(), other], 't1', 300)[1]).toBe(other)
  })

  it('startRun：runs 超过上限时丢最早的（最近 N 次才有用）', () => {
    let tasks: Task[] = [T()]
    for (let i = 0; i < TASK_RUNS_MAX + 3; i++) tasks = startRun(tasks, 't1', 100 + i)
    expect(tasks[0]!.runs).toHaveLength(TASK_RUNS_MAX)
    expect(tasks[0]!.runs.at(-1)!.startedAt).toBe(100 + TASK_RUNS_MAX + 2)
  })
})

describe('normalizeTasks：排序 + 封顶的不变量（页面读的就是这一份）', () => {
  it('按 updatedAt 降序、超过上限截最旧', () => {
    const list = Array.from({ length: TASKS_MAX + 3 }, (_, i) => T({ id: `t${i}`, updatedAt: i }))
    const out = normalizeTasks(list)
    expect(out).toHaveLength(TASKS_MAX)
    expect(out[0]!.updatedAt).toBe(TASKS_MAX + 2)
  })
})

describe('按会话反查 / 删除', () => {
  it('任务的主会话与任一 run 的会话都认', () => {
    const a = T({ id: 'a', conversationId: 'conv-a' })
    const b = T({
      id: 'b',
      conversationId: 'conv-b2',
      runs: [
        { conversationId: 'conv-b1', startedAt: 1, endedAt: 2, status: 'cancelled', toolTrace: [] },
        { conversationId: 'conv-b2', startedAt: 3, endedAt: null, status: 'running', toolTrace: [] },
      ],
    })
    expect(findTaskByConversation([a, b], 'conv-a')?.id).toBe('a')
    expect(findTaskByConversation([a, b], 'conv-b1')?.id).toBe('b')
    expect(findTaskByConversation([a, b], 'nope')).toBeUndefined()
  })

  it('删除只删那一条', () => {
    expect(removeTask([T({ id: 'a' }), T({ id: 'b' })], 'a').map((t) => t.id)).toEqual(['b'])
  })
})

describe('task.current 的只读摘要（A1）', () => {
  it('没有当前任务：如实说，不编', () => {
    expect(taskSummary(undefined)).toBe('这条会话还没有任务（新对话的第一条消息会建一条）')
  })

  it('有任务：目标 / 状态 / 运行次数 / 最近一次状态都在', () => {
    const t = T({
      goal: '整理周报',
      status: 'running',
      runs: [
        { conversationId: 'c1', startedAt: 100, endedAt: 200, status: 'done', toolTrace: [] },
        { conversationId: 'c1', startedAt: 300, endedAt: null, status: 'running', toolTrace: [] },
      ],
    })
    const s = taskSummary(t)
    expect(s).toContain('当前任务：整理周报')
    expect(s).toContain(`状态：${TASK_STATUS_LABEL.running}`)
    expect(s).toContain('最近一次运行：运行中')
    expect(s).toContain('记录 2 次运行')
    // 只读摘要不复制消息正文（任务里本来也只有截断后的 goal）
  })

  it('还没跑过：说还没有运行记录', () => {
    const s = taskSummary(T({ runs: [] }))
    expect(s).toContain('还没有运行记录')
  })

  it('逐字形态：目标 / 状态 / 运行次数一个不多（reviewer I-3）', () => {
    const t = T({
      goal: '整理周报',
      status: 'done',
      runs: [{ conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done', toolTrace: [] }],
    })
    expect(taskSummary(t)).toBe('当前任务：整理周报\n状态：完成；最近一次运行：完成（记录 1 次运行）')
  })

  it('选择器只按 id 找：两条任务时绝不回落到第一条（security review 阻断项）', () => {
    const a = T({ id: 'a', goal: '会话 A 的目标' })
    const b = T({ id: 'b', goal: '会话 B 的目标' })
    expect(pickCurrentTask('b', [a, b])?.goal).toBe('会话 B 的目标')
    expect(pickCurrentTask(null, [a, b])).toBeUndefined()
    expect(pickCurrentTask('gone', [a, b])).toBeUndefined()
  })

  it('目标折成单行：不破坏工具结果的 `- ` 行框', () => {
    const s = taskSummary(T({ goal: '第一行\n第二行\t第三' }))
    expect(s).toContain('当前任务：第一行 第二行 第三')
    expect(s.split('\n')).toHaveLength(2) // 当前任务行 + 状态行
  })
})

/**
 * 工具执行链（C4，2026-12-02）：判据③「执行可追溯」的落地点。
 *
 * 三条主线：
 * 1. **落点**：执行链挂在**最近一次运行**上（工具是在当前这一轮里执行的）；
 * 2. **坏档**：坏条目逐条丢弃，一条坏的不连累好的；
 * 3. **上限**：一次运行 `TRACE_MAX_PER_RUN` 条、整份文档 `TRACE_MAX_TOTAL` 条，**丢最旧的**。
 */

const mkEntry = (id: string, over: Partial<ToolTraceEntry> = {}): ToolTraceEntry => ({
  id,
  name: 'todo_add',
  source: 'builtin',
  risk: 'write',
  approval: 'always',
  decision: 'allowed',
  argsText: '{"text":"买牛奶"}',
  resultText: '已加：买牛奶',
  ok: true,
  error: null,
  startedAt: 1000,
  endedAt: 1042,
  durationMs: 42,
  ...over,
})

describe('执行链：追加（C4）', () => {
  it('落到最近一次运行上；别的任务一个字节都不动', () => {
    const out = appendToolTrace([T(), T({ id: 't2' })], 't1', mkEntry('c1'))
    expect(out[0]!.runs[0]!.toolTrace).toHaveLength(1)
    expect(out[0]!.runs[0]!.toolTrace[0]!.id).toBe('c1')
    expect(out[1]!.runs[0]!.toolTrace).toHaveLength(0)
  })

  it('有多次运行时，落在**最后一次**（工具是在当前这一轮里执行的）', () => {
    const multi = T({
      runs: [
        { conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done', toolTrace: [mkEntry('old')] },
        { conversationId: 'c2', startedAt: 3, endedAt: null, status: 'running', toolTrace: [] },
      ],
    })
    const out = appendToolTrace([multi], 't1', mkEntry('new'))
    expect(out[0]!.runs[0]!.toolTrace.map((e) => e.id)).toEqual(['old'])
    expect(out[0]!.runs[1]!.toolTrace.map((e) => e.id)).toEqual(['new'])
  })

  it('**不动 updatedAt**：执行链是过程记录，不是"有新进展"', () => {
    const out = appendToolTrace([T({ updatedAt: 100 })], 't1', mkEntry('c1'))
    expect(out[0]!.updatedAt).toBe(100)
  })

  it('找不到任务就原样返回（不新建任务、不挂到别人身上）', () => {
    const list = [T({ id: 't1' })]
    const out = appendToolTrace(list, 'nope', mkEntry('c1'))
    expect(out).toEqual(list)
    expect(out[0]!.runs[0]!.toolTrace).toHaveLength(0)
  })
})

describe('执行链：读档（坏条目丢它自己）', () => {
  it('旧档没有 toolTrace 键 → 空链（不整条 run 作废）', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      tasks: [{ ...T(), runs: [{ conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done' }] }],
    })
    const [t] = parseTasksDoc(raw)
    expect(t!.runs[0]!.toolTrace).toEqual([])
  })

  it('坏的 trace 条目逐条丢，好的照留', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      tasks: [
        {
          ...T(),
          runs: [
            {
              conversationId: 'c1',
              startedAt: 1,
              endedAt: 2,
              status: 'done',
              toolTrace: [mkEntry('good'), { id: 'no-name' }, 'nope', null, mkEntry('good2')],
            },
          ],
        },
      ],
    })
    const [t] = parseTasksDoc(raw)
    expect(t!.runs[0]!.toolTrace.map((e) => e.id)).toEqual(['good', 'good2'])
  })

  it('一次运行的条数上限：超了留最近的', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      tasks: [
        {
          ...T(),
          runs: [
            {
              conversationId: 'c1',
              startedAt: 1,
              endedAt: 2,
              status: 'done',
              toolTrace: Array.from({ length: TRACE_MAX_PER_RUN + 5 }, (_, i) => mkEntry(`s${i}`)),
            },
          ],
        },
      ],
    })
    const [t] = parseTasksDoc(raw)
    expect(t!.runs[0]!.toolTrace).toHaveLength(TRACE_MAX_PER_RUN)
    expect(t!.runs[0]!.toolTrace.at(-1)!.id).toBe(`s${TRACE_MAX_PER_RUN + 4}`)
  })
})

describe('执行链：整份文档的预算（丢最旧的）', () => {
  it('跨任务共算一个预算；超了从最旧的任务开始削', () => {
    const per = 120
    const mk = (id: string, updatedAt: number): Task => ({
      ...T({ id, updatedAt }),
      runs: [
        {
          conversationId: null,
          startedAt: 1,
          endedAt: 2,
          status: 'done',
          toolTrace: Array.from({ length: per }, (_, i) => mkEntry(`${id}-${i}`)),
        },
      ],
    })
    // 新在前：t2 最新、t0 最旧
    const out = normalizeTasks([mk('t2', 300), mk('t1', 200), mk('t0', 100)])
    const total = out.reduce((n, t) => n + t.runs.reduce((m, r) => m + r.toolTrace.length, 0), 0)
    expect(total).toBe(TRACE_MAX_TOTAL)
    // 最旧的那条任务被削到只剩最近的若干条
    const cut = per * 3 - TRACE_MAX_TOTAL
    const t0 = out.find((t) => t.id === 't0')!
    expect(t0.runs[0]!.toolTrace).toHaveLength(per - cut)
    expect(t0.runs[0]!.toolTrace[0]!.id).toBe(`t0-${cut}`)
    // 新的两条一条没少
    expect(out.find((t) => t.id === 't2')!.runs[0]!.toolTrace).toHaveLength(per)
  })

  it('没超预算就不动它（不重建对象）', () => {
    const list = [T()]
    expect(normalizeTasks(list)[0]).toBe(list[0])
  })
})

describe('执行链：序列化往返', () => {
  it('写进去读回来一条不少（链跟着任务同格）', () => {
    const withTrace = appendToolTrace([T()], 't1', mkEntry('c1'))
    const doc = JSON.parse(serializeTasks(withTrace))
    expect(doc.tasks[0].runs[0].toolTrace).toHaveLength(1)
    const back = parseTasksDoc(serializeTasks(withTrace))
    expect(back[0]!.runs[0]!.toolTrace[0]).toMatchObject({ id: 'c1', name: 'todo_add' })
  })
})

/**
 * 任务页的执行链视图（源码守卫）。
 *
 * 任务页是**桌面专属**页面（网页版如实说明"这一页不会有任务"），所以 E2E 跑不到它 ——
 * 仓里没有 `@vue/test-utils` / jsdom，组件层也没有测试设施。于是这一页的判据
 * 只能是**源码守卫**：该出现的标记在、不该出现的执行器不在。
 */
describe('任务页：执行链视图（源码守卫）', () => {
  const PANEL = readFileSync(resolve(__dirname, '../../src/vue/components/TaskPanel.vue'), 'utf8')

  it('逐条渲染：工具名 / 审批结果 / 成败 / 耗时 / 参数摘要', () => {
    for (const mark of ['data-task-trace', 'data-trace-entry', 'data-trace-name', 'data-trace-ok', 'data-trace-decision']) {
      expect(PANEL, `任务页应渲染 ${mark}`).toContain(mark)
    }
    expect(PANEL).toContain('durationMs')
    expect(PANEL).toContain('decisionText')
  })

  it('仍然**只读**：不执行、不发请求、不计时器（与定时页同一条边界）', () => {
    for (const gone of ['invoke(', 'setInterval', 'setTimeout(', 'recordTrace(', 'startRun(']) {
      expect(PANEL, `任务页不该出现 ${gone}`).not.toContain(gone)
    }
  })
})
