<script setup lang="ts">
/**
 * 「任务」面板（通用 agent 应用转型 C3，2026-11-30）。
 *
 * 这是一条**主线的展示层**：你和 AI 的每一次委托在这里是一条任务 ——
 * 目标（你那条消息）、状态、时间、以及它对应哪次对话。
 *
 * 四条纪律：
 * 1. **零执行、零 invoke、零计时器**：这一页只读账本与跳会话（与定时页同一条边界）。
 * 2. **不复制消息正文**：任务只存目标一行 + `conversationId`；全文在那次对话里。
 * 3. **如实说清没并入的东西**：定时 / 工作流的运行**没有**变成任务（v1），页面上写明，
 *    不让用户以为这里能看到全部运行。
 * 4. **删除两步**：与记忆 / 资料 / 定时同款（第一下变「确认删除」）。
 */
import { computed, inject, nextTick, ref } from 'vue'
import type { AiSessionsApi } from '../useAiSessions'
import type { CommandBus } from '../commandBus'
import type { TasksApi } from '../useTasks'
import type { Task } from '../tasks'
import {
  TASK_STATUS_LABEL as STATUS_TEXT,
  TASK_STEP_STATUS_LABEL as STEP_TEXT,
  TASK_ARTIFACTS_MAX,
  formatRunTools,
  runDuration,
  runListLabel,
  type TaskRun,
  type ToolTrace,
} from '../tasks'
import { PLAN_STATUS_LABEL, planSummary, type PlanStep } from '../plan'
import { isDesktop } from '../useShell'

const api = inject<TasksApi | null>('tasks', null)
const sessions = inject<AiSessionsApi | null>('aiSessions', null)
const bus = inject<CommandBus | null>('commandBus', null)

const list = computed(() => api?.tasks.value ?? [])
const confirm = ref<string | null>(null)
const openRuns = ref<string | null>(null)

function toggleRuns(id: string): void {
  openRuns.value = openRuns.value === id ? null : id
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
  return `${[sourceText(x.source), riskText(x.risk), decisionText(x.decision)].filter(Boolean).join(' · ')} · ${x.ms} ms`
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
  await nextTick()
  try {
    await sessions.load(convId)
  } catch {
    // 会话可能已被删除：切页后本面板**已经卸载**，在这里写 notice 没人渲染 ——
    // 如实交给对话坞（C2 起它渲染 `sessions.error` / `data-chat-load-error`），不再留死提示。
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
        定时任务与工作流的运行暂未并进来。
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
        <p v-if="lastTools(t)" class="tp-tools" :data-task-tools="t.id">{{ lastTools(t) }}</p>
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
          </span>
          <ul>
            <li v-for="a in t.artifacts" :key="a.id" :data-artifact-kind="a.kind">{{ a.label }}</li>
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
              </div>
              <p class="tp-run-tools" :data-run-tools="t.id + ':' + i">{{ formatRunTools(r.tools) }}</p>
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
                    <span v-if="x.error" class="terr">{{ x.error }}</span>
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
            :title="confirm === t.id ? '再点一次确认删除' : '删除这条任务（不删那次对话）'"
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
.link.del[data-confirm='true'] {
  color: var(--c-red);
}
.tp-tools {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--text-3);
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
.terr {
  flex: 1 1 100%;
  color: var(--text-3);
  overflow-wrap: anywhere;
}
.terr {
  color: var(--c-red);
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
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
