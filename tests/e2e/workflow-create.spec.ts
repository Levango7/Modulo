/**
 * 工作流「建流程」表单整链的真浏览器 E2E（组件层 E2E 第三批 · 五条）。
 *
 * 补的是哪一格：`tests/e2e/chat-dock.spec.ts` 里那条工作流用例是**种子流程真跑**
 * （seed 已有 flow 才能点「跑一遍」），建流程表单一次都没被真浏览器点过；而判定层
 * （步骤数 2–6、名字上限、空步 / 超长步拒收、provider 选择、六条上限）在
 * `tests/vue/workflow.test.ts` / `tests/vue/useWorkflow.test.ts` 已有。本文件补的是
 * 「人在左栏填名字 + 步骤 → 界面逐字报错或落盘 → reload 读回」。
 *
 * 形态：会话栏 `.rail` 在宽视口才常驻（容器宽口径，同 chat-dock 的 `wide`），且
 * 「工作流」节 `v-if="isDesktop"` 才渲染 ⇒ 必须注 `tauri-stub.js` 并开 1760 视口。
 * 桩把「盘」放在 `localStorage['modulo.__stubdoc.<name>']`，工作流文档名是
 * `modulo.workflow.v1`（存储键 `WORKFLOW_DOC_KEY`）；模型服务配置文档是
 * `modulo.__stubdoc.ai-settings.v1`。
 *
 * 确定性纪律（与 cron-create 同款）：
 * 1. **种盘幂等哨兵** `__E2E_WF_SEEDED__`：`evaluateOnNewDocument` 每次导航（含 reload）
 *    都会跑，不设防会在 reload 那一瞬用种子覆盖用例中途写穿的结果。
 * 2. **拒收类逐字比对盘上原文**：每次拒收都把 `wfRaw` 与提交前逐字比对，不只断言
 *    「列表条数没变」。
 *
 * 选择器真相源：`src/vue/components/SessionRail.vue`；判定与上限：`src/vue/workflow.ts`；
 * 落盘胶水：`src/vue/useWorkflow.ts`。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import puppeteer from 'puppeteer-core'
import type { Browser, Page } from 'puppeteer-core'
import { chromePath, enterWorkbench } from './chrome'

const EXE = chromePath()
const skip = !EXE

let url = 'http://localhost:1430'
beforeAll(() => {
  url = process.env.MODULO_URL ?? url
})
const STUB_SOURCE = readFileSync(resolve(__dirname, 'tauri-stub.js'), 'utf8')

/** 只上一张待办卡：版面非空（不进首启向导），又不引入与工作流无关的卡片噪声 */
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

/** 桩里「盘」上的工作流文档（`serializeWorkflowDoc` 同格：schemaVersion + flows + runs） */
interface WfFlow {
  id: string
  name: string
  steps: { id: string; prompt: string }[]
  providerId: string
  createdAt: number
}
interface WfRun {
  id: string
  flowId: string
  at: number
  status: 'ok' | 'error'
  steps: { stepId: string; text: string; error?: string }[]
  error?: string
}
interface WfDoc {
  schemaVersion: number
  flows: WfFlow[]
  runs: WfRun[]
}

const EMPTY_WF = '{"schemaVersion":1,"flows":[],"runs":[]}'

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
  /** 预置工作流文档（原样写进 `modulo.__stubdoc.modulo.workflow.v1`；不给 = 盘上无文档） */
  workflow?: string
}

/**
 * 开一页：注桩（桌面形态）+ 种版面 / AI 配置 / 工作流文档，然后进「工作台」。
 * 宽视口 1760：会话栏 `.rail` 常驻的档位（同 chat-dock 的 wide 口径）。
 */
async function open(errs: string[], seed: Seed): Promise<Page> {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  page.on('pageerror', (e: unknown) => errs.push(String((e as Error).message).slice(0, 160)))
  await page.setViewport({ width: 1760, height: 900, deviceScaleFactor: 1 })
  await page.evaluateOnNewDocument(
    (src: string, docJson: string, aiJson: string | null, wfJson: string | null) => {
      new Function(src)()
      localStorage.setItem('modulo.layout.v1', docJson)
      // 幂等哨兵：reload 会重跑本段，不设防会把中途写穿的结果改回种子
      if (localStorage.getItem('__E2E_WF_SEEDED__') !== '1') {
        if (aiJson !== null) localStorage.setItem('modulo.__stubdoc.ai-settings.v1', aiJson)
        if (wfJson !== null) localStorage.setItem('modulo.__stubdoc.modulo.workflow.v1', wfJson)
        localStorage.setItem('__E2E_WF_SEEDED__', '1')
      }
    },
    STUB_SOURCE,
    JSON.stringify(DOC),
    seed.providers,
    seed.workflow ?? null,
  )
  await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 })
  await page.waitForSelector('.rail button[data-mode="workbench"]', { timeout: 30000 })
  await enterWorkbench(page)
  await page.waitForSelector('[data-wf-add]', { timeout: 15000 })
  return page
}

/** 栏里按钮走 el.click()：别处浮层盖着也不会被坐标点接走 */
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

const disabled = (page: Page, sel: string): Promise<boolean> =>
  page.evaluate((s: string) => (document.querySelector(s) as HTMLButtonElement | null)?.disabled ?? false, sel)

/** 盘上那份工作流文档的原文（拒收类用例要比「逐字未变」） */
const wfRaw = (page: Page): Promise<string | null> =>
  page.evaluate(() => localStorage.getItem('modulo.__stubdoc.modulo.workflow.v1'))

const wfDoc = async (page: Page): Promise<WfDoc> =>
  JSON.parse((await wfRaw(page)) ?? EMPTY_WF) as WfDoc

/** 打开「加一个工作流」表单（调用方保证此刻表单是收起的） */
async function openForm(page: Page): Promise<void> {
  await clickEl(page, '[data-wf-add]')
  await page.waitForSelector('[data-wf-name]', { timeout: 10000 })
}

/** 填名字 + 按顺序填已有步骤（不增删步骤） */
async function fillFlow(page: Page, name: string, prompts: string[]): Promise<void> {
  await setValue(page, '[data-wf-name]', name)
  for (const [i, p] of prompts.entries()) {
    await setValue(page, `[data-wf-step="${i}"]`, p)
  }
}

/** 删除按钮没有独立 data 属性：从含 `[data-wf-flow="id"]` 的 li 内找 `button[data-confirm]` */
const delAttr = (page: Page, flowId: string, name: string): Promise<string | null> =>
  page.evaluate(
    (id: string, n: string) => {
      const li = document.querySelector(`[data-wf-flow="${id}"]`)?.closest('li')
      return li?.querySelector('button[data-confirm]')?.getAttribute(n) ?? null
    },
    flowId,
    name,
  )

const clickDelete = (page: Page, flowId: string): Promise<void> =>
  page.evaluate((id: string) => {
    const li = document.querySelector(`[data-wf-flow="${id}"]`)?.closest('li')
    const btn = li?.querySelector<HTMLButtonElement>('button[data-confirm]')
    if (!btn) throw new Error(`找不到删除按钮：${id}`)
    btn.click()
  }, flowId)

/** 精确等 notice 文案：拒收类必须逐字对 `addFlow` 的 rejected[0] */
const waitNotice = async (page: Page, expected: string): Promise<void> => {
  await page.waitForFunction(
    (want: string) => document.querySelector('[data-wf-notice]')?.textContent === want,
    { timeout: 10000 },
    expected,
  )
}

describe.skipIf(skip)('工作流建流程表单（真浏览器 · 五条）', () => {
  it('建一条两步工作流：列表行与字段级落盘都对，reload 后还在', async () => {
    const errs: string[] = []
    const page = await open(errs, { providers: TWO_PROVIDERS })

    await openForm(page)
    await fillFlow(page, '搜集再归纳', ['先搜集本周的行业动态', '归纳成三条要点'])
    await clickEl(page, '[data-wf-submit]')
    await page.waitForSelector('[data-wf-flow]', { timeout: 10000 })

    const id = await attr(page, '[data-wf-flow]', 'data-wf-flow')
    expect(id, '流程 id 形如 w<base36>').toMatch(/^w[0-9a-z]+$/)
    expect(await text(page, '[data-wf-flow] .t')).toBe('搜集再归纳')
    expect(await text(page, `[data-wf-status="${id}"]`)).toBe('2 步 · 等第一次')
    expect(await count(page, '[data-wf-name]'), '保存成功后表单收起').toBe(0)
    expect(await has(page, '[data-wf-notice]'), '成功不该留一条红字').toBe(false)

    // 字段级落盘：id 形 / 名字 / 默认 provider（两服务时取第一个）/ createdAt / 两步 id+prompt
    const doc = await wfDoc(page)
    expect(Object.keys(doc).sort()).toEqual(['flows', 'runs', 'schemaVersion'])
    expect(doc.schemaVersion).toBe(1)
    expect(doc.flows).toHaveLength(1)
    expect(doc.runs).toEqual([])
    const f = doc.flows[0]!
    expect(f.id).toMatch(/^w[0-9a-z]+$/)
    expect(f.name).toBe('搜集再归纳')
    expect(f.providerId, '两个服务时表单默认落第一个').toBe('p1')
    expect(typeof f.createdAt).toBe('number')
    expect(Number.isInteger(f.createdAt)).toBe(true)
    expect(f.createdAt).toBeGreaterThan(0)
    expect(Object.keys(f).sort()).toEqual(['createdAt', 'id', 'name', 'providerId', 'steps'])
    expect(f.steps).toHaveLength(2)
    expect(f.steps[0]!.id).toMatch(/^s[0-9a-z]+$/)
    expect(f.steps[0]!.prompt).toBe('先搜集本周的行业动态')
    expect(f.steps[1]!.id, '同一次建流程共用时钟：第二步带 -1 后缀').toBe(`${f.steps[0]!.id}-1`)
    expect(f.steps[1]!.prompt).toBe('归纳成三条要点')
    expect(Object.keys(f.steps[0]!).sort()).toEqual(['id', 'prompt'])
    expect(Object.keys(f.steps[1]!).sort()).toEqual(['id', 'prompt'])

    // F-45：桌面端落盘走 Rust 命令 workflow_save，不再经通用 write_doc 落工作流键
    const calls = await page.evaluate(
      () =>
        (window as unknown as { __STUB_CALLS__?: { cmd: string; args?: { name?: string } }[] }).__STUB_CALLS__ ?? [],
    )
    expect(calls.some((c) => c.cmd === 'workflow_save'), '落盘走 workflow_save').toBe(true)
    expect(
      calls.filter((c) => c.cmd === 'write_doc' && c.args?.name === 'modulo.workflow.v1'),
      '不再经 write_doc 落工作流',
    ).toHaveLength(0)

    // reload：WORKFLOW_DOC_KEY 登记在 DATA_KEYS 里，写得下去就要读得回来
    await page.reload({ waitUntil: 'networkidle2' })
    await enterWorkbench(page)
    await page.waitForSelector('[data-wf-flow]', { timeout: 15000 })
    expect(await attr(page, '[data-wf-flow]', 'data-wf-flow')).toBe(id)
    expect(await text(page, '[data-wf-flow] .t')).toBe('搜集再归纳')
    expect(await text(page, `[data-wf-status="${id}"]`)).toBe('2 步 · 等第一次')
    expect((await wfDoc(page)).flows).toHaveLength(1)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('步数闸门：加一步封顶 6、逐条删到 1 步后提交拒收且不碰盘', async () => {
    const errs: string[] = []
    const page = await open(errs, { providers: TWO_PROVIDERS })

    await openForm(page)
    expect(await count(page, '[data-wf-step]'), '默认两步').toBe(2)
    for (let want = 3; want <= 6; want++) {
      await clickEl(page, '[data-wf-add-step]')
      await page.waitForFunction(
        (n: number) => document.querySelectorAll('[data-wf-step]').length === n,
        { timeout: 5000 },
        want,
      )
    }
    expect(await has(page, '[data-wf-notice]'), '正常加步不该留红字').toBe(false)

    // 顶到 6 再点：组件自己封顶并给提示（不是 addFlow 的拒收）
    await clickEl(page, '[data-wf-add-step]')
    await waitNotice(page, '最多 6 步（一步就是一次模型调用）')
    expect(await count(page, '[data-wf-step]')).toBe(6)

    // 逐条删到 1 步：删按钮只在步数 > 1 时渲染，删到 1 步时全消失
    for (let want = 5; want >= 1; want--) {
      await clickEl(page, '[data-wf-step-remove="0"]')
      await page.waitForFunction(
        (n: number) => document.querySelectorAll('[data-wf-step]').length === n,
        { timeout: 5000 },
        want,
      )
    }
    expect(await count(page, '[data-wf-step-remove]'), '只剩一步就没有删按钮').toBe(0)

    await setValue(page, '[data-wf-name]', '一步不够')
    await setValue(page, '[data-wf-step="0"]', '只做一件事')
    expect(await wfRaw(page), '还没提交过，盘上不该有文档').toBeNull()
    await clickEl(page, '[data-wf-submit]')
    await waitNotice(page, '工作流至少 2 步（一步是聊天，两步以上才是流程）')
    expect(await wfRaw(page), '拒收不碰盘').toBeNull()
    expect(await has(page, '[data-wf-name]'), '拒收后表单不收起').toBe(true)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('表单拒收：空名禁用、空步、超长步、超长名逐字报错且不碰盘', async () => {
    const errs: string[] = []
    const page = await open(errs, { providers: TWO_PROVIDERS })

    await openForm(page)
    // ① 空名：提交按钮 disabled=true，硬点也不该落盘 / 不该冒红字
    expect(await disabled(page, '[data-wf-submit]'), '空名禁用').toBe(true)
    await clickEl(page, '[data-wf-submit]')
    expect(await wfRaw(page)).toBeNull()
    expect(await has(page, '[data-wf-notice]'), '禁用按钮点了不该冒红字').toBe(false)
    expect(await has(page, '[data-wf-name]'), '没提交成功表单不收起').toBe(true)

    // ② 填名但留空第 2 步
    await setValue(page, '[data-wf-name]', '有空步')
    await page.waitForFunction(
      () => (document.querySelector('[data-wf-submit]') as HTMLButtonElement | null)?.disabled === false,
      { timeout: 5000 },
    )
    await setValue(page, '[data-wf-step="0"]', '第一步')
    expect(await wfRaw(page)).toBeNull()
    await clickEl(page, '[data-wf-submit]')
    await waitNotice(page, '第 2 步还没写要做的事')
    expect(await wfRaw(page), '拒收 ② 不碰盘').toBeNull()

    // ③ 第 1 步 2001 字（上限 2000）：超长拒收不截断
    await setValue(page, '[data-wf-step="0"]', '字'.repeat(2001))
    await setValue(page, '[data-wf-step="1"]', '第二步')
    expect(await wfRaw(page)).toBeNull()
    await clickEl(page, '[data-wf-submit]')
    await waitNotice(page, '第 1 步的提示词太长（上限 2000 字）——太长会悄悄改掉这一步的语义')
    expect(await wfRaw(page), '拒收 ③ 不碰盘').toBeNull()

    // ④ 名字 41 字（上限 40）+ 合法两步
    await setValue(page, '[data-wf-step="0"]', '甲')
    await setValue(page, '[data-wf-step="1"]', '乙')
    await setValue(page, '[data-wf-name]', '名'.repeat(41))
    expect(await wfRaw(page)).toBeNull()
    await clickEl(page, '[data-wf-submit]')
    await waitNotice(page, '名字太长（上限 40 字）')
    expect(await wfRaw(page), '拒收 ④ 不碰盘').toBeNull()
    expect(await has(page, '[data-wf-name]'), '拒收后表单仍在').toBe(true)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('provider 三形态：多服务可选、单服务纯文本、无服务如实钉现状', async () => {
    const errs: string[] = []

    // ① 两个服务：选择器出现、两张 option、选 p2 建流程落 p2
    const two = await open(errs, { providers: TWO_PROVIDERS })
    await openForm(two)
    expect(await has(two, '[data-wf-provider]'), '两个服务 ⇒ 选择器出现').toBe(true)
    expect(await count(two, '[data-wf-provider] option')).toBe(2)
    expect(
      await two.evaluate(() =>
        [...document.querySelectorAll('[data-wf-provider] option')].map((o) => (o.textContent ?? '').trim()),
      ),
    ).toEqual(['gpt-4o-mini', 'gpt-4o'])
    await two.select('[data-wf-provider]', 'p2')
    await fillFlow(two, '选第二个服务', ['先起草', '再核对'])
    await clickEl(two, '[data-wf-submit]')
    await two.waitForSelector('[data-wf-flow]', { timeout: 10000 })
    expect((await wfDoc(two)).flows[0]!.providerId).toBe('p2')

    // ② 单个服务：没有选择器，改为纯文本；建成功默认 p1
    const one = await open(errs, { providers: ONE_PROVIDER })
    await openForm(one)
    expect(await has(one, '[data-wf-provider]'), '单服务没有选择器').toBe(false)
    expect(await text(one, '.cron-form .preview-hint')).toBe('用模型服务：gpt-4o-mini')
    await fillFlow(one, '只有一个服务', ['先起草', '再核对'])
    await clickEl(one, '[data-wf-submit]')
    await one.waitForSelector('[data-wf-flow]', { timeout: 10000 })
    expect((await wfDoc(one)).flows[0]!.providerId).toBe('p1')

    // ③ 没有模型服务：如实钉现状 —— 按钮只按名字禁用（`!wfName.trim()`），
    //    填名后仍可提交并生成 providerId='' 的流程（不是「死按钮」）
    const none = await open(errs, { providers: null })
    await openForm(none)
    expect(await has(none, '[data-wf-provider]'), '没有服务就没有选择器').toBe(false)
    expect(await text(none, '.cron-form .preview-hint')).toBe(
      '还没有模型服务 —— 先去「设置 → 实验室」配一个再建工作流。',
    )
    expect(await disabled(none, '[data-wf-submit]'), '空名时按钮禁用').toBe(true)
    await fillFlow(none, '没配服务也建', ['先起草', '再核对'])
    await none.waitForFunction(
      () => (document.querySelector('[data-wf-submit]') as HTMLButtonElement | null)?.disabled === false,
      { timeout: 5000 },
    )
    expect(await disabled(none, '[data-wf-submit]'), '现状：填名后按钮就启用').toBe(false)
    await clickEl(none, '[data-wf-submit]')
    await none.waitForSelector('[data-wf-flow]', { timeout: 10000 })
    const nd = await wfDoc(none)
    expect(nd.flows).toHaveLength(1)
    expect(nd.flows[0]!.providerId, '现状如实：无服务时 providerId 落空串').toBe('')
    expect(await has(none, '[data-wf-notice]'), '成功不该留红字').toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('六条上限 + 取消 + 两次点击删除（连该流 runs 一并清）', async () => {
    const errs: string[] = []
    const sixFlows = JSON.stringify({
      schemaVersion: 1,
      flows: Array.from({ length: 6 }, (_, i) => ({
        id: `w${i + 1}`,
        name: `流程${i + 1}`,
        steps: [
          { id: `s${i + 1}a`, prompt: `第一步${i + 1}` },
          { id: `s${i + 1}b`, prompt: `第二步${i + 1}` },
        ],
        providerId: 'p1',
        createdAt: 0,
      })),
      runs: [],
    })
    const full = await open(errs, { providers: TWO_PROVIDERS, workflow: sixFlows })
    await full.waitForFunction(() => document.querySelectorAll('[data-wf-flow]').length === 6, {
      timeout: 15000,
    })
    const before = await wfRaw(full)

    // 空表单点取消：表单收起、盘无变化
    await openForm(full)
    expect(await has(full, '[data-wf-name]')).toBe(true)
    await clickEl(full, '[data-wf-cancel]')
    await full.waitForFunction(() => !document.querySelector('[data-wf-name]'), { timeout: 5000 })
    expect(await wfRaw(full), '取消不碰盘').toBe(before)
    expect(await count(full, '[data-wf-flow]')).toBe(6)

    // 再建第 7 条：最多 6 个工作流、盘仍 6 条
    await openForm(full)
    await fillFlow(full, '第七条', ['再试一步', '再试两步'])
    await clickEl(full, '[data-wf-submit]')
    await waitNotice(full, '最多 6 个工作流')
    expect(await wfRaw(full), '超上限拒收不碰盘').toBe(before)
    expect((await wfDoc(full)).flows).toHaveLength(6)
    expect(await has(full, '[data-wf-name]'), '拒收后表单仍在').toBe(true)

    // 一条流程 + 一条它的运行记录：两步删除，第一次只确认，第二次删且清掉该流 runs
    const single = JSON.stringify({
      schemaVersion: 1,
      flows: [
        {
          id: 'w1',
          name: '删除目标',
          steps: [
            { id: 's1', prompt: '甲' },
            { id: 's2', prompt: '乙' },
          ],
          providerId: 'p1',
          createdAt: 0,
        },
      ],
      runs: [
        {
          id: 'r1',
          flowId: 'w1',
          at: 1700000000,
          status: 'ok',
          steps: [{ stepId: 's1', text: '产出' }],
        },
      ],
    })
    const one = await open(errs, { providers: TWO_PROVIDERS, workflow: single })
    await one.waitForSelector('[data-wf-flow="w1"]', { timeout: 15000 })
    expect(await text(one, '[data-wf-flow="w1"] .t')).toBe('删除目标')
    expect(await text(one, '[data-wf-status="w1"]')).toContain('跑完')
    expect(await delAttr(one, 'w1', 'data-confirm')).toBe('false')
    expect(await delAttr(one, 'w1', 'title')).toBe('删除工作流')
    const beforeDelete = await wfRaw(one)

    await clickDelete(one, 'w1')
    await one.waitForFunction(
      () => {
        const li = document.querySelector('[data-wf-flow="w1"]')?.closest('li')
        return li?.querySelector('button[data-confirm]')?.getAttribute('data-confirm') === 'true'
      },
      { timeout: 5000 },
    )
    expect(await delAttr(one, 'w1', 'title')).toBe('再点一次确认删除')
    expect(await has(one, '[data-wf-flow="w1"]'), '第一次点击只确认，不删').toBe(true)
    expect(await wfRaw(one), '第一次点击不碰盘').toBe(beforeDelete)
    expect((await wfDoc(one)).flows).toHaveLength(1)

    await clickDelete(one, 'w1')
    await one.waitForFunction(() => !document.querySelector('[data-wf-flow="w1"]'), { timeout: 5000 })
    const after = await wfDoc(one)
    expect(after.flows, '第二次点击才删，盘上 flows 清空').toEqual([])
    expect(after.runs, '该流的运行记录一并清').toEqual([])
    expect(await count(one, '[data-wf-flow]')).toBe(0)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })
})
