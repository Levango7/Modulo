<script setup lang="ts">
/**
 * 设置页「实验室 → 能力清单」（通用 agent 应用转型 C1，2026-11-30）。
 *
 * 只读：把工具注册表里**内置的工具**列出来，标清每个是「只读」还是「写入」、审批是「每次确认」还是「自动」。
 * 这一页存在的理由很朴素 —— 用户有权知道这个 AI 能对他的数据做什么；而在此之前，
 * 这份清单只存在于代码里。
 *
 * 三条不写：
 * 1. **不写「可以开关」**：C1 不做启用 / 停用，摆一个点不动的开关就是假界面。
 * 2. **审批策略照实标**：C2 起写与外部工具逐次确认、只读自动 —— 清单把「每次确认 / 自动」
 *    一起列出来（只读分类不足以说明会不会打断用户）。
 * 3. **不列 MCP 动态工具**：它们的清单要起子进程才拿得到，而设置页的纪律是
 *    「打开面板零进程、零网络」（见 `McpSection.vue` 的头注释）—— 直说不在表里。
 */
import { computed } from 'vue'
import { TOOL_ENTRIES } from '../toolRegistry'

const rows = computed(() =>
  TOOL_ENTRIES.map((e) => ({
    wireName: e.wireName,
    label: e.label,
    risk: e.risk,
    riskText: e.risk === 'read' ? '只读' : e.risk === 'write' ? '写入' : '未知',
    approval: e.approval,
    approvalText: e.approval === 'always' ? '每次确认' : e.approval === 'auto' ? '自动' : '未知',
  })),
)
</script>

<template>
  <section data-tool-registry>
    <h3>能力清单</h3>
    <p class="muted small">
      模型在对话里能调用的<b>内置工具</b>共 {{ rows.length }} 个。「只读」只看不改；
      「写入」会改动你的数据。
    </p>
    <ul class="tools">
      <li
        v-for="r in rows"
        :key="r.wireName"
        :data-tool-registry-item="r.wireName"
        :data-risk="r.risk"
        :data-approval="r.approval"
      >
        <span class="t">{{ r.label }}</span>
        <span class="n">{{ r.wireName }}</span>
        <span class="risk" :class="r.risk">{{ r.riskText }}</span>
        <span class="appr">{{ r.approvalText }}</span>
      </li>
    </ul>
    <p class="muted small" data-tool-registry-mcp-note>
      MCP 服务提供的工具不在这张表里：名字与参数由服务给，接上之后才看得见。
    </p>
  </section>
</template>

<style scoped>
.tools {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tools li {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 3px 0;
  border-bottom: 1px solid var(--border-soft);
  font-size: 12.5px;
}
.tools li:last-child {
  border-bottom: none;
}
.t {
  color: var(--text-1);
}
.n {
  color: var(--text-3);
  font-size: 11px;
  font-family: var(--font-mono, monospace);
}
.risk {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-3);
}
.risk.write {
  color: var(--c-amber, var(--text-2));
}
.appr {
  font-size: 11px;
  color: var(--text-3);
}
</style>
