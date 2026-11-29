<script setup lang="ts">
/**
 * 知识库页（视觉刀 2b 第一刀）。
 *
 * 侧栏「知识库」是一级目的地：它不再是一张诚实占位卡，而是一个**真页面**。
 * 这一页只做三件事：说清这页是干什么的、把资料清单摆出来、给一个导入入口。
 * 资料的状态**不在这里存** —— 唯一拥有者仍是 App（`provide('knowledge')`），
 * 页面只是它的一个视图（状态零复制）。
 *
 * 文案纪律：页面上**不出现内部代号**（如「刀 2b」）——用户看得见的句子只讲产品现状。
 */
import KnowledgePanel from './KnowledgePanel.vue'
</script>

<template>
  <div class="kpage" data-knowledge-page>
    <header class="kpage-head">
      <h1 class="kpage-title">知识库</h1>
      <p class="kpage-sub">
        导入本地文本资料，聊天里用 <span class="at">@</span> 引用它；喂给模型的就是每份资料的摘录。
      </p>
    </header>
    <div class="kpage-body">
      <KnowledgePanel />
    </div>
  </div>
</template>

<style scoped>
.kpage {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-5) var(--space-2) var(--space-6);
}
.kpage-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 720px;
}
.kpage-title {
  margin: 0;
  font-size: 19px;
  font-weight: 680;
  color: var(--text-1);
}
.kpage-sub {
  margin: 0;
  font-size: 12.8px;
  line-height: 1.7;
  color: var(--text-2);
}
.at {
  padding: 0 3px;
  border-radius: 3px;
  background: var(--bg-card-soft);
  color: var(--text-1);
  font-weight: 600;
}
.kpage-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  max-width: 720px;
}
</style>
