<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, provide, ref, watch, type Component } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { useElementSize } from './vue/useElementSize'
import { useProjection } from './vue/useProjection'
import { measureWantedRows } from './vue/useDensity'
import { useUndoRedo } from './vue/useUndoRedo'
import { detachGeometry, resolveDetachVariant } from './vue/stageGeometry'
import { useEditTransaction } from './vue/useEditTransaction'
import { useAppCommands } from './vue/useAppCommands'
import { useGlobalKeys } from './vue/useGlobalKeys'
import { arrangeRunner, type ArrangeAction } from './vue/arrangeActions'
import { insideAddWrap } from './vue/outsideClick'
import { makeOpenUI } from './vue/openUI'
import * as E from '@levango7/engine'
import type { LayoutStore } from './vue/store'
import type { PersistentStorage } from './vue/fileStorage'
import type { CardDataApi } from './vue/cardData'
import type { ContentHistoryApi } from './vue/contentHistory'
import { CARD_COMPONENTS } from './vue/cardComponents'
import { APPEARANCE_KEY, tauriAppearanceBridge, useAppearance } from './vue/useAppearance'
import { useBackup, applyParsedSections, APP_VERSION } from './vue/useBackup'
import { parseBackup, BACKUP_VERSION } from './vue/backup'
import { useSync, desktopTransport } from './vue/useSync'
import type { SyncStore } from './vue/syncStore'
import { createOnboarding } from './vue/onboarding'
import { REMINDERS_KEY, tauriRemindersBridge, useReminders } from './vue/useReminders'
import type { Reminder } from './vue/reminders'
import { sendSystemNotifications, shouldSendSystemNotification } from './vue/notify'
import { SCHEMES_KEY, tauriSchemesBridge, useSchemes } from './vue/useSchemes'
import { useExtensions } from './vue/useExtensions'
import { isDesktop, SHELL_PREFS_KEY, tauriShellBridge, useShell } from './vue/useShell'
import { useDetached } from './vue/useDetached'
import CommandPalette from './vue/components/CommandPalette.vue'
import AppToolbar from './vue/components/AppToolbar.vue'
import NoticeStrip from './vue/components/NoticeStrip.vue'
import CancelEditDialog from './vue/components/CancelEditDialog.vue'
import { type CommandBus } from './vue/commandBus'
import type { CommandContext } from './vue/commands'
import { fetchFloats, floatCard, floatingSupported, focusFloat, moveFloat, unfloatCard, emitFloatLocate } from './float/api'
import { floatArrangeTargets } from './vue/floatArrange'
import { floatItems } from './vue/floatList'
import GridLayout from './vue/components/GridLayout.vue'
import CanvasEditor from './vue/components/CanvasEditor.vue'
import StackEditor from './vue/components/StackEditor.vue'
import SettingsPanel from './vue/components/SettingsPanel.vue'
import OnboardingWizard from './vue/components/OnboardingWizard.vue'
import TemplatePicker from './vue/components/TemplatePicker.vue'
import TitleBar from './vue/components/TitleBar.vue'
import ChatDock from './vue/components/ChatDock.vue'
import ArtifactPanel from './vue/components/ArtifactPanel.vue'
import SessionRail from './vue/components/SessionRail.vue'
import AppSidebar from './vue/components/AppSidebar.vue'
import AppDock from './vue/components/AppDock.vue'
import PlaceholderPage from './vue/components/PlaceholderPage.vue'
import KnowledgePage from './vue/components/KnowledgePage.vue'
import CronPage from './vue/components/CronPage.vue'
import TaskPage from './vue/components/TaskPage.vue'
import PageSheet from './vue/components/PageSheet.vue'
import { isCanvasPage, isPlaceholderPage, isRealPage, type PageId, type RealPageId } from './vue/pages'
import {
  ART_DOC_KEY,
  artLayout,
  clampArtWidth,
  parseArtState,
  serializeArtState,
  type ArtifactView,
} from './vue/artifactPanel'
import { createAiSessions } from './vue/useAiSessions'
import { createKnowledge, createKnowledgeRemote } from './vue/useKnowledge'
import { createMemory, createMemoryRemote } from './vue/useMemory'
import { CRON_DOC_KEY } from './vue/cron'
import { createCron, tauriCronBridge } from './vue/useCron'
import { createTasks, tauriTasksBridge } from './vue/useTasks'
import {
  createScheduledRunner,
  pendingScheduledApprovals,
  startScheduledApprovalTimeout,
  type ScheduledRunAgent,
} from './vue/scheduledAgent'
import { createTaskQueue, createTaskQueueRemote } from './vue/useTaskQueue'
import { createAgentRuntime } from './vue/agentRuntime'
import type { ReadToolSpec } from './vue/agentLane'
import { createContextReader } from './vue/contextRead'
import { createActionExec } from './vue/actionExec'
import { createAgentForeground } from './vue/agentForeground'
import { excerptWithDocs, type KnowledgeDoc } from './vue/knowledge'
import { excerptWithSkills, type Skill } from './vue/skills'
import type { MemoryEntry } from './vue/aiMemory'
import { toolSpecs } from './vue/aiActions'
import { TASKS_DOC_KEY, type ArtifactTarget, type TaskResumeRequest } from './vue/tasks'
import { createSkills, createSkillsRemote } from './vue/useSkills'
import { WORKFLOW_DOC_KEY } from './vue/workflow'
import { createWorkflow, tauriWorkflowBridge } from './vue/useWorkflow'
import { createMcp, createMcpRemote } from './vue/useMcp'
import { createMcpExecution } from './vue/useMcpExecution'
import { createAiSettings, createAiSettingsRemote } from './vue/useAiSettings'
import type { GlobalUsageStats } from './vue/tokenBudget'
import { canShowDock, cardChoices, excerptFor, fullContentFor } from './vue/aiChat'
import { briefFromCards } from './vue/aiBrief'
import { flashElement } from './vue/flashElement'
import { ledgerEntriesOf, todosOf } from './vue/instanceData'
import type { SettingsGroupId } from './vue/settingsNav'

const storage = inject<PersistentStorage>('storage')!
const store = inject<LayoutStore>('store')!
const cardDataApi = inject<CardDataApi>('cardData')!
/** 已装扩展卡 → 模块注册表的同步（immediate：首帧就绪，模块库第一眼就能看到装好的卡） */
useExtensions(store, cardDataApi)
/**
 * 首启引导（F-10）：`firstRun` 是 store 的派生量（版面为空且没挑过模板）⇒ 升级上来的老用户
 * 永远看不到它，只有真首启才会遇到；见过一次就被盘上的 `done` 挡住。
 */
const onboarding = createOnboarding(storage, { firstRun: () => store.firstRun })
provide('onboarding', onboarding)
/**
 * 首启一屏（2026-11-05 PR-C）的两个"开门"动作：只开界面，不直接改数据 ——
 * 「让 AI 开始」展开对话坞（内容一个字不动）；「先看模板」开模板选择器。
 * 向导只负责点完关上（finish），不知道这两个界面长什么样（与命令总线的钩子同一条纪律）。
 */
provide('welcome', {
  startAI: () => {
    dockExpanded.value = true
  },
  templates: () => {
    templatesOpen.value = true
  },
})
const contentHistory = inject<ContentHistoryApi>('contentHistory')!
/**
 * F-59：桌面桥写绕过 `storage.set`，不会经过 `watchSectionWrites` 记同步戳；
 * 所以在创建外观 / 方案册 hook 之前先拿 syncStore，供它们的 `onWritten` 回调同步记戳。
 */
const syncStore = inject<SyncStore>('syncStore')!
const appearance = useAppearance(storage, {
  // F-52：桌面端外观落盘走 Rust `appearance_save`（校验/回退 + 原子写）；web 端保持本地 storage.set。
  bridge: isDesktop ? tauriAppearanceBridge : undefined,
  // F-59：桥写发起时同步记 settings 段写戳（外观 / 方案册均走 storage.set 外的桥）。
  onWritten: (value) => syncStore.recordWrite(APPEARANCE_KEY, value),
  onWriteError: (message) => {
    if (message) storage.error.value = message
    else if (storage.error.value?.startsWith(`「${APPEARANCE_KEY}」`)) storage.error.value = null
  },
})
provide('appearance', appearance)
const schemes = useSchemes(store, storage, {
  // F-56：桌面端方案册落盘走 Rust `schemes_save`（信封清洗 + 原子写）；web 端保持本地 storage.set。
  bridge: isDesktop ? tauriSchemesBridge : undefined,
  onWritten: (value) => syncStore.recordWrite(SCHEMES_KEY, value),
  onWriteError: (message) => {
    if (message) storage.error.value = message
    else if (storage.error.value?.startsWith(`「${SCHEMES_KEY}」`)) storage.error.value = null
  },
})
provide('schemes', schemes)
/** 完整备份（含卡片内容）：拼包在 backup.ts，这里只挂上胶水 */
/** 备份与同步共用的「设置段」读写：两份功能都只认外观 + 上次选的模板这一口径 */
const backupSettings = {
  get: () => ({
    appearance: JSON.parse(JSON.stringify(appearance.state.value)) as Record<string, unknown>,
    template: store.templateId.value,
  }),
  apply: (s: { appearance?: Record<string, unknown>; template?: string | null }) => {
    if (s.appearance) appearance.set(s.appearance as unknown as Parameters<typeof appearance.set>[0])
    if (typeof s.template === 'string') store.setTemplateChoice(s.template)
  },
}
const backup = useBackup(store, schemes, () => cardDataApi.state, {
  storage,
  // 备份里的设置段只收"恢复后应该长得一样"的非敏感项：外观 + 上次选的模板。
  // 全局快捷键不在里面（要在 Rust 侧重新注册，写进去不等于生效）。
  settings: backupSettings,
})
provide('backup', backup)

/**
 * 多端同步（WebDAV）：裁决在引擎 `sync.ts`，传输在 Rust `webdav.rs`，这里只装线。
 * 拉下来的那几段**走备份的恢复管道**（`parseBackup` + `applyParsedSections`）——
 * 网盘上的文件同样是不可信输入，不该有第二条更宽松的落地路径。
 */
const sync = useSync({
  store: syncStore,
  transport: isDesktop ? desktopTransport() : null,
  desktop: isDesktop,
  sections: () => ({
    layout: JSON.parse(JSON.stringify(store.doc.value)) as unknown,
    schemes: JSON.parse(JSON.stringify(schemes.book.value)) as unknown,
    cardData: JSON.parse(JSON.stringify(cardDataApi.state)) as unknown,
    settings: backupSettings.get(),
  }),
  applyRemote: (remote) => {
    const payload = { kind: 'modulo.backup', version: BACKUP_VERSION, app: APP_VERSION, ...remote }
    const parsed = parseBackup(JSON.stringify(payload), store.reg)
    if (parsed.kind !== 'backup') return { done: [], warnings: parsed.warnings }
    const done = applyParsedSections(parsed, {
      store,
      schemes,
      cardData: cardDataApi.state,
      settings: backupSettings,
    })
    return { done, warnings: parsed.warnings }
  },
})
provide('sync', sync)
// 自动同步的节拍挂在应用生命周期上，不跟设置面板走：关掉面板不等于关掉同步
onMounted(() => sync.startAuto())
onBeforeUnmount(() => sync.stopAuto())
provide(
  'shell',
  useShell(storage, {
    // F-54：桌面端壳偏好落盘走 Rust `shell_prefs_save`（规范化 + 原子写）；web 端保持本地 storage.set。
    bridge: isDesktop ? tauriShellBridge : undefined,
    onWriteError: (message) => {
      if (message) storage.error.value = message
      else if (storage.error.value?.startsWith(`「${SHELL_PREFS_KEY}」`)) storage.error.value = null
    },
  }),
)

/**
 * 提醒（P0-④ 阶段 1）：判定与去重在 `reminders.ts` / `useReminders.ts`，投递就在下面这个回调里 ——
 * 阶段 2 换成系统通知时只换这一处，判定一行不用动。
 * 应用内横幅只是"落地形态"：没有它，阶段 1 的规则表就是一段没人调用的代码。
 */
const reminderNotes = ref<Reminder[]>([])
/** 启动时数据迁移的结果（P0-⑤）：由 main.ts 在 store 读盘之前算出，这里只负责说一次 */
const migrationNotes = ref<string[]>([...inject<string[]>('migrationNotes', [])])
const reminders = useReminders(() => cardDataApi.state, {
  storage,
  // F-44：桌面端落盘走 Rust `reminders_save`（校验 + 原子写）；web 端保持本地 storage.set。
  bridge: isDesktop ? tauriRemindersBridge : undefined,
  onWriteError: (message) => {
    if (message) storage.error.value = message
    else if (storage.error.value?.startsWith(`「${REMINDERS_KEY}」`)) storage.error.value = null
  },
  deliver: (items) => {
    reminderNotes.value = [...reminderNotes.value, ...items]
    // 系统通知的总门抽成了 `shouldSendSystemNotification`（notify.ts）：桌面壳且开着才发。
    // 失败静默降级 —— 横幅已经在了，通知坏了不该让提醒本身也消失。
    // **Windows 上点击拿不到"点了哪一条"**：交互式 action 只有移动端有，所以这里没有深链，
    // 详见 vue/notify.ts 的文件头。
    if (shouldSendSystemNotification(isDesktop, reminders.state.settings.systemNotifications)) {
      void sendSystemNotifications(items)
    }
  },
})
provide('reminders', reminders)

/**
 * 三态视图（F-15 P0 起）：**chat = 对话主轴**（对话占满剩余宽度 + 右栏产物面板）/
 * workbench = 画布 + 底部坞 / edit = 布局编辑。
 *
 * 默认值是 `'chat'`（用户裁决 11-11，见 `docs/design/F-15-AGENT-UI.md`）：打开就在对话里，
 * 版面不再是被藏起来的另一个界面，而是右侧那块**产物**面板 —— 这是"agent 应用"与
 * "带聊天功能的看板"在布局上的那条分界。
 */
const view = ref<'workbench' | 'chat' | 'edit'>('chat')

/**
 * 撤销/重做（2026-10-20 起，2026-10-24 Cut B 抽成 `useUndoRedo.ts`）：版面与内容各有一份历史，
 *  - 编辑态：只在改版面 ⇒ 永远撤版面（与之前行为一致）；
 *  - 工作台态：谁更近撤谁（内容改动通常更近），平手时内容优先；选中的那边没得撤就退到另一边。
 * 两个栈不合并时间线 —— 只比"最近一次改动"，比共享一条历史容易解释得多。
 */
const { canUndoAny, canRedoAny, undoLatest, redoLatest } = useUndoRedo({
  layout: store,
  content: contentHistory,
  view,
})
const settingsOpen = ref(false)
/**
 * F-22：这次打开设置先落到哪一组（产物深链用；`null` = 默认第一组）。
 * 只在 SettingsPanel 挂载时读一次，导航仍不落盘。
 */
const settingsInitialGroup = ref<SettingsGroupId | null>(null)
/** 关设置顺手清掉深链目标组：下一次从任何入口打开都回默认第一组 */
function closeSettings(): void {
  settingsOpen.value = false
  settingsInitialGroup.value = null
}
/**
 * AI 配置写入的共享版本号（cron 硬化批 2）：`storage` 的镜像不是响应式，定时页要据此
 * 刷新 provider 清单。设置是全局 overlay（不在页栈里）—— 只靠 `onMounted` 刷新覆盖不到
 * 「在定时页打开设置、改完关掉回来」。`AiLabSection.persist` 写入后自增这里。
 */
const aiSettingsVersion = ref(0)
provide('aiSettingsVersion', aiSettingsVersion)
/**
 * F-41：「AI 模型服务设置」App 级单例。桌面端写入经 Rust `ai_settings_save`（校验 + 原子落盘），
 * web 端仍走 localStorage 的本地实现；AiLabSection 写、App / CronPanel / SessionRail 读同一份 ref。
 */
const aiSettings = isDesktop ? createAiSettingsRemote(storage) : createAiSettings(storage)
provide('aiSettings', aiSettings)
/**
 * 全局页（视觉刀 2·二）：侧栏九项 IA 的当前目的地。**派生，不再另存一份**（reviewer I-1）。
 *
 * 此前 `activePage` 是独立 ref，与 `view` 并行写：侧栏写 activePage、顶栏写 view，
 * 再用 `watch(view)` 把 activePage 拽回来 —— 两处真相源，任何一条路径漏同步就脱钩
 * （在占位页点顶栏「工作台」会被弹走）。现在只有 `placeholderPage` 可写，
 * `activePage` 由它与 `view` 一起推出来，结构上不可能脱钩。
 *
 * 内存态、**不落盘** —— 冷启动永远回「对话」，与 `view` 的持久化纪律一致。
 */
const placeholderPage = ref<PageId | null>(null)
/** 当前目的地：占位页优先；否则按 `view` 推（edit 态归工作台） */
const activePage = computed<PageId>(() => {
  if (placeholderPage.value) return placeholderPage.value
  return view.value === 'chat' ? 'chat' : 'workbench'
})
/**
 * 真实页的**穷尽映射**：目的地 id → 组件。
 *
 * 为什么是穷尽映射，而不是模板里 `activePage === 'knowledge'` 那种硬编码：
 * 那样第二个真实页漏进来时，类型检查照样全绿，运行时却是白屏且无人报错
 * （reviewer Important 1，2026-11-29）。这里 `Record<RealPageId, Component>`
 * 让 `pages.ts` 里新增一个真实页却忘了在这里登记，直接变成**类型错误**。
 */
const REAL_PAGE_COMPONENTS: Record<RealPageId, Component> = {
  knowledge: KnowledgePage,
  cron: CronPage,
  tasks: TaskPage,
}
/** 当前是否在真目的地（对话 / 工作台）：占位页不摆会话栏、底栏与画布 */
const onCanvasPage = computed(() => isCanvasPage(activePage.value))
/**
 * 编辑态里"还想去哪"：放弃编辑的事务放行后接着去（null = 没有待续导航）。
 * 2026-11-29 reviewer I-1/I-2：编辑态换目的地此前会**静默丢掉编辑会话**。
 */
const pendingNav = ref<PageId | null>(null)
/** 真正的落地动作：画布页写穿 `view`，其余落到占位页 */
function applyNav(p: PageId): void {
  if (isCanvasPage(p)) {
    placeholderPage.value = null
    view.value = p
  } else {
    placeholderPage.value = p
  }
}
/**
 * 编辑态下的导航：先走取消事务，事务放行后再落地。
 *
 * `cancelEdit()` 无脏改动时**同步**把 `view` 置回 workbench，有脏改动时只弹确认框、
 * `view` 不动 —— 所以这里回读一次 `view` 就知道事务放没放行，放行了直接续上。
 */
function navThroughEdit(p: PageId): void {
  pendingNav.value = p
  cancelEdit()
  if (view.value !== 'edit') {
    const t = pendingNav.value
    pendingNav.value = null
    if (t) applyNav(t)
  }
}
/** 视图切换（顶栏分段器 / 会话栏）：唯一改 `view` 的入口 */
function onSelectView(v: 'workbench' | 'chat' | 'edit'): void {
  if (v === 'edit') {
    onEnterEdit()
    return
  }
  if (view.value === 'edit') {
    navThroughEdit(v)
    return
  }
  applyNav(v)
}
/** 侧栏 / Dock / 全目的地抽屉的共同入口：选一个目的地 */
function onSelectPage(p: PageId): void {
  if (p === 'settings') {
    // 常规入口回第一组：产物深链写的 initialGroup 只服务那一次
    settingsInitialGroup.value = null
    settingsOpen.value = true
    return
  }
  if (view.value === 'edit') {
    navThroughEdit(p)
    return
  }
  applyNav(p)
}
/** 排布动作：顶栏只发命令名，执行体在这里按名字取（`arrangeActions.ts`），
 *  「选完就关」仍由 runArrange 收口 —— 与原模板逐字等价。 */
function onArrange(action: ArrangeAction): void {
  runArrange(
    arrangeRunner(action, {
      tidy: store.tidy,
      compact,
      fit: fitContent,
      spread: store.spread,
      reflow: store.reflowAllRows,
    }),
  )
}
/**
 * 编辑器事务（2026-10-12 用户口径：「工作台=用+微调，布局编辑=增删改」）——
 * 实现在 `useEditTransaction.ts`（拆分 ② 抽出）。`view` 是共享状态，在这里创建、
 * 传进去；事务只负责改它，不拥有它。
 */
const {
  cancelAskOpen,
  editDirty,
  editChangeCount,
  enterEdit,
  saveEdit,
  cancelEdit,
  confirmCancelEdit,
  dismissCancelAsk,
} = useEditTransaction({ store, view })
/**
 * 进编辑态的**唯一**入口（reviewer I-2）：五个调用点（顶栏 / 模板选择器 /
 * 命令板 / 跳到某张卡 / 命令总线）都走它。
 *
 * 占位页上没有画布可编辑：此前点「布局编辑」会**静默把人弹回工作台**
 * （占位目的地被 `watch(view)` 拽走）—— 用户以为进了编辑，其实被扔去别处。
 * 现在占位页上那枚按钮是**禁用**的（AppToolbar 的 `canEdit`），
 * 其余入口（命令板）到这里直接不做事：不弹走，也不假装成功。
 */
function onEnterEdit(): void {
  if (!onCanvasPage.value) return
  if (view.value === 'edit') return
  enterEdit()
}
/** 确认放弃编辑：事务收尾后接着去 `pendingNav` 指的地方（没有待续导航就只收尾） */
function onConfirmCancelEdit(): void {
  confirmCancelEdit()
  const t = pendingNav.value
  pendingNav.value = null
  if (t) applyNav(t)
}
/** 取消放弃编辑：留在原地，待续导航作废 */
function onDismissCancelAsk(): void {
  dismissCancelAsk()
  pendingNav.value = null
}
/**
 * 编辑态里「回工作台」的唯一出口（顶栏「工作台」tab 与「取消」键同义，reviewer I-1）。
 *
 * 这两枚按钮此前直接 emit `cancel-edit` → App 调 `cancelEdit()`，**不记待续导航**：
 * 于是「编辑态点侧栏 → Esc 关掉确认框 → 再点顶栏工作台 → 放弃改动」这条路径上，
 * 上一次残留的目的地会被当成这次的意图 —— 人被送到不相干的页面。
 * 现在一律走 `navThroughEdit('workbench')`：**意图显式化**，待续导航只有一份，
 * Esc 作废它（`onDismissCancelAsk`）时也就只有一处要清。
 */
function onLeaveEditToWorkbench(): void {
  if (view.value !== 'edit') {
    applyNav('workbench')
    return
  }
  navThroughEdit('workbench')
}
/**
 * 版面模板选择器。它会整体替换版面，但**不再单独加一层确认框** ——
 * 选择器本身就是"看着图挑一个"的界面，卡片上画的就是会换成什么样，
 * 而且换完在同一个弹层里就能再点一张、或 Ctrl+Z 退回。确认框在这里只是多一步。
 * 编辑中换模板 = 重建编辑基线（新快照），取消只退回到那次换模板之后。
 */
const templatesOpen = ref(false)
/**
 * 「排布」下拉：把整理 / 紧凑 / 收紧 / 撑满 四个语义重叠的动作收在一起。
 * 选完就关（外部点击 + Esc 关闭）。
 * 注：「添加卡片」菜单原在这个分组里，2026-10-12 已按用户口径搬进编辑器模块库
 * （组件 `CardCatalogMenu.vue`）。
 */
const arrangeOpen = ref(false)
/** 顶栏「浮窗 N」清单（F-08）：状态留在 App —— Esc 级联与「点外面就关」都要问它 */
const floatOpen = ref(false)
/**
 * 当前在浮动的卡片清单。判定层抽在 `src/vue/floatList.ts`（顺序按版面、同模块第二张标序号），
 * 这里只喂数据：条目取 `store.doc`，标题查注册表，集合取 `useDetached()` 的那一份
 * （浮窗开关可能由任意窗口触发，所以不能只信本地动作）。
 */
const floats = computed(() =>
  floatItems(store.doc.value.items, (m) => E.findModule(store.reg, m)?.title ?? m, detached.value),
)
/** 一键收回：逐个调 `unfloat_card`（Rust 侧每次都会广播 floats-changed，清单自己会缩短） */
function unfloatAll(): void {
  floatOpen.value = false
  for (const f of floats.value) void unfloatCard(f.id)
}
/**
 * 把一条浮窗提到最前（F-08 的「定位」）。
 *
 * 先关菜单再发命令：聚焦会让主窗失焦，菜单本就该收；这也顺手避免了"点完菜单还挂在屏幕上"。
 * 返回值 false = 那张窗已经不在了（刚被关掉）—— 这不是错误，**静默**，清单会由
 * floats-changed 广播自己收敛；为此跑一趟重拉反而是多余的。
 */
function focusFloatRow(id: string): void {
  floatOpen.value = false
  void focusFloat(id)
}
/**
 * 「按版面重摆」（F-08「定位」的收官，2026-10-29）：把每张浮窗搬到它在版面里的相对位置上。
 *
 * 坐标映射是纯判定层 `floatArrange.ts`（受测层锁 100）；尺寸用**此刻**的 `list_floats`
 * （用户拖出来的大小，重摆不碰）；工作区读主窗的 `window.screen`（摆到主窗这块屏，
 * 是最可预期的语义——浮窗可能在别的屏上，但"按版面排开"就是该有个确定的去处）。
 * Rust `move_float` 只做搬运，窗已不在的返回 false 静默跳过——与「提到最前」同一种幂等。
 */
async function arrangeFloatsByLayout(): Promise<void> {
  floatOpen.value = false
  const entries = await fetchFloats()
  const sizes = new Map(entries.map((e) => [e.card_id, { w: e.w, h: e.h }]))
  // availLeft/availTop 是 Chromium 扩展属性（TS DOM lib 没有），缺失时按 0 —— 单屏默认就在原点
  const scr = window.screen as Screen & { availLeft?: number; availTop?: number }
  const wa = {
    x: scr.availLeft ?? 0,
    y: scr.availTop ?? 0,
    w: scr.availWidth || 1024,
    h: scr.availHeight || 768,
  }
  for (const t of floatArrangeTargets(store.doc.value.items, detached.value, sizes, wa)) {
    void moveFloat(t.id, t.x, t.y)
  }
}
function runArrange(fn: () => void): void {
  arrangeOpen.value = false
  fn()
}

function onDocMousedown(e: MouseEvent): void {
  if (!arrangeOpen.value && !floatOpen.value) return
  // 落点判定（closest 从 target 自身开始，与 contains 语义一致）抽成了
  // `insideAddWrap`，理由与那道 instanceof 判断的必要性写在 outsideClick.ts 文件头。
  // F-08：浮窗菜单的容器刻意复用 `.add-wrap` 这一个 class，于是两个下拉共用同一道判定。
  if (insideAddWrap(e.target)) return
  arrangeOpen.value = false
  floatOpen.value = false
}
const stageEl = ref<HTMLElement | null>(null)
/** 编辑器实例：Esc 编排要问它"这层还有没有可退的"（选中/批量条/目录下拉） */
const editorRef = ref<InstanceType<typeof CanvasEditor> | null>(null)
/**
 * `.stage` 的右内边距（`padding-right: var(--space-1)` = 4px）。
 *
 * `Element.clientWidth` **含 padding** —— `.stage` 量到的宽比真栅格宽多这 4px。
 * 引擎断点吃的是**真栅格宽**（卡片真正能摆开的那一栏），所以这里减掉
 * （reviewer M-1：此前引擎把 `.stage` 的 clientWidth 当容器宽，断点档位偏大 4px）。
 */
const STAGE_PAD_RIGHT = 4
/** 宽给 1204 / 高给 0：挂载前算出的列数与行高与改动前完全一致（1204−4=1200），尺寸到位后才有一次抬升 */
const { width: stageW, height: stageH } = useElementSize(stageEl, 1204, 0)
/** 真栅格宽：`.stage` 的内容宽（= clientWidth − 右内边距），断点/行高/编辑模式都吃它 */
const gridW = computed(() => Math.max(0, stageW.value - STAGE_PAD_RIGHT))
/** 脱离浮窗的卡不参与工作台投影（文档不动，回工作台时原样复位） */
const { detached } = useDetached()
const { cols, rowPx, gap, projection, mode } = useProjection(store, gridW, stageH, detached)

/**
 * 把卡片脱离成桌面浮窗（2026-10-13 第一批，参考 x-hub 的脱离机制）。
 * 首次脱离的窗口尺寸取该卡在**当前形态下的理想格数**换算成像素（与浏览态同口径），
 * 之后由用户拖出来/缩出来的几何记忆在 Rust 侧。网页版隐藏入口。
 */
function detachCard(id: string): void {
  // 「当前形态」的查找与几何都抽到了 stageGeometry.ts（resolveDetachVariant / detachGeometry）。
  // 注意 cols / rowPx 是 ref 而 gap 不是（useProjection 的解构就是这样的），照原样取值。
  const v = resolveDetachVariant(store.doc.value.items, store.reg, id)
  const { w, h } = detachGeometry(v, {
    // 用真栅格宽（与投影同一口径），否则浮窗初始宽比工作台上的卡宽多 4px
    stageW: gridW.value,
    cols: cols.value,
    gap,
    rowPx: rowPx.value,
  })
  void floatCard(id, w, h)
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKey)
  document.addEventListener('mousedown', onDocMousedown)
  // 首启不再开模板选择器，改由 OnboardingWizard 承接（见上面 createOnboarding 那处注释）
  /** 自动备份：没有基线就建一份；版本变过或距上一份超过 24h 也各留一份（只桌面） */
  backup.initAutoBackup()
  /** 提醒：启动先对一次表，之后每分钟一次（静默时段只压投递，不压事实） */
  reminders.start()
  /** 定时任务：同一个节奏对表。错过不补跑（PR-F2 的边界 1），网页版 start() 直接不开 */
  cron.start()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKey)
  document.removeEventListener('mousedown', onDocMousedown)
  reminders.stop()
  cron.stop()
})

function fitContent() {
  store.fitToContent(measureWantedRows(stageEl.value?.querySelector<HTMLElement>('.grid') ?? null))
}

/** 组合动作：先按内容收紧、再聚拢空行。仍是两步历史，撤销可以分别退回 */
function compact() {
  fitContent()
  store.tidy()
}

/** 选择器里点「自己去编辑器排」：关掉弹层直接进编辑器，不用先挑一张 */
function pickAndEdit() {
  closeTemplates()
  onEnterEdit()
}

/**
 * 关掉就等于"这次先不挑"：记下选择，下次启动不再拦。
 * 拦两次就成了骚扰 —— 但一次都不拦，新用户就看不到这些排法。
 */
function closeTemplates() {
  templatesOpen.value = false
  if (!store.templateId.value) store.setTemplateChoice(E.DEFAULT_TEMPLATE_ID)
}

/**
 * 设置里那条「挑一种排法」：先关设置再开选择器 —— 两个全屏遮罩叠在一起，
 * 底下的焦点陷阱会互相抢 Esc（而且用户会分不清按 Esc 关的是哪一个）。
 */
function openTemplatesFromSettings() {
  settingsOpen.value = false
  templatesOpen.value = true
}

/**
 * 命令总线（2026-10-13 批 2）：入口只发命令，执行只有一条路。
 * 上下文里的界面钩子都指向本组件已有的函数 —— 命令表不知道"界面长什么样"，
 * 只知道"有个动作叫切到工作台"（要 UI 的分支在这里收口）。
 */
const paletteOpen = ref(false)
/** 编辑器选中集（经 CanvasEditor 广播同步；工作台为空集） */
const selection = ref<ReadonlySet<string>>(new Set())
/** 焦点所在的卡（键盘单格操作的目标；命令的 targetCard 用） */
const focusedCard = ref<string | null>(null)
const cmdCtx: CommandContext = {
  store,
  view,
  // 当前**目的地**（占位页优先）：命令谓词按它判可用性 ——
  // 占位页上 `view` 仍是 'workbench'，按 `view` 判会让「切到工作台」被算成
  // "已经在工作台"（面板说谎），「切到布局编辑」被判可用却静默不做事（reviewer I-3）。
  activePage,
  selection,
  focusedCard,
  editDirty,
  detached,
  floatingSupported: floatingSupported(),
  // 与栅格同源：给面板显示尺寸类提示的「每格像素」必须按真栅格宽换算
  stageW: gridW,
  cols,
  gap,
  rowPx,
  detach: (id) => detachCard(id),
  unfloat: (id) => void unfloatCard(id),
  // 名字 → 处理函数的映射抽成了 makeOpenUI（openUI.ts）；「workbench 在编辑态要先取消事务」
  // 这类带宿主状态的守卫留在闭包里，不冒充纯函数。
  openUI: makeOpenUI({
    palette: () => {
      paletteOpen.value = true
    },
    settings: () => {
      settingsInitialGroup.value = null
      settingsOpen.value = true
    },
    templates: () => {
      templatesOpen.value = true
    },
    workbench: () => onLeaveEditToWorkbench(),
    edit: () => onEnterEdit(),
    // 「切到对话」命令（2026-11-29）：定时页要看运行记录的全文时，得切回对话页 ——
    // 真实页上对话坞整块没渲染，先 load 再切页会得到一页空对话（见 CronPanel.openRun）。
    chat: () => onSelectView('chat'),
  }),
}
// 宿主拦截项的装配在 `useAppCommands.ts`（拆分 ② 抽出）：只创建总线、不 provide ——
// provide 是组件级动作，留在这儿，调用点才看得见"谁 provide 的"。
const commandBus: CommandBus = useAppCommands(cmdCtx, {
  saveEdit,
  fitLayout: () => runArrange(fitContent),
  compactLayout: () => runArrange(compact),
  enterEdit: onEnterEdit,
  // 「切到工作台」命令：编辑态走取消事务，占位页上**真的落地**（reviewer I-3）
  leaveEdit: () => onLeaveEditToWorkbench(),
})
provide('commandBus', commandBus)
/** C9：任务页「继续」在异步载入后要确认用户仍停在对话页（切走就不交付迟到草稿） */
provide('activePage', activePage)

/**
 * AI 会话的共享状态（改天换地 PR-D）：坞与左栏（SessionRail）共用同一份清单与
 * active id —— 抽到 `useAiSessions` 的理由见那个文件头。列表在栏挂载时拉一次，
 * 发送完成后坞会再刷（`sessions.refresh()`）。
 */
const aiSessions = createAiSessions()
provide('aiSessions', aiSessions)
/**
 * 「资料」的共享状态（PR-F1 知识库第一格）：栏里列它、聊天里 `@` 它 —— 两处同一份。
 * F-37：桌面端写路径走 Rust 命令（`knowledge_*`，Rust 校验 + 原子落盘），web 端走 storage
 * 适配器；两端共用异步 `KnowledgeApi`。见 §12.183。
 */
const knowledge = isDesktop ? createKnowledgeRemote(storage) : createKnowledge(storage)
provide('knowledge', knowledge)
/**
 * 「任务账本」的共享状态（C3）：对话坞建任务 / 结算，任务页读它 —— 两处同一份。
 * 与资料 / 记忆同一形状（构造时读档、变更落盘）；落盘键已登记 DATA_KEYS。
 */
const tasks = createTasks(storage, undefined, {
  // F-53：桌面端任务账本落盘走 Rust `tasks_save`（清洗/排序/封顶 + 原子写）；web 端保持本地 storage.set。
  bridge: isDesktop ? tauriTasksBridge : undefined,
  onWriteError: (message) => {
    if (message) storage.error.value = message
    else if (storage.error.value?.startsWith(`「${TASKS_DOC_KEY}」`)) storage.error.value = null
  },
})
provide('tasks', tasks)
/** v3：本地月用量台账（App 级一份；agentTurn 的 usage 事件写、设置页 / 任务页读）。 */
/** C10：串行任务队列（App 级一份；ChatDock 负责执行，App 只持有数据）。 */
const taskQueue = isDesktop ? createTaskQueueRemote(storage) : createTaskQueue(storage)
provide('taskQueue', taskQueue)
/**
 * C11.4b：lane 专用 spec —— 只保留 context_read，并去掉 `title` 参数。
 * 主对话由动作层把 title 折成 moduleId；lane 不复用动作层，少一个入口少一条歧义。
 */
function laneReadToolSpec(): ReadToolSpec | undefined {
  const base = toolSpecs().find((t) => t.name === 'context_read')
  if (!base) return undefined
  const params = base.parameters as {
    properties?: Record<string, unknown>
    [key: string]: unknown
  }
  const properties = { ...(params.properties ?? {}) }
  delete properties.title
  return {
    ...base,
    description: '读取用户版面上的卡片 / 资料 / 技能（只读；不会修改任何内容）',
    parameters: { ...params, properties },
  }
}

/**
 * C11.4a：只读旁路宿主。切页卸载 ChatDock 后 lane 仍活着；它不拿任务账本 / 队列 /
 * 执行器，只持有自己的运行态。网页版没有 ai_chat，canRun 直接拒绝启动。
 */
const agentRuntime = createAgentRuntime({
  canRun: () => isDesktop,
  providers: () => aiSettings.providers.value,
  cancel: (conversationId) => invoke('ai_chat_cancel', { conversationId }),
  // C11.4b：lane 只拿 context_read 这一张只读工具；执行体是 App 级 contextReader
  readTool: laneReadToolSpec(),
  readContext: (a) => contextReader.read(a),
})
provide('agentRuntime', agentRuntime)
// lane 完成时 Rust 已 upsert 会话历史；刷新会话清单，让「进入历史」在 UI 上可发现
watch(
  () => agentRuntime.lanes.value.map((l) => l.status.value),
  (next, prev) => {
    const ended = next.some((s, i) => s !== 'running' && prev?.[i] === 'running')
    if (ended) void aiSessions.refresh()
  },
)
/**
 * C9：任务页「继续任务」把目标带回对话坞（一次性草稿）。
 *
 * 为什么放 App 级：任务页与对话坞是两棵子树（任务页点完就卸载），共享一个 ref 是最小
 * 通道 —— 不落盘、不进任务账本、不改任何执行路径。坞取走即清空，避免下次开坞又冒出来。
 */
const taskResume = ref<TaskResumeRequest | null>(null)
provide('taskResume', taskResume)
/**
 * 「AI 记忆」的共享状态（第十五笔）：dock 注入 system 块、设置面板列它删它 —— 两处同一份。
 * F-36：桌面端写路径走 Rust 命令（Rust 校验 + 原子落盘），web 端仍走 storage 适配器；
 * 两端的读写接口同一份异步 `MemoryApi`。见 §12.73 / §12.182。
 */
const memory = isDesktop ? createMemoryRemote(storage) : createMemory(storage)
provide('memory', memory)
/**
 * 「技能」的共享状态（PR-F3 生态位第三格）：左栏列它、聊天里 `@` 它 —— 两处同一份。
 * F-37：桌面端写路径走 Rust 命令（`skills_*`），web 端走 storage 适配器；共用异步 `SkillsApi`。
 */
const skills = isDesktop ? createSkillsRemote(storage) : createSkills(storage)
provide('skills', skills)
/**
 * F-28：把记忆 / 资料 / 技能接进同一条内容撤销栈 —— 任务页直接改这三类库，Ctrl+Z 也能退回去。
 * 快照与回填都在 App 级（三份 ref 由 App 持有），栈本身在 `contentHistory`（main.ts 提供）。
 */
interface LibrarySnapshot {
  memory: MemoryEntry[]
  docs: KnowledgeDoc[]
  skills: Skill[]
}
function snapshotLibraries(): LibrarySnapshot {
  return JSON.parse(
    JSON.stringify({
      memory: memory.entries.value,
      docs: knowledge.docs.value,
      skills: skills.skills.value,
    }),
  ) as LibrarySnapshot
}
contentHistory.setExtra({
  snapshot: snapshotLibraries,
  restore: (s) => {
    const snap = s as LibrarySnapshot
    void memory.replaceAll(snap.memory)
    void knowledge.replaceAll(snap.docs)
    void skills.replaceAll(snap.skills)
  },
})
/**
 * C11.4b：只读上下文读取器（主对话 context.read 与只读旁路共用）。
 * 依赖都在 App 级；reader 只取不写，不碰 toolRunner / 审批 / 任务账本。
 */
const contextReader = createContextReader({
  cards: () => cardChoices(store.doc.value.items, (m) => E.findModule(store.reg, m)?.title ?? m),
  docs: () => knowledge.docs.value,
  skills: () => skills.skills.value,
  excerptOf: (c) => excerptFor(c, cardDataApi.state),
  fullOf: (c) => fullContentFor(c, cardDataApi.state),
  titleOf: (id) => store.reg.find((m) => m.id === id)?.title,
})
provide('contextReader', contextReader)
/**
 * 「智囊笔」（第三十九笔）：把版面折成只读简报 —— 标签串与坞里 chip 同源
 * （`cardChoices` 的 label），摘要与 `@卡片` 同源（`excerptFor`），模型抄标题 /
 * 引用内容不会抄错。**定时任务专用**；只读旁路的引用上下文由 ChatDock 在启动时
 * 按当前 @ 引用冻结后传入，不读这一份。
 */
const aiBrief = (): string =>
  briefFromCards(
    cardChoices(store.doc.value.items, (m) => E.findModule(store.reg, m)?.title ?? m).map((c) => ({
      title: c.label,
      excerpt: excerptFor(c, cardDataApi.state),
    })),
  )

/**
 * 「定时任务」的共享状态（PR-F2）：栏里列它、到点由这里驱动执行。
 * `providers` 读启动时 hydrate 的 ai-settings 镜像（与坞同一份，零 IO）；
 * `canRun` 门着网页版 —— ai_chat 是 Tauri IPC，网页没有这条通道（与坞同一条边界）。
 */
/**
 * 调度统一第 2 小步（2026-12-21）：cron / workflow 的 agent runner 占位 ——
 * 真正的后台宿主在下方 agentForeground 的依赖齐全后创建并回填；在那之前被调用就如实报未就绪。
 */
let scheduledRun: ScheduledRunAgent | null = null
const runScheduled: ScheduledRunAgent = (prompt, providerId) =>
  scheduledRun
    ? scheduledRun(prompt, providerId)
    : Promise.resolve({ text: '', error: '后台调度器尚未就绪', conversationId: null })

const cron = createCron({
  storage,
  // F-48：桌面端落盘走 Rust `cron_save`（结构清洗 + 原子写）；web 端保持本地 storage.set。
  bridge: isDesktop ? tauriCronBridge : undefined,
  onWriteError: (message) => {
    if (message) storage.error.value = message
    else if (storage.error.value?.startsWith(`「${CRON_DOC_KEY}」`)) storage.error.value = null
  },
  providers: () => aiSettings.providers.value,
  canRun: () => isDesktop,
  brief: aiBrief,
  // 调度统一第一刀（2026-12-21）：定时任务的每次执行也在任务账本落一条（同一条 tasks）
  tasks,
  // 调度统一第 2 小步：走后台 agent 宿主（agentTurn runTurn），不再直连 ai_chat
  runAgent: runScheduled,
})
provide('cron', cron)
/**
 * 「工作流」的共享状态（PR-F3，生态位第三格）：栏里建它、点「跑一遍」由这里顺次执行。
 * 与定时任务分工明确 —— 定时管"什么时候跑"，工作流管"按什么顺序跑"。
 * **没有定时器**：跑一遍要花钱，只由用户点「跑一遍」触发，不自动开跑。
 */
const workflow = createWorkflow({
  storage,
  // F-45：桌面端落盘走 Rust `workflow_save`（结构清洗 + 原子写）；web 端保持本地 storage.set。
  bridge: isDesktop ? tauriWorkflowBridge : undefined,
  onWriteError: (message) => {
    if (message) storage.error.value = message
    else if (storage.error.value?.startsWith(`「${WORKFLOW_DOC_KEY}」`)) storage.error.value = null
  },
  providers: () => aiSettings.providers.value,
  // 调度统一第 2 小步：走后台 agent 宿主（agentTurn runTurn），不再直连 ai_chat
  runAgent: runScheduled,
  // 调度统一（2026-12-21）：整条 workflow = 一条任务（工作流：<name>）；每步一条 run
  tasks,
})
provide('workflow', workflow)
/**
 * 「MCP」的共享状态（J1 执行半，2026-11-18）：配置在设置页改、工具清单在坞里用 ——
 * 两处必须是**同一份**。此前 `createMcp` 只在 `McpSection` 里各 new 一份，设置里刚确认的
 * 服务，坞那边根本看不见（各读各的 ref），所以提成 App 级单例。
 *
 * `mcpExecution` 是三条 `mcp_*` 命令的唯一前端调用点。确认态**只在内存**（Rust 侧
 * `McpState.confirmed` 没有查询命令、重启即清），因此它也必须单例 —— 每个组件各持一份，
 * 就会各自以为"已确认"而 Rust 那边只认其中一次的记录。
 */
const mcp = isDesktop ? createMcpRemote(storage) : createMcp(storage)
provide('mcp', mcp)
const mcpExecution = createMcpExecution()
provide('mcpExecution', mcpExecution)
/**
 * B1：动作执行服务（唯一写入口 + 工具路由装配）。
 *
 * 为什么放 App 级：`writeAction` / `toolRunner` 原来长在 `ChatDock.vue` 里，UI 持有
 * 执行通道；B 方案要把前台 turns / 任务 / 工具循环搬到 App 时，这层必须先不在组件里。
 * 这里只注入 store 与各清单 API，不依赖任何组件；会话 / task id 由调用方按本轮 scope
 * 现传（见 `actionExec.ts` 的 `ActionScope`）。
 */
const actionExec = createActionExec({
  store,
  cardData: cardDataApi,
  memory,
  knowledge,
  skills,
  contextReader,
  tasks,
  mcpCall: mcpExecution.callTool,
})
provide('actionExec', actionExec)
/**
 * 左栏显隐（PR-D；视觉刀 2·一 起**按画布容器宽**自适应，裁决=方案 A 容器宽口径）：
 * 栏常驻的条件是「扣掉侧栏、栏宽与壳开销后，画布容器仍够引擎 12 列档」。
 * 新的全局侧栏（212）自己就把 1440 视口的舞台压到 8 列（1440−212−48=1180 < 1200），
 * 会话栏再常驻就只剩 6 列。旧的「1440 视口 12 列」承诺按容器宽
 * 换算改写：12 列的保证写在容器上，不再写在视口上。宽屏常驻；窄窗自动收起，
 * 12 列优先。常驻开关（用户手动钉住/收起）在 PR-E 与 composer 一起做。
 */
/**
 * 两个宽，分工明确（reviewer M-1）：
 * - `windowW` = `window.innerWidth`（**含竖滚动条**）：CSS `@media (width)` 吃的就是它，
 *   所以侧栏 ≤767 藏起、≤1023 自动折这些**媒体查询口径**一律用它；
 * - `clientW` = `document.documentElement.clientWidth`（**不含竖滚动条**）：
 *   壳里真能摆内容的宽 —— 「会话栏常驻后画布还够不够 12 列」用它算。
 */
const windowW = ref(typeof window !== 'undefined' ? window.innerWidth : 1920)
const clientW = ref(typeof document !== 'undefined' ? document.documentElement.clientWidth : 1920)
const onWindowResize = () => {
  windowW.value = window.innerWidth
  clientW.value = document.documentElement.clientWidth
}
onMounted(() => window.addEventListener('resize', onWindowResize))
onBeforeUnmount(() => window.removeEventListener('resize', onWindowResize))
// F-21：产物定位的高亮计时器（两秒后自己灭；App 卸载就不必再等）
onBeforeUnmount(() => {
  if (flashTimer) clearTimeout(flashTimer)
})
// C11.4a：App 卸载 / 热重载时作废所有只读 lane 的 token（不等待 IPC）
onBeforeUnmount(() => agentRuntime.dispose())
// B2a：前台宿主的审批/任务/队列同样在 App 卸载时收口
onBeforeUnmount(() => agentForeground.dispose())
/** 会话栏宽（SessionRail 的 .rail flex 基线） */
const RAIL_W = 224
/**
 * 壳开销（rail **常驻**态）：壳里三子元素（侧栏 / 内容列 / 会话栏）⇒ 两条 gap 16×2
 * ＋ 内容列两侧 padding 32 ＝ **64**；rail 收起时只剩一条 gap ⇒ 48；
 * ≤767 侧栏整条藏起（`display:none`）⇒ 壳里只剩内容列，连 gap 都没有 ⇒ **32**。
 * 推导式：gap 16 ×（**可见**壳子元素数 − 1）＋ 内容列两侧 padding 32。
 * 这里判的是「栏常驻之后的世界」，按常驻态的 64 算 ——
 * 用 48 会让栏在容器只剩 1192px 时也常驻（那档其实是 8 列）。
 * 48 与 32 是浏览器实测值，**不进判定**（窄屏那档由媒体查询直接藏侧栏，不靠推算）。
 */
const SHELL_OVERHEAD = 64
/** PR-D 旧阈值的保守余量（8px）：保留它使本次口径迁移逐像素等价，侧栏时代同享 */
const RAIL_SAFETY = 8
/** 引擎 12 列档的容器宽门槛（与 BREAKPOINTS 表首档同源，不抄死数） */
const TWELVE_COL_MIN = E.BREAKPOINTS[0].minContainerWidth
/**
 * 侧栏折叠的**三态**（reviewer I-3：此前折叠按钮在 ≤1023 时是个点了没反应的假开关 ——
 * CSS 媒体查询把宽度压成 66px，按钮却还在。现在**一个真相源**：状态由 App 算，
 * 组件只照着渲染）：
 * - `auto`：随视口自动（≤1023 折，>1023 展）—— 默认；
 * - `folded` / `expanded`：用户手动点过，**手动压过自动**（resize 不撤销用户的选择）。
 */
const sidebarFoldPref = ref<'auto' | 'folded' | 'expanded'>('auto')
/** 此刻侧栏是不是折叠态 */
const sidebarCollapsed = computed(() => {
  if (sidebarFoldPref.value === 'folded') return true
  if (sidebarFoldPref.value === 'expanded') return false
  return windowW.value <= 1023
})
/** 能不能手动折/展：≤767 侧栏整条藏起（Dock 顶班），此时没有折按钮可给 */
const sidebarFoldToggleable = computed(() => windowW.value > 767)
function onToggleSidebarFold(): void {
  if (!sidebarFoldToggleable.value) return
  sidebarFoldPref.value = sidebarCollapsed.value ? 'expanded' : 'folded'
}
/**
 * 全局侧栏此刻占的宽：展开 212 / 折叠 66 / ≤767 藏起 0 ——
 * 与 AppSidebar 的 CSS 同口径（border-box；藏不藏由同一条 ≤767 媒体查询说了算）。
 */
const sidebarW = computed(() => {
  if (windowW.value <= 767) return 0
  return sidebarCollapsed.value ? 66 : 212
})
/**
 * 会话栏常驻的条件：**扣掉侧栏、栏宽、壳开销、舞台右内边距与安全余量**后，
 * 画布容器仍够引擎 12 列档。
 *
 * 这里用 `clientW`（不含竖滚动条）—— 壳里真能摆内容的宽就是它；用 `windowW`
 * 会在有竖滚动条时高估可用宽（reviewer M-1）。
 */
const railVisible = computed(
  () =>
    clientW.value - sidebarW.value - RAIL_W - SHELL_OVERHEAD - STAGE_PAD_RIGHT - RAIL_SAFETY >=
    TWELVE_COL_MIN,
)

/**
 * 右栏产物面板（F-15 P0 §1.2）：宽度 / 折叠 / 当前视图落盘，摆法由纯判定层
 * `artifactPanel.ts` 的 `artLayout` 算 —— 这里只做两件组件级的事：
 * ① 量「对话那一行」的真实可用宽（面板宽度要按它夹"对话保底 480"）；
 * ② 窄屏那个**不落盘**的浮层开关（它属于"这一次看了一眼"，跨启动记住是错的）。
 *
 * 存档键 `ART_DOC_KEY` 登记在 `fileStorage.ts` 的 `DATA_KEYS` 里 ——
 * 漏登记的症状不是报错，是"拖完了、重启回到 420"。
 */
const artState = ref(parseArtState(storage.get(ART_DOC_KEY)))
const artRowEl = ref<HTMLElement | null>(null)
const { width: artRowW } = useElementSize(artRowEl, 1200, 0)
const artOverlayOpen = ref(false)
const art = computed(() =>
  artLayout({
    winW: windowW.value,
    available: artRowW.value,
    state: artState.value,
    overlayOpen: artOverlayOpen.value,
  }),
)
/** 面板此刻是否在场（折叠 / 窄屏未展开 ⇒ 不在场，对话拿回满宽） */
const artOpen = computed(() => art.value.overlay || art.value.width > 0)
watch(artState, (s) => storage.set(ART_DOC_KEY, serializeArtState(s)), { deep: true })
/**
 * 顶栏那枚「产物」的开合。宽屏切的是**落盘的折叠态**，窄屏切的是这一次的浮层 ——
 * 两种形态的"关掉"不是同一件事，混成一个 ref 会让用户改一次窗口宽度就丢掉偏好。
 */
function toggleArtifact(): void {
  if (art.value.narrow) artOverlayOpen.value = !artOverlayOpen.value
  else artState.value = { ...artState.value, collapsed: !artState.value.collapsed }
}
function resizeArtifact(w: number): void {
  artState.value = { ...artState.value, width: clampArtWidth(w) }
}
function setArtifactView(v: ArtifactView): void {
  artState.value = { ...artState.value, view: v }
}

/** 面板里"跳到某张卡"：切到布局编辑并交给编辑器选中+滚动到视野 */
function goCard(id: string): void {
  onEnterEdit()
  void nextTick(() => editorRef.value?.revealCard(id))
}

/**
 * F-21：任务页产物的「打开卡片」—— 回工作台、滚动到那张卡并闪一下。
 *
 * 只做**定位**，不代点卡上的编辑控件：卡自己的输入面就是它的可编辑入口
 * （待办勾选 / 便签增补 / 倒数日改期），任务页不发明第二条写路径。
 * 目标卡已不在版面上 ⇒ 返回 false（按钮在渲染时就按 `has` 隐藏）。
 */
const flashCard = ref<string | null>(null)
let flashTimer: ReturnType<typeof setTimeout> | null = null
function artifactCardId(t: ArtifactTarget): string | null {
  const id = t.kind === 'card' ? t.id : t.card
  if (!id) return null
  return store.doc.value.items.some((it) => it.id === id) ? id : null
}
/**
 * 目标卡这一刻有没有可去的落点：桌面浮窗里的卡提到最前；
 * 主区网格里有格子的卡滚动 + 高亮。当前宽度放不下 / 不在网格里的卡
 * （`projection.collapsed`）没有可定位的格子 —— 不摆按钮，免得点了没反应。
 */
function artifactCardVisible(id: string): boolean {
  if (detached.value.has(id)) return true
  return projection.value.rects.some((r) => r.id === id)
}
/** F-22：行级目标在卡内的选择器（待办第几条 / 记账哪一行） */
function artifactRowSelector(t: ArtifactTarget): string | null {
  if (t.kind === 'todo') return `[data-todo-id="${CSS.escape(t.id)}"]`
  if (t.kind === 'ledger') return `[data-ledger-id="${CSS.escape(t.id)}"]`
  return null
}
/** F-22：资料 / 技能 / 记忆这三类库内条目在不在（按钮据此显隐） */
function artifactLibraryExists(t: ArtifactTarget): boolean {
  if (t.kind === 'memory') return isDesktop && memory.entries.value.some((e) => e.id === t.id)
  if (t.kind === 'knowledge') return knowledge.docs.value.some((d) => d.id === t.id)
  if (t.kind === 'skill') return skills.skills.value.some((s) => s.id === t.id)
  return false
}
function openArtifactCard(t: ArtifactTarget): boolean {
  const id = artifactCardId(t)
  if (!id || !artifactCardVisible(id)) return false
  if (detached.value.has(id)) {
    // 卡在桌面浮窗里：主区网格没有它的格子，提到最前才是真的「打开」
    void focusFloat(id)
    // F-25：行级目标再让浮窗滚到那一行（跨窗事件；浮窗只在桌面存在）
    if (t.kind === 'todo' || t.kind === 'ledger') {
      emitFloatLocate({ cardId: id, kind: t.kind, id: t.id })
    }
    return true
  }
  // 任务页等真页不是画布页：先回工作台，再在下一帧定位（GridLayout 那时才挂上）
  onSelectPage('workbench')
  void nextTick(() => {
    flashCard.value = id
    // 限定主区网格：右栏产物面板里也有同一张卡的副本，别滚错那一份。
    // id 走 CSS.escape：导入的版面档不可信，别让带引号的 id 破坏属性选择器。
    const cell = document.querySelector(`.stage > .grid [data-card="${CSS.escape(id)}"]`)
    // F-22：行级目标优先闪那一行；行没渲染（例如已完成待办在收起的页签里）就停在卡级
    const rowSelector = artifactRowSelector(t)
    const row = rowSelector ? cell?.querySelector(rowSelector) ?? null : null
    if (row) {
      row.scrollIntoView({ block: 'center', behavior: 'smooth' })
      flashElement(row)
    } else {
      cell?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
    if (flashTimer) clearTimeout(flashTimer)
    flashTimer = setTimeout(() => (flashCard.value = null), 2200)
  })
  return true
}
/**
 * F-22：库内条目的「定位」——资料 → 知识库页、技能 → 对话侧栏、记忆 → 设置实验室。
 * 页面切换都走既有导航入口；滚动 + 高亮在下一帧做（目标页那时才挂上）。
 */
function openArtifactLibrary(t: ArtifactTarget): boolean {
  if (!artifactLibraryExists(t)) return false
  const go = (): void => {
    if (t.kind === 'memory') {
      // 设置面板是 v-if 重挂：先把目标组放好，再开（SettingsPanel 挂载时读一次）
      settingsInitialGroup.value = 'lab'
      settingsOpen.value = true
    } else if (t.kind === 'knowledge') onSelectPage('knowledge')
    else onSelectPage('chat')
    void nextTick(() => {
      const sel =
        t.kind === 'memory'
          ? `[data-ai-memory-id="${CSS.escape(t.id)}"]`
          : t.kind === 'knowledge'
            ? `[data-doc="${CSS.escape(t.id)}"]`
            : `[data-skill="${CSS.escape(t.id)}"]`
      const el = document.querySelector(sel)
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      flashElement(el)
    })
  }
  go()
  return true
}
function openArtifact(t: ArtifactTarget): boolean {
  if (t.kind === 'memory' || t.kind === 'knowledge' || t.kind === 'skill') return openArtifactLibrary(t)
  return openArtifactCard(t)
}
provide('artifactTarget', {
  has: (t: ArtifactTarget) => {
    if (t.kind === 'memory' || t.kind === 'knowledge' || t.kind === 'skill') {
      return artifactLibraryExists(t)
    }
    const id = artifactCardId(t)
    return id !== null && artifactCardVisible(id)
  },
  open: (t: ArtifactTarget) => openArtifact(t),
})
/**
 * F-26：任务页「改这一条」的窄口 —— 只支持**文本字段**，写的是各数据层既有写函数
 * （待办 / 记账走 cardData，记忆 / 资料 / 技能走各自 composable）。这是**用户编辑**，
 * 与卡片输入同一信任域；AI 动作的写入口仍只有 `actionExec` 一个。
 * 返回 null = 改好；字符串 = 人话拒收理由（界面显示）。
 */
function artifactEditCard(t: ArtifactTarget): { module: string; card: string } | null {
  const card = t.kind === 'card' ? t.id : t.card
  if (!card) return null
  const item = store.doc.value.items.find((it) => it.id === card)
  return item ? { module: E.moduleIdOf(item), card: item.id } : null
}
function artifactEditValue(t: ArtifactTarget): string | null {
  if (t.kind === 'memory') return memory.entries.value.find((e) => e.id === t.id)?.text ?? null
  if (t.kind === 'knowledge') return knowledge.docs.value.find((d) => d.id === t.id)?.text ?? null
  if (t.kind === 'skill') return skills.skills.value.find((s) => s.id === t.id)?.text ?? null
  const at = artifactEditCard(t)
  if (!at) return null
  if (t.kind === 'todo') {
    return todosOf(cardDataApi.state, at.module, at.card).find((x) => x.id === t.id)?.text ?? null
  }
  if (t.kind === 'ledger') {
    return ledgerEntriesOf(cardDataApi.state, at.module, at.card).find((r) => r.id === t.id)?.note ?? null
  }
  return null
}
async function artifactEditSave(t: ArtifactTarget, text: string): Promise<string | null> {
  // F-28：库内编辑不进 cardData 的 deep watch，改之前先拍快照、成功后登记一步外部改动
  if (t.kind === 'memory' || t.kind === 'knowledge' || t.kind === 'skill') {
    const before = contentHistory.extraSnapshot()
    const err = (
      t.kind === 'memory'
        ? await memory.edit(t.id, text)
        : t.kind === 'knowledge'
          ? await knowledge.editText(t.id, text)
          : await skills.editText(t.id, text)
    ).join('；')
    if (!err) contentHistory.recordExternal(before)
    return err || null
  }
  const at = artifactEditCard(t)
  if (!at) return '这张卡已经不在版面上'
  if (t.kind === 'todo') return cardDataApi.editTodo(t.id, text, at.module, at.card) ?? null
  if (t.kind === 'ledger') return cardDataApi.editLedgerNote(t.id, text, at.module, at.card) ?? null
  return '这类产物不支持直接改'
}
provide('artifactEdit', {
  canEdit: (t: ArtifactTarget) => artifactEditValue(t) !== null,
  value: (t: ArtifactTarget) => artifactEditValue(t),
  save: (t: ArtifactTarget, text: string) => artifactEditSave(t, text),
})

/**
 * 底部 AI 对话坞（F-12 二期）：出场条件在 `aiChat.canShowDock` —— 布局编辑、有浮窗、
 * 全屏遮罩（设置/模板/命令面板/首启向导）时一律不渲染。展开态放这里而不是组件内部：
 * Esc 级联与 Ctrl+J 都要问它（`keyboard.ts` 的最底一层）。
 */
const dockExpanded = ref(false)
/**
 * 坞只在 `workbench` 出现（F-15 P0 契约 §1.1）。`canShowDock` 里那句
 * `view === 'chat' || 'workbench'` 是 E1 的旧口径（chat 用坞当脊柱），
 * 那时 chat 视图只有坞这一块；现在 chat 视图自带对话主轴，再浮一个坞就是两个输入框。
 *
 * 为什么门加在这里而不是改 `canShowDock`：契约 §三.4 划了"P0 不碰 aiChat.ts"
 * （P1a 要往那儿加事件类型）。等 P1a 落地后可以把这句并回去。
 */
const dockVisible = computed(
  () =>
    // 占位页上不算「坞在场」（reviewer I-5）：此前判定与渲染各写一遍
    // （判定只问 `view`、渲染多问一句 `onCanvasPage`），于是人在占位页时坞"看不见却算在场" ——
    // 展开态不回收、Ctrl+J 照按，回到工作台时坞自己弹开。
    // 判定与渲染合并成一份：坞在 ⟺ `dockVisible`。
    onCanvasPage.value &&
    view.value === 'workbench' &&
    canShowDock({
      desktop: isDesktop,
      view: view.value,
      floats: detached.value.size,
      settingsOpen: settingsOpen.value,
      templatesOpen: templatesOpen.value,
      paletteOpen: paletteOpen.value,
      onboardingOpen: !!onboarding.visible.value,
    }),
)
// 坞被撤掉（切编辑/开设置/有浮窗）就收回展开态：回来时"自己弹开"是没有道理的
watch(dockVisible, (v) => {
  if (!v) dockExpanded.value = false
})
/**
 * 底部玻璃 Dock（视觉刀 2·二，效果⑤）的出场：
 * 宽屏 —— 与对话脊柱 / 工作台底栏互斥（它浮在底部正中，composer 与
 * `[data-chat-bar]` 都在那儿，E2E 真点底栏中心，碰不得）；占位页与编辑态它才是底部导航。
 * ≤767 —— 侧栏已藏，Dock 兼任导航（顶栏分段器没有「对话」，不补这格窄屏就回不了对话），
 * CSS 同时把它上移 74px 避开底栏。
 */
const isNarrow = computed(() => windowW.value <= 767)
const dockShown = computed(
  () => isNarrow.value || (!onCanvasPage.value || (activePage.value === 'workbench' && !dockVisible.value)),
)
/**
 * 「全部目的地」抽屉（视觉刀 2·二）：窄屏 Dock 第 5 枚开它（reviewer I-5 ——
 * 此前 ≤767 时侧栏藏起、Dock 只有 4 枚，十三个目的地里有八个根本够不着）。
 *
 * Esc 级联里排在编辑器自退之前（`keyboard.ts` 的 `moreOpen` 层）：它是覆盖层，
 * 不该让 Esc 先去取消编辑事务。
 */
const moreOpen = ref(false)
/** C10：全屏遮罩（含「全部目的地」抽屉与窄屏产物浮层）打开时暂停队列自动执行 */
const overlayOpen = computed(
  () =>
    settingsOpen.value ||
    templatesOpen.value ||
    paletteOpen.value ||
    art.value.narrow &&
    artOverlayOpen.value ||
    moreOpen.value ||
    !!onboarding.visible.value,
)
provide('overlayOpen', overlayOpen)
/**
 * B2a / B2b：台前运行宿主（App 级）。turns / `ai_chat` 流 / agentTurn 循环 / 任务账本胶水 /
 * 工具清单与执行委托 / 队列调度都在这里，ChatDock 只做呈现与用户点击。
 * B2a 完成了所有权搬迁（行为零变化）；B2b 起页面隐藏不再取消在飞轮：坞卸载只调
 * `detachDock()` 暂停「开始下一条」，显式切会话 / 新对话 / App 退出才收口。
 */
const agentForeground = createAgentForeground({
  sessions: aiSessions,
  tasks,
  taskQueue,
  overlayOpen,
  // F-41：与设置页共用同一份权威 ref（Rust 写路径落盘）
  providers: () => {
    void aiSettingsVersion.value
    return aiSettings.providers.value
  },
  // F-20：与 provider 同一份文档的顶层开关
  autoCorrect: () => {
    void aiSettingsVersion.value
    return aiSettings.autoCorrect.value
  },
  // F-34：顶层全局 / 月度 / 单任务预算与 provider 同一份文档
  budgetConfig: () => {
    void aiSettingsVersion.value
    return aiSettings.budget.value
  },
  // F-34：历史落盘 usage 聚合（全局 / since 起累计）；Rust 侧只读历史目录
  usageStats: async (since) => invoke<GlobalUsageStats>('ai_usage_stats', { since }),
  memoryEntries: memory.entries,
  excerptOf: (c) =>
    excerptWithSkills(
      skills.skills.value,
      excerptWithDocs(knowledge.docs.value, (x) => excerptFor(x, cardDataApi.state)),
    )(c),
  actionExec,
  mcp,
  mcpExec: mcpExecution,
  taskResume,
})
provide('agentForeground', agentForeground)
/**
 * 调度统一第 2 小步：**后台 agent 宿主** —— 同一个 createAgentForeground 工厂、独立的
 * turns / run / busy / providerId / 会话，共用 App 的 tasks / actionExec / mcp。
 * taskQueue 为 null（后台队列由 createScheduledRunner 串行管，不混前台队列）。
 * 工具已启用（provider 原样）；**后台写工具的审批在任务页展示**（App provide 的
 * scheduledApprovals → 任务页「后台运行等你同意」），用户点了 allow / deny 才 resolve。
 */
const scheduledSessions = createAiSessions()
const scheduledHost = createAgentForeground({
  sessions: scheduledSessions,
  tasks,
  taskQueue: null,
  overlayOpen: null,
  providers: () => {
    void aiSettingsVersion.value
    return aiSettings.providers.value
  },
  autoCorrect: () => {
    void aiSettingsVersion.value
    return aiSettings.autoCorrect.value
  },
  budgetConfig: () => {
    void aiSettingsVersion.value
    return aiSettings.budget.value
  },
  usageStats: async (since) => invoke<GlobalUsageStats>('ai_usage_stats', { since }),
  memoryEntries: memory.entries,
  excerptOf: (c) =>
    excerptWithSkills(
      skills.skills.value,
      excerptWithDocs(knowledge.docs.value, (x) => excerptFor(x, cardDataApi.state)),
    )(c),
  actionExec,
  mcp,
  mcpExec: mcpExecution,
  taskResume: null,
})
/** 前后台并发策略（2026-12-21）：后台 job 起跑前先等前台空闲（前台优先；不抢占在跑的后台） */
const foregroundIdle = (): Promise<void> =>
  new Promise((resolve) => {
    if (!agentForeground.busy.value) return resolve()
    const stop = watch(agentForeground.busy, (busy) => {
      if (!busy) {
        stop()
        resolve()
      }
    })
  })
const scheduledRunner = createScheduledRunner(scheduledHost, { waitUntilIdle: foregroundIdle })
scheduledRun = (prompt, providerId) => scheduledRunner.run(prompt, providerId)
/** 后台写工具不再自动拒绝：任务页列出 `step === 'pending'` 的后台工具，用户点了才走。 */
const scheduledApprovals = computed(() => pendingScheduledApprovals(scheduledHost.turns.value))
provide('scheduledApprovals', {
  list: scheduledApprovals,
  resolve: (id: string, ok: boolean) => scheduledHost.resolveApproval(id, ok),
})
// 后台审批没人点 → 5 分钟后按拒绝收尾（否则后台队列会永远挂着）
startScheduledApprovalTimeout(scheduledHost)
/**
 * 审批角标：前台对话里的挂起 + 后台（定时 / 工作流）的挂起 —— 两者都算「有工具等你点头」；
 * 后台的待审批在任务页「后台运行等你同意」里处理。
 */
const approvalBadgeCount = computed(
  () => agentForeground.run.approvalCount.value + scheduledApprovals.value.length,
)
/**
 * B2b：任务页「查看会话」只需要知道「这是不是正在跑的同一条」，不需要整个宿主 API
 * （宿主控件面仍只给 ChatDock）。给一个只读窄口，避免 TaskPanel 拿到 runTurn/审批面。
 */
provide('agentLiveConversation', {
  current: () => agentForeground.currentConversationId(),
})

/** 收紧/紧凑要读真实渲染出来的卡片高度，编辑器里没有那张 .grid，所以只能在工作台用 */
const onlyWorkbench = '回「工作台」可用：这一步要按真实渲染的卡片高度测量'

/** 全局键盘：Esc 七层级联 / Ctrl+K / Ctrl+Z（装配见 `useGlobalKeys.ts`，拆分 ② 抽出）。
 *  本地原来那份 `isEditable` 与 `keyboard.ts` 的 `isEditableTarget` 是同一份逻辑写两遍，
 *  随之删除（分步 ④ 提前完成）。 */
const onGlobalKey = useGlobalKeys({
  paletteOpen,
  cancelAskOpen,
  editorEscape: () => editorRef.value?.escapePressed() ?? false,
  view,
  arrangeOpen,
  floatOpen,
  templatesOpen,
  settingsOpen,
  dockExpanded,
  dockVisible,
  moreOpen,
  // 关「放弃这次编辑」确认框走宿主动作：连带作废待续导航（reviewer I-1）
  dismissCancelAsk: onDismissCancelAsk,
  cancelEdit,
  closeTemplates,
  undo: undoLatest,
  redo: redoLatest,
})
</script>

<template>
  <div class="app">
    <TitleBar v-if="isDesktop" />
    <div class="shell">
    <AppSidebar
      :page="activePage"
      :folded="sidebarCollapsed"
      :fold-toggleable="sidebarFoldToggleable"
      :task-badge="approvalBadgeCount"
      @select="onSelectPage"
      @toggle-fold="onToggleSidebarFold"
    />
    <SessionRail v-show="railVisible && onCanvasPage" :view="view" @select-view="onSelectView" />
    <div class="content">
    <AppToolbar
      :view="view"
      :container-w="gridW"
      :cols="cols"
      :mode="mode"
      :edit-dirty="editDirty"
      :edit-change-count="editChangeCount"
      :can-undo-any="canUndoAny"
      :can-redo-any="canRedoAny"
      :arrange-open="arrangeOpen"
      :float-open="floatOpen"
      :floats="floats"
      :has-rows="!!store.doc.value.rows?.length"
      :only-workbench="onlyWorkbench"
      :artifact-open="artOpen"
      :can-edit="onCanvasPage"
      @select-view="onSelectView"
      @enter-edit="onEnterEdit"
      @cancel-edit="onLeaveEditToWorkbench"
      @save-edit="saveEdit"
      @undo="undoLatest"
      @redo="redoLatest"
      @arrange="onArrange"
      @update:arrange-open="arrangeOpen = $event"
      @toggle-floats="floatOpen = !floatOpen"
      @focus="focusFloatRow"
      @unfloat="(id: string) => void unfloatCard(id)"
      @unfloat-all="unfloatAll"
      @arrange-floats="arrangeFloatsByLayout"
      @open-templates="templatesOpen = true"
      @open-settings="settingsOpen = true"
      @toggle-artifact="toggleArtifact"
    />

    <main ref="stageEl" class="stage">
      <template v-if="onCanvasPage">
      <NoticeStrip
        :storage-error="storage.error.value"
        :migration-notes="migrationNotes"
        :reminder-notes="reminderNotes"
        :history-corrupt="aiSessions.corrupt.value"
        :history-busy="aiSessions.historyBusy.value"
        :history-notice="aiSessions.historyNotice.value"
        @dismiss-migration="migrationNotes = []"
        @dismiss-reminder="reminderNotes = []"
        @export-backup="backup.exportBackup()"
        @restore-history="(name: string) => void aiSessions.restoreCorrupt(name)"
        @export-history="(name: string) => void aiSessions.exportCorrupt(name)"
        @dismiss-history="aiSessions.historyNotice.value = null"
      />
      <!--
        对话主轴（F-15 P0）：chat 态是**两栏** —— 左边对话占满剩余宽度，右边是产物面板。
        桌面有 AI 后端（Tauri IPC）⇒ 全高坞当对话列；web 没有后端 ⇒ **诚实占位**
        （说明 AI 为什么只在桌面 + 出路在哪），而不是一个发不出消息的假输入框。
        产物面板两边都有：它只是版面的一个视图，不依赖任何 IPC。
      -->
      <div v-if="view === 'chat'" ref="artRowEl" class="chat-mode" data-chat-mode>
        <div class="chat-col">
          <ChatDock v-if="isDesktop" :expanded="true" full @update:expanded="() => {}" />
          <section v-else class="chat-web-note" data-chat-web-note>
            <h2>AI 对话在桌面版里</h2>
            <p>
              AI 的请求由桌面壳直接发给模型服务（不经过任何第三方服务器，你的密钥也不出本机）——
              网页版没有这条通道，所以这里不摆一个发不出消息的输入框。
            </p>
            <p>画布、卡片、本地数据这些都不受影响，随时切回「工作台」继续用。</p>
          </section>
        </div>
        <ArtifactPanel
          v-if="artOpen"
          :width="art.width"
          :overlay="art.overlay"
          :view="artState.view"
          :hidden="detached"
          :can-detach="floatingSupported()"
          @resize="resizeArtifact"
          @update:view="setArtifactView"
          @collapse="toggleArtifact"
          @detach="detachCard"
        />
      </div>
      <template v-else-if="view === 'workbench'">
        <p v-if="projection.collapsed.length" class="collapsed muted">
          当前宽度放不下：{{ projection.collapsed.map((c) => c.id).join('、') }}
        </p>
        <GridLayout
          :rects="projection.rects"
          :cols="cols"
          :row-px="rowPx"
          :gap="gap"
          :can-detach="floatingSupported()"
          :flash="flashCard"
          @detach="detachCard"
        />
        <p v-if="!projection.rects.length" class="empty muted">版面是空的，去「布局编辑」拖几张卡进来。</p>
      </template>

      <CanvasEditor
        v-else-if="mode === 'canvas'"
        ref="editorRef"
        :row-px="rowPx"
        @selection-change="(ids: string[]) => (selection = new Set(ids))"
        @focus-change="(id: string | null) => (focusedCard = id)"
      >
        <template #default="{ item }">
          <!--
            `module-id` 是模块 id、`instance-id` 是实例 id（第二张起是 `模块:2`）——
            与 GridLayout（工作台）同一条纪律（见 `src/vue/components/GridLayout.vue`
            同款注释）。2026-11-05 修：这条编辑态渲染路径此前只传 module-id，
            多开的第二张卡在布局编辑态一律按"第一实例"读内容 —— 界面看着就是
            "编辑态里两张速记显示同一份"。F-01 阶段 2 八个字段全按实例分了才暴露它。
          -->
          <component
            :is="CARD_COMPONENTS[E.moduleIdOf(item)]"
            :variant="item.variant"
            :module-id="E.moduleIdOf(item)"
            :instance-id="item.id"
            :chromeless="true"
          />
        </template>
      </CanvasEditor>
      <StackEditor v-else />
      </template>
      <PlaceholderPage v-else-if="isPlaceholderPage(activePage)" :page="activePage" />
      <component :is="REAL_PAGE_COMPONENTS[activePage]" v-else-if="isRealPage(activePage)" />
    </main>

    <!--
      工作台态的底部坞：**必须在 .content 里**（内容列的最后一层）。外壳 `.shell` 被 E1
      改成左栏 + 内容列的行向布局后，坞若留在 shell 直下就会被 flex 当成右侧第三列
      （实测偷走 270px 舞台宽、1440 视口列数掉档）—— 这次是被窄窗用例当场抓出来的。
    -->
    <ChatDock v-if="dockVisible" :expanded="dockExpanded" @update:expanded="dockExpanded = $event" />
    </div>
    </div>
    <AppDock
      v-if="dockShown"
      :page="activePage"
      :task-badge="isNarrow ? approvalBadgeCount : 0"
      @select="onSelectPage"
      @more="moreOpen = true"
    />

    <!-- 全目的地抽屉（窄屏的唯一出路）：选中走 App 的统一入口，与侧栏/Dock 同一条路 -->
    <PageSheet v-if="moreOpen" :page="activePage" @select="onSelectPage" @close="moreOpen = false" />

    <CancelEditDialog
      :open="cancelAskOpen"
      :change-count="editChangeCount"
      @dismiss="onDismissCancelAsk"
      @confirm="onConfirmCancelEdit"
    />

    <CommandPalette v-if="paletteOpen" :ctx="cmdCtx" @close="paletteOpen = false" @go-card="goCard" />

    <TemplatePicker v-if="templatesOpen" @close="closeTemplates" @edit="pickAndEdit" />

    <OnboardingWizard v-if="onboarding.visible.value" />

    <SettingsPanel
      v-if="settingsOpen"
      :initial-group="settingsInitialGroup"
      @close="closeSettings"
      @open-templates="openTemplatesFromSettings"
    />
  </div>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.shell {
  display: flex;
  flex-direction: row;
  flex: 1;
  min-height: 0;
  gap: var(--space-4);
}
/* 改天换地 PR-D：左栏（SessionRail）+ 右侧内容列。原来的 shell 内边距搬到这里 ——
   栏是全高的，内容列才需要与视口保持距离 */
.content {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  padding: var(--space-4);
  gap: var(--space-4);
}
/* 对话主轴（F-15 P0）：两栏 —— 对话占满剩余宽度 + 右栏产物。
   `position: relative` 是窄屏浮层形态的落点（ArtifactPanel 靠它 absolute 到底部） */
.chat-mode {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: row;
  gap: var(--space-4);
}
.chat-col {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
/* 坞当对话列时要撑满（收起态那条 46px 老规则不能压着它）。
   面板本身的高度由 ChatDock 自己的 `.dock[data-full='1'] .panel` 给 ——
   这里再写一条 `.panel` 是死规则（scoped 属性加不到子组件的后代上），E1 时就没生效过。 */
.chat-col .dock {
  flex: 1;
  min-height: 0;
  height: auto !important;
}
.chat-web-note {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: flex-start;
  gap: var(--space-3);
  max-width: 560px;
  margin: 0 auto;
  padding: var(--space-5);
}
.chat-web-note h2 {
  margin: 0;
  font-size: 18px;
}
.chat-web-note p {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-2);
}
.stage {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  /* 固定行高模型：版面超出视口时由这里承接滚动，不再拉伸行去填满屏幕 */
  overflow-y: auto;
  padding-right: var(--space-1);
}
.collapsed {
  margin: 0 0 var(--space-2);
  font-size: 12px;
}
.empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  margin: 0;
}
</style>
