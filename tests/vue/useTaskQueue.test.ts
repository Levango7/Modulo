import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import {
  createTaskQueue,
  createTaskQueueRemote,
  tauriTaskQueueBridge,
  type TaskQueueBridge,
} from '../../src/vue/useTaskQueue'
import { memoryStorage } from '../../src/vue/store'
import { parseTaskQueueDoc, TASK_QUEUE_DOC_KEY, TASK_QUEUE_MAX, type QueuedTask } from '../../src/vue/taskQueue'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => ({ items: [], accepted: false })),
}))

const at = (s: number) => () => s * 1000
const input = (goal: string) => ({ goal, providerId: 'p1', thinking: 'off' })
const item = (over: Partial<QueuedTask> = {}): QueuedTask => ({
  id: 'q1',
  goal: '整理周报',
  providerId: 'p1',
  thinking: 'off',
  createdAt: 1,
  ...over,
})

describe('C10 useTaskQueue：读档 / 落盘', () => {
  it('空队列启动不暂停；已落盘的队列启动暂停（重启不自动跑）', () => {
    const empty = createTaskQueue(memoryStorage(), at(100))
    expect(empty.paused.value).toBe(false)
    const storage = memoryStorage()
    storage.set(
      TASK_QUEUE_DOC_KEY,
      JSON.stringify({
        schemaVersion: 1,
        items: [{ id: 'q1', goal: '整理周报', providerId: 'p1', thinking: 'off', createdAt: 1 }],
      }),
    )
    const q = createTaskQueue(storage, at(100))
    expect(q.items.value.map((x) => x.id)).toEqual(['q1'])
    expect(q.paused.value).toBe(true)
  })

  it('入队落盘，重开读得到；满员返回 false 且不写', async () => {
    const storage = memoryStorage()
    const q = createTaskQueue(storage, at(100))
    expect(await q.enqueue(input('第一件'))).toBe(true)
    const reopened = createTaskQueue(storage, at(100))
    expect(reopened.items.value).toHaveLength(1)
    expect(reopened.items.value[0]!.goal).toBe('第一件')
    for (let i = 0; i < TASK_QUEUE_MAX; i++) await q.enqueue(input(`补 ${i}`))
    expect(q.items.value).toHaveLength(TASK_QUEUE_MAX)
    expect(await q.enqueue(input('超了'))).toBe(false)
    expect(q.items.value).toHaveLength(TASK_QUEUE_MAX)
  })

  it('remove 落盘；takeNext 取队首并落盘，空队列返回 undefined', async () => {
    const storage = memoryStorage()
    const q = createTaskQueue(storage, at(100))
    await q.enqueue(input('第一件'))
    await q.enqueue(input('第二件'))
    const firstId = q.items.value[0]!.id
    await q.remove(firstId)
    expect(q.items.value.map((x) => x.goal)).toEqual(['第二件'])
    const reopened = createTaskQueue(storage, at(100))
    expect(reopened.items.value.map((x) => x.goal)).toEqual(['第二件'])
    const taken = await q.takeNext()
    expect(taken?.goal).toBe('第二件')
    expect(q.items.value).toEqual([])
    // 取空后 paused/manual 一起归零：空队列不该留下手动暂停闩
    expect(q.paused.value).toBe(false)
    expect(q.manualPaused.value).toBe(false)
    expect(await q.takeNext()).toBeUndefined()
    expect(createTaskQueue(storage, at(100)).items.value).toEqual([])
    // 删空同理
    const one = createTaskQueue(memoryStorage(), at(100))
    await one.enqueue(input('唯一一条'))
    one.pause()
    expect(one.manualPaused.value).toBe(true)
    await one.remove(one.items.value[0]!.id)
    expect(one.paused.value).toBe(false)
    expect(one.manualPaused.value).toBe(false)
  })

  it('pause / resume 只改内存标志，不落盘', async () => {
    const storage = memoryStorage()
    const q = createTaskQueue(storage, at(100))
    await q.enqueue(input('第一件'))
    q.resume()
    expect(q.paused.value).toBe(false)
    const reopened = createTaskQueue(storage, at(100))
    expect(reopened.paused.value).toBe(true)
    q.pause()
    expect(q.paused.value).toBe(true)
    expect(q.manualPaused.value).toBe(true)
    // 遮罩等自动暂停：paused 生效但不锁死「用户手动暂停」，入队可恢复
    q.resume()
    q.pause(false)
    expect(q.paused.value).toBe(true)
    expect(q.manualPaused.value).toBe(false)
    // 空队列的 pause 不锁「用户手动暂停」，否则一次导航就会吞掉未来的自动调度
    const empty = createTaskQueue(memoryStorage(), at(100))
    empty.pause()
    expect(empty.paused.value).toBe(true)
    expect(empty.manualPaused.value).toBe(false)
  })
})

describe('F-42：桌面端 Rust 队列写路径（createTaskQueueRemote）', () => {
  const result = (over: Partial<{ items: QueuedTask[]; accepted: boolean }> = {}) => ({
    items: [],
    accepted: false,
    ...over,
  })
  const bridgeOf = (over: Partial<TaskQueueBridge> = {}): TaskQueueBridge => ({
    enqueue: async () => result(),
    remove: async () => result(),
    takeNext: async () => ({ item: null, items: [] }),
    ...over,
  })

  it('初始镜像读 storage；enqueue / remove / takeNext 走 bridge 并同步权威 items', async () => {
    const storage = memoryStorage()
    storage.set(
      TASK_QUEUE_DOC_KEY,
      JSON.stringify({ schemaVersion: 1, items: [item()] }),
    )
    const calls: unknown[] = []
    const bridge = bridgeOf({
      enqueue: async (i) => {
        calls.push(['enqueue', i.goal])
        return result({ items: [item(), item({ id: 'q2', goal: '新' })], accepted: true })
      },
      remove: async (id) => {
        calls.push(['remove', id])
        return result({ items: [item({ id: 'q2', goal: '新' })], accepted: true })
      },
      takeNext: async () => {
        calls.push(['take'])
        return { item: item({ id: 'q2', goal: '新' }), items: [] }
      },
    })
    const q = createTaskQueueRemote(storage, bridge)
    expect(q.items.value.map((x) => x.id)).toEqual(['q1'])
    expect(q.paused.value).toBe(true)
    expect(await q.enqueue(input('新'))).toBe(true)
    expect(q.items.value.map((x) => x.id)).toEqual(['q1', 'q2'])
    await q.remove('q1')
    expect(q.items.value.map((x) => x.id)).toEqual(['q2'])
    const taken = await q.takeNext()
    expect(taken?.id).toBe('q2')
    expect(q.items.value).toEqual([])
    expect(q.paused.value).toBe(false)
    expect(q.manualPaused.value).toBe(false)
    expect(calls).toEqual([['enqueue', '新'], ['remove', 'q1'], ['take']])
  })

  it('bridge 抛错 / 坏响应不抛；enqueue 返回 false 且不脏旧镜像', async () => {
    const storage = memoryStorage()
    storage.set(TASK_QUEUE_DOC_KEY, JSON.stringify({ schemaVersion: 1, items: [item()] }))
    const bad = createTaskQueueRemote(storage, bridgeOf({
      enqueue: async () => {
        throw new Error('写失败')
      },
      remove: async () => {
        throw new Error('写失败')
      },
      takeNext: async () => {
        throw new Error('写失败')
      },
    }))
    expect(await bad.enqueue(input('x'))).toBe(false)
    await bad.remove('q1')
    expect(await bad.takeNext()).toBeUndefined()
    expect(bad.items.value.map((x) => x.id)).toEqual(['q1'])

    const weird = createTaskQueueRemote(storage, bridgeOf({
      enqueue: async () => null as never,
      remove: async () => ({ items: 'nope', accepted: true }) as never,
      takeNext: async () => ({} as never),
    }))
    expect(await weird.enqueue(input('x'))).toBe(false)
    await weird.remove('q1')
    expect(await weird.takeNext()).toBeUndefined()
    expect(weird.items.value).toEqual([])
  })

  it('tauriTaskQueueBridge 三条命令都走字面 invoke；省略 bridge 走默认', async () => {
    const inv = vi.mocked(invoke)
    inv.mockReset()
    inv.mockResolvedValue(result({ items: [item()], accepted: true }))
    await tauriTaskQueueBridge.enqueue({ ...input('x'), accept: { kind: 'any_tool' } })
    await tauriTaskQueueBridge.enqueue(input('y'))
    await tauriTaskQueueBridge.remove('q1')
    await tauriTaskQueueBridge.takeNext()
    expect(inv.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['taskqueue_enqueue', { goal: 'x', providerId: 'p1', thinking: 'off', accept: { kind: 'any_tool' } }],
      ['taskqueue_enqueue', { goal: 'y', providerId: 'p1', thinking: 'off', accept: null }],
      ['taskqueue_remove', { id: 'q1' }],
      ['taskqueue_take_next', undefined],
    ])
    const storage = memoryStorage()
    storage.set(TASK_QUEUE_DOC_KEY, JSON.stringify({ schemaVersion: 1, items: [item()] }))
    const def = createTaskQueueRemote(storage)
    expect(await def.enqueue(input('x'))).toBe(true)
    expect(def.items.value.map((x) => x.id)).toEqual(['q1'])
    expect(parseTaskQueueDoc(storage.get(TASK_QUEUE_DOC_KEY))).toHaveLength(1)
  })
})
