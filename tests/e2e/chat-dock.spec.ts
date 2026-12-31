/**
 * F-12 二期「底部 AI 对话坞」的 E2E（设计稿 `docs/design/F-12-AI-WIRING.md` §11）。
 *
 * 这一层测的是**只有组件能证**的：坞按条件出场/消失、Ctrl+J 与 Esc 的开合、
 * 流式增量真的拼成一句话、`@` 候选与 chip、停止真的发了 `ai_chat_cancel`、
 * 历史读/删走的是真命令。纯判定（归并/触发词/预算/时间格式）在
 * `tests/vue/aiChat.test.ts`，这里不重复。
 *
 * 桩的形状照 Rust：`ai_chat` 经 Channel 按 index 推 `AiEvent` 事件
 * （`{t:'text'|'toolStart'|'toolEnd'|'round'|'done'|'error'}`，与 `ai/events.rs` 逐字对应），
 * **只写新形状**；旧 `{delta, done, error}` 的读取兼容在前端 `normalizeEvent` 里，由单测钉着。
 * 历史落在 `modulo.__stubai.hist`（与配置文档、密钥都分开存）。
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import puppeteer from 'puppeteer-core'
import type { Browser, ElementHandle, Page } from 'puppeteer-core'
import { allowPendingTools, chromePath, enterWorkbench, gotoWorkbench } from './chrome'
import { TOOL_ENTRIES } from '../../src/vue/toolRegistry'

const EXE = chromePath()
const skip = !EXE

let url = 'http://localhost:1430'
beforeAll(() => {
  url = process.env.MODULO_URL ?? url
})
const STUB_SOURCE = readFileSync(resolve(__dirname, 'tauri-stub.js'), 'utf8')

/** 版面：一张待办 + 一张便签 —— 非空（不进首启向导），且两张都带可引用的字 */
const DOC = {
  schemaVersion: 1,
  cols: 12,
  items: [
    { id: 'todo', variant: 'list', x: 0, y: 0, w: 4, h: 3 },
    { id: 'sticky', variant: 'note', x: 4, y: 0, w: 4, h: 3 },
  ],
}
const CARD = {
  todos: [{ id: 't1', text: '交周报', done: false }],
  sticky: '周五前把周报发给老板',
}
/** 超过摘录上限（200 字）的便签正文 —— v1.5「读全卡」用例要能看出"整篇都读回来了" */
const LONG_STICKY = `${'这是一段很长的速记，用来验证读全卡不截断。'.repeat(20)}（全文完）`
/**
 * `twins: true` 时额外摆**两张倒数日 + 两张记账 + 两张习惯卡**（各含一个第二实例）：引用块要报的是
 * 被选中的那一张自己的内容。两个实例的字段都取得出，测试才分得开"读对了那张"与"回落成第一张"。
 */
const TWIN_ITEMS = [
  { id: 'countdown', module: 'countdown', variant: 'days', x: 0, y: 3, w: 4, h: 2 },
  { id: 'countdown:2', module: 'countdown', variant: 'days', x: 4, y: 3, w: 4, h: 2 },
  { id: 'ledger', module: 'ledger', variant: 'panel', x: 0, y: 5, w: 4, h: 4 },
  { id: 'ledger:2', module: 'ledger', variant: 'panel', x: 4, y: 5, w: 4, h: 4 },
  { id: 'habit', module: 'habit', variant: 'week', x: 0, y: 9, w: 4, h: 3 },
  { id: 'habit:2', module: 'habit', variant: 'week', x: 4, y: 9, w: 4, h: 3 },
]
const TWIN_CARD = {
  countdown: { label: '发版', date: '2026-11-01' },
  ledger: { symbol: '¥', entries: [{ id: 'l1', date: '2026-10-28', cents: 1250, category: '餐饮', note: '团建餐' }] },
  habit: { name: '跑步', days: ['2026-10-27', '2026-10-28'] },
  byInstance: {
    'countdown:2': { countdown: { label: '体检', date: '2026-12-20' } },
    'ledger:2': { ledger: [{ id: 'l2', date: '2026-10-29', cents: 3900, category: '医疗', note: '体检挂号' }] },
    'habit:2': { habit: { name: '冥想', days: ['2026-11-01', '2026-11-02', '2026-11-03'] } },
  },
}
const AI = {
  providers: [{ id: 'p1', kind: 'openai-compatible', baseUrl: 'https://api.example.com/v1', model: 'gpt-4o-mini' }],
}

let browser: Browser
beforeAll(async () => {
  if (skip) return
  browser = await puppeteer.launch({
    executablePath: EXE!,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
    userDataDir: `F:/tmp/pptr-profile-${Date.now()}`,
  })
})
afterAll(async () => {
  await browser?.close()
})

interface Seed {
  ai?: boolean
  /** P1b：把预置 provider 的 `supportsTools` 显式打开（缺省 = 老文档形态，盘上没这个键） */
  aiTools?: boolean
  history?: unknown[]
  hang?: boolean
  reply?: string
  /** 回复序列（v1.2）：按 ai_chat 调用次数依次取 —— agent 循环要两轮回复（先提议、收到工具结果后收尾） */
  replies?: string[]
  /**
   * 结构化工具事件（F-15 P1a）：`[{ round, tools: [{ id, name, ok, result?, error? }] }]`，
   * 桩按轮次逐条推 `round` → `toolStart` → `toolEnd`。用于「工具时间线可见」那条用例。
   */
  tools?: unknown[]
  /** 版面上再加两张倒数日 + 两张记账（见 `TWIN_ITEMS`） */
  twins?: boolean
  /** 把便签换成一段超过摘录上限的长文（v1.5 读全卡用例） */
  longSticky?: boolean
  /** `false` = 网页形态：**不装 stub**（不摆 Tauri 内核 ⇒ isDesktop=false），E1 的
   *  web 占位用例靠它拿到真 web 环境 */
  desktop?: boolean
  /** 宽屏（1760）：会话栏常驻的档位（容器宽口径：`clientW ≥ 1712` 时栏常驻）。
   *  PR-F1 的「资料」节只在栏里，窄窗看不见它。
   *
   *  为什么是 1760 而不是 1720（reviewer M-2）：门槛 1712 量的是**容器宽**
   *  （`documentElement.clientWidth`，不含竖滚动条），1720 视口一旦碰上竖滚动条
   *  余量就只剩个位数 —— 抬到 1760，留出实打实的余量，别让用例踩在门槛线上。 */
  wide?: boolean
  /** 预置定时任务（PR-F2）：原样写进 `modulo.__stubdoc.modulo.cron.v1`（tasks + runs） */
  cron?: { tasks: unknown[]; runs?: unknown[] }
  /**
   * 预置定时任务（**网页形态**）：原样写进**裸键** `modulo.cron.v1`。
   *
   * 为什么必须另开一个键、不能复用 `cron`：桌面壳走 Tauri IPC（`read_doc`/`write_doc`），
   * 桩把它落到 `modulo.__stubdoc.<key>`；网页版没有 Tauri，走 `browserStorage()`，
   * 键就是裸的 `modulo.cron.v1`。拿 `cron` 的种子喂网页版 ⇒ 应用**读不到**，
   * "网页版不摆任务列表"那条断言会假绿（因为压根就没有任务）。
   */
  cronWeb?: { tasks: unknown[]; runs?: unknown[] }
  /** 预置工作流（PR-F3）：原样写进 `modulo.__stubdoc.modulo.workflow.v1`（flows + runs） */
  workflow?: { flows: unknown[]; runs?: unknown[] }
  /** 预置资料（知识库，PR-F1）：写进 `modulo.__stubdoc.modulo.knowledge.v1`（v1.7 找东西用例） */
  docs?: { id: string; name: string; text: string }[]
  /** F-32：给预置 provider 加单会话 token 上限（测试用；缺省不写，旧形状不变） */
  tokenBudget?: number
  /** F-34：顶层全局 / 月度 / 单任务 token 预算（写进 AI 文档顶层；缺省不写） */
  budget?: {
    globalTokenBudget?: number
    monthlyTokenBudget?: number
    taskTokenBudget?: number
  }
  /** F-34：给预置 provider 加单价配置（缺省不写） */
  price?: { currency?: 'CNY' | 'USD'; inputPricePerM?: number; outputPricePerM?: number }
  /** 预置技能（PR-F3）：写进 `modulo.__stubdoc.modulo.skills.v1`（v1.7 找东西用例） */
  skills?: { id: string; name: string; text: string }[]
  /**
   * 工具执行闭环（F4c-1）：第 1 次 `ai_chat` 只发 `toolStart`（**不发 `toolEnd`**）
   * 再以 `done{reason:'tool'}` 收尾；第 2 次走普通回复。真实形状就是这样 ——
   * 已提供的工具 Rust 不代跑，`ToolEnd` 要前端真跑完补。
   */
  toolLoop?: { id: string; name: string; args?: Record<string, unknown> }[]
  /**
   * 多轮工具循环（F4c-1 轮次上限）：第 n 条 = 第 n 次 `ai_chat` 推的工具循环；
   * 给超过上限的条数，用来证明"停"是前端拦下的，不是桩自己用完。
   */
  toolLoopRounds?: { id: string; name: string; args?: Record<string, unknown> }[][]
  /** 先同步推完 done，再挂住 ai_chat 的返回 Promise，覆盖流事件早于 IPC 响应 */
  chatDoneBeforeResolve?: boolean
}

/** 开一张桌面形态的页面。`ai: false` = 没配任何模型服务（空态那条路） */
async function open(seed: Seed = {}, errs?: string[]): Promise<Page> {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  if (errs) page.on('pageerror', (e: unknown) => errs.push(String((e as Error).message).slice(0, 160)))
  await page.setViewport({ width: seed.wide ? 1760 : 1440, height: 900, deviceScaleFactor: 1 })
  const doc = seed.twins ? { ...DOC, items: [...DOC.items, ...TWIN_ITEMS] } : DOC
  const baseCard = seed.twins ? { ...CARD, ...TWIN_CARD } : CARD
  const card = seed.longSticky ? { ...baseCard, sticky: LONG_STICKY } : baseCard
  const desktop = seed.desktop !== false
  await page.evaluateOnNewDocument(
    (src: string, docJson: string, cardJson: string, aiJson: string | null, histJson: string | null, hang: boolean, reply: string | null, cronJson: string | null, cronWebJson: string | null, installStub: boolean, workflowJson: string | null, repliesJson: string | null, docsJson: string | null, skillsJson: string | null, toolsJson: string | null, toolLoopJson: string | null, toolLoopRoundsJson: string | null, chatDoneBeforeResolve: boolean) => {
      if (installStub) new Function(src)()
      localStorage.setItem('modulo.layout.v1', docJson)
      localStorage.setItem('modulo.__stubdoc.modulo.carddata.v1', cardJson)
      if (aiJson) localStorage.setItem('modulo.__stubdoc.ai-settings.v1', aiJson)
      // 历史与配置分开存：测试要能断言"历史真的落盘了"，不能与配置混在一格里
      if (histJson) localStorage.setItem('modulo.__stubai.hist', histJson)
      if (hang) (window as unknown as { __STUB_AI_HANG__: boolean }).__STUB_AI_HANG__ = true
      if (reply) (window as unknown as { __STUB_AI_REPLY__: string }).__STUB_AI_REPLY__ = reply
      // 定时任务（PR-F2）：与卡片数据同一条 stub 存储通道（modulo.__stubdoc.<key>）。
      // **守卫必须加**：evaluateOnNewDocument 每次导航都跑，不设防的话 reload 会在
      // 应用落盘之前用种子覆盖刚写下的状态（F-01 阶段 2 那笔踩过同一条）
      if (cronJson && localStorage.getItem('modulo.__stubdoc.modulo.cron.v1') === null) {
        localStorage.setItem('modulo.__stubdoc.modulo.cron.v1', cronJson)
      }
      // 定时任务（**网页形态**）：裸键 `modulo.cron.v1`（网页版没有 Tauri 通道，走 browserStorage）
      // 守卫同款：evaluateOnNewDocument 每次导航都跑，不设防的话 reload 会覆盖刚落盘的状态
      if (cronWebJson && localStorage.getItem('modulo.cron.v1') === null) {
        localStorage.setItem('modulo.cron.v1', cronWebJson)
      }
      // 工作流（PR-F3）：同一条通道、同一条守卫（同上：reload 会重跑这段）
      if (workflowJson && localStorage.getItem('modulo.__stubdoc.modulo.workflow.v1') === null) {
        localStorage.setItem('modulo.__stubdoc.modulo.workflow.v1', workflowJson)
      }
      // 资料（PR-F1）/ 技能（PR-F3）：同一条通道、同一条守卫 —— v1.7「找我的东西」要搜它们
      if (docsJson && localStorage.getItem('modulo.__stubdoc.modulo.knowledge.v1') === null) {
        localStorage.setItem('modulo.__stubdoc.modulo.knowledge.v1', docsJson)
      }
      if (skillsJson && localStorage.getItem('modulo.__stubdoc.modulo.skills.v1') === null) {
        localStorage.setItem('modulo.__stubdoc.modulo.skills.v1', skillsJson)
      }
      // 回复序列（v1.2 agent 循环）：每次导航重置 —— 游标跟着页面走，不该跨导航累积
      if (repliesJson) (window as unknown as { __STUB_AI_REPLIES__: string[] }).__STUB_AI_REPLIES__ = JSON.parse(repliesJson)
      // 工具事件（P1a）：同样每次导航重置（它描述的是"这一次 ai_chat 会推什么"）
      if (toolsJson) (window as unknown as { __STUB_AI_TOOLS__: unknown[] }).__STUB_AI_TOOLS__ = JSON.parse(toolsJson)
      // 工具执行闭环（F4c-1）：同上，每次导航重置
      if (toolLoopJson) (window as unknown as { __STUB_AI_TOOL_LOOP__: unknown[] }).__STUB_AI_TOOL_LOOP__ = JSON.parse(toolLoopJson)
      // 多轮工具循环（F4c-1 轮次上限）：同上，每次导航重置
      if (toolLoopRoundsJson) (window as unknown as { __STUB_AI_TOOL_LOOP_ROUNDS__: unknown[] }).__STUB_AI_TOOL_LOOP_ROUNDS__ = JSON.parse(toolLoopRoundsJson)
      ;(window as unknown as { __STUB_AI_DONE_BEFORE_RESOLVE__: boolean }).__STUB_AI_DONE_BEFORE_RESOLVE__ = chatDoneBeforeResolve
    },
    STUB_SOURCE,
    JSON.stringify(doc),
    JSON.stringify(card),
    seed.ai === false
      ? null
      : JSON.stringify(
          {
            providers: AI.providers.map((p) => ({
              ...p,
              ...(seed.aiTools === true ? { supportsTools: true } : {}),
              ...(seed.tokenBudget !== undefined ? { tokenBudget: seed.tokenBudget } : {}),
              ...(seed.price !== undefined ? seed.price : {}),
            })),
            ...(seed.budget ?? {}),
          },
        ),
    seed.history ? JSON.stringify(seed.history) : null,
    seed.hang === true,
    seed.reply ?? null,
    seed.cron ? JSON.stringify({ schemaVersion: 1, tasks: seed.cron.tasks, runs: seed.cron.runs ?? [] }) : null,
    seed.cronWeb ? JSON.stringify({ schemaVersion: 1, tasks: seed.cronWeb.tasks, runs: seed.cronWeb.runs ?? [] }) : null,
    desktop,
    seed.workflow ? JSON.stringify({ schemaVersion: 1, flows: seed.workflow.flows, runs: seed.workflow.runs ?? [] }) : null,
    seed.replies ? JSON.stringify(seed.replies) : null,
    seed.docs ? JSON.stringify({ schemaVersion: 1, docs: seed.docs }) : null,
    seed.skills ? JSON.stringify({ schemaVersion: 1, skills: seed.skills }) : null,
    seed.tools ? JSON.stringify(seed.tools) : null,
    seed.toolLoop ? JSON.stringify(seed.toolLoop) : null,
    seed.toolLoopRounds ? JSON.stringify(seed.toolLoopRounds) : null,
    seed.chatDoneBeforeResolve === true,
  )
  await gotoWorkbench(page, url)
  // web 形态没有坞（AI 后端不在）⇒ 等左栏出现即可
  await page.waitForSelector(desktop ? '[data-chat-bar], [data-chat-panel]' : '[data-mode="chat"]', { timeout: 15000 })
  return page
}

const click = (page: Page, sel: string): Promise<void> =>
  page.evaluate((s: string) => {
    const el = document.querySelector(s) as HTMLElement | null
    if (!el) throw new Error('找不到 ' + s)
    el.click()
  }, sel)

const text = (page: Page, sel: string): Promise<string> =>
  page.evaluate((s: string) => (document.querySelector(s) as HTMLElement | null)?.innerText ?? '', sel)

const exists = (page: Page, sel: string): Promise<boolean> =>
  page.evaluate((s: string) => !!document.querySelector(s), sel)

const calls = (page: Page): Promise<{ cmd: string; args: Record<string, unknown> }[]> =>
  page.evaluate(() => (window as unknown as { __STUB_CALLS__?: { cmd: string; args: Record<string, unknown> }[] }).__STUB_CALLS__ ?? [])

/** 展开面板并等到输入框拿到焦点（焦点真在 textarea 上，Esc 才会被全局层看到） */
async function expand(page: Page): Promise<void> {
  if (!(await exists(page, '[data-chat-panel]'))) await click(page, '[data-chat-bar]')
  await page.waitForSelector('[data-chat-input]', { timeout: 10000 })
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-chat-input') === true, { timeout: 10000 })
}

/** 发一句：打字 + 回车（Enter 发送、Shift+Enter 换行的约定就在这一下里） */
async function ask(page: Page, q: string): Promise<void> {
  await page.type('[data-chat-input]', q)
  await page.keyboard.press('Enter')
}

/**
 * 进「知识库」页（资料住在那里，2026-11-29 从会话栏整段迁出）。
 *
 * 为什么要专门一跳：资料清单现在**只有一个 DOM 宿主**（知识库页），会话栏上那份
 * 已经迁走 —— 还在会话栏上等 `[data-doc]` 会一直等到超时。
 * 侧栏「知识库」是九项一级 IA 之一（`[data-page="knowledge"]`，唯一宿主），点得到。
 */
async function gotoKnowledge(page: Page): Promise<void> {
  await page.waitForSelector('[data-page="knowledge"]', { timeout: 15000 })
  await click(page, '[data-page="knowledge"]')
  await page.waitForSelector('[data-knowledge-page]', { timeout: 15000 })
}

/**
 * 进「定时」页（定时任务 2026-11-29 从会话栏整段迁出后的唯一宿主）。
 *
 * 为什么要专门一跳：定时任务现在**只有一个 DOM 宿主**（定时页），会话栏上那份已经迁走 ——
 * 还在会话栏上等 `[data-cron-task]` 会一直等到超时。
 * 侧栏「定时」是九项一级 IA 之一（`[data-page="cron"]`），点得到。
 */
async function gotoCron(page: Page): Promise<void> {
  await page.waitForSelector('[data-page="cron"]', { timeout: 15000 })
  await click(page, '[data-page="cron"]')
  await page.waitForSelector('[data-cron-page]', { timeout: 15000 })
}

/** C3：读任务账本（桌面 stub 的落地点）—— 状态机断言从这里看，比看 DOM 唯一 */
async function taskLedger(page: Page): Promise<{ id: string; status: string; runs: unknown[] }[]> {
  return page.evaluate(() => {
    const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? ''
    try {
      return (JSON.parse(raw).tasks ?? []) as { id: string; status: string; runs: unknown[] }[]
    } catch {
      return []
    }
  })
}

/** C3（2026-11-30）：任务真实页 —— 侧栏点进去，等宿主挂上 */
async function gotoTasks(page: Page): Promise<void> {
  await page.waitForSelector('[data-page="tasks"]', { timeout: 15000 })
  await click(page, '[data-page="tasks"]')
  await page.waitForSelector('[data-task-page]', { timeout: 15000 })
}

/** F-22：按产物标签点它那一行的「定位」按钮（同一条任务可能有多条产物） */
async function clickArtifactByLabel(page: Page, label: string): Promise<void> {
  const ok = await page.evaluate((needle) => {
    const rows = [...document.querySelectorAll('[data-task-artifacts] li')]
    const hit = rows.find((li) => (li.textContent ?? '').includes(needle))
    const btn = hit?.querySelector<HTMLButtonElement>('[data-artifact-open]')
    if (!btn) return false
    btn.click()
    return true
  }, label)
  expect(ok).toBe(true)
}

/** F-22：从任务账本里按标签取产物的真实目标 id（记忆 / 资料 / 技能 / 待办行） */
async function artifactTargetId(page: Page, label: string): Promise<string | null> {
  return page.evaluate((needle) => {
    const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
    try {
      const doc = JSON.parse(raw) as {
        tasks?: { artifacts?: { label?: string; target?: { id?: string } }[] }[]
      }
      const a = doc.tasks?.[0]?.artifacts?.find((x) => (x.label ?? '').includes(needle))
      return a?.target?.id ?? null
    } catch {
      return null
    }
  }, label)
}

describe.skipIf(skip)('F-12 二期：底部对话坞（桌面形态）', () => {
  it('默认收起成一条输入条；点开 → 面板；Esc 收起；Ctrl+J 开合', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    expect(await exists(page, '[data-chat-panel]'), '默认不展开').toBe(false)
    expect(await text(page, '[data-chat-bar]')).toContain('AI')

    await expand(page)
    expect(await exists(page, '[data-chat-bar]'), '展开后收起条让位给面板').toBe(false)

    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-chat-bar]', { timeout: 10000 })
    expect(await exists(page, '[data-chat-panel]'), 'Esc 收起').toBe(false)

    await page.keyboard.down('Control')
    await page.keyboard.press('j')
    await page.keyboard.up('Control')
    await page.waitForSelector('[data-chat-panel]', { timeout: 10000 })
    await page.keyboard.down('Control')
    await page.keyboard.press('j')
    await page.keyboard.up('Control')
    await page.waitForSelector('[data-chat-bar]', { timeout: 10000 })
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('没配模型服务：当场说清去哪配，**一条 ai_chat 都不发**', async () => {
    const errs: string[] = []
    const page = await open({ ai: false }, errs)
    await expand(page)
    await ask(page, '你好')
    await page.waitForFunction(() => !!document.querySelector('[data-chat-notice]'), { timeout: 10000 })
    expect(await text(page, '[data-chat-notice]')).toContain('设置 → 实验室')
    expect((await calls(page)).filter((c) => c.cmd === 'ai_chat'), '没配就不该发').toEqual([])
    // 入口能点：点了要真的打开设置（不是一句单纯的文字提示）
    await click(page, '[data-chat-goto-settings]')
    await page.waitForSelector('.panel', { timeout: 10000 })
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('P1b：supportsTools 缺省 ⇒ ai_chat **不带 tools 键**；开了 ⇒ 带上整张白名单', async () => {
    const errs: string[] = []
    // 老文档（provider 上没有这个键）：契约 §2.4 的降级形态 —— 词汇仍走 @@act 文字约定，
    // 请求里连 `tools` 这个键都不出现（不是空数组，"不出现"才能与"带了空清单"分开）
    const page = await open({}, errs)
    await expand(page)
    await ask(page, '你好')
    await page.waitForSelector('[data-role="assistant"][data-status="done"]', { timeout: 15000 })
    const off = (await calls(page)).filter((c) => c.cmd === 'ai_chat').at(-1)!
    expect(Object.prototype.hasOwnProperty.call(off.args, 'tools'), '缺省不该带 tools 键').toBe(false)

    // 开关打开的 provider：带 tools，且清单就是白名单那张表（全部内置工具名）
    const page2 = await open({ aiTools: true }, errs)
    await expand(page2)
    await ask(page2, '你好')
    await page2.waitForSelector('[data-role="assistant"][data-status="done"]', { timeout: 15000 })
    const on = (await calls(page2)).filter((c) => c.cmd === 'ai_chat').at(-1)!
    const tools = on.args.tools as { name: string; parameters: { type: string } }[]
    expect(tools.map((t) => t.name).sort()).toEqual(TOOL_ENTRIES.map((e) => e.wireName).sort())
    expect(tools.every((t) => t.parameters.type === 'object')).toBe(true)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('发送：两帧增量拼成完整回复；请求带上 provider 与消息；回答落进历史', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await expand(page)
    await ask(page, '帮我看看待办')

    await page.waitForSelector('[data-role="assistant"][data-status="done"]', { timeout: 15000 })
    // 两帧各半句，拼起来才是完整回复 —— 只保最后一帧的实现会在这里红
    expect(await text(page, '[data-role="assistant"]')).toBe('桩回复：收到。')

    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(sent).toHaveLength(1)
    const args = sent[0].args as { providerId: string; messages: { role: string; content: string }[] }
    expect(args.providerId).toBe('p1')
    expect(args.messages.at(-1)).toEqual({ role: 'user', content: '帮我看看待办' })

    // 历史由 Rust 单点落盘：桩里那份就是"盘上的"
    const hist = await page.evaluate(() =>
      (window as unknown as { __STUB_AI_HISTORY__: () => { title: string; messages: unknown[] }[] }).__STUB_AI_HISTORY__(),
    )
    expect(hist.length).toBe(1)
    expect(hist[0].title).toBe('帮我看看待办')

    // 历史面板已搬进左栏（PR-D）：发完之后栏里的清单应该出现这条
    await page.waitForSelector('[data-session]', { timeout: 10000 })
    expect(await text(page, '.rail')).toContain('帮我看看待办')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('F-55 ai_chat warning：回复照常完成，提示条显示历史写盘失败', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_WARNING__?: string }).__STUB_AI_WARNING__ = '这一轮回复已经显示，但没能写入对话历史：模拟磁盘满'
    })
    await expand(page)
    await ask(page, '你好')
    await page.waitForSelector('[data-role="assistant"][data-status="done"]', { timeout: 15000 })
    expect(await text(page, '[data-role="assistant"]')).toBe('桩回复：收到。')
    expect(await text(page, '[data-chat-notice]')).toContain('没能写入对话历史')
    expect(await page.$eval('[data-role="assistant"]', (el) => el.getAttribute('data-status'))).toBe('done')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('F-53 任务账本落盘走 Rust tasks_save（不再经 write_doc）', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await expand(page)
    await ask(page, '记下这条任务：整理周报')
    await page.waitForSelector('[data-role="assistant"][data-status="done"]', { timeout: 15000 })
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? ''
        try {
          return ((JSON.parse(raw) as { tasks?: unknown[] }).tasks ?? []).length === 1
        } catch {
          return false
        }
      },
      { timeout: 10000 },
    )
    const ledger = await taskLedger(page)
    expect(ledger[0]!.status).toBe('done')
    const all = await calls(page)
    const saves = all.filter((c) => c.cmd === 'tasks_save')
    expect(saves.length, '任务写盘应调用 tasks_save').toBeGreaterThan(0)
    expect((saves.at(-1)!.args.tasks as unknown[]).length).toBe(1)
    expect(
      all.some((c) => c.cmd === 'write_doc' && c.args.name === 'modulo.tasks.v1'),
      '任务账本不应回落 write_doc',
    ).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  /**
   * F-15 P1a 契约 §2.5：桩改新形状后仍绿，且**工具时间线可见**。
   * 这条测的是"两条路径并存不打架"：工具行来自 `toolStart`/`toolEnd` 事件，
   * 提议行来自正文里的 `@@act` —— 属性名分成 `data-tool-*` / `data-ai-act*`，
   * 所以同一屏上按各自的选择器数行，不会把两条路径加在一起。
   */
  it('工具时间线（P1a）：模型自己动手时逐行可见 —— 轮次分组、成功/失败状态、名字查不到照实说', async () => {
    const errs: string[] = []
    const page = await open(
      {
        reply: '办好了。',
        tools: [
          { round: 1, tools: [{ id: 'c1', name: 'todo_add', args: { text: '买牛奶' }, ok: true, result: '已加：买牛奶' }] },
          {
            round: 2,
            tools: [
              { id: 'c2', name: 'ledger_add', args: { cents: 1200 }, ok: false, error: '账本没开' },
              { id: 'c3', name: 'teleport', ok: false, error: '没有这个工具' },
            ],
          },
        ],
      },
      errs,
    )
    await expand(page)
    await ask(page, '记一笔午饭，再摆一条待办')

    await page.waitForSelector('[data-tool-steps]', { timeout: 15000 })
    // 收尾只认 done：气泡必须是 done（不是一直 streaming），工具行也必须结完
    await page.waitForSelector('[data-role="assistant"][data-status="done"]', { timeout: 15000 })
    expect(await text(page, '[data-role="assistant"]')).toContain('办好了。')

    expect(await text(page, '[data-tool-head]')).toBe('它自己动手的步骤')
    // 按轮次分组：两轮两个组，行序与流里的顺序逐条对齐
    const rounds = await page.$$eval('[data-tool-round]', (els) => els.map((e) => e.textContent ?? ''))
    expect(rounds).toEqual(['第 1 轮', '第 2 轮'])

    const labels = await page.$$eval('[data-tool-step] [data-tool-act]', (els) => els.map((e) => e.textContent ?? ''))
    expect(labels).toEqual(['加一条待办', '记一笔账', '调用工具「teleport」'])

    // 状态词是给人看的，`data-tool-step` 是给断言用的：两者必须同源
    const words = await page.$$eval('[data-tool-step] [data-tool-step-word]', (els) => els.map((e) => e.textContent ?? ''))
    expect(words).toEqual(['成功', '失败', '失败'])
    const steps = await page.$$eval('[data-tool-step]', (els) => els.map((e) => e.getAttribute('data-tool-step')))
    expect(steps).toEqual(['ok', 'fail', 'fail'])

    // 结果 / 原因要落在行上：只画"失败"不说为什么等于没说
    const details = await page.$$eval('[data-tool-step] .detail', (els) => els.map((e) => e.textContent ?? ''))
    expect(details).toEqual(['已加：买牛奶', '账本没开', '没有这个工具'])

    // 两条路径并存不打架：这一轮正文里没有动作行 ⇒ 提议块（含它的空盒子）一个都不该有
    expect(await exists(page, '[data-ai-acts]')).toBe(false)
    expect(await exists(page, '[data-ai-act]')).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  /**
   * F4c-1：**真的执行**。与上面那条 P1a 用例的差别在于桩的形状 —— 这里只发 `toolStart`、
   * 不发 `toolEnd`（已提供的工具 Rust 不代跑，`ToolEnd` 要前端真跑完补）。
   * 所以这条测的是三件以前没测过的事：
   * ① 工具真的落到了数据上（不是画一行「成功」）；② 结果以一条「（工具结果）」消息回灌；
   * ③ 第 2 轮请求的 `round` 是 2，且 `tools` 清单真的传下去了。
   */
  it('工具执行闭环（F4c-1）：toolStart 之后前端真跑、结果回灌、续第 2 轮收尾', async () => {
    const errs: string[] = []
    const page = await open(
      {
        reply: '加好了。',
        // P1b 起 tools 按 provider 开关下发：这条用例断言「清单真传了」，provider 必须开着
        aiTools: true,
        toolLoop: [{ id: 'call-1', name: 'todo_add', args: { text: '买牛奶' } }],
      },
      errs,
    )
    await expand(page)
    await ask(page, '帮我加一条待办：买牛奶')
    // C2：写工具先要点头（这一步就是「AI 永不直接写」在原生工具那条路上的落地）
    await allowPendingTools(page, 1)

    // 时间线出现，且那一行**结了** —— 永远转下去是骗人（`settleToolSteps` 的整条理由）
    await page.waitForSelector('[data-tool-steps]', { timeout: 15000 })
    await page.waitForFunction(
      () => document.querySelector('[data-tool-step]')?.getAttribute('data-tool-step') === 'ok',
      { timeout: 15000 },
    )
    expect(
      await page.$$eval('[data-tool-step] [data-tool-step-word]', (els) => els.map((e) => e.textContent ?? '')),
    ).toEqual(['成功'])

    // ① 真的写进去了：画一行「成功」而不落数据，就是这一层最容易犯的假
    await page.waitForFunction(
      () => (localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '').includes('买牛奶'),
      { timeout: 15000 },
    )

    // ③ 续跑：第 2 次 ai_chat，`round` 是 2
    await page.waitForFunction(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0) >= 2,
      { timeout: 15000 },
    )
    const probe = await page.evaluate(() => {
      const w = window as unknown as {
        __STUB_AI_LAST_ROUND__?: number
        __STUB_AI_LAST_TOOLS__?: string[] | null
        __STUB_AI_LAST_ROLES__?: string[] | null
      }
      return { round: w.__STUB_AI_LAST_ROUND__, tools: w.__STUB_AI_LAST_TOOLS__, roles: w.__STUB_AI_LAST_ROLES__ }
    })
    expect(probe.round, '续跑用的是第 2 轮').toBe(2)
    // 工具清单必须真传下去 —— 不传的话模型根本不可能发 toolStart（P1a 在线上一直是这个状态）
    expect([...(probe.tools ?? [])].sort()).toEqual(TOOL_ENTRIES.map((e) => e.wireName).sort())
    // ② 回灌：第 2 轮走标准工具消息协议（Loop v2）—— user 仍只有最初那条；工具结果是 role:'tool'
    expect((probe.roles ?? []).filter((r) => r === 'user')).toHaveLength(1)
    expect((probe.roles ?? []).at(-1), '最后一条是标准工具消息（不是合成的 user）').toBe('tool')

    // 第 2 轮收尾
    await page.waitForFunction(
      () => document.querySelector('[data-role="assistant"]')?.getAttribute('data-status') === 'done',
      { timeout: 15000 },
    )
    const bubbles = await page.$$eval('[data-role="assistant"]', (els) => els.map((e) => e.textContent ?? ''))
    expect(bubbles.join('')).toContain('加好了。')
    // 工具结果渲染成小条，不是用户气泡 —— 用户没说过这句话
    expect(await exists(page, '[data-chat-tool-note]')).toBe(true)
    // C3（reviewer I-5）：工具续轮**不重复建任务** —— 一条消息仍然只有一条任务，且已结算
    const led = await taskLedger(page)
    expect(led, '续轮不建第二条任务').toHaveLength(1)
    expect(led[0]!.status).toBe('done')
    // C7.1：原生 tool-calling 成功写入也要在任务页留下产物
    // F-18：先抽查账本里的来源字段（通道 / 工具 / 运行坐标），再看界面
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as {
          tasks?: {
            artifacts?: {
              label?: string
              via?: string
              tool?: string
              runStartedAt?: number
              target?: { kind?: string; id?: string; card?: string }
            }[]
          }[]
        }
        const a = doc.tasks?.[0]?.artifacts?.find((x) => x.label === '待办：买牛奶')
        return (
          a?.via === 'tool' &&
          a.tool === 'todo_add' &&
          typeof a.runStartedAt === 'number' &&
          // F-21：真实目标（待办行 id + 所在卡），不是按标签猜的
          a.target?.kind === 'todo' &&
          typeof a.target.id === 'string' &&
          a.target.id.length > 0 &&
          a.target.card === 'todo'
        )
      },
      { timeout: 15000 },
    )
    await gotoTasks(page)
    await page.waitForSelector('[data-task-artifacts]', { timeout: 15000 })
    const nativeArtifactText = await text(page, '[data-task-artifacts]')
    expect(nativeArtifactText).toContain('待办：买牛奶')
    // F-18：来源显示执行通道 + 工具 + 运行时间（原生 tool-calling 路径）
    expect(nativeArtifactText).toContain('原生工具')
    expect(nativeArtifactText).toContain('todo_add')
    expect(nativeArtifactText).toContain('运行')
    expect(nativeArtifactText).not.toContain('第 1 次')
    // F-21：目标卡在版面上 ⇒ 有「打开卡片」
    expect(await exists(page, '[data-artifact-open]'), '目标可定位时给入口').toBe(true)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  /**
   * A1（2026-12-01）：只读任务工具 `task_current`。
   * 与上面写工具的差别：**不弹审批**（只读自动）、执行只读当前任务、不写任何数据。
   */
  it('只读任务工具（A1）：task_current 自动执行、不弹允许，结果回灌', async () => {
    const errs: string[] = []
    const page = await open(
      {
        reply: '看过了。',
        aiTools: true,
        toolLoop: [{ id: 'call-1', name: 'task_current', args: {} }],
      },
      errs,
    )
    await expand(page)
    await ask(page, '看看当前任务做到哪了')
    await page.waitForSelector('[data-tool-steps]', { timeout: 15000 })
    await page.waitForFunction(
      () => document.querySelector('[data-tool-step]')?.getAttribute('data-tool-step') === 'ok',
      { timeout: 15000 },
    )
    // 只读自动：不该出现「允许 / 拒绝」按钮
    expect(await exists(page, '[data-tool-allow]'), '只读工具不弹审批').toBe(false)
    expect(await exists(page, '[data-tool-deny]'), '只读工具不弹审批').toBe(false)
    const detail = await page.$eval('[data-tool-step] .detail', (el) => el.textContent ?? '')
    expect(detail).toContain('当前任务')
    expect(detail).toContain('状态')
    // 真读到这条会话的目标（不是常量 / 不是别的会话）：首条用户消息就是任务 goal
    expect(detail).toContain('看看当前任务做到哪了')
    // 结果回灌续第 2 轮（只读工具也要把结果交回模型）
    await page.waitForFunction(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0) >= 2,
      { timeout: 15000 },
    )
    // C4：执行可追溯 —— 任务账本的最近一次运行里要有这一步的轨迹（名 / 成 / 耗时）
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { runs?: { tools?: { name?: string }[] }[] }[] }
        const run = doc.tasks?.[0]?.runs?.at(-1)
        return !!run?.tools?.some((x) => x.name === 'task_current')
      },
      { timeout: 15000 },
    )
    const trace = await page.evaluate(() => {
      const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
      const doc = JSON.parse(raw) as {
        tasks: {
          runs: {
            tools?: { name: string; ok: boolean; ms: number; argsHint: string; resultHint?: string }[]
          }[]
        }[]
      }
      return doc.tasks[0]!.runs.at(-1)!.tools ?? []
    })
    expect(trace).toEqual([expect.objectContaining({ name: 'task_current', ok: true })])
    expect(trace[0]!.ms).toBeGreaterThanOrEqual(0)
    // F-23：本机内置只读工具的结果**摘要**落账（不是正文；MCP 不落）
    expect(trace[0]!.resultHint).toContain('当前任务')
    // C4 reviewer I-3：任务页确实把轨迹摘要渲染出来（不是只有账本里写了）
    await gotoTasks(page)
    await page.waitForSelector('[data-task-tools]', { timeout: 15000 })
    const toolsSummary = await text(page, '[data-task-tools]')
    expect(toolsSummary).toContain('工具 1 次（成功 1）')
    expect(toolsSummary).toContain('task_current')
    // C6：任务页可展开运行详情，看到那次运行的工具链
    const taskId = await page.$eval('[data-task]', (el) => el.getAttribute('data-task') ?? '')
    expect(taskId).not.toBe('')
    await page.click(`[data-task-runs-toggle="${taskId}"]`)
    await page.waitForFunction(
      () => {
        const id = document.querySelector('[data-task]')?.getAttribute('data-task') ?? ''
        return id !== '' && document.querySelector(`[data-task-run="${id}:0"]`)?.getAttribute('data-run-status') === 'done'
      },
      { timeout: 15000 },
    )
    expect(await text(page, `[data-task-run="${taskId}:0"] [data-run-tools]`)).toContain('task_current')
    // F-23：任务页执行链展开后能看到结果摘要（只摘要，不是正文）
    await page.click(`[data-run-trace="${taskId}:0"] summary`)
    const resultHint = await text(page, `[data-task-run="${taskId}:0"] [data-tool-result-hint]`)
    expect(resultHint).toContain('结果：')
    expect(resultHint).toContain('当前任务')
    // F-27：内置工具的结果正文可展开回看（不是只有摘要）
    await page.click(`[data-tool-result-body] summary`)
    const body = await text(page, `[data-task-run="${taskId}:0"] [data-tool-result-body-text]`)
    expect(body).toContain('当前任务')

    // F-23 v2 反例（同一条用例内，不另开 it）：往账本塞一条**无来源**却带 resultHint 的轨迹，
    // 清洗层必须丢掉摘要 —— 执行链只画工具那一行，不画「结果：」。
    await page.evaluate((id) => {
      const key = 'modulo.__stubdoc.modulo.tasks.v1'
      const doc = JSON.parse(localStorage.getItem(key) ?? '{}') as {
        tasks: { id: string; runs: { tools?: unknown[] }[] }[]
      }
      const one = doc.tasks.find((t) => t.id === id)
      if (!one) throw new Error('找不到刚落盘的任务')
      one.runs[0]!.tools!.push({
        name: 'mystery_tool',
        argsHint: '',
        ok: true,
        ms: 1,
        resultHint: '来历不明的结果',
      })
      localStorage.setItem(key, JSON.stringify(doc))
    }, taskId)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await gotoTasks(page)
    await click(page, `[data-task-runs-toggle="${taskId}"]`)
    await page.waitForFunction(
      (id) =>
        document.querySelector(`[data-task-run="${id}:0"]`)?.getAttribute('data-run-status') === 'done',
      { timeout: 15000 },
      taskId,
    )
    await click(page, `[data-run-trace="${taskId}:0"] summary`)
    const withNoSource = await text(page, `[data-task-run="${taskId}:0"] [data-run-tools]`)
    expect(withNoSource).toContain('mystery_tool')
    expect(withNoSource).not.toContain('来历不明的结果')
    expect(
      await page.$$eval(`[data-task-run="${taskId}:0"] [data-tool-result-hint]`, (els) => els.length),
      '只有内置那条有结果行',
    ).toBe(1)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('只读任务工具（A1）@@act：照做发生在任务结算之后，也必须读到当前任务', async () => {
    const errs: string[] = []
    const page = await open({ replies: ['@@act {"type":"task.current"}', '看过了。'] }, errs)
    await expand(page)
    await ask(page, '看看当前任务做到哪了')
    await page.waitForSelector('[data-ai-acts]', { timeout: 15000 })
    expect(await text(page, '[data-ai-act]')).toBe('看一眼当前任务')
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    // 只读批的整句提示：做完了，但没有任何改动可撤销
    expect(await text(page, '[data-ai-acts-note]')).toContain('这次只读，没有改动')
    // 照做后续第 2 轮：回喂的工具结果里必须是当前任务与本次目标（currentTaskId 已清空也不许说没有）
    await page.waitForFunction(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0) >= 2,
      { timeout: 15000 },
    )
    const msgs = await page.evaluate(
      () =>
        (window as unknown as { __STUB_AI_LAST_MSGS__?: { role: string; content: string }[] })
          .__STUB_AI_LAST_MSGS__ ?? [],
    )
    const blob = msgs.map((m) => m.content).join('\n')
    expect(blob).toContain('当前任务')
    expect(blob).toContain('看看当前任务做到哪了')
    expect(blob).not.toContain('还没有任务')
    // C4 reviewer C-1：`@@act` 批也必须在任务账本里留下轨迹（不是只有原生 tool-call 路径写）
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { runs?: { tools?: { name?: string }[] }[] }[] }
        return !!doc.tasks?.[0]?.runs?.at(-1)?.tools?.some((x) => x.name === 'task_current')
      },
      { timeout: 15000 },
    )
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('C5 计划：@@act task.plan 照做后落账，任务页显示步骤与完成数', async () => {
    const errs: string[] = []
    const page = await open(
      {
        replies: [
          '@@act {"type":"task.plan","steps":[{"title":"读工作区","status":"done"},{"title":"写结论","status":"todo"}]}',
          '计划好了。',
        ],
      },
      errs,
    )
    await expand(page)
    await ask(page, '给这次工作定个计划')
    await page.waitForSelector('[data-ai-acts]', { timeout: 15000 })
    expect(await text(page, '[data-ai-act]')).toBe(
      '更新计划（2 步）：读工作区（完成）、写结论（待办）',
    )
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    // 账本：计划真的写进去了（不是只在时间线上画了一下）
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { plan?: { title?: string }[] }[] }
        return doc.tasks?.[0]?.plan?.some((s) => s.title === '写结论') === true
      },
      { timeout: 15000 },
    )
    await gotoTasks(page)
    await page.waitForSelector('[data-task-plan]', { timeout: 15000 })
    const planText = await text(page, '[data-task-plan]')
    expect(planText).toContain('计划：1 / 2 完成')
    expect(planText).toContain('读工作区')
    expect(planText).toContain('写结论')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  /**
   * C2 审批闸门（2026-11-30）：**未允许不写、拒绝不写**。
   *
   * 之前 `done{tool}` 之后是**直接执行**的，没有第二个点头 —— 与 F-13「AI 永不直接写」
   * 只在 `@@act` 那条路成立。这条测三件：
   * ① 待确认期间存储一动不动；② 拒绝不写、且时间线标成失败（不是成功、也不是"没拿到结果"）；
   * ③ 拒绝理由作为工具结果回喂给模型（它下一轮能换个做法）。
   */
  it('工具审批（C2）：未允许不写；拒绝后不落数据，且理由回喂给模型', async () => {
    const errs: string[] = []
    const page = await open(
      {
        reply: '好。',
        aiTools: true,
        toolLoop: [{ id: 'call-1', name: 'todo_add', args: { text: '不该写的那条' } }],
      },
      errs,
    )
    await expand(page)
    await ask(page, '加一条待办：不该写的那条')

    // ① 待确认：按钮在、行停在 pending、存储里没有那条
    await page.waitForSelector('[data-tool-allow="call-1"]', { timeout: 15000 })
    expect(
      await page.$eval('[data-tool-id="call-1"]', (el) => el.getAttribute('data-tool-step')),
      '点允许之前必须是待确认',
    ).toBe('pending')
    const hasText = (t: string) =>
      page.evaluate((x) => (localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '').includes(x), t)
    expect(await hasText('不该写的那条'), '没点允许，不能写').toBe(false)

    // ② 拒绝：不写，且这一步记失败
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-tool-deny="call-1"]')?.click())
    await page.waitForFunction(
      () => document.querySelector('[data-tool-id="call-1"]')?.getAttribute('data-tool-step') !== 'pending',
      { timeout: 15000 },
    )
    expect(await hasText('不该写的那条'), '拒绝了就不能写').toBe(false)
    expect(await page.$eval('[data-tool-id="call-1"]', (el) => el.getAttribute('data-tool-step'))).toBe('fail')

    // ③ 拒绝理由回喂：第 2 轮 ai_chat 的 messages 里带那句话
    await page.waitForFunction(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0) >= 2,
      { timeout: 15000 },
    )
    const fed = await page.evaluate(() =>
      ((window as unknown as { __STUB_AI_LAST_MSGS__?: { content: string }[] }).__STUB_AI_LAST_MSGS__ ?? [])
        .map((m) => m.content)
        .join('\n'),
    )
    expect(fed).toContain('用户拒绝了这次工具调用')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('C7 产物：@@act todo.add 照做后任务账本留标签，任务页可见', async () => {
    const errs: string[] = []
    const page = await open(
      { replies: ['@@act {"type":"todo.add","text":"买牛奶"}', '好。'] },
      errs,
    )
    await expand(page)
    await ask(page, '加一条待办：买牛奶')
    await page.waitForSelector('[data-ai-acts]', { timeout: 15000 })
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as {
          tasks?: {
            artifacts?: {
              label?: string
              via?: string
              tool?: string
              runStartedAt?: number
              target?: { kind?: string; id?: string; card?: string }
            }[]
          }[]
        }
        const a = doc.tasks?.[0]?.artifacts?.find((x) => x.label === '待办：买牛奶')
        return (
          a?.via === 'act' &&
          a.tool === 'todo_add' &&
          typeof a.runStartedAt === 'number' &&
          a.runStartedAt > 0 &&
          // F-21：写入路径当场拿到的待办行 id + 卡
          a.target?.kind === 'todo' &&
          typeof a.target.id === 'string' &&
          a.target.id.length > 0 &&
          a.target.card === 'todo'
        )
      },
      { timeout: 15000 },
    )
    await gotoTasks(page)
    await page.waitForSelector('[data-task-artifacts]', { timeout: 15000 })
    const artifactText = await text(page, '[data-task-artifacts]')
    expect(artifactText).toContain('待办：买牛奶')
    // F-18：来源显示执行通道 + 工具 + 运行时间（@@act 照做路径；不报会因截断说谎的绝对序号）
    expect(artifactText).toContain('批处理')
    expect(artifactText).toContain('todo_add')
    expect(artifactText).toContain('运行')
    expect(artifactText).not.toContain('第 1 次')
    // F-21：产物目标可定位 —— 点「打开卡片」回到工作台，目标卡真的闪一下
    expect(await exists(page, '[data-artifact-open]'), '目标卡在版面上时才摆入口').toBe(true)
    await click(page, '[data-artifact-open]')
    await page.waitForFunction(() => Boolean(document.querySelector('.cell-flash[data-card="todo"]')), {
      timeout: 5000,
    })
    expect(await exists(page, '.stage > .grid'), '已经回到工作台').toBe(true)
    // F-22：行级目标闪的是那一条待办（不只是卡）
    const todoId = await artifactTargetId(page, '待办：买牛奶')
    expect(todoId).toBeTruthy()
    await page.waitForFunction(
      (id) => Boolean(document.querySelector(`[data-todo-id="${id}"].artifact-flash`)),
      { timeout: 5000 },
      todoId,
    )
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('F-22 产物深链：knowledge_add 照做后「定位」跳到知识库页并高亮那一条', async () => {
    const errs: string[] = []
    const page = await open(
      {
        replies: [
          '@@act {"type":"knowledge.add","name":"周报模板","text":"把要点写成三句话，用中文。"}',
          '好。',
        ],
      },
      errs,
    )
    await expand(page)
    await ask(page, '存一份周报模板')
    await page.waitForSelector('[data-ai-acts]', { timeout: 15000 })
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    await gotoTasks(page)
    await page.waitForSelector('[data-task-artifacts]', { timeout: 15000 })
    const docId = await artifactTargetId(page, '资料：周报模板')
    expect(docId).toBeTruthy()
    await clickArtifactByLabel(page, '资料：周报模板')
    await page.waitForSelector('[data-knowledge-page]', { timeout: 15000 })
    await page.waitForFunction(
      (id) => Boolean(document.querySelector(`[data-doc="${id}"].artifact-flash`)),
      { timeout: 5000 },
      docId,
    )
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('F-22 产物深链：memory_add → 设置实验室；skill_add → 对话侧栏', async () => {
    const errs: string[] = []
    const page = await open(
      {
        replies: [
          '@@act {"type":"memory.add","text":"我喜欢先看结论"}\n@@act {"type":"skill.add","name":"周报助手","text":"把要点写成三句话，用中文。"}',
          '好。',
        ],
      },
      errs,
    )
    await expand(page)
    await ask(page, '记住我的偏好并存一条技能')
    await page.waitForSelector('[data-ai-acts]', { timeout: 15000 })
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    await gotoTasks(page)
    await page.waitForSelector('[data-task-artifacts]', { timeout: 15000 })

    // 记忆 → 设置「实验室」组，闪那一条记忆
    const memId = await artifactTargetId(page, '记忆：我喜欢先看结论')
    expect(memId).toBeTruthy()
    await clickArtifactByLabel(page, '记忆：我喜欢先看结论')
    await page.waitForSelector('[data-settings-panel]', { timeout: 15000 })
    expect(
      await page.$eval('[data-group="lab"]', (el) => el.getAttribute('data-active')),
      '深链先落到实验室组',
    ).toBe('true')
    await page.waitForFunction(
      (id) => Boolean(document.querySelector(`[data-ai-memory-id="${id}"].artifact-flash`)),
      { timeout: 5000 },
      memId,
    )
    await click(page, '[data-settings-panel] .x')
    await page.waitForFunction(() => !document.querySelector('[data-settings-panel]'), {
      timeout: 5000,
    })

    // 技能 → 对话页侧栏，闪那一条技能
    await gotoTasks(page)
    await page.waitForSelector('[data-task-artifacts]', { timeout: 15000 })
    const skillId = await artifactTargetId(page, '技能：周报助手')
    expect(skillId).toBeTruthy()
    await clickArtifactByLabel(page, '技能：周报助手')
    await page.waitForFunction(
      (id) => Boolean(document.querySelector(`[data-skill="${id}"].artifact-flash`)),
      { timeout: 10000 },
      skillId,
    )
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('F-22 产物深链：ledger_add 定位到账本卡并闪那一行', async () => {
    const errs: string[] = []
    const page = await open(
      {
        twins: true,
        replies: ['@@act {"type":"ledger.add","cents":1234,"category":"餐饮","note":"午饭"}', '好。'],
      },
      errs,
    )
    await expand(page)
    await ask(page, '记一笔午饭 12.34')
    await page.waitForSelector('[data-ai-acts]', { timeout: 15000 })
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    await gotoTasks(page)
    await page.waitForSelector('[data-task-artifacts]', { timeout: 15000 })
    const rowId = await artifactTargetId(page, '记账：')
    expect(rowId).toBeTruthy()
    await clickArtifactByLabel(page, '记账：')
    await page.waitForFunction(
      (id) => Boolean(document.querySelector(`[data-ledger-id="${id}"].artifact-flash`)),
      { timeout: 5000 },
      rowId,
    )
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('F-26 任务页直接改这一条：todo 文案改成功并落盘；空文案拒收且不写盘', async () => {
    const errs: string[] = []
    const page = await open({ replies: ['@@act {"type":"todo.add","text":"买牛奶"}', '好。'] }, errs)
    await expand(page)
    await ask(page, '加一条待办：买牛奶')
    await page.waitForSelector('[data-ai-acts]', { timeout: 15000 })
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    await gotoTasks(page)
    await page.waitForSelector('[data-task-artifacts]', { timeout: 15000 })

    // 打开编辑器：草稿是当前正文
    await click(page, '[data-artifact-edit]')
    expect(
      await page.$eval('[data-artifact-edit-input]', (el) => (el as HTMLTextAreaElement).value),
      '草稿预填当前待办正文',
    ).toBe('买牛奶')

    // 空文案：拒收理由可见，盘上不动
    await page.$eval('[data-artifact-edit-input]', (el) => {
      const t = el as HTMLTextAreaElement
      t.value = '   '
      t.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(page, '[data-artifact-edit-save]')
    expect(await text(page, '[data-artifact-edit-error]')).toContain('不能为空')

    // 改成「买酸奶」：保存后编辑器收起、盘上待办确实变了
    await page.$eval('[data-artifact-edit-input]', (el) => {
      const t = el as HTMLTextAreaElement
      t.value = '买酸奶'
      t.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(page, '[data-artifact-edit-save]')
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '{}'
        const doc = JSON.parse(raw) as { todos?: { text?: string }[] }
        return doc.todos?.some((t) => t.text === '买酸奶') === true
      },
      { timeout: 15000 },
    )
    expect(await exists(page, '[data-artifact-edit-input]'), '保存后编辑器收起').toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('F-28 任务页改记忆 → Ctrl+Z 退回（库与盘都复原）→ Ctrl+Shift+Z 再改过去', async () => {
    const errs: string[] = []
    const page = await open({ replies: ['@@act {"type":"memory.add","text":"我偏好四象限"}', '好。'] }, errs)
    await expand(page)
    await ask(page, '记一下我的偏好')
    await page.waitForSelector('[data-ai-acts]', { timeout: 15000 })
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    await gotoTasks(page)
    await page.waitForSelector('[data-task-artifacts]', { timeout: 15000 })

    const memRaw = () =>
      page.evaluate(() => localStorage.getItem('modulo.__stubdoc.modulo.memory.v1') ?? '')
    expect(await memRaw()).toContain('我偏好四象限')

    await click(page, '[data-artifact-edit]')
    await page.$eval('[data-artifact-edit-input]', (el) => {
      const t = el as HTMLTextAreaElement
      t.value = '我偏好三栏'
      t.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(page, '[data-artifact-edit-save]')
    await page.waitForFunction(
      () => (localStorage.getItem('modulo.__stubdoc.modulo.memory.v1') ?? '').includes('我偏好三栏'),
      { timeout: 10000 },
    )
    const afterEdit = await calls(page)
    expect(
      afterEdit.some(
        (c) =>
          c.cmd === 'memory_edit' &&
          String(c.args.text) === '我偏好三栏' &&
          typeof c.args.id === 'string',
      ),
    ).toBe(true)

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
    await page.keyboard.down('Control')
    await page.keyboard.press('z')
    await page.keyboard.up('Control')
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.memory.v1') ?? ''
        return raw.includes('我偏好四象限') && !raw.includes('我偏好三栏')
      },
      { timeout: 10000 },
    )
    expect((await calls(page)).some((c) => c.cmd === 'memory_replace'), '撤销回填走 memory_replace').toBe(true)

    await page.keyboard.down('Control')
    await page.keyboard.down('Shift')
    await page.keyboard.press('z')
    await page.keyboard.up('Shift')
    await page.keyboard.up('Control')
    await page.waitForFunction(
      () => (localStorage.getItem('modulo.__stubdoc.modulo.memory.v1') ?? '').includes('我偏好三栏'),
      { timeout: 10000 },
    )
    const allCalls = await calls(page)
    expect(
      allCalls.some((c) => c.cmd === 'write_doc' && c.args.name === 'modulo.memory.v1'),
      '整条链路不应回落 write_doc',
    ).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('F-28 产物追加式备注：空备注拒收；写入后原产物不变、更正落盘且可见', async () => {
    const errs: string[] = []
    const page = await open({ replies: ['@@act {"type":"todo.add","text":"买牛奶"}', '好。'] }, errs)
    await expand(page)
    await ask(page, '加一条待办：买牛奶')
    await page.waitForSelector('[data-ai-acts]', { timeout: 15000 })
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    await gotoTasks(page)
    await page.waitForSelector('[data-task-artifacts]', { timeout: 15000 })

    const artifactBefore = await page.evaluate(() =>
      JSON.stringify(JSON.parse(localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}').tasks?.[0]?.artifacts),
    )

    await click(page, '[data-artifact-note]')
    await click(page, '[data-artifact-note-save]')
    expect(await text(page, '[data-artifact-note-error]')).toContain('不能为空')

    await page.$eval('[data-artifact-note-input]', (el) => {
      const t = el as HTMLTextAreaElement
      t.value = '实际买的是酸奶'
      t.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(page, '[data-artifact-note-save]')
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const cs = JSON.parse(raw).tasks?.[0]?.corrections ?? []
        return cs.some((c: { text?: string }) => c.text === '实际买的是酸奶')
      },
      { timeout: 10000 },
    )
    expect(await text(page, '[data-artifact-correction]')).toContain('实际买的是酸奶')
    expect(await exists(page, '[data-artifact-note-input]'), '保存后备注编辑器收起').toBe(false)
    const artifactAfter = await page.evaluate(() =>
      JSON.stringify(JSON.parse(localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}').tasks?.[0]?.artifacts),
    )
    expect(artifactAfter, '原产物记录不被改写').toBe(artifactBefore)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('F-31 上下文来源回执：@资料 发送后用户气泡下列出注入来源，点开跳知识库', async () => {
    const errs: string[] = []
    const page = await open(
      { docs: [{ id: 'k-ctx', name: '验收清单.md', text: '交付 A' }], reply: '好。' },
      errs,
    )
    await expand(page)
    await page.type('[data-chat-input]', '@')
    await page.waitForSelector('[data-chat-picker] [data-pick]', { timeout: 10000 })
    await click(page, '[data-chat-picker] [data-pick]')
    await ask(page, '按资料列要点')
    await page.waitForSelector('[data-chat-sources]', { timeout: 15000 })
    const srcText = await text(page, '[data-chat-sources]')
    expect(srcText).toContain('本轮上下文来源')
    expect(srcText).toContain('资料《验收清单.md》')

    const chip = await page.$eval('[data-chat-sources] [data-source-kind="knowledge"]', (el) => ({
      id: el.getAttribute('data-source-id'),
      text: el.textContent?.trim() ?? '',
    }))
    expect(chip).toEqual({ id: 'k-ctx', text: '资料《验收清单.md》' })

    await page.click('[data-chat-sources] [data-source-kind="knowledge"]')
    await page.waitForSelector('[data-knowledge-page]', { timeout: 10000 })
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('F-32 token 用量与单会话上限：显示已用/上限，超限禁用发送并拒绝再发', async () => {
    const errs: string[] = []
    const page = await open({ tokenBudget: 100, reply: '好。' }, errs)
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_USAGE__?: unknown }).__STUB_AI_USAGE__ = {
        promptTokens: 80,
        completionTokens: 40,
        totalTokens: 120,
      }
    })
    await expand(page)
    await ask(page, '第一问')
    await page.waitForFunction(
      () => (document.querySelector('[data-chat-tokens]')?.textContent ?? '').includes('已达上限'),
      { timeout: 15000 },
    )
    expect(await text(page, '[data-chat-tokens]')).toContain('已用 120 / 100 token')
    expect(
      await page.$eval('[data-chat-send]', (el) => (el as HTMLButtonElement).disabled),
      '超限后发送按钮禁用',
    ).toBe(true)

    // 直接回车尝试再发：仍被拦下并写 notice，ai_chat 不再增加
    await page.type('[data-chat-input]', '第二问')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () => (document.querySelector('[data-chat-notice]')?.textContent ?? '').includes('token 已用'),
      { timeout: 10000 },
    )
    const chats = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(chats).toHaveLength(1)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('F-34 全局预算：历史 usage 聚合超限 → 控件行显示已用/上限，禁用发送并拒绝再发', async () => {
    const errs: string[] = []
    const nowSec = Math.floor(Date.now() / 1000)
    const page = await open(
      {
        budget: { globalTokenBudget: 100 },
        history: [
          {
            id: 'c-old',
            title: '旧对话',
            updatedAt: nowSec,
            messages: [
              { role: 'user', content: '旧问', ts: nowSec - 10 },
              {
                role: 'assistant',
                content: '旧答',
                ts: nowSec - 5,
                usage: { promptTokens: 80, completionTokens: 40, totalTokens: 120 },
              },
            ],
          },
        ],
      },
      errs,
    )
    await expand(page)
    await page.waitForFunction(
      () => (document.querySelector('[data-chat-global-tokens]')?.textContent ?? '').includes('已达上限'),
      { timeout: 15000 },
    )
    expect(await text(page, '[data-chat-global-tokens]')).toContain('全局 120 / 100 token')
    expect(
      await page.$eval('[data-chat-send]', (el) => (el as HTMLButtonElement).disabled),
      '全局超限后发送按钮禁用',
    ).toBe(true)
    await page.type('[data-chat-input]', '还想再问')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () => (document.querySelector('[data-chat-notice]')?.textContent ?? '').includes('全局 token 已用'),
      { timeout: 10000 },
    )
    expect((await calls(page)).filter((c) => c.cmd === 'ai_chat')).toHaveLength(0)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('F-34 用量与费用：done.usage 累计进任务账本、任务页显示用量，按配置单价显示估算费用', async () => {
    const errs: string[] = []
    const page = await open(
      {
        reply: '好。',
        price: { currency: 'CNY', inputPricePerM: 2, outputPricePerM: 8 },
      },
      errs,
    )
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_USAGE__?: unknown }).__STUB_AI_USAGE__ = {
        promptTokens: 80,
        completionTokens: 40,
        totalTokens: 120,
      }
    })
    await expand(page)
    await ask(page, '记一下费用')
    await page.waitForFunction(
      () => (document.querySelector('[data-chat-tokens]')?.textContent ?? '').includes('已用 120 token'),
      { timeout: 15000 },
    )
    await page.waitForFunction(
      () => (document.querySelector('[data-chat-cost]')?.textContent ?? '').includes('估算 ¥0.0005'),
      { timeout: 10000 },
    )
    expect(await text(page, '[data-chat-cost]')).toContain('1 轮，按配置单价')
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { usage?: { totalTokens?: number } }[] }
        return doc.tasks?.[0]?.usage?.totalTokens === 120
      },
      { timeout: 15000 },
    )
    await gotoTasks(page)
    await page.waitForSelector('[data-task-usage]', { timeout: 15000 })
    expect(await text(page, '[data-task-usage]')).toContain('120')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('F-21 产物修订：同一便签追加两次 → 第二次连上一条 id，任务页显示同目标第 2 次', async () => {
    const errs: string[] = []
    const page = await open(
      {
        replies: [
          '@@act {"type":"sticky.append","text":"补一句"}\n@@act {"type":"sticky.append","text":"再补一句"}',
          '好。',
        ],
      },
      errs,
    )
    await expand(page)
    await ask(page, '在便签里补两句')
    await page.waitForSelector('[data-ai-acts]', { timeout: 15000 })
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as {
          tasks?: {
            artifacts?: { id?: string; revises?: string; target?: { kind?: string; id?: string } }[]
          }[]
        }
        const arts = doc.tasks?.[0]?.artifacts ?? []
        return (
          arts.length >= 2 &&
          arts[1]?.revises === arts[0]?.id &&
          arts[1]?.target?.kind === 'card' &&
          arts[1]?.target.id === 'sticky'
        )
      },
      { timeout: 15000 },
    )
    await gotoTasks(page)
    await page.waitForSelector('[data-task-artifacts]', { timeout: 15000 })
    const text_ = await text(page, '[data-task-artifacts]')
    // 版本号沿修订链数出来（不是运行序号）
    expect(text_).toContain('同目标第 2 次')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('C5 计划：done 先于 ai_chat 响应时，@@act 仍按本轮 task id 落账（会话链接未挂也不丢）', async () => {
    const errs: string[] = []
    const page = await open(
      {
        chatDoneBeforeResolve: true,
        replies: [
          '@@act {"type":"task.plan","steps":[{"title":"先读","status":"doing"}]}',
          '好。',
        ],
      },
      errs,
    )
    await expand(page)
    await ask(page, '先定一个计划')
    await page.waitForSelector('[data-ai-acts]', { timeout: 15000 })
    await click(page, '[data-ai-act-run]')
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as {
          tasks?: { plan?: { title?: string }[]; runs?: { tools?: { name?: string }[] }[] }[]
        }
        const task = doc.tasks?.[0]
        return task?.plan?.some((s) => s.title === '先读') === true &&
          task?.runs?.at(-1)?.tools?.some((x) => x.name === 'task_plan') === true
      },
      { timeout: 15000 },
    )
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('C5 原生 task_plan：审批行看得见步骤 / 状态与总数；允许后落账，任务页显示进度', async () => {
    const errs: string[] = []
    const page = await open(
      {
        reply: '好。',
        aiTools: true,
        toolLoop: [
          {
            id: 'call-1',
            name: 'task_plan',
            args: {
              steps: [
                { title: '读', status: 'done' },
                { title: '写', status: 'doing' },
                { title: '复核' },
                { title: '交付' },
              ],
            },
          },
        ],
      },
      errs,
    )
    await expand(page)
    await ask(page, '给这次工作定个计划')
    await page.waitForSelector('[data-tool-allow="call-1"]', { timeout: 15000 })
    // 审批行：前 3 步的标题 + 状态，且明确还有第 4 步（不是只显示 [object Object]）
    const args = await text(page, '[data-tool-args="call-1"]')
    expect(args).toContain('读（完成）')
    expect(args).toContain('写（进行中）')
    expect(args).toContain('复核（待办）')
    expect(args).toContain('共 4 项')
    // 允许之前账本没有计划
    expect(
      await page.evaluate(() => (localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '').includes('交付')),
      '没点允许，不能写计划',
    ).toBe(false)
    await page.click('[data-tool-allow="call-1"]')
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { plan?: { title?: string }[] }[] }
        return doc.tasks?.[0]?.plan?.some((s) => s.title === '交付') === true
      },
      { timeout: 15000 },
    )
    await gotoTasks(page)
    await page.waitForSelector('[data-task-plan]', { timeout: 15000 })
    expect(await text(page, '[data-task-plan]')).toContain('计划：1 / 4 完成')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  /**
   * C2 补充（安全复审 M-5）：**等用户点头时按停止**。
   *
   * 这条是新状态（await + 外部停止）的唯一钉子：不处理它，`busy` 会永远为真、
   * 界面一直转 —— 而"永远转下去是骗人"就是这个仓的老规矩。
   */
  it('工具审批（C2）：等你点头时按停止 —— 不执行、不落数据、不续跑，行结为「没等到允许」', async () => {
    const errs: string[] = []
    const page = await open(
      {
        reply: '好。',
        aiTools: true,
        toolLoop: [{ id: 'call-1', name: 'todo_add', args: { text: '停止后不该写' } }],
      },
      errs,
    )
    await expand(page)
    await ask(page, '加一条待办：停止后不该写')

    await page.waitForSelector('[data-tool-allow="call-1"]', { timeout: 15000 })
    await page.click('[data-chat-stop]')
    await page.waitForFunction(() => !document.querySelector('[data-chat-stop]'), { timeout: 15000 })
    await page.waitForFunction(
      () => document.querySelector('[data-tool-id="call-1"]')?.getAttribute('data-tool-step') === 'fail',
      { timeout: 15000 },
    )
    expect(await text(page, '[data-tool-id="call-1"] .detail')).toContain('没等到你的允许')
    const stored = await page.evaluate(() => localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '')
    expect(stored, '停止后不能写').not.toContain('停止后不该写')
    const n = await page.evaluate(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0),
    )
    expect(n, '停止后不再回灌续跑').toBe(1)
    // C3（reviewer I-5）：按停止 ⇒ 任务记「已停止」，不能留在运行中
    expect((await taskLedger(page))[0]!.status).toBe('cancelled')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  /**
   * C3（2026-11-30）：任务账本 + 任务真实页。
   *
   * 这条钉的是「委托」这条主线：一条消息 = 一条任务；状态按显式事件走完；
   * 「查看会话」真的回到那次对话；删除是两步。
   */
  it('任务账本（C3）：一条消息 = 一条任务；完成态可回看；查看会话回得到；两步删除', async () => {
    const errs: string[] = []
    const page = await open({ reply: '整理好了。' }, errs)
    await expand(page)
    await ask(page, '把今天的待办整理成三句话')
    await page.waitForFunction(
      () => document.querySelector('[data-role="assistant"]')?.getAttribute('data-status') === 'done',
      { timeout: 20000 },
    )

    // 账本落盘（桌面 stub 的落地点：modulo.__stubdoc.<key>）
    const doc = await page.evaluate(() => {
      const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? ''
      try {
        return JSON.parse(raw) as { tasks?: { id: string; goal: string; status: string; conversationId: string | null }[] }
      } catch {
        return { tasks: [] }
      }
    })
    expect(doc.tasks, '一条消息只建一条任务').toHaveLength(1)
    expect(doc.tasks![0]).toMatchObject({ goal: '把今天的待办整理成三句话', status: 'done' })
    expect(doc.tasks![0]!.conversationId, '任务挂上了那次会话').toBeTruthy()

    // 任务页：一进就看得见，状态与目标都对
    await gotoTasks(page)
    expect(await page.evaluate(() => document.querySelectorAll('[data-task]').length)).toBe(1)
    expect(await page.$eval('[data-task]', (el) => el.getAttribute('data-task-status'))).toBe('done')
    expect(await text(page, '[data-task]')).toContain('把今天的待办整理成三句话')

    // 「查看会话」真的回到那次对话（先切页、再 load 的顺序在源码里钉着）
    await click(page, '[data-task-open]')
    await page.waitForSelector('[data-chat-thread]', { timeout: 15000 })
    await page.waitForFunction(
      () => document.querySelector('[data-chat-thread]')?.textContent?.includes('整理好了。') ?? false,
      { timeout: 15000, polling: 500 },
    )

    // 回任务页，两步删除 → 空态
    await gotoTasks(page)
    await click(page, '[data-task-del]')
    expect(await exists(page, '[data-task]'), '第一下只变确认，不真删').toBe(true)
    await click(page, '[data-task-del]')
    await page.waitForSelector('[data-task-empty]', { timeout: 10000 })
    expect(await page.evaluate(() => document.querySelectorAll('[data-task]').length)).toBe(0)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 60_000)

  it('任务页（C3.1）：网页版如实说明这里不会有任务 —— 不指向不存在的入口', async () => {
    const errs: string[] = []
    const page = await open({ desktop: false }, errs)
    await gotoTasks(page)
    expect(await exists(page, '[data-task-web-note]'), '网页版有诚实说明').toBe(true)
    expect(await text(page, '[data-task-web-note]')).toContain('桌面版')
    expect(await exists(page, '[data-task-empty]'), '不摆「开一段对话」这种网页版走不到的引导').toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 45_000)

  it('任务页（C3）：没有任务时如实说没有 —— 不摆假列表、也不撒谎说「全部运行都在这里」', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await gotoTasks(page)
    expect(await text(page, '[data-task-empty]')).toContain('还没有任务')
    expect(await page.evaluate(() => document.querySelectorAll('[data-task]').length)).toBe(0)
    // 调度统一后：定时 / 工作流也走同一个 agent 循环；后台写工具仍要用户同意
    expect(await text(page, '[data-task-scope]')).toContain('同一个 agent 循环')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 45_000)

  /**
   * Loop v2 轮次上限：`net-policy.json` 的 `limits.mcpMaxRounds` = 12（单源，由生成物读）。
   * 桩给足 12 轮工具调用 —— 上限若失守跑到第 13 轮工具，`__STUB_AI_CALL_N__` 会到 14。
   * 到第 12 轮之后应当**再发一次不带 tools 的收尾总结请求**（第 13 次 ai_chat），然后停手；
   * notice 说明上限并提示「继续任务」，任务记 failed。
   */
  it('工具轮次上限（Loop v2）：用满 12 轮 → 一次不带工具的收尾总结 → 停手、说明上限', async () => {
    const errs: string[] = []
    const oneRound = (n: number) => [{ id: `call-${n}`, name: 'todo_add', args: { text: `买牛奶${n}` } }]
    const page = await open(
      {
        reply: '好。',
        toolLoopRounds: Array.from({ length: 12 }, (_, i) => oneRound(i + 1)),
      },
      errs,
    )
    await expand(page)
    await ask(page, '连着加几条待办')
    // C2：每一轮写工具都要点一次允许（上限用例要跑满 12 轮 ⇒ 12 次点头）
    await allowPendingTools(page, 12)
    // 跑到第 13 次 ai_chat（12 轮工具 + 1 次不带工具的收尾总结）
    await page.waitForFunction(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0) >= 13,
      { timeout: 60000 },
    )
    // 收尾总结是异步流：等 busy 清掉（done 分支结算完）再读任务账本 / notice
    await page.waitForFunction(() => !document.querySelector('[data-chat-stop]'), { timeout: 30000 })
    // 上限提示：说清"到上限了、做过的都留着" —— 静默停下会让用户以为模型自己决定不干了
    await page.waitForSelector('[data-chat-notice]', { timeout: 30000 })
    expect(await text(page, '[data-chat-notice]')).toContain('上限')
    expect(await text(page, '[data-chat-notice]')).toContain('继续任务')
    // C3.1（reviewer C-1）：轮次用尽这条**正常终止**路径也必须结算任务 —— 不能留在运行中
    const limited = await taskLedger(page)
    expect(limited).toHaveLength(1)
    expect(limited[0]!.status, '轮次用尽 = 这次委托没走到收尾 ⇒ failed').toBe('failed')
    // 工具行全结了（没有永远转的）
    await page.waitForFunction(
      () => Array.from(document.querySelectorAll('[data-tool-step]')).every((el) => el.getAttribute('data-tool-step') !== 'running'),
      { timeout: 30000 },
    )
    // 收尾（busy 清掉）之后再核：调用数停在 13（12 轮工具 + 收尾总结）—— 桩第 13 轮工具故意留着，专抓失守
    expect(
      await page.evaluate(() => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0)),
    ).toBe(13)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  /**
   * F4c-1 失败续跑：`runToolPhase` 注释不变量 2 —— 失败不终止循环、失败结果照常回灌，
   * 让模型自己决定下一步。一轮两步：一成功一失败；断言第二行**真被执行**（失败若掐断
   * 循环，第二行会永远停在「执行中」）、失败原因进了回灌小条、第 2 轮照发。
   */
  it('工具失败不终止循环（F4c-1）：失败结果照常回灌、续轮收尾', async () => {
    const errs: string[] = []
    const page = await open(
      {
        reply: '换了个做法。',
        toolLoop: [
          { id: 'call-1', name: 'todo_add', args: { text: '买牛奶' } },
          { id: 'call-2', name: '压根不存在的工具' },
        ],
      },
      errs,
    )
    await expand(page)
    await ask(page, '加待办；不行就换个法子')
    // C2：两个工具各要一次点头（未知工具按最严处理，也要点一次才走到"失败"）
    await allowPendingTools(page, 2)
    await page.waitForSelector('[data-tool-steps]', { timeout: 15000 })
    await page.waitForFunction(
      () => {
        const els = Array.from(document.querySelectorAll('[data-tool-step]'))
        return els.length === 2 && els.every((el) => el.getAttribute('data-tool-step') !== 'running')
      },
      { timeout: 20000 },
    )
    const words = await page.$$eval('[data-tool-step] [data-tool-step-word]', (els) => els.map((e) => e.textContent ?? ''))
    expect(words).toEqual(['成功', '失败'])
    // 成功的真落盘（画一行「成功」而不落数据是这一层最容易犯的假）
    await page.waitForFunction(
      () => (localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '').includes('买牛奶'),
      { timeout: 15000 },
    )
    // 回灌小条渲染出来了（它本身是固定标签「工具结果已回喂给模型」）
    expect(await text(page, '[data-chat-tool-note]')).toContain('工具结果已回喂')
    // 失败之后照常续第 2 轮
    await page.waitForFunction(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0) >= 2,
      { timeout: 15000 },
    )
    // 失败原因进了真回灌：第 2 次 ai_chat 的 user 消息里带着「失败（原因）」，成功那条也在
    const fed = await page.evaluate(() =>
      ((window as unknown as { __STUB_AI_LAST_MSGS__?: { role: string; content: string }[] | null }).__STUB_AI_LAST_MSGS__ ?? [])
        .filter((m) => m.role === 'user')
        .map((m) => m.content),
    )
    expect(fed.some((c) => c.includes('失败（'))).toBe(true)
    expect(fed.some((c) => c.includes('成功'))).toBe(true)
    expect(
      await page.evaluate(() => (window as unknown as { __STUB_AI_LAST_ROUND__?: number }).__STUB_AI_LAST_ROUND__),
    ).toBe(2)
    await page.waitForFunction(
      () => document.querySelector('[data-role="assistant"]')?.getAttribute('data-status') === 'done',
      { timeout: 15000 },
    )
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('停止：真发 ai_chat_cancel，气泡留下半句并标成「已中止」', async () => {
    const errs: string[] = []
    const page = await open({ hang: true }, errs)
    await expand(page)
    await ask(page, '讲个长故事')
    await page.waitForSelector('[data-chat-stop]', { timeout: 10000 })
    await page.waitForFunction(
      () => (document.querySelector('[data-role="assistant"]')?.textContent ?? '').includes('写到一半'),
      { timeout: 10000 },
    )
    await click(page, '[data-chat-stop]')
    await page.waitForFunction(
      () => document.querySelector('[data-role="assistant"]')?.getAttribute('data-status') === 'error',
      { timeout: 10000 },
    )
    expect(await text(page, '[data-chat-error]')).toContain('已中止')
    expect((await calls(page)).some((c) => c.cmd === 'ai_chat_cancel')).toBe(true)
    // 半句没有被吞掉：用户看到的是"写到这里被停了"，不是一段空白
    expect(await text(page, '[data-role="assistant"]')).toContain('写到一半')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('@卡片：候选 → chip → 请求里的 system 块带上那张卡的真内容', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await expand(page)
    await page.type('[data-chat-input]', '@便')
    await page.waitForSelector('[data-chat-picker] [data-pick]', { timeout: 10000 })
    expect(await text(page, '[data-chat-picker]')).toContain('便签')
    await click(page, '[data-pick="sticky"]')
    await page.waitForSelector('[data-chip="sticky"]', { timeout: 10000 })
    // 触发词本身不会留在正文里
    expect(await page.evaluate(() => (document.querySelector('[data-chat-input]') as HTMLTextAreaElement).value)).toBe('')

    await ask(page, '这张便签写的啥')
    await page.waitForSelector('[data-role="assistant"][data-status="done"]', { timeout: 15000 })
    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    const messages = (sent[0].args as { messages: { role: string; content: string }[] }).messages
    expect(messages[0].role).toBe('system')
    expect(messages[0].content).toContain('便签')
    expect(messages[0].content).toContain('周五前把周报发给老板')
    expect(messages.at(-1)?.content).toBe('这张便签写的啥')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('@第二张卡：chip 带的是实例 id，喂给模型的是它自己的内容（倒数日 / 记账 / 习惯各一条）', async () => {
    const errs: string[] = []
    const page = await open({ twins: true }, errs)
    await expand(page)
    // 倒数日：选第二张
    await page.type('[data-chat-input]', '@倒数')
    await page.waitForSelector('[data-chat-picker] [data-pick="countdown:2"]', { timeout: 10000 })
    // 候选里两张都在，且带序号 —— 只有一张的话，用户根本选不到第二张
    expect(await text(page, '[data-chat-picker]')).toContain('倒数日（2）')
    await click(page, '[data-pick="countdown:2"]')
    await page.waitForSelector('[data-chip="countdown:2"]', { timeout: 10000 })
    // 记账：也选第二张
    await page.type('[data-chat-input]', '@记账')
    await page.waitForSelector('[data-chat-picker] [data-pick="ledger:2"]', { timeout: 10000 })
    await click(page, '[data-pick="ledger:2"]')
    await page.waitForSelector('[data-chip="ledger:2"]', { timeout: 10000 })
    // 习惯：也选第二张（天数不同才能分开"读对了那张"与"回落成第一张"）
    await page.type('[data-chat-input]', '@习惯')
    await page.waitForSelector('[data-chat-picker] [data-pick="habit:2"]', { timeout: 10000 })
    expect(await text(page, '[data-chat-picker]')).toContain('习惯打卡（2）')
    await click(page, '[data-pick="habit:2"]')
    await page.waitForSelector('[data-chip="habit:2"]', { timeout: 10000 })

    await ask(page, '这三张各是什么')
    await page.waitForSelector('[data-role="assistant"][data-status="done"]', { timeout: 15000 })
    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    const messages = (sent[0].args as { messages: { role: string; content: string }[] }).messages
    expect(messages[0].content).toContain('体检：2026-12-20')
    expect(messages[0].content).toContain('体检挂号')
    expect(messages[0].content).toContain('冥想：已打卡 3 天')
    expect(messages[0].content, '不许把第一张的内容混进来').not.toContain('发版')
    expect(messages[0].content, '不许把第一张的账混进来').not.toContain('团建餐')
    expect(messages[0].content, '不许把第一张的打卡混进来').not.toContain('跑步')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('历史（左栏）：点开一条恢复气泡；删除要两步，删完列表真的空了', async () => {
    const errs: string[] = []
    const page = await open({
      history: [
        {
          id: 'conv-old',
          title: '上次聊的那件事',
          updatedAt: Math.floor(Date.now() / 1000),
          messages: [
            { role: 'user', content: '上次问的问题', ts: 1 },
            { role: 'assistant', content: '上次给的回答', ts: 1 },
            { role: 'system', content: '拼给模型的上下文', ts: 1 },
          ],
        },
      ],
    }, errs)
    // 历史面板已搬进左栏（PR-D）：清单是栏的，气泡仍是坞的
    await page.waitForSelector('[data-session="conv-old"]', { timeout: 10000 })
    await click(page, '[data-session="conv-old"]')
    await page.waitForFunction(
      () => (document.querySelector('[data-role="assistant"]')?.textContent ?? '').includes('上次给的回答'),
      { timeout: 10000 },
    )
    // system 是拼给模型的，不该出现在界面里
    expect(await text(page, '[data-chat-thread]')).not.toContain('拼给模型的上下文')

    await click(page, '[data-session="conv-old"] [data-chat-session-delete], [data-session="conv-old"] ~ .del, li:has([data-session="conv-old"]) .del')
    // 第一下只是待确认（与会议删稿同一手法），列表还在
    expect(await exists(page, '[data-session="conv-old"]')).toBe(true)
    await click(page, 'li:has([data-session="conv-old"]) .del')
    await page.waitForFunction(() => !document.querySelector('[data-session="conv-old"]'), { timeout: 10000 })
    const hist = await page.evaluate(
      () => (window as unknown as { __STUB_AI_HISTORY__: () => unknown[] }).__STUB_AI_HISTORY__(),
    )
    expect(hist, '盘上那条也要真的删掉').toEqual([])
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('F-58 历史工具回放：点开含工具调用/结果的会话，再发消息仍按标准工具协议带上', async () => {
    const errs: string[] = []
    const page = await open(
      {
        aiTools: true,
        history: [
          {
            id: 'conv-tools',
            title: '工具会话',
            updatedAt: Math.floor(Date.now() / 1000),
            messages: [
              { role: 'user', content: '上次加待办', ts: 1 },
              {
                role: 'assistant',
                content: '',
                ts: 1,
                toolCalls: [
                  { id: 'call-1', type: 'function', function: { name: 'todo_add', arguments: '{"text":"旧待办"}' } },
                ],
                toolSteps: [
                  {
                    id: 'call-1',
                    name: 'todo_add',
                    round: 1,
                    step: 'ok',
                    result: '已加：旧待办',
                    error: null,
                    args: { text: '旧待办' },
                  },
                ],
              },
              {
                role: 'user',
                content: '（工具结果）调用「加一条待办」：已加：旧待办',
                ts: 1,
                toolCallId: 'call-1',
              },
              { role: 'assistant', content: '加好了。', ts: 1 },
            ],
          },
        ],
      },
      errs,
    )
    await page.waitForSelector('[data-session="conv-tools"]', { timeout: 10000 })
    await click(page, '[data-session="conv-tools"]')
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('[data-role="assistant"]')].some((el) =>
          (el.textContent ?? '').includes('加好了。'),
        ),
      { timeout: 10000 },
    )
    // 历史回放把工具时间线也带回来
    expect(await exists(page, '[data-tool-steps]')).toBe(true)

    await expand(page)
    await ask(page, '再看看')
    await page.waitForFunction(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0) >= 1,
      { timeout: 15000 },
    )
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('[data-role="assistant"]')].some(
          (el) => el.getAttribute('data-status') === 'done' && (el.textContent ?? '').includes('桩回复'),
        ),
      { timeout: 15000 },
    )
    const raw = await page.evaluate(
      () =>
        (
          window as unknown as {
            __STUB_AI_LAST_MSGS_RAW__?: {
              role: string
              content: string
              tool_calls?: { id: string }[]
              tool_call_id?: string
              tool_steps?: unknown[]
            }[]
          }
        ).__STUB_AI_LAST_MSGS_RAW__ ?? [],
    )
    const asst = raw.find((m) => m.role === 'assistant' && m.tool_calls?.some((c) => c.id === 'call-1'))
    expect(asst, '刷新后仍能重建 assistant.tool_calls').toBeTruthy()
    expect(asst!.tool_steps?.length).toBe(1)
    const tool = raw.find((m) => m.role === 'tool' && m.tool_call_id === 'call-1')
    expect(tool?.content, '工具结果正文原样带回').toContain('已加：旧待办')
    expect(raw.filter((m) => m.role === 'user'), '投影工具结果已被标准协议替换，不再是普通 user').toHaveLength(2)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('布局编辑里不渲染坞（拖卡片时不该被它挡着）', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    expect(await exists(page, '[data-chat-bar]')).toBe(true)
    await page.evaluate(() => {
      const el = [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === '布局编辑')
      ;(el as HTMLElement).click()
    })
    await page.waitForFunction(() => document.querySelector('[data-chat-bar]') === null, { timeout: 10000 })
    expect(await exists(page, '[data-chat-panel]')).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('迟到的 ai_chat 响应不重新点亮停止：终态后的摘要仍不显示停止', async () => {
    const errs: string[] = []
    const page = await open({ chatDoneBeforeResolve: true }, errs)
    await expand(page)
    await ask(page, '这句会先结束')
    await page.waitForSelector('[data-role="assistant"][data-status="done"]', { timeout: 15000 })
    expect(await exists(page, '[data-chat-stop]')).toBe(false)

    await page.evaluate(async () => {
      const w = window as unknown as { __STUB_AI_CHAT_RESOLVE__?: (() => void) | null }
      if (typeof w.__STUB_AI_CHAT_RESOLVE__ !== 'function') throw new Error('ai_chat 响应没有释放口')
      w.__STUB_AI_CHAT_RESOLVE__()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    await page.type('[data-chat-input]', '下周交周报，周五前发老板')
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_SUMMARY_HANG__: boolean }).__STUB_AI_SUMMARY_HANG__ = true
    })
    await click(page, '[data-chat-summarize]')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-chat-stop]') !== null ||
        document.querySelector('[data-chat-summarize]')?.textContent?.includes('摘要中') === true,
      { timeout: 10000 },
    )
    expect(await exists(page, '[data-chat-stop]'), '已结束模型轮的迟到响应不能把停止带进摘要忙碌态').toBe(false)

    await page.evaluate(() => {
      const w = window as unknown as { __STUB_AI_SUMMARY_RELEASE__?: (() => void) | null }
      if (typeof w.__STUB_AI_SUMMARY_RELEASE__ !== 'function') throw new Error('摘要没有释放口')
      w.__STUB_AI_SUMMARY_RELEASE__()
    })
    await page.waitForSelector('[data-kind="summary"][data-status="done"]', { timeout: 15000 })
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('摘要忙碌态不冒充可停止的模型轮次：摘要中只禁用摘要按钮，不显示停止', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await expand(page)
    await page.type('[data-chat-input]', '下周交周报，周五前发老板')
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_SUMMARY_HANG__: boolean }).__STUB_AI_SUMMARY_HANG__ = true
    })

    await click(page, '[data-chat-summarize]')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-chat-stop]') !== null ||
        document.querySelector('[data-chat-summarize]')?.textContent?.includes('摘要中') === true,
      { timeout: 10000 },
    )
    expect(await exists(page, '[data-chat-stop]'), '摘要没有可取消的模型流，不能显示停止').toBe(false)
    expect(
      await page.evaluate(() => (document.querySelector('[data-chat-summarize]') as HTMLButtonElement).disabled),
    ).toBe(true)

    await page.evaluate(() => {
      const w = window as unknown as { __STUB_AI_SUMMARY_RELEASE__?: (() => void) | null }
      if (typeof w.__STUB_AI_SUMMARY_RELEASE__ !== 'function') throw new Error('摘要没有释放口')
      w.__STUB_AI_SUMMARY_RELEASE__()
    })
    await page.waitForSelector('[data-kind="summary"][data-status="done"]', { timeout: 15000 })
    expect(await exists(page, '[data-chat-stop]')).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('摘要（三期）：引用一张卡 → 走 ai_summarize 的 plain 档，气泡标「不保存」，不发 ai_chat', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await expand(page)
    await page.type('[data-chat-input]', '@便')
    await page.waitForSelector('[data-chat-picker] [data-pick]', { timeout: 10000 })
    await click(page, '[data-pick="sticky"]')
    await page.waitForSelector('[data-chip="sticky"]', { timeout: 10000 })

    await click(page, '[data-chat-summarize]')
    await page.waitForSelector('[data-kind="summary"][data-status="done"]', { timeout: 15000 })
    expect(await text(page, '[data-role="assistant"][data-kind="summary"]')).toContain('桩摘要：这三句是要点。')
    expect(await text(page, '[data-chat-summary-tag]')).toContain('不保存')

    const seen = await calls(page)
    expect(seen.filter((c) => c.cmd === 'ai_chat'), '摘要不是对话').toEqual([])
    const sent = seen.filter((c) => c.cmd === 'ai_summarize')
    expect(sent).toHaveLength(1)
    const args = sent[0].args as { providerId: string; text: string; style: string }
    expect(args.providerId).toBe('p1')
    expect(args.style).toBe('plain')
    expect(args.text).toContain('便签')
    expect(args.text).toContain('周五前把周报发给老板')
    // 摘要不落历史：只有 ai_chat 会 upsert history.json
    const hist = await page.evaluate(
      () => (window as unknown as { __STUB_AI_HISTORY__: () => unknown[] }).__STUB_AI_HISTORY__(),
    )
    expect(hist, '摘要不该写历史').toEqual([])
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('摘要（三期）：输入框里的一段字也能摘要，正文就是那段字', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await expand(page)
    await page.type('[data-chat-input]', '  下周交周报，周五前发老板  ')
    await click(page, '[data-chat-summarize]')
    await page.waitForSelector('[data-kind="summary"][data-status="done"]', { timeout: 15000 })

    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_summarize')
    expect(sent).toHaveLength(1)
    expect((sent[0].args as { text: string }).text).toBe('下周交周报，周五前发老板')
    // 用户看得到自己给的那段字（知道自己摘要的是什么），输入框已清空
    expect(await text(page, '[data-chat-thread]')).toContain('下周交周报，周五前发老板')
    expect(
      await page.evaluate(() => (document.querySelector('[data-chat-input]') as HTMLTextAreaElement).value),
    ).toBe('')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })
})

/**
 * 聊天任脊柱（改天换地 E1，2026-11-06）：AI 从"底部小坞"升成脊柱级**视图**。
 *
 * 只测三件只有端到端能证的事：① 左栏点「聊天」⇒ 全高面板、画布让位；② 切回
 * 「工作台」⇒ 原样回来（互斥可逆）；③ web 形态（无 AI 后端）⇒ 诚实占位而不是
 * 假输入框。窄窗 12 列由 layout.spec 的三档视口用例钉着（E1 的自适应改动正是
 * 被它抓出来的），这里只补一条 1440 回归。
 */
describe.skipIf(skip)('聊天任脊柱（E1）', () => {
  it('点「聊天」：对话撑满内容列、画布让位；切「工作台」后原样回来', async () => {
    const errs: string[] = []
    const page = await open({}, errs)

    // 工作台态：坞是 46px 底部输入条（不是全高面板）
    await page.waitForSelector('[data-chat-bar]', { timeout: 10000 })
    const barH = await page.evaluate(
      () => Math.round((document.querySelector('[data-chat-bar]') as HTMLElement).getBoundingClientRect().height),
    )
    expect(barH, '工作台态的坞是底部输入条').toBeLessThan(80)

    await click(page, '[data-mode="chat"]')
    await new Promise((r) => setTimeout(r, 600))
    const chatState = await page.evaluate(() => ({
      mode: !!document.querySelector('[data-chat-mode]'),
      panel: !!document.querySelector('[data-chat-panel]'),
      // 「画布让位」量的是**工作台那块画布**（`.stage` 的直接子级）—— F-15 P0 起 chat 视图
      // 右栏的产物面板里也有一个 `.grid`（它就是版面的另一个视图），用裸 `.cell` 会把
      // "右栏正显示版面"误判成"画布还在主区"
      grid: !!document.querySelector('.stage > .grid .cell'),
      window: !!document.querySelector('[data-artifact-panel]'),
      panelH: Math.round((document.querySelector('[data-chat-panel]') as HTMLElement)?.getBoundingClientRect().height ?? 0),
    }))
    expect(chatState.mode, 'chat 容器在').toBe(true)
    expect(chatState.panel, '全高对话面板在').toBe(true)
    expect(chatState.panelH, '面板撑满内容列（≥600px）').toBeGreaterThan(600)
    expect(chatState.grid, '画布让位').toBe(false)
    // 让位出去的那块版面没有消失：它在右栏产物里（P0 的"对话 + 右栏产物"两栏）
    expect(chatState.window, '右栏产物接手版面').toBe(true)

    // 切回来：画布回来、坞回底部形态（互斥可逆）
    await click(page, '[data-mode="workbench"]')
    await new Promise((r) => setTimeout(r, 600))
    expect(await exists(page, '.cell'), '画布回来了').toBe(true)
    expect(await exists(page, '[data-chat-bar]'), '坞回底部输入条').toBe(true)
    expect(await exists(page, '[data-chat-panel]'), '全高面板收起').toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('窄窗（1440）：左栏自动收起、画布拿回全宽（容器口径，12 列优先不回退）', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    const railHidden = await page.evaluate(() => {
      const rail = document.querySelector('.rail') as HTMLElement | null
      return rail ? getComputedStyle(rail).display === 'none' : null
    })
    // 容器口径：1440 视口 − 全局侧栏 212 − 会话栏 224 − 壳开销 64 − 余量 8 = 932 < 12 列档 1200 ⇒ 收起
    expect(railHidden, '1440 视口左栏自动收起（容器口径）').toBe(true)
    // 容器口径：断言舞台吃满 .content 容器（扣两侧内边距），不写死视口减数 ——
    // 全局侧栏上之后容器随侧栏宽自动缩，这条依旧成立。
    const { stageW, contentW } = await page.evaluate(() => {
      const stage = document.querySelector('.stage') as HTMLElement | null
      const content = document.querySelector('.content') as HTMLElement | null
      return {
        stageW: Math.round(stage?.getBoundingClientRect().width ?? 0),
        contentW: Math.round(content?.getBoundingClientRect().width ?? 0),
      }
    })
    expect(stageW, '舞台拿回全部容器宽（栏没偷宽度）').toBeGreaterThanOrEqual(contentW - 33)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('web 形态：点「聊天」给诚实占位，不摆假输入框', async () => {
    const errs: string[] = []
    // 不装 stub ⇒ isDesktop=false；`open(false)` 的 ai 配置也随之不带
    const page = await open({ desktop: false, ai: false }, errs)
    // 该 spec 的 open() 总是装 stub —— web 形态的判定需要它真的不在位：
    const reallyWeb = await page.evaluate(() => !('__TAURI_INTERNALS__' in window))
    if (!reallyWeb) {
      // 桩在位 ⇒ 这条用例的前提不成立（说明 open 的 desktop 选项没走通），如实失败
      throw new Error('web 形态前提不成立：stub 仍在位')
    }
    await click(page, '[data-mode="chat"]')
    await new Promise((r) => setTimeout(r, 500))
    const state = await page.evaluate(() => ({
      note: !!document.querySelector('[data-chat-web-note]'),
      noteText: document.querySelector('[data-chat-web-note]')?.textContent ?? '',
      fakeInput: !!document.querySelector('[data-chat-panel], [data-chat-bar]'),
    }))
    expect(state.note, '占位面板在').toBe(true)
    expect(state.noteText).toContain('桌面')
    expect(state.noteText).toContain('密钥')
    expect(state.fakeInput, 'web 态没有假的输入框').toBe(false)
    await click(page, '[data-mode="workbench"]')
    await new Promise((r) => setTimeout(r, 500))
    expect(await exists(page, '.cell'), '切回工作台画布在').toBe(true)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('composer 控件行（E2）：模型名常在；引用一张卡后显示上下文用量与可读卡数', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await expand(page)
    // 模型名：配置里唯一的 provider 的名字/型号要说在明处
    await page.waitForSelector('[data-chat-model]', { timeout: 10000 })
    expect(await text(page, '[data-chat-model]')).toContain('gpt-4o-mini')
    // 没引用卡片时不显示上下文/权限两枚（不占地方，不显示空信息）
    expect(await exists(page, '[data-chat-ctx]')).toBe(false)

    // 引用那张待办卡：控件行给出「已用 X / 2000」与「本次可读 1 张卡」
    await page.type('[data-chat-input]', '@')
    await page.waitForSelector('[data-chat-picker] [data-pick]', { timeout: 10000 })
    await click(page, '[data-chat-picker] [data-pick]')
    await new Promise((r) => setTimeout(r, 300))

    const ctx = await text(page, '[data-chat-ctx]')
    expect(ctx, '上下文用量形如「上下文 N/2000」').toMatch(/^上下文 \d+\/2000$/)
    const n = Number(ctx.replace('上下文 ', '').split('/')[0])
    expect(n, '用量是正数（引用块不是空的）').toBeGreaterThan(0)
    expect(await text(page, '[data-chat-perm]')).toContain('本次可读 1 张卡')
    // 与判定层同源（§12.63 的两颗钉子）：用量 = contextBlock 的真实长度，
    // 这里借 chip 的 aria 断言"可读卡数"与实际引用数一致
    expect(await exists(page, '[data-chat-chips] .chip'), '引用 chip 在').toBe(true)
    await click(page, '[data-chat-chips] .chip')
    await new Promise((r) => setTimeout(r, 300))
    expect(await exists(page, '[data-chat-ctx]'), '移除 chip = 收权，控件行收回用量显示').toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('思考档位（E3）：默认 off（不改老行为）；选「深」后档位随请求发出去', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await expand(page)
    const before = await page.$eval('[data-chat-thinking]', (el) => {
      const s = el as HTMLSelectElement
      return { value: s.value, label: s.options[s.selectedIndex]?.textContent ?? '' }
    })
    expect(before.value, '默认档 = 不加指令（E2 之前的行为逐字不变）').toBe('off')
    expect(before.label).toBe('默认')

    await page.select('[data-chat-thinking]', 'high')
    await ask(page, '在吗')
    await new Promise((r) => setTimeout(r, 600))
    const chat = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(chat, '发了一条').toHaveLength(1)
    expect(chat[0].args.thinking, '档位到 Rust 那一侧').toBe('high')
    // 没挂文件时也发空数组：Rust 那边只有"有/没有附件"两种，不靠字段缺失来猜
    expect(chat[0].args.attachments, '没文件就是空数组').toEqual([])
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('添加文件（E3）：正文只走 attachments、不混进消息与历史；chip 点一下即移除', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await expand(page)
    const dir = mkdtempSync(join(tmpdir(), 'modulo-e3-'))
    const file = join(dir, 'e3-note.md')
    writeFileSync(file, '# 周报要点\n- 交付 A\n- 交付 B', 'utf8')

    // 断言时转成 ElementHandle<HTMLInputElement>：`page.$` 只回 ElementHandle<Element>，
// 而 uploadFile 只挂在 HTMLInputElement 那个句柄上（CI 的类型检查抓的正是这一处）
    const input = (await page.waitForSelector('[data-chat-file]', { timeout: 10000 })) as
      | ElementHandle<HTMLInputElement>
      | null
    expect(input, '文件选择框在（藏起来但存在）').toBeTruthy()
    await input!.uploadFile(file)
    await page.waitForSelector('[data-chat-files] .file', { timeout: 10000 })
    expect(await text(page, '[data-chat-files-note]'), '控件行报出挂了几份').toContain('1 个文件')
    expect(await text(page, '[data-chat-files] .file')).toContain('e3-note.md')

    await ask(page, '按这份文件列要点')
    await new Promise((r) => setTimeout(r, 600))
    const chat = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(chat).toHaveLength(1)
    const att = chat[0].args.attachments as { name: string; content: string }[]
    expect(att, '附件一份').toHaveLength(1)
    expect(att[0].name).toBe('e3-note.md')
    expect(att[0].content).toContain('交付 A')

    // 纪律 4：文件正文只走 attachments —— 不进消息体（气泡）、更不进历史
    const msgs = chat[0].args.messages as { role: string; content: string }[]
    expect(msgs.some((m) => m.content.includes('交付 A')), '正文不该混进消息体').toBe(false)
    const hist = await page.evaluate(() => {
      const fn = (window as unknown as { __STUB_AI_HISTORY__: () => { messages: { content: string }[] }[] })
        .__STUB_AI_HISTORY__
      return fn()
    })
    expect(hist[0].messages.some((m) => m.content.includes('交付 A')), '历史里也不该有正文').toBe(false)

    // chip 点一下即移除；控件行的附件摘要随之消失（不显示空信息）
    await click(page, '[data-chat-files] .file')
    await page.waitForFunction(() => !document.querySelector('[data-chat-files]'), { timeout: 5000 })
    expect(await exists(page, '[data-chat-files-note]'), '没文件就不显示摘要').toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('资料（PR-F1）：导入 → 知识库页列出且**重启还在** → `@` 引用进 system → 两步移除', async () => {
    const errs: string[] = []
    // 资料住在「知识库」页（2026-11-29 从会话栏整段迁出）：会话栏只留会话与技能。
    // 知识库是**一级目的地**，不再受会话栏那条 `clientW ≥ 1712` 的常驻口径约束。
    const page = await open({ wide: true }, errs)
    await gotoKnowledge(page)
    await page.waitForSelector('[data-doc-file]', { timeout: 10000 })
    const dir = mkdtempSync(join(tmpdir(), 'modulo-kb-'))
    const file = join(dir, '验收清单.md')
    writeFileSync(file, '# 验收清单\n- 交付 A\n- 交付 B', 'utf8')

    const input = (await page.waitForSelector('[data-doc-file]', { timeout: 10000 })) as
      | ElementHandle<HTMLInputElement>
      | null
    expect(input, '导入按钮背后的文件框在').toBeTruthy()
    await input!.uploadFile(file)
    await page.waitForSelector('[data-doc]', { timeout: 10000 })
    expect(await text(page, '[data-doc]')).toContain('验收清单.md')
    // F-37：桌面端资料写入走 Rust 命令（knowledge_add），不再经 write_doc 落 knowledge 键
    const kCalls = await calls(page)
    expect(kCalls.some((c) => c.cmd === 'knowledge_add'), '导入应经 knowledge_add').toBe(true)
    expect(
      kCalls.some((c) => c.cmd === 'write_doc' && c.args.name === 'modulo.knowledge.v1'),
      '资料落盘不应再经 write_doc',
    ).toBe(false)

    // **唯一宿主**断言（reviewer I-3，2026-11-29）：资料在 DOM 里只能有一份。
    // 会话栏若还留着资料节，它用 v-show 隐藏 —— `querySelector` 照样命中那一枚隐藏副本，
    // Chrome 取 display:none 元素的 innerText 会回退到 textContent（仍有字）⇒ 断言假绿。
    // 这一条把「同选择器一义多主」钉死。
    expect(await page.evaluate(() => document.querySelectorAll('[data-doc]').length)).toBe(1)
    expect(await exists(page, '.rail [data-doc]'), '会话栏里不该还有资料节点').toBe(false)

    // 点开看到的就是喂给模型的那一段（不是全文的另一种样子）
    await click(page, '[data-doc]')
    await page.waitForSelector('[data-doc-preview]', { timeout: 5000 })
    expect(await text(page, '[data-doc-preview]')).toContain('交付 A')

    // 聊天里 @ 到它：候选里资料排在最前，第一条就是
    //（坞只在**画布页**在场 —— 知识库页上没有对话坞，先回工作台）
    await enterWorkbench(page)
    await page.waitForSelector('[data-chat-bar], [data-chat-panel]', { timeout: 15000 })
    await expand(page)
    await page.type('[data-chat-input]', '@')
    await page.waitForSelector('[data-chat-picker] [data-pick]', { timeout: 10000 })
    const labels = await page.$$eval('[data-chat-picker] [data-pick]', (els) =>
      els.map((e) => e.textContent?.trim() ?? ''),
    )
    expect(labels.join(' | '), '候选里有这份资料').toContain('验收清单.md')
    await click(page, '[data-chat-picker] [data-pick]')
    await new Promise((r) => setTimeout(r, 200))
    expect(await text(page, '[data-chat-chips]')).toContain('验收清单.md')
    // 权限行要把资料那一档说出来（卡片 400 / 资料 1200，两个上限不同源）
    expect(await text(page, '[data-chat-perm]')).toContain('1 份资料')

    await ask(page, '按资料列要点')
    await new Promise((r) => setTimeout(r, 600))
    const chat = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(chat).toHaveLength(1)
    const msgs = chat[0].args.messages as { role: string; content: string }[]
    expect(msgs[0].role).toBe('system')
    expect(msgs[0].content, '资料正文进了 system 块').toContain('交付 A')

    // ★ 这一条是"资料库"与"一次性附件"的分界：落盘了，reload 之后还在
    //（漏登记 DATA_KEYS 的症状就是这里写着一份、重启后一份都不见）
    await page.reload({ waitUntil: 'networkidle2' })
    await gotoKnowledge(page)
    await page.waitForSelector('[data-doc]', { timeout: 15000 })
    expect(await text(page, '[data-doc]'), '重启后资料还在').toContain('验收清单.md')

    // 两步移除：第一次只标记，第二次才真删
    //（删按钮是 `[data-doc]` 的**兄弟**不是子节点 —— 选择器按 aria-label 前缀找）
    await click(page, '[aria-label^="移除资料"]')
    await new Promise((r) => setTimeout(r, 200))
    expect(await exists(page, '[data-doc]'), '第一次点击不删').toBe(true)
    await click(page, '[aria-label^="移除资料"]')
    await page.waitForFunction(() => !document.querySelector('[data-doc]'), { timeout: 5000 })
    expect((await calls(page)).some((c) => c.cmd === 'knowledge_remove'), '移除走 knowledge_remove').toBe(true)
    expect(
      (await calls(page)).some((c) => c.cmd === 'write_doc' && c.args.name === 'modulo.knowledge.v1'),
      '移除不应回落 write_doc',
    ).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('资料（PR-F1）：非 UTF-8 的文件当场拒收 —— 不静默入库一屏乱码', async () => {
    const errs: string[] = []
    const page = await open({ wide: true }, errs)
    await gotoKnowledge(page)
    await page.waitForSelector('[data-doc-file]', { timeout: 10000 })
    const dir = mkdtempSync(join(tmpdir(), 'modulo-kb-'))
    const file = join(dir, 'gbk-note.txt')
    // GBK 的「中文」四个字节：D6 D0 B9 FA。按 UTF-8 解码时每个坏字节都变成 U+FFFD，
    // `File.text()` **不抛错** —— 不设这道闸门，入库的就是一屏「�」，
    // 而界面全程显示「这是你的文件内容」。
    writeFileSync(file, Buffer.from([0xd6, 0xd0, 0xb9, 0xfa]))

    const input = (await page.waitForSelector('[data-doc-file]', { timeout: 10000 })) as
      | ElementHandle<HTMLInputElement>
      | null
    expect(input, '文件框在').toBeTruthy()
    await input!.uploadFile(file)
    await page.waitForSelector('[data-doc-notice]', { timeout: 10000 })
    expect(await text(page, '[data-doc-notice]')).toContain('不是 UTF-8 文本')
    expect(await exists(page, '[data-doc]'), '没入库').toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('定时任务（PR-F2）：到点真的跑；错过如实记；停用落盘', async () => {
    const errs: string[] = []
    // 任务时间 = 现在 +1 分钟：对表节奏是 60s，任意一分钟里必有一次 tick 与它相等
    const plus1 = new Date(Date.now() + 60_000)
    const hm = `${String(plus1.getHours()).padStart(2, '0')}:${String(plus1.getMinutes()).padStart(2, '0')}`
    const page = await open(
      {
        wide: true,
        cron: {
          tasks: [
            { id: 'c1', prompt: '把今天的要点写成一句话', time: hm, providerId: 'p1', enabled: true, createdAt: 0 },
            // 早已过点且今天没跑过 ⇒ 第一次对表就该记「错过」，不用等
            { id: 'c2', prompt: '早就过了的点', time: '00:01', providerId: 'p1', enabled: true, createdAt: 0 },
            // 「看全文」用：一条早已跑完、带着会话 id 的记录（那次对话由下面的 history 种子提供）。
            // - **enabled: false**：停用任务既不 due 也不记「错过」，与跑批时刻无关 —— 否则
            //   过点之后 tick() 会补一条更晚的「错过」，lastRun 取到的就不是这条带 convId 的了
            //   （CI 首跑就这样红过：本机 04:00 时 08:00 还没到 ⇒ 假绿，CI 20:27 就复现）。
            // - time 取 00:01 也是刻意的：让本机每次跑都处在「已过点」这一条件里，与 CI 同形。
            { id: 'c3', prompt: '昨天那次报告', time: '00:01', providerId: 'p1', enabled: false, createdAt: 0 },
          ],
          runs: [
            {
              id: 'r3',
              taskId: 'c3',
              at: Math.floor(Date.now() / 1000) - 3600,
              status: 'ok',
              text: '上次的结果摘要',
              convId: 'conv-cron',
            },
          ],
        },
        // 「看全文」的目标对话本身（reviewer I-1：只断按钮存在挡不住顺序回归 —— 顺序反了切过去是空对话）
        history: [
          {
            id: 'conv-cron',
            title: '那次定时任务',
            updatedAt: Math.floor(Date.now() / 1000),
            messages: [
              { role: 'user', content: '昨天的日报', ts: 1 },
              { role: 'assistant', content: '这是那次定时任务的全文', ts: 1 },
            ],
          },
        ],
      },
      errs,
    )
    // **唯一宿主**断言（2026-11-29 迁页）：定时只有一个 DOM 宿主（定时页），会话栏上那份已迁走。
    // 宽屏下会话栏常驻（clientW ≥ 1712），若它还留着定时节 —— 哪怕 v-show 隐藏 —— 这里也会命中。
    for (const sel of ['[data-cron-page]', '[data-cron-add]', '[data-cron-task]', '[data-cron-status]']) {
      expect(await exists(page, sel), `会话栏不该还有定时入口 ${sel}`).toBe(false)
    }
    // 定时任务只有一个 DOM 宿主（定时页，2026-11-29 从会话栏迁出）⇒ 先跳过去再断言
    await gotoCron(page)

    // 同一选择器一义多主会让 E2E 只取第一枚（假绿）⇒ DOM 里定时任务只能有一份
    expect(await page.evaluate(() => document.querySelectorAll('[data-cron-task]').length)).toBe(3)

    // 错过语义先到（同步路径，不等分钟翻转）
    await page.waitForFunction(
      () => document.querySelector('[data-cron-status="c2"]')?.textContent?.includes('错过') ?? false,
      { timeout: 15000, polling: 1000 },
    )
    // 到点执行：跑完的判据是 done 帧（不是 invoke 返回）
    await page.waitForFunction(
      () => document.querySelector('[data-cron-status="c1"]')?.textContent?.includes('跑完') ?? false,
      { timeout: 110_000, polling: 2000 },
    )
    const chat = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    // 「智囊笔」（第三十九笔）：messages = [system 只读简报, user 提示词] —— user 那条才是任务；
    // system 块必须带只读边界（定时任务无人值守，不写盘）。
    const msgOf = (c: (typeof chat)[number]) => c.args.messages as { role?: string; content: string }[]
    const sent = chat.find((c) => msgOf(c).some((m) => m.role === 'user' && m.content === '把今天的要点写成一句话'))
    expect(sent, '到点真的按任务的提示词发了 ai_chat').toBeTruthy()
    const sys = msgOf(sent!).find((m) => m.role === 'system')
    expect(sys, 'system 块随带版面简报').toBeTruthy()
    expect(sys!.content, '简报钉住只读边界').toContain('@@act')
    expect(
      msgOf(sent!).filter((m) => m.role === 'user'),
      '任务提示词只有一条 user',
    ).toHaveLength(1)

    // 展开行看到的是那次对话的结果原文（不是另一种全文的样子）
    await click(page, '[data-cron-task="c1"]')
    await page.waitForSelector('[data-cron-run-preview]', { timeout: 5000 })
    expect(await text(page, '[data-cron-run-preview]')).toContain('桩回复')

    // 「看全文」真的能到那次对话（reviewer I-1）：顺序反了（先 load 再切页）时对话坞还没挂载、
    // watcher 没注册，切过去是一页**空对话** —— 所以这里必须真的点、真的读到那次对话的正文，
    // 光断言按钮存在挡不住顺序回归。
    await click(page, '[data-cron-task="c3"]')
    await page.waitForSelector('[data-cron-run-open="c3"]', { timeout: 5000 })
    await click(page, '[data-cron-run-open="c3"]')
    await page.waitForSelector('[data-chat-thread]', { timeout: 15000 })
    await page.waitForFunction(
      () => document.querySelector('[data-chat-thread]')?.textContent?.includes('这是那次定时任务的全文') ?? false,
      { timeout: 15000, polling: 500 },
    )
    expect(await exists(page, '[data-chat-load-error]'), '读到了就不该有会话层错误').toBe(false)
    // 回定时页继续后面的停用 / 落盘断言（目的地是内存态，reload 后也要重新跳）
    await gotoCron(page)
    await page.waitForSelector('[data-cron-status="c1"]', { timeout: 15000 })

    // 停用 + 运行记录都落盘：reload 后还在（漏登记 DATA_KEYS 的症状就是"重启就没了"）
    await click(page, '[data-cron-toggle="c1"]')
    await new Promise((r) => setTimeout(r, 300))
    await page.reload({ waitUntil: 'networkidle2' })
    await enterWorkbench(page)
    // 目的地是内存态、不落盘 ⇒ reload 后回到工作台，得重新跳一次定时页
    await gotoCron(page)
    await page.waitForSelector('[data-cron-status="c1"]', { timeout: 15000 })
    expect(await text(page, '[data-cron-status="c1"]'), '运行记录落盘了').toContain('跑完')
    // 停用态的行 class 是 `.cp-line` + `off` 修饰（新组件自己的形状，不是会话栏那份的 `.doc-line`）
    const off = await page.$eval('[data-cron-task="c1"]', (el) => el.closest('.cp-line')?.classList.contains('off') ?? false)
    expect(off, '停用状态落盘了').toBe(true)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 150_000)

  /**
   * 定时页的**网页形态**（2026-11-29，§5.2 裁决）：网页版没有模型服务通道（`ai_chat` 是
   * Tauri IPC），到点不会触发 ⇒ 这里**整块不摆**任务列表 / 运行记录 / 看全文入口，
   * 只留一句诚实说明。
   *
   * 为什么种子写**裸键** `modulo.cron.v1`：网页版没有 Tauri 壳，走 `browserStorage()`，
   * 键就是裸的（桌面壳那条 `modulo.__stubdoc.*` 是桩的 IPC 落地键，网页版读不到）。
   * 拿桌面那条键喂 ⇒ 应用读不到任务，"不摆任务"这条断言就成了假绿。
   *
   * 这条钉的是**诚实性**：数据在、页面不装作能跑。
   */
  it('定时页（网页形态）：任务数据在，但整块不摆 —— 只留一句诚实说明', async () => {
    const errs: string[] = []
    const page = await open(
      {
        desktop: false,
        cronWeb: {
          tasks: [
            { id: 'w1', prompt: '网页版也看得到我', time: '09:00', providerId: 'p1', enabled: true, createdAt: 0 },
          ],
          runs: [],
        },
      },
      errs,
    )
    // 该 spec 的 open() 默认装桌面桩；web 形态的前提是它**不在位**
    const reallyWeb = await page.evaluate(() => !('__TAURI_INTERNALS__' in window))
    expect(reallyWeb, 'web 形态前提成立（桩不在位）').toBe(true)

    await gotoCron(page)

    // ① 数据确实在（钉"数据在、页面不摆"这半句）
    const stored = await page.evaluate(() => {
      const raw = localStorage.getItem('modulo.cron.v1')
      const doc = raw ? (JSON.parse(raw) as { tasks?: unknown[] }) : null
      return { count: doc?.tasks?.length ?? 0 }
    })
    expect(stored.count, '网页版确实读到了那份任务').toBe(1)

    // ② 诚实说明在
    expect(await exists(page, '[data-cron-web-note]'), '诚实说明在').toBe(true)
    const note = await text(page, '[data-cron-web-note]')
    expect(note).toContain('桌面版')
    expect(note).toContain('不会触发')

    // ③ 任务列表 / 运行记录 / 看全文入口 / 建任务入口：一个都不摆
    for (const sel of ['[data-cron-task]', '[data-cron-status]', '[data-cron-run-open]', '[data-cron-add]']) {
      expect(await exists(page, sel), `网页版不该摆 ${sel}`).toBe(false)
    }

    // ④ 不得说"到点自动跑"（网页版到点不会跑）
    expect(await text(page, '[data-cron-page]')).not.toContain('到点自动跑')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('工作流（PR-F3）：两步真跑；第二步带着第一步的产出；结果与流程都落盘', async () => {
    const errs: string[] = []
    const page = await open(
      {
        wide: true,
        workflow: {
          flows: [
            {
              id: 'w1',
              name: '搜集再归纳',
              steps: [
                { id: 's1', prompt: '先搜一搜这个主题' },
                { id: 's2', prompt: '再归纳成三条' },
              ],
              providerId: 'p1',
              createdAt: 0,
            },
          ],
          runs: [],
        },
      },
      errs,
    )

    // 栏里的「工作流」节（窄窗栏是收起来的 ⇒ 必须 wide）
    await page.waitForSelector('[data-wf-flow="w1"]', { timeout: 15000 })
    expect(await text(page, '[data-wf-status="w1"]')).toContain('等第一次')

    await click(page, '[data-wf-run="w1"]')
    // 跑完的判据是 done 帧（不是 invoke 返回）—— 与定时任务同一口径
    await page.waitForFunction(
      () => document.querySelector('[data-wf-status="w1"]')?.textContent?.includes('跑完') ?? false,
      { timeout: 30000, polling: 500 },
    )

    const chat = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(chat, '两步 = 两次模型调用').toHaveLength(2)
    const first = chat[0].args.messages as { role: string; content: string }[]
    const second = chat[1].args.messages as { role: string; content: string }[]
    // 首条是 system（@@act 说明），用户提示词在 role:'user' 那条里 —— 不能拿 `[0]` 当提示词
    const firstUser = first.filter((m) => m.role === 'user').map((m) => m.content).join('\n')
    const secondUser = second.filter((m) => m.role === 'user').map((m) => m.content).join('\n')
    expect(firstUser, '第一步只带自己的提示词').toBe('先搜一搜这个主题')
    expect(secondUser, '第二步带着自己的提示词').toContain('再归纳成三条')
    expect(secondUser, '第二步带着第一步的产出（链条靠这个串起来）').toContain('桩回复：收到。')

    // 展开看每一步的结果
    await click(page, '[data-wf-flow="w1"]')
    await page.waitForSelector('[data-wf-step-result="0"]', { timeout: 5000 })
    expect(await text(page, '[data-wf-step-result="0"]')).toContain('桩回复')
    expect(await text(page, '[data-wf-step-result="1"]')).toContain('桩回复')

    // 落盘：reload 后流程与运行记录都还在（漏登记 DATA_KEYS 的症状就是"重启就没了"）
    await page.reload({ waitUntil: 'networkidle2' })
    await enterWorkbench(page)
    await page.waitForSelector('[data-wf-status="w1"]', { timeout: 15000 })
    expect(await text(page, '[data-wf-status="w1"]'), '运行记录落盘了').toContain('跑完')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  it('AI 动手（第十二笔）：动作只是提议 —— 点「照做」才摆卡 / 记待办；坏行说人话；裸动作行不露给用户', async () => {
    const errs: string[] = []
    const reply = [
      '好，我给你摆一张便签，再记一条待办。',
      '@@act {"type":"addCard","moduleId":"sticky"}',
      '@@act {"type":"todo.add","text":"买牛奶"}',
      '@@act {"type":"canvas.clear"}',
    ].join('\n')
    // v1.2 起「照做」会**自动续一轮**（工具结果回喂）—— 用回复序列让续轮收到一句收尾，
    // 否则单句桩会把同一批动作再提议一遍（多出一个残留的「算了」，本用例第二阶段会踩）
    const page = await open({ replies: [reply, '都办好了。'] }, errs)
    await expand(page)
    const before = await page.evaluate(() => document.querySelectorAll('.cell').length)
    await ask(page, '帮我安排一下')

    await page.waitForSelector('[data-ai-acts]', { timeout: 15000 })
    // 正文里没有裸动作行（剥干净），提议块列的是人话
    expect(await text(page, '[data-role="assistant"]'), '裸动作行不该露给用户').not.toContain('@@act')
    expect(await text(page, '[data-ai-act]')).toBe('摆一张「便签」卡')
    expect(await text(page, '[data-ai-acts] ul li:nth-child(2)')).toBe('加一条待办：买牛奶')
    // 不会做的动作如实说（不静默丢）
    expect(await text(page, '[data-ai-act-bad]')).toContain('还不会')
    // 能力说明真的进了 system（模型得知道能动手）
    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    const sys = (sent[0].args.messages as { role: string; content: string }[])[0]
    expect(sys.role).toBe('system')
    expect(sys.content).toContain('@@act')
    // 还没点「照做」：版面一动不动（AI 永不直接写）
    expect(await page.evaluate(() => document.querySelectorAll('.cell').length), '没点照做就不该动').toBe(before)

    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    expect(await text(page, '[data-ai-acts-note]')).toContain('Ctrl+Z')
    await page.waitForFunction(
      (n: number) => document.querySelectorAll('.cell').length === n + 1,
      { timeout: 10000 },
      before,
    )
    // 待办真的落盘（走既有写入口；卡内容写入有 300ms 防抖 ⇒ 等条件不猜时间）
    await page.waitForFunction(
      () => (localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '').includes('买牛奶'),
      { timeout: 10000 },
    )
    // 「算了」那条路：不写任何东西。
    // 序列优先于单句 ⇒ 第二阶段要**同时**清掉序列、再设单句回复（否则这句没人读）
    await page.evaluate((r: string) => {
      const w = window as unknown as { __STUB_AI_REPLY__: string; __STUB_AI_REPLIES__: string[] | null }
      w.__STUB_AI_REPLIES__ = null
      w.__STUB_AI_REPLY__ = r
    }, '@@act {"type":"addCard","moduleId":"clock"}')
    const after = await page.evaluate(() => document.querySelectorAll('.cell').length)
    await ask(page, '再来一张')
    await page.waitForSelector('[data-ai-act-skip]', { timeout: 15000 })
    await click(page, '[data-ai-act-skip]')
    await page.waitForFunction(() => !document.querySelector('[data-ai-act-skip]'), { timeout: 10000 })
    expect(await page.evaluate(() => document.querySelectorAll('.cell').length), '「算了」不该写').toBe(after)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  it('AI 动手 v1.1（第十三笔）：便签追加不覆盖 / 倒数日设定 / 习惯打卡（幂等）', async () => {
    const errs: string[] = []
    const reply = [
      '好，都记下了。',
      '@@act {"type":"sticky.append","text":"还有一件事：周会纪要"}',
      '@@act {"type":"countdown.set","label":"发版","date":"2026-12-01"}',
      '@@act {"type":"habit.check"}',
      '@@act {"type":"habit.check"}',
    ].join('\n')
    // 同第十二笔：照做后的自动续轮要有单独的收尾句（单句桩会把同一批动作再提议一遍）
    const page = await open({ replies: [reply, '都记下了，没别的了。'] }, errs)
    await expand(page)
    await ask(page, '帮我记几件事')
    await page.waitForSelector('[data-ai-act-run]', { timeout: 15000 })
    expect(await text(page, '[data-ai-acts] ul li:nth-child(1)')).toBe('往便签里加一段：还有一件事：周会纪要')
    expect(await text(page, '[data-ai-acts] ul li:nth-child(2)')).toBe('把倒数日设成「发版 · 2026-12-01」')
    expect(await text(page, '[data-ai-acts] ul li:nth-child(4)')).toBe('给习惯卡打上今天的卡')

    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    const today = new Date()
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    await page.waitForFunction(
      (day: string) => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? ''
        return raw.includes('周会纪要') && raw.includes('2026-12-01') && raw.includes(day)
      },
      { timeout: 10000 },
      iso,
    )
    const stored = (await page.evaluate(() =>
      JSON.parse(localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '{}'),
    )) as { sticky?: string; countdown?: { label?: string; date?: string }; habit?: { days?: string[] } }
    // 追加不覆盖：原句还在、新句在后（便签是用户的原文，AI 只往上添）
    expect(stored.sticky).toBe('周五前把周报发给老板\n还有一件事：周会纪要')
    expect(stored.countdown).toMatchObject({ label: '发版', date: '2026-12-01' })
    // 幂等：连发两个 habit.check，今天只算一天
    expect((stored.habit?.days ?? []).filter((d) => d === iso)).toHaveLength(1)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  it('AI 动手 v1.11（第四十一笔）：跨卡批处理 —— 一次勾掉一串待办；没有待办的那张安静跳过', async () => {
    const errs: string[] = []
    // titles 逐条精确匹配、纯层折成 instanceIds（判定层已穷举 0/多命中/重复/超上限，这里只证端到端）
    const reply = ['好，这批都勾掉。', '@@act {"type":"todo.done_many","titles":["待办","便签"]}'].join('\n')
    // 同前几笔：照做后的自动续轮要有单独的收尾句
    const page = await open({ replies: [reply, '勾完了，没别的了。'] }, errs)
    await expand(page)
    await ask(page, '把待办和便签上的事都处理掉')
    await page.waitForSelector('[data-ai-act-run]', { timeout: 15000 })
    expect(await text(page, '[data-ai-acts] ul li:nth-child(1)')).toBe('一次勾掉 2 条待办')

    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    // 写入走防抖（cardData-write）：等盘上那条真的翻了再读，别读中间帧
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '{}'
        const d = JSON.parse(raw) as { todos?: { id: string; done: boolean }[] }
        return (d.todos ?? []).some((x) => x.id === 't1' && x.done)
      },
      { timeout: 10000 },
    )
    const stored = (await page.evaluate(() =>
      JSON.parse(localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '{}'),
    )) as { todos?: { id: string; done: boolean }[]; sticky?: string }
    // 待办卡上那条真被勾掉了
    expect(stored.todos?.find((x) => x.id === 't1')?.done, '那张待办被勾掉了').toBe(true)
    // 便签上没有待办 —— 批量不报错、也不碰便签的原文
    expect(stored.sticky, '便签是用户原文，批量不碰它').toBe('周五前把周报发给老板')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  it('AI 动手 v1.11 补（第四十一笔）：批量里有一个标题对不上 ⇒ 整条坏行，一条都不执行', async () => {
    const errs: string[] = []
    const reply = ['试试这批。', '@@act {"type":"todo.done_many","titles":["待办","没有这张卡"]}'].join('\n')
    const page = await open({ replies: [reply, '那先算了。'] }, errs)
    await expand(page)
    await ask(page, '把待办和不存在的那张都勾掉')
    await page.waitForSelector('[data-ai-act-bad]', { timeout: 15000 })
    expect(await text(page, '[data-ai-act-bad]')).toContain('整条不执行')
    // 整条不执行 ⇒ 没有任何可运行的行，「照做」按钮根本不该出现
    expect(await exists(page, '[data-ai-act-run]'), '坏行没有照做按钮').toBe(false)
    const stored = (await page.evaluate(() =>
      JSON.parse(localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '{}'),
    )) as { todos?: { id: string; done: boolean }[] }
    // 连那条**对得上**的待办也没被勾 —— 批量 ≠ 猜，猜一半不如整条不执行
    expect(stored.todos?.find((x) => x.id === 't1')?.done, '整条不执行，一条都没动').toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  it('AI 动手 v1.2（第十四笔）：agent 循环 —— 照做后结果自动回喂、模型接着收尾（全线可见，无第二个人工动作）', async () => {
    const errs: string[] = []
    const replies = [
      '好，我先摆一张便签。\n@@act {"type":"addCard","moduleId":"sticky"}',
      '摆好了，都办完了。',
    ]
    const page = await open({ replies }, errs)
    await expand(page)
    await ask(page, '帮我摆张便签')
    await page.waitForSelector('[data-ai-act-run]', { timeout: 15000 })
    await click(page, '[data-ai-act-run]')

    // 自动续轮：工具结果小条出现 + 第二轮的回复渲染出来（中间没有人再点任何东西）
    await page.waitForSelector('[data-chat-tool-note]', { timeout: 15000 })
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('[data-role="assistant"]')].some((el) =>
          el.textContent?.includes('都办完了'),
        ),
      { timeout: 15000 },
    )
    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(sent, '照做之后自动续了一轮 = 两次模型调用').toHaveLength(2)
    const last = sent[1].args.messages as { role: string; content: string }[]
    expect(last.at(-1)?.role, '回喂走的是 user 消息（协议只有三种角色）').toBe('user')
    expect(last.at(-1)?.content).toContain('（工具结果）')
    expect(last.at(-1)?.content).toContain('摆一张「便签」卡：成功')
    // 工具结果不装成用户气泡：用户气泡（.bubble）只有最初那一句
    const bubbles = await page.evaluate(() =>
      [...document.querySelectorAll('[data-role="user"] .bubble')].map((el) => (el as HTMLElement).innerText),
    )
    expect(bubbles).toHaveLength(1)
    expect(bubbles[0]).toContain('帮我摆张便签')
    // 续轮回复里没有新提议 ⇒ 也没有新按钮
    expect(await exists(page, '[data-ai-act-run]'), '都办完了就不该再有提议').toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  it('AI 记忆（第十五笔）：「记住」照做后落盘，且从下一轮起常驻 system 块', async () => {
    const errs: string[] = []
    const replies = [
      '好，我记下。\n@@act {"type":"memory.add","text":"用户偏好四象限"}',
      '记下了。',
    ]
    const page = await open({ replies }, errs)
    await expand(page)
    await ask(page, '记住：我偏好四象限')
    await page.waitForSelector('[data-ai-act-run]', { timeout: 15000 })
    expect(await text(page, '[data-ai-act]')).toBe('记住：用户偏好四象限')
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    // 落盘（漏登记 DATA_KEYS 的症状是"记得住、重启就忘"）
    await page.waitForFunction(
      () => (localStorage.getItem('modulo.__stubdoc.modulo.memory.v1') ?? '').includes('用户偏好四象限'),
      { timeout: 10000 },
    )
    // F-36：桌面端记忆写入走 Rust 命令（memory_add），不再经通用 write_doc 落 memory 键
    const memCalls = await calls(page)
    expect(
      memCalls.some(
        (c) =>
          c.cmd === 'memory_add' &&
          c.args.text === '用户偏好四象限' &&
          c.args.source === 'agent',
      ),
      '桌面端应经 memory_add 落盘',
    ).toBe(true)
    expect(
      memCalls.some((c) => c.cmd === 'write_doc' && c.args.name === 'modulo.memory.v1'),
      'memory 落盘不应再经 write_doc',
    ).toBe(false)
    // v1.2 的自动续轮（第二次请求）里，system 块已经带着这条记忆 —— 两笔天然衔上
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('[data-role="assistant"]')].some((el) => el.textContent?.includes('记下了')),
      { timeout: 15000 },
    )
    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(sent).toHaveLength(2)
    const sys2 = (sent[1].args.messages as { role: string; content: string }[])[0]
    expect(sys2.role).toBe('system')
    expect(sys2.content, '记忆从下一轮起常驻 system 块').toContain('用户偏好四象限')
    expect(sys2.content).toContain('不是当前指令')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)
  it('技能（PR-F3）：存一段模板 → 左栏列出且**重启还在** → `@` 全文进 system → 与卡片同选只有一个上下文块 → 两步移除', async () => {
    const errs: string[] = []
    // 技能节在会话栏里，而栏只在容器宽口径下常驻（`clientW ≥ 1712`）—— 与资料用例同为宽屏
    const page = await open({ wide: true }, errs)
    await page.waitForSelector('[data-skill-add]', { timeout: 10000 })

    // 存一条技能：手写名字 + 正文（不是导入文件，v1 只是纯文本模板）
    await click(page, '[data-skill-add]')
    await page.type('[data-skill-name]', '周报助手')
    await page.type('[data-skill-text]', '把下面的要点写成三句话，用中文，不要用列表。')
    await click(page, '[data-skill-submit]')
    await page.waitForSelector('[data-skill]', { timeout: 10000 })
    expect(await text(page, '[data-skill]')).toContain('周报助手')
    // F-37：桌面端技能写入走 Rust 命令（skills_add），不再经 write_doc 落 skills 键
    const sCalls = await calls(page)
    expect(sCalls.some((c) => c.cmd === 'skills_add'), '存技能应经 skills_add').toBe(true)
    expect(
      sCalls.some((c) => c.cmd === 'write_doc' && c.args.name === 'modulo.skills.v1'),
      '技能落盘不应再经 write_doc',
    ).toBe(false)

    // 点开看到的就是 @ 选中时展开的那一段全文（不是摘录、不是另一种样子）
    await click(page, '[data-skill]')
    await page.waitForSelector('[data-skill-preview]', { timeout: 5000 })
    expect(await text(page, '[data-skill-preview]')).toContain('不要用列表')

    // 聊天里 @ 到它：技能与资料、卡片共用同一条候选通道
    await expand(page)
    await page.type('[data-chat-input]', '@周报')
    await page.waitForSelector('[data-chat-picker] [data-pick]', { timeout: 10000 })
    expect(await text(page, '[data-chat-picker]')).toContain('周报助手')
    await click(page, '[data-chat-picker] [data-pick]')
    await new Promise((r) => setTimeout(r, 200))
    expect(await text(page, '[data-chat-chips]')).toContain('周报助手')

    // 再选一张卡片：技能 + 卡片同选，权限行把三档口径说清（F1 起两档、F3 起第三档）
    await page.type('[data-chat-input]', '@便')
    await page.waitForSelector('[data-chat-picker] [data-pick="sticky"]', { timeout: 10000 })
    await click(page, '[data-chat-picker] [data-pick="sticky"]')
    await new Promise((r) => setTimeout(r, 200))
    expect(await text(page, '[data-chat-perm]')).toContain('1 份技能')

    await ask(page, '按技能整理这段')
    await page.waitForSelector('[data-role="assistant"][data-status="done"]', { timeout: 15000 })
    const chat = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(chat).toHaveLength(1)
    const msgs = (chat[0].args as { messages: { role: string; content: string }[] }).messages
    // 要点：三者（卡片/资料/技能）共用同一条 @ 通道，只有一个 system 块，不出现第二个上下文块
    const systems = msgs.filter((m) => m.role === 'system')
    expect(systems, '卡片 + 技能同选只合成一个上下文块').toHaveLength(1)
    expect(systems[0].content, '技能正文全文进了 system 块').toContain('不要用列表')
    expect(systems[0].content, '同一块里也有卡片内容').toContain('周五前把周报发给老板')

    // 要点：这一条钉住 DATA_KEYS 登记，漏登记的症状就是"存完看得见、重启就没了"
    await page.reload({ waitUntil: 'networkidle2' })
    await enterWorkbench(page)
    await page.waitForSelector('[data-skill]', { timeout: 15000 })
    expect(await text(page, '[data-skill]'), '重启后技能还在').toContain('周报助手')

    // 两步移除：第一次只标记，第二次同一行才真删（与会话行、资料行同一手法）
    await click(page, '[aria-label^="移除技能"]')
    await new Promise((r) => setTimeout(r, 200))
    expect(await exists(page, '[data-skill]'), '第一次点击不删').toBe(true)
    await click(page, '[aria-label^="移除技能"]')
    await page.waitForFunction(() => !document.querySelector('[data-skill]'), { timeout: 5000 })
    expect((await calls(page)).some((c) => c.cmd === 'skills_remove'), '移除走 skills_remove').toBe(true)
    expect(
      (await calls(page)).some((c) => c.cmd === 'write_doc' && c.args.name === 'modulo.skills.v1'),
      '技能移除不应回落 write_doc',
    ).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('AI 动手 v1.3（第十六笔）：read 类 —— 先看再动（看到的内容回喂给模型，版面一动不动）', async () => {
    const errs: string[] = []
    const replies = [
      '我先看一眼待办卡再说。\n@@act {"type":"context.read","moduleId":"todo"}',
      '看完了：待办里有一条「交周报」，我帮你挂到周五。',
    ]
    const page = await open({ replies }, errs)
    await expand(page)
    const before = await page.evaluate(() => document.querySelectorAll('.cell').length)
    await ask(page, '待办上都有啥？')
    await page.waitForSelector('[data-ai-act-run]', { timeout: 15000 })
    expect(await text(page, '[data-ai-act]')).toBe('看一眼「待办」卡')
    await click(page, '[data-ai-act-run]')

    // 自动续轮：读的产出随结果回喂（第二个请求的最后一条消息带着它）
    await page.waitForSelector('[data-chat-tool-note]', { timeout: 15000 })
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('[data-role="assistant"]')].some((el) => el.textContent?.includes('看完了')),
      { timeout: 15000 },
    )
    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(sent, '读之后自动续了一轮 = 两次模型调用').toHaveLength(2)
    const last = sent[1].args.messages as { role: string; content: string }[]
    expect(last.at(-1)?.content).toContain('（工具结果）')
    expect(last.at(-1)?.content).toContain('看一眼「待办」卡：')
    expect(last.at(-1)?.content).toContain('交周报')
    // F-23：@@act 读类动作的产出摘要也落任务账本（本机内置来源；正文仍不入账）
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as {
          tasks?: { runs?: { tools?: { name?: string; resultHint?: string }[] }[] }[]
        }
        return Boolean(
          doc.tasks?.[0]?.runs
            ?.flatMap((r) => r.tools ?? [])
            .some((x) => x.name === 'context_read' && (x.resultHint ?? '').includes('交周报')),
        )
      },
      { timeout: 15000 },
    )
    // 只读不写：版面卡数没动，盘上待办条数没动
    expect(await page.evaluate(() => document.querySelectorAll('.cell').length)).toBe(before)
    const stored = (await page.evaluate(() =>
      JSON.parse(localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '{}'),
    )) as { todos?: { text: string }[] }
    expect(stored.todos).toHaveLength(1)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  it('AI 动手 v1.4（第十八笔）：多实例定点 —— instanceId 指名写到第二张习惯卡', async () => {
    const errs: string[] = []
    const replies = [
      '给第二张习惯卡打上今天的卡。\n@@act {"type":"habit.check","instanceId":"habit:2"}',
      '打好了。',
    ]
    const page = await open({ twins: true, replies }, errs)
    await expand(page)
    await ask(page, '给第二张习惯卡打卡')
    await page.waitForSelector('[data-ai-act-run]', { timeout: 15000 })
    expect(await text(page, '[data-ai-act]')).toBe('定点「习惯打卡（habit:2）」 · 给习惯卡打上今天的卡')
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-ai-acts-note]', { timeout: 10000 })
    const today = new Date()
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    await page.waitForFunction(
      (day: string) =>
        ((JSON.parse(localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '{}') as {
          byInstance?: Record<string, { habit?: { days?: string[] } }>
        }).byInstance?.['habit:2']?.habit?.days ?? []).includes(day),
      { timeout: 10000 },
      iso,
    )
    const stored = (await page.evaluate(() =>
      JSON.parse(localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '{}'),
    )) as { habit?: { days?: string[] }; byInstance?: Record<string, { habit?: { name?: string; days?: string[] } }> }
    // 定点：今天打在「冥想」那张上，第一张「跑步」一动不动
    expect(stored.byInstance?.['habit:2']?.habit?.days).toContain(iso)
    expect(stored.byInstance?.['habit:2']?.habit?.name).toBe('冥想')
    expect(stored.habit?.days).not.toContain(iso)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  it('AI 动手 v1.5（第十九笔）：读侧增强 —— 多卡并行读一条回喂 + 读全卡不截断', async () => {
    const errs: string[] = []
    const replies = [
      '帮我看一眼待办和便签，再读一遍便签全文。\n@@act {"type":"context.read","moduleIds":["todo","sticky"]}\n@@act {"type":"context.read","moduleId":"sticky","full":true}',
      '都看完了。',
    ]
    const page = await open({ longSticky: true, replies }, errs)
    await expand(page)
    await ask(page, '看看板上的待办和便签')
    await page.waitForSelector('[data-ai-act-run]', { timeout: 15000 })
    // 两条提议的人话：多卡一组 + 全卡（默认读法的一行不变）
    const labels = await page.$$eval('[data-ai-act]', (els) => els.map((e) => e.textContent ?? ''))
    expect(labels).toEqual(['看一眼 2 张卡（待办、便签）', '看一眼整张「便签」'])
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-chat-tool-note]', { timeout: 15000 })
    await page.waitForFunction(
      () => [...document.querySelectorAll('[data-role="assistant"]')].some((el) => el.textContent?.includes('都看完了')),
      { timeout: 15000 },
    )
    // 自动续轮：两次模型调用；第二条的最后一条消息同时带着两次读的产出
    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(sent, '照做后自动续了一轮 = 两次模型调用').toHaveLength(2)
    const last = sent[1].args.messages as { role: string; content: string }[]
    const feed = last.at(-1)?.content ?? ''
    expect(feed).toContain('（工具结果）')
    expect(feed).toContain('交周报') // 多卡：待办那张
    expect(feed).toContain('这是一段很长的速记') // 多卡：便签那张
    expect(feed).toContain('（全文完）') // 全卡：200 字摘录截不到的尾巴，只有 full 读才带得回来
    // 只读不写：版面卡数没动
    expect(await page.evaluate(() => document.querySelectorAll('.cell').length)).toBe(2)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  it('AI 动手 v1.6（第二十笔）：按内容找卡 —— query 指名找写到过某个词的卡', async () => {
    const errs: string[] = []
    const replies = [
      '帮我找找哪张卡写到过「周报」。\n@@act {"type":"context.read","query":"周报"}',
      '找到了。',
    ]
    const page = await open({ replies }, errs)
    await expand(page)
    await ask(page, '找找哪张卡写到过周报')
    await page.waitForSelector('[data-ai-act-run]', { timeout: 15000 })
    expect(await text(page, '[data-ai-act]')).toBe('找一找写有「周报」的东西')
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-chat-tool-note]', { timeout: 15000 })
    await page.waitForFunction(
      () => [...document.querySelectorAll('[data-role="assistant"]')].some((el) => el.textContent?.includes('找到了')),
      { timeout: 15000 },
    )
    // 自动续轮：两次模型调用；第二条的最后一条消息带着找卡结果（两张卡都命中）
    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(sent, '照做后自动续了一轮 = 两次模型调用').toHaveLength(2)
    const last = sent[1].args.messages as { role: string; content: string }[]
    const feed = last.at(-1)?.content ?? ''
    expect(feed).toContain('（工具结果）')
    expect(feed).toContain('找一找写有「周报」的东西：')
    expect(feed).toContain('交周报') // 待办那张命中
    expect(feed).toContain('发给老板') // 便签那张命中
    // 只读不写：版面卡数没动
    expect(await page.evaluate(() => document.querySelectorAll('.cell').length)).toBe(2)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  it('AI 动手 v1.7（第二十一笔）：找我的东西 —— 多关键词 AND，卡片 / 资料 / 技能一起搜', async () => {
    const errs: string[] = []
    const replies = [
      '帮我找找哪些东西写到过「周报 体检」。\n@@act {"type":"context.read","query":"周报 体检"}',
      '找到了。',
    ]
    const page = await open(
      {
        replies,
        docs: [{ id: 'd1', name: '体检记账', text: '体检挂号费 39 元，已记进周报。' }],
        skills: [{ id: 's1', name: '周报模板', text: '周报模板：先把本周的体检安排写进去。' }],
      },
      errs,
    )
    await expand(page)
    await ask(page, '找找写到过周报和体检的东西')
    await page.waitForSelector('[data-ai-act-run]', { timeout: 15000 })
    expect(await text(page, '[data-ai-act]')).toBe('找一找写有「周报 体检」的东西')
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-chat-tool-note]', { timeout: 15000 })
    await page.waitForFunction(
      () => [...document.querySelectorAll('[data-role="assistant"]')].some((el) => el.textContent?.includes('找到了')),
      { timeout: 15000 },
    )
    // 自动续轮：两次模型调用；第二条的最后一条消息带着找东西结果
    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(sent, '照做后自动续了一轮 = 两次模型调用').toHaveLength(2)
    const last = sent[1].args.messages as { role: string; content: string }[]
    const feed = last.at(-1)?.content ?? ''
    expect(feed).toContain('（工具结果）')
    expect(feed).toContain('找一找写有「周报 体检」的东西：')
    expect(feed).toContain('资料「体检记账」') // 资料命中（两个词都在）
    expect(feed).toContain('技能「周报模板」') // 技能命中（两个词都在）
    expect(feed).not.toContain('便签：「') // 便签只命中「周报」一个词 ⇒ AND 不算命中
    // 只读不写：版面卡数没动
    expect(await page.evaluate(() => document.querySelectorAll('.cell').length)).toBe(2)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  it('AI 动手 v1.8（第二十三笔）：版面清单三类一起列，docId / skillId 单读资料 / 技能（只读）', async () => {
    const errs: string[] = []
    const replies = [
      '看一遍。\n@@act {"type":"context.read"}\n@@act {"type":"context.read","docId":"d1"}\n@@act {"type":"context.read","skillId":"s1"}',
      '读完了。',
    ]
    const page = await open(
      {
        replies,
        docs: [{ id: 'd1', name: '体检记账', text: '体检挂号费 39 元，已记进周报。' }],
        skills: [{ id: 's1', name: '周报模板', text: '周报模板：先把本周的体检安排写进去。' }],
      },
      errs,
    )
    await expand(page)
    await ask(page, '看看版面上有什么，再把那份资料和那条技能读一遍')
    await page.waitForSelector('[data-ai-act-run]', { timeout: 15000 })
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-chat-tool-note]', { timeout: 15000 })
    await page.waitForFunction(
      () => [...document.querySelectorAll('[data-role="assistant"]')].some((el) => el.textContent?.includes('读完了')),
      { timeout: 15000 },
    )
    // 一个提议块里三个动作一次照做 = 两次模型调用；最后一条工具结果带三类读结果
    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(sent, '照做后自动续一轮 = 两次模型调用').toHaveLength(2)
    const last = sent[1].args.messages as { role: string; content: string }[]
    const feed = last.at(-1)?.content ?? ''
    expect(feed).toContain('（工具结果）')
    expect(feed).toContain('看一眼版面清单：')
    expect(feed).toContain('卡：')
    expect(feed).toContain('资料：「体检记账」（id d1）')
    expect(feed).toContain('技能：「周报模板」（id s1）')
    expect(feed).toContain('看一眼资料「体检记账」：体检挂号费 39 元')
    expect(feed).toContain('看一眼技能「周报模板」：周报模板：先把本周的体检安排写进去。')
    // 只读不写：版面卡数没动
    expect(await page.evaluate(() => document.querySelectorAll('.cell').length)).toBe(2)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  it('AI 动手 v1.9（第二十四笔）：按标题定点 —— title 折进 moduleId（不改版面一行）', async () => {
    const errs: string[] = []
    const replies = [
      '看一遍再按标题动手。\n@@act {"type":"context.read"}\n@@act {"type":"context.read","title":"待办"}\n@@act {"type":"todo.add","text":"按标题定点加一条","title":"待办"}',
      '按标题做完了。',
    ]
    const page = await open({ replies }, errs)
    await expand(page)
    await ask(page, '看看版面，再按标题给待办加一条')
    await page.waitForSelector('[data-ai-act-run]', { timeout: 15000 })
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-chat-tool-note]', { timeout: 15000 })
    await page.waitForFunction(
      () => [...document.querySelectorAll('[data-role="assistant"]')].some((el) => el.textContent?.includes('按标题做完了')),
      { timeout: 15000 },
    )
    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(sent, '读之后自动续了一轮 = 两次模型调用').toHaveLength(2)
    const feed = (sent[1].args.messages as { role: string; content: string }[]).at(-1)?.content ?? ''
    expect(feed).toContain('（工具结果）')
    expect(feed).toContain('看一眼版面清单：')
    expect(feed).toContain('看一眼「待办」卡：')
    expect(feed).toContain('交周报')
    expect(feed).toContain('加一条待办：按标题定点加一条：成功')
    expect(await page.evaluate(() => document.querySelectorAll('.cell').length)).toBe(2)
    // 真的写进去了：写入是 300ms 防抖合并窗口，等它落盘再读（同「买牛奶」用例的判法）
    await page.waitForFunction(
      () => (localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '').includes('按标题定点加一条'),
      { timeout: 15000 },
    )
    const stored = (await page.evaluate(() =>
      JSON.parse(localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '{}'),
    )) as { todos?: { text: string }[] }
    expect(stored.todos).toHaveLength(2)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  it('AI 动手 v1.10（第二十六笔）：knowledge.add / skill.add —— AI 能新建资料与技能（只增不改，刷新还在）', async () => {
    const errs: string[] = []
    const replies = [
      '我先把这两样存起来。\n@@act {"type":"knowledge.add","name":"读书清单","text":"待读：设计的觉醒；下周读完。"}\n@@act {"type":"skill.add","name":"复盘模板","text":"本周做了什么；哪一步卡住；下周先做什么。"}',
      '存好了。',
    ]
    const page = await open({ replies }, errs)
    await expand(page)
    await ask(page, '帮我新建一份资料和一条技能')
    await page.waitForSelector('[data-ai-act-run]', { timeout: 15000 })
    await click(page, '[data-ai-act-run]')
    await page.waitForSelector('[data-chat-tool-note]', { timeout: 15000 })
    await page.waitForFunction(
      () => [...document.querySelectorAll('[data-role="assistant"]')].some((el) => el.textContent?.includes('存好了')),
      { timeout: 15000 },
    )
    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(sent, '照做后自动续一轮 = 两次模型调用').toHaveLength(2)
    const feed = (sent[1].args.messages as { role: string; content: string }[]).at(-1)?.content ?? ''
    expect(feed).toContain('（工具结果）')
    expect(feed).toContain('新建一份资料「读书清单」：成功')
    expect(feed).toContain('存一条技能「复盘模板」：成功')
    // 只新增、不动版面：卡数没变
    expect(await page.evaluate(() => document.querySelectorAll('.cell').length)).toBe(2)
    // 真的进了各自的清单（资料 / 技能不走卡片数据，等各自的键落盘）
    await page.waitForFunction(
      () => {
        const k = localStorage.getItem('modulo.__stubdoc.modulo.knowledge.v1') ?? ''
        const s = localStorage.getItem('modulo.__stubdoc.modulo.skills.v1') ?? ''
        return k.includes('读书清单') && s.includes('复盘模板')
      },
      { timeout: 15000 },
    )
    // F-37：两条 AI 写入也走 Rust 域命令，不再经 write_doc
    const cmdCalls = await calls(page)
    expect(cmdCalls.some((c) => c.cmd === 'knowledge_add')).toBe(true)
    expect(cmdCalls.some((c) => c.cmd === 'skills_add')).toBe(true)
    expect(
      cmdCalls.some(
        (c) =>
          c.cmd === 'write_doc' &&
          (c.args.name === 'modulo.knowledge.v1' || c.args.name === 'modulo.skills.v1'),
      ),
    ).toBe(false)
    // 刷新还在：从盘上读回来并**列出来**（不是只在内存里）。
    // 资料住在知识库页、技能住在会话栏 —— 两处分别断言，别让一处去等另一处的 DOM。
    await page.reload({ waitUntil: 'domcontentloaded' })
    await gotoKnowledge(page)
    await page.waitForFunction(
      () => [...document.querySelectorAll('[data-doc] .t')].some((el) => el.textContent === '读书清单'),
      { timeout: 15000 },
    )
    // 唯一宿主（reviewer I-3）：AI 动手写进去的资料也只能有一处 DOM 宿主
    expect(await page.evaluate(() => document.querySelectorAll('[data-doc]').length)).toBe(1)
    expect(await exists(page, '.rail [data-doc]'), '会话栏里不该还有资料节点').toBe(false)
    await enterWorkbench(page)
    await page.waitForFunction(
      () => [...document.querySelectorAll('[data-skill] .t')].some((el) => el.textContent === '复盘模板'),
      { timeout: 15000 },
    )
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * C9（2026-12-03）：长任务恢复 —— 已停止的任务可以「继续」。
   *
   * 这条钉三件事：
   * 1. 点「继续」只把目标与计划进度带回输入框，**不自动发送**（ai_chat 仍是 0 次）；
   * 2. 点「继续」不改任务状态（账本仍是已停止）—— 用户真发出去才 reopen；
   * 3. 首轮就失败、没有会话 id 的任务也不会被另建成新任务：发送后仍是同一条，
   *    runs 从 1 次变 2 次（交接里带 taskId 的意义）。
   */
  it('C9 长任务恢复：已停止任务带回目标、停在草稿，发送后接回同一条任务', async () => {
    const errs: string[] = []
    const page = await open({ reply: '好的，接着来。' }, errs)
    // 种一条已停止任务（有目标、有半截计划，没有会话 id —— 模拟首轮就失败）
    await page.evaluate(() => {
      localStorage.setItem(
        'modulo.__stubdoc.modulo.tasks.v1',
        JSON.stringify({
          schemaVersion: 1,
          tasks: [
            {
              id: 't-resume',
              goal: '整理旅行清单',
              createdAt: 1,
              updatedAt: 2,
              status: 'cancelled',
              conversationId: null,
              runs: [{ conversationId: null, startedAt: 1, endedAt: 2, status: 'cancelled' }],
              plan: [
                { id: 's1', title: '收集景点', status: 'done' },
                { id: 's2', title: '排日程', status: 'doing' },
              ],
            },
          ],
        }),
      )
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await gotoTasks(page)
    await page.waitForSelector('[data-task-resume="t-resume"]', { timeout: 15000 })
    await click(page, '[data-task-resume="t-resume"]')
    await page.waitForSelector('[data-chat-input]', { timeout: 15000 })
    const draft = await page.evaluate(
      () => (document.querySelector('[data-chat-input]') as HTMLTextAreaElement).value,
    )
    expect(draft).toBe('继续完成这个任务：整理旅行清单；计划 1/2 步已完成，下一步：排日程')
    // ① 不自动发送
    expect((await calls(page)).filter((c) => c.cmd === 'ai_chat')).toHaveLength(0)
    // ② 账本状态没被点按钮改掉
    expect((await taskLedger(page))[0]!.status).toBe('cancelled')
    // ③ 真发出去：接回同一条任务（不是新建一条），并追加一次运行
    await page.focus('[data-chat-input]')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () => document.querySelector('[data-role="assistant"]')?.getAttribute('data-status') === 'done',
      { timeout: 15000 },
    )
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { id: string; status: string; runs: unknown[] }[] }
        const t = doc.tasks?.[0]
        return t?.id === 't-resume' && t.status === 'done' && t.runs.length === 2
      },
      { timeout: 15000 },
    )
    const led = await taskLedger(page)
    expect(led).toHaveLength(1)
    expect(led[0]!.id).toBe('t-resume')
    expect(led[0]!.status).toBe('done')
    expect(led[0]!.runs).toHaveLength(2)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * Harness 核验的 UI 回路：核验未通过的理由要在任务页可见，点「继续任务」时随草稿
   * 带回输入框；点继续本身不发送、不改状态。
   */
  it('Harness 核验：任务页显示未通过理由，继续任务把它带回草稿', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await page.evaluate(() => {
      localStorage.setItem(
        'modulo.__stubdoc.modulo.tasks.v1',
        JSON.stringify({
          schemaVersion: 1,
          tasks: [
            {
              id: 't-verify',
              goal: '整理旅行清单',
              createdAt: 1,
              updatedAt: 2,
              status: 'failed',
              conversationId: null,
              runs: [{ conversationId: null, startedAt: 1, endedAt: 2, status: 'failed' }],
              plan: [
                { id: 's1', title: '收集景点', status: 'done' },
                { id: 's2', title: '排日程', status: 'todo' },
              ],
              verification: { ok: false, reason: '计划还有 1 步未完成', at: 2 },
            },
          ],
        }),
      )
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await gotoTasks(page)
    await page.waitForSelector('[data-task-verify="t-verify"]', { timeout: 15000 })
    expect(await text(page, '[data-task-verify="t-verify"]')).toContain('计划还有 1 步未完成')
    await click(page, '[data-task-resume="t-verify"]')
    await page.waitForSelector('[data-chat-input]', { timeout: 15000 })
    const draft = await page.evaluate(
      () => (document.querySelector('[data-chat-input]') as HTMLTextAreaElement).value,
    )
    expect(draft).toContain('上次核验未通过：计划还有 1 步未完成')
    // 点继续不发送、不改状态
    expect((await calls(page)).filter((c) => c.cmd === 'ai_chat')).toHaveLength(0)
    expect((await taskLedger(page))[0]!.status).toBe('failed')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * F-19：验收条件的真实入口 —— 下拉选择随发送进任务账本，发送后回默认；
   * 任务页显示同一句条件（核验只认本次运行证据，UI 只是声明入口）。
   */
  it('F-19 验收条件：下拉声明随任务落盘，发送后回默认，任务页可见', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await expand(page)
    await page.select('[data-chat-accept]', 'todo_add')
    await ask(page, '把牛奶加入待办')
    await page.waitForSelector('[data-role="assistant"][data-status="done"]', { timeout: 15000 })
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? ''
        try {
          return ((JSON.parse(raw) as { tasks?: { accept?: unknown }[] }).tasks ?? []).some((t) => t.accept)
        } catch {
          return false
        }
      },
      { timeout: 10000 },
    )
    const accept = await page.evaluate(() => {
      const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? ''
      try {
        return (JSON.parse(raw) as { tasks?: { accept?: unknown }[] }).tasks?.[0]?.accept ?? null
      } catch {
        return null
      }
    })
    expect(accept).toEqual({ kind: 'tool', tool: 'todo_add' })
    expect(await page.evaluate(() => (document.querySelector('[data-chat-accept]') as HTMLSelectElement | null)?.value)).toBe(
      'none',
    )
    await gotoTasks(page)
    await page.waitForSelector('[data-task-accept]', { timeout: 15000 })
    expect(await text(page, '[data-task-accept]')).toContain('验收条件：成功调用「todo_add」')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * C9 的正常形态：已停止任务**有会话 id** —— 点「继续」应当打开那次会话（气泡恢复），
   * 草稿仍在，任务仍是已停止（没点发送就不 reopen）。
   */
  it('C9 长任务恢复：有会话的任务打开原会话，草稿停在输入框', async () => {
    const errs: string[] = []
    const page = await open(
      {
        history: [
          {
            id: 'conv-old',
            title: '整理旅行清单',
            updatedAt: Math.floor(Date.now() / 1000),
            messages: [
              { role: 'user', content: '上次问: 帮我整理旅行清单', ts: 1 },
              { role: 'assistant', content: '上次答: 好的', ts: 1 },
            ],
          },
        ],
      },
      errs,
    )
    await page.evaluate(() => {
      localStorage.setItem(
        'modulo.__stubdoc.modulo.tasks.v1',
        JSON.stringify({
          schemaVersion: 1,
          tasks: [
            {
              id: 't-resume-conv',
              goal: '整理旅行清单',
              createdAt: 1,
              updatedAt: 2,
              status: 'cancelled',
              conversationId: 'conv-old',
              runs: [
                {
                  conversationId: 'conv-old',
                  startedAt: 1,
                  endedAt: 2,
                  status: 'cancelled',
                },
              ],
            },
          ],
        }),
      )
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await gotoTasks(page)
    await page.waitForSelector('[data-task-resume="t-resume-conv"]', { timeout: 15000 })
    await click(page, '[data-task-resume="t-resume-conv"]')
    await page.waitForSelector('[data-chat-input]', { timeout: 15000 })
    await page.waitForFunction(
      () => document.querySelector('[data-role="user"]')?.textContent?.includes('上次问') === true,
      { timeout: 15000 },
    )
    const draft = await page.evaluate(
      () => (document.querySelector('[data-chat-input]') as HTMLTextAreaElement).value,
    )
    expect(draft).toBe('继续完成这个任务：整理旅行清单')
    expect((await calls(page)).filter((c) => c.cmd === 'ai_chat')).toHaveLength(0)
    expect((await taskLedger(page))[0]!.status).toBe('cancelled')
    // 主路径也要真发一次：有会话的任务按 conversationId 归队（不是只靠 taskId 分支）
    await page.focus('[data-chat-input]')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () => document.querySelector('[data-role="assistant"]')?.getAttribute('data-status') === 'done',
      { timeout: 15000 },
    )
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as {
          tasks?: { id: string; status: string; conversationId: string | null; runs: unknown[] }[]
        }
        const t = doc.tasks?.[0]
        return t?.id === 't-resume-conv' && t.status === 'done' && t.runs.length === 2 && t.conversationId === 'conv-old'
      },
      { timeout: 15000 },
    )
    expect((await taskLedger(page))[0]!.id).toBe('t-resume-conv')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * C9 的删除会话形态：任务指向的 `conversationId` 已经不存在。
   * 点「继续」仍只读：草稿出现、任务不改；发送时 `reopen(id,null)` 让新 run 从 null 起跑，
   * 再由 `attachConversation` 接到 ai_chat 新建的会话（不复制死链接）。
   */
  it('C9 长任务恢复：目标会话已删 —— 点击只读，发送后覆盖死链接', async () => {
    const errs: string[] = []
    const page = await open({ reply: '好，重新接上。' }, errs)
    await page.evaluate(() => {
      localStorage.setItem(
        'modulo.__stubdoc.modulo.tasks.v1',
        JSON.stringify({
          schemaVersion: 1,
          tasks: [
            {
              id: 't-dead-conv',
              goal: '整理旅行清单',
              createdAt: 1,
              updatedAt: 2,
              status: 'cancelled',
              conversationId: 'conv-dead',
              runs: [
                { conversationId: 'conv-dead', startedAt: 1, endedAt: 2, status: 'cancelled' },
              ],
            },
          ],
        }),
      )
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await gotoTasks(page)
    await page.waitForSelector('[data-task-resume="t-dead-conv"]', { timeout: 15000 })
    await click(page, '[data-task-resume="t-dead-conv"]')
    await page.waitForSelector('[data-chat-input]', { timeout: 15000 })
    // 点击只读：草稿出现；任务链接 / 状态 / 模型调用都没动（死链接等到发送时才覆盖）
    const draft = await page.evaluate(
      () => (document.querySelector('[data-chat-input]') as HTMLTextAreaElement).value,
    )
    expect(draft).toBe('继续完成这个任务：整理旅行清单')
    expect(await page.evaluate(() => {
      const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
      const doc = JSON.parse(raw) as { tasks?: { conversationId?: string | null }[] }
      return doc.tasks?.[0]?.conversationId ?? null
    })).toBe('conv-dead')
    expect((await calls(page)).filter((c) => c.cmd === 'ai_chat')).toHaveLength(0)
    expect((await taskLedger(page))[0]!.status).toBe('cancelled')
    await page.focus('[data-chat-input]')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () => document.querySelector('[data-role="assistant"]')?.getAttribute('data-status') === 'done',
      { timeout: 15000 },
    )
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as {
          tasks?: { id: string; status: string; conversationId: string | null; runs: { conversationId: string | null }[] }[]
        }
        const t = doc.tasks?.[0]
        const last = t?.runs.at(-1)
        return (
          t?.id === 't-dead-conv' &&
          t.status === 'done' &&
          t.runs.length === 2 &&
          !!last?.conversationId &&
          last.conversationId !== 'conv-dead'
        )
      },
      { timeout: 15000 },
    )
    const led = await taskLedger(page)
    expect(led).toHaveLength(1)
    expect(led[0]!.id).toBe('t-dead-conv')
    expect(led[0]!.runs).toHaveLength(2)
    // 任务主会话与最新 run 必须指向同一个新 conv（attachConversation 两边都写）
    const links = await page.evaluate(() => {
      const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
      const doc = JSON.parse(raw) as {
        tasks?: { conversationId: string | null; runs: { conversationId: string | null }[] }[]
      }
      const t = doc.tasks?.[0]
      return { task: t?.conversationId ?? null, last: t?.runs.at(-1)?.conversationId ?? null }
    })
    expect(links.task).not.toBe('conv-dead')
    expect(links.task).toBe(links.last)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * C9 交接与「新对话」：宽屏会话栏的 `data-new-chat` 只调 `sessions.startNew()`，
   * 必须通过共享 epoch 把坞里的一次性指针清掉（reviewer I-2）。
   * 断言：点新对话后草稿被清；发送后原任务保持 cancelled / runs 1，另起一条新任务。
   */
  it('C9 长任务恢复：点会话栏「新对话」清掉交接，发送不接回原任务', async () => {
    const errs: string[] = []
    const page = await open({ wide: true, reply: '新的一条。' }, errs)
    await page.evaluate(() => {
      localStorage.setItem(
        'modulo.__stubdoc.modulo.tasks.v1',
        JSON.stringify({
          schemaVersion: 1,
          tasks: [
            {
              id: 't-abandon',
              goal: '整理旅行清单',
              createdAt: 1,
              updatedAt: 2,
              status: 'cancelled',
              conversationId: null,
              runs: [{ conversationId: null, startedAt: 1, endedAt: 2, status: 'cancelled' }],
            },
          ],
        }),
      )
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await gotoTasks(page)
    await page.waitForSelector('[data-task-resume="t-abandon"]', { timeout: 15000 })
    await click(page, '[data-task-resume="t-abandon"]')
    await page.waitForSelector('[data-chat-input]', { timeout: 15000 })
    await page.waitForFunction(
      () => (document.querySelector('[data-chat-input]') as HTMLTextAreaElement).value.includes('整理旅行清单'),
      { timeout: 15000 },
    )
    await page.waitForSelector('[data-new-chat]', { timeout: 15000 })
    await click(page, '[data-new-chat]')
    // 交接原文被清掉（用户没改过它）
    await page.waitForFunction(
      () => (document.querySelector('[data-chat-input]') as HTMLTextAreaElement).value === '',
      { timeout: 15000 },
    )
    await page.type('[data-chat-input]', '另一件新事情')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () => document.querySelector('[data-role="assistant"]')?.getAttribute('data-status') === 'done',
      { timeout: 15000 },
    )
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { id: string; status: string; runs: unknown[] }[] }
        const tasks = doc.tasks ?? []
        const old = tasks.find((t) => t.id === 't-abandon')
        const fresh = tasks.find((t) => t.id !== 't-abandon')
        return (
          !!old &&
          old.status === 'cancelled' &&
          old.runs.length === 1 &&
          !!fresh &&
          fresh.status === 'done'
        )
      },
      { timeout: 15000 },
    )
    const led = await taskLedger(page)
    expect(led).toHaveLength(2)
    expect(led.find((t) => t.id === 't-abandon')!.status).toBe('cancelled')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * C9 与流式输出：助手还在写的时候点会话栏「新对话」。
   * 必须作废在途流、结算旧任务、清掉 busy —— 不能出现 applyEvent(undefined) 的 pageerror，
   * 也不能让新对话卡在「永远在忙」。
   */
  it('C9 新对话在流式中也安全：作废在途流、不卡 busy、能发下一条', async () => {
    const errs: string[] = []
    const page = await open({ wide: true, hang: true }, errs)
    await expand(page)
    await ask(page, '慢慢答这一条')
    await page.waitForSelector('[data-role="assistant"][data-status="streaming"]', { timeout: 15000 })
    await page.waitForSelector('[data-new-chat]', { timeout: 15000 })
    await click(page, '[data-new-chat]')
    // 旧气泡被清掉，且没有 pageerror（applyEvent(undefined) 会在这里炸）
    await page.waitForFunction(() => document.querySelector('[data-role="assistant"]') === null, {
      timeout: 15000,
    })
    // 解除挂起，确认新对话仍能正常发一条
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_HANG__?: boolean }).__STUB_AI_HANG__ = false
    })
    await page.waitForSelector('[data-chat-input]', { timeout: 15000 })
    await page.type('[data-chat-input]', '新的一条')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () => document.querySelector('[data-role="assistant"]')?.getAttribute('data-status') === 'done',
      { timeout: 15000 },
    )
    // 旧任务被停止、新任务独立：不是把新消息接回旧任务
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { status: string; runs: unknown[] }[] }
        const tasks = doc.tasks ?? []
        return tasks.length === 2 && tasks.some((t) => t.status === 'cancelled') && tasks.some((t) => t.status === 'done')
      },
      { timeout: 15000 },
    )
    const led = await taskLedger(page)
    expect(led).toHaveLength(2)
    expect(led.filter((t) => t.status === 'cancelled')).toHaveLength(1)
    expect(led.filter((t) => t.status === 'done')).toHaveLength(1)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * C10 v1：串行任务队列。
   * 第一条挂起时第二条只入队、绝不发 `ai_chat`；放行第一条后第二条才真的开始，
   * 且两条各自是独立 Task / 独立会话。
   */
  it('C10 串行队列：第一条挂起时第二条只排队，结束后自动开下一条', async () => {
    const errs: string[] = []
    const page = await open({ hang: true }, errs)
    await expand(page)
    await ask(page, '第一条任务')
    await page.waitForSelector('[data-role="assistant"][data-status="streaming"]', { timeout: 15000 })
    // 忙碌时再发：入队，不立刻发第二次请求
    await page.type('[data-chat-input]', '第二条任务')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-task-queue]', { timeout: 15000 })
    expect(await text(page, '[data-task-queue]')).toContain('队列 1 条')
    expect(await text(page, '[data-task-queue]')).toContain('第二条任务')
    // 再排第三条：链式调度必须能连续跑，不是只跑一条就停
    await page.type('[data-chat-input]', '第三条任务')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () => (document.querySelector('[data-task-queue]')?.textContent ?? '').includes('队列 2 条'),
      { timeout: 15000 },
    )
    expect((await calls(page)).filter((c) => c.cmd === 'ai_chat')).toHaveLength(1)
    // 放行第一条：done 后调度器依次开第二、第三条
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_FINISH_HANG__?: () => void }).__STUB_AI_FINISH_HANG__?.()
    })
    await page.waitForFunction(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0) >= 3,
      { timeout: 20000 },
    )
    await page.waitForFunction(
      () => document.querySelector('[data-role="assistant"]')?.getAttribute('data-status') === 'done',
      { timeout: 15000 },
    )
    await page.waitForFunction(() => document.querySelector('[data-task-queue]') === null, {
      timeout: 15000,
    })
    // 三条任务、三条会话，都是 done
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { status: string; conversationId: string | null }[] }
        const tasks = doc.tasks ?? []
        return tasks.length === 3 && tasks.every((t) => t.status === 'done' && !!t.conversationId)
      },
      { timeout: 15000 },
    )
    const goals = await page.evaluate(() => {
      const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
      const doc = JSON.parse(raw) as {
        tasks?: { goal: string; conversationId: string | null }[]
      }
      const tasks = doc.tasks ?? []
      return {
        goals: tasks.map((t) => t.goal).sort(),
        convs: tasks.map((t) => t.conversationId),
      }
    })
    expect(goals.goals).toEqual(['第一条任务', '第三条任务', '第二条任务'])
    expect(new Set(goals.convs).size).toBe(3)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * C10：停止 = 停当前 + 暂停队列；队列项保留，用户点「继续队列」才跑下一条。
   */
  it('C10 串行队列：停止会暂停队列，点继续才开下一条', async () => {
    const errs: string[] = []
    const page = await open({ hang: true }, errs)
    await expand(page)
    await ask(page, '会被停掉的任务')
    await page.waitForSelector('[data-role="assistant"][data-status="streaming"]', { timeout: 15000 })
    await page.type('[data-chat-input]', '停完再跑的任务')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-task-queue]', { timeout: 15000 })
    await page.waitForSelector('[data-chat-stop]', { timeout: 15000 })
    await click(page, '[data-chat-stop]')
    // 停止后：第二条不自动发，队列条还在，处于 paused（有「继续队列」）
    await page.waitForSelector('[data-queue-resume]', { timeout: 15000 })
    await page.waitForFunction(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0) === 1,
      { timeout: 15000 },
    )
    expect(await text(page, '[data-task-queue]')).toContain('停完再跑的任务')
    // 解除 hang，点继续：第二条才真正发出
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_HANG__?: boolean }).__STUB_AI_HANG__ = false
    })
    await click(page, '[data-queue-resume]')
    await page.waitForFunction(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0) >= 2,
      { timeout: 15000 },
    )
    await page.waitForFunction(
      () => document.querySelector('[data-role="assistant"]')?.getAttribute('data-status') === 'done',
      { timeout: 15000 },
    )
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * C10：队列落盘；reload 后仍显示，但**不自动跑**（必须点继续）。
   */
  it('C10 串行队列：reload 后队列还在但暂停，点继续才执行', async () => {
    const errs: string[] = []
    const page = await open({ hang: true }, errs)
    await expand(page)
    await ask(page, 'reload 前正在跑')
    await page.waitForSelector('[data-role="assistant"][data-status="streaming"]', { timeout: 15000 })
    await page.type('[data-chat-input]', 'reload 后要跑')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-task-queue]', { timeout: 15000 })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-task-queue]', { timeout: 15000 })
    expect(await text(page, '[data-task-queue]')).toContain('reload 后要跑')
    expect(await exists(page, '[data-queue-resume]'), '重启后必须暂停').toBe(true)
    expect((await calls(page)).filter((c) => c.cmd === 'ai_chat')).toHaveLength(0)
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_HANG__?: boolean }).__STUB_AI_HANG__ = false
    })
    await click(page, '[data-queue-resume]')
    await page.waitForFunction(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0) >= 1,
      { timeout: 15000 },
    )
    await page.waitForFunction(
      () => document.querySelector('[data-role="assistant"]')?.getAttribute('data-status') === 'done',
      { timeout: 15000 },
    )
    await page.waitForFunction(() => document.querySelector('[data-task-queue]') === null, {
      timeout: 15000,
    })
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * C10：流级失败（error + done{reason:'error'}）必须暂停队列，不能连续烧下一条。
   */
  it('C10 串行队列：流级失败暂停队列，不自动开下一条', async () => {
    const errs: string[] = []
    const page = await open({ hang: true }, errs)
    await expand(page)
    await ask(page, '会失败的任务')
    await page.waitForSelector('[data-role="assistant"][data-status="streaming"]', { timeout: 15000 })
    await page.type('[data-chat-input]', '失败后不该跑的任务')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-task-queue]', { timeout: 15000 })
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_FAIL_HANG__?: () => void }).__STUB_AI_FAIL_HANG__?.()
    })
    await page.waitForSelector('[data-role="assistant"][data-status="error"]', { timeout: 15000 })
    // 队列还在且暂停：有「继续队列」；没有第二次 ai_chat，账本只有失败的那一条
    await page.waitForSelector('[data-queue-resume]', { timeout: 15000 })
    expect(await text(page, '[data-task-queue]')).toContain('失败后不该跑的任务')
    expect((await calls(page)).filter((c) => c.cmd === 'ai_chat')).toHaveLength(1)
    const led = await taskLedger(page)
    expect(led).toHaveLength(1)
    expect(led[0]!.status).toBe('failed')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * C11.4b：只读旁路 —— 只带 context_read 一张工具；不写任务账本，切页卸载 ChatDock 后仍活。
   */
  it('C11.4b 只读旁路：只带 context_read、不建任务；切页回来结果还在', async () => {
    const errs: string[] = []
    const page = await open({ ai: true, aiTools: true, reply: '旁路答案' }, errs)
    await expand(page)
    await page.type('[data-chat-input]', '旁路问题')
    await click(page, '[data-chat-lane]')
    await page.waitForSelector('[data-agent-lane][data-status="done"]', { timeout: 15000 })
    expect(await text(page, '[data-agent-lane]')).toContain('旁路答案')
    // 只读旁路不写任务账本；请求只带 context_read
    expect(await taskLedger(page)).toEqual([])
    expect(
      await page.evaluate(
        () => (window as unknown as { __STUB_AI_LAST_TOOLS__?: unknown }).__STUB_AI_LAST_TOOLS__ ?? null,
      ),
    ).toEqual(['context_read'])

    await gotoTasks(page)
    await click(page, '[data-page="chat"]')
    await page.waitForSelector('[data-chat-panel]', { timeout: 15000 })
    await page.waitForSelector('[data-agent-lane][data-status="done"]', { timeout: 15000 })
    expect(await text(page, '[data-agent-lane]')).toContain('旁路答案')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * B2b：页面隐藏不打断在飞的一轮 —— 切到任务页再回来，同一轮已完成、
   * 没有第二次 ai_chat、也没有 ai_chat_cancel。
   */
  it('B2b 流式跨页：切走再回来，同一轮继续完成、不取消不重发', async () => {
    const errs: string[] = []
    const page = await open({ hang: true }, errs)
    await expand(page)
    await ask(page, '跨页跑完')
    await page.waitForSelector('[data-chat-stop]', { timeout: 15000 })
    await page.waitForFunction(
      () => (document.querySelector('[data-chat-thread]')?.textContent ?? '').includes('写到一半'),
      { timeout: 15000 },
    )
    expect(await text(page, '[data-chat-thread]')).toContain('写到一半')
    await gotoTasks(page)
    // 隐藏期间放行这一轮：任务必须继续完成，而不是被 detach 记 cancelled
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_FINISH_HANG__?: () => void }).__STUB_AI_FINISH_HANG__?.()
    })
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { status?: string }[] }
        return doc.tasks?.[0]?.status === 'done'
      },
      { timeout: 20000 },
    )
    await click(page, '[data-page="chat"]')
    await page.waitForSelector('[data-chat-panel]', { timeout: 15000 })
    await page.waitForFunction(
      () => document.querySelector('[data-role="assistant"]')?.getAttribute('data-status') === 'done',
      { timeout: 15000 },
    )
    expect(await text(page, '[data-chat-thread]')).toContain('写到一半')
    const sent = (await calls(page)).filter((c) => c.cmd === 'ai_chat')
    expect(sent).toHaveLength(1)
    expect((await calls(page)).some((c) => c.cmd === 'ai_chat_cancel')).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * B2b：任务页「查看会话」载入正在跑的同一条会话 —— 保留 live 气泡与任务，
   * 不能用磁盘历史覆盖、更不能把这一轮取消。
   */
  it('B2b 任务页查看正在跑的会话：不取消、不覆盖 live 气泡', async () => {
    const errs: string[] = []
    const page = await open({ hang: true }, errs)
    await expand(page)
    await ask(page, '任务页看 Live')
    await page.waitForSelector('[data-role="assistant"][data-status="streaming"]', { timeout: 15000 })
    await page.waitForFunction(
      () => (document.querySelector('[data-chat-thread]')?.textContent ?? '').includes('写到一半'),
      { timeout: 15000 },
    )
    await gotoTasks(page)
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { conversationId?: string | null }[] }
        return !!doc.tasks?.[0]?.conversationId
      },
      { timeout: 15000 },
    )
    await page.click('[data-task-open]')
    await page.waitForSelector('[data-chat-panel]', { timeout: 15000 })
    // 同一条会话：历史载入不能把 live 轮取消或清掉；首轮流还没落盘也不许报「找不到会话」
    expect(await exists(page, '[data-chat-load-error]')).toBe(false)
    expect(await text(page, '[data-chat-thread]')).toContain('写到一半')
    expect(await exists(page, '[data-chat-stop]')).toBe(true)
    expect((await taskLedger(page))[0]?.status).toBe('running')
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_FINISH_HANG__?: () => void }).__STUB_AI_FINISH_HANG__?.()
    })
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { status?: string }[] }
        return doc.tasks?.[0]?.status === 'done'
      },
      { timeout: 20000 },
    )
    expect((await calls(page)).some((c) => c.cmd === 'ai_chat_cancel')).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * B2b：隐藏期间审批等待不被按拒绝收尾；侧栏「任务」角标出现，回来点允许照常执行。
   */
  it('B2b 审批跨页：隐藏时等待不拒绝；侧栏角标提示，回来允许后落数据', async () => {
    const errs: string[] = []
    const page = await open(
      {
        reply: '好。',
        aiTools: true,
        toolLoop: [{ id: 'call-1', name: 'todo_add', args: { text: '跨页审批的那条' } }],
      },
      errs,
    )
    await expand(page)
    await ask(page, '加一条待办：跨页审批的那条')
    await page.waitForSelector('[data-tool-allow="call-1"]', { timeout: 15000 })
    await gotoTasks(page)
    // 任务仍是 running（不是 cancelled）；侧栏角标 = 1
    expect((await taskLedger(page))[0]?.status).toBe('running')
    await page.waitForSelector('[data-agent-badge]', { timeout: 15000 })
    expect(await text(page, '[data-agent-badge]')).toBe('1')
    // 回对话：审批行还在；允许后才写数据并续第二轮
    await click(page, '[data-page="chat"]')
    await page.waitForSelector('[data-tool-allow="call-1"]', { timeout: 15000 })
    await page.click('[data-tool-allow="call-1"]')
    await page.waitForFunction(
      () =>
        (localStorage.getItem('modulo.__stubdoc.modulo.carddata.v1') ?? '').includes('跨页审批的那条'),
      { timeout: 15000 },
    )
    await page.waitForFunction(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0) >= 2,
      { timeout: 15000 },
    )
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { status?: string }[] }
        return doc.tasks?.[0]?.status === 'done'
      },
      { timeout: 15000 },
    )
    expect(await exists(page, '[data-agent-badge]')).toBe(false)
    expect((await calls(page)).some((c) => c.cmd === 'ai_chat_cancel')).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * B2b：隐藏期间队列不自动开下一条；回来仍是暂停态，点继续才跑。
   */
  it('B2b 隐藏队列：在飞一轮继续，完成后不自动开下一条；回来手动继续', async () => {
    const errs: string[] = []
    const page = await open({ hang: true }, errs)
    await expand(page)
    await ask(page, '隐藏时的第一条')
    await page.waitForSelector('[data-role="assistant"][data-status="streaming"]', { timeout: 15000 })
    await page.type('[data-chat-input]', '隐藏后不该自动跑')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-task-queue]', { timeout: 15000 })
    await gotoTasks(page)
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_FINISH_HANG__?: () => void }).__STUB_AI_FINISH_HANG__?.()
    })
    // 第一条 done，但隐藏期间绝不能取第二条
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('modulo.__stubdoc.modulo.tasks.v1') ?? '{}'
        const doc = JSON.parse(raw) as { tasks?: { status?: string }[] }
        return doc.tasks?.[0]?.status === 'done'
      },
      { timeout: 20000 },
    )
    expect((await calls(page)).filter((c) => c.cmd === 'ai_chat')).toHaveLength(1)
    await click(page, '[data-page="chat"]')
    await page.waitForSelector('[data-task-queue]', { timeout: 15000 })
    await page.waitForSelector('[data-queue-resume]', { timeout: 15000 })
    expect(await text(page, '[data-task-queue]')).toContain('隐藏后不该自动跑')
    await click(page, '[data-queue-resume]')
    await page.waitForFunction(
      () => Number((window as unknown as { __STUB_AI_CALL_N__?: number }).__STUB_AI_CALL_N__ ?? 0) >= 2,
      { timeout: 15000 },
    )
    await page.waitForFunction(() => document.querySelector('[data-task-queue]') === null, {
      timeout: 15000,
    })
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * B2b：摘要是一次性只读请求；页面隐藏后仍写完并写回同一屏。
   */
  it('B2b 摘要跨页：切页后摘要继续完成，回来能看到结果', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await expand(page)
    await page.type('[data-chat-input]', '这三句要摘要')
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_SUMMARY_HANG__?: boolean }).__STUB_AI_SUMMARY_HANG__ = true
    })
    await click(page, '[data-chat-summarize]')
    await page.waitForSelector('[data-kind="summary"][data-status="streaming"]', { timeout: 15000 })
    await gotoTasks(page)
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_AI_SUMMARY_RELEASE__?: () => void }).__STUB_AI_SUMMARY_RELEASE__?.()
    })
    await click(page, '[data-page="chat"]')
    await page.waitForSelector('[data-kind="summary"][data-status="done"]', { timeout: 15000 })
    expect(await text(page, '[data-role="assistant"][data-kind="summary"]')).toContain(
      '桩摘要：这三句是要点。',
    )
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)

  /**
   * C12 I1 回归：chat 视图的坞不会因开设置而卸载；设置里新增 provider 后
   * 列表必须**即时**刷新，不能等重挂载。判据同时钉住「没卸载」——草稿还在。
   */
  it('C12 I1：chat 视图坞不卸载，设置新增 provider 后列表即时刷新', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    // 必须走 chat 主轴：工作台浮坞在开设置时本来就会卸载，测不到 I1
    await page.waitForSelector('[data-page="chat"]', { timeout: 15000 })
    await click(page, '[data-page="chat"]')
    await page.waitForSelector('[data-chat-panel]', { timeout: 15000 })
    await page.type('[data-chat-input]', '设置期间保留的草稿')
    expect(await exists(page, '[data-chat-provider-name]'), '一开始只有一条 provider').toBe(true)

    await click(page, '[data-page="settings"]')
    await page.waitForSelector('.panel .nav-item[data-group="lab"]', { timeout: 15000 })
    await click(page, '.panel .nav-item[data-group="lab"]')
    await page.waitForSelector('[data-provider]', { timeout: 15000 })
    await click(page, '[data-ai-add]')
    await page.waitForSelector('[data-ai-form]', { timeout: 10000 })
    await page.type('[data-ai-url]', 'https://api2.example.com/v1')
    await page.type('[data-ai-model]', 'gpt-4.1-mini')
    await click(page, '[data-ai-save]')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-provider]').length === 2,
      { timeout: 15000 },
    )
    await click(page, '.scrim .panel .x')
    await page.waitForSelector('[data-chat-panel]', { timeout: 15000 })
    // 草稿还在 = 组件没被卸载重建
    expect(
      await page.evaluate(
        () => (document.querySelector('[data-chat-input]') as HTMLTextAreaElement | null)?.value,
      ),
    ).toBe('设置期间保留的草稿')
    // provider 列表即时变成两条（C12 I1 的射程）
    await page.waitForSelector('[data-chat-provider]', { timeout: 15000 })
    const opts = await page.$$eval('[data-chat-provider] option', (els) =>
      els.map((e) => (e as HTMLOptionElement).textContent ?? ''),
    )
    expect(opts).toHaveLength(2)
    expect(opts.join('|')).toContain('gpt-4.1-mini')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  }, 90_000)
})
