<script setup lang="ts">
/**
 * 设置页「实验室 → AI 模型服务」（F-12 一期，设计稿 `docs/design/F-12-AI-WIRING.md`）。
 *
 * 这一块存在的理由很具体：会议详情里那个「摘要」按钮**早就在**，但它依赖一个从未被配置过
 * 的 provider —— 点下去只会得到「还没有可用的模型服务」，而设置里根本没有配的地方（死路）。
 *
 * 三条纪律：
 * 1. **打开面板零网络**：列表读的是启动时 hydrate 的镜像（`ai-settings.v1` 已登记
 *    `DATA_KEYS`），只有点「测试连接」才调 `ai_providers` —— 那条命令会对每个 provider
 *    顺序发一次 `GET /models`（各 3s），挂在挂载上等于"打开设置要等 N×3 秒"。
 * 2. **密钥只走 `ai_set_key`**：输入框是 password、存完立刻清空、界面上只有「已配置」，
 *    任何序列化路径都不碰它（`aiSettings.ts` 的文档里没有这个字段）。
 * 3. **删除先删密钥再删配置**：反过来会留下凭据库孤儿（钥匙串里永远躺着一条没人读的密钥）。
 */
import { computed, inject, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { MemoryApi } from '../useMemory'
import type { AiSessionsApi } from '../useAiSessions'
import type { AiSettingsApi } from '../useAiSettings'
import {
  addProvider,
  checkDraft,
  keySaveOutcome,
  makeProviderId,
  mergeProbe,
  providerPrice,
  PROVIDER_KINDS,
  providerHost,
  removeProvider,
  TOKEN_BUDGET_MAX,
  TOKEN_BUDGET_MIN,
  updateProvider,
  type AiBudgetConfig,
  type AiProvider,
  type ProviderDraft,
  type ProviderKind,
  type ProviderView,
} from '../aiSettings'
import { memorySourceLabel, memoryWhen } from '../aiMemory'
import {
  HISTORY_CHARS_DEFAULT,
  HISTORY_CHARS_MAX,
  HISTORY_CHARS_MIN,
} from '../historyPolicy'

interface FormState {
  /** null = 新增；否则是正在改的那条 */
  id: string | null
  kind: ProviderKind
  baseUrl: string
  model: string
  key: string
  /** 契约 §2.3：这位为真，`ai_chat` 才带 `tools`（动作提议才可能出现在回复里） */
  supportsTools: boolean
  /** C12：历史字符预算；空串 = 默认 8000。输入框里是字符串，保存时才转数字 */
  historyChars: string
  /** 上下文预算 v2：模型窗口 tokens；空串 = 不启用 token 预算 */
  contextWindow: string
  /** 上下文预算 v2：输出上限 tokens；空串 = 不设 max_tokens */
  maxOutputTokens: string
  /** F-32：单会话 token 上限；空串 = 不限 */
  tokenBudget: string
  /** F-33：是否请求流式 usage 统计（缺省 true） */
  usageStream: boolean
  /** F-34：费用估算单价（输入框字符串；空 = 未填） */
  currency: 'CNY' | 'USD'
  inputPricePerM: string
  outputPricePerM: string
  error: string | null
}

const aiSettings = inject<AiSettingsApi>('aiSettings')!
/**
 * 「AI 记忆」（第十五笔）：清单与坞共用同一份（App provide）。
 * 删除走两步（第一次只是「待确认」，第二次同一行才真删）—— 与会议记录删除同款手法。
 */
const memory = inject<MemoryApi>('memory')!
/** 只读历史用量（C4 决策：不启用自动淘汰）：会话条数来自已加载的会话清单，零 IPC */
const aiSessions = inject<AiSessionsApi | null>('aiSessions', null)
// 加载中 / 读取失败时条数未知 —— 不显示「0 条」装作读到了（reviewer I-5）
const historyCount = computed(() => {
  if (!aiSessions || aiSessions.loading.value || aiSessions.error.value) return null
  return aiSessions.items.value.length
})
const memories = computed(() => memory.entries.value)
const pendingRemove = ref<string | null>(null)
function askRemove(id: string): void {
  if (pendingRemove.value !== id) {
    pendingRemove.value = id
    return
  }
  void memory.remove(id)
  pendingRemove.value = null
}
/** F-41：provider / autoCorrect / 预算都来自 App 的共享 API（Rust 写路径落盘） */
const { providers, autoCorrect, budget } = aiSettings
const budgetDraft = ref({
  global: budget.value.globalTokenBudget === undefined ? '' : String(budget.value.globalTokenBudget),
  monthly: budget.value.monthlyTokenBudget === undefined ? '' : String(budget.value.monthlyTokenBudget),
  task: budget.value.taskTokenBudget === undefined ? '' : String(budget.value.taskTokenBudget),
})
const budgetError = ref<string | null>(null)
/** 探测结果与密钥状态：**不落盘**。它是一次探测的结果，重启后回到「未测试」，不假装记得 */
const ready = ref<Record<string, boolean>>({})
const keys = ref<Record<string, boolean>>({})
const testing = ref<string | null>(null)
const probeError = ref<Record<string, string>>({})
const notice = ref<string | null>(null)

const form = ref<FormState | null>(null)
const confirmDelete = ref<string | null>(null)
const keyOpen = ref<string | null>(null)
const keyDraft = ref('')
const keyError = ref<string | null>(null)

const kindLabel: Record<ProviderKind, string> = { 'openai-compatible': 'OpenAI 兼容', ollama: 'Ollama' }

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** AI 配置共享版本号（cron 硬化批 2）：定时页据此刷新时不响应式的 provider 镜像 */
const settingsVersion = inject<{ value: number } | null>('aiSettingsVersion', null)

async function persist(list: AiProvider[]): Promise<string | null> {
  const err = await aiSettings.save(list, autoCorrect.value, budget.value)
  if (err) return err
  if (settingsVersion) settingsVersion.value++
  return null
}

/** F-20 开关：只改顶层字段；provider 列表与预算原样写回，不碰任何配置 */
async function setAutoCorrect(e: Event): Promise<void> {
  const el = e.target as HTMLInputElement
  const next = el.checked
  const err = await aiSettings.save(providers.value, next, budget.value)
  if (err) {
    el.checked = autoCorrect.value
    notice.value = `配置保存失败：${err}`
    return
  }
  autoCorrect.value = next
  if (settingsVersion) settingsVersion.value++
}

/** F-34：保存顶层预算（空 = 不限；范围 / 整数校验与 provider token 上限同一口径） */
async function saveBudget(): Promise<void> {
  const read = (raw: string): number | undefined | 'bad' => {
    const t = raw.trim()
    if (!t) return undefined
    const n = Number(t)
    if (!Number.isInteger(n) || n < TOKEN_BUDGET_MIN || n > TOKEN_BUDGET_MAX) return 'bad'
    return n
  }
  const g = read(budgetDraft.value.global)
  const m = read(budgetDraft.value.monthly)
  const t = read(budgetDraft.value.task)
  if (g === 'bad' || m === 'bad' || t === 'bad') {
    budgetError.value = `预算需为 ${TOKEN_BUDGET_MIN}–${TOKEN_BUDGET_MAX} 的整数（留空 = 不限）`
    return
  }
  const next: AiBudgetConfig = {}
  if (g !== undefined) next.globalTokenBudget = g
  if (m !== undefined) next.monthlyTokenBudget = m
  if (t !== undefined) next.taskTokenBudget = t
  const err = await aiSettings.save(providers.value, autoCorrect.value, next)
  if (err) {
    budgetError.value = err
    return
  }
  budget.value = next
  budgetError.value = null
  if (settingsVersion) settingsVersion.value++
}

function priceText(p: AiProvider): string | null {
  const price = providerPrice(p)
  if (!price) return null
  const symbol = price.currency === 'USD' ? '$' : '¥'
  return `${symbol}${price.inputPerM} / ${symbol}${price.outputPerM} 每百万 token`
}

function openAdd(): void {
  form.value = { id: null, kind: 'openai-compatible', baseUrl: '', model: '', key: '', supportsTools: false, historyChars: '', contextWindow: '', maxOutputTokens: '', tokenBudget: '', usageStream: true, currency: 'CNY', inputPricePerM: '', outputPricePerM: '', error: null }
  notice.value = null
}

function openEdit(p: AiProvider): void {
  form.value = {
    id: p.id,
    kind: p.kind,
    baseUrl: p.baseUrl,
    model: p.model,
    key: '',
    supportsTools: p.supportsTools,
    historyChars: p.historyChars === undefined ? '' : String(p.historyChars),
    tokenBudget: p.tokenBudget === undefined ? '' : String(p.tokenBudget),
    usageStream: p.usageStream !== false,
    currency: p.currency === 'USD' ? 'USD' : 'CNY',
    inputPricePerM: p.inputPricePerM === undefined ? '' : String(p.inputPricePerM),
    outputPricePerM: p.outputPricePerM === undefined ? '' : String(p.outputPricePerM),
    contextWindow: p.contextWindow === undefined ? '' : String(p.contextWindow),
    maxOutputTokens: p.maxOutputTokens === undefined ? '' : String(p.maxOutputTokens),
    error: null,
  }
  notice.value = null
}

async function saveForm(): Promise<void> {
  const f = form.value
  if (!f) return
  const rawHistory = f.historyChars.trim()
  const historyChars = rawHistory ? Number(rawHistory) : undefined
  if (rawHistory && !Number.isFinite(historyChars)) {
    f.error = '历史预算必须是整数（留空 = 默认值）'
    return
  }
  const rawWindow = f.contextWindow.trim()
  const contextWindow = rawWindow ? Number(rawWindow) : undefined
  if (rawWindow && !Number.isFinite(contextWindow)) {
    f.error = '上下文窗口必须是整数（留空 = 不启用 token 预算）'
    return
  }
  const rawOut = f.maxOutputTokens.trim()
  const maxOutputTokens = rawOut ? Number(rawOut) : undefined
  if (rawOut && !Number.isFinite(maxOutputTokens)) {
    f.error = '输出上限必须是整数（留空 = 不设 max_tokens）'
    return
  }
  const rawTokenBudget = f.tokenBudget.trim()
  const tokenBudget = rawTokenBudget ? Number(rawTokenBudget) : undefined
  const rawInputPrice = f.inputPricePerM.trim()
  const rawOutputPrice = f.outputPricePerM.trim()
  const inputPricePerM = rawInputPrice ? Number(rawInputPrice) : undefined
  const outputPricePerM = rawOutputPrice ? Number(rawOutputPrice) : undefined
  const draft: ProviderDraft = {
    kind: f.kind,
    baseUrl: f.baseUrl,
    model: f.model,
    supportsTools: f.supportsTools,
    usageStream: f.usageStream,
    currency: f.currency,
    ...(historyChars !== undefined ? { historyChars } : {}),
    ...(tokenBudget !== undefined ? { tokenBudget } : {}),
    ...(inputPricePerM !== undefined ? { inputPricePerM } : {}),
    ...(outputPricePerM !== undefined ? { outputPricePerM } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
  }
  const bad = checkDraft(draft)
  if (bad) {
    f.error = bad
    return
  }
  const id = f.id ?? makeProviderId(Date.now(), providers.value)
  const err = await persist(
    f.id ? updateProvider(providers.value, f.id, draft) : addProvider(providers.value, id, draft),
  )
  if (err) {
    f.error = err
    return
  }
  form.value = null
  // 表单里的密钥直接交给凭据库（不经过任何序列化）。失败时配置已经存下了 ——
  // 这句要说清"哪一步没成"，不要让人以为整条配置都没保存
  if (f.key.trim()) {
    try {
      await invoke('ai_set_key', { providerId: id, key: f.key })
      keys.value = { ...keys.value, [id]: true }
    } catch (e) {
      notice.value = `配置已保存，但密钥没能存进系统凭据库：${msg(e)}`
    }
  }
}

async function saveKey(id: string, text: string): Promise<void> {
  const outcome = keySaveOutcome(text)
  if (!outcome.ok) {
    keyError.value = outcome.error
    return
  }
  try {
    await invoke('ai_set_key', { providerId: id, key: text })
    keys.value = { ...keys.value, [id]: true }
    keyDraft.value = outcome.draftAfter
    keyOpen.value = null
    keyError.value = null
  } catch (e) {
    keyError.value = `没能存进系统凭据库：${msg(e)}`
  }
}

async function removeKey(id: string): Promise<void> {
  try {
    await invoke('ai_delete_key', { providerId: id })
    keys.value = { ...keys.value, [id]: false }
    keyError.value = null
  } catch (e) {
    keyError.value = `没能从系统凭据库删掉：${msg(e)}`
  }
}

/** 二次确认：第一次点只是把按钮变成「确认删除」 */
async function removeOne(id: string): Promise<void> {
  if (confirmDelete.value !== id) {
    confirmDelete.value = id
    return
  }
  confirmDelete.value = null
  try {
    // 先删密钥（幂等），再改文档。删不掉就整条留着 —— 留着孤儿比留着一条点不动的配置更糟
    await invoke('ai_delete_key', { providerId: id })
  } catch (e) {
    notice.value = `密钥没能从系统凭据库删掉，这条配置先留着：${msg(e)}`
    return
  }
  keys.value = { ...keys.value, [id]: false }
  const err = await persist(removeProvider(providers.value, id))
  if (err) notice.value = `这条配置没删掉：${err}`
}

/**
 * 探测一条（`ai_providers` 一次探全部 —— 它没有按 id 探的入口，N 个 provider 就是 N×3s）。
 * 失败分两种：**探测不通过**（`ready:false`，是这一条的局部状态）与**命令本身失败**
 * （IPC/配置读不出来，如实摆出来，不猜原因）。
 */
async function test(id: string): Promise<void> {
  testing.value = id
  try {
    const views = await invoke<ProviderView[]>('ai_providers')
    const probe = mergeProbe(views ?? [])
    ready.value = probe.ready
    keys.value = { ...keys.value, ...probe.keys }
    const rest = { ...probeError.value }
    delete rest[id]
    probeError.value = rest
  } catch (e) {
    probeError.value = { ...probeError.value, [id]: msg(e) }
  } finally {
    testing.value = null
  }
}

const statusOf = (id: string): 'ready' | 'down' | 'untested' => {
  const r = ready.value[id]
  return r === undefined ? 'untested' : r ? 'ready' : 'down'
}

const keyLines = computed(() =>
  Object.fromEntries(
    providers.value.map((p) => [p.id, keys.value[p.id] ? '已配置' : p.kind === 'ollama' ? '通常不需要' : '未配置']),
  ),
)
</script>

<template>
  <section>
    <h3>AI 模型服务</h3>
    <p class="muted small">
      接入你自己的模型服务（OpenAI 兼容接口，或本机 Ollama）。配好之后，会议详情里的「摘要」就能用了。
      <b>密钥只存在这台机器的系统凭据管理器里</b>，不进配置文件、不进备份、不上云。
    </p>

    <p v-if="notice" class="notice" role="alert" data-ai-notice>{{ notice }}</p>

    <p v-if="historyCount !== null" class="muted small" data-ai-history-usage>
      对话历史：{{ historyCount }} 条。<b>自动清理未启用</b> —— 旧会话不会因为条数或体积被自动删除。
    </p>

    <label class="row small" data-ai-auto-correct>
      <input type="checkbox" :checked="autoCorrect" @change="setAutoCorrect" />
      <span>
        核验未通过时<b>自动补一轮</b>（默认关）。只处理「验收缺证据 / 计划未收尾」，每任务最多一次；
        写失败、工具全失败与用户停止都不重试。
      </span>
    </label>

    <div class="row small" data-ai-budget>
      <label class="field grow">
        <span>全局 token 上限（可空）</span>
        <input
          v-model="budgetDraft.global"
          type="text"
          inputmode="numeric"
          placeholder="不限"
          data-ai-global-budget
        />
      </label>
      <label class="field grow">
        <span>本月 token 上限（可空）</span>
        <input
          v-model="budgetDraft.monthly"
          type="text"
          inputmode="numeric"
          placeholder="不限"
          data-ai-monthly-budget
        />
      </label>
      <label class="field grow">
        <span>单任务 token 上限（可空）</span>
        <input
          v-model="budgetDraft.task"
          type="text"
          inputmode="numeric"
          placeholder="不限"
          data-ai-task-budget
        />
      </label>
      <button class="primary" data-ai-budget-save @click="saveBudget">保存预算</button>
    </div>
    <p v-if="budgetError" class="err" role="alert" data-ai-budget-error>{{ budgetError }}</p>
    <p class="hint" data-ai-budget-hint>
      全局 / 本月按历史里已落盘的 usage 累计，单任务按任务累计；都按 token 计，不换算货币。
      范围 {{ TOKEN_BUDGET_MIN }}–{{ TOKEN_BUDGET_MAX }}，留空 = 不限。
    </p>

    <ul v-if="providers.length" class="list">
      <li v-for="p in providers" :key="p.id" :data-provider="p.id">
        <div class="line">
          <span class="status" :data-status="statusOf(p.id)">
            <template v-if="statusOf(p.id) === 'ready'">● 可用</template>
            <template v-else-if="statusOf(p.id) === 'down'">✕ 连不上</template>
            <template v-else>○ 未测试</template>
          </span>
          <b class="host" data-provider-host>{{ providerHost(p.baseUrl) }}</b>
          <span class="kind">{{ kindLabel[p.kind] }}</span>
          <span class="grow" />
          <button :disabled="testing === p.id" data-ai-test @click="test(p.id)">
            {{ testing === p.id ? '测试中…' : '测试连接' }}
          </button>
          <button data-ai-edit @click="openEdit(p)">编辑</button>
          <button class="danger" data-ai-delete @click="removeOne(p.id)">
            {{ confirmDelete === p.id ? '确认删除' : '删除' }}
          </button>
        </div>
        <p class="meta">
          <code>{{ p.baseUrl }}</code> · <code>{{ p.model }}</code> ·
          <span data-ai-history-budget>历史预算：{{ p.historyChars ?? HISTORY_CHARS_DEFAULT }} 字符</span> ·
          <span data-ai-token-budget>token 上限：{{ p.tokenBudget ?? '不限' }}</span> ·
          <span v-if="p.usageStream === false" data-ai-usage-stream-off>usage 统计：关</span>
          <template v-if="p.usageStream === false"> ·</template>
          <span v-if="priceText(p)" data-ai-price>单价：{{ priceText(p) }}</span>
          <template v-if="priceText(p)"> ·</template>
          <span data-key-state>密钥：{{ keyLines[p.id] }}</span>
          <button class="link" data-ai-key-open @click="keyOpen = keyOpen === p.id ? null : p.id">
            {{ keyOpen === p.id ? '收起' : '设置密钥' }}
          </button>
          <button v-if="keys[p.id]" class="link" data-ai-key-clear @click="removeKey(p.id)">清除密钥</button>
        </p>
        <p v-if="probeError[p.id]" class="err" role="alert" data-ai-probe-error>{{ probeError[p.id] }}</p>
        <div v-if="keyOpen === p.id" class="keybox">
          <label class="field grow">
            <span>密钥（只写不读，存完输入框立刻清空）</span>
            <input v-model="keyDraft" type="password" autocomplete="off" data-ai-key />
          </label>
          <button class="primary" data-ai-key-save @click="saveKey(p.id, keyDraft)">保存密钥</button>
        </div>
        <p v-if="keyOpen === p.id && keyError" class="err" role="alert" data-ai-key-error>{{ keyError }}</p>
      </li>
    </ul>

    <p v-else-if="!form" class="muted small" data-ai-empty>
      还没有模型服务。填入一个 <b>OpenAI 兼容</b> 的服务地址（或本机 Ollama 的地址），密钥只存在本机凭据管理器里。
    </p>

    <div v-if="!form" class="row">
      <button class="primary" data-ai-add @click="openAdd">+ 添加模型服务</button>
    </div>

    <!-- 就地展开，不弹二级窗：设置里再套一层对话框，Esc 与焦点归属都会变得难解释 -->
    <div v-if="form" class="editor" data-ai-form>
      <div class="row">
        <label class="field">
          <span>类型</span>
          <select v-model="form.kind" data-ai-kind>
            <option v-for="k in PROVIDER_KINDS" :key="k" :value="k">{{ kindLabel[k] }}</option>
          </select>
        </label>
        <label class="field grow">
          <span>服务地址</span>
          <input v-model="form.baseUrl" type="text" placeholder="https://api.example.com/v1" data-ai-url />
        </label>
      </div>
      <div class="row">
        <label class="field grow">
          <span>模型</span>
          <input v-model="form.model" type="text" placeholder="gpt-4o-mini / qwen2.5:7b" data-ai-model />
        </label>
        <label class="field">
          <span>密钥（可空）</span>
          <input v-model="form.key" type="password" autocomplete="off" data-ai-key-input />
        </label>
      </div>
      <div class="row">
        <label class="field">
          <span>工具调用（function calling）</span>
          <input type="checkbox" v-model="form.supportsTools" data-ai-supports-tools />
          <em>仅当这个模型服务支持时才开；动作提议仍要你在对话里点「照做」才落地</em>
        </label>
      </div>
      <div class="row">
        <label class="field">
          <span>流式 usage 统计（stream_options.include_usage）</span>
          <input type="checkbox" v-model="form.usageStream" data-ai-usage-stream />
          <em>默认开：流式请求向服务端要 token 用量，用于用量显示与单会话上限；若服务商不认这个字段（可能 400），关掉它 —— 代价是该服务用量记未知、上限不能按已知用量核验。</em>
        </label>
      </div>
      <div class="row">
        <label class="field grow">
          <span>历史预算（字符，可空）</span>
          <input
            v-model="form.historyChars"
            type="text"
            inputmode="numeric"
            :placeholder="String(HISTORY_CHARS_DEFAULT)"
            data-ai-history-chars
          />
          <em>只影响发给模型的较早历史摘要；原文仍保留在会话历史，可向上滚动查看。留空 = 默认 {{ HISTORY_CHARS_DEFAULT }} 字符；可设 {{ HISTORY_CHARS_MIN }}–{{ HISTORY_CHARS_MAX }}，越大越费 token，按模型真实上下文设。</em>
        </label>
      </div>
      <div class="row">
        <label class="field grow">
          <span>上下文窗口（tokens，可空）</span>
          <input
            v-model="form.contextWindow"
            type="text"
            inputmode="numeric"
            placeholder="例如 128000"
            data-ai-context-window
          />
          <em>填了才启用 token 预算：发请求前按估算裁剪历史，装不下会报错不发。留空 = 沿用字符预算（老行为）。</em>
        </label>
        <label class="field grow">
          <span>输出上限（tokens，可空）</span>
          <input
            v-model="form.maxOutputTokens"
            type="text"
            inputmode="numeric"
            placeholder="例如 4096"
            data-ai-max-output-tokens
          />
          <em>留空 = 不设 max_tokens；填了会发 max_tokens，并从上下文预算里预留这么多 token。</em>
        </label>
      </div>
      <div class="row">
        <label class="field grow">
          <span>单会话 token 上限（可空）</span>
          <input
            v-model="form.tokenBudget"
            type="text"
            inputmode="numeric"
            placeholder="不限"
            data-ai-token-budget-input
          />
          <em>当前会话累计用量达到上限后拒绝继续发送；只统计模型服务返回的 usage，不给估算。可设 {{ TOKEN_BUDGET_MIN }}–{{ TOKEN_BUDGET_MAX }}，留空 = 不限。</em>
        </label>
      </div>
      <div class="row">
        <label class="field">
          <span>费用币种</span>
          <select v-model="form.currency" data-ai-currency>
            <option value="CNY">人民币 ¥</option>
            <option value="USD">美元 $</option>
          </select>
        </label>
        <label class="field grow">
          <span>输入单价（每百万 token，可空）</span>
          <input
            v-model="form.inputPricePerM"
            type="text"
            inputmode="decimal"
            placeholder="例如 0.5"
            data-ai-input-price
          />
        </label>
        <label class="field grow">
          <span>输出单价（每百万 token，可空）</span>
          <input
            v-model="form.outputPricePerM"
            type="text"
            inputmode="decimal"
            placeholder="例如 2"
            data-ai-output-price
          />
        </label>
      </div>
      <p class="hint">
        两项单价都填才显示估算费用；只按配置单价 × 服务端 usage 计算，<b>不做汇率换算</b>，实际以服务商账单为准。
      </p>
      <p v-if="form.error" class="err" role="alert" data-ai-form-error>{{ form.error }}</p>
      <div class="row">
        <button class="primary" data-ai-save @click="saveForm">保存</button>
        <button data-ai-cancel @click="form = null">取消</button>
      </div>
    </div>

    <p class="hint">
      明文 <code>http://</code> 只接受本机地址（<code>localhost</code> / <code>127.0.0.1</code>），云端必须用 https；
      内网与保留地址（<code>10.x</code>、<code>192.168.x</code>、<code>*.internal</code> 等）一律拒绝 ——
      这条通道会把内容发出去，公司自建的网关得改成公网地址或先做转发。
    </p>

    <div class="mem" data-ai-memory>
      <h4>
        记忆
        <span v-if="memories.length" class="muted small">{{ memories.length }} 条</span>
      </h4>
      <p class="hint">
        你在对话里让 AI 记住的事（说「记住：我偏好四象限」它会先问你要不要记）会常驻在每次对话的背景里；
        它不是暗箱 —— 这里看得见、删得掉。删除走两步，与会议记录同款。
      </p>
      <p v-if="!memories.length" class="muted small" data-ai-memory-empty>
        还没有记忆。层次分明的偏好比流水账值钱：「我喜欢先看结论」比「今天聊了 A」更像一条记忆。
      </p>
      <ul v-else class="mem-list">
        <li v-for="m in memories" :key="m.id" class="mem-row" data-ai-memory-item :data-ai-memory-id="m.id">
          <span class="mem-text">{{ m.text }}</span>
          <span
            v-if="m.source"
            class="mem-meta"
            :data-ai-memory-source="m.source"
            :title="`来源：${memorySourceLabel(m.source)} · ${memoryWhen(m.at)}`"
          >
            {{ memorySourceLabel(m.source) }} · {{ memoryWhen(m.at) }}
          </span>
          <button
            type="button"
            :class="['mem-del', pendingRemove === m.id ? 'danger' : '']"
            :data-ai-memory-del="m.id"
            @click="askRemove(m.id)"
          >
            {{ pendingRemove === m.id ? '确认删除' : '删除' }}
          </button>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.row {
  display: flex;
  align-items: flex-end;
  gap: var(--space-2);
  flex-wrap: wrap;
  margin-top: var(--space-2);
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.field.grow {
  flex: 1 1 240px;
}
.field span {
  font-size: 11px;
  color: var(--text-3);
}
.field input,
.field select {
  padding: 6px var(--space-2);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--input-bg);
  color: var(--text-1);
  font-size: 12px;
}
.small {
  font-size: 12px;
}
.list {
  margin: var(--space-3) 0 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: var(--space-2);
}
.list li {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
}
.line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  font-size: 12px;
}
.grow {
  flex: 1;
}
.host {
  font-size: 12px;
}
.kind {
  font-size: 11px;
  color: var(--text-3);
}
.status {
  font-size: 11px;
  color: var(--text-3);
}
.status[data-status='ready'] {
  color: var(--c-green);
}
.status[data-status='down'] {
  color: var(--c-red);
}
.meta {
  margin: 4px 0 0;
  font-size: 11px;
  color: var(--text-3);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.meta code {
  font-size: 11px;
}
.keybox {
  display: flex;
  align-items: flex-end;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
.editor {
  margin-top: var(--space-3);
  padding: var(--space-3);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--border-soft) 18%, transparent);
}
button.link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-size: 11px;
  cursor: pointer;
}
button.danger {
  color: var(--c-red);
}
.err {
  margin: var(--space-2) 0 0;
  font-size: 12px;
  color: var(--c-red);
}
.notice {
  margin: var(--space-2) 0 0;
  font-size: 12px;
  color: var(--c-amber);
}
.hint {
  margin: var(--space-3) 0 0;
  font-size: 11px;
  line-height: 1.7;
  color: var(--text-3);
}
/* 「AI 记忆」（第十五笔）：清单 + 两步删除 —— 与会议记录那套删除手法同款 */
.mem {
  margin-top: var(--space-3);
  border-top: 1px solid var(--border-soft);
  padding-top: var(--space-3);
}
.mem h4 {
  margin: 0 0 4px;
  font-size: 13px;
  color: var(--text-1);
}
.mem h4 .small {
  font-weight: 400;
}
.mem-list {
  margin: var(--space-2) 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.mem-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 6px 8px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
}
.mem-text {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text-1);
  overflow-wrap: anywhere;
}
.mem-meta {
  flex: none;
  color: var(--text-3);
  font-size: 11px;
  white-space: nowrap;
}
.mem-del {
  font: inherit;
  font-size: 12px;
  padding: 2px 10px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  white-space: nowrap;
}
.mem-del.danger {
  color: var(--c-red);
  border-color: var(--c-red);
}
</style>
