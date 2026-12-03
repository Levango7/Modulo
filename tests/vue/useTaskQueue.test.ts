import { describe, expect, it } from 'vitest'
import { createTaskQueue } from '../../src/vue/useTaskQueue'
import { memoryStorage } from '../../src/vue/store'
import { TASK_QUEUE_DOC_KEY, TASK_QUEUE_MAX } from '../../src/vue/taskQueue'

const at = (s: number) => () => s * 1000
const input = (goal: string) => ({ goal, providerId: 'p1', thinking: 'off' })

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

  it('入队落盘，重开读得到；满员返回 false 且不写', () => {
    const storage = memoryStorage()
    const q = createTaskQueue(storage, at(100))
    expect(q.enqueue(input('第一件'))).toBe(true)
    const reopened = createTaskQueue(storage, at(100))
    expect(reopened.items.value).toHaveLength(1)
    expect(reopened.items.value[0]!.goal).toBe('第一件')
    for (let i = 0; i < TASK_QUEUE_MAX; i++) q.enqueue(input(`补 ${i}`))
    expect(q.items.value).toHaveLength(TASK_QUEUE_MAX)
    expect(q.enqueue(input('超了'))).toBe(false)
    expect(q.items.value).toHaveLength(TASK_QUEUE_MAX)
  })

  it('remove 落盘；takeNext 取队首并落盘，空队列返回 undefined', () => {
    const storage = memoryStorage()
    const q = createTaskQueue(storage, at(100))
    q.enqueue(input('第一件'))
    q.enqueue(input('第二件'))
    const firstId = q.items.value[0]!.id
    q.remove(firstId)
    expect(q.items.value.map((x) => x.goal)).toEqual(['第二件'])
    const reopened = createTaskQueue(storage, at(100))
    expect(reopened.items.value.map((x) => x.goal)).toEqual(['第二件'])
    const taken = q.takeNext()
    expect(taken?.goal).toBe('第二件')
    expect(q.items.value).toEqual([])
    // 取空后 paused/manual 一起归零：空队列不该留下手动暂停闩
    expect(q.paused.value).toBe(false)
    expect(q.manualPaused.value).toBe(false)
    expect(q.takeNext()).toBeUndefined()
    expect(createTaskQueue(storage, at(100)).items.value).toEqual([])
    // 删空同理
    const one = createTaskQueue(memoryStorage(), at(100))
    one.enqueue(input('唯一一条'))
    one.pause()
    expect(one.manualPaused.value).toBe(true)
    one.remove(one.items.value[0]!.id)
    expect(one.paused.value).toBe(false)
    expect(one.manualPaused.value).toBe(false)
  })

  it('pause / resume 只改内存标志，不落盘', () => {
    const storage = memoryStorage()
    const q = createTaskQueue(storage, at(100))
    q.enqueue(input('第一件'))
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
