/**
 * F-10 设置分组 + 首启向导的 E2E（设计稿 `docs/design/F-10-SETTINGS-IA.md`）。
 *
 * 补的是哪一格：分组表与引导判据都有单测（`tests/vue/settingsNav.test.ts` / `onboarding.test.ts`），
 * 但"七组真点得开、网页版真少两组（桌面 / 实验室）、向导真能跳过且不再弹、关于里真能重播"这四件事
 * 只有组件层能证 —— 本仓没有组件测试设施（无 @vue/test-utils / jsdom），所以归 E2E。
 *
 * 桌面形态走 `tauri-stub.js`（`isDesktop` 由 `__TAURI_INTERNALS__` 决定，桌面组只在那时出现）；
 * 网页形态不注桩。**首启那几条不种 `modulo.template.v1`** —— `firstRun` 的判据是
 * 「版面为空且没挑过模板」，种了模板就等于替用户选过了，向导反而不该弹。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import puppeteer from 'puppeteer-core'
import type { Browser, Page } from 'puppeteer-core'
import { chromePath, enterWorkbench, gotoWorkbench } from './chrome'
import { TOOL_ENTRIES } from '../../src/vue/toolRegistry'

const EXE = chromePath()
const skip = !EXE

let url = 'http://localhost:1430'
beforeAll(() => {
  url = process.env.MODULO_URL ?? url
})
const STUB_SOURCE = readFileSync(resolve(__dirname, 'tauri-stub.js'), 'utf8')

/** 种一张待办卡：非首启（版面非空）用；首启那几条不种 */
const DOC = {
  schemaVersion: 1,
  cols: 12,
  items: [{ id: 'todo', variant: 'list', x: 0, y: 0, w: 4, h: 3 }],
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

interface OpenOpts {
  /** 桌面形态（注桩） */
  desktop?: boolean
  /** 种一张待办卡（= 非首启）。默认 true */
  seeded?: boolean
  /** 预置一份 `modulo.onboarding.v1`（桌面形态落在 `__stubdoc.` 前缀下） */
  onboarding?: string
}

async function open(opts: OpenOpts = {}, errs?: string[]): Promise<Page> {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  if (errs) page.on('pageerror', (e: unknown) => errs.push(String((e as Error).message).slice(0, 160)))
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
  await page.evaluateOnNewDocument(
    (src: string | null, docJson: string | null, onb: string | null) => {
      if (src) new Function(src)()
      if (docJson) localStorage.setItem('modulo.layout.v1', docJson)
      if (onb) localStorage.setItem('modulo.onboarding.v1', onb)
    },
    opts.desktop === false ? null : STUB_SOURCE,
    opts.seeded === false ? null : JSON.stringify(DOC),
    opts.onboarding ?? null,
  )
  await gotoWorkbench(page, url)
  await page.waitForSelector('button.wide[title="外观设置"]', { timeout: 15000 })
  return page
}

const openSettings = async (page: Page): Promise<void> => {
  await page.click('button.wide[title="外观设置"]')
  await page.waitForSelector('.panel .nav-item', { timeout: 10000 })
}

const navTitles = (page: Page): Promise<string[]> =>
  page.evaluate(() => [...document.querySelectorAll('.panel .nav-item')].map((b) => (b.textContent ?? '').trim()))

const clickGroup = async (page: Page, id: string): Promise<void> => {
  await page.click(`.panel .nav-item[data-group="${id}"]`)
  await page.waitForFunction(
    (g: string) => document.querySelector(`.panel .nav-item[data-group="${g}"]`)?.getAttribute('data-active') === 'true',
    { timeout: 10000 },
    id,
  )
}

const groupText = (page: Page): Promise<string> =>
  page.evaluate(() => ((document.querySelector('.panel .group') as HTMLElement | null)?.innerText ?? '').replace(/\s+/g, ' ').trim())

const has = (page: Page, sel: string): Promise<boolean> => page.evaluate((s: string) => !!document.querySelector(s), sel)

/** 桌面形态的盘：桩把 `write_doc` 落到这个前缀 */
const disk = (page: Page, key: string): Promise<string | null> =>
  page.evaluate((k: string) => localStorage.getItem('modulo.__stubdoc.' + k), key)

describe.skipIf(skip)('F-10 设置分组（桌面形态）', () => {
  it('侧栏七组按固定顺序排列，逐个点开都渲染出该组的内容', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await openSettings(page)

    expect(await navTitles(page)).toEqual(['外观', '版面与方案', '数据', '提醒', '桌面', '实验室', '关于'])

    // 外观：四张皮肤卡（aurora / ink / candy / glass）
    await clickGroup(page, 'appearance')
    expect(await page.evaluate(() => document.querySelectorAll('.panel .skin').length)).toBe(4)
    expect(await groupText(page)).toContain('强调色')

    // 版面与方案：模板入口 + 方案册
    await clickGroup(page, 'layout')
    expect(await has(page, '.panel [data-open-templates]')).toBe(true)
    expect(await groupText(page)).toContain('版面模板')

    // 数据：备份 + 同步 + 数据目录
    await clickGroup(page, 'data')
    const data = await groupText(page)
    expect(data).toContain('多端同步')
    expect(await has(page, '.panel .auto')).toBe(true)

    // 提醒：三个时间输入
    await clickGroup(page, 'reminders')
    expect(await page.evaluate(() => document.querySelectorAll('.panel .group input[type="time"]').length)).toBe(3)

    // 桌面：托盘开关 + 快捷键（桩给了两条）
    await clickGroup(page, 'desktop')
    expect(await groupText(page)).toContain('收进托盘')
    expect(await page.evaluate(() => document.querySelectorAll('.panel .keys li').length)).toBe(2)

    // 实验室（F-12）：AI 模型服务的配置入口 —— 空态那句要真渲染出来
    await clickGroup(page, 'lab')
    expect(await groupText(page)).toContain('AI 模型服务')
    expect(await has(page, '.panel [data-ai-empty], .panel [data-provider]')).toBe(true)
    // β1 运行时也必须真的挂到这一组；只有 LoomSection.vue 文件存在不算用户可达
    expect(await has(page, '.panel [data-loom-section]')).toBe(true)
    expect(await has(page, '.panel [data-loom-url]')).toBe(true)

    // 能力清单（通用 agent 转型 C1/C1.1/A1，2026-12-01）：只读列出全部内置工具与风险 / 审批 ——
    // 用户有权知道 AI 能做什么、哪一个是写入；这一块**没有任何开关**（点不动的按钮不摆）
    expect(await has(page, '.panel [data-tool-registry]')).toBe(true)
    expect(
      await page.evaluate(() => document.querySelectorAll('.panel [data-tool-registry-item]').length),
      '内置工具都要列出来',
    ).toBe(TOOL_ENTRIES.length)
    expect(await has(page, '.panel [data-tool-registry-item="context_read"][data-risk="read"]')).toBe(true)
    expect(await has(page, '.panel [data-tool-registry-item="todo_add"][data-risk="write"]')).toBe(true)
    // C1.1：审批档也要看得见（只读 / 写入不足以说明会不会打断用户）
    expect(await has(page, '.panel [data-tool-registry-item="context_read"][data-approval="auto"]')).toBe(true)
    expect(await has(page, '.panel [data-tool-registry-item="todo_add"][data-approval="always"]')).toBe(true)
    expect(
      await page.$eval('[data-tool-registry-item="todo_add"] .appr', (el) => el.textContent ?? ''),
    ).toContain('每次确认')
    // 全部行逐条与注册表比对（不是只钉两行 —— 防止 data-approval 被按 wire 名写死）
    const rows = await page.$$eval('.panel [data-tool-registry-item]', (els) =>
      els.map((el) => ({
        wire: el.getAttribute('data-tool-registry-item') ?? '',
        risk: el.getAttribute('data-risk') ?? '',
        approval: el.getAttribute('data-approval') ?? '',
        appr: el.querySelector('.appr')?.textContent?.trim() ?? '',
      })),
    )
    expect(rows).toHaveLength(TOOL_ENTRIES.length)
    // 顺序也是契约（清单按注册表顺序渲染，不是随便一个集合）
    expect(rows.map((r) => r.wire)).toEqual(TOOL_ENTRIES.map((e) => e.wireName))
    for (const e of TOOL_ENTRIES) {
      const row = rows.find((r) => r.wire === e.wireName)
      expect(row, `缺一行 ${e.wireName}`).toBeTruthy()
      expect(row!.risk, e.wireName).toBe(e.risk)
      expect(row!.approval, e.wireName).toBe(e.approval)
      expect(row!.appr, e.wireName).toBe(e.approval === 'always' ? '每次确认' : '自动')
    }
    expect(
      await page.evaluate(
        () => document.querySelectorAll('.panel [data-tool-registry] button, .panel [data-tool-registry] input').length,
      ),
      '能力清单是只读的，不该有任何控件',
    ).toBe(0)
    // C4 决策：history 不启用自动淘汰 —— 设置里只做只读用量说明
    expect(await has(page, '.panel [data-ai-history-usage]')).toBe(true)
    expect(await page.$eval('[data-ai-history-usage]', (el) => el.textContent ?? '')).toContain(
      '自动清理未启用',
    )

    // 关于：版本 + 重播引导
    await clickGroup(page, 'about')
    expect(await has(page, '.panel [data-replay-onboarding]')).toBe(true)
    expect(await groupText(page)).toContain('首启引导')

    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('织布机：一键添加到 MCP 服务（添加 → 落盘 → 再点无需改动，总开关不替你开）', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    // 装好了运行时的那台机器：LoomSection 在开实验室组时才挂载读状态，所以先种再开组
    await page.evaluate(() => {
      ;(window as unknown as { __STUB_LOOM_STATE__: unknown }).__STUB_LOOM_STATE__ = {
        current: 'v0.1.0',
        root: 'C:/loom-test',
        versions: ['v0.1.0'],
      }
    })
    await openSettings(page)
    await clickGroup(page, 'lab')
    await page.waitForSelector('[data-loom-enable]', { timeout: 10000 })

    await page.click('[data-loom-enable]')
    await page.waitForFunction(
      () => document.querySelector('[data-loom-notice]')?.textContent?.includes('已添加'),
      { timeout: 10000 },
    )
    const doc = await disk(page, 'modulo.mcp.v1')
    expect(doc).toContain('C:/loom-test/v0.1.0/python/python.exe')
    expect(doc).toContain('C:/loom-test/v0.1.0/run-mcp.py')
    // 总开关不替你开（用户自己拨）；提示里也说清还差「允许本会话」这道既有闸门
    expect(doc).toContain('"gate":false')
    expect(await groupText(page)).toContain('允许本会话')

    // 再点一次 = 无需改动（幂等：不重复加、不重写盘）
    await page.click('[data-loom-enable]')
    await page.waitForFunction(
      () => document.querySelector('[data-loom-notice]')?.textContent?.includes('无需改动'),
      { timeout: 10000 },
    )
    expect(await disk(page, 'modulo.mcp.v1')).toBe(doc)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('Esc 关面板；「挑一种排法」先关设置再开模板选择器（两个遮罩不叠）', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await openSettings(page)

    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('.panel .nav-item'), { timeout: 10000 })

    await openSettings(page)
    await clickGroup(page, 'layout')
    await page.click('.panel [data-open-templates]')
    await page.waitForFunction(
      () => !!document.querySelector('.scrim') && !document.querySelector('.panel .nav-item'),
      { timeout: 10000 },
    )
    // 模板选择器自己那套标记：至少能看到模板名
    expect(await page.evaluate(() => (document.body.innerText ?? '').includes('通用'))).toBe(true)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })
})

describe.skipIf(skip)('F-10 设置分组（网页形态）', () => {
  it('网页版五组：没有「桌面」与「实验室」，其余顺序不变', async () => {
    const errs: string[] = []
    const page = await open({ desktop: false }, errs)
    await openSettings(page)

    const titles = await navTitles(page)
    expect(titles).toEqual(['外观', '版面与方案', '数据', '提醒', '关于'])
    expect(titles).not.toContain('桌面')
    // 也不该有那两个按钮（藏起来 ≠ 没渲染）—— 网页版没有 Rust 出口，也没有凭据库
    expect(await has(page, '.panel .nav-item[data-group="desktop"]')).toBe(false)
    expect(await has(page, '.panel .nav-item[data-group="lab"]')).toBe(false)
    expect(titles).not.toContain('实验室')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })
})

describe.skipIf(skip)('首启一屏（2026-11-05 PR-C：三步向导收成一屏三动作）', () => {
  it('真首启弹一屏：先看模板 → 挑「专注」→ 版面真的换了，落盘 done', async () => {
    const errs: string[] = []
    const page = await open({ seeded: false }, errs)
    await page.waitForSelector('.wizard', { timeout: 15000 })
    // 首屏文案口径见 PRODUCT.md §1.1：主标题 + 副题，没有分步
    expect(await page.evaluate(() => (document.querySelector('.wizard')?.textContent ?? ''))).toContain('这一屏，交给 AI 布置。')
    expect(await page.evaluate(() => (document.querySelector('.wizard')?.textContent ?? ''))).not.toContain('第 1 步')

    // 「先看模板」：开门动作 —— 开模板选择器（引导自己关上）
    await page.click('.wizard [data-templates]')
    await page.waitForFunction(() => !document.querySelector('.wizard'), { timeout: 10000 })
    await page.waitForSelector('.picker[role="dialog"]', { timeout: 15000 })

    // 挑「专注」那张（不点任何门也能过，但点了就要真生效）
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll<HTMLElement>('.picker .card')].find((b) =>
        (b.textContent ?? '').includes('专注'),
      )
      btn?.click()
    })
    await page.waitForFunction(() => !document.querySelector('.picker[role="dialog"]'), { timeout: 10000 })

    // 落盘：done=true / skipped=false
    await page.waitForFunction(
      () => (localStorage.getItem('modulo.__stubdoc.modulo.onboarding.v1') ?? '').includes('"done":true'),
      { timeout: 15000 },
    )
    const saved = JSON.parse((await disk(page, 'modulo.onboarding.v1')) ?? '{}') as { done?: boolean; skipped?: boolean }
    expect(saved).toMatchObject({ done: true, skipped: false })

    // 版面真的换了：模板记录落进数据目录（桌面形态走 write_doc，见 disk() 的注释）
    await page.waitForFunction(
      () => (localStorage.getItem('modulo.__stubdoc.modulo.template.v1') ?? '') === 'focus',
      { timeout: 15000 },
    )
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('跳过也落盘（done + skipped），而且**只靠这个标记**就不再弹 —— 引导不许变成 nag', async () => {
    const errs: string[] = []
    // 网页形态：盘就是普通 localStorage，才能把"版面清空"也一起控住，
    // 从而单独证明"不再弹"是 done 起的效，而不是"版面非空，firstRun 顺带变假了"。
    const page = await open({ desktop: false, seeded: false }, errs)
    await page.waitForSelector('.wizard', { timeout: 15000 })

    await page.click('.wizard [data-skip]')
    await page.waitForFunction(() => !document.querySelector('.wizard'), { timeout: 10000 })
    const saved = JSON.parse((await page.evaluate(() => localStorage.getItem('modulo.onboarding.v1'))) ?? '{}') as {
      done?: boolean
      skipped?: boolean
    }
    expect(saved).toMatchObject({ done: true, skipped: true })

    // 再让它"像真首启"：清空版面与模板记录后再刷 —— 只有 done 能挡住这次
    await page.evaluateOnNewDocument(() => {
      localStorage.removeItem('modulo.layout.v1')
      localStorage.removeItem('modulo.template.v1')
    })
    await page.reload({ waitUntil: 'networkidle2' })
    await enterWorkbench(page)
    await page.waitForSelector('button.wide[title="外观设置"]', { timeout: 15000 })
    await new Promise((r) => setTimeout(r, 400))
    expect(await has(page, '.wizard'), '看过了就不该再弹（哪怕版面又被清空）').toBe(false)

    // 反样本：把那个标记也删掉 —— 同一个页面、同一个空版面，向导必须回来。
    // 没有这一半，"不弹"也可能只是因为 firstRun 恰好是假。
    await page.evaluateOnNewDocument(() => {
      localStorage.removeItem('modulo.layout.v1')
      localStorage.removeItem('modulo.template.v1')
      localStorage.removeItem('modulo.onboarding.v1')
    })
    await page.reload({ waitUntil: 'networkidle2' })
    await enterWorkbench(page)
    await page.waitForSelector('.wizard', { timeout: 15000 })
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('老用户（版面非空 / 挑过模板）一次都不弹', async () => {
    const errs: string[] = []
    const page = await open({ seeded: true, onboarding: '{"done":false,"skipped":false,"at":null}' }, errs)
    await new Promise((r) => setTimeout(r, 400))
    expect(await has(page, '.wizard')).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('「设置 → 关于 → 重新播放首启引导」立刻再开，且盘上 done 放回 false', async () => {
    const errs: string[] = []
    // 老用户 + 已经看过引导：默认不弹，但可以手动重播
    const page = await open(
      { seeded: true, onboarding: '{"done":true,"skipped":true,"at":1761600000000}' },
      errs,
    )
    await openSettings(page)
    await clickGroup(page, 'about')
    const about = await groupText(page)
    expect(about, '关于组要说清这台机器上的引导状态').toContain('跳过过')

    await page.click('.panel [data-replay-onboarding]')
    await page.waitForSelector('.wizard', { timeout: 10000 })
    expect(await page.evaluate(() => (document.querySelector('.wizard')?.textContent ?? ''))).toContain('这一屏，交给 AI 布置。')
    await page.waitForFunction(
      () => (localStorage.getItem('modulo.__stubdoc.modulo.onboarding.v1') ?? '').includes('"done":false'),
      { timeout: 15000 },
    )
    expect(JSON.parse((await disk(page, 'modulo.onboarding.v1')) ?? '{}')).toMatchObject({ done: false, skipped: true })
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('实验室里的「记忆」（第十五笔）：列得出来、两步删得掉、盘上也真的没了', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    // 先种两条记忆再 reload（createMemory 构造时读档；种完刷新正是"上次让 AI 记住的"的样子）
    await page.evaluate(() =>
      localStorage.setItem(
        'modulo.__stubdoc.modulo.memory.v1',
        JSON.stringify({
          schemaVersion: 1,
          entries: [
            { id: 'm1', text: '用户偏好四象限', at: 1800000000, source: 'agent' },
            { id: 'm2', text: '回答先给结论', at: 2 },
          ],
        }),
      ),
    )
    await page.reload({ waitUntil: 'networkidle2' })
    await enterWorkbench(page)
    await openSettings(page)
    await clickGroup(page, 'lab')
    await page.waitForSelector('[data-ai-memory-item]', { timeout: 10000 })
    const items = await page.evaluate(() =>
      [...document.querySelectorAll('[data-ai-memory-item]')].map((el) => (el as HTMLElement).innerText),
    )
    expect(items).toHaveLength(2)
    expect(items[0]).toContain('用户偏好四象限')
    // M1：来源标在清单里；旧记忆（无 source）不编造徽标
    expect(
      await page.$eval('[data-ai-memory-item] [data-ai-memory-source]', (el) => ({
        source: el.getAttribute('data-ai-memory-source'),
        text: (el as HTMLElement).innerText,
      })),
    ).toMatchObject({ source: 'agent' })
    expect(items[0]).toContain('AI 提议')
    expect(items[1]).not.toContain('AI 提议')
    // 旧条目（无 source）**没有**徽标：按行数断言，不只靠文本不包含
    expect(await page.$$eval('[data-ai-memory-source]', (els) => els.length)).toBe(1)
    expect(
      await page.$$eval('[data-ai-memory-item]', (els) => els.map((el) => !!el.querySelector('[data-ai-memory-source]'))),
    ).toEqual([true, false])

    // 两步删除：第一下只是「待确认」（盘上不动），第二下才真删（盘上也没了）
    await page.click('[data-ai-memory-del="m1"]')
    await page.waitForFunction(
      () => (document.querySelector('[data-ai-memory-del="m1"]')?.textContent ?? '').includes('确认删除'),
      { timeout: 5000 },
    )
    expect((await disk(page, 'modulo.memory.v1')) ?? '', '第一下不写盘').toContain('用户偏好四象限')
    await page.click('[data-ai-memory-del="m1"]')
    await page.waitForFunction(() => !document.querySelector('[data-ai-memory-del="m1"]'), { timeout: 5000 })
    const left = (await disk(page, 'modulo.memory.v1')) ?? ''
    expect(left).not.toContain('用户偏好四象限')
    expect(left).toContain('回答先给结论')
    const calls = await page.evaluate(
      () =>
        (window as unknown as { __STUB_CALLS__?: { cmd: string; args: Record<string, unknown> }[] })
          .__STUB_CALLS__ ?? [],
    )
    expect(calls.some((c) => c.cmd === 'memory_remove' && c.args.id === 'm1'), '删除走 memory_remove').toBe(true)
    expect(
      calls.some((c) => c.cmd === 'write_doc' && c.args.name === 'modulo.memory.v1'),
      '删除不应回落 write_doc',
    ).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('外观改动走 appearance_save 落盘（不再经 write_doc）', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await openSettings(page)
    await clickGroup(page, 'appearance')
    await page.click('.panel .skin[data-skin-option="glass"]')
    await page.waitForFunction(
      () => (localStorage.getItem('modulo.__stubdoc.modulo.appearance.v1') ?? '').includes('"skin":"glass"'),
      { timeout: 10000 },
    )
    const saved = JSON.parse((await disk(page, 'modulo.appearance.v1')) ?? '{}') as Record<string, unknown>
    expect(saved).toMatchObject({ skin: 'glass', mode: 'system', accent: 'auto' })
    // F-59：桥写绕过 storage.set，但 onWritten 同步把 settings 段写戳记进同步状态
    const syncAfterAppearance = JSON.parse((await disk(page, 'modulo.sync.v1')) ?? '{}') as {
      stamps?: Record<string, unknown>
    }
    expect(syncAfterAppearance.stamps?.settings, '外观桥写应记 settings 同步戳').toBeTruthy()
    expect(await page.evaluate(() => document.documentElement.dataset.skin)).toBe('glass')
    const calls = await page.evaluate(
      () =>
        (window as unknown as { __STUB_CALLS__?: { cmd: string; args: Record<string, unknown> }[] })
          .__STUB_CALLS__ ?? [],
    )
    expect(calls.some((c) => c.cmd === 'appearance_save' && c.args.skin === 'glass'), '外观走 appearance_save').toBe(true)
    expect(
      calls.some((c) => c.cmd === 'write_doc' && c.args.name === 'modulo.appearance.v1'),
      '外观不应回落 write_doc',
    ).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('F-54 壳偏好改动走 shell_prefs_save 落盘（不再经 write_doc）', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await openSettings(page)
    await clickGroup(page, 'desktop')
    await page.click('.panel .switch input[type="checkbox"]')
    await page.waitForFunction(
      () => (localStorage.getItem('modulo.__stubdoc.modulo.shell.v1') ?? '').includes('"hideOnClose":true'),
      { timeout: 10000 },
    )
    const saved = JSON.parse((await disk(page, 'modulo.shell.v1')) ?? '{}') as Record<string, unknown>
    expect(saved.hideOnClose).toBe(true)
    const calls = await page.evaluate(
      () =>
        (window as unknown as { __STUB_CALLS__?: { cmd: string; args: Record<string, unknown> }[] })
          .__STUB_CALLS__ ?? [],
    )
    expect(
      calls.some((c) => c.cmd === 'shell_prefs_save' && c.args.hideOnClose === true),
      '壳偏好走 shell_prefs_save',
    ).toBe(true)
    expect(
      calls.some((c) => c.cmd === 'write_doc' && c.args.name === 'modulo.shell.v1'),
      '壳偏好不应回落 write_doc',
    ).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('F-56 方案册另存走 schemes_save 落盘（不再经 write_doc）', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await openSettings(page)
    await clickGroup(page, 'layout')
    await page.type('input[placeholder="方案名称"]', '方案甲')
    await page.evaluate(() => {
      const el = [...document.querySelectorAll<HTMLElement>('button')].find(
        (b) => (b.textContent || '').trim() === '另存为',
      )
      el?.click()
    })
    await page.waitForFunction(
      () => (localStorage.getItem('modulo.__stubdoc.modulo.schemes.v1') ?? '').includes('"name":"方案甲"'),
      { timeout: 10000 },
    )
    const saved = JSON.parse((await disk(page, 'modulo.schemes.v1')) ?? '{}') as Record<string, unknown>
    expect(saved.schemaVersion).toBe(1)
    expect(typeof saved.activeId).toBe('string')
    const schemes = saved.schemes as Record<string, unknown>[]
    expect(schemes).toHaveLength(1)
    expect(schemes[0]).toMatchObject({ name: '方案甲', updatedAt: expect.any(Number) })
    expect((schemes[0]!.doc as Record<string, unknown>).cols).toBe(12)
    // F-59：桥写绕过 storage.set，但 onWritten 同步把 schemes 段写戳记进同步状态
    const syncAfterScheme = JSON.parse((await disk(page, 'modulo.sync.v1')) ?? '{}') as {
      stamps?: Record<string, unknown>
    }
    expect(syncAfterScheme.stamps?.schemes, '方案册桥写应记 schemes 同步戳').toBeTruthy()
    const calls = await page.evaluate(
      () =>
        (window as unknown as { __STUB_CALLS__?: { cmd: string; args: Record<string, unknown> }[] })
          .__STUB_CALLS__ ?? [],
    )
    expect(
      calls.some((c) => {
        const book = c.args.book as { schemes?: { name?: string }[] } | undefined
        return c.cmd === 'schemes_save' && (book?.schemes ?? []).some((s) => s.name === '方案甲')
      }),
      '方案册走 schemes_save',
    ).toBe(true)
    expect(
      calls.some((c) => c.cmd === 'write_doc' && c.args.name === 'modulo.schemes.v1'),
      '方案册不应回落 write_doc',
    ).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('F-57 版面切模板走 layout_save 落盘（不再经 write_doc）', async () => {
    const errs: string[] = []
    const page = await open({}, errs)
    await openSettings(page)
    await clickGroup(page, 'layout')
    const base = await page.evaluate(
      () => (window as unknown as { __STUB_CALLS__?: unknown[] }).__STUB_CALLS__?.length ?? 0,
    )
    await page.click('.panel [data-open-templates]')
    await page.waitForSelector('.picker .card', { timeout: 10000 })
    await page.evaluate(() => {
      document.querySelectorAll<HTMLElement>('.picker .card')[0]?.click()
    })
    await page.waitForFunction(
      (n: number) =>
        ((window as unknown as { __STUB_CALLS__?: { cmd: string }[] }).__STUB_CALLS__ ?? [])
          .slice(n)
          .some((c) => c.cmd === 'layout_save'),
      { timeout: 10000 },
      base,
    )
    const saved = JSON.parse((await disk(page, 'modulo.layout.v1')) ?? '{}') as Record<string, unknown>
    expect(saved.schemaVersion).toBe(1)
    expect(saved.cols).toBe(12)
    expect(Array.isArray(saved.items)).toBe(true)
    expect((saved.items as unknown[]).length).toBeGreaterThan(0)
    // F-59：版面桥写经 onWritten 同步记 layout 段写戳（F-57 接线回归锁）
    const syncAfterLayout = JSON.parse((await disk(page, 'modulo.sync.v1')) ?? '{}') as {
      stamps?: Record<string, unknown>
    }
    expect(syncAfterLayout.stamps?.layout, '版面桥写应记 layout 同步戳').toBeTruthy()
    const calls = await page.evaluate(
      () =>
        (window as unknown as { __STUB_CALLS__?: { cmd: string; args: Record<string, unknown> }[] })
          .__STUB_CALLS__ ?? [],
    )
    const after = calls.slice(base)
    expect(
      after.some((c) => {
        const doc = c.args.doc as { items?: unknown[] } | undefined
        return c.cmd === 'layout_save' && Array.isArray(doc?.items) && doc.items.length > 0
      }),
      '版面走 layout_save',
    ).toBe(true)
    expect(
      after.some((c) => c.cmd === 'write_doc' && c.args.name === 'modulo.layout.v1'),
      '版面不应回落 write_doc',
    ).toBe(false)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })
})
