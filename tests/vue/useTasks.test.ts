import { describe, expect, it } from 'vitest'
import { createTasks } from '../../src/vue/useTasks'
import { memoryStorage } from '../../src/vue/store'
import { TASKS_DOC_KEY } from '../../src/vue/tasks'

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
