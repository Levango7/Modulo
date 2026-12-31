import { invoke } from '@tauri-apps/api/core'
import { onScopeDispose, ref } from 'vue'
import {
  accentColor,
  cleanAppearance,
  parseAppearance,
  resolveTheme,
  type Appearance,
} from './appearance'
import type { StorageAdapter } from './store'

export const APPEARANCE_KEY = 'modulo.appearance.v1'

export interface AppearanceBridge {
  save(snapshot: Appearance): Promise<Appearance>
}

/** 桌面端 Rust 命令桥（字面 invoke —— `scripts/cmd-surface.mjs` 只认字面）。 */
export const tauriAppearanceBridge: AppearanceBridge = {
  save: (snapshot) =>
    invoke<Appearance>('appearance_save', {
      skin: snapshot.skin,
      mode: snapshot.mode,
      accent: snapshot.accent,
    }),
}

export interface AppearanceOptions {
  /** 桌面端 Rust 写路径桥；不给 = 本地 storage.set（web / 单测） */
  bridge?: AppearanceBridge
  /** 远端写失败 / 恢复通知（App 写进 storage.error；不给 = 静默，与本地写失败由适配器报错同语义） */
  onWriteError?: (message: string | null) => void
  /** F-59：桥写发起时同步记一笔（App 写进 syncStore.recordWrite；与 storage.set 包装器的乐观记戳一致） */
  onWritten?: (value: string) => void
}

/** Rust 权威快照守卫：形状/值不对返回 null（桥是外部输入，不信任） */
export function cleanAuthoritative(next: unknown): Appearance | null {
  return cleanAppearance(next)
}

export function useAppearance(storage: StorageAdapter, opts: AppearanceOptions = {}) {
  const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : null
  const state = ref<Appearance>(parseAppearance(storage.get(APPEARANCE_KEY)))
  const onWriteError = opts.onWriteError ?? (() => {})

  function applyDom(): void {
    const el = document.documentElement
    el.dataset.skin = state.value.skin
    el.dataset.theme = resolveTheme(state.value.mode, !!mq?.matches)
    const c = accentColor(state.value.accent)
    if (c) el.style.setProperty('--accent', c)
    else el.style.removeProperty('--accent')
  }

  /** 目标快照副本：写链排队期间 state 可能继续变，捕获发起时的值。 */
  const snapshot = (): Appearance => ({ skin: state.value.skin, mode: state.value.mode, accent: state.value.accent })

  /**
   * 写盘。本地（web）保持同步 storage.set；桌面端经桥串行写（同一键的写按发起顺序落盘，
   * 避免两次 invoke 并发写同一文件），只有最新一次写的权威回传才回填镜像，旧回传丢弃。
   */
  let writeRev = 0
  let writeChain: Promise<void> = Promise.resolve()
  function persist(): void {
    const snap = snapshot()
    const json = JSON.stringify(snap)
    const bridge = opts.bridge
    if (!bridge) {
      storage.set(APPEARANCE_KEY, json)
      return
    }
    const rev = ++writeRev
    opts.onWritten?.(json)
    writeChain = writeChain
      .then(async () => {
        try {
          const authoritative = await bridge.save(snap)
          if (rev !== writeRev) return
          const clean = cleanAuthoritative(authoritative)
          if (!clean) return
          const changed =
            clean.skin !== state.value.skin || clean.mode !== state.value.mode || clean.accent !== state.value.accent
          if (changed) {
            state.value = clean
            applyDom()
          }
          onWriteError(null)
        } catch (e) {
          if (rev !== writeRev) return
          onWriteError(`「${APPEARANCE_KEY}」没能写入磁盘：${String(e)}。当前改动只在内存里，重启会丢。`)
        }
      })
      .catch(() => undefined)
  }

  function apply(): void {
    applyDom()
    persist()
  }

  function set(patch: Partial<Appearance>): void {
    const next = cleanAppearance({ ...state.value, ...patch })
    if (!next) return
    state.value = next
    apply()
  }

  mq?.addEventListener('change', apply)
  onScopeDispose(() => mq?.removeEventListener('change', apply))
  apply()

  return { state, set }
}

export type AppearanceApi = ReturnType<typeof useAppearance>
