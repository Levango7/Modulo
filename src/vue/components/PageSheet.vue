<script setup lang="ts">
import {
  AlarmClock,
  Bell,
  Bot,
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
  X,
  type LucideIcon,
} from 'lucide-vue-next'
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { PAGE_LABEL, type PageId } from '../pages'

/**
 * 全部目的地抽屉（视觉刀 2·二，2026-11-29 reviewer 修复 I-5）。
 *
 * **为什么要有它**：≤767 时侧栏整条藏起，底部 Dock 就是唯一导航 —— 但 Dock 只有
 * 四枚 quick-nav，十三个目的地里剩下的八个（定时 / Agent / 插件·技能·MCP /
 * 文档生成 / 会议速记 / 知识库 / 远程 / 用户 / 设置）在窄屏**根本够不着**。
 * 这张抽屉把十三个目的地一次列全，点哪回哪。
 *
 * **只是一层导航**：它不碰 `view`、不碰编辑事务 —— 选中哪一页由 App 的
 * `onSelectPage` 统一收口（和侧栏、Dock 走同一条路，不另开通道）。
 *
 * Esc 关闭走**全局级联**（`keyboard.ts` 的 `moreOpen` 层，排在编辑器自退之前），
 * 这里不自己挂 keydown —— 两处都监听会双关。
 */
const props = defineProps<{
  /** 当前页（高亮 + `aria-current`） */
  page: PageId
}>()
const emit = defineEmits<{
  (e: 'select', p: PageId): void
  (e: 'close'): void
}>()

/** 十三个目的地（与 `pages.ts` 的 PageId 一一对应，顺序 = 侧栏的 IA 顺序） */
const ITEMS: readonly { id: PageId; icon: LucideIcon }[] = [
  { id: 'chat', icon: MessageSquare },
  { id: 'workbench', icon: LayoutDashboard },
  { id: 'tasks', icon: ClipboardCheck },
  { id: 'cron', icon: AlarmClock },
  { id: 'agent', icon: Bot },
  { id: 'plugins', icon: Plug },
  { id: 'docs', icon: FileOutput },
  { id: 'minutes', icon: Clock },
  { id: 'knowledge', icon: Server },
  { id: 'remote', icon: Monitor },
  { id: 'user', icon: CircleUserRound },
  { id: 'notify', icon: Bell },
  { id: 'settings', icon: SlidersVertical },
]

function pick(id: PageId): void {
  emit('select', id)
  emit('close')
}

/* ── 焦点管理（reviewer I-4）──────────────────────────────────────────────
 * 抽屉声明了 `aria-modal="true"`，那就得把它当模态做：焦点要进来、出去要还回去、
 * Tab 不许跑到底下的页面去、底下那层要真的锁住（inert）。
 * 只挂 aria 属性不落这四件事 = 对读屏软件说谎（reviewer 原话：声明与实现不符）。
 * Esc 仍走全局级联，这里只管 Tab。
 */
const sheetEl = ref<HTMLElement | null>(null)
const scrimEl = ref<HTMLElement | null>(null)
const closeEl = ref<HTMLButtonElement | null>(null)
/** 打开抽屉前焦点在哪（点「更多」的那枚按钮）—— 关闭时归还 */
let opener: HTMLElement | null = null
/** 被置为 inert 的背景层，卸载时逐个还原 */
const inerted: HTMLElement[] = []

function focusables(): HTMLElement[] {
  const root = sheetEl.value
  if (!root) return []
  const list = Array.from(
    root.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    ),
  )
  return list.filter((el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true')
}

/** Tab 循环：首尾相接，焦点跑不出抽屉 */
function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Tab') return
  const items = focusables()
  if (!items.length) {
    e.preventDefault()
    return
  }
  const first = items[0]!
  const last = items[items.length - 1]!
  const active = document.activeElement
  const inside = !!active && sheetEl.value?.contains(active)
  if (e.shiftKey) {
    if (!inside || active === first) {
      e.preventDefault()
      last.focus()
    }
  } else if (!inside || active === last) {
    e.preventDefault()
    first.focus()
  }
}

onMounted(() => {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  void nextTick(() => closeEl.value?.focus())
  // 背景锁死：抽屉之外那一层不许再被 Tab 进去，也不再对读屏软件可见
  const host = scrimEl.value?.parentElement
  if (host) {
    for (const el of Array.from(host.children)) {
      if (!(el instanceof HTMLElement) || el === scrimEl.value) continue
      el.setAttribute('inert', '')
      el.setAttribute('aria-hidden', 'true')
      inerted.push(el)
    }
  }
})

onBeforeUnmount(() => {
  for (const el of inerted) {
    el.removeAttribute('inert')
    el.removeAttribute('aria-hidden')
  }
  inerted.length = 0
  // 焦点归还：抽屉是「更多」开出来的，关掉后焦点该回到「更多」上
  if (opener && opener.isConnected) opener.focus()
  opener = null
})
</script>

<template>
  <div class="sheet-scrim" ref="scrimEl" data-pagesheet-scrim @click="emit('close')">
    <section
      class="sheet"
      ref="sheetEl"
      data-pagesheet
      role="dialog"
      aria-modal="true"
      aria-label="全部目的地"
      @click.stop
      @keydown="onKeydown"
    >
      <header class="head">
        <h2>全部目的地</h2>
        <button
          class="x"
          ref="closeEl"
          data-pagesheet-close
          title="关闭"
          aria-label="关闭"
          @click="emit('close')"
        >
          <X :size="16" />
        </button>
      </header>
      <ul class="grid">
        <li v-for="it in ITEMS" :key="it.id">
          <button
            class="cell"
            :data-pagesheet-item="it.id"
            :data-active="page === it.id"
            :aria-current="page === it.id ? 'page' : undefined"
            @click="pick(it.id)"
          >
            <component :is="it.icon" :size="17" />
            <span class="lbl">{{ PAGE_LABEL[it.id] }}</span>
          </button>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.sheet-scrim {
  position: fixed;
  inset: 0;
  z-index: var(--z-menu);
  display: grid;
  place-items: center;
  padding: var(--space-6);
  background: rgba(20, 24, 23, 0.42);
  backdrop-filter: blur(6px);
  animation: sheet-fade 160ms ease-out;
}
.sheet {
  width: min(560px, 100%);
  max-height: 100%;
  overflow-y: auto;
  border-radius: var(--radius-xl);
  border: 1px solid var(--border-soft);
  background: var(--bg-card-solid);
  box-shadow: var(--shadow-hover);
  padding: 18px 18px 20px;
  animation: sheet-rise 200ms cubic-bezier(0.34, 1.2, 0.64, 1);
}
/* 雾璃：浮层也用雾面，否则打开页面选择器时整块实底像贴了张纸。
   锁在 `[data-pagesheet]`，别让 `.sheet` 这类泛类名外溢。 */
:global(html[data-skin='glass'] [data-pagesheet]) {
  background: var(--frost-surface);
  /* 前缀顺序见 tokens.css 的雾璃卡面：standard 必须写在 -webkit- 之后 */
  -webkit-backdrop-filter: blur(22px);
  backdrop-filter: blur(22px);
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}
h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 680;
  color: var(--text-1);
}
.x {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-sm);
  color: var(--text-3);
}
.x:hover {
  color: var(--text-1);
  background: var(--bg-card-soft);
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.cell {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 38px;
  padding: 0 12px;
  border-radius: var(--radius-md);
  color: var(--text-2);
  font-size: 13px;
  text-align: left;
  transition:
    color var(--dur-micro) var(--ease-out),
    background var(--dur-micro) var(--ease-out);
}
.cell svg {
  width: 17px;
  height: 17px;
  flex: none;
}
.cell:hover {
  color: var(--text-1);
  background: var(--bg-card-soft);
}
.cell[data-active='true'] {
  color: var(--accent);
  background: var(--brand-50);
  font-weight: 600;
}
.lbl {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
@keyframes sheet-fade {
  from {
    opacity: 0;
  }
}
@keyframes sheet-rise {
  from {
    transform: translateY(12px) scale(0.98);
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .sheet-scrim,
  .sheet {
    animation: none;
  }
}
</style>
