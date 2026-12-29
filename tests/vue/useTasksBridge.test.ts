import { beforeEach, describe, expect, it, vi } from 'vitest'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

import { createTasks, tauriTasksBridge, type TasksBridge } from '../../src/vue/useTasks'
import { cleanAuthoritative, TASKS_DOC_KEY, type Task } from '../../src/vue/tasks'
import { memoryStorage } from '../../src/vue/store'

beforeEach(() => {
  invoke.mockReset()
})

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const at = (s: number) => () => s * 1000

function validTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    goal: '整理待办',
    createdAt: 1,
    updatedAt: 2,
    status: 'done',
    conversationId: null,
    runs: [],
    ...overrides,
  }
}

describe('F-53 cleanAuthoritative', () => {
  it('非数组 / 含坏条目 / 清洗掉条目的响应返回 null；合法数组按 recent 排序返回', () => {
    expect(cleanAuthoritative(null)).toBeNull()
    expect(cleanAuthoritative({ tasks: [] })).toBeNull()
    expect(cleanAuthoritative([{ id: 'bad' }])).toBeNull()
    expect(cleanAuthoritative([validTask(), { id: 'broken' }])).toBeNull()
    const sorted = cleanAuthoritative([validTask({ id: 'old', updatedAt: 1 }), validTask({ id: 'new', updatedAt: 5 })])
    expect(sorted?.map((t) => t.id)).toEqual(['new', 'old'])
  })
})

describe('F-53 createTasks（bridge 路径）', () => {
  it('tauriTasksBridge.save 字面调 tasks_save，整份任务数组传参', async () => {
    const snap = [validTask()]
    invoke.mockResolvedValueOnce(snap)
    await expect(tauriTasksBridge.save(snap)).resolves.toEqual(snap)
    expect(invoke).toHaveBeenCalledWith('tasks_save', { tasks: snap })
  })

  it('写链串行；旧回传丢弃；最新权威回填并清错误', async () => {
    const storage = memoryStorage()
    const pending: { snap: Task[]; d: Deferred<Task[]> }[] = []
    const bridge: TasksBridge = {
      save: vi.fn((snap: Task[]) => {
        const d = deferred<Task[]>()
        pending.push({ snap, d })
        return d.promise
      }) as TasksBridge['save'],
    }
    const errs: (string | null)[] = []
    const api = createTasks(storage, at(100), { bridge, onWriteError: (m) => errs.push(m) })
    const a = api.start('任务 A')
    const b = api.start('任务 B')
    await flush()
    expect(pending).toHaveLength(1)
    // 发起时的快照被捕获：第一笔只有 A（第二次 start 的快照排队等它）
    expect(pending[0]!.snap.map((t) => t.id)).toEqual([a.id])
    // 第一笔还没回，后续写排队，桥不并发
    expect(pending).toHaveLength(1)

    // 第一笔回传（旧）触发第二笔；第一笔权威内容应被丢弃
    pending[0]!.d.resolve([validTask({ id: 'stale', goal: '不该出现' })])
    await flush()
    expect(pending).toHaveLength(2)
    expect(pending[1]!.snap.map((t) => t.id)).toEqual([b.id, a.id])
    expect(api.tasks.value.map((t) => t.id)).toEqual([b.id, a.id])

    // 第二笔回传权威（规范化后多了空白，parse 会 trim）；任务状态被 Rust 清洗后的结果回填
    const authoritative = pending[1]!.snap.map((t) => ({
      ...t,
      goal: `  ${t.goal}  `,
      status: 'done' as const,
      runs: [],
    }))
    pending[1]!.d.resolve(authoritative)
    await flush()
    expect(api.tasks.value.map((t) => t.goal)).toEqual(['任务 B', '任务 A'])
    expect(api.tasks.value.every((t) => t.status === 'done')).toBe(true)
    expect(errs).toEqual([null])
  })

  it('写失败经 onWriteError 上报；下一次成功清掉', async () => {
    const storage = memoryStorage()
    const pending: Deferred<Task[]>[] = []
    const bridge: TasksBridge = {
      save: () => {
        const d = deferred<Task[]>()
        pending.push(d)
        return d.promise
      },
    }
    const errs: (string | null)[] = []
    const api = createTasks(storage, at(100), { bridge, onWriteError: (m) => errs.push(m) })
    api.start('失败测试')
    await flush()
    expect(pending).toHaveLength(1)
    pending[0]!.reject(new Error('disk full'))
    await flush()
    expect(errs[0]).toContain(`「${TASKS_DOC_KEY}」没能写入磁盘`)
    expect(errs[0]).toContain('disk full')
    expect(api.tasks.value).toHaveLength(1)

    api.start('恢复')
    await flush()
    expect(pending).toHaveLength(2)
    pending[1]!.resolve(JSON.parse(JSON.stringify(api.tasks.value)) as Task[])
    await flush()
    expect(errs[1]).toBeNull()
  })

  it('桥回传坏形状：忽略、不弄脏内存，也不把已有错误清掉', async () => {
    const storage = memoryStorage()
    const pending: Deferred<Task[]>[] = []
    const bridge: TasksBridge = {
      save: () => {
        const d = deferred<Task[]>()
        pending.push(d)
        return d.promise
      },
    }
    const errs: (string | null)[] = []
    const api = createTasks(storage, at(100), { bridge, onWriteError: (m) => errs.push(m) })
    api.start('坏回传')
    await flush()
    pending[0]!.resolve([{ id: 'broken' } as unknown as Task])
    await flush()
    expect(api.tasks.value).toHaveLength(1)
    expect(api.tasks.value[0]!.goal).toBe('坏回传')
    expect(errs).toEqual([])
  })

  it('旧失败被丢弃不触发错误；不给 onWriteError 时静默；回调自己抛错不会卡死写链', async () => {
    const storage = memoryStorage()
    const pending: Deferred<Task[]>[] = []
    const bridge: TasksBridge = {
      save: vi.fn(() => {
        const d = deferred<Task[]>()
        pending.push(d)
        return d.promise
      }) as TasksBridge['save'],
    }
    const errs: (string | null)[] = []
    const api = createTasks(storage, at(100), { bridge, onWriteError: (m) => errs.push(m) })
    api.start('先失败的那笔')
    api.start('后发的那笔')
    await flush()
    expect(pending).toHaveLength(1)
    pending[0]!.reject(new Error('旧错误'))
    await flush()
    // 旧回失败（rev 已过期）不报错，第二笔照常发出
    expect(errs).toEqual([])
    expect(pending).toHaveLength(2)
    pending[1]!.resolve(JSON.parse(JSON.stringify(api.tasks.value)) as Task[])
    await flush()
    expect(errs).toEqual([null])

    // 不给 onWriteError + 桥直接拒绝：静默、不卡链，下一次写仍然发出
    const storage2 = memoryStorage()
    const dead: TasksBridge = { save: vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce([]) }
    const api2 = createTasks(storage2, at(100), { bridge: dead })
    api2.start('静默失败')
    await flush()
    api2.start('还能继续')
    await flush()
    expect(dead.save).toHaveBeenCalledTimes(2)

    // onWriteError 自己抛错：链尾 catch 兜住，下一次写仍能发出
    const storage3 = memoryStorage()
    const third: TasksBridge = {
      save: vi.fn().mockRejectedValueOnce(new Error('e1')).mockResolvedValueOnce([]),
    }
    const api3 = createTasks(storage3, at(100), {
      bridge: third,
      onWriteError: () => {
        throw new Error('callback boom')
      },
    })
    api3.start('回调抛错')
    await flush()
    api3.start('继续写')
    await flush()
    expect(third.save).toHaveBeenCalledTimes(2)
  })
})
