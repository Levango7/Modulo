<script setup lang="ts">
/**
 * C11.4a：只读旁路卡片。只展示 lane 自己的气泡与状态，**不渲染**工具行 / 审批 / 计划。
 * 状态与内容都在 `agentRuntime` 里；本组件只转发停止 / 关闭。
 */
import type { AgentLaneApi, AgentLaneStatus } from '../agentLane'

const props = defineProps<{ lane: AgentLaneApi }>()
const emit = defineEmits<{
  (e: 'stop'): void
  (e: 'dismiss'): void
}>()

const STATUS_LABEL: Record<AgentLaneStatus, string> = {
  running: '只读旁路 · 进行中',
  done: '只读旁路 · 完成',
  failed: '只读旁路 · 失败',
  cancelled: '只读旁路 · 已停止',
}
</script>

<template>
  <section class="lane" data-agent-lane :data-status="props.lane.status.value">
    <header class="lane-head">
      <span class="lane-title">{{ STATUS_LABEL[props.lane.status.value] }}</span>
      <span v-if="props.lane.reads.value" class="lane-reads" data-agent-lane-reads>
        读取 {{ props.lane.reads.value }} 次
      </span>
      <button
        v-if="props.lane.status.value === 'running'"
        class="link"
        data-agent-lane-stop
        @click="emit('stop')"
      >
        停止
      </button>
      <button
        v-else
        class="link"
        data-agent-lane-dismiss
        @click="emit('dismiss')"
      >
        关闭
      </button>
    </header>
    <p v-if="props.lane.notice.value" class="lane-notice" data-agent-lane-notice>
      {{ props.lane.notice.value }}
    </p>
    <div class="lane-thread">
      <p
        v-for="(t, i) in props.lane.turns.value"
        :key="i"
        class="lane-bubble"
        :data-role="t.role"
        :data-status="t.status"
      >
        <span v-if="t.content">{{ t.content }}</span>
        <span v-else-if="t.status === 'streaming'" class="muted">…</span>
      </p>
    </div>
    <p class="lane-hint">只读：仅带 context_read 一张工具，不改版面；这次问答会作为一条普通会话进入历史。</p>
  </section>
</template>

<style scoped>
.lane {
  border: 1px solid var(--line, #d8d2c4);
  border-radius: 8px;
  margin: 0 0 8px;
  padding: 8px 10px;
  background: var(--surface-2, #faf8f3);
}
.lane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.lane-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2, #6b645a);
}
.lane-notice {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--warn, #8a5a20);
}
.lane-reads {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-3, #9a9286);
}
.lane-thread {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 6px;
  max-height: 180px;
  overflow: auto;
}
.lane-bubble {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  white-space: pre-wrap;
}
.lane-bubble[data-role='user'] {
  color: var(--text-2, #6b645a);
}
.lane-bubble[data-role='user']::before {
  content: '你：';
}
.lane-bubble[data-role='assistant']::before {
  content: '旁路：';
}
.lane-hint {
  margin: 6px 0 0;
  font-size: 11px;
  color: var(--text-3, #9a9286);
}
.muted {
  color: var(--text-3, #9a9286);
}
</style>
