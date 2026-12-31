import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { cleanAppearance, DEFAULT_APPEARANCE, type Appearance } from '../../src/vue/appearance'
import {
  APPEARANCE_KEY,
  cleanAuthoritative,
  useAppearance,
  type AppearanceBridge,
} from '../../src/vue/useAppearance'
import { memoryStorage } from '../../src/vue/store'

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

function stubDom(): {
  dataset: Record<string, string>
  styleProps: Map<string, string>
} {
  const styleProps = new Map<string, string>()
  const dataset: Record<string, string> = {}
  const el = {
    dataset,
    style: {
      setProperty: (key: string, value: string): void => void styleProps.set(key, value),
      removeProperty: (key: string): void => void styleProps.delete(key),
    },
  }
  vi.stubGlobal('document', { documentElement: el })
  return { dataset, styleProps }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('cleanAppearance', () => {
  it('合法快照原样返回；任何字段非法都返回 null', () => {
    expect(cleanAppearance({ skin: 'glass', mode: 'dark', accent: '#0D9488' })).toEqual({
      skin: 'glass',
      mode: 'dark',
      accent: '#0D9488',
    })
    expect(cleanAppearance({ skin: 'aurora', mode: 'system', accent: 'auto' })).toEqual(DEFAULT_APPEARANCE)
    for (const bad of [
      null,
      'x',
      [],
      {},
      { skin: 'nope', mode: 'system', accent: 'auto' },
      { skin: 'aurora', mode: 'sepia', accent: 'auto' },
      { skin: 'aurora', mode: 'dark', accent: '#fff' },
      { skin: 'aurora', mode: 'dark', accent: 'red; } body{}' },
    ]) {
      expect(cleanAppearance(bad), JSON.stringify(bad)).toBeNull()
    }
  })

  it('cleanAuthoritative 是同一道守卫', () => {
    expect(cleanAuthoritative({ skin: 'ink', mode: 'light', accent: 'auto' })?.skin).toBe('ink')
    expect(cleanAuthoritative({ skin: 'ink', mode: 'light' })).toBeNull()
  })
})

describe('useAppearance（本地 storage 路径）', () => {
  it('初始化应用 DOM 并落盘，set 更新 DOM/存储；非法 patch 不生效', () => {
    const { dataset, styleProps } = stubDom()
    const storage = memoryStorage()
    const scope = effectScope()
    const written: string[] = []
    const api = scope.run(() => useAppearance(storage, { onWritten: (v) => written.push(v) }))!

    expect(dataset.skin).toBe('aurora')
    expect(dataset.theme).toBe('light')
    expect(styleProps.has('--accent')).toBe(false)
    expect(JSON.parse(storage.get(APPEARANCE_KEY)!)).toEqual(DEFAULT_APPEARANCE)

    api.set({ skin: 'glass', mode: 'dark', accent: '#0d9488' })
    expect(api.state.value).toEqual({ skin: 'glass', mode: 'dark', accent: '#0d9488' })
    expect(dataset.skin).toBe('glass')
    expect(dataset.theme).toBe('dark')
    expect(styleProps.get('--accent')).toBe('#0d9488')
    expect(JSON.parse(storage.get(APPEARANCE_KEY)!)).toEqual({ skin: 'glass', mode: 'dark', accent: '#0d9488' })

    api.set({ accent: 'auto' })
    expect(styleProps.has('--accent')).toBe(false)
    expect(api.state.value.skin).toBe('glass')

    api.set({ skin: 'nope' })
    expect(api.state.value.skin).toBe('glass')
    expect(JSON.parse(storage.get(APPEARANCE_KEY)!).skin).toBe('glass')
    // web / 本地写由 storage 包装器记同步戳，不重复调 onWritten
    expect(written).toEqual([])
    scope.stop()
  })

  it('坏存档在初始化时被清成默认并回写规范快照', () => {
    const { dataset } = stubDom()
    const storage = memoryStorage()
    storage.set(APPEARANCE_KEY, JSON.stringify({ skin: 'nope', mode: 'dark', accent: 'bad' }))
    const scope = effectScope()
    scope.run(() => useAppearance(storage))
    expect(dataset.skin).toBe('aurora')
    expect(dataset.theme).toBe('dark')
    expect(JSON.parse(storage.get(APPEARANCE_KEY)!)).toEqual({ skin: 'aurora', mode: 'dark', accent: 'auto' })
    scope.stop()
  })
})

describe('useAppearance（bridge 路径）', () => {
  it('启动即写；写链串行且只让最新一次权威回填（旧回传丢弃）', async () => {
    const { dataset } = stubDom()
    const storage = memoryStorage()
    storage.set(APPEARANCE_KEY, JSON.stringify({ skin: 'glass', mode: 'system', accent: 'auto' }))
    const pending: { snap: Appearance; d: Deferred<Appearance> }[] = []
    const bridge: AppearanceBridge = {
      save: vi.fn((snap: Appearance) => {
        const d = deferred<Appearance>()
        pending.push({ snap, d })
        return d.promise
      }) as AppearanceBridge['save'],
    }
    const errs: (string | null)[] = []
    const written: string[] = []
    const scope = effectScope()
    const api = scope.run(
      () => useAppearance(storage, { bridge, onWriteError: (m) => errs.push(m), onWritten: (v) => written.push(v) }),
    )!
    // F-59：桥写发起时同步用快照 JSON 记同步戳（不看桥有没有回）
    expect(written).toHaveLength(1)
    expect(JSON.parse(written[0]!)).toEqual({ skin: 'glass', mode: 'system', accent: 'auto' })
    await flush()

    expect(pending).toHaveLength(1)
    expect(pending[0]!.snap).toEqual({ skin: 'glass', mode: 'system', accent: 'auto' })
    // 启动写还没回：紧接着两次 set 都排队，桥只看到第一笔
    api.set({ skin: 'ink' })
    api.set({ skin: 'candy' })
    expect(written).toHaveLength(3)
    expect(JSON.parse(written[1]!)).toEqual({ skin: 'ink', mode: 'system', accent: 'auto' })
    expect(JSON.parse(written[2]!)).toEqual({ skin: 'candy', mode: 'system', accent: 'auto' })
    expect(pending).toHaveLength(1)

    // 第一笔回传（旧）触发第二笔（ink），但它已不是最新 ⇒ 权威回填应被丢弃
    pending[0]!.d.resolve({ skin: 'candy', mode: 'system', accent: 'auto' })
    await flush()
    expect(pending).toHaveLength(2)
    expect(pending[1]!.snap.skin).toBe('ink')

    // 第二笔回传（旧）触发第三笔（candy）；第三笔回传才回填
    pending[1]!.d.resolve({ skin: 'ink', mode: 'system', accent: 'auto' })
    await flush()
    expect(pending).toHaveLength(3)
    expect(pending[2]!.snap.skin).toBe('candy')
    expect(api.state.value.skin).toBe('candy')
    expect(dataset.skin).toBe('candy')

    pending[2]!.d.resolve({ skin: 'aurora', mode: 'dark', accent: '#5b5bf5' })
    await flush()
    expect(api.state.value).toEqual({ skin: 'aurora', mode: 'dark', accent: '#5b5bf5' })
    expect(dataset.skin).toBe('aurora')
    expect(dataset.theme).toBe('dark')
    // 只有最新一笔回传会报成功；旧回传直接丢弃（不骚扰错误槽）
    expect(errs).toEqual([null])

    // 桥回传坏形状：忽略，不把镜像弄脏；也不把已有错误清掉
    api.set({ skin: 'glass' })
    await flush()
    expect(written).toHaveLength(4)
    expect(JSON.parse(written[3]!)).toEqual({ skin: 'glass', mode: 'dark', accent: '#5b5bf5' })
    expect(pending).toHaveLength(4)
    pending[3]!.d.resolve({ skin: 'nope', mode: 'dark', accent: 'auto' } as unknown as Appearance)
    await flush()
    expect(api.state.value.skin).toBe('glass')
    expect(errs).toEqual([null])
    scope.stop()
  })

  it('写失败经 onWriteError 上报；下一次成功清掉', async () => {
    stubDom()
    const storage = memoryStorage()
    const pending: Deferred<Appearance>[] = []
    const bridge: AppearanceBridge = {
      save: () => {
        const d = deferred<Appearance>()
        pending.push(d)
        return d.promise
      },
    }
    const errs: (string | null)[] = []
    const scope = effectScope()
    const api = scope.run(() => useAppearance(storage, { bridge, onWriteError: (m) => errs.push(m) }))!
    await flush()
    expect(pending).toHaveLength(1)
    pending[0]!.reject(new Error('disk full'))
    await flush()
    expect(errs[0]).toContain(`「${APPEARANCE_KEY}」没能写入磁盘`)
    expect(errs[0]).toContain('disk full')
    expect(api.state.value).toEqual(DEFAULT_APPEARANCE)

    api.set({ skin: 'ink' })
    await flush()
    expect(pending).toHaveLength(2)
    pending[1]!.resolve({ skin: 'ink', mode: 'system', accent: 'auto' })
    await flush()
    expect(errs[1]).toBeNull()
    scope.stop()
  })
})
