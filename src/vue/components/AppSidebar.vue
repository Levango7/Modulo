<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  AlarmClock,
  Bell,
  Bot,
  Briefcase,
  ChevronLeft,
  ChevronRight,
  CircleUserRound,
  Clock,
  ClipboardCheck,
  FileOutput,
  LayoutDashboard,
  MessageSquare,
  Monitor,
  Plug,
  Server,
  SlidersVertical,
  type LucideIcon,
} from 'lucide-vue-next'
import { type PageId } from '../pages'

/**
 * 全局侧栏（视觉刀 2·二）。九项一级 IA +「功能」手风琴（二级默认收起，
 * 点开才展）+ 底部用户 / 设置 / 通知。液态玻璃胶囊跟随当前页弹簧移动。
 *
 * 与既有 chrome 的契约（零破坏）：
 * - 每枚导航项带 `data-page` / `data-active` / `aria-current` —— **`data-mode`
 *   已删**（2026-11-29 reviewer 修复 I-6）：本栏与会话栏曾各挂一枚
 *   `data-mode="workbench"`，`tests/e2e/chrome.ts` 的 `enterWorkbench` 用
 *   `querySelector` 取第一枚，命中谁取决于 DOM 顺序（语义碰撞）。现在
 *   `data-mode` 是**会话栏专用**，本栏一律用 `data-page`；
 * - 「设置」不开页：发 `select('settings')`，由 App 开既有 SettingsPanel。
 *
 * 折叠态（66px 图标轨）由 App 持有并**算好后传进来**（`sidebarCollapsed`）：
 * 手动折叠 or 视口 ≤1023 自动折 —— 一个真相源，不再让 CSS 媒体查询与 prop
 * 各折各的（reviewer 修复 I-3：≤1023 时折叠按钮曾是个点了没反应的假开关）。
 * `foldToggleable` = 此刻能不能手动折；不能折时**不渲染**那枚按钮 ——
 * 不给用户一枚点不动的开关。
 */
const props = defineProps<{
  /** 当前页（App 级 activePage；chat/workbench 与既有 view 同笔写穿） */
  page: PageId
  /** 折叠态（App 算：手动折叠 or ≤1023 自动折） */
  folded: boolean
  /** 此刻能不能手动折/展（≤1023 自动折，不给开关） */
  foldToggleable: boolean
  /** B2b：隐藏页面时挂起的审批数 —— 只挂在「任务」这一项上 */
  taskBadge?: number
}>()
const emit = defineEmits<{
  (e: 'select', p: PageId): void
  (e: 'toggle-fold'): void
}>()

interface NavItem {
  id: PageId | 'features'
  label: string
  icon: LucideIcon
  sub?: { id: PageId; label: string; icon: LucideIcon }[]
}

/** 九项一级 IA 的顺序 = 原型评审定稿版 */
const ITEMS: readonly NavItem[] = [
  { id: 'tasks', label: '任务', icon: ClipboardCheck },
  { id: 'workbench', label: '工作台', icon: LayoutDashboard },
  { id: 'cron', label: '定时', icon: AlarmClock },
  { id: 'agent', label: 'Agent', icon: Bot },
  { id: 'plugins', label: '插件·技能·MCP', icon: Plug },
  {
    id: 'features',
    label: '功能',
    icon: Briefcase,
    sub: [
      { id: 'docs', label: '文档生成', icon: FileOutput },
      { id: 'minutes', label: '会议速记', icon: Clock },
    ],
  },
  { id: 'knowledge', label: '知识库', icon: Server },
  { id: 'remote', label: '远程', icon: Monitor },
  { id: 'chat', label: '对话', icon: MessageSquare },
]

/** 「功能」手风琴：二级默认收起（评审定稿：给会话等长列表让空间） */
const funcsOpen = ref(false)

/** 点击导航项：带 sub 的（功能）开合手风琴，其余发往 App */
function onNav(it: NavItem): void {
  if (it.sub) {
    funcsOpen.value = !funcsOpen.value
    return
  }
  // 走到这里 it 一定不带 sub，即一定不是 'features' 伪项
  emit('select', it.id as PageId)
}

/* ── 液态玻璃胶囊：跟着当前页的按钮弹簧移动 ── */
const sideEl = ref<HTMLElement | null>(null)
const capEl = ref<HTMLElement | null>(null)

function place(stretch: boolean): void {
  const side = sideEl.value
  const cap = capEl.value
  if (!side || !cap) return
  // 直接取当前高亮按钮：v-for 里的模板 ref 拿不到单元素，querySelector 最稳
  let btn = side.querySelector<HTMLElement>('.nav.on')
  // 高亮落在手风琴二级时，二级在收起态是 v-show 隐藏（rect 高 0）——
  // 胶囊该退回父项「功能」，而不是飞到侧栏顶上
  if (btn && btn.getBoundingClientRect().height === 0) {
    btn = side.querySelector<HTMLElement>('.nav.has-sub') ?? btn
  }
  if (!btn) return
  const s = side.getBoundingClientRect()
  const r = btn.getBoundingClientRect()
  // 胶囊是 .side 的绝对定位子元素（containing block = padding box）——
  // 坐标要减去侧栏自身的 border（clientTop），否则侧栏一有边框就差那一像素
  cap.style.top = `${r.top - s.top - side.clientTop}px`
  cap.style.height = `${r.height}px`
  if (stretch) {
    // 拉长 → 移动 → 回弹，与原型同参数的 WAAPI；reduced-motion 在调用方已拦
    cap.animate(
      [{ transform: 'scaleY(1.35)' }, { transform: 'scaleY(1.12)' }, { transform: 'scaleY(1)' }],
      { duration: 420, easing: 'cubic-bezier(.34,1.56,.64,1)' },
    )
  }
}

/**
 * 动效降级：此前是**一次性取样**（挂载那一刻读一次 `matchMedia`）——
 * 用户在系统里改了「减弱动态效果」，页面还开着，这颗开关不会跟着变（reviewer M-6）。
 * 现在订阅媒体查询：变了就重读，胶囊的弹簧动画当场不再播。
 */
const skipMotion = ref(false)
let mqMotion: MediaQueryList | null = null

function syncMotion(): void {
  skipMotion.value = !!mqMotion?.matches
}

watch(
  () => props.page,
  () => void nextTick(() => place(!skipMotion.value)),
)
watch(
  () => props.folded,
  () => void nextTick(() => place(false)),
)
watch(funcsOpen, () => {
  void nextTick(() => place(false))
  // 手风琴展开后当前页若在二级里，等它渲染完再校一次（与原型同构）
  window.setTimeout(() => place(false), 200)
})

function onResize(): void {
  place(false)
}
onMounted(() => {
  // 首次落位不动画：胶囊 CSS 初值 top:0，冷启动会从侧栏顶上「滑下来」到当前页，
  // 每次开 App 都来一遍，看着像 bug（实测 320ms 弹簧全程可见）。
  // 落位时临时掐掉过渡并强制一次样式重算，再把过渡还回去 —— 之后换页才走弹簧。
  const cap = capEl.value
  if (cap) cap.style.transition = 'none'
  place(false)
  if (cap) {
    void cap.offsetHeight // 强制重算，让这次落位不产生过渡
    cap.style.transition = ''
  }
  window.addEventListener('resize', onResize)
  if (typeof window !== 'undefined' && window.matchMedia) {
    mqMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    syncMotion()
    mqMotion.addEventListener('change', syncMotion)
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
  mqMotion?.removeEventListener('change', syncMotion)
})
</script>

<template>
  <nav class="side" :class="{ folded }" data-appsidebar aria-label="主导航" ref="sideEl">
    <div class="capsule" aria-hidden="true" ref="capEl" />
    <button
      v-if="foldToggleable"
      class="foldbtn"
      data-fold-toggle
      :aria-label="folded ? '展开侧栏' : '收起侧栏'"
      :aria-expanded="!folded"
      @click="emit('toggle-fold')"
    >
      <!-- 图标类名不叫 .chev：折叠态的 CSS 要藏掉的是导航项里的手风琴箭头，
           折叠按钮自己的箭头必须留着（否则折叠后只剩一枚空白方钮，藏了没法展开） -->
      <ChevronLeft class="fold-ico" :size="15" />
      <span class="lbl">{{ folded ? '展开侧栏' : '收起侧栏' }}</span>
    </button>
    <template v-for="it in ITEMS" :key="it.id">
      <button
        class="nav"
        :class="{ on: page === it.id, 'has-sub': !!it.sub, open: !!it.sub && funcsOpen }"
        :data-page="it.id"
        :data-active="page === it.id"
        :aria-current="page === it.id ? 'page' : undefined"
        :aria-expanded="it.sub ? funcsOpen : undefined"
        :title="it.label"
        @click="onNav(it)"
      >
        <component :is="it.icon" :size="16" />
        <span class="lbl">{{ it.label }}</span>
        <span
          v-if="it.id === 'tasks' && (taskBadge ?? 0) > 0"
          class="badge"
          data-agent-badge
          :title="`${taskBadge} 项工具等待审批；对话里的去对话坞，后台（定时 / 工作流）的去任务页`"
          :aria-label="`${taskBadge} 项工具等待审批`"
          >{{ (taskBadge ?? 0) > 9 ? '9+' : taskBadge }}</span
        >
        <ChevronRight v-if="it.sub" class="chev" :size="12" />
      </button>
      <div v-if="it.sub" class="subwrap" v-show="funcsOpen">
        <button
          v-for="s in it.sub"
          :key="s.id"
          class="nav sub"
          :class="{ on: page === s.id }"
          :data-page="s.id"
          :data-active="page === s.id"
          :aria-current="page === s.id ? 'page' : undefined"
          :title="s.label"
          @click="emit('select', s.id)"
        >
          <component :is="s.icon" :size="14" />
          <span class="lbl">{{ s.label }}</span>
        </button>
      </div>
    </template>
    <div class="sidefoot">
      <button
        class="nav"
        :class="{ on: page === 'user' }"
        data-page="user"
        :data-active="page === 'user'"
        :aria-current="page === 'user' ? 'page' : undefined"
        title="用户"
        @click="emit('select', 'user')"
      >
        <CircleUserRound :size="16" />
        <span class="lbl">用户</span>
      </button>
      <button
        class="nav"
        data-page="settings"
        :data-active="false"
        title="设置"
        @click="emit('select', 'settings')"
      >
        <SlidersVertical :size="16" />
        <span class="lbl">设置</span>
      </button>
      <button
        class="nav"
        :class="{ on: page === 'notify' }"
        data-page="notify"
        :data-active="page === 'notify'"
        :aria-current="page === 'notify' ? 'page' : undefined"
        title="通知"
        @click="emit('select', 'notify')"
      >
        <Bell :size="16" />
        <span class="lbl">通知</span>
      </button>
    </div>
  </nav>
</template>

<style scoped>
/* 胶囊弹簧参数只在本栏有效，不进全局令牌 */
.side {
  --dur-nav: 320ms;
  --ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 1px;
  width: 212px;
  flex: 0 0 auto;
  padding: 10px 12px 12px;
  min-height: 0;
}
/* 效果①：液态玻璃胶囊。绝对定位、弹簧位移，pointer-events 让穿 */.capsule {
  position: absolute;
  left: 12px;
  right: 12px;
  top: 0;
  height: 30px;
  border-radius: var(--radius-md);
  z-index: 0;
  background: linear-gradient(
    120deg,
    color-mix(in oklab, var(--accent) 14%, transparent),
    color-mix(in oklab, var(--accent) 5%, transparent)
  );
  border: 1px solid color-mix(in oklab, var(--accent) 26%, transparent);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.5),
    0 6px 18px var(--brand-glow);
  backdrop-filter: blur(10px);
  pointer-events: none;
  transition:
    top var(--dur-nav) var(--ease-spring),
    height var(--dur-nav) var(--ease-spring),
    left var(--dur-nav) var(--ease-spring),
    right var(--dur-nav) var(--ease-spring);
}
.foldbtn {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 34px;
  padding: 0 13px;
  border-radius: var(--radius-md);
  color: var(--text-3);
  font-size: 12px;
  margin-bottom: 6px;
  transition:
    color var(--dur-micro) var(--ease-out),
    background var(--dur-micro) var(--ease-out);
}
.foldbtn:hover {
  color: var(--text-1);
  background: var(--bg-card-soft);
}
.foldbtn svg {
  width: 15px;
  height: 15px;
  flex: none;
  transition: transform var(--dur-nav) var(--ease-spring);
}
.nav {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 11px;
  width: 100%;
  height: 30px;
  padding: 0 12px;
  border-radius: var(--radius-md);
  color: var(--text-2);
  font-size: 13px;
  transition: color var(--dur-micro) var(--ease-out);
}
.nav svg {
  width: 16px;
  height: 16px;
  flex: none;
}
.nav:hover {
  color: var(--text-1);
}
.nav.on {
  color: var(--text-1);
  font-weight: 600;
  /* 全局 button[data-active='true'] 会灌实心 brand 底（顶栏分段器靠它）；
     本栏的 active 高亮是背后的胶囊，按钮自身必须透明 */
  background: transparent;
  border-color: transparent;
}
.nav .lbl {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.nav .badge {
  flex: none;
  margin-left: auto;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--accent);
  /* 雾璃暗色的 accent 是薄荷实底，白字只有 1.48:1；默认皮肤仍是白（--on-accent 的出厂值） */
  color: var(--on-accent);
  font-size: 10px;
  line-height: 16px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.nav.sub {
  height: 24px;
  padding-left: 32px;
  font-size: 12px;
}
.nav.sub::before {
  content: '';
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--text-3);
  flex: none;
  margin-right: -3px;
  opacity: 0.7;
}
.has-sub .chev {
  margin-left: auto;
  width: 12px;
  height: 12px;
  flex: none;
  transition: transform var(--dur-micro) var(--ease-out);
}
.has-sub.open .chev {
  transform: rotate(90deg);
}
.sidefoot {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  gap: 3px;
  border-top: 1px solid var(--border-soft);
  padding-top: 10px;
}
/* 折叠（手动 or ≤1023 自动，状态由 App 的 `sidebarCollapsed` 算好后传进来）：
   66px 图标轨，文字与二级全收。**没有 ≤1023 的媒体查询块** —— 此前 CSS 自己
   在 ≤1023 把宽度压成 66px，而折叠按钮仍在（点了没反应，假开关）。
   现在一个真相源：App 算 `sidebarCollapsed`（手动折 or 自动折）→ 传 `folded`。 */
.side.folded {
  width: 66px;
  padding: 10px 8px 12px;
}
.side.folded .capsule {
  left: 8px;
  right: 8px;
}
/* 折叠态藏文字与手风琴箭头（.chev 只出现在导航项里 —— 折叠钮自己的箭头是 .fold-ico，留着） */
.side.folded .lbl,
.side.folded .chev,
.side.folded .nav.sub,
.side.folded .subwrap {
  display: none;
}
.side.folded .nav,
.side.folded .foldbtn {
  justify-content: center;
  padding: 0;
}
/* 折叠后箭头反向（指回展开方向） */
.side.folded .foldbtn svg {
  transform: rotate(180deg);
}
/* ≤767：侧栏让位给底部 Dock 导航 */
@media (max-width: 767px) {
  .side {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .capsule {
    transition: none;
  }
  .foldbtn svg {
    transition: none;
  }
}
/* 雾璃：导航行不画实底。按钮基类会给每行一块 --bg-card-soft 的圆角底，
   十二行叠起来就是一列「玻璃砖」；这一档只留选中胶囊一个实体，
   其余行透明、悬停才浮出一层薄雾。其他皮肤保持原样。
   必须用 `[data-appsidebar]` 把规则锁在本栏：`:global(html[data-skin=glass] .nav)`
   没有组件作用域，会连设置面板的分组 nav 与日历卡的翻页按钮一起刷（reviewer I-1）。 */
:global(html[data-skin='glass'] [data-appsidebar] .foldbtn),
:global(html[data-skin='glass'] [data-appsidebar] .nav) {
  background: transparent;
  border-color: transparent;
}
:global(html[data-skin='glass'] [data-appsidebar] .foldbtn:hover),
:global(html[data-skin='glass'] [data-appsidebar] .nav:not(.on):hover) {
  background: color-mix(in srgb, var(--bg-card) 52%, transparent);
}
</style>
