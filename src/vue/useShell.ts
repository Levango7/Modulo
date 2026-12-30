import { ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { StorageAdapter } from './store'

/** 只有 Tauri 注入过 __TAURI_INTERNALS__ 才算跑在桌面壳里；vite dev 和 E2E 的 Chrome 都不是。 */
export const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export type ShortcutKind = 'summon' | 'ontop'

export interface ShortcutStatus {
  /** Rust 侧的稳定标识，前端按它定位某一条；label 是给人看的中文，会随文案改。 */
  kind: string
  keys: string
  label: string
  registered: boolean
}

export const SHELL_PREFS_KEY = 'modulo.shell.v1'
const KEY = SHELL_PREFS_KEY

interface Prefs {
  hideOnClose: boolean
  chords: Partial<Record<ShortcutKind, string>>
}

/** 落盘/回传的整份壳偏好（与 Rust `shell_prefs_save` 返回同形） */
export interface ShellSnapshot {
  hideOnClose: boolean
  summon?: string
  ontop?: string
}

export interface ShellBridge {
  save(snapshot: ShellSnapshot): Promise<ShellSnapshot>
}

/** 桌面端 Rust 命令桥（字面 invoke —— `scripts/cmd-surface.mjs` 只认字面）。 */
export const tauriShellBridge: ShellBridge = {
  save: (snapshot) =>
    invoke<ShellSnapshot>('shell_prefs_save', {
      hideOnClose: snapshot.hideOnClose,
      summon: snapshot.summon ?? null,
      ontop: snapshot.ontop ?? null,
    }),
}

export interface ShellOptions {
  /** 桌面端 Rust 写路径桥；不给 = 本地 storage.set（web / 单测） */
  bridge?: ShellBridge
  /** 远端写失败 / 恢复通知（App 写进 storage.error；不给 = 静默，与本地写失败由适配器报错同语义） */
  onWriteError?: (message: string | null) => void
}

/** Rust 权威快照守卫：形状不对返回 null（桥是外部输入，不信任） */
export function cleanAuthoritative(next: unknown): ShellSnapshot | null {
  if (!next || typeof next !== 'object' || Array.isArray(next)) return null
  const o = next as Record<string, unknown>
  if (typeof o.hideOnClose !== 'boolean') return null
  if (o.summon !== undefined && typeof o.summon !== 'string') return null
  if (o.ontop !== undefined && typeof o.ontop !== 'string') return null
  const out: ShellSnapshot = { hideOnClose: o.hideOnClose }
  if (typeof o.summon === 'string') out.summon = o.summon
  if (typeof o.ontop === 'string') out.ontop = o.ontop
  return out
}

export function useShell(storage: StorageAdapter, opts: ShellOptions = {}) {
  const prefs = read(storage)
  const hideOnClose = ref(prefs.hideOnClose)
  const shortcuts = ref<ShortcutStatus[]>([])
  const shortcutError = ref<string | null>(null)
  const onWriteError = opts.onWriteError ?? (() => {})
  let writeRev = 0
  let writeChain: Promise<void> = Promise.resolve()

  /** 一个 key 存两样东西，所以每次写回都必须带全字段：只写 hideOnClose 会把改键抹掉。 */
  function snapshot(): ShellSnapshot {
    const out: ShellSnapshot = { hideOnClose: prefs.hideOnClose }
    if (prefs.chords.summon !== undefined) out.summon = prefs.chords.summon
    if (prefs.chords.ontop !== undefined) out.ontop = prefs.chords.ontop
    return out
  }

  function applyAuthoritative(clean: ShellSnapshot): void {
    prefs.hideOnClose = clean.hideOnClose
    hideOnClose.value = clean.hideOnClose
    prefs.chords = {}
    if (clean.summon !== undefined) prefs.chords.summon = clean.summon
    if (clean.ontop !== undefined) prefs.chords.ontop = clean.ontop
  }

  /**
   * F-54：本地（web）保持同步 `storage.set`；桌面端经桥串行写（同一键的写按发起顺序落盘），
   * 只有最新一次写的权威回传才回填镜像，旧回传 / 旧错误丢弃；写失败经 onWriteError 上报。
   */
  function persist(): void {
    const snap = snapshot()
    const bridge = opts.bridge
    if (!bridge) {
      storage.set(KEY, JSON.stringify(snap))
      return
    }
    const rev = ++writeRev
    writeChain = writeChain
      .then(async () => {
        try {
          const authoritative = await bridge.save(snap)
          if (rev !== writeRev) return
          const clean = cleanAuthoritative(authoritative)
          if (!clean) return
          applyAuthoritative(clean)
          onWriteError(null)
        } catch (e) {
          if (rev !== writeRev) return
          onWriteError(`「${KEY}」没能写入磁盘：${String(e)}。当前改动只在内存里，重启会丢。`)
        }
      })
      .catch(() => undefined)
  }

  function push(on: boolean): void {
    if (isDesktop) void invoke('set_hide_on_close', { on }).catch(() => {})
  }

  function setHideOnClose(on: boolean): void {
    prefs.hideOnClose = on
    hideOnClose.value = on
    persist()
    push(on)
  }

  /**
   * 改键成功后才落盘：Rust 侧注册失败会自己滚回旧组合，这里若先存盘，
   * 下次启动就推一个「已知无效」的键，等于把一次失败变成长久失效。
   */
  async function setShortcut(kind: ShortcutKind, chord: string): Promise<boolean> {
    if (!isDesktop) return false
    try {
      const updated = await invoke<ShortcutStatus>('set_shortcut', { kind, chord })
      shortcuts.value = shortcuts.value.map((s) => (s.kind === kind ? updated : s))
      prefs.chords[kind] = updated.keys
      persist()
      shortcutError.value = null
      return true
    } catch (err) {
      shortcutError.value = String(err)
      return false
    }
  }

  // 启动时把持久化的开关推给 Rust：Rust 侧不落地，默认「关闭即退出」
  push(prefs.hideOnClose)
  if (isDesktop) {
    void invoke<ShortcutStatus[]>('global_shortcuts')
      .then(async (registered) => {
        shortcuts.value = registered
        // 存档里的键和 Rust 刚注册的默认键不一致 = 用户改过键，按存档覆盖回去
        for (const kind of ['summon', 'ontop'] as ShortcutKind[]) {
          const want = prefs.chords[kind]
          const cur = registered.find((s) => s.kind === kind)
          if (want && cur && want.toLowerCase() !== cur.keys.toLowerCase()) await setShortcut(kind, want)
        }
      })
      .catch(() => {})
  }

  return { hideOnClose, setHideOnClose, shortcuts, shortcutError, setShortcut }
}

function read(storage: StorageAdapter): Prefs {
  const prefs: Prefs = { hideOnClose: false, chords: {} }
  try {
    const raw = JSON.parse(storage.get(KEY) ?? '{}') as Record<string, unknown>
    prefs.hideOnClose = raw.hideOnClose === true
    for (const kind of ['summon', 'ontop'] as ShortcutKind[]) {
      const chord = raw[kind]
      if (typeof chord === 'string') prefs.chords[kind] = chord
    }
  } catch {
    // 半截写入或手改坏的存档：回落到默认值，比让启动崩掉好
  }
  return prefs
}

export type ShellApi = ReturnType<typeof useShell>
