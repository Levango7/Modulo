/**
 * 定时任务「建任务」表单整链的真浏览器 E2E（组件层 E2E 第二批 · 五条）。
 *
 * 补的是哪一格：`chat-dock.spec.ts` 里那条定时任务用例**从种子任务起步**（到点跑 / 错过 /
 * 停用），建任务表单一次都没被点过。而这块决定「多久跑一次、跑哪句话」——填错就是按错的
 * 日子天天花钱，是用户损失最高、覆盖空白最大的面。判定层（清洗 / 上限 / 拒收文案）在
 * `tests/vue/cron.test.ts` 已有；本文件补的是「人在表单里填 → 界面报错或落盘 → 刷新还在」。
 *
 * 形态：定时任务是「定时」真页（`[data-page="cron"]`），网页版整块不渲染（`!isDesktop`），
 * 所以必须注 `tauri-stub.js`。桩把「盘」放在 `localStorage['modulo.__stubdoc.<name>']`，
 * 定时文档名是 `modulo.cron.v1`；`write_doc` 记账在 `window.__STUB_CALLS__`。
 *
 * 两条确定性纪律（第一批踩过的坑，见 §12.158）：
 * 1. **种盘幂等哨兵** `__E2E_CRON_SEEDED__`：`evaluateOnNewDocument` 每次导航（含 reload）
 *    都会跑，不设防会在 reload 那瞬用种子覆盖用例中途写穿的结果。
 * 2. **时钟钉在 08:00**：建的任务是 09:30 / 17:30 这类「今天还没到」的点，boot tick 与
 *    每分钟对表才不会把它记成「错过」而改盘 —— 「拒收不碰盘」的逐字比对才成立。
 *
 * 选择器真相源：`src/vue/components/CronPanel.vue`；判定与上限：`src/vue/cron.ts`。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import puppeteer from 'puppeteer-core'
import type { Browser, Page } from 'puppeteer-core'
import { chromePath } from './chrome'

const EXE = chromePath()
const skip = !EXE

let url = 'http://localhost:1430'
beforeAll(() => {
  url = process.env.MODULO_URL ?? url
})
const STUB_SOURCE = readFileSync(resolve(__dirname, 'tauri-stub.js'), 'utf8')

/** 只上一张待办卡：版面非空（不进首启向导），又不引入与定时无关的卡片噪声 */
const DOC = {
  schemaVersion: 1,
  cols: 12,
  items: [{ id: 'todo', variant: 'list', x: 0, y: 0, w: 4, h: 3 }],
}

const TWO_PROVIDERS = JSON.stringify({
  providers: [
    { id: 'p1', kind: 'openai-compatible', baseUrl: 'https://api.example.com/v1', model: 'gpt-4o-mini' },
    { id: 'p2', kind: 'openai-compatible', baseUrl: 'https://api.example.com/v1', model: 'gpt-4o' },
  ],
})
const ONE_PROVIDER = JSON.stringify({
  providers: [
    { id: 'p1', kind: 'openai-compatible', baseUrl: 'https://api.example.com/v1', model: 'gpt-4o-mini' },
  ],
})
const EMPTY_CRON = JSON.stringify({ schemaVersion: 1, tasks: [], runs: [] })

/** 桩里「盘」上的定时文档（`serializeCronDoc` + `sched` 同格，所以只解析、不做整串断言） */
interface CronDoc {
  schemaVersion: number
  tasks: {
    id: string
    prompt: string
    time: string
    weekday?: number[]
    monthday?: number
    providerId: string
    enabled: boolean
    createdAt: number
  }[]
  runs: unknown[]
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
  /** `null` = 没有 AI 配置文档（无模型服务那条路） */
  providers: string | null
  /** 定时文档（默认空任务） */
  cron?: string
}

/**
 * 开一页：注桩（桌面形态）+ 钉时钟 + 种版面 / AI 配置 / 定时文档，然后进「定时」页。
 * 等侧栏出现再点，避免与 Vue 挂载抢跑。
 */
async function open(errs: string[], seed: Seed): Promise<Page> {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  page.on('pageerror', (e: unknown) => errs.push(String((e as Error).message).slice(0, 160)))
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
  await page.evaluateOnNewDocument(
    (src: string, docJson: string, aiJson: string | null, cronJson: string) => {
      new Function(src)()
      localStorage.setItem('modulo.layout.v1', docJson)
      // 时钟钉在本地 08:00：09:30 / 17:30 都是「今天还没到」，boot tick 不会记「错过」并 persist
      const FIXED = new Date(2026, 11, 13, 8, 0, 0, 0).getTime()
      const RealDate = Date
      const Frozen = new Proxy(RealDate, {
        construct: (target, args: unknown[]) =>
          Reflect.construct(target, args.length ? args : [FIXED]),
        apply: () => new RealDate(FIXED).toString(),
        get: (target, prop, receiver) =>
          prop === 'now' ? () => FIXED : Reflect.get(target, prop, receiver),
      })
      ;(window as unknown as { Date: DateConstructor }).Date = Frozen as unknown as DateConstructor
      // 幂等哨兵：reload 会重跑本段，不设防会把中途写穿的结果改回种子
      if (localStorage.getItem('__E2E_CRON_SEEDED__') !== '1') {
        if (aiJson !== null) localStorage.setItem('modulo.__stubdoc.ai-settings.v1', aiJson)
        localStorage.setItem('modulo.__stubdoc.modulo.cron.v1', cronJson)
        localStorage.setItem('__E2E_CRON_SEEDED__', '1')
      }
    },
    STUB_SOURCE,
    JSON.stringify(DOC),
    seed.providers,
    seed.cron ?? EMPTY_CRON,
  )
  await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 })
  await page.waitForSelector('[data-page="cron"]', { timeout: 30000 })
  await gotoCron(page)
  return page
}

/**
 * 进「定时」页（侧栏九项一级 IA 之一，唯一宿主）。
 * **先等导航项再点**：reload 后 `AppSidebar` 还没挂载，直接 `clickEl` 会抛「找不到」而不是等。
 */
async function gotoCron(page: Page): Promise<void> {
  await page.waitForSelector('[data-page="cron"]', { timeout: 15000 })
  await clickEl(page, '[data-page="cron"]')
  await page.waitForSelector('[data-cron-page]', { timeout: 15000 })
}

/** 设置面板/页面内部会滚动，坐标点容易被别处接走 —— 一律 el.click() */
const clickEl = (page: Page, sel: string): Promise<void> =>
  page.evaluate((s: string) => {
    const el = document.querySelector<HTMLElement>(s)
    if (!el) throw new Error(`页面上找不到 ${s}`)
    el.click()
  }, sel)

/** 原生 setter + input 事件：v-model 听 input；textarea 与 input 的 value 描述符分属不同原型 */
const setValue = (page: Page, sel: string, value: string): Promise<void> =>
  page.evaluate(
    (s: string, v: string) => {
      const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(s)
      if (!el) throw new Error(`找不到输入框 ${s}`)
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    },
    sel,
    value,
  )

const text = (page: Page, sel: string): Promise<string> =>
  page.evaluate((s: string) => (document.querySelector(s)?.textContent ?? '').trim(), sel)

const attr = (page: Page, sel: string, name: string): Promise<string | null> =>
  page.evaluate((s: string, n: string) => document.querySelector(s)?.getAttribute(n) ?? null, sel, name)

const has = (page: Page, sel: string): Promise<boolean> =>
  page.evaluate((s: string) => !!document.querySelector(s), sel)

const count = (page: Page, sel: string): Promise<number> =>
  page.evaluate((s: string) => document.querySelectorAll(s).length, sel)

const value = (page: Page, sel: string): Promise<string> =>
  page.evaluate((s: string) => (document.querySelector<HTMLInputElement | HTMLTextAreaElement>(s)?.value ?? ''), sel)

/** 盘上那份定时文档的原文（拒收类用例要比「逐字未变」） */
const cronRaw = (page: Page): Promise<string | null> =>
  page.evaluate(() => localStorage.getItem('modulo.__stubdoc.modulo.cron.v1'))

const cronDoc = async (page: Page): Promise<CronDoc> =>
  JSON.parse((await cronRaw(page)) ?? '{"schemaVersion":1,"tasks":[],"runs":[]}') as CronDoc

const WD_NOTE = '.cp-repeat[aria-label="每周几跑，不选就是每天"] .rep-note'
const MD_NOTE = '.cp-repeat[aria-label="每月几号跑，不填就是每天"] .rep-note'

describe.skipIf(skip)('定时任务建任务表单（真浏览器 · 五条）', () => {
  it('建一条「每天」任务：列表行与字段级落盘都对，reload 后还在', async () => {
    const errs: string[] = []
    const page = await open(errs, { providers: TWO_PROVIDERS })

    await clickEl(page, '[data-cron-add]')
    await page.waitForSelector('[data-cron-prompt]', { timeout: 10000 })
    await setValue(page, '[data-cron-time]', '09:30')
    await setValue(page, '[data-cron-prompt]', '把今天的要点写成一句话')
    await clickEl(page, '[data-cron-submit]')
    await page.waitForSelector('[data-cron-task]', { timeout: 10000 })

    expect(await text(page, '[data-cron-task] .t')).toBe('09:30 · 把今天的要点写成一句话')
    expect(await text(page, '[data-cron-status]')).toBe('等第一次')
    expect(await count(page, '[data-cron-prompt]'), '保存成功后表单收起').toBe(0)
    expect(await has(page, '[data-cron-notice]'), '成功不该留一条红字').toBe(false)

    // 字段级落盘：id / 三格 / 默认 provider / enabled / createdAt。「每天」的落盘表达是
    // **没有 weekday / monthday 键**（源码 `...(weekday.length ? {weekday} : {})`），
    // 不是 weekday:[]，所以用键清单钉死，而不是只 assert 两个 undefined。
    const doc = await cronDoc(page)
    expect(doc.tasks).toHaveLength(1)
    const t = doc.tasks[0]!
    expect(t.id).toMatch(/^c[0-9a-z]+$/)
    expect(t.prompt).toBe('把今天的要点写成一句话')
    expect(t.time).toBe('09:30')
    expect(t.providerId, '两个服务时表单默认落第一个').toBe('p1')
    expect(t.enabled).toBe(true)
    expect(typeof t.createdAt).toBe('number')
    expect(Object.keys(t).sort()).toEqual(['createdAt', 'enabled', 'id', 'prompt', 'providerId', 'time'])
    expect('weekday' in t).toBe(false)
    expect('monthday' in t).toBe(false)

    // F-48：桌面端落盘走 Rust 命令 cron_save，不再经通用 write_doc 落定时键
    const calls = await page.evaluate(
      () =>
        (window as unknown as { __STUB_CALLS__?: { cmd: string; args?: { name?: string } }[] })
          .__STUB_CALLS__ ?? [],
    )
    expect(calls.some((c) => c.cmd === 'cron_save'), '落盘走 cron_save').toBe(true)
    expect(
      calls.filter((c) => c.cmd === 'write_doc' && c.args?.name === 'modulo.cron.v1'),
      '不再经 write_doc 落定时任务',
    ).toHaveLength(0)

    // reload：DATA_KEYS 里登记了 `modulo.cron.v1`，写得下去就要读得回来
    await page.reload({ waitUntil: 'networkidle2' })
    await gotoCron(page)
    await page.waitForSelector('[data-cron-task]', { timeout: 10000 })
    expect(await text(page, '[data-cron-task] .t')).toBe('09:30 · 把今天的要点写成一句话')
    expect(await text(page, '[data-cron-status]')).toBe('等第一次')
    expect((await cronDoc(page)).tasks).toHaveLength(1)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('周几多选 + 每月几号：AND 语义、数字落盘、列表三段式，坏月日拒收不碰盘', async () => {
    const errs: string[] = []
    const page = await open(errs, { providers: TWO_PROVIDERS })

    await clickEl(page, '[data-cron-add]')
    await page.waitForSelector('[data-cron-prompt]', { timeout: 10000 })
    expect(await text(page, WD_NOTE), '默认每天').toBe('每天')

    await clickEl(page, '[data-cron-repeat="3"]')
    await clickEl(page, '[data-cron-repeat="5"]')
    expect(await attr(page, '[data-cron-repeat="3"]', 'aria-pressed')).toBe('true')
    expect(await attr(page, '[data-cron-repeat="5"]', 'aria-pressed')).toBe('true')
    expect(await text(page, WD_NOTE), 'weekdayLabel 直接拼接、无分隔符').toBe('每周三五')

    // 再点一次取消：3 取消后剩 [5] ⇒ 「每周五」（不是回落到每天）
    await clickEl(page, '[data-cron-repeat="3"]')
    expect(await attr(page, '[data-cron-repeat="3"]', 'aria-pressed')).toBe('false')
    expect(await text(page, WD_NOTE)).toBe('每周五')
    // 5 也取消 ⇒ 空数组渲回「每天」（判定层「空=每天」的界面口径）
    await clickEl(page, '[data-cron-repeat="5"]')
    expect(await text(page, WD_NOTE), '全取消回落每天').toBe('每天')
    // 再点回来，为落盘断言凑出 [3, 5]
    await clickEl(page, '[data-cron-repeat="3"]')
    await clickEl(page, '[data-cron-repeat="5"]')
    expect(await text(page, WD_NOTE)).toBe('每周三五')

    await setValue(page, '[data-cron-monthday]', '15')
    expect(await text(page, MD_NOTE)).toBe('每月 15 号')
    await setValue(page, '[data-cron-time]', '09:30')
    await setValue(page, '[data-cron-prompt]', '每两周汇总')
    await clickEl(page, '[data-cron-submit]')
    await page.waitForSelector('[data-cron-task]', { timeout: 10000 })

    const doc = await cronDoc(page)
    expect(doc.tasks).toHaveLength(1)
    const t = doc.tasks[0]!
    expect(t.weekday, '升序数字数组').toEqual([3, 5])
    expect(t.monthday, 'v-model.number ⇒ 数字，不是字符串').toBe(15)
    expect(typeof t.monthday).toBe('number')
    expect(await text(page, '[data-cron-task] .t')).toBe('09:30 · 每周三五 · 每月 15 号 · 每两周汇总')

    // reload 只体现在列表行；表单重开是默认值（空周几 / 空月日），不是任务回显
    await page.reload({ waitUntil: 'networkidle2' })
    await gotoCron(page)
    await page.waitForSelector('[data-cron-task]', { timeout: 10000 })
    expect(await text(page, '[data-cron-task] .t')).toBe('09:30 · 每周三五 · 每月 15 号 · 每两周汇总')

    await clickEl(page, '[data-cron-add]')
    await page.waitForSelector('[data-cron-prompt]', { timeout: 10000 })
    expect(await attr(page, '[data-cron-repeat="3"]', 'aria-pressed')).toBe('false')
    expect(await attr(page, '[data-cron-repeat="5"]', 'aria-pressed')).toBe('false')
    expect(await text(page, WD_NOTE)).toBe('每天')
    expect(await value(page, '[data-cron-monthday]')).toBe('')

    // 反例：monthday=0（min=1 挡不住 setter）⇒ 拒收且盘逐字未变
    await setValue(page, '[data-cron-monthday]', '0')
    await setValue(page, '[data-cron-time]', '10:00')
    await setValue(page, '[data-cron-prompt]', '坏月日')
    const before = await cronRaw(page)
    await clickEl(page, '[data-cron-submit]')
    await page.waitForSelector('[data-cron-notice]', { timeout: 10000 })
    expect(await text(page, '[data-cron-notice]')).toBe('重复规则不合法（每月几日要是 1–31 的整数）')
    expect(await cronRaw(page), '拒收不碰盘').toBe(before)
    expect((await cronDoc(page)).tasks).toHaveLength(1)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('周报/月报模板 + 四类拒收：notice 逐字、盘上一个字节都不写', async () => {
    const errs: string[] = []
    const page = await open(errs, { providers: TWO_PROVIDERS })

    await clickEl(page, '[data-cron-add]')
    await page.waitForSelector('[data-cron-prompt]', { timeout: 10000 })

    // 「周报」模板
    await clickEl(page, '[data-cron-template]')
    expect((await value(page, '[data-cron-prompt]')).startsWith('写一份本周小结')).toBe(true)
    expect(await value(page, '[data-cron-time]')).toBe('17:30')
    expect(await attr(page, '[data-cron-repeat="5"]', 'aria-pressed')).toBe('true')
    expect(await value(page, '[data-cron-monthday]')).toBe('')

    // 「月报」模板
    await clickEl(page, '[data-cron-template-monthly]')
    expect((await value(page, '[data-cron-prompt]')).startsWith('写一份本月小结')).toBe(true)
    expect(await value(page, '[data-cron-time]')).toBe('09:00')
    expect(await value(page, '[data-cron-monthday]')).toBe('1')
    for (const d of [0, 1, 2, 3, 4, 5, 6]) {
      expect(await attr(page, `[data-cron-repeat="${d}"]`, 'aria-pressed')).toBe('false')
    }

    // 拒收 1：时间空串
    await setValue(page, '[data-cron-time]', '')
    let before = await cronRaw(page)
    await clickEl(page, '[data-cron-submit]')
    await page.waitForSelector('[data-cron-notice]', { timeout: 10000 })
    expect(await text(page, '[data-cron-notice]')).toBe('时间要是 HH:MM（比如 09:00）')
    expect(await cronRaw(page), '拒收 1 不碰盘').toBe(before)

    // 拒收 2：提示词 4001 字（上限 4000）
    await setValue(page, '[data-cron-time]', '09:00')
    await setValue(page, '[data-cron-prompt]', '字'.repeat(4001))
    before = await cronRaw(page)
    await clickEl(page, '[data-cron-submit]')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-cron-notice]')?.textContent ===
        '提示词太长（上限 4000 字）——太长的活不适合一句话交给后台',
      { timeout: 10000 },
    )
    expect(await cronRaw(page), '拒收 2 不碰盘').toBe(before)

    // 拒收 3：同 time 同 prompt。先真建一条（远未来的点，冻结时钟下不会到点）
    await setValue(page, '[data-cron-time]', '23:59')
    await setValue(page, '[data-cron-prompt]', '已有的任务')
    await setValue(page, '[data-cron-monthday]', '')
    await clickEl(page, '[data-cron-submit]')
    await page.waitForSelector('[data-cron-task]', { timeout: 10000 })
    expect(await has(page, '[data-cron-notice]'), '建成后红字要消失').toBe(false)
    before = await cronRaw(page)
    expect((await cronDoc(page)).tasks).toHaveLength(1)

    await clickEl(page, '[data-cron-add]')
    await page.waitForSelector('[data-cron-prompt]', { timeout: 10000 })
    await setValue(page, '[data-cron-time]', '23:59')
    await setValue(page, '[data-cron-prompt]', '已有的任务')
    await clickEl(page, '[data-cron-submit]')
    await page.waitForFunction(
      () => document.querySelector('[data-cron-notice]')?.textContent === '这个时间已经有一条一样的任务了',
      { timeout: 10000 },
    )
    expect(await cronRaw(page), '拒收 3 不碰盘').toBe(before)
    expect((await cronDoc(page)).tasks).toHaveLength(1)

    // 拒收 4：盘里已有 8 条，再建第 9 条
    const full = JSON.stringify({
      schemaVersion: 1,
      tasks: Array.from({ length: 8 }, (_, i) => ({
        id: `c${i + 1}`,
        prompt: `任务${i}`,
        time: `23:0${i}`,
        providerId: 'p1',
        // 停用：boot tick 既不 due 也不记「错过」，8 条上限与逐字比对不受时钟影响
        enabled: false,
        createdAt: 0,
      })),
      runs: [],
    })
    const page8 = await open(errs, { providers: TWO_PROVIDERS, cron: full })
    await page8.waitForFunction(() => document.querySelectorAll('[data-cron-task]').length === 8, {
      timeout: 10000,
    })
    await clickEl(page8, '[data-cron-add]')
    await page8.waitForSelector('[data-cron-prompt]', { timeout: 10000 })
    await setValue(page8, '[data-cron-time]', '10:00')
    await setValue(page8, '[data-cron-prompt]', '第九条')
    before = await cronRaw(page8)
    await clickEl(page8, '[data-cron-submit]')
    await page8.waitForFunction(
      () => document.querySelector('[data-cron-notice]')?.textContent === '最多 8 个任务',
      { timeout: 10000 },
    )
    expect(await cronRaw(page8), '拒收 4 不碰盘').toBe(before)
    expect((await cronDoc(page8)).tasks).toHaveLength(8)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('provider 选择器：多服务可选、单服务是纯文本、「已删服务」如实标记', async () => {
    const errs: string[] = []
    const page = await open(errs, { providers: TWO_PROVIDERS })
    await clickEl(page, '[data-cron-add]')
    await page.waitForSelector('[data-cron-prompt]', { timeout: 10000 })
    expect(await has(page, '[data-cron-provider]'), '两个服务 ⇒ 选择器出现').toBe(true)
    expect(await count(page, '[data-cron-provider] option')).toBe(2)
    await page.select('[data-cron-provider]', 'p2')
    await setValue(page, '[data-cron-time]', '09:30')
    await setValue(page, '[data-cron-prompt]', '用第二个服务')
    await clickEl(page, '[data-cron-submit]')
    await page.waitForSelector('[data-cron-task]', { timeout: 10000 })
    expect((await cronDoc(page)).tasks[0]!.providerId).toBe('p2')

    // 单个服务：没有选择器，改为纯文本（这两个种子各断言一次，防「选择器永远命中」的假绿）
    const one = await open(errs, { providers: ONE_PROVIDER })
    await clickEl(one, '[data-cron-add]')
    await one.waitForSelector('[data-cron-prompt]', { timeout: 10000 })
    expect(await has(one, '[data-cron-provider]')).toBe(false)
    expect(await text(one, '.cp-form .cp-hint')).toBe('用模型服务：gpt-4o-mini')

    // 已删服务：种子任务指着不存在的 p9 ⇒ 行上有标记、文本与 title 都如实说
    const missing = JSON.stringify({
      schemaVersion: 1,
      tasks: [
        { id: 'c9', prompt: '旧任务', time: '23:59', providerId: 'p9', enabled: false, createdAt: 0 },
        { id: 'c1', prompt: '正常任务', time: '23:58', providerId: 'p1', enabled: false, createdAt: 0 },
      ],
      runs: [],
    })
    const miss = await open(errs, { providers: TWO_PROVIDERS, cron: missing })
    await miss.waitForSelector('[data-cron-task="c9"]', { timeout: 10000 })
    expect(await attr(miss, '[data-cron-task="c9"]', 'data-cron-provider-missing'), '空属性 = 有标记').toBe('')
    expect(await text(miss, '[data-cron-task="c9"] .t')).toContain('· 服务已删除')
    expect(await attr(miss, '[data-cron-task="c9"]', 'title')).toContain('指定的模型服务已删除，到点会失败')
    // 反例：指向存在服务的任务不得带标记
    expect(await attr(miss, '[data-cron-task="c1"]', 'data-cron-provider-missing')).toBeNull()
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('没有模型服务：表单是诚实的死按钮，点了也不落盘', async () => {
    const errs: string[] = []
    const page = await open(errs, { providers: null })

    await clickEl(page, '[data-cron-add]')
    await page.waitForSelector('[data-cron-prompt]', { timeout: 10000 })
    expect(await text(page, '.cp-form .cp-hint')).toBe(
      '还没有模型服务 —— 先去「设置 → 实验室」配一个再建任务。',
    )
    expect(await has(page, '[data-cron-provider]'), '没有服务就没有选择器').toBe(false)
    expect(
      await page.evaluate(
        () => (document.querySelector('[data-cron-submit]') as HTMLButtonElement | null)?.disabled,
      ),
      '没有服务 / 提示词为空 ⇒ 建任务按钮必须禁用',
    ).toBe(true)

    // 再硬点一次：disabled 按钮的 el.click() 不该放行（防「看着禁用其实能点」）
    await clickEl(page, '[data-cron-submit]')
    expect(await count(page, '[data-cron-task]')).toBe(0)
    expect((await cronDoc(page)).tasks).toHaveLength(0)
    // 禁用的表单也不该自己收回：用户还要能看见那句话
    expect(await has(page, '[data-cron-prompt]')).toBe(true)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })
})
