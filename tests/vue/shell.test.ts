import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryStorage, type StorageAdapter } from '../../src/vue/store'

/**
 * useShell 是「桌面壳才成立」的那层，headless Chrome 里 isDesktop 恒为 false，E2E 测不到。
 * 这里在 import 之前把 window 伪造成 Tauri 注入过的样子，再用假 invoke 把整条改键链路跑通。
 */
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const KEY = 'modulo.shell.v1'
const DEFAULTS = [
  { kind: 'summon', keys: 'Ctrl+Alt+M', label: '唤出 / 隐藏 Modulo', registered: true },
  { kind: 'ontop', keys: 'Ctrl+Alt+T', label: '窗口置顶', registered: true },
]

const settled = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0))
}

/** Rust 那边 set_shortcut 的返回就是这条的新状态，测试里让它照客户端给的 chord 回 */
function mockRust(rejectChord?: string) {
  invoke.mockImplementation(async (cmd: string, args?: { kind?: string; chord?: string }) => {
    if (cmd === 'global_shortcuts') return DEFAULTS.map((d) => ({ ...d }))
    if (cmd === 'set_shortcut') {
      if (rejectChord !== undefined && args?.chord === rejectChord) throw `注册 ${rejectChord} 失败（多半被别的程序占用）`
      return { kind: args?.kind, keys: args?.chord, label: '唤出 / 隐藏 Modulo', registered: true }
    }
    return undefined
  })
}

async function boot(storage: StorageAdapter) {
  const { useShell } = await import('../../src/vue/useShell')
  const shell = useShell(storage)
  await settled()
  return shell
}

beforeAll(() => {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
})

beforeEach(() => {
  invoke.mockReset()
})

describe('桌面壳设置持久化', () => {
  it('一个 key 存两样东西：拨「收进托盘」不会抹掉已改的快捷键', async () => {
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'global_shortcuts'
        ? [
            { kind: 'summon', keys: 'Ctrl+Alt+F13', label: '唤出 / 隐藏 Modulo', registered: true },
            { kind: 'ontop', keys: 'Ctrl+Alt+T', label: '窗口置顶', registered: true },
          ]
        : undefined,
    )
    const storage = memoryStorage()
    storage.set(KEY, JSON.stringify({ hideOnClose: false, summon: 'Ctrl+Alt+F13', ontop: 'Ctrl+Alt+T' }))
    const shell = await boot(storage)
    shell.setHideOnClose(true)
    const saved = JSON.parse(storage.get(KEY) ?? '{}') as Record<string, unknown>
    expect(saved.hideOnClose).toBe(true)
    expect(saved.summon).toBe('Ctrl+Alt+F13')
    expect(shell.shortcutError.value).toBeNull()
  })

  it('启动时把存档里改过的键推回 Rust（Rust 侧不落地，默认档会被重新注册）', async () => {
    mockRust()
    const storage = memoryStorage()
    storage.set(KEY, JSON.stringify({ summon: 'Ctrl+Alt+F13' }))
    await boot(storage)
    expect(invoke).toHaveBeenCalledWith('set_shortcut', { kind: 'summon', chord: 'Ctrl+Alt+F13' })
  })

  it('存档里的键和 Rust 注册的一致就不重复注册', async () => {
    mockRust()
    const storage = memoryStorage()
    storage.set(KEY, JSON.stringify({ summon: 'ctrl+alt+m' }))
    await boot(storage)
    expect(invoke.mock.calls.filter((c) => c[0] === 'set_shortcut')).toHaveLength(0)
  })

  it('改键成功后落盘，列表里那条跟着换', async () => {
    mockRust()
    const storage = memoryStorage()
    const shell = await boot(storage)
    await expect(shell.setShortcut('summon', 'Ctrl+Alt+B')).resolves.toBe(true)
    expect(shell.shortcuts.value.find((s) => s.kind === 'summon')?.keys).toBe('Ctrl+Alt+B')
    expect(JSON.parse(storage.get(KEY) ?? '{}').summon).toBe('Ctrl+Alt+B')
    expect(shell.shortcutError.value).toBeNull()
  })

  it('注册失败既不落盘也不改列表，原因留给界面显示', async () => {
    mockRust('Ctrl+Alt+B')
    const storage = memoryStorage()
    const shell = await boot(storage)
    invoke.mockClear()
    await expect(shell.setShortcut('summon', 'Ctrl+Alt+B')).resolves.toBe(false)
    expect(shell.shortcuts.value.find((s) => s.kind === 'summon')?.keys).toBe('Ctrl+Alt+M')
    expect(JSON.parse(storage.get(KEY) ?? '{}').summon).toBeUndefined()
    expect(shell.shortcutError.value).toContain('占用')
  })

  it('半截写坏的存档回落到默认值，而不是让启动崩掉', async () => {
    mockRust()
    const storage = memoryStorage()
    storage.set(KEY, '{"hideOnClose":tru')
    const shell = await boot(storage)
    expect(shell.hideOnClose.value).toBe(false)
    expect(shell.shortcuts.value.map((s) => s.kind)).toEqual(['summon', 'ontop'])
  })

  it('非桌面环境（vite dev / E2E 的 Chrome）改键直接返回 false，不冒充成功', async () => {
    mockRust()
    vi.stubGlobal('window', {})
    vi.resetModules()
    const { useShell } = await import('../../src/vue/useShell')
    const shell = useShell(memoryStorage())
    await expect(shell.setShortcut('summon', 'Ctrl+Alt+B')).resolves.toBe(false)
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
  })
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

describe('F-54 壳偏好域写路径下沉 Rust（shell_prefs_save 桥）', () => {
  it('cleanAuthoritative 严格守卫快照；tauriShellBridge 字面调 shell_prefs_save', async () => {
    const mod = await import('../../src/vue/useShell')
    expect(mod.cleanAuthoritative({ hideOnClose: true })).toEqual({ hideOnClose: true })
    expect(mod.cleanAuthoritative({ hideOnClose: false, summon: 'Ctrl+Alt+B', ontop: 'Ctrl+Alt+T' })).toEqual({
      hideOnClose: false,
      summon: 'Ctrl+Alt+B',
      ontop: 'Ctrl+Alt+T',
    })
    for (const bad of [null, [], {}, { hideOnClose: 'yes' }, { hideOnClose: true, summon: 1 }, { hideOnClose: true, ontop: null }]) {
      expect(mod.cleanAuthoritative(bad)).toBeNull()
    }
    invoke.mockResolvedValueOnce({ hideOnClose: true, summon: 'Ctrl+Alt+B' })
    await expect(mod.tauriShellBridge.save({ hideOnClose: true, summon: 'Ctrl+Alt+B' })).resolves.toEqual({
      hideOnClose: true,
      summon: 'Ctrl+Alt+B',
    })
    expect(invoke).toHaveBeenCalledWith('shell_prefs_save', {
      hideOnClose: true,
      summon: 'Ctrl+Alt+B',
      ontop: null,
    })
  })

  it('写链串行、旧回传丢弃；权威回填；写失败上报后恢复', async () => {
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'global_shortcuts' ? DEFAULTS.map((d) => ({ ...d })) : undefined,
    )
    const mod = await import('../../src/vue/useShell')
    const storage = memoryStorage()
    const pending: { snap: { hideOnClose: boolean; summon?: string; ontop?: string }; d: Deferred<{ hideOnClose: boolean; summon?: string; ontop?: string }> }[] = []
    const bridge = {
      save: (snap: { hideOnClose: boolean; summon?: string; ontop?: string }) => {
        const d = deferred<{ hideOnClose: boolean; summon?: string; ontop?: string }>()
        pending.push({ snap, d })
        return d.promise
      },
    }
    const errs: (string | null)[] = []
    const shell = mod.useShell(storage, { bridge, onWriteError: (m) => errs.push(m) })
    await settled()

    shell.setHideOnClose(true)
    shell.setHideOnClose(false)
    await settled()
    expect(pending).toHaveLength(1)
    expect(pending[0]!.snap).toEqual({ hideOnClose: true })
    // 第一笔（旧）回传带 STALE 键位：rev 过期，必须丢弃
    pending[0]!.d.resolve({ hideOnClose: true, summon: 'STALE' })
    await settled()
    expect(pending).toHaveLength(2)
    expect(pending[1]!.snap).toEqual({ hideOnClose: false })
    expect(errs).toEqual([])

    // 最新回传权威带 summon：回填后下一次写必须带上它
    pending[1]!.d.resolve({ hideOnClose: false, summon: 'Ctrl+Alt+B' })
    await settled()
    expect(errs).toEqual([null])
    shell.setHideOnClose(true)
    await settled()
    expect(pending).toHaveLength(3)
    expect(pending[2]!.snap).toEqual({ hideOnClose: true, summon: 'Ctrl+Alt+B' })

    // 失败上报
    pending[2]!.d.reject(new Error('disk full'))
    await settled()
    expect(errs[1]).toContain(`「${KEY}」没能写入磁盘`)
    expect(errs[1]).toContain('disk full')

    // 坏权威回传忽略，不覆盖内存
    shell.setHideOnClose(false)
    await settled()
    expect(pending).toHaveLength(4)
    pending[3]!.d.resolve({ hideOnClose: 'yes' } as never)
    await settled()
    expect(shell.hideOnClose.value).toBe(false)
    expect(errs).toHaveLength(2)

    // 无 onWriteError / 回调抛错不卡写链
    const storage2 = memoryStorage()
    let calls = 0
    const bridge2 = {
      save: () => {
        calls += 1
        return calls === 1 ? Promise.reject(new Error('boom')) : Promise.resolve({ hideOnClose: false })
      },
    }
    const s2 = mod.useShell(storage2, { bridge: bridge2 })
    await settled()
    s2.setHideOnClose(true)
    await settled()
    s2.setHideOnClose(false)
    await settled()
    expect(calls).toBe(2)
    const s3 = mod.useShell(memoryStorage(), {
      bridge: { save: () => Promise.reject(new Error('e')) },
      onWriteError: () => {
        throw new Error('callback boom')
      },
    })
    await settled()
    s3.setHideOnClose(true)
    await settled()
    expect(s3.hideOnClose.value).toBe(true)
  })
})
