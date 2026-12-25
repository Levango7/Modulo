/**
 * 「资料」的共享状态（PR-F1）：左栏列它、聊天里 `@` 它 —— 两处必须同一份。
 *
 * 与 `useAiSessions` 同一手法：薄薄一层 API 管落盘与响应式，判定全在 `knowledge.ts`
 * 的纯函数里（那半不开浏览器也能断言）。落盘走 `StorageAdapter` —— 与卡片数据、
 * AI 配置同一条闸门，测试可以给内存实现，桌面/网页各走各的真实实现。
 *
 * F-37：桌面端把 add / editText / remove / clearAll / replaceAll 的校验与落盘下沉到
 * Rust 命令（`knowledge_*`），Rust 为权威、前端只保留异步镜像；web / 单测仍走本地
 * `createKnowledge`。命令返回形状 `{docs, rejected}` 与纯层同口径。
 */
import { ref, type Ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { StorageAdapter } from './store'
import {
  addDocs,
  editDocText,
  KNOWLEDGE_DOC_KEY,
  parseKnowledge,
  removeDoc,
  serializeKnowledge,
  type KnowledgeDoc,
  type PickedDoc,
} from './knowledge'

export interface KnowledgeResult {
  docs: KnowledgeDoc[]
  rejected: string[]
}

export interface KnowledgeBridge {
  add(picked: readonly PickedDoc[]): Promise<KnowledgeResult>
  editText(id: string, text: string): Promise<KnowledgeResult>
  remove(id: string): Promise<KnowledgeResult>
  clearAll(): Promise<KnowledgeResult>
  replaceAll(docs: readonly KnowledgeDoc[]): Promise<KnowledgeResult>
}

export interface KnowledgeApi {
  docs: Ref<KnowledgeDoc[]>
  /** 入库并落盘；**拒收理由逐条回给调用方**（界面负责说出来） */
  add(picked: readonly PickedDoc[]): Promise<string[]>
  /** F-26：改正文；拒收理由逐条回给调用方，空数组 = 改好了 */
  editText(id: string, text: string): Promise<string[]>
  /** F-28：整份替换并落盘（撤销 / 重做回填用；清洗仍走 serialize→parse） */
  replaceAll(list: readonly KnowledgeDoc[]): Promise<void>
  remove(id: string): Promise<void>
  clearAll(): Promise<void>
}

/** 本地 / web 实现：判定在 `knowledge.ts` 纯层，落盘走 StorageAdapter（单测与网页版）。 */
export function createKnowledge(storage: StorageAdapter): KnowledgeApi {
  // 盘上的文档不可信：解析与逐条清洗都在 parseKnowledge 里（坏条目丢弃，不整份报废）
  const docs = ref<KnowledgeDoc[]>(parseKnowledge(storage.get(KNOWLEDGE_DOC_KEY)))
  const save = (): void => storage.set(KNOWLEDGE_DOC_KEY, serializeKnowledge(docs.value))
  return {
    docs,
    async add(picked) {
      const before = docs.value.length
      const r = addDocs(docs.value, picked, Date.now())
      docs.value = r.docs
      // 有实际入库才落盘（一次全是拒收的导入不必空写一遍）
      if (docs.value.length !== before) save()
      return r.rejected
    },
    async editText(id, text) {
      const r = editDocText(docs.value, id, text)
      if (!r.rejected.length) {
        docs.value = r.docs
        save()
      }
      return r.rejected
    },
    async replaceAll(list) {
      docs.value = parseKnowledge(serializeKnowledge(list))
      save()
    },
    async remove(id) {
      docs.value = removeDoc(docs.value, id)
      save()
    },
    async clearAll() {
      docs.value = []
      save()
    },
  }
}

/** 桌面端 Rust 命令桥（字面 invoke —— `scripts/cmd-surface.mjs` 只认字面）。 */
export const tauriKnowledgeBridge: KnowledgeBridge = {
  add: (picked) => invoke<KnowledgeResult>('knowledge_add', { picked }),
  editText: (id, text) => invoke<KnowledgeResult>('knowledge_edit', { id, text }),
  remove: (id) => invoke<KnowledgeResult>('knowledge_remove', { id }),
  clearAll: () => invoke<KnowledgeResult>('knowledge_clear'),
  replaceAll: (docs) => invoke<KnowledgeResult>('knowledge_replace', { docs }),
}

function normalizeDocs(raw: unknown): KnowledgeDoc[] {
  const docs =
    raw && typeof raw === 'object' && 'docs' in raw
      ? (raw as { docs?: unknown }).docs
      : undefined
  return parseKnowledge(JSON.stringify({ docs: Array.isArray(docs) ? docs : [] }))
}

function rejectedOf(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object' || !('rejected' in raw)) return []
  const list = (raw as { rejected?: unknown }).rejected
  return Array.isArray(list) ? list.map(String) : []
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** F-37：桌面端实现 —— 写与校验都在 Rust，前端只镜像返回的权威 docs。 */
export function createKnowledgeRemote(
  storage: Pick<StorageAdapter, 'get'>,
  bridge: KnowledgeBridge = tauriKnowledgeBridge,
): KnowledgeApi {
  const docs = ref<KnowledgeDoc[]>(parseKnowledge(storage.get(KNOWLEDGE_DOC_KEY)))
  const sync = (raw: unknown): void => {
    docs.value = normalizeDocs(raw)
  }
  return {
    docs,
    async add(picked) {
      try {
        const raw = await bridge.add(picked)
        sync(raw)
        return rejectedOf(raw)
      } catch (e) {
        return [errText(e)]
      }
    },
    async editText(id, text) {
      try {
        const raw = await bridge.editText(id, text)
        sync(raw)
        return rejectedOf(raw)
      } catch (e) {
        return [errText(e)]
      }
    },
    async replaceAll(list) {
      try {
        sync(await bridge.replaceAll(list))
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
    async clearAll() {
      try {
        sync(await bridge.clearAll())
      } catch {
        // 写失败时保持旧镜像
      }
    },
  }
}
