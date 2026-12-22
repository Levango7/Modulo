/**
 * 「AI 记忆」的存储胶水（第十五笔）：盘上文档 ⇄ 界面 ref 的唯一一座桥。
 * 与 `useKnowledge` 同一条纪律：构造时读档、每次变更落盘；清洗与限长全在 `aiMemory.ts`。
 * `now` 可注入（测试用；不注入走 `Date.now`）。
 *
 * F-36：桌面端把 add / edit / remove / replace 的校验与落盘下沉到 Rust 命令
 * （`memory_add` / `memory_edit` / `memory_remove` / `memory_replace`），Rust 为权威、
 * 前端只保留镜像 ref；web 与单测仍走下面的本地 `createMemory`。四条命令的返回形状
 * 与本地纯层同口径（`{ entries, rejected }`），拒收理由仍是同一句人话。
 */
import { ref, type Ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { StorageAdapter } from './store'
import {
  addMemory,
  editMemory,
  MEMORY_DOC_KEY,
  parseMemoryDoc,
  removeMemory,
  serializeMemoryDoc,
  type MemoryEntry,
  type MemorySource,
} from './aiMemory'

export interface MemoryResult {
  entries: MemoryEntry[]
  rejected: string[]
}

export interface MemoryBridge {
  add(text: string, source?: MemorySource): Promise<MemoryResult>
  edit(id: string, text: string): Promise<MemoryResult>
  remove(id: string): Promise<MemoryResult>
  replace(entries: readonly MemoryEntry[]): Promise<MemoryResult>
}

export interface MemoryApi {
  entries: Ref<MemoryEntry[]>
  /** 记一条；**拒收理由逐条回给调用方**（界面 / 动作负责说出来），空数组 = 记下了。
   *  M1：`meta.source` 由写入口说明这条是怎么来的（AI 提议 / 手动）。 */
  add(text: string, meta?: { source?: MemorySource }): Promise<string[]>
  /** F-26：改一条已有记忆的正文；拒收理由逐条回给调用方，空数组 = 改好了 */
  edit(id: string, text: string): Promise<string[]>
  /** F-28：整份替换并落盘（撤销 / 重做回填用；清洗仍走 serialize→parse） */
  replaceAll(list: readonly MemoryEntry[]): Promise<void>
  remove(id: string): Promise<void>
}

/** 本地 / web 实现：判定在 `aiMemory.ts` 纯层，落盘走 StorageAdapter（单测与网页版）。 */
export function createMemory(storage: StorageAdapter, now: () => number = Date.now): MemoryApi {
  // 盘上的文档不可信：解析与逐条清洗都在 parseMemoryDoc 里（坏条目丢弃，不整份报废）
  const entries = ref<MemoryEntry[]>(parseMemoryDoc(storage.get(MEMORY_DOC_KEY)))
  const save = (): void => storage.set(MEMORY_DOC_KEY, serializeMemoryDoc(entries.value))
  return {
    entries,
    async add(text, meta) {
      const r = addMemory(entries.value, text, now(), meta)
      if (!r.rejected.length) {
        entries.value = r.entries
        save()
      }
      return r.rejected
    },
    async edit(id, text) {
      const r = editMemory(entries.value, id, text)
      if (!r.rejected.length) {
        entries.value = r.entries
        save()
      }
      return r.rejected
    },
    async replaceAll(list) {
      entries.value = parseMemoryDoc(serializeMemoryDoc(list))
      save()
    },
    async remove(id) {
      entries.value = removeMemory(entries.value, id)
      save()
    },
  }
}

/** 桌面端 Rust 命令桥（字面 invoke —— `scripts/cmd-surface.mjs` 只认字面）。 */
export const tauriMemoryBridge: MemoryBridge = {
  add: (text, source) =>
    invoke<MemoryResult>('memory_add', { text, ...(source ? { source } : {}) }),
  edit: (id, text) => invoke<MemoryResult>('memory_edit', { id, text }),
  remove: (id) => invoke<MemoryResult>('memory_remove', { id }),
  replace: (entries) => invoke<MemoryResult>('memory_replace', { entries }),
}

function normalizeEntries(raw: unknown): MemoryEntry[] {
  const entries =
    raw && typeof raw === 'object' && 'entries' in raw
      ? (raw as { entries?: unknown }).entries
      : undefined
  return parseMemoryDoc(JSON.stringify({ entries: Array.isArray(entries) ? entries : [] }))
}

function rejectedOf(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object' || !('rejected' in raw)) return []
  const list = (raw as { rejected?: unknown }).rejected
  return Array.isArray(list) ? list.map(String) : []
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** F-36：桌面端实现 —— 写与校验都在 Rust，前端只镜像返回的权威 entries。 */
export function createMemoryRemote(
  storage: Pick<StorageAdapter, 'get'>,
  bridge: MemoryBridge = tauriMemoryBridge,
): MemoryApi {
  const entries = ref<MemoryEntry[]>(parseMemoryDoc(storage.get(MEMORY_DOC_KEY)))
  const sync = (raw: unknown): void => {
    entries.value = normalizeEntries(raw)
  }
  const rejectOf = (raw: unknown): string[] => {
    const rejected = rejectedOf(raw)
    if (!rejected.length) sync(raw)
    return rejected
  }
  return {
    entries,
    async add(text, meta) {
      try {
        return rejectOf(await bridge.add(text, meta?.source))
      } catch (e) {
        return [errText(e)]
      }
    },
    async edit(id, text) {
      try {
        return rejectOf(await bridge.edit(id, text))
      } catch (e) {
        return [errText(e)]
      }
    },
    async replaceAll(list) {
      try {
        sync(await bridge.replace(list))
      } catch {
        // 写失败时保持旧镜像（不假装替换成功）
      }
    },
    async remove(id) {
      try {
        sync(await bridge.remove(id))
      } catch {
        // 写失败时保持旧镜像
      }
    },
  }
}
