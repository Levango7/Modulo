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
import { TASK_STATUS_LABEL as STATUS_TEXT } from '../tasks'
import { traceSummary, type ToolTraceEntry, type TraceSummary } from '../toolTrace'
import { isDesktop } from '../useShell'

const api = inject<TasksApi | null>('tasks', null)
const sessions = inject<AiSessionsApi | null>('aiSessions', null)
const bus = inject<CommandBus | null>('commandBus', null)

const list = computed(() => api?.tasks.value ?? [])
const confirm = ref<string | null>(null)

/**
 * 执行链（C4）：**这条任务每一步的工具调用**（工具 / 审批结果 / 成败 / 耗时 / 参数摘要）。
 *
 * 摊平口径：按运行的先后顺序、运行内按发生顺序 —— 读起来就是"当时发生了什么"的顺序。
 * 一次算好、每条任务一份（模板里不重复摊）。
 */
function traceOf(t: Task): ToolTraceEntry[] {
  const out: ToolTraceEntry[] = []
  for (const r of t.runs) for (const e of r.toolTrace) out.push(e)
  return out
}

const traces = computed(() => {
  const m = new Map<string, { entries: ToolTraceEntry[]; summary: TraceSummary }>()
  for (const t of list.value) {
    const entries = traceOf(t)
    m.set(t.id, { entries, summary: traceSummary(entries) })
  }
  return m
})

/** 审批结果的人话（三个值：自动 / 已允许 / 被拒绝） */
function decisionText(d: ToolTraceEntry['decision']): string {
  if (d === 'auto') return '自动'
  if (d === 'allowed') return '已允许'
  return '被拒绝'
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
        这里记的是你和 AI 的每一次委托：目标（你那条消息）、状态、时间、对应哪次对话，
        以及那一次里它调用过哪些工具、哪一步要过你点头。定时任务与工作流的运行暂未并进来。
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
        <!-- 执行链（C4）：默认收起；展开是逐条 —— 工具 / 审批 / 成败 / 耗时 / 参数摘要 -->
        <details v-if="traces.get(t.id)?.entries.length" class="tp-trace" :data-task-trace="t.id">
          <summary>
            执行链 · {{ traces.get(t.id)?.entries.length }} 次调用
            <span class="tsum">{{ traces.get(t.id)?.summary.ok }} 成功 /
              {{ traces.get(t.id)?.summary.failed }} 失败</span>
          </summary>
          <ol class="tp-trace-list">
            <li
              v-for="(e, i) in traces.get(t.id)?.entries ?? []"
              :key="`${t.id}-${i}`"
              data-trace-entry
              :data-trace-name="e.name"
              :data-trace-ok="e.ok"
              :data-trace-decision="e.decision"
            >
              <span class="tname">{{ e.name }}</span>
              <span class="tdec" :data-decision="e.decision">{{ decisionText(e.decision) }}</span>
              <span class="tok">{{ e.ok ? '成功' : '失败' }}</span>
              <span class="tdur">{{ e.durationMs }} ms</span>
              <span v-if="e.argsText" class="targs">{{ e.argsText }}</span>
              <span v-if="e.error" class="terr">{{ e.error }}</span>
            </li>
          </ol>
        </details>
        <p v-else-if="t.runs.length" class="tp-none" data-task-no-trace>
          这次运行没有工具调用记录。
        </p>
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
/* 执行链（C4）：默认收起的一条；展开是逐行的事实，不做美化 */
.tp-trace {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--text-3);
}
.tp-trace summary {
  cursor: pointer;
  list-style: none;
}
.tp-trace summary::-webkit-details-marker {
  display: none;
}
.tp-trace summary::before {
  content: '▸ ';
}
.tp-trace[open] summary::before {
  content: '▾ ';
}
.tsum {
  margin-left: 6px;
  color: var(--text-3);
}
.tp-trace-list {
  list-style: none;
  margin: 4px 0 2px;
  padding: 0 0 0 14px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  border-left: 1px solid var(--border-soft);
}
.tp-trace-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
}
.tname {
  color: var(--text-1);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
}
.tdec {
  font-size: 11px;
}
.tdec[data-decision='denied'] {
  color: var(--c-red);
}
.tdec[data-decision='allowed'],
.tdec[data-decision='auto'] {
  color: var(--text-3);
}
.tok {
  font-size: 11px;
  color: var(--text-2);
}
.tdur {
  font-size: 11px;
  color: var(--text-3);
}
.targs {
  flex: 1 1 100%;
  font-size: 10.5px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.terr {
  flex: 1 1 100%;
  font-size: 10.5px;
  color: var(--c-red);
}
.tp-none {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--text-3);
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
</style>
