/**
 * F-47：历史坏档留档的 UI 提示 / 恢复 / 导出（桌面形态走 `tauri-stub.js`）。
 *
 * 覆盖：
 * 1) 空历史 + 两份坏档（一份坏 JSON、一份可解析）→ 顶部黄条列出每份留档；
 *    - 对坏 JSON 点「尝试恢复」→ 人话失败提示、留档仍在、当前列表不变；
 *    - 对可解析留档点「尝试恢复」→ 合并进历史、会话出现在左栏、该留档从坏档列表消失；
 *    - 刷新后会话仍在（stub 的 `modulo.__stubai.hist` 落盘），坏 JSON 留档仍提示。
 * 2) 坏档「导出原文」→ 调 `ai_history_corrupt_read` 并给出导出回执。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import puppeteer from 'puppeteer-core'
import type { Page } from 'puppeteer-core'
import { chromePath, enterWorkbench, gotoWorkbench } from './chrome'

const EXE = chromePath()
const skip = !EXE
const STUB_SOURCE = readFileSync(resolve(__dirname, 'tauri-stub.js'), 'utf8')
const LAYOUT_DOC = {
  schemaVersion: 1,
  cols: 12,
  items: [{ id: 'todo', variant: 'list', x: 0, y: 0, w: 4, h: 3 }],
}

type Seed = Record<string, string>

async function openPage(url: string, corrupt: Seed): Promise<{ page: Page; errs: string[]; close: () => Promise<void> }> {
  const browser = await puppeteer.launch({
    executablePath: EXE!,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
    userDataDir: `F:/tmp/pptr-profile-${Date.now()}`,
  })
  const page = await browser.newPage()
  const errs: string[] = []
  page.on('pageerror', (e: unknown) => errs.push(String((e as Error).message).slice(0, 160)))
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
  await page.evaluateOnNewDocument(
    (src: string, docJson: string, corruptJson: string) => {
      new Function(src)()
      localStorage.setItem('modulo.layout.v1', docJson)
      if (localStorage.getItem('__E2E_HC_SEEDED__') !== '1') {
        for (const [at, raw] of Object.entries(JSON.parse(corruptJson) as Record<string, string>)) {
          localStorage.setItem('modulo.__stubai.corrupt.' + at, raw)
        }
        localStorage.setItem('__E2E_HC_SEEDED__', '1')
      }
    },
    STUB_SOURCE,
    JSON.stringify(LAYOUT_DOC),
    JSON.stringify(corrupt),
  )
  await gotoWorkbench(page, url)
  await page.waitForSelector('.grid', { timeout: 15000 })
  return { page, errs, close: () => browser.close() }
}

const clickRow = (page: Page, fileName: string, action: 'restore' | 'export'): Promise<void> =>
  page.evaluate(
    (name: string, attr: string) => {
      const li = [...document.querySelectorAll('[data-history-corrupt] li')].find((el) =>
        (el.textContent ?? '').includes(name),
      )
      const btn = li?.querySelector<HTMLButtonElement>(attr)
      if (!btn) throw new Error(`找不到坏档行的按钮：${name} ${attr}`)
      btn.click()
    },
    fileName,
    `[data-history-${action}]`,
  )

const count = (page: Page, sel: string): Promise<number> =>
  page.evaluate((s: string) => document.querySelectorAll(s).length, sel)

const noticeText = (page: Page): Promise<string> =>
  page.evaluate(() => document.querySelector('[data-history-notice]')?.textContent ?? '')

const bannerText = (page: Page): Promise<string> =>
  page.evaluate(() => document.querySelector('[data-history-corrupt]')?.textContent ?? '')

describe.skipIf(skip)('F-47 历史坏档 UI 提示 + 恢复入口', () => {
  it('三份留档：全坏条目 / 坏 JSON 恢复失败；可解析恢复并入历史并从留档消失；刷新后仍在', async () => {
    const url = process.env.MODULO_URL ?? 'http://localhost:1430'
    const valid = JSON.stringify({
      conversations: [
        {
          id: 'c-restored',
          title: '恢复的会话',
          updatedAt: 1_700_000_000,
          messages: [{ role: 'user', content: '你好', ts: 1_700_000_000 }],
        },
      ],
    })
    const { page, errs, close } = await openPage(url, {
      '1700000000': valid,
      '1700000050': JSON.stringify({ conversations: [{ id: 1 }] }),
      '1700000100': '{broken json',
    })
    await page.waitForSelector('[data-history-corrupt]', { timeout: 15000 })
    expect(await count(page, '[data-history-corrupt] li')).toBe(3)
    const text = await bannerText(page)
    expect(text).toContain('history.corrupt-1700000000.json')
    expect(text).toContain('history.corrupt-1700000050.json')
    expect(text).toContain('history.corrupt-1700000100.json')

    // 全坏条目（数组在但字段全解析不出）：不判成功、不动盘、留档仍在
    await clickRow(page, 'history.corrupt-1700000050.json', 'restore')
    await page.waitForFunction(
      () => (document.querySelector('[data-history-notice]')?.textContent ?? '').includes('都解析不出来'),
      { timeout: 10000 },
    )
    expect(await noticeText(page)).toContain('留档里有 1 条对话，但都解析不出来')
    expect(await count(page, '[data-history-corrupt] li')).toBe(3)
    expect(await count(page, '[data-session]')).toBe(0)

    // 坏 JSON：尝试恢复 → 人话失败提示、不碰列表、留档仍在
    await clickRow(page, 'history.corrupt-1700000100.json', 'restore')
    await page.waitForFunction(
      () => (document.querySelector('[data-history-notice]')?.textContent ?? '').includes('恢复留档失败'),
      { timeout: 10000 },
    )
    expect(await noticeText(page)).toContain('不是能解析的对话历史')
    expect(await count(page, '[data-history-corrupt] li')).toBe(3)
    expect(await count(page, '[data-session]')).toBe(0)

    // 可解析留档：恢复 → 会话出现、该留档从列表消失、提示条报恢复条数
    await clickRow(page, 'history.corrupt-1700000000.json', 'restore')
    await page.waitForFunction(
      () => (document.querySelector('[data-history-notice]')?.textContent ?? '').includes('已从留档恢复 1 条对话'),
      { timeout: 10000 },
    )
    await page.waitForSelector('[data-session="c-restored"]', { timeout: 10000 })
    expect(await page.evaluate(() => document.querySelector('[data-session="c-restored"]')?.textContent ?? '')).toContain(
      '恢复的会话',
    )
    expect(await count(page, '[data-history-corrupt] li')).toBe(2)
    expect(await bannerText(page)).not.toContain('history.corrupt-1700000000.json')

    const calls = await page.evaluate(
      () =>
        (window as unknown as { __STUB_CALLS__?: { cmd: string; args?: Record<string, unknown> }[] }).__STUB_CALLS__ ?? [],
    )
    expect(calls.filter((c) => c.cmd === 'ai_history_corrupt_restore')).toHaveLength(3)

    // 刷新：会话仍在（落盘），两份坏留档仍提示；不会因重新种子把已恢复的留档又种回来
    await page.reload({ waitUntil: 'networkidle2' })
    await enterWorkbench(page)
    await page.waitForSelector('[data-session="c-restored"]', { timeout: 15000 })
    await page.waitForSelector('[data-history-corrupt]', { timeout: 15000 })
    expect(await count(page, '[data-history-corrupt] li')).toBe(2)
    expect(await bannerText(page)).toContain('history.corrupt-1700000050.json')
    expect(await bannerText(page)).toContain('history.corrupt-1700000100.json')
    expect(errs).toEqual([])
    await close()
  })

  it('导出原文：调 ai_history_corrupt_read 并给出导出回执（不删留档）', async () => {
    const url = process.env.MODULO_URL ?? 'http://localhost:1430'
    const { page, errs, close } = await openPage(url, { '1700000200': '{not json' })
    await page.waitForSelector('[data-history-corrupt]', { timeout: 15000 })
    await clickRow(page, 'history.corrupt-1700000200.json', 'export')
    await page.waitForFunction(
      () => (document.querySelector('[data-history-notice]')?.textContent ?? '').includes('已导出坏档留档'),
      { timeout: 10000 },
    )
    expect(await noticeText(page)).toContain('history.corrupt-1700000200.json')
    expect(await count(page, '[data-history-corrupt] li')).toBe(1)
    const calls = await page.evaluate(
      () =>
        (window as unknown as { __STUB_CALLS__?: { cmd: string; args?: Record<string, unknown> }[] }).__STUB_CALLS__ ?? [],
    )
    const read = calls.filter((c) => c.cmd === 'ai_history_corrupt_read')
    expect(read).toHaveLength(1)
    expect(read[0]!.args).toEqual({ name: 'history.corrupt-1700000200.json' })
    expect(errs).toEqual([])
    await close()
  })
})
