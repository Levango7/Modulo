import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ACCEPT_NAME_MAX,
  acceptanceText,
  adoptPlan,
  appendTaskArtifact,
  addTaskCorrection,
  artifactVersion,
  addTaskUsage,
  appendToolTrace,
  appendToolTraceToTask,
  attachConversation,
  canResume,
  cleanAcceptance,
  cutGoal,
  declareTaskAcceptance,
  sameAcceptance,
  findTaskByConversation,
  formatRunTools,
  newTask,
  normalizeTasks,
  parseTasksDoc,
  recordVerification,
  removeTask,
  resumePrompt,
  runDuration,
  runListLabel,
  recordRunRound,
  labelLastRun,
  setRunCheckpoint,
  clearRunCheckpoint,
  checkpointAge,
  checkpointRestoreText,
  inheritExecutedCalls,
  serializeTasks,
  setTaskPlan,
  markSelfCorrected,
  settleStaleTask,
  settleTask,
  startRun,
  updatePlan,
  TASK_GOAL_MAX,
  TASK_ARTIFACTS_MAX,
  TASK_ARTIFACT_TOOL_MAX,
  TASK_CORRECTIONS_MAX,
  TASK_CORRECTION_TEXT_MAX,
  TOOL_TRACE_RESULT_MAX,
  TOOL_TRACE_BODY_MAX,
  TASK_RESUME_MAX,
  TASK_RUN_ROUNDS_MAX,
  TASK_RUN_LABEL_MAX,
  TASK_RUN_CHECKPOINT_MAX,
  TASK_RUN_CHECKPOINT_TEXT_MAX,
  TASK_RUN_CHECKPOINT_RESTORE_MAX,
  TASK_RUNS_MAX,
  TASK_RUN_TOOLS_MAX,
  TASKS_MAX,
  TASK_STATUS_LABEL,
  pickCurrentTask,
  taskSummary,
  toolCallKey,
  toolCallSigKey,
  toolCallLegacySigKey,
  markToolSigExecuted,
  hasExecutedToolCall,
  markToolCallExecuted,
  TASK_RUN_EXECUTED_MAX,
  TASK_RUN_EXECUTED_KEY_MAX,
  type Task,
  type TaskArtifact,
} from '../../src/vue/tasks'
import type { PlanStep } from '../../src/vue/plan'
import { redactTraceError } from '../../src/vue/aiChat'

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
  runs: [{ conversationId: null, startedAt: 100, endedAt: null, status: 'running' }],
  ...over,
})

describe('Loop v2：工具调用幂等键（round:id）', () => {
  it('toolCallKey：round:id；id trim / 截 80 码点；空 id 或坏 round → 空串', () => {
    expect(toolCallKey(2, ' call_1 ')).toBe('2:call_1')
    expect(toolCallKey(2, '')).toBe('')
    expect(toolCallKey(2, '   ')).toBe('')
    expect(toolCallKey(0, 'x')).toBe('')
    expect(toolCallKey(Number.NaN, 'x')).toBe('')
    expect(toolCallKey(2, 'a'.repeat(100))).toBe('2:' + 'a'.repeat(80))
  })

  it('markToolCallExecuted：记到最近一次 run（去重、只增、更新 updatedAt）；找不到 / 空 id → 原引用', () => {
    const a = newTask('x', 't1', 1)
    const b = newTask('y', 't2', 1)
    const l1 = markToolCallExecuted([a, b], 't1', 1, 'call_1', 10)
    expect(l1[1]).toBe(b)
    expect(l1[0]!.runs[0]!.executedCalls).toEqual(['1:call_1'])
    expect(l1[0]!.updatedAt).toBe(10)
    expect(markToolCallExecuted(l1, 't1', 1, 'call_1', 11)).toBe(l1)
    const l2 = markToolCallExecuted(l1, 't1', 2, 'call_1', 12)
    expect(l2[0]!.runs[0]!.executedCalls).toEqual(['1:call_1', '2:call_1'])
    expect(markToolCallExecuted(l2, 'nope', 1, 'x', 13)).toBe(l2)
    expect(markToolCallExecuted(l2, 't1', 0, 'x', 13)).toBe(l2)
    const noRuns: Task = { ...T(), runs: [] }
    const n1 = [noRuns]
    expect(markToolCallExecuted(n1, 't1', 1, 'x', 13)).toBe(n1)
    const two = startRun(l1, 't1', 5)
    const m2 = markToolCallExecuted(two, 't1', 1, 'call_2', 14)
    expect(m2[0]!.runs[0]!.executedCalls).toEqual(['1:call_1'])
    expect(m2[0]!.runs[1]!.executedCalls).toEqual(['1:call_2'])
  })

  it('环形上限：超过 TASK_RUN_EXECUTED_MAX 条只留最近', () => {
    let list: readonly Task[] = [newTask('x', 't1', 1)]
    for (let i = 0; i < TASK_RUN_EXECUTED_MAX + 2; i++) {
      list = markToolCallExecuted(list, 't1', 1, `c${i}`, i)
    }
    const keys = list[0]!.runs[0]!.executedCalls!
    expect(keys).toHaveLength(TASK_RUN_EXECUTED_MAX)
    expect(keys[0]).toBe('1:c2')
    expect(keys.at(-1)).toBe(`1:c${TASK_RUN_EXECUTED_MAX + 1}`)
  })

  it('hasExecutedToolCall：只有最近一次 run 命中才 true；空 key / 无任务 / 无 run → false', () => {
    const l1 = markToolCallExecuted([newTask('x', 't1', 1)], 't1', 2, 'call_1', 3)
    const t = l1[0]!
    expect(hasExecutedToolCall(t, 2, 'call_1')).toBe(true)
    expect(hasExecutedToolCall(t, 2, 'other')).toBe(false)
    expect(hasExecutedToolCall(t, 3, 'call_1')).toBe(false)
    expect(hasExecutedToolCall(t, 2, '')).toBe(false)
    expect(hasExecutedToolCall(undefined, 2, 'call_1')).toBe(false)
    const noRuns: Task = { ...T(), runs: [] }
    expect(hasExecutedToolCall(noRuns, 2, 'call_1')).toBe(false)
    const two = startRun(l1, 't1', 5)
    expect(hasExecutedToolCall(two[0]!, 2, 'call_1')).toBe(false)
  })

  it('读档清洗：executedCalls 非字符串 / 空 / 超长丢弃、trim 去重、只留最近 120', () => {
    const base = newTask('x', 't1', 1)
    const doc = JSON.parse(serializeTasks([base]))
    doc.tasks[0].runs[0].executedCalls = [
      1,
      '',
      '   ',
      'x'.repeat(TASK_RUN_EXECUTED_KEY_MAX + 1),
      ' 1:call_1 ',
      '1:call_1',
      '1:other',
    ]
    const t = parseTasksDoc(JSON.stringify(doc))[0]!
    expect(t.runs[0]!.executedCalls).toEqual(['1:call_1', '1:other'])
    doc.tasks[0].runs[0].executedCalls = 'nope'
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.executedCalls).toBeUndefined()
    doc.tasks[0].runs[0].executedCalls = Array.from(
      { length: TASK_RUN_EXECUTED_MAX + 3 },
      (_, i) => `1:c${i}`,
    )
    const kept = parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.executedCalls!
    expect(kept).toHaveLength(TASK_RUN_EXECUTED_MAX)
    expect(kept[0]).toBe('1:c3')
  })
})

describe('Loop v2：run.rounds 落账（最后一次请求的轮次号）', () => {
  it('recordRunRound：记到最近一次 run、只增不减；其它任务原引用不变', () => {
    const a = newTask('整理', 't1', 1000)
    const b = newTask('别的', 't2', 1000)
    const one = recordRunRound([a, b], 't1', 1, 1010)
    expect(one[1]).toBe(b)
    expect(one[0]!.runs[0]!.rounds).toBe(1)
    const two = recordRunRound(one, 't1', 2, 1011)
    expect(two[0]!.runs[0]!.rounds).toBe(2)
    expect(two[0]!.updatedAt).toBe(1011)
    expect(recordRunRound(two, 't1', 1, 1012)).toBe(two)
    expect(recordRunRound(two, 't1', 2, 1012)).toBe(two)
  })

  it('recordRunRound：非法轮次 / 找不到任务 / 没有 run → 原引用；多 run 只改最近一次', () => {
    const list = [newTask('x', 't1', 1)]
    expect(recordRunRound(list, 't1', Number.NaN, 2)).toBe(list)
    expect(recordRunRound(list, 't1', 0, 2)).toBe(list)
    expect(recordRunRound(list, 'nope', 3, 2)).toBe(list)
    const noRuns: Task = { ...T(), runs: [] }
    const withNoRuns = [noRuns]
    expect(recordRunRound(withNoRuns, 't1', 3, 2)).toBe(withNoRuns)
    const two = startRun(list, 't1', 3)
    const after = recordRunRound(two, 't1', 2, 4)
    expect(after[0]!.runs[0]!.rounds).toBeUndefined()
    expect(after[0]!.runs[1]!.rounds).toBe(2)
  })

  it('读档清洗：rounds 只收 ≥1 的数并向下取整；坏值丢字段不丢 run；钳到上限', () => {
    const base = newTask('x', 't1', 1)
    const doc = JSON.parse(serializeTasks([base]))
    doc.tasks[0].runs[0].rounds = 3.9
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.rounds).toBe(3)
    doc.tasks[0].runs[0].rounds = 0
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.rounds).toBeUndefined()
    doc.tasks[0].runs[0].rounds = '3'
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.rounds).toBeUndefined()
    doc.tasks[0].runs[0].rounds = TASK_RUN_ROUNDS_MAX + 5
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.rounds).toBe(TASK_RUN_ROUNDS_MAX)
  })
})

describe('newTask：起一条 running + 一次未挂会话的 run', () => {
  it('目标按码点截断；会话 id 先留空，等 ai_chat 返回再回填', () => {
    const t = newTask('x'.repeat(TASK_GOAL_MAX + 50), 't9', 7)
    expect(Array.from(t.goal)).toHaveLength(TASK_GOAL_MAX)
    expect(t.status).toBe('running')
    expect(t.conversationId).toBeNull()
    expect(t.runs).toEqual([{ conversationId: null, startedAt: 7, endedAt: null, status: 'running' }])
  })

  it('cutGoal 去首尾空白（目标就是用户那句话，不存两头的空气）', () => {
    expect(cutGoal('  你好  ')).toBe('你好')
  })

  it('F-19：验收条件随任务序列化往返；旧任务没有字段就不启用', () => {
    const accept = { kind: 'tool', tool: 'todo_add' } as const
    const t = newTask('加一条待办', 't-accept', 7, accept)
    expect(t.accept).toEqual(accept)
    expect(acceptanceText(t.accept!)).toBe('成功调用「todo_add」')
    const [loaded] = parseTasksDoc(serializeTasks([t]))
    expect(loaded.accept).toEqual(accept)
    expect(newTask('纯聊天', 't-chat', 7).accept).toBeUndefined()
  })

  it('F-19：盘上坏验收条件丢成 undefined；合法三种保留并trim', () => {
    expect(cleanAcceptance(null)).toBeUndefined()
    expect(cleanAcceptance({ kind: 'unknown' })).toBeUndefined()
    expect(cleanAcceptance({ kind: 'unknown', tool: 'x' })).toBeUndefined()
    expect(cleanAcceptance({ kind: 'tool', tool: '' })).toBeUndefined()
    expect(cleanAcceptance({ kind: 'tool', artifact: 'todo.add' })).toBeUndefined()
    expect(cleanAcceptance({ kind: 'artifact', tool: 'todo_add' })).toBeUndefined()
    expect(cleanAcceptance({ kind: 'tool', tool: 'todo_add\n伪造' })).toBeUndefined()
    expect(cleanAcceptance({ kind: 'tool', tool: 'todo\u202e_add' })).toBeUndefined()
    expect(cleanAcceptance({ kind: 'artifact', artifact: 'x'.repeat(ACCEPT_NAME_MAX + 1) })).toBeUndefined()
    expect(cleanAcceptance({ kind: 'any_tool' })).toEqual({ kind: 'any_tool' })
    expect(cleanAcceptance({ kind: 'tool', tool: '  todo_add  ' })).toEqual({ kind: 'tool', tool: 'todo_add' })
    expect(cleanAcceptance({ kind: 'artifact', artifact: ' todo.add ' })).toEqual({
      kind: 'artifact',
      artifact: 'todo.add',
    })
    expect(acceptanceText({ kind: 'any_tool' })).toContain('至少一次')
    expect(acceptanceText({ kind: 'artifact', artifact: 'todo.add' })).toContain('todo.add')
    expect(sameAcceptance({ kind: 'any_tool' }, { kind: 'any_tool' })).toBe(true)
    expect(sameAcceptance({ kind: 'tool', tool: 'todo_add' }, { kind: 'tool', tool: 'todo_add' })).toBe(true)
    expect(sameAcceptance({ kind: 'tool', tool: 'todo_add' }, { kind: 'any_tool' })).toBe(false)
    expect(sameAcceptance({ kind: 'artifact', artifact: 'todo.add' }, { kind: 'artifact', artifact: 'todo.add' })).toBe(true)
    expect(sameAcceptance({ kind: 'artifact', artifact: 'todo.add' }, { kind: 'artifact', artifact: 'memory.add' })).toBe(
      false,
    )
    expect(sameAcceptance(undefined, { kind: 'any_tool' })).toBe(false)
  })

  it('F-19：复用任务只补空位，已有验收条件绝不覆盖；startRun 的同秒重开坐标必须单调', () => {
    const list = [T(), T({ id: 't2', accept: { kind: 'tool', tool: 'todo_add' } })]
    const filled = declareTaskAcceptance(list, 't1', { kind: 'any_tool' }, 200)
    expect(filled[0]!.accept).toEqual({ kind: 'any_tool' })
    expect(filled[0]!.updatedAt).toBe(200)
    expect(declareTaskAcceptance(filled, 't2', { kind: 'any_tool' }, 200)).toBe(filled)
    expect(declareTaskAcceptance(filled, 'nope', { kind: 'any_tool' }, 200)).toBe(filled)
    expect(declareTaskAcceptance(filled, '', { kind: 'any_tool' }, 200)).toBe(filled)
    expect(declareTaskAcceptance(filled, 't1', { kind: 'tool', tool: 'x'.repeat(ACCEPT_NAME_MAX + 1) }, 200)).toBe(filled)

    const first = startRun([T()], 't1', 100) // 原 run 也是 100：同秒不能撞键
    expect(first[0]!.runs.map((r) => r.startedAt)).toEqual([100, 101])
    const second = startRun(first, 't1', 101)
    expect(second[0]!.runs.map((r) => r.startedAt)).toEqual([100, 101, 102])
    const noRuns = startRun([T({ runs: [] })], 't1', 100)
    expect(noRuns[0]!.runs[0]!.startedAt).toBe(100)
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
            { conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done' },
            { conversationId: 'c2', endedAt: 2, status: 'done' },
            { conversationId: 'c3', startedAt: 1, endedAt: 2, status: 'weird' },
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

  it('F-19：okTools 读档逐项清洗（非字符串/空/超长/非法名丢弃、去重）', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      tasks: [
        {
          ...T(),
          runs: [
            {
              conversationId: 'c1',
              startedAt: 1,
              endedAt: null,
              status: 'running',
              okTools: ['todo_add', 'todo_add', '', 'bad name', 'x'.repeat(65), 42, 'todo_done'],
            },
          ],
        },
      ],
    })
    const [t] = parseTasksDoc(raw)
    expect(t.runs[0]!.okTools).toEqual(['todo_add', 'todo_done'])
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
      runs: [{ conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done' }],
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

  it('recordVerification：只写核验结果，不改 status；读档往返保留', () => {
    const out = recordVerification([T()], 't1', false, '本次 2 次工具调用全部失败或被拒绝', 210)
    expect(out[0]!.status, '状态由 settleTask 定，核验不替它下结论').toBe('running')
    expect(out[0]!.verification).toEqual({
      ok: false,
      reason: '本次 2 次工具调用全部失败或被拒绝',
      at: 210,
    })
    const back = parseTasksDoc(serializeTasks(out))[0]!
    expect(back.verification).toEqual(out[0]!.verification)
  })

  it('recordVerification：只动指定任务，ok 通过不保留理由', () => {
    const other = T({ id: 't2' })
    const out = recordVerification([T(), other], 't1', true, '不该留下', 210)
    expect(out[0]!.verification).toEqual({ ok: true, reason: null, at: 210 })
    expect(out[1]).toBe(other)
  })

  it('读档：核验坏档（缺 at / 坏 ok / 非字符串 / 空理由）逐条丢弃或收敛', () => {
    const doc = JSON.stringify({
      schemaVersion: 1,
      tasks: [
        { ...T({ id: 'no-at' }), verification: { ok: false, reason: 'x' } },
        { ...T({ id: 'bad-ok' }), verification: { ok: 'yes', reason: 'x', at: 1 } },
        { ...T({ id: 'num-reason' }), verification: { ok: false, reason: 42, at: 1 } },
        { ...T({ id: 'blank-reason' }), verification: { ok: false, reason: '   ', at: 1 } },
        { ...T({ id: 'not-rec' }), verification: 'nope' },
        { ...T({ id: 'good' }), verification: { ok: false, reason: '计划未完成', at: 1 } },
      ],
    })
    const parsed = parseTasksDoc(doc)
    const get = (id: string) => parsed.find((t) => t.id === id)
    expect(get('no-at')?.verification).toBeUndefined()
    expect(get('bad-ok')?.verification).toBeUndefined()
    expect(get('num-reason')?.verification).toEqual({ ok: false, reason: null, at: 1 })
    expect(get('blank-reason')?.verification).toEqual({ ok: false, reason: null, at: 1 })
    expect(get('not-rec')?.verification).toBeUndefined()
    expect(get('good')?.verification?.reason).toBe('计划未完成')
  })

  it('resumePrompt：长目标先让核验理由活下来（只截目标，不截理由）', () => {
    const long: Task = T({
      goal: '目'.repeat(200),
      plan: Array.from({ length: 12 }, (_, i) => ({
        id: `s${i + 1}`,
        title: `步骤 ${i + 1}：把这一件事做完`,
        status: 'todo' as const,
      })),
    })
    const verified = recordVerification([long], 't1', false, '核'.repeat(120), 210)[0]!
    const prompt = resumePrompt(verified)
    expect(prompt).toContain('上次核验未通过')
    expect(Array.from(prompt).length).toBeLessThanOrEqual(TASK_RESUME_MAX)
  })

  it('resumePrompt：理由本身超长时先截 suffix，整体仍封顶', () => {
    const t = T({
      goal: '目标',
      verification: { ok: false, reason: '理'.repeat(400), at: 1 },
    })
    const prompt = resumePrompt(t)
    expect(Array.from(prompt).length).toBeLessThanOrEqual(TASK_RESUME_MAX)
    expect(prompt).toContain('上次核验未通过')
  })

  it('startRun：重新跑一次时清掉上一次核验（旧结论不能挂在新运行上）', () => {
    const verified = recordVerification([T()], 't1', false, '计划未完成', 210)
    const next = startRun(verified, 't1', 300)
    expect(next[0]!.status).toBe('running')
    expect(next[0]!.verification).toBeUndefined()
  })

  it('resumePrompt：核验未通过的理由进「继续任务」草稿（自动重试之前先让人决定）', () => {
    const t = recordVerification([T()], 't1', false, '计划还有 1 步未完成', 210)[0]!
    expect(resumePrompt(t)).toContain('上次核验未通过：计划还有 1 步未完成')
  })

  it('attachConversation：更早的 run 不动；最后一次已挂过会话也不改它', () => {
    const multi = T({
      runs: [
        { conversationId: 'old', startedAt: 1, endedAt: 2, status: 'cancelled' },
        { conversationId: null, startedAt: 3, endedAt: null, status: 'running' },
      ],
    })
    const out = attachConversation([multi], 't1', 'conv-new', 200)
    expect(out[0]!.runs[0]!.conversationId).toBe('old')
    expect(out[0]!.runs[1]!.conversationId).toBe('conv-new')

    const already: Task = {
      ...multi,
      runs: [
        { conversationId: 'old', startedAt: 1, endedAt: 2, status: 'cancelled' },
        { conversationId: 'done-conv', startedAt: 3, endedAt: 4, status: 'done' },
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
    // 同秒重开按 1 秒借位（运行坐标必须在本任务内严格单调），最后一条比传入的 at 大 1
    expect(tasks[0]!.runs.at(-1)!.startedAt).toBe(100 + TASK_RUNS_MAX + 3)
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
        { conversationId: 'conv-b1', startedAt: 1, endedAt: 2, status: 'cancelled' },
        { conversationId: 'conv-b2', startedAt: 3, endedAt: null, status: 'running' },
      ],
    })
    expect(findTaskByConversation([a, b], 'conv-a')?.id).toBe('a')
    expect(findTaskByConversation([a, b], 'conv-b1')?.id).toBe('b')
    expect(findTaskByConversation([a, b], 'nope')).toBeUndefined()
  })

  it('删除只删那一条', () => {
    expect(removeTask([T({ id: 'a' }), T({ id: 'b' })], 'a').map((t) => t.id)).toEqual(['b'])
  })

  it('C9 startRun 可覆盖新 run 的会话 id：null = 旧会话已删，省略 = 沿用', () => {
    const t = T({ conversationId: 'conv-dead' })
    const cleared = startRun([t], 't1', 9, null)[0]!
    expect(cleared.runs.at(-1)!.conversationId).toBeNull()
    const kept = startRun([t], 't1', 9)[0]!
    expect(kept.runs.at(-1)!.conversationId).toBe('conv-dead')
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
        { conversationId: 'c1', startedAt: 100, endedAt: 200, status: 'done' },
        { conversationId: 'c1', startedAt: 300, endedAt: null, status: 'running' },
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
      runs: [{ conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done' }],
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

describe('C4：工具轨迹（toolTrace）', () => {
  const run = (conv: string) => ({ conversationId: conv, startedAt: 1, endedAt: null, status: 'running' as const })

  it('追加到「当前会话最近一次运行」，别的任务原引用不变', () => {
    const a = T({ id: 'a', conversationId: 'c1', runs: [run('c1')], updatedAt: 1 })
    const b = T({ id: 'b', conversationId: 'c2', runs: [run('c2')], updatedAt: 1 })
    const next = appendToolTrace([a, b], 'c1', { name: 'todo_add', argsHint: 'text: 买牛奶', ok: true, ms: 12 }, 99)
    expect(next[0]!.runs[0]!.tools).toEqual([{ name: 'todo_add', argsHint: 'text: 买牛奶', ok: true, ms: 12 }])
    expect(next[0]!.updatedAt).toBe(99)
    expect(next[1]).toBe(b)
  })

  it('找不到任务 / 会话 ⇒ 原样返回同一引用（调用方据此不落盘）', () => {
    const a = T({ conversationId: 'c1', runs: [run('c1')] })
    const list = [a]
    for (const conv of ['nope', '']) {
      expect(appendToolTrace(list, conv, { name: 'x', argsHint: '', ok: true, ms: 1 }, 2)).toBe(list)
    }
  })

  it('上限：只保留最近 TASK_RUN_TOOLS_MAX 条', () => {
    let list: readonly Task[] = [T({ conversationId: 'c1', runs: [run('c1')] })]
    for (let i = 0; i < TASK_RUN_TOOLS_MAX + 5; i++) {
      list = appendToolTrace(list, 'c1', { name: `t${i}`, argsHint: '', ok: true, ms: i }, i)
    }
    const tools = list[0]!.runs[0]!.tools ?? []
    expect(tools).toHaveLength(TASK_RUN_TOOLS_MAX)
    expect(tools[0]!.name).toBe('t5')
    expect(tools.at(-1)!.name).toBe(`t${TASK_RUN_TOOLS_MAX + 4}`)
  })

  it('F-19：成功工具名另有滚动汇总，被轨迹环挤出后仍能替验收作证', () => {
    let list: readonly Task[] = [T({ conversationId: 'c1', runs: [run('c1')] })]
    list = appendToolTrace(list, 'c1', { name: 'todo_add', argsHint: '', ok: true, ms: 1 }, 1)
    for (let i = 0; i < TASK_RUN_TOOLS_MAX; i++) {
      list = appendToolTrace(list, 'c1', { name: `fail${i}`, argsHint: '', ok: false, ms: 1 }, i + 2)
    }
    const one = list[0]!.runs[0]!
    expect(one.tools).toHaveLength(TASK_RUN_TOOLS_MAX)
    expect(one.tools?.some((t) => t.ok)).toBe(false) // 成功轨迹已被挤出
    expect(one.okTools).toEqual(['todo_add']) // 汇总还记着
    const unsafe = appendToolTrace(list, 'c1', { name: 'bad name', argsHint: '', ok: true, ms: 1 }, 99)
    expect(unsafe[0]!.runs[0]!.okTools).toEqual(['todo_add']) // 不安全名字不进汇总（与读档同一口径）
  })

  it('读档：坏轨迹逐条丢弃、旧档没有 tools 字段照常读', () => {
    const raw = JSON.stringify({
      tasks: [
        {
          id: 'a',
          goal: '目标',
          createdAt: 1,
          updatedAt: 1,
          status: 'running',
          conversationId: 'c1',
          runs: [
            {
              conversationId: 'c1',
              startedAt: 1,
              endedAt: null,
              status: 'running',
              tools: [
                { name: 'todo_add', argsHint: 'text: x', ok: true, ms: 3 },
                { name: '', argsHint: '', ok: true, ms: 1 },
                { name: 'bad', ok: 'yes', ms: 1 },
                { name: 'bad2', ok: true, ms: -1 },
                { name: 5, ok: true, ms: 1 },
                null,
                'x',
                { nope: 1 },
              ],
            },
            { conversationId: null, startedAt: 2, endedAt: null, status: 'running' },
          ],
        },
      ],
    })
    const t = parseTasksDoc(raw)[0]!
    expect(t.runs[0]!.tools).toEqual([{ name: 'todo_add', argsHint: 'text: x', ok: true, ms: 3 }])
    expect('tools' in t.runs[1]!).toBe(false)
  })

  it('会话对应的是较早一次 run（最近一次属于别的会话）：追加到匹配的那次', () => {
    const t = T({
      conversationId: 'c1',
      runs: [
        { conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done' },
        { conversationId: 'c2', startedAt: 3, endedAt: null, status: 'running' },
      ],
    })
    const next = appendToolTrace([t], 'c1', { name: 'x', argsHint: '', ok: true, ms: 1 }, 9)
    expect(next[0]!.runs[0]!.tools).toHaveLength(1)
    expect('tools' in next[0]!.runs[1]!).toBe(false)
  })

  it('坏轨迹（缺 ok）原样返回；缺 argsHint 记空串；超长名 / 摘要截断', () => {
    const t = T({ conversationId: 'c1', runs: [run('c1')] })
    const list = [t]
    expect(
      appendToolTrace(list, 'c1', { name: 'x', ok: 'yes' } as unknown as Parameters<typeof appendToolTrace>[2], 1),
    ).toBe(list)
    const next = appendToolTrace(
      list,
      'c1',
      { name: 'n'.repeat(100), argsHint: 'h'.repeat(200), ok: true, ms: 1 } as unknown as Parameters<
        typeof appendToolTrace
      >[2],
      2,
    ) as readonly Task[]
    const trace = next[0]!.runs[0]!.tools![0]!
    expect(trace.argsHint.length).toBe(80)
    expect(trace.name.length).toBe(64)
  })

  it('按 task id 记：会话还没挂上时也不丢（done 先于 ai_chat 响应的时序）', () => {
    const t = T({ id: 'a', conversationId: null, runs: [run('')], updatedAt: 1 })
    const other = T({ id: 'b', conversationId: 'c2', runs: [run('c2')] })
    const next = appendToolTraceToTask([t, other], 'a', { name: 'todo_add', argsHint: 'text: x', ok: true, ms: 5 }, 7)
    expect(next[0]!.runs[0]!.tools).toEqual([{ name: 'todo_add', argsHint: 'text: x', ok: true, ms: 5 }])
    expect(next[0]!.updatedAt).toBe(7)
    expect(next[1]).toBe(other)
    const list = [t]
    expect(
      appendToolTraceToTask(
        list,
        'a',
        { name: 'x', ok: 'yes' } as unknown as Parameters<typeof appendToolTraceToTask>[2],
        1,
      ),
    ).toBe(list)
    expect(appendToolTraceToTask(list, 'nope', { name: 'x', argsHint: '', ok: true, ms: 1 }, 1)).toBe(list)
    expect(appendToolTraceToTask(list, '', { name: 'x', argsHint: '', ok: true, ms: 1 }, 1)).toBe(list)
    const noRuns = [T({ id: 'b', runs: [] })]
    expect(appendToolTraceToTask(noRuns, 'b', { name: 'x', argsHint: '', ok: true, ms: 1 }, 1)).toBe(noRuns)
    const twice = appendToolTraceToTask(next, 'a', { name: 'todo_done', argsHint: '', ok: true, ms: 2 }, 8)
    expect(twice[0]!.runs[0]!.tools).toHaveLength(2)
    const multi = T({ id: 'm', runs: [run('c1'), run('c2')] })
    const mnext = appendToolTraceToTask([multi], 'm', { name: 'x', argsHint: '', ok: true, ms: 1 }, 4)
    expect('tools' in mnext[0]!.runs[0]!).toBe(false)
    expect(mnext[0]!.runs[1]!.tools).toHaveLength(1)
  })

  it('结果正文不会随轨迹落账；失败原因（C4.1）留摘要', () => {
    const t = T({ conversationId: 'c1', runs: [run('c1')] })
    const next = appendToolTrace(
      [t],
      'c1',
      { name: 'todo_add', argsHint: 'text: x', ok: true, ms: 3, result: '秘密正文', error: 'stack' } as unknown as Parameters<
        typeof appendToolTrace
      >[2],
      2,
    )
    // `result`（结果正文）仍然不落账；`error` 是 C4.1 的失败原因摘要，会留下
    expect(next[0]!.runs[0]!.tools).toEqual([{ name: 'todo_add', argsHint: 'text: x', ok: true, ms: 3, error: 'stack' }])
  })

  it('读档：超长名 / 摘要先截断，保存到盘上的仍是 64 / 80，且扫描只覆盖尾部窗口', () => {
    const huge = {
      name: 'n'.repeat(10_000),
      argsHint: 'h'.repeat(10_000),
      ok: true,
      ms: 1,
    }
    const make = (tools: unknown[]) => JSON.stringify({
      tasks: [
        {
          id: 'a',
          goal: '目标',
          createdAt: 1,
          updatedAt: 1,
          status: 'running',
          conversationId: 'c1',
          runs: [{ conversationId: 'c1', startedAt: 1, endedAt: null, status: 'running', tools }],
        },
      ],
    })
    const one = parseTasksDoc(make([huge]))[0]!
    expect(one.runs[0]!.tools![0]!.name.length).toBe(64)
    expect(one.runs[0]!.tools![0]!.argsHint.length).toBe(80)

    // 250 条里只有首尾两条合法：只扫最后 200 条 ⇒ 首条被窗口丢、尾条保留
    const tools = Array.from({ length: 250 }, (_, i) =>
      i === 0 ? { name: 'first', ok: true, ms: 1 } : i === 249 ? { name: 'last', ok: true, ms: 1 } : { bad: i },
    )
    const names = (parseTasksDoc(make(tools))[0]!.runs[0]!.tools ?? []).map((x) => x.name)
    expect(names).toEqual(['last'])
  })

  it('读档：25 条合法轨迹只保留最近 20 条（不是最早 20 条）', () => {
    const tools = Array.from({ length: 25 }, (_, i) => ({ name: `t${i}`, ok: true, ms: i }))
    const raw = JSON.stringify({
      tasks: [
        {
          id: 'a',
          goal: '目标',
          createdAt: 1,
          updatedAt: 1,
          status: 'running',
          conversationId: 'c1',
          runs: [{ conversationId: 'c1', startedAt: 1, endedAt: null, status: 'running', tools }],
        },
      ],
    })
    const stored = parseTasksDoc(raw)[0]!.runs[0]!.tools ?? []
    expect(stored).toHaveLength(TASK_RUN_TOOLS_MAX)
    expect(stored[0]!.name).toBe('t5')
    expect(stored.at(-1)!.name).toBe('t24')
  })
})

describe('C5：任务计划（plan）', () => {
  it('setTaskPlan：替换计划、按顺序生成 id、更新 updatedAt；别的任务原引用', () => {
    const a = T({ id: 'a', updatedAt: 1 })
    const b = T({ id: 'b' })
    const next = setTaskPlan([a, b], 'a', [{ title: '读工作区', status: 'doing' }, { title: '写结论' }], 9)
    expect(next[0]!.plan).toEqual([
      { id: 's1', title: '读工作区', status: 'doing' },
      { id: 's2', title: '写结论', status: 'todo' },
    ])
    expect(next[0]!.updatedAt).toBe(9)
    expect(next[1]).toBe(b)
    const cut = setTaskPlan([a], 'a', [{ title: '长'.repeat(130) }], 10)
    expect(Array.from(cut[0]!.plan![0]!.title)).toHaveLength(120)
  })

  it('找不到任务 / 空计划 ⇒ 原样返回同一引用', () => {
    const list = [T({ id: 'a' })]
    expect(setTaskPlan(list, 'nope', [{ title: 'x' }], 1)).toBe(list)
    expect(setTaskPlan(list, '', [{ title: 'x' }], 1)).toBe(list)
    expect(setTaskPlan(list, 'a', [], 1)).toBe(list)
    expect(setTaskPlan(list, 'a', [{ title: '   ' }], 1)).toBe(list)
  })

  it('读档：坏步骤丢弃、状态缺省 todo、旧档没有 plan 字段照常读', () => {
    const raw = JSON.stringify({
      tasks: [
        {
          id: 'a',
          goal: '目标',
          createdAt: 1,
          updatedAt: 1,
          status: 'running',
          conversationId: null,
          runs: [],
          plan: [
            { title: '甲', status: 'done' },
            { title: ' ', status: 'x' },
            'bad',
            { title: 5 },
            { title: '长'.repeat(130) },
            { title: '乙' },
            { title: '甲', status: 'doing' },
          ],
        },
        {
          id: 'b',
          goal: '目标',
          createdAt: 1,
          updatedAt: 1,
          status: 'running',
          conversationId: null,
          runs: [],
        },
      ],
    })
    const [a, b] = parseTasksDoc(raw)
    expect(a!.plan).toEqual([
      { id: 's1', title: '甲', status: 'done' },
      { id: 's2', title: '长'.repeat(120), status: 'todo' },
      { id: 's3', title: '乙', status: 'todo' },
    ])
    expect(b!.plan).toBeUndefined()
  })

  it('taskSummary：有计划时多一行进度（不影响无计划任务的旧文案）', () => {
    const withPlan = T({
      plan: [
        { id: 's1', title: '读', status: 'done' },
        { id: 's2', title: '写', status: 'doing' },
      ],
    })
    expect(taskSummary(withPlan)).toContain('计划：2 步（1 完成 / 1 进行中）')
    expect(taskSummary(T({ plan: [] })).split('\n')).toHaveLength(2)
  })
})

describe('C6：运行耗时（runDuration）', () => {
  const run = (startedAt: number, endedAt: number | null, status: Task['runs'][number]['status']) => ({
    conversationId: null,
    startedAt,
    endedAt,
    status,
  })

  it('未结束：running 说进行中，其它状态如实说未记录结束', () => {
    expect(runDuration(run(1, null, 'running'))).toBe('进行中')
    expect(runDuration(run(1, null, 'done'))).toBe('未记录结束')
  })

  it('秒 / 分展示；时钟倒挂按 0 秒', () => {
    expect(runDuration(run(10, 10, 'done'))).toBe('0 秒')
    expect(runDuration(run(10, 69, 'done'))).toBe('59 秒')
    expect(runDuration(run(10, 70, 'done'))).toBe('1 分')
    expect(runDuration(run(10, 385, 'done'))).toBe('6 分 15 秒')
    expect(runDuration(run(100, 50, 'done'))).toBe('0 秒')
  })

  it('formatRunTools：空轨传说「没有工具记录」、✓/✗ 标记、到上限说「仅显示最近 20 步」', () => {
    expect(formatRunTools(undefined)).toBe('没有工具记录')
    expect(formatRunTools([])).toBe('没有工具记录')
    expect(
      formatRunTools([
        { name: 'todo_add', argsHint: '', ok: true, ms: 1 },
        { name: 'memory_add', argsHint: '', ok: false, ms: 2 },
      ]),
    ).toBe('✓ todo_add · ✗ memory_add')
    const full = Array.from({ length: TASK_RUN_TOOLS_MAX }, (_, i) => ({
      name: `t${i}`,
      argsHint: '',
      ok: true,
      ms: i,
    }))
    expect(formatRunTools(full)).toContain(`仅显示最近 ${TASK_RUN_TOOLS_MAX} 步`)
    expect(runListLabel(2)).toBe('运行 2 次')
    expect(runListLabel(TASK_RUNS_MAX)).toBe(`最近 ${TASK_RUNS_MAX} 次运行`)
  })

  it('settleStaleTask：只收运行中的最后一次；非 running 的 run 原样；owner 任务不替节点下结论', () => {
    const doneRun = { conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done' as const }
    const t = T({ id: 'a', status: 'running', runs: [doneRun] })
    const next = settleStaleTask([t], 'a', 9)
    expect(next[0]!.status).toBe('cancelled')
    expect(next[0]!.runs[0]).toBe(doneRun)
    expect(next[0]!.runs[0]!.endedAt).toBe(2)
    const own = T({ id: 'b', status: 'running', owner: 'node-1' })
    expect(settleStaleTask([own], 'b', 9)[0]).toBe(own)
    // 多次运行：只收最后一次；更早那次即使写着 running 也不动（它不是"当前那一轮"）
    const earlierRunning = { conversationId: 'c1', startedAt: 1, endedAt: null, status: 'running' as const }
    const lastRunning = { conversationId: 'c2', startedAt: 3, endedAt: null, status: 'running' as const }
    const multi = T({ id: 'c', status: 'running', runs: [earlierRunning, lastRunning] })
    const mnext = settleStaleTask([multi], 'c', 9)
    expect(mnext[0]!.runs[0]).toBe(earlierRunning)
    expect(mnext[0]!.runs[1]!.status).toBe('cancelled')
  })
})

describe('C7：任务产物账本（artifacts）', () => {
  it('appendTaskArtifact：追加、id 顺序、更新 updatedAt；别的任务原引用', () => {
    const a = T({ id: 'a', updatedAt: 1 })
    const b = T({ id: 'b' })
    const next = appendTaskArtifact([a, b], 'a', { kind: 'todo.add', label: '待办：买牛奶' }, 5)
    expect(next[0]!.artifacts).toEqual([
      { id: 'a1', kind: 'todo.add', label: '待办：买牛奶', at: 5 },
    ])
    expect(next[0]!.updatedAt).toBe(5)
    expect(next[1]).toBe(b)
    // C7.1：追加第二条时 id 必须重排成 a2，不能又是 a1
    const twice = appendTaskArtifact(next, 'a', { kind: 'memory.add', label: '记忆：喜欢深色' }, 6)
    expect(twice[0]!.artifacts).toEqual([
      { id: 'a1', kind: 'todo.add', label: '待办：买牛奶', at: 5 },
      { id: 'a2', kind: 'memory.add', label: '记忆：喜欢深色', at: 6 },
    ])
  })

  it('找不到任务 / 空标签 ⇒ 同一引用', () => {
    const list = [T({ id: 'a' })]
    expect(appendTaskArtifact(list, 'nope', { kind: 'x', label: 'y' }, 1)).toBe(list)
    expect(appendTaskArtifact(list, '', { kind: 'x', label: 'y' }, 1)).toBe(list)
    expect(appendTaskArtifact(list, 'a', { kind: '', label: 'y' }, 1)).toBe(list)
    expect(appendTaskArtifact(list, 'a', { kind: 'x', label: '  ' }, 1)).toBe(list)
  })

  it('上限：只保留最近 TASK_ARTIFACTS_MAX 条', () => {
    let list: readonly Task[] = [T({ id: 'a' })]
    for (let i = 0; i < TASK_ARTIFACTS_MAX + 3; i++) {
      list = appendTaskArtifact(list, 'a', { kind: 'todo.add', label: `产物 ${i}` }, i)
    }
    const artifacts = list[0]!.artifacts ?? []
    expect(artifacts).toHaveLength(TASK_ARTIFACTS_MAX)
    expect(artifacts[0]!.label).toBe('产物 3')
    expect(artifacts.at(-1)!.label).toBe(`产物 ${TASK_ARTIFACTS_MAX + 2}`)
  })

  it('读档：坏条目丢弃、超长标签截断、旧档没有 artifacts 照常读', () => {
    const raw = JSON.stringify({
      tasks: [
        {
          id: 'a',
          goal: '目标',
          createdAt: 1,
          updatedAt: 1,
          status: 'done',
          conversationId: null,
          runs: [],
          artifacts: [
            { kind: 'todo.add', label: '待办：x', at: 2 },
            { kind: '', label: 'bad', at: 3 },
            { kind: 'x', label: ' ', at: 4 },
            'bad',
            { kind: 'todo.add', label: '待办： 买 \n 牛奶', at: 5 },
            { kind: 'memory.add', label: '长'.repeat(200), at: 6 },
          ],
        },
        {
          id: 'b',
          goal: '目标',
          createdAt: 1,
          updatedAt: 1,
          status: 'done',
          conversationId: null,
          runs: [],
        },
      ],
    })
    const [a, b] = parseTasksDoc(raw)
    expect(a!.artifacts).toEqual([
      { id: 'a1', kind: 'todo.add', label: '待办：x', at: 2 },
      { id: 'a2', kind: 'todo.add', label: '待办：买 牛奶', at: 5 },
      { id: 'a3', kind: 'memory.add', label: '长'.repeat(120), at: 6 },
    ])
    expect(b!.artifacts).toBeUndefined()
  })

  it('读档：超过 30 条只保留最近 30 条且 id 从 a1 重排', () => {
    const raw = JSON.stringify({
      tasks: [
        {
          id: 'a',
          goal: '目标',
          createdAt: 1,
          updatedAt: 1,
          status: 'done',
          conversationId: null,
          runs: [],
          artifacts: Array.from({ length: 35 }, (_, i) => ({
            kind: 'todo.add',
            label: `产物 ${i}`,
            at: i,
          })),
        },
      ],
    })
    const artifacts = parseTasksDoc(raw)[0]!.artifacts ?? []
    expect(artifacts).toHaveLength(TASK_ARTIFACTS_MAX)
    expect(artifacts[0]!.id).toBe('a1')
    expect(artifacts[0]!.label).toBe('产物 5')
    expect(artifacts.at(-1)!.id).toBe(`a${TASK_ARTIFACTS_MAX}`)
  })

  it('F-18：来源 meta 有才写；不给 meta 时旧形状逐字不变', () => {
    const list = [T({ id: 'a' })]
    const withMeta = appendTaskArtifact(
      list,
      'a',
      { kind: 'todo.add', label: '待办：买牛奶' },
      5,
      { via: 'tool', tool: 'todo_add', runStartedAt: 1234 },
    )
    expect(withMeta[0]!.artifacts).toEqual([
      {
        id: 'a1',
        kind: 'todo.add',
        label: '待办：买牛奶',
        at: 5,
        via: 'tool',
        tool: 'todo_add',
        runStartedAt: 1234,
      },
    ])
    const plain = appendTaskArtifact(list, 'a', { kind: 'todo.add', label: '待办：x' }, 5)
    expect(plain[0]!.artifacts).toEqual([
      { id: 'a1', kind: 'todo.add', label: '待办：x', at: 5 },
    ])
  })

  it('F-18 读档：坏来源字段只丢该字段，不丢整条；工具名折单行 + 截断', () => {
    const raw = JSON.stringify({
      tasks: [
        {
          id: 'a',
          goal: '目标',
          createdAt: 1,
          updatedAt: 1,
          status: 'done',
          conversationId: null,
          runs: [],
          artifacts: [
            {
              kind: 'todo.add',
              label: '待办：x',
              at: 2,
              via: 'tool',
              tool: 'todo_add',
              runStartedAt: 1234,
            },
            {
              kind: 'memory.add',
              label: '记忆：y',
              at: 3,
              via: 'bogus',
              tool: 42,
              runStartedAt: 'nope',
            },
            {
              kind: 'skill.add',
              label: '技能：z',
              at: 4,
              via: 'act',
              tool: ' 换\n行\u202e\u200b ',
              runStartedAt: -1,
            },
            {
              kind: 'addCard',
              label: '摆卡：todo',
              at: 5,
              tool: 'x'.repeat(TASK_ARTIFACT_TOOL_MAX + 5),
              runStartedAt: 0,
            },
            { kind: 'todo.add', label: '待办：空白来源', at: 6, tool: '   ' },
          ],
        },
      ],
    })
    const a = parseTasksDoc(raw)[0]!
    expect(a.artifacts).toEqual([
      {
        id: 'a1',
        kind: 'todo.add',
        label: '待办：x',
        at: 2,
        via: 'tool',
        tool: 'todo_add',
        runStartedAt: 1234,
      },
      { id: 'a2', kind: 'memory.add', label: '记忆：y', at: 3 },
      { id: 'a3', kind: 'skill.add', label: '技能：z', at: 4, via: 'act', tool: '换 行' },
      {
        id: 'a4',
        kind: 'addCard',
        label: '摆卡：todo',
        at: 5,
        tool: 'x'.repeat(TASK_ARTIFACT_TOOL_MAX),
      },
      { id: 'a5', kind: 'todo.add', label: '待办：空白来源', at: 6 },
    ])
  })

  it('F-21：身份稳定 —— 封顶挤出旧条目后，保留下来的 id 不改写', () => {
    let list: readonly Task[] = [T({ id: 'a' })]
    for (let i = 0; i < TASK_ARTIFACTS_MAX + 3; i++) {
      list = appendTaskArtifact(list, 'a', { kind: 'todo.add', label: `产物 ${i}` }, i)
    }
    const artifacts = list[0]!.artifacts ?? []
    // 前三条被挤出窗口；a4 不能回落成 a1（F-21 之前每次清洗都按顺序重发）
    expect(artifacts[0]!.id).toBe('a4')
    expect(artifacts[0]!.label).toBe('产物 3')
    expect(artifacts.at(-1)!.id).toBe(`a${TASK_ARTIFACTS_MAX + 3}`)
  })

  it('F-21：读档保留合法 id；缺失 / 重号才补发，且不回填空洞', () => {
    const raw = JSON.stringify({
      tasks: [
        {
          id: 'a',
          goal: '目标',
          createdAt: 1,
          updatedAt: 1,
          status: 'done',
          conversationId: null,
          runs: [],
          artifacts: [
            { id: 'a2', kind: 'todo.add', label: '旧 a2', at: 1 },
            { id: 'a2', kind: 'todo.add', label: '重号', at: 2 },
            { id: 'nope', kind: 'todo.add', label: '坏 id', at: 3 },
            { id: 'a9', kind: 'todo.add', label: '旧 a9', at: 4 },
          ],
        },
      ],
    })
    expect(parseTasksDoc(raw)[0]!.artifacts).toEqual([
      { id: 'a2', kind: 'todo.add', label: '旧 a2', at: 1 },
      // 重号后的补发从「已认领的最大号」往后数，不会抢走后面的 a9
      { id: 'a10', kind: 'todo.add', label: '重号', at: 2 },
      { id: 'a11', kind: 'todo.add', label: '坏 id', at: 3 },
      { id: 'a9', kind: 'todo.add', label: '旧 a9', at: 4 },
    ])
  })

  it('F-21：目标字段往返；坏目标只丢字段，不丢产物', () => {
    const target = { kind: 'todo' as const, id: 't7', card: 'todo' }
    const next = appendTaskArtifact([T({ id: 'a' })], 'a', { kind: 'todo.add', label: '待办：x' }, 5, {
      target,
    })
    expect(next[0]!.artifacts![0]!.target).toEqual(target)

    const raw = JSON.stringify({
      tasks: [
        {
          id: 'a',
          goal: '目标',
          createdAt: 1,
          updatedAt: 1,
          status: 'done',
          conversationId: null,
          runs: [],
          artifacts: [
            { kind: 'todo.add', label: '待办：a', at: 1, target: { kind: 'bogus', id: 't1' } },
            { kind: 'todo.add', label: '待办：b', at: 2, target: { kind: 'todo', id: ' bad id ' } },
            {
              kind: 'card',
              label: '便签：c',
              at: 3,
              target: { kind: 'card', id: 'sticky', card: 'sticky' },
            },
            {
              kind: 'todo.add',
              label: '待办：d',
              at: 4,
              target: { kind: 'todo', id: 't2', card: 'todo:2' },
            },
          ],
        },
      ],
    })
    expect(parseTasksDoc(raw)[0]!.artifacts).toEqual([
      { id: 'a1', kind: 'todo.add', label: '待办：a', at: 1 },
      { id: 'a2', kind: 'todo.add', label: '待办：b', at: 2 },
      // 卡片类目标自己就是卡：重复的 card 字段被丢掉
      { id: 'a3', kind: 'card', label: '便签：c', at: 3, target: { kind: 'card', id: 'sticky' } },
      {
        id: 'a4',
        kind: 'todo.add',
        label: '待办：d',
        at: 4,
        target: { kind: 'todo', id: 't2', card: 'todo:2' },
      },
    ])
  })

  it('F-21：同一目标再写一次才连修订链；新目标不连', () => {
    let list: readonly Task[] = [T({ id: 'a' })]
    list = appendTaskArtifact(list, 'a', { kind: 'sticky.append', label: '便签：一' }, 1, {
      target: { kind: 'card', id: 'sticky' },
    })
    list = appendTaskArtifact(list, 'a', { kind: 'sticky.append', label: '便签：二' }, 2, {
      target: { kind: 'card', id: 'sticky' },
    })
    list = appendTaskArtifact(list, 'a', { kind: 'sticky.append', label: '便签：三' }, 3, {
      target: { kind: 'card', id: 'sticky' },
    })
    list = appendTaskArtifact(list, 'a', { kind: 'countdown.set', label: '倒数日：x' }, 4, {
      target: { kind: 'card', id: 'countdown' },
    })
    const arts = list[0]!.artifacts!
    expect(arts.map((x) => x.revises)).toEqual([undefined, 'a1', 'a2', undefined])
    expect(artifactVersion(arts, 'a3')).toBe(3)
    expect(artifactVersion(arts, 'a4')).toBe(1)
    expect(artifactVersion(arts, 'missing')).toBe(1)
  })

  it('F-21：读档时坏修订链丢字段 —— 前向引用 / 跨目标 / 指向不存在都拒收', () => {
    const raw = JSON.stringify({
      tasks: [
        {
          id: 'a',
          goal: '目标',
          createdAt: 1,
          updatedAt: 1,
          status: 'done',
          conversationId: null,
          runs: [],
          artifacts: [
            {
              kind: 'card',
              label: '便签：一',
              at: 1,
              target: { kind: 'card', id: 'sticky' },
              revises: 'a2',
            },
            {
              kind: 'card',
              label: '便签：二',
              at: 2,
              target: { kind: 'card', id: 'sticky' },
              revises: 'a1',
            },
            {
              kind: 'todo.add',
              label: '待办：x',
              at: 3,
              target: { kind: 'todo', id: 't1' },
              revises: 'a2',
            },
            {
              kind: 'todo.add',
              label: '待办：y',
              at: 4,
              target: { kind: 'todo', id: 't2' },
              revises: 'a9',
            },
            { kind: 'todo.add', label: '待办：z', at: 5, revises: 'a2' },
          ],
        },
      ],
    })
    expect(parseTasksDoc(raw)[0]!.artifacts!.map((x) => x.revises)).toEqual([
      undefined,
      'a1',
      undefined,
      undefined,
      undefined,
    ])
  })

  it('F-21.1：计数按保留窗口内的同目标条数，不依赖 revises（旧档无链也数得对）', () => {
    const old = [
      // 无目标条目：不参与同目标计数
      { id: 'a0', kind: 'sticky.append', label: '无目标', at: 0 },
      { id: 'a1', kind: 'sticky.append', label: '一', at: 1, target: { kind: 'card', id: 'sticky' } },
      { id: 'a2', kind: 'sticky.append', label: '二', at: 2, target: { kind: 'card', id: 'sticky' } },
      {
        id: 'a3',
        kind: 'sticky.append',
        label: '三',
        at: 3,
        target: { kind: 'card', id: 'sticky' },
        // F-21 全量上线前写的旧产物没有链；升级后第一条新写入只连得到 a2
        revises: 'a2',
      },
    ] as TaskArtifact[]
    expect(artifactVersion(old, 'a1')).toBe(1)
    // 关键回归：旧档没有 revises 也照保留窗口数，不能把第 3 条报成第 2 次
    expect(artifactVersion(old, 'a3')).toBe(3)
    expect(artifactVersion(old, 'gone')).toBe(1)

    // 脏环也不回溯：只按位置数
    const cyc = [
      {
        id: 'a1',
        kind: 'x',
        label: 'x',
        at: 1,
        target: { kind: 'card', id: 'sticky' },
        revises: 'a2',
      },
      {
        id: 'a2',
        kind: 'x',
        label: 'y',
        at: 2,
        target: { kind: 'card', id: 'sticky' },
        revises: 'a1',
      },
    ] as TaskArtifact[]
    expect(artifactVersion(cyc, 'a1')).toBe(1)
    expect(artifactVersion(cyc, 'a2')).toBe(2)

    // 目标本身缺失：无从比较，按 1
    expect(artifactVersion([{ id: 'a1', kind: 'x', label: 'x', at: 1 }] as TaskArtifact[], 'a1')).toBe(1)
  })
})

/**
 * C4.1：轨迹富字段（来源 / 风险 / 审批策略 / 实际审批结果 / 失败原因）。
 *
 * 两条主线：
 * 1. **旧档逐字兼容**：`{name,argsHint,ok,ms}` 原样可读（不因缺富字段丢记录）；
 * 2. **富字段错了只省那一个**：枚举不认识 / 类型不对 → 省掉该字段，记录照留。
 */
describe('C4.1：轨迹富字段（向后兼容旧档）', () => {
  const withConv = (): Task =>
    T({ conversationId: 'c1', runs: [{ conversationId: 'c1', startedAt: 1, endedAt: null, status: 'running' }] })

  it('富字段跟着落盘、读档原样回来', () => {
    const rich = {
      name: 'todo_add',
      argsHint: '{"text":"买牛奶"}',
      ok: false,
      ms: 12,
      source: 'builtin' as const,
      risk: 'write' as const,
      approval: 'always' as const,
      decision: 'denied' as const,
      error: '用户拒绝了这次工具调用',
    }
    const next = appendToolTrace([withConv()], 'c1', rich, 5)
    const back = parseTasksDoc(serializeTasks(next))[0]!.runs[0]!.tools![0]!
    expect(back).toEqual(rich)
  })

  it('旧档四字段原样可读：不凭空长出富字段（不猜）', () => {
    const next = appendToolTrace([withConv()], 'c1', { name: 'todo_add', argsHint: '', ok: true, ms: 1 }, 2)
    const back = parseTasksDoc(serializeTasks(next))[0]!.runs[0]!.tools![0]!
    expect(back).toEqual({ name: 'todo_add', argsHint: '', ok: true, ms: 1 })
  })

  it('富字段形状不对 → 只省那一个，记录照留', () => {
    const bad = {
      name: 'todo_add',
      argsHint: '',
      ok: true,
      ms: 1,
      source: 42,
      risk: 'huge',
      approval: 'sometimes',
      decision: 'maybe',
      error: 42,
    } as unknown as Parameters<typeof appendToolTrace>[2]
    const next = appendToolTrace([withConv()], 'c1', bad, 2)
    const back = parseTasksDoc(serializeTasks(next))[0]!.runs[0]!.tools![0]!
    expect(back).toMatchObject({ name: 'todo_add', ok: true, ms: 1 })
    expect(back.source).toBeUndefined()
    expect(back.risk).toBeUndefined()
    expect(back.approval).toBeUndefined()
    expect(back.decision).toBeUndefined()
    expect(back.error).toBeUndefined()
  })

  it('失败原因超长按 80 字截断', () => {
    const next = appendToolTrace(
      [withConv()],
      'c1',
      { name: 'x', argsHint: '', ok: false, ms: 1, error: 'e'.repeat(500) },
      2,
    )
    const back = parseTasksDoc(serializeTasks(next))[0]!.runs[0]!.tools![0]!
    expect(back.error).toHaveLength(80)
  })

  it('F-23：内置来源的结果摘要落盘（单行、截到 160）；正文仍不落账', () => {
    const next = appendToolTrace(
      [withConv()],
      'c1',
      {
        name: 'context_read',
        argsHint: '',
        ok: true,
        ms: 2,
        source: 'builtin',
        resultHint: `版面清单： 待办卡\n（3 条）${'x'.repeat(300)}`,
        result: '完整正文不该落账',
      } as unknown as Parameters<typeof appendToolTrace>[2],
      2,
    )
    const back = parseTasksDoc(serializeTasks(next))[0]!.runs[0]!.tools![0]!
    expect(back.resultHint).toHaveLength(TOOL_TRACE_RESULT_MAX)
    expect(back.resultHint).toContain('版面清单：待办卡 （3 条）')
    expect(back.resultHint).not.toContain('\n')
    expect(back).not.toHaveProperty('result')
  })

  it('F-23 v2：MCP 结果摘要保留；无来源 / 坏类型 / 清洗后为空仍丢（清洗层隐私边界）', () => {
    // v2：MCP 外部来源的单行摘要入账（仍不是正文；来源必须是已知且合法的 builtin | mcp）
    const mcp = appendToolTrace(
      [withConv()],
      'c1',
      {
        name: 'remote_x',
        argsHint: '',
        ok: true,
        ms: 1,
        source: 'mcp',
        resultHint: `外部结果：已同步3条\n下一行不该出现`,
        result: '完整正文不该落账',
      } as unknown as Parameters<typeof appendToolTrace>[2],
      2,
    )
    const back = parseTasksDoc(serializeTasks(mcp))[0]!.runs[0]!.tools![0]!
    expect(back.source).toBe('mcp')
    expect(back.resultHint).toBeDefined()
    expect(back.resultHint).toBe('外部结果：已同步3条 下一行不该出现')
    expect(Array.from(back.resultHint ?? '').length).toBeGreaterThan(0)
    expect(Array.from(back.resultHint ?? '').length).toBeLessThanOrEqual(TOOL_TRACE_RESULT_MAX)
    expect(back.resultHint).not.toContain('\n')
    expect(back).not.toHaveProperty('result')

    const noSource = appendToolTrace(
      [withConv()],
      'c1',
      { name: 'x', argsHint: '', ok: true, ms: 1, resultHint: '来历不明' },
      3,
    )
    expect(parseTasksDoc(serializeTasks(noSource))[0]!.runs[0]!.tools![0]!.resultHint).toBeUndefined()

    const badType = appendToolTrace(
      [withConv()],
      'c1',
      { name: 'x', argsHint: '', ok: true, ms: 1, source: 'builtin', resultHint: 42 } as unknown as Parameters<
        typeof appendToolTrace
      >[2],
      4,
    )
    expect(parseTasksDoc(serializeTasks(badType))[0]!.runs[0]!.tools![0]!.resultHint).toBeUndefined()

    // 清洗后为空（只有零宽 / bidi 控制符）同样不留空摘要
    const invisible = appendToolTrace(
      [withConv()],
      'c1',
      { name: 'x', argsHint: '', ok: true, ms: 1, source: 'builtin', resultHint: '\u200b\u202e' },
      5,
    )
    expect(parseTasksDoc(serializeTasks(invisible))[0]!.runs[0]!.tools![0]!.resultHint).toBeUndefined()
  })

  it('F-27：本机内置的结果正文入账（保留换行 / 去控制符 / 上限截断）；MCP 只留摘要', () => {
    const builtin = appendToolTrace(
      [withConv()],
      'c1',
      {
        name: 'context_read',
        argsHint: '',
        ok: true,
        ms: 2,
        source: 'builtin',
        resultBody: `第一行\r\n第二行\u202e${'x'.repeat(TOOL_TRACE_BODY_MAX + 10)}`,
      } as unknown as Parameters<typeof appendToolTrace>[2],
      2,
    )
    const back = parseTasksDoc(serializeTasks(builtin))[0]!.runs[0]!.tools![0]!
    expect(back.resultBody).toContain('第一行\n第二行')
    expect(back.resultBody).not.toContain('\r')
    expect(back.resultBody).not.toContain('\u202e')
    expect(Array.from(back.resultBody ?? '').length).toBe(TOOL_TRACE_BODY_MAX)
    expect(back.resultTruncated).toBe(true)

    // 短正文不标截断
    const short = appendToolTrace(
      [withConv()],
      'c1',
      { name: 'context_read', argsHint: '', ok: true, ms: 1, source: 'builtin', resultBody: '短正文' },
      3,
    )
    const sb = parseTasksDoc(serializeTasks(short))[0]!.runs[0]!.tools![0]!
    expect(sb.resultBody).toBe('短正文')
    expect(sb.resultTruncated).toBeUndefined()

    // MCP / 无来源：即便盘上有 resultBody 也丢掉（隐私边界）
    const mcp = appendToolTrace(
      [withConv()],
      'c1',
      { name: 'remote_x', argsHint: '', ok: true, ms: 1, source: 'mcp', resultBody: '外部正文' },
      4,
    )
    expect(parseTasksDoc(serializeTasks(mcp))[0]!.runs[0]!.tools![0]!.resultBody).toBeUndefined()
    const noSource = appendToolTrace(
      [withConv()],
      'c1',
      { name: 'x', argsHint: '', ok: true, ms: 1, resultBody: '来历不明' },
      5,
    )
    expect(parseTasksDoc(serializeTasks(noSource))[0]!.runs[0]!.tools![0]!.resultBody).toBeUndefined()

    // 清洗后为空（只有 bidi / 零宽）不留空正文
    const invisible = appendToolTrace(
      [withConv()],
      'c1',
      { name: 'x', argsHint: '', ok: true, ms: 1, source: 'builtin', resultBody: '\u202e\u200b' },
      6,
    )
    expect(parseTasksDoc(serializeTasks(invisible))[0]!.runs[0]!.tools![0]!.resultBody).toBeUndefined()
  })

  it('F-23 v2：MCP 结果摘要同样过值级脱敏，凭据不落账', () => {
    // 与 aiChat.ts 的失败原因同一套规则：MCP 外部正文里回显的 key / token 必须先打码
    const raw = '外部返回 api_key=sk-live-abc12345&token=topsecret12345'
    const redacted = redactTraceError(raw)
    expect(redacted).toContain('（已隐藏）')
    expect(redacted).not.toContain('sk-live-abc12345')
    expect(redacted).not.toContain('topsecret12345')

    const next = appendToolTrace(
      [withConv()],
      'c1',
      { name: 'remote_x', argsHint: '', ok: true, ms: 1, source: 'mcp', resultHint: redacted },
      2,
    )
    const back = parseTasksDoc(serializeTasks(next))[0]!.runs[0]!.tools![0]!
    expect(back.resultHint).toBe(redacted)
    expect(back.resultHint).not.toContain('sk-live-abc12345')
    expect(back.resultHint).not.toContain('topsecret12345')
  })
})

const mkStep = (n: number, over: Partial<PlanStep> = {}): PlanStep => ({
  n,
  title: `第 ${n} 步`,
  actionType: 'ledger.add',
  argsText: '{"cents":1234}',
  status: 'proposed',
  error: null,
  ...over,
})

/**
 * F-16：动作计划的采纳与写回（落盘侧）。
 *
 * 三条主线：
 * 1. **落点**：计划挂在**最近一次运行**上（与执行链同一口径）；
 * 2. **坏档**：坏步骤逐条丢弃，序号重排；
 * 3. **两个事件**：`adoptPlan`（用户点头那一刻）与 `updatePlan`（执行结果写回）。
 */
describe('F-16：动作计划（采纳 / 写回 / 读档）', () => {
  it('adoptPlan：落到最近一次运行；别的任务原引用；不动 updatedAt', () => {
    const a = T({ id: 'a', updatedAt: 100 })
    const b = T({ id: 'b' })
    const out = adoptPlan([a, b], 'a', [mkStep(1)])
    expect(out[0]!.runs[0]!.plan).toHaveLength(1)
    expect(out[0]!.runs[0]!.plan![0]).toMatchObject({ n: 1, status: 'proposed' })
    expect(out[1]).toBe(b)
    expect(out[0]!.updatedAt).toBe(100)
  })

  it('adoptPlan：多次运行时只动最后一次', () => {
    const multi = T({
      runs: [
        { conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done' },
        { conversationId: 'c2', startedAt: 3, endedAt: null, status: 'running' },
      ],
    })
    const out = adoptPlan([multi], 't1', [mkStep(1)])
    expect(out[0]!.runs[0]!.plan).toBeUndefined()
    expect(out[0]!.runs[1]!.plan).toHaveLength(1)
  })

  it('adoptPlan：给了 runStartedAt 就写那一次运行；找不到那次 ⇒ 不写', () => {
    const multi = T({
      runs: [
        { conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done' },
        { conversationId: 'c1', startedAt: 3, endedAt: null, status: 'running' },
      ],
    })
    const out = adoptPlan([multi], 't1', [mkStep(1)], 1)
    expect(out[0]!.runs[0]!.plan).toHaveLength(1)
    expect(out[0]!.runs[1]!.plan).toBeUndefined()
    // 旧提议所属的运行已被挤出账本：宁可计划不落盘，也不写进别人的 run
    const list = [multi]
    expect(adoptPlan(list, 't1', [mkStep(1)], 99)).toBe(list)
  })

  it('adoptPlan：模型没给标题时用动作类型兜底，**不落空标题**（否则读档会丢步）', () => {
    const out = adoptPlan([T()], 't1', [mkStep(1, { title: '' })])
    expect(out[0]!.runs[0]!.plan![0]!.title).toBe('ledger.add')
    const back = parseTasksDoc(serializeTasks(out))[0]!.runs[0]!.plan!
    expect(back).toHaveLength(1)
    expect(back[0]!.title).toBe('ledger.add')
    // 纯空白标题同样禁止落盘（trim 后为空）
    const blank = adoptPlan([T()], 't1', [mkStep(1, { title: '  ' })])
    expect(blank[0]!.runs[0]!.plan![0]!.title).toBe('ledger.add')
  })

  it('adoptPlan：调用方给的全是坏步骤（无标题且无类型 / 状态非法）⇒ 不写', () => {
    const list = [T()]
    const bad = [
      { ...mkStep(1), title: '', actionType: '', status: 'weird' },
    ] as unknown as PlanStep[]
    expect(adoptPlan(list, 't1', bad)).toBe(list)
  })

  it('adoptPlan：找不到任务 / 空计划 / 没有 run ⇒ 同一引用', () => {
    const list = [T({ id: 'a' })]
    expect(adoptPlan(list, 'nope', [mkStep(1)])).toBe(list)
    expect(adoptPlan(list, '', [mkStep(1)])).toBe(list)
    expect(adoptPlan(list, 'a', [])).toBe(list)
    const noRuns = [T({ id: 'b', runs: [] })]
    expect(adoptPlan(noRuns, 'b', [mkStep(1)])).toBe(noRuns)
  })

  it('updatePlan：按序写回状态；失败带原因；成功清掉原因', () => {
    const adopted = adoptPlan([T()], 't1', [mkStep(1), mkStep(2)])
    const out = updatePlan(adopted, 't1', ['done', 'failed'], [null, '版面上没有这张卡'])
    expect(out[0]!.runs[0]!.plan![0]).toMatchObject({ status: 'done', error: null })
    expect(out[0]!.runs[0]!.plan![1]).toMatchObject({ status: 'failed', error: '版面上没有这张卡' })
  })

  it('updatePlan：没有计划 / 找不到任务 / 空状态 / 没有 run ⇒ 同一引用', () => {
    const list = [T({ id: 'a' })]
    expect(updatePlan(list, 'a', ['done'])).toBe(list)
    expect(updatePlan(list, 'nope', ['done'])).toBe(list)
    expect(updatePlan(list, '', ['done'])).toBe(list)
    expect(updatePlan(list, 'a', [])).toBe(list)
    const noRuns = [T({ id: 'b', runs: [] })]
    expect(updatePlan(noRuns, 'b', ['done'])).toBe(noRuns)
  })

  it('updatePlan：多次运行时只动最后一次；别的任务原引用', () => {
    // 第一条 run 的计划必须是 proposed —— 若实现误写所有 run，这条会红（原版用 done 是假绿）
    const first = mkStep(1, { status: 'proposed' })
    const multi = T({
      id: 'm',
      runs: [
        { conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done', plan: [first] },
        { conversationId: 'c2', startedAt: 3, endedAt: null, status: 'running', plan: [mkStep(1)] },
      ],
    })
    const other = T({ id: 'o' })
    const out = updatePlan([multi, other], 'm', ['done'])
    expect(out[0]!.runs[0]!.plan![0]!.status).toBe('proposed')
    expect(out[0]!.runs[1]!.plan![0]!.status).toBe('done')
    expect(out[1]).toBe(other)
    expect(out[0]).not.toBe(multi)
  })

  it('updatePlan：给了 runStartedAt 就写那一次运行；找不到那次 ⇒ 不写', () => {
    const multi = T({
      runs: [
        { conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done', plan: [mkStep(1)] },
        { conversationId: 'c1', startedAt: 3, endedAt: null, status: 'running', plan: [mkStep(1)] },
      ],
    })
    const out = updatePlan([multi], 't1', ['failed'], ['版面上没有这张卡'], 1)
    expect(out[0]!.runs[0]!.plan![0]).toMatchObject({ status: 'failed', error: '版面上没有这张卡' })
    expect(out[0]!.runs[1]!.plan![0]!.status).toBe('proposed')
    const list = [multi]
    expect(updatePlan(list, 't1', ['done'], [], 99)).toBe(list)
  })

  it('读档：旧档没有 plan 键 → 无计划（不整条 run 作废）', () => {
    const raw = JSON.stringify({
      tasks: [
        {
          ...T(),
          runs: [{ conversationId: 'c1', startedAt: 1, endedAt: 2, status: 'done' }],
        },
      ],
    })
    const [t] = parseTasksDoc(raw)
    expect(t!.runs[0]!.plan).toBeUndefined()
  })

  it('读档：坏步骤逐条丢、好的照留、序号重排', () => {
    const raw = JSON.stringify({
      tasks: [
        {
          ...T(),
          runs: [
            {
              conversationId: 'c1',
              startedAt: 1,
              endedAt: 2,
              status: 'done',
              plan: [
                { n: 1, title: '好的', actionType: 'todo.add', argsText: '', status: 'proposed', error: null },
                { n: 2, title: '', actionType: 'todo.add', status: 'proposed' },
                'nope',
                { n: 3, title: '也好的', actionType: 'todo.add', status: 'proposed', error: null },
              ],
            },
          ],
        },
      ],
    })
    const [t] = parseTasksDoc(raw)
    expect(t!.runs[0]!.plan!.map((s) => s.title)).toEqual(['好的', '也好的'])
    expect(t!.runs[0]!.plan!.map((s) => s.n)).toEqual([1, 2])
  })

  it('序列化往返：计划跟着任务同格', () => {
    const adopted = adoptPlan([T()], 't1', [mkStep(1)])
    const doc = JSON.parse(serializeTasks(adopted))
    expect(doc.tasks[0].runs[0].plan).toHaveLength(1)
    expect(parseTasksDoc(serializeTasks(adopted))[0]!.runs[0]!.plan![0]).toMatchObject({
      n: 1,
      title: '第 1 步',
    })
  })
})

describe('C9：长任务恢复（resumePrompt）', () => {
  it('canResume：只有已停止 / 失败可继续，完成与运行中都不给', () => {
    expect(canResume(T({ status: 'cancelled' }))).toBe(true)
    expect(canResume(T({ status: 'failed' }))).toBe(true)
    expect(canResume(T({ status: 'done' }))).toBe(false)
    expect(canResume(T({ status: 'running' }))).toBe(false)
    // 节点权威的任务不归前端续跑
    expect(canResume(T({ status: 'cancelled', owner: 'node-a' }))).toBe(false)
    expect(canResume(T({ status: 'failed', externalRunId: 'run-1' }))).toBe(false)
  })

  it('无计划：带回目标一句话，不改任务状态', () => {
    const t = T({ goal: '整理旅行清单', status: 'cancelled' })
    expect(resumePrompt(t)).toBe('继续完成这个任务：整理旅行清单')
    expect(t.status).toBe('cancelled')
  })

  it('空目标 / 纯不可见字符：不产出悬空冒号', () => {
    expect(resumePrompt(T({ goal: '   ' }))).toBe('继续完成这个任务')
    expect(resumePrompt(T({ goal: '\u200b\ufeff' }))).toBe('继续完成这个任务')
  })

  it('目标折单行、去掉首尾空白（输入框只该看到一句）', () => {
    expect(resumePrompt(T({ goal: '  第一行\n第二行\t第三  ' }))).toBe(
      '继续完成这个任务：第一行 第二行 第三',
    )
  })

  it('计划标题里的换行也折成单行（模型提议的标题不能把草稿拆开）', () => {
    const plan = [{ id: 's1', title: '排\n日程\t表 ', status: 'doing' as const }]
    const text = resumePrompt(T({ plan }))
    expect(text).toBe('继续完成这个任务：整理今天的待办；计划 0/1 步已完成，下一步：排 日程 表')
    expect(text.includes('\n')).toBe(false)
  })

  it('控制字符 / bidi 覆盖 / 零宽 / Tag 区不进入草稿（看到的顺序 = 发送的顺序）', () => {
    const t = T({
      goal: 'a\u202eb\u200b\u00adc\u2060\u0007d\ufeff',
      plan: [{ id: 's1', title: 'x\u2066y\u200f\u061cz\u180e\u{e0020}w', status: 'doing' as const }],
    })
    expect(resumePrompt(t)).toBe(
      '继续完成这个任务：abc d；计划 0/1 步已完成，下一步：xyzw',
    )
  })

  it('有计划：报已完成数，下一步优先取 doing，其次第一条未完成', () => {
    const plan = [
      { id: 's1', title: '读工作区', status: 'done' as const },
      { id: 's2', title: '写结论', status: 'todo' as const },
      { id: 's3', title: '复核', status: 'doing' as const },
    ]
    expect(resumePrompt(T({ plan }))).toBe(
      '继续完成这个任务：整理今天的待办；计划 1/3 步已完成，下一步：复核',
    )
    const noDoing = plan.map((s) => (s.status === 'doing' ? { ...s, status: 'todo' as const } : s))
    expect(resumePrompt(T({ plan: noDoing }))).toContain('下一步：写结论')
  })

  it('计划全部完成：只说目标与步数，不编下一步', () => {
    const plan = [{ id: 's1', title: '读工作区', status: 'done' as const }]
    const text = resumePrompt(T({ plan }))
    expect(text).toBe('继续完成这个任务：整理今天的待办；计划 1/1 步已完成')
    expect(text).not.toContain('下一步')
  })

  it('超长目标 + 计划：按码点封顶到 TASK_RESUME_MAX，前缀仍可读', () => {
    const t = T({
      goal: '长'.repeat(TASK_GOAL_MAX + 50),
      plan: [{ id: 's1', title: '下一步'.repeat(50), status: 'doing' }],
    })
    const text = resumePrompt(t)
    expect(Array.from(text)).toHaveLength(TASK_RESUME_MAX)
    expect(text.startsWith('继续完成这个任务：长')).toBe(true)
  })
})

/**
 * F-16 界面接线守卫（纯文本判据，补不了行为但能钉住"接线还在"）。
 *
 * 纯层测试证明**规则**对；这两条只证明**坞与任务页真的调了/展示了** ——
 * 没有它们，把 `tasks.adoptPlan(...)` 或 `proposalLabels(...)` 从组件里删掉，
 * 单测仍会全绿，而功能已经断了（本仓组件层没有渲染测试设施）。
 */
describe('F-16：界面接线守卫', () => {
  const read = (rel: string): string => readFileSync(resolve(process.cwd(), rel), 'utf8')

  it('对话坞：采纳 / 写回 / 计划标签都接上', () => {
    const dock = read('src/vue/components/ChatDock.vue')
    for (const mark of ['tasks.adoptPlan(', 'tasks.updatePlan(', 'planStepsOf(', 'proposalLabels(']) {
      expect(dock, `对话坞应调用 ${mark}`).toContain(mark)
    }
  })

  it('任务页：只读展示动作计划与执行链（不采纳、不写回）', () => {
    const panel = read('src/vue/components/TaskPanel.vue')
    for (const mark of ['data-run-plan', 'data-plan-step', 'data-plan-status', 'PLAN_STATUS_LABEL', 'data-run-trace', 'data-task-corrected']) {
      expect(panel, `任务页应渲染 ${mark}`).toContain(mark)
    }
    expect(panel).not.toContain('adoptPlan(')
    expect(panel).not.toContain('updatePlan(')
  })

  it('F-20 correctionUsed 往返：只认 true，旧档不写字段', () => {
    const t = newTask('加一条待办', 't1', 1000, { kind: 'any_tool' })
    expect(JSON.parse(serializeTasks([t])).tasks[0]).not.toHaveProperty('correctionUsed')
    const stamped = markSelfCorrected([t], 't1', 2000) as Task[]
    expect(stamped[0]!.correctionUsed).toBe(true)
    expect(parseTasksDoc(serializeTasks(stamped))[0]!.correctionUsed).toBe(true)
    // 非 true 的坏值不认（与 accept / verification 同一条清洗纪律）
    const dirty = JSON.parse(serializeTasks([t]))
    dirty.tasks[0].correctionUsed = 'yes'
    expect(parseTasksDoc(JSON.stringify(dirty))[0]!.correctionUsed).toBeUndefined()
  })

  it('F-20 盖章幂等：已盖过 / 找不到任务都返回原引用（不空写盘）', () => {
    const t: Task = { ...newTask('加一条待办', 't1', 1000), correctionUsed: true, updatedAt: 500 }
    const arr = [t]
    expect(markSelfCorrected(arr, 't1', 999)).toBe(arr)
    expect(markSelfCorrected(arr, 'nope', 999)).toBe(arr)
  })

  it('F-20 盖章只动目标那条：同表其它任务原对象不被替换', () => {
    const a = newTask('第一条', 't1', 1000)
    const b = newTask('第二条', 't2', 1100)
    const next = markSelfCorrected([a, b], 't2', 2000)
    expect(next[0]).toBe(a)
    expect(next[1]!.correctionUsed).toBe(true)
    expect(next[1]!.updatedAt).toBe(2000)
  })
})

describe('F-28：产物的追加式更正 / 备注（账本只增不改）', () => {
  const taskWithArtifact = (): Task => {
    const t = newTask('整理', 't1', 1000)
    return appendTaskArtifact([t], 't1', { kind: 'todo.add', label: '待办：买奶' }, 1100)[0]!
  }

  it('追加一条更正：原产物原样不动，更正带稳定 id / 时间', () => {
    const t0 = taskWithArtifact()
    const aid = t0.artifacts![0]!.id
    const next = addTaskCorrection([t0], 't1', aid, '  实际买的是酸奶  ', 1200) as Task[]
    expect(next[0]!.artifacts).toEqual(t0.artifacts)
    expect(next[0]!.corrections).toEqual([{ id: 'c1', artifactId: aid, text: '实际买的是酸奶', at: 1200 }])
    expect(next[0]!.updatedAt).toBe(1200)

    const second = addTaskCorrection(next, 't1', aid, '第二行\n也要单行', 1300) as Task[]
    expect(second[0]!.corrections!.map((c) => c.id)).toEqual(['c1', 'c2'])
    expect(second[0]!.corrections![1]!.text).not.toContain('\n')
  })

  it('正文超长截到 120 字（码点口径）', () => {
    const t0 = taskWithArtifact()
    const aid = t0.artifacts![0]!.id
    const next = addTaskCorrection([t0], 't1', aid, '字'.repeat(TASK_CORRECTION_TEXT_MAX + 5), 1200) as Task[]
    expect(Array.from(next[0]!.corrections![0]!.text)).toHaveLength(TASK_CORRECTION_TEXT_MAX)
  })

  it('找不到任务 / 产物 / 空文本 ⇒ 返回原引用（调用方不空写盘）', () => {
    const t0 = taskWithArtifact()
    const aid = t0.artifacts![0]!.id
    const arr = [t0]
    expect(addTaskCorrection(arr, 'nope', aid, 'x', 1)).toBe(arr)
    expect(addTaskCorrection(arr, 't1', 'a999', 'x', 1)).toBe(arr)
    expect(addTaskCorrection(arr, 't1', aid, '   ', 1)).toBe(arr)
    expect(addTaskCorrection(arr, '', aid, 'x', 1)).toBe(arr)
    expect(addTaskCorrection(arr, 't1', '', 'x', 1)).toBe(arr)
    // 任务还没写入过任何产物（artifacts 字段缺省）⇒ 同样原样返回
    expect(addTaskCorrection([newTask('空任务', 't2', 1000)], 't2', 'a1', 'x', 1)).toEqual([
      expect.objectContaining({ id: 't2' }),
    ])
    // 坏时间（负数）清洗后为空 ⇒ 不收
    expect(addTaskCorrection(arr, 't1', aid, 'x', -1)).toBe(arr)
  })

  it('已有更正 id 不是 cN 形状时：序号从 0 起算；同表其它任务原对象不被替换', () => {
    const t0 = taskWithArtifact()
    const aid = t0.artifacts![0]!.id
    const weird: Task = { ...t0, corrections: [{ id: 'cX', artifactId: aid, text: '旧', at: 1 }] }
    const other = newTask('别的任务', 't9', 1000)
    const next = addTaskCorrection([weird, other], 't1', aid, '新的', 2) as Task[]
    expect(next[1]).toBe(other)
    // 旧 cX 被清洗重发（c2），新条目拿到 c1
    expect(next[0]!.corrections).toEqual([
      { id: 'c2', artifactId: aid, text: '旧', at: 1 },
      { id: 'c1', artifactId: aid, text: '新的', at: 2 },
    ])
  })

  it('上限 20 条：超出丢最旧的，id 仍往后长', () => {
    let list: readonly Task[] = [taskWithArtifact()]
    const aid = list[0]!.artifacts![0]!.id
    for (let i = 0; i < TASK_CORRECTIONS_MAX + 2; i++) {
      list = addTaskCorrection(list, 't1', aid, `第 ${i} 条`, 1200 + i)
    }
    const cs = list[0]!.corrections!
    expect(cs).toHaveLength(TASK_CORRECTIONS_MAX)
    expect(cs[0]).toMatchObject({ id: 'c3', text: '第 2 条' })
    expect(cs[cs.length - 1]).toMatchObject({ id: 'c22', text: `第 ${TASK_CORRECTIONS_MAX + 1} 条` })
  })

  it('读档清洗：孤儿更正 / 坏条目 / 坏 id 重发（只丢坏记录，不丢任务）', () => {
    const t0 = taskWithArtifact()
    const aid = t0.artifacts![0]!.id
    const doc = JSON.parse(serializeTasks([t0]))
    doc.tasks[0].corrections = [
      'nope',
      { id: 'c1', artifactId: aid, text: '留下', at: 5 },
      { id: 'c1', artifactId: aid, text: '重号重发', at: 6 },
      { id: 'bad', artifactId: aid, text: '坏 id 重发', at: 7 },
      { id: 'c9', artifactId: 'a999', text: '孤儿', at: 8 },
      { id: 'c10', artifactId: aid, text: '   ', at: 9 },
      { id: 'c11', artifactId: aid, text: '坏时间', at: -1 },
      { id: 12, artifactId: aid, text: '数字 id 重发', at: 10 },
      { id: 'c1', artifactId: 42, text: '坏 artifactId', at: 11 },
      { id: 'c1', artifactId: aid, text: 42, at: 12 },
    ]
    const t1 = parseTasksDoc(JSON.stringify(doc))[0]!
    // 预扫时坏条目里的合法 id 也算占位（与 cleanArtifacts 同口径），重发从最大序号往后
    expect(t1.corrections).toEqual([
      { id: 'c1', artifactId: aid, text: '留下', at: 5 },
      { id: 'c12', artifactId: aid, text: '重号重发', at: 6 },
      { id: 'c13', artifactId: aid, text: '坏 id 重发', at: 7 },
      { id: 'c14', artifactId: aid, text: '数字 id 重发', at: 10 },
    ])

    // 全是坏更正 / 没有产物引用的档：任务照常读，corrections 字段不出现
    const dirty = JSON.parse(serializeTasks([t0]))
    dirty.tasks[0].corrections = [{ id: 'c1', artifactId: 'a999', text: '孤儿', at: 5 }]
    expect(parseTasksDoc(JSON.stringify(dirty))[0]!.corrections).toBeUndefined()
    dirty.tasks[0].corrections = 'nope'
    expect(parseTasksDoc(JSON.stringify(dirty))[0]!.corrections).toBeUndefined()
  })

  it('产物被上限挤出时挂在它上面的更正一并丢', () => {
    let list: readonly Task[] = addTaskCorrection([taskWithArtifact()], 't1', 'a1', '最早的更正', 1150)
    const firstId = list[0]!.artifacts![0]!.id
    expect(firstId).toBe('a1')
    for (let i = 0; i < TASK_ARTIFACTS_MAX; i++) {
      list = appendTaskArtifact(list, 't1', { kind: 'todo.add', label: `第 ${i} 条` }, 1200 + i)
    }
    expect(list[0]!.artifacts!.some((a) => a.id === 'a1')).toBe(false)
    expect(list[0]!.corrections).toBeUndefined()
  })
})

describe('F-34：任务级 token 用量累计（addTaskUsage / 读档清洗）', () => {
  const taskWithUsage = (usage?: { totalTokens: number }): Task => ({
    id: 't1',
    goal: '统计用量',
    createdAt: 100,
    updatedAt: 100,
    status: 'running',
    conversationId: 'c1',
    runs: [{ conversationId: 'c1', startedAt: 100, endedAt: null, status: 'running' }],
    ...(usage ? { usage } : {}),
  })

  it('累加并更新 updatedAt；不改原数组；新任务第一笔即写入', () => {
    const first = taskWithUsage()
    const one = addTaskUsage([first], 't1', { totalTokens: 120 }, 200)
    expect(one[0]).toEqual({ ...first, usage: { totalTokens: 120 }, updatedAt: 200 })
    expect(first).not.toHaveProperty('usage')
    const two = addTaskUsage(one, 't1', { totalTokens: 80 }, 300)
    expect(two).not.toBe(one)
    expect(two[0]!.usage).toEqual({ totalTokens: 200 })
    expect(two[0]!.updatedAt).toBe(300)
    expect(one[0]!.usage).toEqual({ totalTokens: 120 })
    // 多条任务时只有目标那条被替换，其余原样保留
    const other: Task = { ...taskWithUsage(), id: 't2', goal: '另一条' }
    const withOther = addTaskUsage([other, ...one], 't1', { totalTokens: 10 }, 400)
    expect(withOther[0]).toBe(other)
    expect(withOther[1]!.usage).toEqual({ totalTokens: 130 })
  })

  it('找不到任务 / 空 id / 坏用量 / 合计溢出安全整数 ⇒ 原样返回（不写盘）', () => {
    const base = [taskWithUsage({ totalTokens: 5 })]
    expect(addTaskUsage(base, 'nope', { totalTokens: 1 }, 200)).toBe(base)
    expect(addTaskUsage(base, '', { totalTokens: 1 }, 200)).toBe(base)
    for (const bad of [
      { totalTokens: -1 },
      { totalTokens: 1.5 },
      { totalTokens: Number.NaN },
      { totalTokens: '5' },
      null,
      undefined,
    ]) {
      expect(addTaskUsage(base, 't1', bad as { totalTokens: number }, 200), String(bad)).toBe(base)
    }
    const huge = [taskWithUsage({ totalTokens: Number.MAX_SAFE_INTEGER })]
    expect(addTaskUsage(huge, 't1', { totalTokens: 1 }, 200)).toBe(huge)
  })

  it('读档/序列化：合法 usage 往返；坏值整个丢弃（旧档形状不变）', () => {
    const t = taskWithUsage({ totalTokens: 321 })
    const back = parseTasksDoc(serializeTasks([t]))[0]!
    expect(back.usage).toEqual({ totalTokens: 321 })
    for (const bad of [
      { totalTokens: -1 },
      { totalTokens: 2.5 },
      { totalTokens: '9' },
      { totalTokens: null },
      {},
      'x',
      [],
    ]) {
      const doc = JSON.parse(serializeTasks([taskWithUsage()]))
      doc.tasks[0].usage = bad
      const parsed = parseTasksDoc(JSON.stringify(doc))[0]!
      expect(parsed.usage, JSON.stringify(bad)).toBeUndefined()
    }
  })
})

describe('调度统一：run 标签（workflow 第 N 步）', () => {
  it('labelLastRun：只贴最近一次 run；trim / 折空白 / 截 80 码点；空 / 找不到 / 无 run / 同值 → 原引用', () => {
    const list = [newTask('x', 't1', 1), newTask('y', 't2', 1)]
    const l = labelLastRun(list, 't1', '  第 1 步 ·   搜一搜  ', 10)
    expect(l[1]).toBe(list[1])
    expect(l[0]!.runs[0]!.label).toBe('第 1 步 · 搜一搜')
    expect(l[0]!.updatedAt).toBe(10)
    expect(labelLastRun(l, 't1', '第 1 步 · 搜一搜', 11)).toBe(l)
    expect(labelLastRun(l, 't1', '   ', 11)).toBe(l)
    expect(labelLastRun(l, 'nope', 'x', 11)).toBe(l)
    const noRuns: Task = { ...T(), runs: [] }
    const noRunsList = [noRuns]
    expect(labelLastRun(noRunsList, 't1', 'x', 1)).toBe(noRunsList)
    expect(noRunsList[0]!.runs).toEqual([])
    const long = labelLastRun(l, 't1', 'a'.repeat(100), 12)
    expect(long[0]!.runs[0]!.label).toBe('a'.repeat(TASK_RUN_LABEL_MAX))
  })

  it('读档清洗：label 折空白截 80；非字符串 / 空丢弃不丢 run', () => {
    const base = newTask('x', 't1', 1)
    const doc = JSON.parse(serializeTasks([base]))
    doc.tasks[0].runs[0].label = '  第 1 步 ·   搜一搜 '
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.label).toBe('第 1 步 · 搜一搜')
    doc.tasks[0].runs[0].label = 123
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.label).toBeUndefined()
    doc.tasks[0].runs[0].label = '   '
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.label).toBeUndefined()
    doc.tasks[0].runs[0].label = 'b'.repeat(TASK_RUN_LABEL_MAX + 5)
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.label).toBe('b'.repeat(TASK_RUN_LABEL_MAX))
  })
})

describe('Loop v2 checkpoint：工具续轮前的中间态（待回灌工具结果）', () => {
  const cp = (over: Record<string, unknown> = {}) => ({
    round: 2,
    pending: ['调用「x」：ok'],
    at: 10,
    ...over,
  })

  it('set / clear：只写最近一次 run；找不到任务 / 无 run / 没有 checkpoint → 原引用', () => {
    const list = [newTask('x', 't1', 1), newTask('y', 't2', 1)]
    const l = setRunCheckpoint(list, 't1', cp())
    expect(l[1]).toBe(list[1])
    expect(l[0]!.runs[0]!.checkpoint).toEqual(cp())
    expect(l[0]!.updatedAt).toBe(10)
    expect(setRunCheckpoint(l, 'nope', cp())).toBe(l)
    const noRuns: Task = { ...T(), runs: [] }
    const nr = [noRuns]
    expect(setRunCheckpoint(nr, 't1', cp())).toBe(nr)
    expect(clearRunCheckpoint(l, 'nope')).toBe(l)
    expect(clearRunCheckpoint(nr, 't1')).toBe(nr)
    const cleared = clearRunCheckpoint(l, 't1')
    expect(cleared[0]!.runs[0]!.checkpoint).toBeUndefined()
    expect('checkpoint' in cleared[0]!.runs[0]!).toBe(false)
    expect(clearRunCheckpoint(cleared, 't1')).toBe(cleared)
    const two = startRun(l, 't1', 5)
    const after = clearRunCheckpoint(two, 't1')
    expect(after[0]!.runs[0]!.checkpoint).toEqual(cp())
    expect(after[0]!.runs[1]!.checkpoint).toBeUndefined()
    const twoCleared = clearRunCheckpoint(setRunCheckpoint(two, 't1', cp()), 't1')
    expect(twoCleared[0]!.runs[0]!.checkpoint).toEqual(cp())
    expect(twoCleared[0]!.runs[1]!.checkpoint).toBeUndefined()
  })

  it('settleTask 结算时清掉 checkpoint；resumePrompt 带「第 N 轮 / M 条工具结果没回灌」', () => {
    const l = setRunCheckpoint([newTask('x', 't1', 1)], 't1', cp())
    const s = settleTask(l, 't1', 'failed', 20)
    expect(s[0]!.runs[0]!.checkpoint).toBeUndefined()
    expect(s[0]!.status).toBe('failed')
    const p = setRunCheckpoint([newTask('整理文档', 't1', 1)], 't1', cp({ round: 3, pending: ['a', 'b'] }))
    expect(resumePrompt(p[0]!)).toContain('第 3 轮')
    expect(resumePrompt(p[0]!)).toContain('2 条工具结果没回灌')
    expect(resumePrompt(newTask('整理文档', 't1', 1))).not.toContain('工具循环')
    // 旧档案没有 checkpoint（undefined）也不该炸
    expect(resumePrompt({ ...newTask('整理文档', 't1', 1), runs: [] })).not.toContain('工具循环')
  })

  it('读档清洗：坏 checkpoint 丢字段不丢 run；pending 截条数 / 每条截码点；round 钳上限', () => {
    const base = newTask('x', 't1', 1)
    const doc = JSON.parse(serializeTasks([base]))
    const run = doc.tasks[0].runs[0]
    run.checkpoint = { round: 2, pending: ['  ', 3, '调用「x」：ok'], at: 5 }
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.checkpoint).toEqual({
      round: 2,
      pending: ['调用「x」：ok'],
      at: 5,
    })
    run.checkpoint = 'nope'
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.checkpoint).toBeUndefined()
    run.checkpoint = { round: 0, pending: ['x'], at: 5 }
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.checkpoint).toBeUndefined()
    run.checkpoint = { round: 2, pending: ['x'] }
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.checkpoint).toBeUndefined()
    run.checkpoint = { pending: ['x'], at: 5 }
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.checkpoint).toBeUndefined()
    run.checkpoint = { round: 2, pending: 'x', at: 5 }
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.checkpoint).toBeUndefined()
    run.checkpoint = { round: 2, pending: ['  ', 'x'], at: 5 }
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.checkpoint!.pending).toEqual(['x'])
    run.checkpoint = { round: 2, pending: ['a'.repeat(TASK_RUN_CHECKPOINT_TEXT_MAX + 5)], at: 5 }
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.checkpoint!.pending[0]!.length).toBe(
      TASK_RUN_CHECKPOINT_TEXT_MAX,
    )
    run.checkpoint = {
      round: 2,
      pending: Array.from({ length: TASK_RUN_CHECKPOINT_MAX + 5 }, (_, i) => `p${i}`),
      at: 5,
    }
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.checkpoint!.pending).toHaveLength(
      TASK_RUN_CHECKPOINT_MAX,
    )
    run.checkpoint = { round: 2_000_000, pending: ['x'], at: 5 }
    expect(parseTasksDoc(JSON.stringify(doc))[0]!.runs[0]!.checkpoint!.round).toBe(TASK_RUN_ROUNDS_MAX)
  })

  it('checkpointRestoreText：带 round / 条数 / 每个 pending；超长截断', () => {
    const text = checkpointRestoreText(cp({ round: 3, pending: ['调用「x」：a', '调用「y」：b'] }))
    expect(text).toContain('第 3 轮')
    expect(text).toContain('下面 2 条')
    expect(text).toContain('- 调用「x」：a')
    expect(text).toContain('不要重复做')
    const long = checkpointRestoreText(cp({ pending: ['a'.repeat(TASK_RUN_CHECKPOINT_RESTORE_MAX + 100)] }))
    expect(long).toContain('已截断')
    expect(Array.from(long).length).toBeLessThan(13000)
  })

  it('F-63 checkpointAge：刚刚 / 分钟 / 小时 / 天（24h 起标 stale）/ 坏时间不猜', () => {
    const now = 1_700_000_000_000
    expect(checkpointAge(now, now)).toEqual({ text: '刚刚', stale: false })
    expect(checkpointAge(now - 5 * 60_000, now)).toEqual({ text: '5 分钟前', stale: false })
    expect(checkpointAge(now - 3 * 3600_000, now)).toEqual({ text: '3 小时前', stale: false })
    expect(checkpointAge(now - 25 * 3600_000, now)).toEqual({ text: '1 天前', stale: true })
    expect(checkpointAge(now + 60_000, now)).toEqual({ text: '刚刚', stale: false })
    expect(checkpointAge(0, now)).toEqual({ text: '记录时间未知', stale: false })
    expect(checkpointAge(Number.NaN, now)).toEqual({ text: '记录时间未知', stale: false })
    expect(checkpointAge(now, Number.NaN)).toEqual({ text: '记录时间未知', stale: false })
  })

  it('F-63 checkpointRestoreText / resumePrompt：标注年龄；超过 24h 提示可能已过期但不丢弃', () => {
    const now = 1_700_000_000_000
    const fresh = checkpointRestoreText(cp({ at: now - 2 * 3600_000 }), now)
    expect(fresh).toContain('记录于2 小时前')
    expect(fresh).not.toContain('可能已经过时')
    const stale = checkpointRestoreText(cp({ at: now - 25 * 3600_000 }), now)
    expect(stale).toContain('记录于1 天前')
    expect(stale).toContain('可能已经过时')
    expect(stale).toContain('只读工具核对当前状态')
    expect(stale).toContain('- 调用「x」：ok')

    const t = setRunCheckpoint([newTask('整理文档', 't1', 1)], 't1', cp({ at: now - 25 * 3600_000 }))
    expect(resumePrompt(t[0]!, now)).toContain('1 天前，可能已过期')
    const t2 = setRunCheckpoint([newTask('整理文档', 't1', 1)], 't1', cp({ at: now - 60_000 }))
    expect(resumePrompt(t2[0]!, now)).toContain('1 分钟前')
    expect(resumePrompt(t2[0]!, now)).not.toContain('可能已过期')
  })

  it('inheritExecutedCalls：上一 run 的幂等键并进最近一次 run（并集 / 去重）；不足两条 / 上一 run 没键 / 无新增 → 原引用', () => {
    const one = markToolCallExecuted([newTask('x', 't1', 1)], 't1', 1, 'x1', 2)
    expect(inheritExecutedCalls(one, 't1')).toBe(one)
    expect(inheritExecutedCalls(one, 'nope')).toBe(one)
    const two = startRun(one, 't1', 5)
    const after = inheritExecutedCalls(two, 't1')
    expect(after[0]!.runs[1]!.executedCalls).toEqual(['1:x1'])
    expect(inheritExecutedCalls(after, 't1')).toBe(after)
    const other = newTask('y', 't2', 1)
    const withOther = inheritExecutedCalls([...two, other], 't1')
    expect(withOther[1]).toBe(other)
    expect(withOther[0]!.runs[1]!.executedCalls).toEqual(['1:x1'])
    const withCur = markToolCallExecuted(two, 't1', 2, 'y2', 3)
    const merged = inheritExecutedCalls(withCur, 't1')
    expect(merged[0]!.runs[1]!.executedCalls).toEqual(['2:y2', '1:x1'])
    const plain = startRun([newTask('x', 't1', 1)], 't1', 5)
    expect(inheritExecutedCalls(plain, 't1')).toBe(plain)
  })

  it('toolCallSigKey：同名同参数（键序无关）= 同签名；数组保序；nullish 当 {}；序列化不了折 {}', () => {
    expect(toolCallSigKey('todo_add', { a: 1, b: 2 })).toBe(toolCallSigKey('todo_add', { b: 2, a: 1 }))
    expect(toolCallSigKey('todo_add', { a: 1 })).not.toBe(toolCallSigKey('todo_remove', { a: 1 }))
    expect(toolCallSigKey('x', [1, 2])).not.toBe(toolCallSigKey('x', [2, 1]))
    expect(toolCallSigKey('x', undefined)).toBe(toolCallSigKey('x', {}))
    expect(toolCallSigKey('x', null)).toBe(toolCallSigKey('x', {}))
    expect(toolCallSigKey('x', () => 1)).toBe(toolCallSigKey('x', {}))
    const cyc: Record<string, unknown> = { a: 1 }
    cyc.self = cyc
    expect(toolCallSigKey('x', cyc)).toBe(toolCallSigKey('x', {}))
    expect(toolCallSigKey('x', { a: [1, { b: 2 }], n: null })).toContain('sig:x#')
    // F-62：旧 32 位键保持旧格式（升级前的落盘键仍可匹配）；新键更长且与旧键不同
    expect(toolCallLegacySigKey('todo_add', { a: 1, b: 2 })).toBe('sig:todo_add#n1uf6j')
    expect(toolCallLegacySigKey('todo_add', { b: 2, a: 1 })).toBe(toolCallLegacySigKey('todo_add', { a: 1, b: 2 }))
    expect(toolCallLegacySigKey('todo_add', { a: 1 })).not.toBe(toolCallLegacySigKey('todo_remove', { a: 1 }))
    expect(toolCallSigKey('todo_add', { a: 1, b: 2 })).not.toBe(toolCallLegacySigKey('todo_add', { a: 1, b: 2 }))
    expect(toolCallSigKey('todo_add', { a: 1, b: 2 }).length).toBeGreaterThan(
      toolCallLegacySigKey('todo_add', { a: 1, b: 2 }).length,
    )
  })

  it('markToolSigExecuted：并进 executedCalls 环形；空 / 超长 / 找不到 / 无 run / 重复 → 原引用', () => {
    const one = markToolSigExecuted([newTask('x', 't1', 1)], 't1', 'sig:x#abc', 5)
    expect(one[0]!.runs[0]!.executedCalls).toEqual(['sig:x#abc'])
    expect(markToolSigExecuted(one, 't1', 'sig:x#abc', 6)).toBe(one)
    expect(markToolSigExecuted(one, 'nope', 'sig:x#abc', 6)).toBe(one)
    expect(markToolSigExecuted(one, 't1', '', 6)).toBe(one)
    expect(markToolSigExecuted(one, 't1', 'k'.repeat(TASK_RUN_EXECUTED_KEY_MAX + 1), 6)).toBe(one)
    const noRuns = [{ ...T(), runs: [] }]
    expect(markToolSigExecuted(noRuns, 't1', 'sig:x#abc', 6)).toBe(noRuns)
    const two = startRun(one, 't1', 5)
    const m = markToolSigExecuted(two, 't1', 'sig:y#def', 7)
    expect(m[0]!.runs[0]!.executedCalls).toEqual(['sig:x#abc'])
    expect(m[0]!.runs[1]!.executedCalls).toEqual(['sig:y#def'])
    const other = newTask('y', 't2', 1)
    const withOther = markToolSigExecuted([...one, other], 't1', 'sig:z#ghi', 9)
    expect(withOther[1]).toBe(other)
    expect(withOther[0]!.runs[0]!.executedCalls).toEqual(['sig:x#abc', 'sig:z#ghi'])
  })
})
