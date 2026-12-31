import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as E from '@levango7/engine'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

import { REGISTRY } from '../../src/vue/cardRegistry'
import { createLayoutStore, memoryStorage } from '../../src/vue/store'
import {
  cleanAuthoritative,
  SCHEMES_KEY,
  tauriSchemesBridge,
  useSchemes,
  type SchemesBridge,
} from '../../src/vue/useSchemes'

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
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0))
}

function validBook() {
  const storage = memoryStorage()
  const store = createLayoutStore({ registry: REGISTRY, storage })
  const book = E.parseBook(E.bookToJson(E.createScheme(E.emptyBook(), 's1', '工作', store.doc.value, 11)), REGISTRY).book
  const raw = JSON.parse(E.bookToJson(book)) as Record<string, unknown>
  return { storage, store, book, raw }
}

describe('F-56 cleanAuthoritative', () => {
  it('合法方案册经 parseBook 深清洗后返回；形状 / 内容 / 活动项不对返回 null', () => {
    const { book, raw } = validBook()
    expect(cleanAuthoritative(raw, REGISTRY)).toEqual(book)

    const clone = () => JSON.parse(JSON.stringify(raw)) as Record<string, unknown>
    expect(cleanAuthoritative(null, REGISTRY)).toBeNull()
    expect(cleanAuthoritative([], REGISTRY)).toBeNull()
    expect(cleanAuthoritative({ ...clone(), schemes: 'bad' }, REGISTRY)).toBeNull()
    expect(cleanAuthoritative({ ...clone(), activeId: 42 }, REGISTRY)).toBeNull()
    expect(cleanAuthoritative({ ...clone(), activeId: 'nope' }, REGISTRY)).toBeNull()

    const withSchemes = (mutate: (schemes: Record<string, unknown>[]) => void) => {
      const next = clone()
      const schemes = next.schemes as Record<string, unknown>[]
      mutate(schemes)
      return next
    }
    expect(cleanAuthoritative(withSchemes((s) => s.push(null as never)), REGISTRY)).toBeNull()
    expect(cleanAuthoritative(withSchemes((s) => s.push({ ...s[0] })), REGISTRY)).toBeNull()
    expect(cleanAuthoritative(withSchemes((s) => (s[0]!.id = '')), REGISTRY)).toBeNull()
    expect(cleanAuthoritative(withSchemes((s) => (s[0]!.name = 1)), REGISTRY)).toBeNull()
    expect(cleanAuthoritative(withSchemes((s) => (s[0]!.updatedAt = Number.NaN)), REGISTRY)).toBeNull()
    expect(cleanAuthoritative(withSchemes((s) => (s[0]!.doc = { items: 'bad' })), REGISTRY)).toBeNull()
    // 引擎 parseBook 会丢掉的未知模块 / 警告响应：整份拒绝，不拿半清洗结果覆盖内存
    expect(
      cleanAuthoritative(
        withSchemes((s) => {
          ;(s[0]!.doc as Record<string, unknown>).items = [
            { id: 'ghost', variant: 'v', x: 0, y: 0, w: 2, h: 2 },
          ]
        }),
        REGISTRY,
      ),
    ).toBeNull()
  })
})

describe('F-56 useSchemes bridge 路径', () => {
  it('tauriSchemesBridge.save 字面调 schemes_save，整份方案册传参', async () => {
    const { book } = validBook()
    invoke.mockResolvedValueOnce(book)
    await expect(tauriSchemesBridge.save(book)).resolves.toEqual(book)
    expect(invoke).toHaveBeenCalledWith('schemes_save', { book })
  })

  it('写链串行；旧回传丢弃；最新权威回填并清错误', async () => {
    const { storage, store, book } = validBook()
    const pending: { snap: E.SchemeBook; d: Deferred<E.SchemeBook> }[] = []
    const bridge: SchemesBridge = {
      save: vi.fn((snap: E.SchemeBook) => {
        const d = deferred<E.SchemeBook>()
        pending.push({ snap, d })
        return d.promise
      }) as SchemesBridge['save'],
    }
    const errs: (string | null)[] = []
    const written: string[] = []
    const api = useSchemes(store, storage, {
      bridge,
      onWriteError: (m) => errs.push(m),
      onWritten: (v) => written.push(v),
    })
    api.mergeBook(book)
    api.rename('s1', '甲')
    // F-59：桥写发起时同步用快照 JSON 记同步戳（不看桥有没有回）
    expect(written).toHaveLength(2)
    expect((JSON.parse(written[1]!) as E.SchemeBook).schemes[0]!.name).toBe('甲')
    await flush()
    expect(pending).toHaveLength(1)
    expect(pending[0]!.snap.schemes.map((s) => s.name)).toEqual(['工作'])
    expect(api.book.value.schemes.map((s) => s.name)).toEqual(['甲'])
    expect(pending).toHaveLength(1)

    // 第一笔旧回传（STALE）必须丢弃，不能覆盖内存；回传触发第二笔
    pending[0]!.d.resolve({ ...pending[0]!.snap, schemes: [{ ...pending[0]!.snap.schemes[0]!, name: 'STALE' }] })
    await flush()
    expect(pending).toHaveLength(2)
    expect(pending[1]!.snap.schemes[0]!.name).toBe('甲')
    expect(api.book.value.schemes[0]!.name).toBe('甲')
    expect(errs).toEqual([])

    // 最新权威做 trim / 截断，回填到内存并让下一次写带上权威值
    const auth = JSON.parse(JSON.stringify(pending[1]!.snap)) as E.SchemeBook
    auth.schemes[0]!.name = `  ${'字'.repeat(40)}  `
    auth.schemes[0]!.updatedAt = 42
    pending[1]!.d.resolve(auth)
    await flush()
    expect(api.book.value.schemes[0]!.name).toBe('字'.repeat(32))
    expect(api.book.value.schemes[0]!.updatedAt).toBe(42)
    expect(errs).toEqual([null])

    api.rename('s1', '后续')
    await flush()
    expect(pending).toHaveLength(3)
    expect(pending[2]!.snap.schemes[0]!.name).toBe('后续')
    expect(pending[2]!.snap.schemes[0]!.updatedAt).toBe(42)
  })

  it('写失败上报；旧失败丢弃；坏权威忽略；回调抛错不卡链；无桥保留本地同步写', async () => {
    const { storage, store, book } = validBook()
    const pending: { snap: E.SchemeBook; d: Deferred<E.SchemeBook> }[] = []
    const bridge: SchemesBridge = {
      save: vi.fn((snap: E.SchemeBook) => {
        const d = deferred<E.SchemeBook>()
        pending.push({ snap, d })
        return d.promise
      }) as SchemesBridge['save'],
    }
    const errs: (string | null)[] = []
    const api = useSchemes(store, storage, { bridge, onWriteError: (m) => errs.push(m) })
    api.mergeBook(book)
    api.rename('s1', '甲')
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
    expect(errs[0]).toContain(`「${SCHEMES_KEY}」没能写入磁盘`)
    expect(errs[0]).toContain('disk full')
    expect(api.book.value.schemes[0]!.name).toBe('甲')

    // 坏权威回传忽略、不弄脏内存
    api.rename('s1', '乙')
    await flush()
    expect(pending).toHaveLength(3)
    pending[2]!.d.resolve({
      ...pending[2]!.snap,
      schemes: [{ ...pending[2]!.snap.schemes[0]!, doc: { items: 'bad' } }],
    } as unknown as E.SchemeBook)
    await flush()
    expect(api.book.value.schemes[0]!.name).toBe('乙')
    expect(errs).toHaveLength(1)

    // 下一次成功清掉错误
    api.rename('s1', '丙')
    await flush()
    expect(pending).toHaveLength(4)
    pending[3]!.d.resolve(JSON.parse(JSON.stringify(pending[3]!.snap)) as E.SchemeBook)
    await flush()
    expect(errs).toEqual([errs[0], null])

    // 无桥（web）：同步写 storage，不走 invoke
    const local = memoryStorage()
    const localStore = createLayoutStore({ registry: REGISTRY, storage: local })
    const localWritten: string[] = []
    const localApi = useSchemes(localStore, local, { onWritten: (v) => localWritten.push(v) })
    localApi.saveAs('本地')
    expect(local.get(SCHEMES_KEY) ?? '').toContain('本地')
    expect(localWritten).toEqual([])
    expect(invoke).not.toHaveBeenCalled()

    // onWriteError 自己抛错：链尾 catch 兜住，不卡下一次写
    const pending2: Deferred<E.SchemeBook>[] = []
    const api2 = useSchemes(store, memoryStorage(), {
      bridge: {
        save: () => {
          const d = deferred<E.SchemeBook>()
          pending2.push(d)
          return d.promise
        },
      },
      onWriteError: () => {
        throw new Error('callback boom')
      },
    })
    api2.saveAs('一')
    await flush()
    pending2[0]!.reject(new Error('e1'))
    await flush()
    api2.saveAs('二')
    await flush()
    expect(pending2).toHaveLength(2)
  })
})
