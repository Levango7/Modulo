import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as E from '@levango7/engine'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

import { REGISTRY } from '../../src/vue/cardRegistry'
import {
  cleanAuthoritativeLayout,
  createLayoutStore,
  LAYOUT_KEY,
  memoryStorage,
  tauriLayoutBridge,
  type LayoutBridge,
} from '../../src/vue/store'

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

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

function seedDoc(): E.LayoutDoc {
  const s = createLayoutStore({ registry: REGISTRY, storage: memoryStorage() })
  return s.doc.value
}

function seededStore(
  opts: {
    bridge?: LayoutBridge
    onWriteError?: (message: string | null) => void
    onWritten?: (value: string) => void
  } = {},
) {
  const storage = memoryStorage()
  storage.set(LAYOUT_KEY, E.docToJson(seedDoc()))
  const store = createLayoutStore({ registry: REGISTRY, storage, ...opts })
  return { storage, store }
}

describe('F-57 cleanAuthoritativeLayout', () => {
  it('合法版面经 parseLayout 深清洗后返回；形状 / 内容 / 行数不对返回 null', () => {
    const raw = JSON.parse(E.docToJson(seedDoc())) as Record<string, unknown>
    expect(cleanAuthoritativeLayout(raw, REGISTRY)).toEqual(E.parseLayout(JSON.stringify(raw), REGISTRY).doc)

    const clone = () => JSON.parse(JSON.stringify(raw)) as { items: Record<string, unknown>[]; rows?: unknown }
    expect(cleanAuthoritativeLayout(null, REGISTRY)).toBeNull()
    expect(cleanAuthoritativeLayout([], REGISTRY)).toBeNull()
    expect(cleanAuthoritativeLayout({ ...clone(), items: 'bad' }, REGISTRY)).toBeNull()
    expect(cleanAuthoritativeLayout({ ...clone(), rows: 'bad' }, REGISTRY)).toBeNull()

    const withItems = (mutate: (items: Record<string, unknown>[]) => void) => {
      const next = clone()
      mutate(next.items)
      return next
    }
    expect(cleanAuthoritativeLayout(withItems((items) => items.push({ id: 'ghost', variant: 'v', x: 0, y: 0, w: 2, h: 2 })), REGISTRY)).toBeNull()
    expect(cleanAuthoritativeLayout(withItems((items) => items.push({ ...items[0] })), REGISTRY)).toBeNull()
    expect(cleanAuthoritativeLayout(withItems((items) => (items[0]!.x = 'bad')), REGISTRY)).toBeNull()
    expect(cleanAuthoritativeLayout({ ...clone(), rows: [{ id: 'r1', title: '空行', y: 0 }] }, REGISTRY)).toBeNull()
  })
})

describe('F-57 useLayout bridge 路径', () => {
  it('tauriLayoutBridge.save 字面调 layout_save，整份版面传参', async () => {
    const doc = seedDoc()
    invoke.mockResolvedValueOnce(doc)
    await expect(tauriLayoutBridge.save(doc)).resolves.toEqual(doc)
    expect(invoke).toHaveBeenCalledWith('layout_save', { doc })
  })

  it('写链串行；旧回传丢弃；最新权威回填；onWritten 同步记戳；undo/redo 也走桥', async () => {
    const pending: { snap: E.LayoutDoc; d: Deferred<E.LayoutDoc> }[] = []
    const written: string[] = []
    const bridge: LayoutBridge = {
      save: vi.fn((snap: E.LayoutDoc) => {
        const d = deferred<E.LayoutDoc>()
        pending.push({ snap, d })
        return d.promise
      }) as LayoutBridge['save'],
    }
    const errs: (string | null)[] = []
    const { store } = seededStore({ bridge, onWritten: (v) => written.push(v), onWriteError: (m) => errs.push(m) })
    const itemId = store.doc.value.items[0]!.id

    store.setTitle(itemId, '甲')
    await flush()
    expect(pending).toHaveLength(1)
    expect(pending[0]!.snap.items.find((it) => it.id === itemId)?.title).toBe('甲')
    expect(written).toHaveLength(1)
    expect(written[0]).toContain('"title":"甲"')

    store.setTitle(itemId, '乙')
    await flush()
    expect(pending).toHaveLength(1)
    expect(store.doc.value.items.find((it) => it.id === itemId)?.title).toBe('乙')

    // 第一笔旧回传（STALE）必须丢弃，不能覆盖内存；回传触发第二笔
    pending[0]!.d.resolve({
      ...pending[0]!.snap,
      items: pending[0]!.snap.items.map((it) => (it.id === itemId ? { ...it, title: 'STALE' } : it)),
    })
    await flush()
    expect(pending).toHaveLength(2)
    expect(pending[1]!.snap.items.find((it) => it.id === itemId)?.title).toBe('乙')
    expect(store.doc.value.items.find((it) => it.id === itemId)?.title).toBe('乙')
    expect(errs).toEqual([])

    // 最新权威做 trim 清洗，回填到内存；下一次写带上权威值
    const auth = JSON.parse(JSON.stringify(pending[1]!.snap)) as E.LayoutDoc
    const target = auth.items.find((it) => it.id === itemId)!
    target.title = '  权威  '
    pending[1]!.d.resolve(auth)
    await flush()
    expect(store.doc.value.items.find((it) => it.id === itemId)?.title).toBe('权威')
    expect(errs).toEqual([null])

    store.setTitle(itemId, '丙')
    await flush()
    expect(pending).toHaveLength(3)
    expect(pending[2]!.snap.items.find((it) => it.id === itemId)?.title).toBe('丙')

    // undo 同样走桥
    pending[2]!.d.resolve(JSON.parse(JSON.stringify(pending[2]!.snap)) as E.LayoutDoc)
    await flush()
    store.undo()
    await flush()
    expect(pending).toHaveLength(4)
    expect(written).toHaveLength(4)
  })

  it('写失败上报；旧失败丢弃；坏权威忽略；回调抛错不卡链；无桥保留本地同步写', async () => {
    const pending: { snap: E.LayoutDoc; d: Deferred<E.LayoutDoc> }[] = []
    const bridge: LayoutBridge = {
      save: vi.fn((snap: E.LayoutDoc) => {
        const d = deferred<E.LayoutDoc>()
        pending.push({ snap, d })
        return d.promise
      }) as LayoutBridge['save'],
    }
    const errs: (string | null)[] = []
    const { store } = seededStore({ bridge, onWriteError: (m) => errs.push(m) })
    const itemId = store.doc.value.items[0]!.id
    store.setTitle(itemId, '甲')
    store.setTitle(itemId, '乙')
    await flush()
    // 第一笔（旧）失败：rev 过期，不报错，第二笔照常发出
    pending[0]!.d.reject(new Error('old fail'))
    await flush()
    expect(errs).toEqual([])
    expect(pending).toHaveLength(2)

    // 最新失败：上报错误，内存保留用户改动
    pending[1]!.d.reject(new Error('disk full'))
    await flush()
    expect(errs).toHaveLength(1)
    expect(errs[0]).toContain(`「${LAYOUT_KEY}」没能写入磁盘`)
    expect(errs[0]).toContain('disk full')
    expect(store.doc.value.items.find((it) => it.id === itemId)?.title).toBe('乙')

    // 坏权威回传忽略、不弄脏内存
    store.setTitle(itemId, '丙')
    await flush()
    expect(pending).toHaveLength(3)
    pending[2]!.d.resolve({ ...pending[2]!.snap, items: 'bad' } as unknown as E.LayoutDoc)
    await flush()
    expect(store.doc.value.items.find((it) => it.id === itemId)?.title).toBe('丙')
    expect(errs).toHaveLength(1)

    // 下一次成功清掉错误
    store.setTitle(itemId, '丁')
    await flush()
    expect(pending).toHaveLength(4)
    pending[3]!.d.resolve(JSON.parse(JSON.stringify(pending[3]!.snap)) as E.LayoutDoc)
    await flush()
    expect(errs).toEqual([errs[0], null])

    // 无桥（web）：同步写 storage，不走 invoke
    const storage = memoryStorage()
    const local = createLayoutStore({ registry: REGISTRY, storage })
    const localId = local.doc.value.items[0]!.id
    local.setTitle(localId, '本地')
    expect(storage.get(LAYOUT_KEY) ?? '').toContain('本地')
    expect(invoke).not.toHaveBeenCalled()

    // onWriteError 自己抛错：链尾 catch 兜住，不卡下一次写
    const pending2: Deferred<E.LayoutDoc>[] = []
    const { store: store2 } = seededStore({
      bridge: {
        save: () => {
          const d = deferred<E.LayoutDoc>()
          pending2.push(d)
          return d.promise
        },
      },
      onWriteError: () => {
        throw new Error('callback boom')
      },
    })
    const id2 = store2.doc.value.items[0]!.id
    store2.setTitle(id2, '一')
    await flush()
    pending2[0]!.reject(new Error('e1'))
    await flush()
    store2.setTitle(id2, '二')
    await flush()
    expect(pending2).toHaveLength(2)
  })
})
