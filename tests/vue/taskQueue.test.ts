import { describe, expect, it } from 'vitest'
import {
  cutQueueText,
  enqueueTask,
  parseTaskQueueDoc,
  peekQueuedTask,
  queueGate,
  removeQueuedTask,
  serializeTaskQueue,
  TASK_QUEUE_MAX,
  TASK_QUEUE_TEXT_MAX,
  type QueuedTask,
} from '../../src/vue/taskQueue'

const item = (id: string, goal = '整理周报'): QueuedTask => ({
  id,
  goal,
  providerId: 'p1',
  thinking: 'off',
  createdAt: 100,
})

describe('C10 任务队列纯层：解析与封顶', () => {
  it('读档：坏条目逐条丢弃，重复 id 只留第一条，超过上限截断', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      items: [
        { id: 'q1', goal: '第一', providerId: 'p1', thinking: 'off', createdAt: 1 },
        { id: 'q1', goal: '重复', providerId: 'p1', thinking: 'off', createdAt: 2 },
        { id: '', goal: '空 id', providerId: 'p1', thinking: 'off', createdAt: 3 },
        { id: 'q2', goal: '   ', providerId: 'p1', thinking: 'off', createdAt: 4 },
        { id: 'q3', goal: '缺 provider', thinking: 'off', createdAt: 5 },
        ...Array.from({ length: 10 }, (_, i) => ({
          id: `x${i}`,
          goal: `任务${i}`,
          providerId: 'p1',
          thinking: 'off',
          createdAt: 10 + i,
        })),
      ],
    })
    const out = parseTaskQueueDoc(raw)
    expect(out).toHaveLength(TASK_QUEUE_MAX)
    expect(out[0]!.id).toBe('q1')
    expect(out[0]!.goal).toBe('第一')
    expect(out.at(-1)!.id).toBe(`x${TASK_QUEUE_MAX - 2}`)
  })

  it('坏 JSON / 非对象 / 空值 ⇒ 空队列', () => {
    expect(parseTaskQueueDoc(null)).toEqual([])
    expect(parseTaskQueueDoc('{')).toEqual([])
    expect(parseTaskQueueDoc('{"items":{}}')).toEqual([])
    expect(parseTaskQueueDoc('{"items":[]}')).toEqual([])
  })

  it('序列化只写 schemaVersion + 最近上限', () => {
    const many = Array.from({ length: TASK_QUEUE_MAX + 3 }, (_, i) => item(`q${i}`))
    const doc = JSON.parse(serializeTaskQueue(many))
    expect(doc.schemaVersion).toBe(1)
    expect(doc.items).toHaveLength(TASK_QUEUE_MAX)
    expect(doc.items[0].id).toBe('q0')
  })

  it('原文按码点封顶、首尾空白裁掉', () => {
    const text = '  长'.repeat(1) + '长'.repeat(TASK_QUEUE_TEXT_MAX + 10)
    expect(Array.from(cutQueueText(text))).toHaveLength(TASK_QUEUE_TEXT_MAX)
  })

  it('F-19：验收条件随队列落盘往返，坏形状不启用', () => {
    const accept = { kind: 'any_tool' } as const
    const queued = enqueueTask([], { goal: '加待办', providerId: 'p1', thinking: 'off', accept }, 'q1', 10)
    expect(queued[0]?.accept).toEqual(accept)
    const [loaded] = parseTaskQueueDoc(serializeTaskQueue(queued))
    expect(loaded.accept).toEqual(accept)
    const raw = JSON.stringify({
      schemaVersion: 1,
      items: [{ ...item('q2'), accept: { kind: 'tool', tool: '' } }],
    })
    expect(parseTaskQueueDoc(raw)[0]?.accept).toBeUndefined()
  })
})

describe('C10 任务队列纯层：入队 / 删除 / 取队首', () => {
  it('入队 FIFO；空文 / 满员返回同一引用', () => {
    const items: QueuedTask[] = []
    const a = enqueueTask(items, { goal: '第一件', providerId: 'p1', thinking: 'off' }, 'q1', 10)
    expect(a.map((x) => x.id)).toEqual(['q1'])
    const b = enqueueTask(a, { goal: '第二件', providerId: 'p1', thinking: 'off' }, 'q2', 11)
    expect(b.map((x) => x.id)).toEqual(['q1', 'q2'])
    expect(enqueueTask(b, { goal: '   ', providerId: 'p1', thinking: 'off' }, 'q3', 12)).toBe(b)
    const full = Array.from({ length: TASK_QUEUE_MAX }, (_, i) => item(`f${i}`))
    expect(enqueueTask(full, { goal: '多一条', providerId: 'p1', thinking: 'off' }, 'q9', 13)).toBe(full)
  })

  it('删除只删指定项；找不到返回同一引用', () => {
    const list = [item('q1'), item('q2')]
    expect(removeQueuedTask(list, 'q1').map((x) => x.id)).toEqual(['q2'])
    expect(removeQueuedTask(list, 'nope')).toBe(list)
  })

  it('peek 只看队首，不改队列', () => {
    const list = [item('q1'), item('q2')]
    expect(peekQueuedTask(list)?.id).toBe('q1')
    expect(list).toHaveLength(2)
    expect(peekQueuedTask([])).toBeUndefined()
  })
})

describe('C10 任务队列纯层：调度门闩', () => {
  const base = { busy: false, loadingConversation: false, paused: false, depth: 1, resumeArmed: false }
  it('门闩可以调度；每个前置条件各有一个原因', () => {
    expect(queueGate(base)).toBeNull()
    expect(queueGate({ ...base, resumeArmed: true })).toBe('resume_armed')
    expect(queueGate({ ...base, loadingConversation: true })).toBe('loading')
    expect(queueGate({ ...base, busy: true })).toBe('busy')
    expect(queueGate({ ...base, paused: true })).toBe('paused')
    expect(queueGate({ ...base, depth: 0 })).toBe('empty')
  })

  it('优先级：有 C9 交接时不调度，哪怕同时 busy/paused', () => {
    expect(queueGate({ ...base, resumeArmed: true, busy: true, paused: true })).toBe('resume_armed')
  })
})
