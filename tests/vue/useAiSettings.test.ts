import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { memoryStorage } from '../../src/vue/store'
import {
  AI_DOC_KEY,
  serializeAiDoc,
  type AiBudgetConfig,
  type AiProvider,
} from '../../src/vue/aiSettings'
import {
  createAiSettings,
  createAiSettingsRemote,
  tauriAiSettingsBridge,
  type AiSettingsBridge,
} from '../../src/vue/useAiSettings'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => ({ providers: [], autoCorrect: false, budget: {} })),
}))

const p = (over: Partial<AiProvider> = {}): AiProvider => ({
  id: 'p-1',
  kind: 'openai-compatible',
  baseUrl: 'https://api.example.com/v1',
  model: 'gpt-4o-mini',
  supportsTools: false,
  ...over,
})

describe('F-41：useAiSettings 本地实现', () => {
  it('构造读档；save 落盘并同步解析后的 refs', async () => {
    const storage = memoryStorage()
    storage.set(AI_DOC_KEY, serializeAiDoc([p()], true, { globalTokenBudget: 500 }))
    const api = createAiSettings(storage)
    expect(api.providers.value.map((x) => x.id)).toEqual(['p-1'])
    expect(api.autoCorrect.value).toBe(true)
    expect(await api.save([p({ id: 'p-2', historyChars: 16000 })], false, { taskTokenBudget: 2000 })).toBeNull()
    expect(api.providers.value.map((x) => x.id)).toEqual(['p-2'])
    expect(api.providers.value[0]!.historyChars).toBe(16000)
    expect(api.autoCorrect.value).toBe(false)
    expect(api.budget.value.taskTokenBudget).toBe(2000)
    expect(storage.get(AI_DOC_KEY)).toContain('p-2')
  })
})

describe('F-41：useAiSettings 桌面端实现', () => {
  const result = (over: Partial<{ providers: AiProvider[]; autoCorrect: boolean; budget: AiBudgetConfig }> = {}) => ({
    providers: [],
    autoCorrect: false,
    budget: {},
    ...over,
  })
  const bridgeOf = (over: Partial<AiSettingsBridge> = {}): AiSettingsBridge => ({
    save: async () => result(),
    ...over,
  })

  it('初始镜像读 storage；save 走 bridge 并同步权威文档', async () => {
    const storage = memoryStorage()
    storage.set(AI_DOC_KEY, serializeAiDoc([p()], true, { globalTokenBudget: 100 }))
    const calls: unknown[] = []
    const bridge = bridgeOf({
      save: async (list, ac, bg) => {
        calls.push([list.length, ac, bg])
        return result({
          providers: [p({ id: 'p-2', tokenBudget: 500, contextWindow: 128000, maxOutputTokens: 4096 })],
          autoCorrect: true,
          budget: { globalTokenBudget: 2000 },
        })
      },
    })
    const api = createAiSettingsRemote(storage, bridge)
    expect(api.providers.value.map((x) => x.id)).toEqual(['p-1'])
    expect(await api.save([p()], false, { globalTokenBudget: 200 })).toBeNull()
    expect(api.providers.value.map((x) => x.id)).toEqual(['p-2'])
    expect(api.providers.value[0]!.tokenBudget).toBe(500)
    expect(api.providers.value[0]!.contextWindow).toBe(128000)
    expect(api.providers.value[0]!.maxOutputTokens).toBe(4096)
    expect(api.autoCorrect.value).toBe(true)
    expect(api.budget.value.globalTokenBudget).toBe(2000)
    expect(calls).toEqual([[1, false, { globalTokenBudget: 200 }]])
  })

  it('bridge 抛错转文案且不脏旧镜像；字面 invoke 参数与坏响应兜底', async () => {
    const storage = memoryStorage()
    storage.set(AI_DOC_KEY, serializeAiDoc([p()], false, { taskTokenBudget: 300 }))
    const bad = createAiSettingsRemote(storage, bridgeOf({
      save: async () => {
        throw new Error('磁盘只读')
      },
    }))
    expect(await bad.save([], false, {})).toBe('磁盘只读')
    expect(bad.providers.value.map((x) => x.id)).toEqual(['p-1'])
    const bad2 = createAiSettingsRemote(storage, bridgeOf({
      save: async () => {
        throw '坏字符串'
      },
    }))
    expect(await bad2.save([], false, {})).toBe('坏字符串')

    const weird = createAiSettingsRemote(storage, bridgeOf({
      save: async () => null as never,
    }))
    expect(await weird.save([p()], true, {})).toBeNull()
    expect(weird.providers.value).toEqual([])
    expect(weird.autoCorrect.value).toBe(false)
    expect(weird.budget.value).toEqual({})

    const weird2 = createAiSettingsRemote(storage, bridgeOf({
      save: async () => ({ providers: 'no', autoCorrect: 'yes', budget: 'no' }) as never,
    }))
    expect(await weird2.save([], false, {})).toBeNull()
    expect(weird2.providers.value).toEqual([])

    const inv = vi.mocked(invoke)
    inv.mockReset()
    inv.mockResolvedValue(result({ providers: [p()], autoCorrect: true, budget: { globalTokenBudget: 100 } }))
    await tauriAiSettingsBridge.save([p()], true, { globalTokenBudget: 100 })
    expect(inv.mock.calls[0]).toEqual([
      'ai_settings_save',
      { providers: [p()], autoCorrect: true, budget: { globalTokenBudget: 100 } },
    ])
    const def = createAiSettingsRemote(storage)
    expect(await def.save([p()], true, {})).toBeNull()
    expect(def.providers.value.map((x) => x.id)).toEqual(['p-1'])
  })
})
