import { computed, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import * as E from '@levango7/engine'
import { browserStorage, type LayoutStore } from './store'
import { downloadText, pickTextFile, stamp } from './fileIo'

export const SCHEMES_KEY = 'modulo.schemes.v1'
const KEY = SCHEMES_KEY

/** 落盘 / 回传的整份方案册（与 Rust `schemes_save` 返回同形） */
export interface SchemesBridge {
  save(book: E.SchemeBook): Promise<E.SchemeBook>
}

/** 桌面端 Rust 命令桥（字面 invoke —— `scripts/cmd-surface.mjs` 只认字面）。 */
export const tauriSchemesBridge: SchemesBridge = {
  save: (book) => invoke<E.SchemeBook>('schemes_save', { book }),
}

export interface SchemesOptions {
  /** 桌面端 Rust 写路径桥；不给 = 本地 storage.set（web / 单测） */
  bridge?: SchemesBridge
  /** 远端写失败 / 恢复通知（App 写进 storage.error；不给 = 静默，与本地写失败由适配器报错同语义） */
  onWriteError?: (message: string | null) => void
  /** F-59：桥写发起时同步记一笔（App 写进 syncStore.recordWrite；与 storage.set 包装器的乐观记戳一致） */
  onWritten?: (value: string) => void
}

/**
 * Rust 权威方案册守卫：桥是外部输入，不信任。先验形状（去重 id / 非空 doc.items /
 * 有限 updatedAt），再交给引擎 `parseBook` 做模块级深清洗；有任何 warning、丢条或
 * activeId 被改写就拒绝，不拿坏回传覆盖内存。
 */
export function cleanAuthoritative(next: unknown, reg: E.ModuleRegistry): E.SchemeBook | null {
  if (!next || typeof next !== 'object' || Array.isArray(next)) return null
  const o = next as Record<string, unknown>
  if (!Array.isArray(o.schemes)) return null
  if (o.activeId !== null && typeof o.activeId !== 'string') return null
  const seen = new Set<string>()
  for (const entry of o.schemes) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
    const e = entry as Record<string, unknown>
    if (typeof e.id !== 'string' || !e.id || seen.has(e.id)) return null
    seen.add(e.id)
    if (typeof e.name !== 'string') return null
    if (typeof e.updatedAt !== 'number' || !Number.isFinite(e.updatedAt)) return null
    const doc = e.doc
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null
    if (!Array.isArray((doc as Record<string, unknown>).items)) return null
  }
  const parsed = E.parseBook(JSON.stringify(next), reg)
  if (parsed.warnings.length || parsed.book.schemes.length !== o.schemes.length) return null
  if (parsed.book.activeId !== o.activeId) return null
  return parsed.book
}

export function useSchemes(store: LayoutStore, storage = browserStorage(), opts: SchemesOptions = {}) {
  const parsed = E.parseBook(storage.get(KEY) ?? '', store.reg)
  const book = ref<E.SchemeBook>(parsed.book)
  const notices = ref<string[]>([...parsed.warnings])

  const onWriteError = opts.onWriteError ?? (() => {})
  let writeRev = 0
  let writeChain: Promise<void> = Promise.resolve()

  /**
   * F-56：本地（web）保持同步 `storage.set`；桌面端经桥串行写（同一键的写按发起顺序落盘），
   * 只有最新一次写的权威回传才回填镜像，旧回传 / 旧错误丢弃；写失败经 onWriteError 上报。
   */
  function persist(): void {
    const bridge = opts.bridge
    const json = E.bookToJson(book.value)
    if (!bridge) {
      storage.set(KEY, json)
      return
    }
    const snap = JSON.parse(json) as E.SchemeBook
    const rev = ++writeRev
    opts.onWritten?.(json)
    writeChain = writeChain
      .then(async () => {
        try {
          const authoritative = await bridge.save(snap)
          if (rev !== writeRev) return
          const clean = cleanAuthoritative(authoritative, store.reg)
          if (!clean) return
          if (E.bookToJson(clean) !== E.bookToJson(book.value)) book.value = clean
          onWriteError(null)
        } catch (e) {
          if (rev !== writeRev) return
          onWriteError(`「${KEY}」没能写入磁盘：${String(e)}。当前改动只在内存里，重启会丢。`)
        }
      })
      .catch(() => undefined)
  }
  const newId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const active = computed(() => book.value.schemes.find((s) => s.id === book.value.activeId) ?? null)

  function saveAs(name: string) {
    book.value = E.createScheme(book.value, newId(), name || `版面 ${stamp()}`, store.doc.value, Date.now())
    notices.value = []
    persist()
  }
  /** 从零开始：建一条空白方案并立刻切过去，而不是逼用户先清空当前版面再另存 */
  function createBlank(name: string) {
    const id = newId()
    book.value = E.createBlankScheme(book.value, id, name || `空白版面 ${stamp()}`, Date.now())
    store.importJson(E.docToJson(E.emptyDoc()))
    notices.value = []
    persist()
  }
  /** 引擎在"位置没变"时返回同一个对象，正好用来跳过无意义的写盘 */
  function move(id: string, to: number) {
    const next = E.moveScheme(book.value, id, to)
    if (next === book.value) return
    book.value = next
    persist()
  }
  function overwrite() {
    if (!book.value.activeId) return
    book.value = E.updateScheme(book.value, book.value.activeId, store.doc.value, Date.now())
    persist()
  }
  function activate(id: string) {
    const s = book.value.schemes.find((q) => q.id === id)
    if (!s) return
    store.importJson(E.docToJson(s.doc))
    book.value = { ...book.value, activeId: id }
    notices.value = store.warnings.value
    persist()
  }
  function rename(id: string, name: string) {
    book.value = E.renameScheme(book.value, id, name)
    persist()
  }
  function remove(id: string) {
    book.value = E.removeScheme(book.value, id)
    persist()
  }

  /**
   * 备份恢复用：把一份已解析好的册子并进来。**复用 `mergeBooks`**（id 与重名各自加后缀），
   * 所以恢复不会覆盖用户已有的方案 —— 备份是"补齐"，不是"替换"。
   * 单测测的是引擎那条 `mergeBooks`，这里只保证胶水层不绕过它。
   */
  function mergeBook(incoming: E.SchemeBook) {
    book.value = E.mergeBooks(book.value, incoming)
    notices.value = []
    persist()
  }
  function exportCurrent() {
    downloadText(`modulo-layout-${stamp()}.json`, E.docToJson(store.doc.value))
  }
  function exportAll() {
    downloadText(`modulo-schemes-${stamp()}.json`, E.bookToJson(book.value))
  }
  async function importCurrent() {
    const raw = await pickTextFile()
    if (raw === null) return
    store.importJson(raw)
    notices.value = store.warnings.value
  }
  async function importBook() {
    const raw = await pickTextFile()
    if (raw === null) return
    const r = E.parseBook(raw, store.reg)
    book.value = E.mergeBooks(book.value, r.book)
    notices.value = r.warnings
    persist()
  }

  return { book, notices, active, saveAs, createBlank, move, overwrite, activate, rename, remove, mergeBook, exportCurrent, exportAll, importCurrent, importBook }
}

export type SchemesApi = ReturnType<typeof useSchemes>
