<script setup lang="ts">
/**
 * 「定时任务」面板（视觉刀 2b 第二刀，2026-11-29）。
 *
 * 从会话栏（SessionRail）整节迁到独立的真实页「定时」。迁动的理由与知识库同一款：
 * 定时任务是一级目的地，栏里**不再挂第二份** —— 同一份清单挂两处会让同一个选择器
 * 一义多主（E2E 只取第一枚 ⇒ 假绿），用户也多出一个"该去哪管定时"的疑问。
 *
 * 三条纪律：
 * 1. **页面不持执行工具**（2026-11-29 战略决策）：这一层没有计时器、没有 invoke、
 *    没有 ai_chat —— 唯一的写动作是 `cron.add/remove/toggle`（走 App 提供的状态），
 *    执行仍由 App 的 `createCron` 单例驱动，界面层只是它的一个视图。
 * 2. **网页版整块不渲染**：网页版没有模型服务通道（`ai_chat` 是 Tauri IPC），
 *    `createCron.start()` 被 `canRun` 门挡住、永不开定时器 ⇒ 这里渲染任务列表就是
 *    "看起来有一堆定时任务、但网页版永远不跑"的假能力。只留一句诚实说明。
 * 3. **看全文的顺序**：先派发 `view.chat` 切到对话页（坞挂载、watcher 注册），
 *    再 `sessions.load(convId)` —— 反过来就是"先 load 再切页"，那时坞还没挂载，
 *    watcher 没注册，切过去是空对话。
 */
import { computed, inject, nextTick, onMounted, ref, watch } from 'vue'
import { CalendarClock, Power, Trash2 } from 'lucide-vue-next'
import type { AiSessionsApi } from '../useAiSessions'
import type { CronViewApi } from '../useCron'
import type { CommandBus } from '../commandBus'
import type { StorageAdapter } from '../store'
import { AI_DOC_KEY, parseAiDoc } from '../aiSettings'
import {
  chooseProvider,
  lastRun,
  monthdayLabel,
  pickFormProvider,
  weekdayLabel,
  WEEKDAY_LABELS,
  WEEKLY_REPORT_PROMPT,
  MONTHLY_REPORT_PROMPT,
  type CronRun,
  type CronTask,
} from '../cron'
import { isDesktop } from '../useShell'

/**
 * 注入一律带默认 null：页面**拿不到状态就降级成空**，而不是一渲染就白屏
 * （与知识库面板同一款纪律 —— `inject<T>('x')!` 会在宿主没 provide 时当场炸）。
 */
const cron = inject<CronViewApi | null>('cron', null)
const sessions = inject<AiSessionsApi | null>('aiSessions', null)
const bus = inject<CommandBus | null>('commandBus', null)
const storage = inject<StorageAdapter | null>('storage', null)

/**
 * 模型服务清单（建任务时选一个；与坞读的是同一份镜像，零 IO）。
 *
 * **必须是可刷新 ref，不是 computed**（硬化批 2）：`fileStorage.get` 读普通 Map、不是
 * 响应式，`computed` 没有依赖，首次求值后会被永久缓存 —— 设置里刚加的 provider 在这一页
 * 永远看不见，提交时就会「显示 A、提交 B」。在 mount / 打开表单 / 提交被拒后各刷一次。
 */
const providers = ref<ReturnType<typeof parseAiDoc>>([])
function refreshProviders(): void {
  providers.value = storage ? parseAiDoc(storage.get(AI_DOC_KEY)) : []
}
onMounted(refreshProviders)
/** 设置是全局 overlay（打开时不卸载本页）：实验室里改了 provider 后，靠 App 的版本号
 *  把本页清单刷新一次 —— 只靠 mount 刷新覆盖不到「设置里改完关掉回定时页」。 */
const settingsVersion = inject<{ value: number } | null>('aiSettingsVersion', null)
watch(
  () => settingsVersion?.value,
  () => refreshProviders(),
)

/** 这条任务指定的服务现在不存在（到点会 fail-closed 记错，界面先说出来）。
 *  判据与执行共用 `chooseProvider` —— 别在这里另写一套原串比较（security M-2）。 */
function providerMissing(t: CronTask): boolean {
  return !chooseProvider(t.providerId, providers.value).ok
}
/** 任务清单（降级口径：拿不到状态就当空，不白屏） */
const tasks = computed(() => cron?.tasks.value ?? [])
/** 运行记录（降级口径同上） */
const runs = computed(() => cron?.runs.value ?? [])

const cronAdding = ref(false)
const cronTime = ref('09:00')
const cronPrompt = ref('')
const cronProvider = ref('')
/** 每周几（0=周日…6=周六）：**空 = 每天**（旧行为）；点选后只在那些天跑 */
const cronWeekday = ref<number[]>([])
/** 每月几日（1–31 单选，第四十二笔）：null = 不限；与周几同设 = **AND** */
const cronMonthday = ref<number | null>(null)
const cronNotice = ref<string | null>(null)
const cronConfirm = ref<string | null>(null)
const cronOpen = ref<string | null>(null)

function startCronAdd(): void {
  cronAdding.value = !cronAdding.value
  if (!cronAdding.value) return
  cronNotice.value = null
  refreshProviders()
  // 每次打开都按现读清单校正选择（硬化批 2）：之前只在「为空」时设一次，设置里删了
  // p2 之后会出现「显示 p3、提交仍是 p2」
  cronProvider.value = pickFormProvider(cronProvider.value, providers.value)
}

function submitCron(): void {
  if (!cron) return
  refreshProviders()
  const rejected = cron.add({
    prompt: cronPrompt.value,
    time: cronTime.value,
    weekday: cronWeekday.value,
    monthday: cronMonthday.value ?? undefined,
    providerId: cronProvider.value,
  })
  cronNotice.value = rejected.length ? rejected.join('；') : null
  if (rejected.length) {
    // 清单可能刚变过：让选择器落回一个真实存在的服务，别让下一次提交再撞同一堵墙
    cronProvider.value = pickFormProvider(cronProvider.value, providers.value)
    return
  }
  cronPrompt.value = ''
  cronWeekday.value = []
  cronMonthday.value = null
  cronAdding.value = false
}

/** 周报一键模板：填骨架 prompt + 预选周五 + 17:30（用户可再改任意一项） */
function fillWeeklyTemplate(): void {
  cronPrompt.value = WEEKLY_REPORT_PROMPT
  cronWeekday.value = [5]
  cronTime.value = '17:30'
  cronMonthday.value = null
}

/** 「月报」模板（第四十二笔）：每月 1 号 09:00，时间与提示词都可改 */
function fillMonthlyTemplate(): void {
  cronTime.value = '09:00'
  cronWeekday.value = []
  cronMonthday.value = 1
  cronPrompt.value = MONTHLY_REPORT_PROMPT
}

/** 周几多选：再点一次取消；全取消 = 回落每天（与判定层「空=每天」同一语义） */
function toggleWeekday(d: number): void {
  cronWeekday.value = cronWeekday.value.includes(d)
    ? cronWeekday.value.filter((x) => x !== d)
    : [...cronWeekday.value, d].sort((a, b) => a - b)
}

function statusLine(t: CronTask): string {
  const r = lastRun(runs.value, t.id)
  if (!r) return t.enabled ? '等第一次' : '已停用'
  const tail = when(r.at * 1000)
  if (r.status === 'ok') return `跑完 · ${tail}`
  if (r.status === 'error') return `失败 · ${tail}`
  return `错过 · ${tail}`
}

function lastOf(t: CronTask): CronRun | undefined {
  return lastRun(runs.value, t.id)
}

function runMeta(r: CronRun): string {
  return `${r.status === 'ok' ? '结果' : '原因'} · ${when(r.at * 1000)}`
}

function toggleCronOpen(id: string): void {
  cronOpen.value = cronOpen.value === id ? null : id
  cronConfirm.value = null
}

function toggleCronEnabled(id: string): void {
  cron?.toggle(id)
}

function dropCron(id: string): void {
  if (cronConfirm.value !== id) {
    cronConfirm.value = id
    return
  }
  cronConfirm.value = null
  if (cronOpen.value === id) cronOpen.value = null
  cron?.remove(id)
}

/**
 * 看全文（第四十三笔）：运行记录只截 2000 字，全文在那次对话里。
 *
 * **顺序不能反**：先派发 `view.chat`（切到对话页 → 对话坞挂载、watcher 注册），
 * 再 `load` 那次会话。反过来就是"先 load 再切页" —— 真实页上对话坞整块没渲染，
 * watcher 压根没注册，切过去是一页空对话。
 */
async function openRun(convId: string): Promise<void> {
  if (!bus || !sessions) return
  cronOpen.value = null
  const r = bus.dispatch('view.chat')
  if (!r.ok) return
  await nextTick()
  try {
    await sessions.load(convId)
  } catch {
    /* 取不到的那次对话由会话层的错误通道报（对话坞上会显示），这里不重复弹 */
  }
}

function when(at: number): string {
  const d = Math.floor((Date.now() - at) / 60000)
  if (d < 1) return '刚刚'
  if (d < 60) return `${d} 分钟前`
  if (d < 1440) return `${Math.floor(d / 60)} 小时前`
  return `${Math.floor(d / 1440)} 天前`
}
</script>

<template>
  <section class="cp" aria-label="定时任务">
    <!-- 网页版：只留一句诚实说明（不摆任务列表 / 运行记录 / 看全文入口） -->
    <p v-if="!isDesktop" class="cp-web" data-cron-web-note>
      定时任务在桌面版里创建和执行。任务只存在桌面版这台机器上；这里（网页版）存的配置
      桌面壳也读不到，两边各存各的。网页版没有模型服务通道，到点不会触发 ——
      所以这里不摆任务列表与运行记录。
    </p>
    <!-- 注入缺失（宿主没 provide 定时状态）：如实说不能写，不摆一套点了没反应的表单 -->
    <p v-else-if="!cron" class="cp-web" data-cron-unlinked>
      这一页还没接上定时状态（宿主没提供定时服务）：任务列表、建任务与运行记录都用不了。
    </p>

    <template v-else>
      <div class="cp-head">
        <span class="cp-label">任务</span>
        <button class="cp-new" title="加一个定时任务" aria-label="加定时任务" data-cron-add @click="startCronAdd">
          <CalendarClock :size="14" />
        </button>
      </div>
      <!-- 「智囊笔」（第三十九笔）：到点跑的那一下是只读的 —— 只看版面实况 + 写报告；改卡留给用户在场时 -->
      <p class="cp-hint" data-cron-readonly>到点跑的那一下只读：只看版面实况、写报告；改卡仍留给你在场时确认。</p>
      <p v-if="cronNotice" class="cp-err" data-cron-notice>{{ cronNotice }}</p>
      <div v-if="cronAdding" class="cp-form">
        <input v-model="cronTime" type="time" class="cp-time" data-cron-time aria-label="每天几点跑" />
        <textarea
          v-model="cronPrompt"
          rows="2"
          class="cp-prompt"
          data-cron-prompt
          placeholder="到点让 AI 做什么？比如：把今天的待办整理成三句话。"
          aria-label="任务提示词"
        />
        <select v-if="providers.length > 1" v-model="cronProvider" class="cp-provider" data-cron-provider aria-label="用哪个模型服务">
          <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.model || p.id }}</option>
        </select>
        <p v-else-if="providers.length === 1" class="cp-hint">用模型服务：{{ providers[0].model || providers[0].id }}</p>
        <p v-else class="cp-hint">还没有模型服务 —— 先去「设置 → 实验室」配一个再建任务。</p>
        <!-- 重复（第四十笔）：周几多选；空 = 每天（旧行为逐字不变） -->
        <div class="cp-repeat" role="group" aria-label="每周几跑，不选就是每天">
          <span class="rep-label">重复</span>
          <button
            v-for="(lb, d) in WEEKDAY_LABELS"
            :key="d"
            class="rep-day"
            :class="{ on: cronWeekday.includes(d) }"
            :data-cron-repeat="d"
            :aria-label="`周${lb}`"
            :aria-pressed="cronWeekday.includes(d)"
            @click="toggleWeekday(d)"
          >
            {{ lb }}
          </button>
          <span class="rep-note">{{ cronWeekday.length ? `每周${weekdayLabel(cronWeekday)}` : '每天' }}</span>
        </div>
        <!-- 每月几日（第四十二笔）：单选 1–31；与上面的周几是 AND（都要满足才跑） -->
        <div class="cp-repeat" role="group" aria-label="每月几号跑，不填就是每天">
          <span class="rep-label">每月</span>
          <input
            v-model.number="cronMonthday"
            class="cp-monthday"
            data-cron-monthday
            type="number"
            min="1"
            max="31"
            step="1"
            placeholder="几号"
            aria-label="每月几号跑，1 到 31，留空就是每天"
          />
          <span class="rep-note">{{ cronMonthday ? monthdayLabel(cronMonthday ?? undefined) : '不限' }}</span>
        </div>
        <div class="cp-templates">
          <button class="cp-template" data-cron-template @click="fillWeeklyTemplate">用「周报」模板（周五 17:30，可改）</button>
          <button class="cp-template" data-cron-template-monthly @click="fillMonthlyTemplate">用「月报」模板（每月 1 号 09:00，可改）</button>
        </div>
        <div class="cp-actions">
          <button class="cp-submit" data-cron-submit :disabled="!cronPrompt.trim() || !cronProvider || !providers.length" @click="submitCron">建任务</button>
          <button class="cp-cancel" data-cron-cancel @click="cronAdding = false">取消</button>
        </div>
      </div>
      <p v-if="!tasks.length && !cronAdding" class="cp-empty">
        到点让 AI 替你跑一句：比如每天早上把待办整理成三句话。到点那一刻没跑成就记一条「错过」，不补跑。
      </p>
      <ul v-else class="cp-list">
        <li v-for="t in tasks" :key="t.id">
          <div class="cp-line" :class="{ off: !t.enabled }">
            <button
              class="cp-item"
              :data-cron-task="t.id"
              :data-cron-provider-missing="providerMissing(t) ? '' : null"
              :data-open="cronOpen === t.id"
              :title="`${t.time} · ${t.prompt}（点开看最近一次）${providerMissing(t) ? '；指定的模型服务已删除，到点会失败' : ''}`"
              @click="toggleCronOpen(t.id)"
            >
              <span class="t">{{ t.time }}{{ t.weekday?.length ? ` · 每周${weekdayLabel(t.weekday)}` : '' }}{{ t.monthday !== undefined ? ` · ${monthdayLabel(t.monthday)}` : '' }} · {{ t.prompt }}{{ providerMissing(t) ? ' · 服务已删除' : '' }}</span>
              <span class="m" :data-cron-status="t.id">{{ statusLine(t) }}</span>
            </button>
            <button
              class="cp-del"
              :data-cron-toggle="t.id"
              :title="t.enabled ? '停用（不再到点执行）' : '启用'"
              :aria-label="t.enabled ? `停用任务：${t.prompt}` : `启用任务：${t.prompt}`"
              @click.stop="toggleCronEnabled(t.id)"
            >
              <Power :size="13" />
            </button>
            <button
              class="cp-del"
              :data-confirm="cronConfirm === t.id"
              :title="cronConfirm === t.id ? '再点一次确认删除' : '删除任务'"
              :aria-label="`删除任务：${t.prompt}`"
              @click.stop="dropCron(t.id)"
            >
              <Trash2 :size="13" />
            </button>
          </div>
          <div v-if="cronOpen === t.id && lastOf(t)" class="cp-preview-wrap">
            <p class="cp-hint" data-cron-run-meta>{{ runMeta(lastOf(t)!) }}</p>
            <!-- 第四十三笔：运行记录只截 2000 字，全文在那次对话里 —— 一键切过去，不再让人自己翻列表 -->
            <button
              v-if="lastOf(t)!.convId && bus && sessions"
              class="cp-template"
              :data-cron-run-open="t.id"
              @click="openRun(lastOf(t)!.convId!)"
            >
              看全文（切到那次对话）
            </button>
            <!-- 文本与错误各判各的（reviewer I-3）：失败前已生成的部分不会把失败原因挡住 -->
            <pre v-if="lastOf(t)!.text" class="cp-preview" data-cron-run-preview>{{ lastOf(t)!.text }}</pre>
            <pre v-if="lastOf(t)!.error" class="cp-preview" data-cron-run-error>{{ lastOf(t)!.error }}</pre>
          </div>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.cp {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.cp-head {
  display: flex;
  align-items: center;
}
.cp-label {
  font-size: 11px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-3);
}
.cp-new {
  margin-left: auto;
  border: none;
  background: transparent;
  color: var(--text-2);
  display: grid;
  place-items: center;
  padding: 4px;
  border-radius: var(--radius-sm);
  cursor: pointer;
}
.cp-new:hover {
  background: var(--bg-card-soft);
  color: var(--text-1);
}
.cp-hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-3);
}
.cp-web {
  margin: 0;
  padding: var(--space-3) var(--space-3);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--bg-card-soft);
  font-size: 12.8px;
  line-height: 1.7;
  color: var(--text-2);
}
.cp-err {
  margin: 0;
  font-size: 12px;
  color: var(--c-red);
}
.cp-empty {
  margin: 0;
  font-size: 12.8px;
  line-height: 1.7;
  color: var(--text-2);
}
.cp-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: var(--space-3);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--bg-card-soft);
}
.cp-time {
  width: 120px;
  padding: 4px 6px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--input-bg);
  color: var(--text-1);
  font-size: 12px;
}
.cp-prompt {
  resize: none;
  padding: 6px 8px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--input-bg);
  color: var(--text-1);
  font-size: 12px;
  line-height: 1.5;
  font-family: inherit;
}
.cp-provider {
  padding: 4px 6px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--input-bg);
  color: var(--text-1);
  font-size: 12px;
}
.cp-actions {
  display: flex;
  gap: 6px;
}
/* 重复（周几多选，第四十笔）：七枚小 pill，选中用强调色描边 */
.cp-repeat {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.cp-repeat .rep-label {
  font-size: 12px;
  color: var(--text-2);
  margin-right: 2px;
}
.cp-repeat .rep-day {
  min-width: 22px;
  padding: 3px 0;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-pill);
  background: var(--input-bg);
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
}
.cp-repeat .rep-day.on {
  border-color: var(--accent);
  color: var(--accent);
}
.cp-repeat .rep-note {
  font-size: 12px;
  color: var(--text-3);
  margin-left: 4px;
}
.cp-templates {
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.cp-template {
  align-self: flex-start;
  padding: 4px var(--space-2);
  border: 1px dashed var(--border-soft);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
}
.cp-template:hover {
  color: var(--accent);
  border-color: var(--accent);
}
.cp-monthday {
  width: 64px;
  padding: 3px var(--space-2);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-pill);
  background: var(--input-bg);
  color: var(--text-1);
  font-size: 12px;
}
.cp-monthday:focus {
  border-color: var(--accent);
  outline: none;
}
.cp-submit {
  padding: 5px var(--space-3);
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  background: var(--accent);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
}
.cp-submit:disabled {
  opacity: 0.5;
  cursor: default;
}
.cp-cancel {
  padding: 5px var(--space-2);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
}
.cp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cp-line {
  display: flex;
  align-items: stretch;
  gap: 2px;
}
.cp-item {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  text-align: left;
  padding: 7px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
}
.cp-item[data-open='true'] {
  background: var(--bg-card-soft);
  border-color: var(--border-soft);
}
.cp-item .t {
  width: 100%;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cp-item .m {
  font-size: 11px;
  color: var(--text-3);
}
.cp-del {
  flex: 0 0 auto;
  border: none;
  background: transparent;
  color: var(--text-3);
  display: grid;
  place-items: center;
  padding: 6px;
  border-radius: var(--radius-sm);
  cursor: pointer;
}
.cp-del:hover {
  color: var(--c-red);
  background: var(--bg-card-soft);
}
.cp-del[data-confirm='true'] {
  color: var(--c-red);
}
.cp-line.off .cp-item {
  opacity: 0.55;
}
.cp-preview-wrap {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 2px 8px 8px;
}
.cp-preview {
  width: 100%;
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--bg-card-soft);
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
