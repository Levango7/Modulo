<script setup lang="ts">
import { computed } from 'vue'
import {
  AlarmClock,
  Bell,
  Bot,
  CircleUserRound,
  Clock,
  ClipboardCheck,
  FileOutput,
  Monitor,
  Plug,
  Server,
  type LucideIcon,
} from 'lucide-vue-next'
import { PAGE_LABEL, PLACEHOLDER_NOTE, type PlaceholderPageId } from '../pages'

/**
 * 诚实占位页（视觉刀 2·二）。**十个占位目的地**此刻没有真实内容，
 * 这页就如实说三件事：
 *
 * 1. 顶部第一句讲产品现状——「这一页还在建设中」（远程页更直接：未立项）；
 * 2. 数据口径——真东西现在住在哪（哪张卡 / 哪个模块 / 哪条链路）；
 * 3. 不摆假列表、假状态、假计数。
 *
 * `chat` / `workbench` / `settings` 永不进这页（写穿既有 view 或开设置面板）。
 *
 * 文案纪律（reviewer M-4）：页面上**不出现内部代号**（如「刀 2b」）——
 * 用户看得见的句子只讲产品现状，不讲我们的施工批次名。
 */
const props = defineProps<{
  page: PlaceholderPageId
}>()

const ICONS: Record<PlaceholderPageId, LucideIcon> = {
  tasks: ClipboardCheck,
  cron: AlarmClock,
  agent: Bot,
  plugins: Plug,
  docs: FileOutput,
  minutes: Clock,
  knowledge: Server,
  remote: Monitor,
  user: CircleUserRound,
  notify: Bell,
}

const icon = computed(() => ICONS[props.page])
/**
 * 顶部第一句：只讲产品现状，不讲施工批次（reviewer M-4）。
 * 远程页与别的页分开说：它不是「还没搬」，是**没立项**。
 */
const phaseLine = computed(() =>
  props.page === 'remote' ? '远程能力未立项' : '这一页还在建设中',
)
const note = computed(() => PLACEHOLDER_NOTE[props.page] ?? '')
</script>

<template>
  <div class="ph" :data-placeholder-page="page">
    <div class="ph-card">
      <component :is="icon" :size="30" class="ph-ico" />
      <h1>{{ PAGE_LABEL[page] }}</h1>
      <p class="phase">{{ phaseLine }}</p>
      <p class="note">{{ note }}</p>
    </div>
  </div>
</template>

<style scoped>
.ph {
  display: grid;
  place-items: center;
  height: 100%;
  padding: var(--space-6);
}
.ph-card {
  display: flex;
  max-width: 480px;
  width: 100%;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
  border-radius: var(--radius-xl);
  border: 1px solid var(--border-soft);
  background: var(--bg-card);
  box-shadow: var(--shadow-card);
  padding: 28px 26px;
}
.ph-ico {
  color: var(--accent);
}
h1 {
  margin: 0;
  font-size: 19px;
  font-weight: 680;
  color: var(--text-1);
}
.phase {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--accent);
}
.note {
  margin: 0;
  font-size: 12.8px;
  line-height: 1.7;
  color: var(--text-2);
}
</style>
