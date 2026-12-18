/**
 * 「AI 记忆」的存储胶水（第十五笔）：盘上文档 ⇄ 界面 ref 的唯一一座桥。
 * 与 `useKnowledge` 同一条纪律：构造时读档、每次变更落盘；清洗与限长全在 `aiMemory.ts`。
 * `now` 可注入（测试用；不注入走 `Date.now`）。
 */
import { ref, type Ref } from 'vue'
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

export interface MemoryApi {
  entries: Ref<MemoryEntry[]>
  /** 记一条；**拒收理由逐条回给调用方**（界面 / 动作负责说出来），空数组 = 记下了。
   *  M1：`meta.source` 由写入口说明这条是怎么来的（AI 提议 / 手动）。 */
  add(text: string, meta?: { source?: MemorySource }): string[]
  /** F-26：改一条已有记忆的正文；拒收理由逐条回给调用方，空数组 = 改好了 */
  edit(id: string, text: string): string[]
  /** F-28：整份替换并落盘（撤销 / 重做回填用；清洗仍走 serialize→parse） */
  replaceAll(list: readonly MemoryEntry[]): void
  remove(id: string): void
}

export function createMemory(storage: StorageAdapter, now: () => number = Date.now): MemoryApi {
  // 盘上的文档不可信：解析与逐条清洗都在 parseMemoryDoc 里（坏条目丢弃，不整份报废）
  const entries = ref<MemoryEntry[]>(parseMemoryDoc(storage.get(MEMORY_DOC_KEY)))
  const save = (): void => storage.set(MEMORY_DOC_KEY, serializeMemoryDoc(entries.value))
  return {
    entries,
    add(text, meta) {
      const r = addMemory(entries.value, text, now(), meta)
      if (!r.rejected.length) {
        entries.value = r.entries
        save()
      }
      return r.rejected
    },
    edit(id, text) {
      const r = editMemory(entries.value, id, text)
      if (!r.rejected.length) {
        entries.value = r.entries
        save()
      }
      return r.rejected
    },
    replaceAll(list) {
      entries.value = parseMemoryDoc(serializeMemoryDoc(list))
      save()
    },
    remove(id) {
      entries.value = removeMemory(entries.value, id)
      save()
    },
  }
}
