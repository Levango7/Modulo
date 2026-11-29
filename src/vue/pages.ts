/**
 * 全局导航的目的地（视觉刀 2·二，2026-11-28）。
 *
 * 九项一级 IA（任务 / 工作台 / 定时 / Agent / 插件·技能·MCP / 功能 / 知识库 /
 * 远程 / 对话）+ 侧栏底部三件（用户 / 设置 / 通知）+「功能」手风琴里两个二级
 * （文档生成 / 会议速记）。其中：
 *
 * - `chat` / `workbench` 是**真目的地**：写穿到既有 `view`（复用 onSelectView），
 *   会话栏与顶栏分段器照旧工作，零新增切换路径。
 * - `settings` 不占页：它开既有 SettingsPanel（七组设置一不动）。
 * - `knowledge` 是**真实页面**：有自己的宿主组件（KnowledgePage），
 *   既不占画布，也不是占位页。
 * - 其余是**诚实占位页**：真实内容待迁移，占位页顶部第一句就如实说
 *   「这一页还在建设中」，数据口径写在页面上（PLACEHOLDER_NOTE），
 *   不摆假列表假状态；远程页更进一步，如实标「未立项」。
 *
 * 文案纪律（reviewer M-4）：**页面上不出现内部代号**（如「刀 2b」）——
 * 用户看得见的句子只讲产品现状，不讲我们的施工批次名。
 */
export type PageId =
  | 'chat'
  | 'workbench'
  | 'tasks'
  | 'cron'
  | 'agent'
  | 'plugins'
  | 'docs'
  | 'minutes'
  | 'knowledge'
  | 'remote'
  | 'user'
  | 'notify'
  | 'settings'

/** 真目的地：写穿到既有 `view`，其余皆占位 */
export function isCanvasPage(p: PageId): p is 'chat' | 'workbench' {
  return p === 'chat' || p === 'workbench'
}

/**
 * 真实页面（自己的宿主组件）：**既不占画布，也不是占位页**。
 * 逐页把「诚实占位」换成真页面；每迁进一页从这里加一个 id，
 * 并在 App.vue 给它一个宿主分支。
 */
export type RealPageId = 'knowledge'

/**
 * 真实页 id 的**运行时常量形态**（`RealPageId` 是类型，编译期就擦掉了）。
 *
 * 为什么多这一张表（reviewer Important 2，2026-11-29）：`RealPageId` 与
 * `isRealPage` 各写一份时，新增一个真实页只改其中一处 ⇒ 那一页在运行时落进
 * 「谁都不收」的黑洞（页面白屏、类型检查全绿）。现在三处锁死：
 * - `satisfies Record<RealPageId, true>`：`RealPageId` 里每个 id 都**必须**在表里
 *   （漏写即编译错；多写一个不在类型里的 id 也编译错）；
 * - `isRealPage` 直接读这张表（守卫与表不可能脱钩）；
 * - App.vue 的 `Record<RealPageId, Component>` 要求每个 id 都有宿主组件
 *   （组件侧由类型检查兜住，见 `REAL_PAGE_COMPONENTS`）。
 */
export const REAL_PAGE_FLAGS = { knowledge: true } as const satisfies Record<RealPageId, true>

/** 真实页的 id 清单（`Object.keys` 保序） */
export const REAL_PAGE_IDS = Object.keys(REAL_PAGE_FLAGS) as RealPageId[]

/** 占位页 id 集合（真目的地 / 真实页面 / 设置面板不进 PlaceholderPage） */
export type PlaceholderPageId = Exclude<PageId, 'chat' | 'workbench' | 'settings' | RealPageId>

/** 类型守卫：占位页（模板里用它把 `activePage` 收窄成 PlaceholderPageId，替掉强转） */
export function isPlaceholderPage(p: PageId): p is PlaceholderPageId {
  return !isCanvasPage(p) && p !== 'settings' && !isRealPage(p)
}

/** 类型守卫：真实页面（不是占位页，也不是画布页）—— 判据就是上面那张 id 表 */
export function isRealPage(p: PageId): p is RealPageId {
  return Object.hasOwn(REAL_PAGE_FLAGS, p)
}

export const PAGE_LABEL: Record<PageId, string> = {
  chat: '对话',
  workbench: '工作台',
  tasks: '任务',
  cron: '定时',
  agent: 'Agent',
  plugins: '插件·技能·MCP',
  docs: '文档生成',
  minutes: '会议速记',
  knowledge: '知识库',
  remote: '远程',
  user: '用户',
  notify: '通知',
  settings: '设置',
}

/** 占位页的数据口径说明（每条都写清「真东西现在住在哪」与「为什么这里没有」） */
export const PLACEHOLDER_NOTE: Partial<Record<PageId, string>> = {
  tasks: '任务数据现住「今日待办」卡与本地待办源；任务列表页待迁移，这里不摆假任务。',
  cron: '定时的真实能力在引擎 cron 与 AI 设置（有单测、有运行时）；页面待迁移，不虚构运行记录。',
  agent: 'Agent 编排页的形态还没定；本会话的 agent 体系还在建，不摆假 agent 列表。',
  plugins: 'MCP 服务配置真实存在（mcp.ts 与设置面板的 MCP 组）；页面待迁移，不摆假插件卡。',
  docs: '文档生成的真实链路是织布机（设置面板里的 LoomSection 与 MCP 工具）；页面待迁移。',
  minutes: '会议速记数据在 meetings.ts；纪要列表页待迁移，不虚构会议。',
  remote: '设备清单与连接状态都还没有数据源；在真的接上远程能力之前，这一页保持空白。',
  user: '本地模式：没有账号体系，数据都在这台机器上；用户页的形态还没定。',
  notify: '通知没有历史数据源（提醒走系统通知与卡内提醒）；占位，不虚构通知列表。',
}
