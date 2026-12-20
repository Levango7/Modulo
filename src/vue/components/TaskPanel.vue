<script setup lang="ts">
/**
 * 「任务」面板（通用 agent 应用转型 C3，2026-11-30）。
 *
 * 这是一条**主线的展示层**：你和 AI 的每一次委托在这里是一条任务 ——
 * 目标（你那条消息）、状态、时间、以及它对应哪次对话。
 *
 * 四条纪律：
 * 1. **零执行、零 invoke、零计时器**：这一页只读账本与跳会话（与定时页同一条边界）。
 *    F-26 的「改这一条」也不破这条：本组件只调 App 给的窄口 `artifactEdit`，
 *    不 import store / 数据层 / 执行器；真正的写在 App 里走各数据层既有写函数。
 *    F-28 的「备注」走本页已有的 tasks 窄口 `api.addCorrection`（与删除任务同一个口），
 *    只追加、不改原产物记录。
 * 2. **不复制消息正文**：任务只存目标一行 + `conversationId`；全文在那次对话里。
 * 3. **如实说清没并入的东西**：定时 / 工作流的运行**没有**变成任务（v1），页面上写明，
 *    不让用户以为这里能看到全部运行。
 * 4. **删除两步**：与记忆 / 资料 / 定时同款（第一下变「确认删除」）。
 */
import { computed, inject, nextTick, ref, type Ref } from 'vue'
import type { AiSessionsApi } from '../useAiSessions'
import type { CommandBus } from '../commandBus'
import type { TasksApi } from '../useTasks'
import type { UsageLedgerApi } from '../useUsageLedger'
import type { ScheduledApproval, ScheduledApprovalsApi } from '../scheduledAgent'
import type { Task, TaskArtifact, TaskCorrection, TaskResumeRequest } from '../tasks'
import {
  TASK_STATUS_LABEL as STATUS_TEXT,
  TASK_STEP_STATUS_LABEL as STEP_TEXT,
  TASK_ARTIFACTS_MAX,
  TASK_CORRECTIONS_MAX,
  TASK_CORRECTION_TEXT_MAX,
  acceptanceText,
  artifactVersion,
  canResume,
  formatRunTools,
  resumePrompt,
  runDuration,
  runListLabel,
  taskUsageTotal,
  usageText,
  type ArtifactTarget,
  type TaskRun,
  type ToolTrace,
} from '../tasks'
import { PLAN_STATUS_LABEL, planSummary, type PlanStep } from '../plan'
import { isDesktop } from '../useShell'

const api = inject<TasksApi | null>('tasks', null)
/** v3：本地月用量台账（App 提供；没有就隐藏本月行）。 */
const usageLedger = inject<UsageLedgerApi | null>('usageLedger', null)
const sessions = inject<AiSessionsApi | null>('aiSessions', null)
const bus = inject<CommandBus | null>('commandBus', null)
/** B2b：只读窄口 —— 判断「查看会话」是不是正在跑的同一条（不拿宿主控件面） */
const liveConversation = inject<{ current(): string | null } | null>('agentLiveConversation', null)
/** C9：任务页 → 对话坞的一次性草稿（App 级共享；坞取走即清空） */
const taskResume = inject<Ref<TaskResumeRequest | null> | null>('taskResume', null)
/** 调度统一：后台（定时 / 工作流）宿主等用户点头的写工具（App 提供；没有就隐藏）。 */
const scheduledApprovals = inject<ScheduledApprovalsApi | null>('scheduledApprovals', null)
const scheduledApprovalList = computed<readonly ScheduledApproval[]>(
  () => scheduledApprovals?.list.value ?? [],
)
/** C9：迟到交付判据 —— 载入完成后用户是否仍停在对话页 */
const activePage = inject<Ref<string> | null>('activePage', null)
/**
 * F-21：产物目标 → 版面卡的只读导航窄口（App 提供）。
 * 只给「目标卡还在不在」「打开那张卡」两件事；任务页仍不碰版面写入口。
 */
const artifactTarget = inject<{
  has: (t: ArtifactTarget) => boolean
  open: (t: ArtifactTarget) => boolean
} | null>('artifactTarget', null)
/**
 * F-26：任务页「改这一条」的窄口（App 提供）。只改**文本字段**；写的是各数据层既有
 * 写函数（用户编辑，与卡片输入同一信任域）。任务页仍不 import 任何 store / 写入口。
 */
const artifactEdit = inject<{
  canEdit: (t: ArtifactTarget) => boolean
  value: (t: ArtifactTarget) => string | null
  save: (t: ArtifactTarget, text: string) => string | null
} | null>('artifactEdit', null)

const list = computed(() => api?.tasks.value ?? [])
const monthUsageText = computed(() => {
  const m = usageLedger?.month.value
  return m ? usageText(m) : null
})
const monthBudgetText = computed<string | null>(() => {
  const s = usageLedger?.state.value
  if (!s || s.budget === null) return null
  return `月预算 ${s.budget.toLocaleString('en-US')} tokens（已用 ${s.usedPercent ?? 0}%${s.over ? '，已超出' : ''}）`
})
const confirm = ref<string | null>(null)
const openRuns = ref<string | null>(null)

/** 任务行上的累计用量（没有一次 run 回报过 usage ⇒ null，界面不显示）。 */
function taskUsageLine(t: Task): string | null {
  const u = taskUsageTotal(t)
  return u ? usageText(u) : null
}

function toggleRuns(id: string): void {
  openRuns.value = openRuns.value === id ? null : id
}

/** F-18：一条产物的来源人话（通道 · 工具 · 运行时间；缺哪项就不说哪项） */
function artifactSource(a: TaskArtifact): string {
  const via = a.via === 'tool' ? '原生工具' : a.via === 'act' ? '批处理' : ''
  return [via, a.tool].filter(Boolean).join(' · ')
}

function artifactRun(a: TaskArtifact): string {
  // 不报「第 N 次」：TASK_RUNS_MAX 会把旧 run 挤出，索引会说谎。只报那次运行的相对时间。
  return a.runStartedAt === undefined ? '' : `${when(a.runStartedAt)}运行`
}

function artifactMeta(a: TaskArtifact): string {
  return [artifactSource(a), artifactRun(a)].filter(Boolean).join(' · ')
}

/** F-21：同一目标第几次写入（沿修订链数，不拿运行序号冒充） */
function artifactRev(a: TaskArtifact, list: readonly TaskArtifact[] | undefined): string {
  const n = list ? artifactVersion(list, a.id) : 1
  return n > 1 ? `同目标第 ${n} 次` : ''
}

/** F-21：目标卡还在版面上才给「打开卡片」—— 卡删了就不摆一个点了没反应的入口 */
function canOpenArtifact(a: TaskArtifact): boolean {
  return Boolean(a.target && artifactTarget?.has(a.target))
}

function openArtifact(a: TaskArtifact): void {
  if (a.target) artifactTarget?.open(a.target)
}

/** F-26：这一条产物是否支持在任务页直接改文本（目标还在 + 该类型有编辑写函数） */
function canEditArtifact(a: TaskArtifact): boolean {
  return Boolean(a.target && artifactEdit?.canEdit(a.target))
}

/** 正在编辑的产物 id / 草稿 / 拒收理由（一次只开一条） */
const editingArtifact = ref<string | null>(null)
const editDraft = ref('')
const editError = ref<string | null>(null)

function startEditArtifact(a: TaskArtifact): void {
  if (!a.target) return
  const v = artifactEdit?.value(a.target)
  if (v === null || v === undefined) return
  editingArtifact.value = a.id
  editDraft.value = v
  editError.value = null
}

function cancelEditArtifact(): void {
  editingArtifact.value = null
  editError.value = null
}

function saveEditArtifact(a: TaskArtifact): void {
  if (!a.target || !artifactEdit) return
  const err = artifactEdit.save(a.target, editDraft.value)
  if (err) {
    editError.value = err
    return
  }
  editingArtifact.value = null
  editError.value = null
}

/** F-28：某条产物下挂的追加式更正 / 备注（按时间正序；原产物本身不被改） */
function notesOf(t: Task, a: TaskArtifact): TaskCorrection[] {
  return (t.corrections ?? []).filter((c) => c.artifactId === a.id)
}

/** 正在写备注的产物 id / 草稿 / 拒收理由（一次只开一条） */
const notingArtifact = ref<string | null>(null)
const noteDraft = ref('')
const noteError = ref<string | null>(null)

function startNoteArtifact(a: TaskArtifact): void {
  notingArtifact.value = a.id
  noteDraft.value = ''
  noteError.value = null
}

function cancelNoteArtifact(): void {
  notingArtifact.value = null
  noteError.value = null
}

function saveNoteArtifact(taskId: string, a: TaskArtifact): void {
  const text = noteDraft.value.trim()
  if (!text) {
    noteError.value = '备注不能为空'
    return
  }
  if (Array.from(text).length > TASK_CORRECTION_TEXT_MAX) {
    noteError.value = `备注最多 ${TASK_CORRECTION_TEXT_MAX} 字`
    return
  }
  if (!api?.addCorrection(taskId, a.id, text)) {
    noteError.value = '这条产物已经不在了'
    return
  }
  notingArtifact.value = null
  noteError.value = null
}

function when(at: number): string {
  const d = Math.floor((Date.now() - at * 1000) / 60000)
  if (d < 1) return '刚刚'
  if (d < 60) return `${d} 分钟前`
  if (d < 1440) return `${Math.floor(d / 60)} 小时前`
  return `${Math.floor(d / 1440)} 天前`
}

function drop(id: string): void {
  if (confirm.value !== id) {
    confirm.value = id
    return
  }
  confirm.value = null
  api?.remove(id)
}

/** Harness Verify：最近一次完成前核验的未通过理由（通过则不额外打扰） */
function verifyText(t: Task): string {
  if (t.status !== 'failed' || !t.verification || t.verification.ok) return ''
  return t.verification.reason ? `核验未通过：${t.verification.reason}` : '核验未通过'
}

/** C4：最近一次运行的工具轨迹摘要（只给次数 / 成功数 / 名字；参数与结果留在会话里） */
function lastTools(t: Task): string {
  const run = t.runs[t.runs.length - 1]
  if (!run?.tools?.length) return ''
  const ok = run.tools.filter((x) => x.ok).length
  const names = [...new Set(run.tools.map((x) => x.name))].slice(0, 4).join('、')
  return `最近一次运行：工具 ${run.tools.length} 次（成功 ${ok}）· ${names}`
}

/** F-16：这次运行的动作计划（旧档没有 = 空） */
function runPlan(run: TaskRun): PlanStep[] {
  return run.plan ?? []
}

/** 计划的一眼汇总 */
function planSum(steps: PlanStep[]): ReturnType<typeof planSummary> {
  return planSummary(steps)
}

/** 执行链的一眼汇总（C4.1：拒绝也单独计数 —— 那不是失败，是用户拦下了） */
function traceNote(tools: readonly ToolTrace[] | undefined): string {
  if (!tools?.length) return ''
  const failed = tools.filter((x) => !x.ok).length
  const denied = tools.filter((x) => x.decision === 'denied').length
  return `成功 ${tools.length - failed} · 失败 ${failed}${denied ? ` · 拒绝 ${denied}` : ''}`
}

function sourceText(s: ToolTrace['source']): string {
  if (s === 'builtin') return '内置'
  if (s === 'mcp') return 'MCP'
  return ''
}

function riskText(r: ToolTrace['risk']): string {
  if (r === 'read') return '读'
  if (r === 'write') return '写'
  return ''
}

function decisionText(d: ToolTrace['decision']): string {
  if (d === 'auto') return '自动'
  if (d === 'allowed') return '已允许'
  if (d === 'denied') return '被拒绝'
  return ''
}

/** 一行元信息：来源 · 风险 · 审批结果 · 耗时（缺的字段不占位） */
function traceMeta(x: ToolTrace): string {
  const bits = [sourceText(x.source), riskText(x.risk), decisionText(x.decision)].filter(Boolean)
  return [...bits, `${x.ms} ms`].join(' · ')
}

/**
 * 看那次对话：**先切页、再 load**（与定时页同一顺序 —— ChatDock 的 watcher 没有
 * `immediate`，先 load 后切页会打开一页空对话）。
 */
async function openConversation(t: Task): Promise<void> {
  const convId = t.conversationId
  if (!convId || !bus || !sessions) return
  const r = bus.dispatch('view.chat')
  if (!r.ok) return
  /**
   * B2b：正在跑的同一条会话 —— 宿主已有 live turns，**不要 load**。
   * 首轮任务此时 Rust 还没 upsert 历史（流结束才写），load 会直接报「找不到会话」，
   * 也会把 live 气泡换成空历史。只切页，ChatDock 挂载后直接看这一轮。
   */
  if (liveConversation?.current() === convId) return
  await nextTick()
  try {
    await sessions.load(convId)
  } catch {
    // 会话可能已被删除：切页后本面板**已经卸载**，在这里写 notice 没人渲染 ——
    // 如实交给对话坞（C2 起它渲染 `sessions.error` / `data-chat-load-error`），不再留死提示。
  }
}

/**
 * C9：继续一条已停止 / 失败的任务 —— 切到对话、带上目标、**停在草稿**。
 *
 * 三条边界：
 * 1. **不自动发送**：填进输入框就结束；发不发、要不要改，是用户的决定。
 * 2. **不改任务状态**：这里只预填。真正发出去时 `beginTask` 才发现同一会话并 `reopen` ——
 *    如果这里先 reopen，用户点完不发就会留下一次假运行。
 * 3. 有会话就打开那次会话（看清上文）；没有会话（首轮就失败）就开新会话，由后端建 conv。
 */
async function resume(t: Task): Promise<void> {
  // 交接缺失（宿主没 provide）时 no-op：打开会话却没有草稿，比不开更让人困惑
  if (!bus || !taskResume || !canResume(t)) return
  const r = bus.dispatch('view.chat')
  if (!r.ok) return
  await nextTick()
  /**
   * **先载会话、后填草稿**（C9 安全回执 M-1）：草稿一旦进输入框，用户就能立刻按发送；
   * 若 `load` 还在途中，发送会读到旧 `activeId` / 被随后到达的 `lastLoaded` 抢走。
   * 先 `startNew` 再 `load`：载入成功由 `load` 写回 activeId；失败就停在 null，
   * 由交接里的 `taskId` 接回原任务（绝不落到上一段会话上）。
   *
   * 点击**不写任务账本**（reviewer I-1）：目标会话是否已删，等到真正发送时由
   * `reopen(id, null)` 让新 run 从 null 起跑，`attachConversation` 再回填新会话。
   */
  if (sessions) {
    if (t.conversationId) {
      sessions.startNew()
      const epoch = sessions.newChatEpoch.value
      let thisLoad = 0
      try {
        // 调用后立刻记下本笔 load 的序号（load 在首个 await 前同步递增）
        const p = sessions.load(t.conversationId)
        thisLoad = sessions.loadEpoch.value
        await p
        // 载入期间用户切走（切页 / 切到别的会话 / 另开新对话）⇒ 不交付交接
        if (activePage && activePage.value !== 'chat') return
        if (sessions.newChatEpoch.value !== epoch) return
        if (sessions.loadEpoch.value !== thisLoad) return
        if (sessions.activeId.value !== t.conversationId) return
      } catch {
        if (activePage && activePage.value !== 'chat') return
        if (sessions.newChatEpoch.value !== epoch) return
        // 用户又发起了别的 load（哪怕还没 resolve / 已失败）：本笔作废
        if (sessions.loadEpoch.value !== thisLoad) return
        // 用户已切到别的会话：这一笔作废（不能让 A 的草稿落进 B）
        if (sessions.activeId.value !== null) return
        // 会话已被删除：startNew 已归零，发送时由 resumeTaskId 接回 A 并建新 conv。
      }
    } else {
      sessions.startNew()
    }
  }
  if (activePage && activePage.value !== 'chat') return
  if (taskResume) {
    taskResume.value = { text: resumePrompt(t), taskId: t.id, conversationId: t.conversationId }
  }
}
</script>

<template>
  <section class="tp" aria-label="任务">
    <!-- 网页版：如实说清这里为什么永远没有任务（与定时页的 cp-web 同款纪律） -->
    <p v-if="!isDesktop" class="tp-empty" data-task-web-note>
      任务只存在桌面版：AI 对话与任务账本都在这台机器上。网页版没有模型服务通道，这一页不会有任务。
    </p>
    <template v-else>
      <p class="tp-note" data-task-scope>
        这里记的是你和 AI 的每一次委托：目标（你那条消息）、状态、时间，以及对应哪次对话。
        定时任务与工作流的运行也会落在这里（同一个 agent 循环；后台写工具仍需你同意）。
      </p>
      <section v-if="scheduledApprovalList.length" class="tp-approvals" data-scheduled-approvals>
        <h3>后台运行等你同意（{{ scheduledApprovalList.length }}）</h3>
        <p class="tp-note">定时任务 / 工作流的写操作在等你点头 —— 不点就不会执行。</p>
        <ul>
          <li v-for="a in scheduledApprovalList" :key="a.id" :data-scheduled-approval="a.id">
            <code>{{ a.name }}</code>
            <span v-if="a.argsHint" :title="a.argsHint">{{ a.argsHint }}</span>
            <button
              type="button"
              :data-scheduled-allow="a.id"
              @click="scheduledApprovals?.resolve(a.id, true)"
            >
              允许
            </button>
            <button
              type="button"
              :data-scheduled-deny="a.id"
              @click="scheduledApprovals?.resolve(a.id, false)"
            >
              拒绝
            </button>
          </li>
        </ul>
      </section>
      <p v-if="monthUsageText" class="tp-note" data-month-usage>
        本月累计：{{ monthUsageText }}<template v-if="monthBudgetText"> · {{ monthBudgetText }}</template>
      </p>
      <p v-if="!list.length" class="tp-empty" data-task-empty>
        还没有任务。开一段对话、说出你想让它做的事，这里就会多一条。
      </p>
      <ul v-else class="tp-list">
      <li v-for="t in list" :key="t.id" :data-task="t.id" :data-task-status="t.status">
        <div class="tp-line">
          <span class="goal">{{ t.goal }}</span>
          <span class="meta">{{ STATUS_TEXT[t.status] }} · {{ when(t.updatedAt) }}</span>
        </div>
        <p v-if="t.accept" class="tp-tools" :data-task-accept="t.id">验收条件：{{ acceptanceText(t.accept) }}</p>
        <p v-if="verifyText(t)" class="tp-verify" :data-task-verify="t.id">{{ verifyText(t) }}</p>
        <p v-if="t.correctionUsed" class="tp-tools" :data-task-corrected="t.id">
          已自动纠正 1 次{{ t.verification?.ok ? '，随后通过核验' : '' }}
        </p>
        <p v-if="lastTools(t)" class="tp-tools" :data-task-tools="t.id">{{ lastTools(t) }}</p>
        <p v-if="taskUsageLine(t)" class="tp-tools" :data-task-usage="t.id">累计用量：{{ taskUsageLine(t) }}</p>
        <div v-if="t.plan?.length" class="tp-plan" :data-task-plan="t.id">
          <span class="tp-plan-head">
            计划：{{ t.plan.filter((s) => s.status === 'done').length }} / {{ t.plan.length }} 完成
          </span>
          <ol class="tp-plan-steps">
            <li v-for="s in t.plan" :key="s.id" :data-step-status="s.status">
              <span class="step-dot" />
              <span class="step-title">{{ s.title }}</span>
              <span class="step-state">{{ STEP_TEXT[s.status] }}</span>
            </li>
          </ol>
        </div>
        <div v-if="t.artifacts?.length" class="tp-artifacts" :data-task-artifacts="t.id">
          <span class="tp-artifacts-head">
            <template v-if="t.artifacts.length >= TASK_ARTIFACTS_MAX">
              最近 {{ t.artifacts.length }} 项
            </template>
            <template v-else>产物：{{ t.artifacts.length }} 项</template>
            <span v-if="t.corrections?.length" class="tp-artifact-notes-cap" data-artifact-notes-cap>
              备注 {{ t.corrections.length }} 条{{ t.corrections.length >= TASK_CORRECTIONS_MAX ? `（仅保留最近 ${TASK_CORRECTIONS_MAX} 条）` : '' }}
            </span>
          </span>
          <ul>
            <li v-for="a in t.artifacts" :key="a.id" :data-artifact-kind="a.kind">
              <span class="tp-artifact-label">{{ a.label }}</span>
              <span
                v-if="artifactMeta(a)"
                class="tp-artifact-src"
                :data-artifact-via="a.via ?? ''"
                >{{ artifactMeta(a) }}</span
              >
              <span
                v-if="artifactRev(a, t.artifacts)"
                class="tp-artifact-rev"
                data-artifact-rev
                title="按当前任务保留的产物计数（同一目标第 N 条）；被上限挤出的旧条目不追认"
                >{{ artifactRev(a, t.artifacts) }}</span
              >
              <button
                v-if="canEditArtifact(a)"
                class="tp-artifact-edit"
                data-artifact-edit
                title="在任务页直接改这条文本"
                @click="startEditArtifact(a)"
              >
                改
              </button>
              <button
                class="tp-artifact-note"
                data-artifact-note
                title="给这条产物追加一条更正 / 备注（不改原记录）"
                @click="startNoteArtifact(a)"
              >
                备注
              </button>
              <button
                v-if="canOpenArtifact(a)"
                class="tp-artifact-open"
                data-artifact-open
                title="切到工作台并定位到这张卡"
                @click="openArtifact(a)"
              >
                打开卡片
              </button>
              <div v-if="editingArtifact === a.id" class="tp-artifact-editor">
                <textarea
                  v-model="editDraft"
                  class="tp-artifact-edit-input"
                  data-artifact-edit-input
                  rows="3"
                  :aria-label="`改「${a.label}」的文本`"
                />
                <div class="tp-artifact-editor-actions">
                  <button class="tp-artifact-edit-save" data-artifact-edit-save @click="saveEditArtifact(a)">
                    保存
                  </button>
                  <button class="tp-artifact-edit-cancel" data-artifact-edit-cancel @click="cancelEditArtifact">
                    取消
                  </button>
                  <span v-if="editError" class="tp-artifact-edit-err" data-artifact-edit-error>{{ editError }}</span>
                </div>
              </div>
              <div v-if="notingArtifact === a.id" class="tp-artifact-editor tp-artifact-note-editor">
                <textarea
                  v-model="noteDraft"
                  class="tp-artifact-edit-input"
                  data-artifact-note-input
                  rows="2"
                  :placeholder="`写更正或备注（最多 ${TASK_CORRECTION_TEXT_MAX} 字，不改原记录）`"
                  :aria-label="`给「${a.label}」写更正或备注`"
                />
                <div class="tp-artifact-editor-actions">
                  <button class="tp-artifact-edit-save tp-artifact-note-save" data-artifact-note-save @click="saveNoteArtifact(t.id, a)">
                    追加
                  </button>
                  <button class="tp-artifact-edit-cancel tp-artifact-note-cancel" data-artifact-note-cancel @click="cancelNoteArtifact">
                    取消
                  </button>
                  <span v-if="noteError" class="tp-artifact-edit-err" data-artifact-note-error>{{ noteError }}</span>
                </div>
              </div>
              <ul v-if="notesOf(t, a).length" class="tp-artifact-notes" :data-artifact-notes="a.id">
                <li v-for="c in notesOf(t, a)" :key="c.id" :data-artifact-correction="c.id">
                  <span class="tp-artifact-note-text">更正 / 备注：{{ c.text }}</span>
                  <span class="tp-artifact-note-time">{{ when(c.at) }}</span>
                </li>
              </ul>
            </li>
          </ul>
        </div>
        <div v-if="t.runs.length" class="tp-runs">
          <button
            class="tp-runs-toggle"
            :data-task-runs-toggle="t.id"
            :aria-expanded="openRuns === t.id"
            :aria-controls="'task-runs-' + t.id"
            @click="toggleRuns(t.id)"
          >
            {{ runListLabel(t.runs.length) }}
            <span>{{ openRuns === t.id ? '收起' : '展开' }}</span>
          </button>
          <ol v-if="openRuns === t.id" :id="'task-runs-' + t.id" class="tp-run-list">
            <li
              v-for="(r, i) in t.runs"
              :key="i"
              :data-task-run="t.id + ':' + i"
              :data-run-status="r.status"
            >
              <div class="tp-run-head">
                <span>{{ when(r.startedAt) }}</span>
                <span>{{ STATUS_TEXT[r.status] }}</span>
                <span>{{ runDuration(r) }}</span>
                <span v-if="r.label" :data-run-label="t.id + ':' + i">{{ r.label }}</span>
                <span v-if="r.rounds" :data-run-rounds="t.id + ':' + i">最后请求：第 {{ r.rounds }} 轮</span>
              </div>
              <p class="tp-run-tools" :data-run-tools="t.id + ':' + i">{{ formatRunTools(r.tools) }}</p>
              <p
                v-if="r.checkpoint"
                class="tp-run-checkpoint"
                :data-run-checkpoint="t.id + ':' + i"
              >
                上次停在工具循环第 {{ r.checkpoint.round }} 轮 · {{ r.checkpoint.pending.length }} 条工具结果没回灌
              </p>
              <p v-if="r.usage" class="tp-run-usage" :data-run-usage="t.id + ':' + i">用量：{{ usageText(r.usage) }}</p>
              <!-- F-16：这次运行的动作计划（采纳后逐条写回状态；与执行链同一次运行） -->
              <details v-if="runPlan(r).length" class="tp-run-plan" :data-run-plan="t.id + ':' + i">
                <summary>
                  动作计划 · {{ runPlan(r).length }} 步
                  <span class="tsum">
                    {{ planSum(runPlan(r)).done }} 完成 /
                    {{ planSum(runPlan(r)).failed }} 失败
                  </span>
                </summary>
                <ol class="tp-run-plan-steps">
                  <li
                    v-for="s in runPlan(r)"
                    :key="s.n"
                    data-plan-step
                    :data-plan-n="s.n"
                    :data-plan-status="s.status"
                  >
                    <span class="pn">{{ s.n }}</span>
                    <span class="pt">{{ s.title }}</span>
                    <span class="ps">{{ PLAN_STATUS_LABEL[s.status] }}</span>
                    <span v-if="s.error" class="perr">{{ s.error }}</span>
                  </li>
                </ol>
              </details>
              <!-- C4.1：执行链逐条（工具 / 风险 / 审批结果 / 耗时 / 参数摘要） -->
              <details v-if="r.tools?.length" class="tp-run-trace" :data-run-trace="t.id + ':' + i">
                <summary>
                  执行链 · {{ r.tools.length }} 条
                  <span class="tsum">{{ traceNote(r.tools) }}</span>
                </summary>
                <ol class="tp-run-trace-list">
                  <li
                    v-for="(x, j) in r.tools"
                    :key="j"
                    :data-trace-ok="x.ok"
                    :data-trace-decision="x.decision ?? ''"
                  >
                    <span class="tok">{{ x.ok ? '✓' : '✗' }}</span>
                    <span class="tname">{{ x.name }}</span>
                    <span class="tmeta">{{ traceMeta(x) }}</span>
                    <span v-if="x.argsHint" class="targs">{{ x.argsHint }}</span>
                    <span v-if="x.resultHint" class="tres" data-tool-result-hint
                      >结果：{{ x.resultHint }}</span
                    >
                    <span v-if="x.error" class="terr">{{ x.error }}</span>
                    <details
                      v-if="x.resultBody"
                      class="tp-tool-body"
                      :data-tool-result-body="`${t.id}:${i}:${j}`"
                    >
                      <summary>
                        完整结果{{ x.resultTruncated ? '（已截断到上限）' : '' }}
                      </summary>
                      <pre data-tool-result-body-text>{{ x.resultBody }}</pre>
                    </details>
                  </li>
                </ol>
              </details>
              <button
                v-if="r.conversationId"
                class="link"
                :aria-label="`查看 ${when(r.startedAt)} 那次会话`"
                @click="openConversation({ ...t, conversationId: r.conversationId })"
              >
                查看那次会话
              </button>
            </li>
          </ol>
        </div>
        <div class="tp-actions">
          <button
            v-if="canResume(t)"
            class="link resume"
            :data-task-resume="t.id"
            title="把目标带回输入框（不会自动发送）"
            @click="resume(t)"
          >
            继续任务
          </button>
          <button
            v-if="t.conversationId"
            class="link"
            :data-task-open="t.id"
            @click="openConversation(t)"
          >
            查看会话
          </button>
          <button
            class="link del"
            :data-task-del="t.id"
            :data-confirm="confirm === t.id"
            :disabled="t.status === 'running'"
            :title="
              t.status === 'running'
                ? '运行中的任务不能删：先在对话里停止'
                : confirm === t.id
                  ? '再点一次确认删除'
                  : '删除这条任务（不删那次对话）'
            "
            @click="drop(t.id)"
          >
            {{ confirm === t.id ? '确认删除' : '删除' }}
          </button>
        </div>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.tp {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.tp-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-3);
}
.tp-empty {
  margin: 0;
  font-size: 12.8px;
  line-height: 1.7;
  color: var(--text-2);
}
.tp-err {
  margin: 0;
  font-size: 12px;
  color: var(--c-red);
}
.tp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tp-list li {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border-soft);
}
.tp-list li:last-child {
  border-bottom: none;
}
.tp-line {
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.goal {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.8px;
  color: var(--text-1);
}
.meta {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--text-3);
}
.tp-actions {
  display: flex;
  gap: 10px;
}
.link {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 11.5px;
  color: var(--text-2);
  cursor: pointer;
}
.link:hover {
  color: var(--text-1);
}
.link.resume {
  color: var(--accent);
}
.link.del[data-confirm='true'] {
  color: var(--c-red);
}
.tp-tools {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--text-3);
}
.tp-verify {
  margin: 2px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--danger, #b54708);
}
.tp-plan {
  margin: 4px 0 0;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.025);
}
.tp-plan-head {
  font-size: 11px;
  color: var(--text-3);
}
.tp-plan-steps {
  list-style: none;
  margin: 5px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.tp-plan-steps li {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-2);
}
.step-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-3);
  flex: none;
}
.tp-plan-steps li[data-step-status='doing'] .step-dot {
  background: var(--accent);
}
.tp-plan-steps li[data-step-status='done'] .step-dot {
  background: var(--c-green);
}
.step-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.step-state {
  font-size: 10px;
  color: var(--text-3);
  flex: none;
}
.tp-runs {
  margin-top: 6px;
}
.tp-runs-toggle {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: transparent;
  color: var(--text-3);
  font-size: 10.5px;
  padding: 3px 8px;
  cursor: pointer;
}
.tp-runs-toggle span {
  margin-left: 6px;
  color: var(--text-2);
}
.tp-run-list {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
/* F-16：这次运行的动作计划（默认收起；步骤 = 序号 + 人话 + 落点） */
.tp-run-plan,
.tp-run-trace {
  margin: 3px 0 0;
  font-size: 10.5px;
  color: var(--text-3);
}
.tp-run-plan summary,
.tp-run-trace summary {
  cursor: pointer;
  list-style: none;
}
.tp-run-plan summary::-webkit-details-marker,
.tp-run-trace summary::-webkit-details-marker {
  display: none;
}
.tp-run-plan summary::before,
.tp-run-trace summary::before {
  content: '▸ ';
}
.tp-run-plan[open] summary::before,
.tp-run-trace[open] summary::before {
  content: '▾ ';
}
.tsum {
  margin-left: 4px;
}
.tp-run-plan-steps,
.tp-run-trace-list {
  list-style: none;
  margin: 4px 0 2px;
  padding: 0 0 0 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  border-left: 1px solid var(--border-soft);
}
.tp-run-plan-steps li,
.tp-run-trace-list li {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
}
.pn {
  min-width: 12px;
  font-size: 10px;
  color: var(--text-3);
}
.pt {
  color: var(--text-1);
  font-size: 11px;
}
.ps {
  font-size: 10px;
  color: var(--text-3);
}
.ps[data-plan-status='failed'],
.tp-run-plan-steps li[data-plan-status='failed'] .ps,
.perr {
  color: var(--c-red);
}
.ps[data-plan-status='done'],
.tp-run-plan-steps li[data-plan-status='done'] .ps {
  color: var(--c-green);
}
.tok {
  font-size: 10px;
}
.tname {
  color: var(--text-1);
}
.tmeta {
  color: var(--text-3);
}
.targs,
.tres,
.terr {
  flex: 1 1 100%;
  color: var(--text-3);
  overflow-wrap: anywhere;
}
/* F-23：结果摘要与失败原因同一行宽；颜色比参数淡一档，失败原因仍最显眼 */
.tres {
  color: var(--text-2);
}
.terr {
  color: var(--c-red);
}
/* F-27：完整结果正文（本机内置工具）—— 折叠、限高、可滚动，不撑爆任务页 */
.tp-tool-body {
  flex: 1 1 100%;
  font-size: 10.5px;
  color: var(--text-2);
}
.tp-tool-body summary {
  cursor: pointer;
  color: var(--text-3);
}
.tp-tool-body pre {
  margin: 4px 0 0;
  padding: 6px 8px;
  max-height: 220px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--line);
  border-radius: 6px;
}
.tp-run-list li {
  border-left: 2px solid var(--line);
  padding-left: 9px;
}
.tp-run-head {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 10.5px;
  color: var(--text-3);
}
.tp-run-tools {
  margin: 2px 0 0;
  font-size: 10.5px;
  color: var(--text-2);
  overflow-wrap: anywhere;
}
.tp-artifacts {
  margin: 6px 0 0;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.02);
}
.tp-artifacts-head {
  font-size: 10.5px;
  color: var(--text-3);
}
.tp-artifacts ul {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tp-artifacts li {
  font-size: 11.5px;
  color: var(--text-2);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0;
  min-width: 0;
}
/* 标签占满剩余宽并自己省略：来源 / 版本 / 按钮固定在行尾，长标签不会把它们挤出可视区 */
.tp-artifact-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tp-artifact-src,
.tp-artifact-rev,
.tp-artifact-open,
.tp-artifact-edit,
.tp-artifact-note {
  flex: 0 0 auto;
  white-space: nowrap;
}
.tp-artifact-src {
  margin-left: 6px;
  color: var(--text-3);
}
.tp-artifact-rev {
  margin-left: 6px;
  color: var(--warn, #8a5a20);
}
.tp-artifact-open {
  margin-left: 6px;
  padding: 0 5px;
  font-size: 10.5px;
  color: var(--text-2);
  background: none;
  border: 1px solid var(--line);
  border-radius: 6px;
  cursor: pointer;
}
.tp-artifact-open:hover {
  border-color: var(--accent);
  color: var(--text-1);
}
.tp-artifact-edit,
.tp-artifact-note {
  margin-left: 6px;
  padding: 0 6px;
  font-size: 10.5px;
  color: var(--text-2);
  background: none;
  border: 1px solid var(--line);
  border-radius: 6px;
  cursor: pointer;
}
.tp-artifact-edit:hover,
.tp-artifact-note:hover {
  border-color: var(--accent);
  color: var(--text-1);
}
/* F-28：追加式更正列表 —— 挂在被更正的产物行下面，不顶掉原产物 */
.tp-artifacts ul.tp-artifact-notes {
  flex: 1 1 100%;
  margin: 2px 0 2px 10px;
  padding-left: 8px;
  border-left: 2px solid var(--line);
  gap: 1px;
}
.tp-artifacts ul.tp-artifact-notes li {
  font-size: 10.5px;
  color: var(--text-3);
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.tp-artifact-note-text {
  overflow-wrap: anywhere;
}
.tp-artifact-note-time {
  opacity: 0.8;
}
.tp-artifact-notes-cap {
  margin-left: 6px;
  font-size: 10px;
  color: var(--text-3);
}
/* F-26：编辑器独占一行（li 已允许换行），长文本三行起步 */
.tp-artifact-editor {
  flex: 1 1 100%;
  margin-top: 4px;
}
.tp-artifact-edit-input {
  width: 100%;
  box-sizing: border-box;
  padding: 5px 7px;
  font: inherit;
  font-size: 11.5px;
  color: var(--text-1);
  background: var(--bg-card-soft, transparent);
  border: 1px solid var(--line);
  border-radius: 6px;
  resize: vertical;
}
.tp-artifact-editor-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
}
.tp-artifact-edit-save,
.tp-artifact-edit-cancel {
  padding: 1px 8px;
  font-size: 10.5px;
  color: var(--text-2);
  background: none;
  border: 1px solid var(--line);
  border-radius: 6px;
  cursor: pointer;
}
.tp-artifact-edit-save {
  color: var(--text-1);
  border-color: var(--accent);
}
.tp-artifact-edit-err {
  color: var(--c-red);
  font-size: 10.5px;
  overflow-wrap: anywhere;
}
</style>
