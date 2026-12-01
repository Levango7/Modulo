<script setup lang="ts">
/**
 * 「定时」真实页（2026-11-29）。
 *
 * 与知识库页同一形态：薄壳页 —— 标题 + 平台感知的副标题 + 三条产品边界文案 + 面板。
 * 页本身**不含任何业务逻辑**：任务清单、表单、运行记录都在 `CronPanel` 里。
 *
 * 三条边界文案上页的理由：定时任务会**替用户花钱**（到点真调一次模型服务），
 * 且结果**不自动写进版面** —— 这两句是「诚实优先」原则的硬要求，不能只藏在
 * 某个折叠区或帮助文档里。副标题按平台切换：网页版没有模型服务通道，不能
 * 说「到点自动跑」。
 */
import { isDesktop } from '../useShell'
import CronPanel from './CronPanel.vue'
</script>

<template>
  <div class="cpage" data-cron-page>
    <header class="cpage-head">
      <h1 class="cpage-title">定时</h1>
      <p class="cpage-sub">
        {{ isDesktop ? '到点让 AI 替你跑一句。' : '这一页在桌面版才有完整的定时能力。' }}
      </p>
    </header>
    <!-- 三条边界：花钱 / 不自动写版面 / 重复规则怎么算（桌面版才有执行面，才摆得出来） -->
    <ul v-if="isDesktop" class="cpage-bounds" data-cron-bounds>
      <li>到点会真的调一次模型服务（可能花钱）。任务只由你在这里显式创建；到点那一刻应用在跑才会触发，过了这一分钟还没跑就记一条「错过」，不补跑。</li>
      <li>结果不自动写进版面：跑成功的话，结果存在运行记录里（每条截 2000 字），全文在那次对话自己的历史里；跑失败会单独记下错误（失败前已经生成的那部分文本可能也留着）。错误会截断，地址 / 路径等细节会隐去，排查请看模型服务设置。</li>
      <li>重复规则只有「每天几点」，可再加「每周几」或「每月几号」；两个都填 = 都要满足才跑。重复规则不满足的日子直接跳过，不记错过。</li>
    </ul>
    <div class="cpage-body">
      <CronPanel />
    </div>
  </div>
</template>

<style scoped>
.cpage {
  max-width: 720px;
  margin: 0 auto;
  padding: var(--space-4) var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.cpage-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cpage-title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  color: var(--text-1);
}
.cpage-sub {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-3);
}
.cpage-bounds {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text-2);
}
.cpage-bounds li::marker {
  color: var(--text-3);
}
.cpage-body {
  display: flex;
  flex-direction: column;
}
</style>
