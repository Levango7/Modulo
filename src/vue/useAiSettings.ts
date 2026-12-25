/**
 * 「AI 模型服务设置」的共享状态（F-41）：盘上文档 `ai-settings.v1` ⇄ 界面 ref 的唯一桥。
 *
 * 与 `useMemory` / `useKnowledge` 等同一纪律：构造时读档；`save` 返回给用户看的错误或 null。
 * F-41：桌面端把 provider 列表 / autoCorrect / 预算的校验与落盘下沉到 Rust 命令
 * `ai_settings_save`（Rust 为权威、前端只保留异步镜像）；web / 单测仍走本地 `createAiSettings`。
 * 密钥永不经过这份文档（仍在 `ai_set_key` 凭据库）。
 */
import { ref, type Ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { StorageAdapter } from './store'
import {
  AI_DOC_KEY,
  parseAiAutoCorrect,
  parseAiBudget,
  parseAiDoc,
  serializeAiDoc,
  type AiBudgetConfig,
  type AiProvider,
} from './aiSettings'

/** Rust `ai::settings::AiSettingsOut`（camelCase） */
export interface AiSettingsResult {
  providers: AiProvider[]
  autoCorrect: boolean
  budget: AiBudgetConfig
}

export interface AiSettingsBridge {
  save(
    providers: readonly AiProvider[],
    autoCorrect: boolean,
    budget: AiBudgetConfig,
  ): Promise<AiSettingsResult>
}

export interface AiSettingsApi {
  providers: Ref<AiProvider[]>
  autoCorrect: Ref<boolean>
  budget: Ref<AiBudgetConfig>
  /** 保存整份设置；成功返回 null，拒收 / 写失败返回**要念给用户听的那句话** */
  save(
    providers: readonly AiProvider[],
    autoCorrect: boolean,
    budget: AiBudgetConfig,
  ): Promise<string | null>
}

/** 本地 / web 实现：纯层 `serializeAiDoc` 落 StorageAdapter（单测与网页版）。 */
export function createAiSettings(storage: StorageAdapter): AiSettingsApi {
  const raw = storage.get(AI_DOC_KEY)
  const providers = ref<AiProvider[]>(parseAiDoc(raw))
  const autoCorrect = ref(parseAiAutoCorrect(raw))
  const budget = ref<AiBudgetConfig>(parseAiBudget(raw))
  const sync = (text: string): void => {
    providers.value = parseAiDoc(text)
    autoCorrect.value = parseAiAutoCorrect(text)
    budget.value = parseAiBudget(text)
  }
  return {
    providers,
    autoCorrect,
    budget,
    async save(list, ac, bg) {
      const raw = serializeAiDoc(list, ac, bg)
      storage.set(AI_DOC_KEY, raw)
      sync(raw)
      return null
    },
  }
}

/** 桌面端 Rust 命令桥（字面 invoke —— `scripts/cmd-surface.mjs` 只认字面）。 */
export const tauriAiSettingsBridge: AiSettingsBridge = {
  save: (providers, autoCorrect, budget) =>
    invoke<AiSettingsResult>('ai_settings_save', { providers, autoCorrect, budget }),
}

function docOf(raw: unknown): string {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const providers = Array.isArray(o.providers) ? o.providers : []
  const budget =
    o.budget && typeof o.budget === 'object' && !Array.isArray(o.budget)
      ? (o.budget as Record<string, unknown>)
      : {}
  return JSON.stringify({
    providers,
    autoCorrect: o.autoCorrect === true,
    globalTokenBudget: budget.globalTokenBudget,
    monthlyTokenBudget: budget.monthlyTokenBudget,
    taskTokenBudget: budget.taskTokenBudget,
  })
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** F-41：桌面端实现 —— 写与校验都在 Rust，前端只镜像返回的权威文档。 */
export function createAiSettingsRemote(
  storage: Pick<StorageAdapter, 'get'>,
  bridge: AiSettingsBridge = tauriAiSettingsBridge,
): AiSettingsApi {
  const rawInit = storage.get(AI_DOC_KEY)
  const providers = ref<AiProvider[]>(parseAiDoc(rawInit))
  const autoCorrect = ref(parseAiAutoCorrect(rawInit))
  const budget = ref<AiBudgetConfig>(parseAiBudget(rawInit))
  return {
    providers,
    autoCorrect,
    budget,
    async save(list, ac, bg) {
      try {
        const doc = docOf(await bridge.save(list, ac, bg))
        providers.value = parseAiDoc(doc)
        autoCorrect.value = parseAiAutoCorrect(doc)
        budget.value = parseAiBudget(doc)
        return null
      } catch (e) {
        return errText(e)
      }
    },
  }
}
