<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Bell, ClipboardCheck, Ellipsis, LayoutDashboard, MessageSquare, type LucideIcon } from 'lucide-vue-next'
import { type PageId } from '../pages'

/**
 * 底部玻璃 Dock（视觉刀 2·二，效果⑤）。四枚 quick-nav：对话 / 任务 / 工作台 / 通知，
 * 外加**第 5 枚「更多」**（2026-11-29 reviewer 修复 I-5）。
 *
 * 为什么要有第 5 枚：≤767 时侧栏整条藏起，Dock 就是唯一导航 —— 但四枚只够到
 * 四个目的地，剩下八个（定时 / Agent / 插件 / 功能 / 知识库 / 远程 / 用户 / 设置）
 * 在窄屏**根本够不着**。「更多」开一张全目的地抽屉（`PageSheet.vue`），
 * 十三个目的地一次列全，点哪回哪。
 *
 * 出场条件由 App 给（`dockShown`）：对话态与工作台底栏在位时它缺席 ——
 * 那两处底部已经是 composer / 坞条，Dock 浮上去会盖住 `[data-chat-bar]`
 * （E2E 真点它中心，碰不得）。占位页与编辑态它才是底部导航。
 *
 * 悬停鱼眼沿用原型的 smoothstep 邻座跟随；`data-appdock` 系全新属性，
 * 避开 ChatDock 的 `data-chat-*` 命名。
 */
const props = defineProps<{
  page: PageId
  /** B2b：窄屏侧栏藏起时，挂起审批也要有一个可见信号 */
  taskBadge?: number
}>()
const emit = defineEmits<{
  (e: 'select', p: PageId): void
  (e: 'more'): void
}>()

const ITEMS: readonly { id: PageId; label: string; icon: LucideIcon }[] = [
  { id: 'chat', label: '对话', icon: MessageSquare },
  { id: 'tasks', label: '任务', icon: ClipboardCheck },
  { id: 'workbench', label: '工作台', icon: LayoutDashboard },
  { id: 'notify', label: '通知', icon: Bell },
]

/* ── 鱼眼：指针越近邻座跟得越明显（R=110px 影响半径，smoothstep 防阶跃） ── */
const dockEl = ref<HTMLElement | null>(null)
const R = 110
/**
 * 动效降级开关：此前是**一次性取样**（挂载那一刻读一次 `matchMedia`）——
 * 用户在系统里改了「减弱动态效果」，页面还开着，这颗开关不会跟着变（reviewer M-6）。
 * 现在订阅媒体查询：变了就重算，重算后把鱼眼的形变清掉（降级即刻生效）。
 */
const skipMotion = ref(false)
/**
 * 粗指针（触屏）没有悬停：鱼眼既没得触发，指针拖动时还会把按钮拖歪。
 * `hover: none` 媒体查询只能关 CSS 过渡，**关不住 JS 改 transform** ——
 * 这一层直接不挂逻辑（reviewer 修复 M-9）。
 */
const coarse = ref(false)
let mqMotion: MediaQueryList | null = null
let mqCoarse: MediaQueryList | null = null

/**
 * rAF 节流：pointermove 每秒能来上百次，每次都量 5 枚按钮的 rect 再写 transform
 * —— 一帧一次就够（视觉上无差别），拖动时也不会把主线程占满。
 */
let rafId = 0
let pending: { x: number; y: number } | null = null

function applyFishEye(x: number, y: number): void {
  const items = dockEl.value?.querySelectorAll<HTMLButtonElement>('.dockitem')
  if (!items) return
  for (const it of items) {
    const r = it.getBoundingClientRect()
    const d = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2))
    const k = Math.max(0, 1 - d / R)
    const s = k * k * (3 - 2 * k)
    /**
     * 只写**变量**，不写 `transform` 本身（reviewer M-5）：
     * 内联 transform 会盖掉全局 `button:active { transform: scale(0.96) }`，
     * 按下去一点反馈都没有。变量交给样式表合成，`:active` 那条照样能参与。
     */
    it.style.setProperty('--fish-y', `${(-14 * s).toFixed(1)}px`)
    it.style.setProperty('--fish-s', (1 + 0.38 * s).toFixed(3))
  }
}

/** 复位：撤掉鱼眼形变（指针离开 / 降级开关转真时） */
function resetFishEye(): void {
  const items = dockEl.value?.querySelectorAll<HTMLButtonElement>('.dockitem')
  items?.forEach((it) => {
    it.style.removeProperty('--fish-y')
    it.style.removeProperty('--fish-s')
  })
}

function onMove(e: PointerEvent): void {
  if (skipMotion.value || coarse.value) return
  pending = { x: e.clientX, y: e.clientY }
  if (rafId) return
  rafId = requestAnimationFrame(() => {
    rafId = 0
    const p = pending
    pending = null
    if (p) applyFishEye(p.x, p.y)
  })
}
function onLeave(): void {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  pending = null
  resetFishEye()
}

/** 媒体查询变了（用户改设置 / 插拔触屏）就重读并立刻落实 */
function syncMedia(): void {
  skipMotion.value = !!mqMotion?.matches
  coarse.value = !!mqCoarse?.matches
  if (skipMotion.value || coarse.value) {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    pending = null
    resetFishEye()
  }
}

onMounted(() => {
  if (typeof window === 'undefined' || !window.matchMedia) return
  mqMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  mqCoarse = window.matchMedia('(hover: none)')
  syncMedia()
  mqMotion.addEventListener('change', syncMedia)
  mqCoarse.addEventListener('change', syncMedia)
})

onBeforeUnmount(() => {
  mqMotion?.removeEventListener('change', syncMedia)
  mqCoarse?.removeEventListener('change', syncMedia)
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
})
</script>

<template>
  <!--
    `ref="dockEl"` **不是可选的**：鱼眼全靠它拿容器去量五枚按钮的位置。
    此前这个 nav 上没绑 ref，`dockEl.value` 恒为 null，`applyFishEye()` 第一行就
    `if (!items) return` —— 鱼眼**从未真正生效过**（E2E 收尾批 M-5 实测：悬停时
    scale 恒为 1）。这类"绑了就以为接上了"的洞，静态读代码看不出来，跑一次才现形。
  -->
  <nav
    ref="dockEl"
    class="dock"
    data-appdock
    aria-label="快速导航"
    @pointermove="onMove"
    @pointerleave="onLeave"
  >
    <button
      v-for="it in ITEMS"
      :key="it.id"
      class="dockitem"
      :data-appdock-item="it.id"
      :data-active="page === it.id"
      :aria-current="page === it.id ? 'page' : undefined"
      :title="it.label"
      @click="emit('select', it.id)"
    >
      <span class="tip">{{ it.label }}</span>
      <component :is="it.icon" :size="19" />
      <span
        v-if="it.id === 'tasks' && (taskBadge ?? 0) > 0"
        class="badge"
        data-agent-badge-dock
        :title="`${taskBadge} 项工具等待审批；对话里的去对话坞，后台（定时 / 工作流）的去任务页`"
        :aria-label="`${taskBadge} 项工具等待审批`"
        >{{ (taskBadge ?? 0) > 9 ? '9+' : taskBadge }}</span
      >
    </button>
    <!-- 第 5 枚「更多」：开全目的地抽屉（窄屏够不着其余八个目的地） -->
    <button class="dockitem more" data-appdock-more title="全部目的地" @click="emit('more')">
      <span class="tip">全部目的地</span>
      <Ellipsis :size="19" />
    </button>
  </nav>
</template>

<style scoped>
.dock {
  position: fixed;
  left: 50%;
  bottom: 18px;
  transform: translateX(-50%);
  z-index: var(--z-menu);
  display: flex;
  align-items: flex-end;
  gap: 6px;
  padding: 8px 12px;
  border-radius: 22px;
  background: var(--bg-glass);
  backdrop-filter: blur(22px) saturate(1.5);
  border: 1px solid var(--border-soft);
  box-shadow: var(--shadow-hover);
}
.dockitem {
  position: relative;
  width: 44px;
  height: 44px;
  border-radius: 14px;
  display: grid;
  place-items: center;
  color: var(--text-2);
  /* 鱼眼形变由 JS 写**变量**，由这里合成（reviewer M-5）：
     内联 `transform` 会盖掉全局 `button:active { transform: scale(0.96) }`，
     按下去一点反馈都没有。 */
  transform: translateY(var(--fish-y, 0px)) scale(var(--fish-s, 1));
  transition:
    transform 260ms cubic-bezier(0.34, 1.56, 0.64, 1),
    background var(--dur-micro) var(--ease-out),
    color var(--dur-micro) var(--ease-out);
}
/**
 * 按压反馈要活下来：全局 `button:active { transform: scale(0.96) }` 特异度 (0,1,1)，
 * 而作用域里的 `.dockitem` 是 (0,2,0) —— 单靠它，按压反馈会被吃掉。
 * 所以显式合成一条：鱼眼的位移/缩放 × 按压缩放。
 */
.dockitem:active {
  transform: translateY(var(--fish-y, 0px)) scale(calc(var(--fish-s, 1) * 0.96));
}
.dockitem svg {
  width: 19px;
  height: 19px;
}
.dockitem .badge {
  position: absolute;
  top: 3px;
  right: 3px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-size: 9px;
  line-height: 14px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.dockitem:hover {
  background: var(--brand-50);
  color: var(--accent);
}
.dockitem[data-active='true'] {
  color: var(--accent);
  background: var(--brand-50);
}
.tip {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 8px);
  transform: translateX(-50%) scale(0.9);
  opacity: 0;
  font-size: 11px;
  color: var(--text-1);
  background: var(--bg-card-solid);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  padding: 3px 8px;
  white-space: nowrap;
  pointer-events: none;
  transition:
    opacity var(--dur-micro) var(--ease-out),
    transform var(--dur-micro) var(--ease-out);
}
.dockitem:hover .tip,
.dockitem:focus-visible .tip {
  opacity: 1;
  transform: translateX(-50%) scale(1);
}
/* ≤767：侧栏藏起后 Dock 是唯一导航，上移避开工作台底栏（底栏 46 + 内容列 padding 16 + 12 间隙）。
   离底距离与自身高度都引令牌（reviewer M-3）：ChatDock 的让位 padding 也在用同一组值。 */
@media (max-width: 767px) {
  .dock {
    bottom: var(--dock-bottom);
    height: var(--dock-h);
  }
}
/* 触屏无悬停，鱼眼与提示都关了 */
@media (hover: none) {
  .dockitem {
    transition: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dockitem {
    transition: none;
  }
}
</style>
