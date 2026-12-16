<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import { ListChecks, Maximize2 } from 'lucide-vue-next'
import type { CardDataApi } from '../../vue/cardData'
import { todosOf } from '../../vue/instanceData'
import type { CardExpandFn } from '../../vue/expandFlip'

/**
 * `moduleId` 是**模块** id、`instanceId` 是**实例** id（第二张待办卡是 `todo:2`）。
 * 两者都要：判定"这是不是第二张"靠的是它们不相等（见 `instanceData.ts`）。
 */
const props = defineProps<{ variant: string; chromeless?: boolean; moduleId?: string; instanceId?: string }>()
const cards = inject<CardDataApi>('cardData')!
const draft = ref('')
/**
 * 清单**按实例取**（F-01 阶段 2 第二个字段，2026-10-29）：两张待办卡各管各的清单。
 * 判定在 `instanceData.ts`（纯函数、锁 100）；加/勾/删都把两个 id 原样传下去，
 * 组件里不放"是不是第二张"的判断逻辑。
 */
const mine = computed(() => todosOf(cards.state, props.moduleId, props.instanceId))
const open = computed(() => mine.value.filter((t) => !t.done))
const done = computed(() => mine.value.filter((t) => t.done))
/**
 * 卡头两段：默认看待办；点「完成 N」切到已完成段（X-Hub 的计数 tab 语言）。
 * `compact` 形态没有分段（空间不够），保持只列未完成。已完成清空时自动切回待办，
 * 避免停在空段上找不到输入框。
 */
const doneOpen = ref(false)
// chromeless（产物预览等）没有卡头可切段：保持旧行为，未完成与已完成都显示
const showDone = computed(() => props.chromeless || (props.variant !== 'compact' && doneOpen.value))
const showOpen = computed(() => props.chromeless || props.variant === 'compact' || !doneOpen.value)
watch(done, (v) => {
  if (!v.length) doneOpen.value = false
})

/**
 * 「展开」通道（视觉刀 1·四）：GridLayout provide `cardExpand`，这里 inject 后把
 * 模块 id / 实例 id / 根元素交出去，展开 overlay 里用完全相同的 props 复刻同一张卡。
 * 没有宿主 provide（浮窗等）时为 null —— 按钮不渲染，不摆一个点了没反应的死钮。
 */
const expand = inject<CardExpandFn | null>('cardExpand', null)
const rootEl = ref<HTMLElement | null>(null)

function requestExpand(): void {
  if (!expand || !rootEl.value || !props.moduleId || !props.instanceId) return
  expand(props.moduleId, props.instanceId, rootEl.value)
}

function submit(e: KeyboardEvent) {
  if (e.key !== 'Enter') return
  cards.addTodo(draft.value, props.moduleId, props.instanceId)
  draft.value = ''
}
</script>

<template>
  <div ref="rootEl" class="card">
    <div v-if="!chromeless" class="card-head">
      <ListChecks :size="14" /><span>待办</span>
      <!-- 展开钮与计数打成一组靠右，展开钮在计数左侧（2026-11-28 reviewer 必须修 #3）：
           卡头最右是 GridLayout 的 .detach 热区（26×26，opacity:0 也吃点击），展开钮必须
           完全离开它 —— 按钮最右缘距卡右缘 = 卡头右 padding 12 + 计数宽 + 组内间距 12 ≥ 44px，
           距卡顶 = 卡头上 padding 12 + 行内居中 ≈ 16px，两个方向都出了热区。 -->
      <span class="head-right">
        <button v-if="expand" class="expand" data-card-expand title="展开详情" aria-label="展开待办详情" @click="requestExpand">
          <Maximize2 :size="12" />
        </button>
        <template v-if="variant !== 'compact' && !chromeless">
          <button
            type="button"
            class="tab"
            :data-active="!doneOpen"
            data-todo-tab="open"
            :aria-pressed="!doneOpen"
            @click="doneOpen = false"
          >
            待办 {{ open.length }}
          </button>
          <button
            v-if="done.length"
            type="button"
            class="tab done-tab"
            :data-active="doneOpen"
            data-todo-tab="done"
            :aria-pressed="doneOpen"
            @click="doneOpen = true"
          >
            完成 {{ done.length }}
          </button>
        </template>
        <span v-else class="muted count">{{ open.length }} 项</span>
      </span>
    </div>
    <div class="card-body">
      <ul v-if="showOpen" class="list" data-todo-list="open">
        <li v-for="t in open" :key="t.id" :data-todo-id="t.id">
          <label>
            <input type="checkbox" :checked="t.done" @change="cards.toggleTodo(t.id, moduleId, instanceId)" />
            <span>{{ t.text }}</span>
          </label>
          <button class="del" :aria-label="`删除待办：${t.text}`" title="删除" @click="cards.removeTodo(t.id, moduleId, instanceId)">×</button>
        </li>
      </ul>
      <p v-if="showOpen && !open.length" class="muted empty">还没有待办</p>
      <template v-if="showDone && done.length">
        <ul class="list done" data-todo-list="done">
          <li v-for="t in done" :key="t.id" :data-todo-id="t.id">
            <label><input type="checkbox" checked @change="cards.toggleTodo(t.id, moduleId, instanceId)" /><span>{{ t.text }}</span></label>
          </li>
        </ul>
      </template>
      <input
        v-if="showOpen"
        v-model="draft"
        class="add"
        placeholder="添加待办，回车确认"
        aria-label="添加待办"
        @keydown="submit"
      />
    </div>
  </div>
</template>

<style scoped>
/* 展开钮 + 计数一组靠右：margin-left:auto 从计数挪到组上 —— 浮窗里没有展开钮
   （FloatShell 不 provide cardExpand），计数还得独自靠右。组内间距 12px（≥10px，
   展开钮的热区 ::after 外扩 6px 也吃不满这个缝，不会盖到计数上）。 */
.head-right {
  margin-left: auto;
  /* 卡头最右是 GridLayout 的 26×26 detach 热区；计数 tab 也是可点元素，
     必须整体让开 —— 否则点最右侧 tab 的右缘会拆卡而不是切段。 */
  padding-right: 26px;
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
.card-head .count {
  font-size: 12px;
}
/* 计数分段：只染底与边，不染正文；active 用卡片身份色，未选保持弱化 */
.tab {
  border: 1px solid color-mix(in srgb, var(--border-soft) 80%, transparent);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-3);
  font-size: 11px;
  line-height: 18px;
  padding: 0 7px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  white-space: nowrap;
}
.tab:hover {
  color: var(--text-1);
}
.tab[data-active='true'] {
  color: var(--text-1);
  border-color: color-mix(in srgb, var(--mod, var(--brand-500)) 42%, transparent);
  background: color-mix(in srgb, var(--mod, var(--brand-500)) 16%, transparent);
}
.done-tab[data-active='true'] {
  color: var(--text-2);
}
/* 「展开」钮：计数左侧的一枚小图标钮（视觉刀 1·四，2026-11-28 reviewer 必须修 #3
   从卡头最右挪过来躲 detach 热区）。视觉 12×12，热区外扩与 .del 同一做法 ——
   行高 23px，各向扩 6px 后恰好铺满行头、不越界。 */
.expand {
  position: relative;
  display: grid;
  place-items: center;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text-3);
  line-height: 1;
  cursor: pointer;
}
.expand:hover {
  color: var(--text-1);
}
.expand::after {
  content: '';
  position: absolute;
  inset: -6px;
  min-width: 26px;
  min-height: 25px;
}
.list {
  list-style: none;
  margin: 0 0 var(--space-2);
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: clamp(2px, 0.6cqw, 8px);
}
.list li {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.list label {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: 1;
  min-width: 0;
  font-size: clamp(12px, 1.4cqw, 15px);
}
.list span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.empty {
  margin: 0 0 var(--space-2);
  font-size: 12px;
}
.done {
  opacity: 0.55;
}
.done span {
  text-decoration: line-through;
}
.del {
  position: relative;
  border: none;
  background: transparent;
  color: var(--text-3);
  padding: 0 var(--space-1);
  line-height: 1;
}
/* 视觉只有 18×13px，手指几乎点不中（2026-10-13 无障碍走查：全仓最小热区就这两枚）。
   行距 23px：垂直各扩 6px 后命中区 31×25，恰好铺满行、不越到相邻行（同行头图标钮的做法）。
   注意：外扩会让 scrollWidth > clientWidth —— 「不裁字」守卫已按"文本自身放得下"排除这种
   热区伪元素，不然它会把 18px 宽的 × 误判成被裁文本（实测踩过一次）。 */
.del::after {
  content: '';
  position: absolute;
  inset: -6px;
  min-width: 26px;
  min-height: 25px;
}
.add {
  width: 100%;
  font-size: clamp(12px, 1.4cqw, 15px);
}
</style>
