<script setup lang="ts">
/**
 * 「任务」真实页（通用 agent 应用转型 C3，2026-11-30）。
 *
 * 与知识库 / 定时页同一形态：薄壳页 —— 标题 + 一句边界说明 + 面板。
 * 页本身不含业务逻辑：账本在 `useTasks`，清洗与状态机在 `tasks.ts`。
 */
import TaskPanel from './TaskPanel.vue'
</script>

<template>
  <div class="tpage" data-task-page>
    <header class="tpage-head">
      <h1 class="tpage-title">任务</h1>
      <p class="tpage-sub">你和 AI 的每一次委托，在这里有一条可回看的记录。</p>
    </header>
    <div class="tpage-body">
      <TaskPanel />
    </div>
  </div>
</template>

<style scoped>
.tpage {
  max-width: 720px;
  margin: 0 auto;
  padding: 32px 24px 48px;
}
.tpage-head {
  margin-bottom: var(--space-4);
}
.tpage-title {
  margin: 0 0 6px;
  font-size: 22px;
  font-weight: 600;
  color: var(--text-1);
}
.tpage-sub {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-3);
}
</style>
