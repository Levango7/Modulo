/**
 * 脱离浮窗（2026-10-13 第一批）：网页构建 + Tauri 桩下的**前端整链**验证。
 *
 * 需要桩的原因：入口按 `isDesktop`（`'__TAURI_INTERNALS__' in window`）显隐、
 * 窗口创建真发生在桌面壳里。桩只模拟 Tauri 核心（invoke / event），让这条链在 CI 里可测：
 *   脱离键存在 → 点击 → invoke('float_card') → floats-changed 广播 →
 *   卡片从工作台投影里消失 → （模拟关浮窗）卡片回到工作台。
 * 真窗口的几何/置顶/持久化由 Rust 单测（floatwin::tests）与桌面真机验收覆盖。
 *
 * 注入姿势：`evaluateOnNewDocument(fn, ...args)` —— 函数体由 puppeteer 序列化、
 * 参数按 JSON 传入；源码字符串**不要**直接当函数塞（含 IIFE 分号的源码会解析失败，实测踩过）。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import puppeteer from 'puppeteer-core'
import type { Browser } from 'puppeteer-core'
import { chromePath, gotoWorkbench } from './chrome'

// CI 上没装 Chrome 就整体跳过（与 layout.spec 同一约定）——本地 Windows 有 Chrome 照常跑
const EXE = chromePath()
const skip = !EXE
/**
 * 目标地址由全局 setup 决定：`vitest.e2e.setup.ts` 会以 production 构建起一个**随机端口**的
 * preview 服务并写进 `MODULO_URL`。早先这里硬编码 1430，本机（preview 恰好也 1430）绿、
 * CI 上 "ERR_CONNECTION_REFUSED"（2026-10-13 实际踩到）—— 与 layout.spec 同一口径。
 */
let url = 'http://localhost:1430'
beforeAll(() => {
  url = process.env.MODULO_URL ?? url
})
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const STUB_SOURCE = readFileSync(resolve(__dirname, 'tauri-stub.js'), 'utf8')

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

describe.skipIf(skip)('脱离浮窗：前端整链（Tauri 桩）', () => {
  it('脱离键把卡片请出工作台，关浮窗后卡片回来', async () => {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
    await page.evaluateOnNewDocument((src: string) => {
      // 页面内：先装 Tauri 桩，再预置"已挑过模板"
      new Function(src)()
      localStorage.setItem('modulo.template.v1', 'general')
    }, STUB_SOURCE)
    const errs: string[] = []
    page.on('pageerror', (e: unknown) => errs.push('PAGEERROR ' + String((e as Error).message).slice(0, 160)))
    await gotoWorkbench(page, url)
    await wait(900)

    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
    expect(await page.evaluate(() => '__TAURI_INTERNALS__' in window), '桩已就位（isDesktop 为真）').toBe(true)

    const before = await page.evaluate(() => document.querySelectorAll('.grid .cell').length)
    expect(before, '出厂 5 张').toBe(5)
    expect(await page.evaluate(() => document.querySelectorAll('.cell .detach').length), '每张卡都有脱离键').toBe(before)

    const id = await page.evaluate(() => document.querySelector<HTMLElement>('.cell')!.getAttribute('data-module'))
    await page.evaluate(() => document.querySelector<HTMLElement>('.cell .detach')!.click())
    await wait(500)

    expect(await page.evaluate(() => document.querySelectorAll('.grid .cell').length), '脱离后卡片离开工作台').toBe(before - 1)
    const calls = await page.evaluate(
      () => (window as unknown as { __STUB_CALLS__: { cmd: string; args: Record<string, unknown> }[] }).__STUB_CALLS__,
    )
    const call = calls.find((c) => c.cmd === 'float_card')
    expect(call, '真的调了 float_card').toBeTruthy()
    expect(call!.args.cardId).toBe(id)
    expect(Number(call!.args.defaultW), '窗口宽按形态理想格数换算').toBeGreaterThan(240)

    // 模拟"关浮窗"：Rust 侧 Destroyed 会做同样的事（摘登记 + 广播）
    await page.evaluate((cardId: string) => {
      ;(window as unknown as { __STUB_UNFLOAT__: (id: string) => void }).__STUB_UNFLOAT__(cardId)
    }, id as string)
    await wait(500)
    expect(await page.evaluate(() => document.querySelectorAll('.grid .cell').length), '关浮窗后卡片回工作台').toBe(before)
    await page.close()
  })

  /**
   * F-08（2026-10-26）浮窗清单：顶栏那枚「浮窗 N」的整链。
   * 判定层（顺序/序号/标题）由 `tests/vue/floatList.test.ts` 锁 100，这里只管**看得见的那半**：
   *   没浮窗不占位 → 脱离三张后计数变 3 → 菜单列出三张（每行两个动作）+ 批量项 → Esc 关菜单 →
   *   提到最前（只发命令、不动清单）→ 逐条收回（清单自己缩短）→ 全部收回（按钮随之消失）。
   */
  it('浮窗清单：计数、提到最前、逐条收回、全部收回、Esc 关菜单', async () => {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
    await page.evaluateOnNewDocument((src: string) => {
      new Function(src)()
      localStorage.setItem('modulo.template.v1', 'general')
    }, STUB_SOURCE)
    const errs: string[] = []
    page.on('pageerror', (e: unknown) => errs.push('PAGEERROR ' + String((e as Error).message).slice(0, 160)))
    await gotoWorkbench(page, url)
    await wait(900)

    // 页面里的读数助手：清单在浮动集合变后就重算，所以每次都重新查 DOM
    const wrapCount = () => page.evaluate(() => document.querySelectorAll('.float-wrap').length)
    const badge = () => page.evaluate(() => document.querySelector('.float-wrap .tx-count')?.textContent?.trim() ?? '')
    // 每行两个 menuitem：「提到最前」（带 `.t` 标题）和「收回」（只有 `.v`，不重复念一遍标题）。
    // 这里只取带 `.t` 的那类 —— 收回按钮的**存在性**由下面的 `rows` 单独断言，不混进清单文字。
    const menuItems = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll('.float-menu [role="menuitem"]'))
          .map((b) => b.querySelector('.t')?.textContent?.trim() ?? '')
          .filter(Boolean),
      )
    const openMenu = () => page.evaluate(() => document.querySelector<HTMLElement>('.float-wrap > button')!.click())

    expect(await wrapCount(), '一张浮窗都没有时不该占顶栏的地方').toBe(0)

    const ids = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>('.grid .cell'))
        .slice(0, 3)
        .map((el) => el.getAttribute('data-module') ?? ''),
    )
    expect(ids.every(Boolean), '出厂版面能取到前三张的卡片 id').toBe(true)
    for (const cardId of ids) {
      await page.evaluate((id: string) => {
        document.querySelector<HTMLElement>(`.grid .cell[data-module="${id}"] .detach`)!.click()
      }, cardId)
      await wait(320)
    }
    expect(await page.evaluate(() => document.querySelectorAll('.grid .cell').length), '三张已离开工作台').toBe(2)
    expect(await badge(), '顶栏计数 = 3').toBe('3')

    await openMenu()
    await wait(220)
    const rows = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.float-row')).map((r) => ({
        title: r.querySelector('.t')?.textContent?.trim() ?? '',
        canUnfloat: !!r.querySelector('.unfloat'),
      })),
    )
    expect(rows, '三张浮窗各一行').toHaveLength(3)
    expect(rows.every((r) => r.canUnfloat), '每行都有独立的「收回」').toBe(true)
    // 标题走注册表（`titleOf` 注入），不是把模块 id 直接甩给用户
    expect(
      rows.some((r) => ids.includes(r.title)),
      `清单该显示标题而不是 id：${rows.map((r) => r.title).join(' / ')}`,
    ).toBe(false)
    const three = await menuItems()
    expect(three, '三个标题 + 按版面重摆 + 一条批量收回').toHaveLength(5)
    expect(three.at(-2), '重摆在批量收回之前（改位置轻于全关）').toBe('按版面重摆')
    expect(three.at(-1)).toBe('全部收回（3）')

    await page.keyboard.press('Escape')
    await wait(220)
    expect(await page.evaluate(() => document.querySelectorAll('.float-menu').length), 'Esc 关掉清单').toBe(0)
    expect(await wrapCount(), '按钮还在（浮窗没被收回）').toBe(1)

    // 提到最前（F-08 的「定位」那一半）：发命令、收菜单、**不改清单也不收回卡片**
    const focusCalls = () =>
      page.evaluate(
        () => ((window as any).__STUB_CALLS__ ?? []).filter((c: any) => c.cmd === 'focus_float').length,
      )
    await openMenu()
    await wait(220)
    const before = await focusCalls()
    await page.evaluate(() => document.querySelector<HTMLElement>('.float-row .to-front')!.click())
    await wait(280)
    expect(await focusCalls(), '点「提到最前」要真的发 focus_float').toBe(before + 1)
    expect(await page.evaluate(() => document.querySelectorAll('.float-menu').length), '菜单随之收起').toBe(0)
    expect(await badge(), '提到最前不动清单').toBe('3')
    expect(await page.evaluate(() => document.querySelectorAll('.grid .cell').length), '卡片仍在浮窗里').toBe(2)

    // 逐条收回：点第一行的「收回」，清单就地缩短成 2（菜单不关，用户能连着点）
    await openMenu()
    await wait(220)
    await page.evaluate(() => document.querySelector<HTMLElement>('.float-row .unfloat')!.click())
    await wait(420)
    expect(await page.evaluate(() => document.querySelectorAll('.grid .cell').length), '这一张回到工作台').toBe(3)
    expect(await badge(), '计数跟着掉到 2').toBe('2')
    expect(await page.evaluate(() => document.querySelectorAll('.float-row').length), '清单就地缩短成两行').toBe(2)

    // 全部收回：批量项点完，集合空 ⇒ 整枚按钮消失
    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll<HTMLElement>('.float-menu [role="menuitem"]'))
      b[b.length - 1]!.click()
    })
    await wait(600)
    expect(await page.evaluate(() => document.querySelectorAll('.grid .cell').length), '五张全回工作台').toBe(5)
    expect(await wrapCount(), '没有浮窗了，按钮不占位').toBe(0)

    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
    await page.close()
  })

  it('按版面重摆：两张浮窗各收到一条 move_float，坐标是屏内整数、清单不动（F-08「定位」收官）', async () => {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
    await page.evaluateOnNewDocument((src: string) => {
      new Function(src)()
      localStorage.setItem('modulo.template.v1', 'general')
    }, STUB_SOURCE)
    const errs: string[] = []
    page.on('pageerror', (e: unknown) => errs.push('PAGEERROR ' + String((e as Error).message).slice(0, 160)))
    await gotoWorkbench(page, url)
    await wait(900)

    // 脱离第一张与最后一张（版面里相距最远的两格，重摆后坐标必须不同）
    const ids = await page.evaluate(() => {
      const cells = Array.from(document.querySelectorAll<HTMLElement>('.grid .cell'))
      return [cells[0]!, cells[cells.length - 1]!].map((el) => el.getAttribute('data-module') ?? '')
    })
    expect(ids.every(Boolean), '出厂版面能取到首尾两张的卡 id').toBe(true)
    for (const cardId of ids) {
      await page.evaluate((id: string) => {
        document.querySelector<HTMLElement>(`.grid .cell[data-module="${id}"] .detach`)!.click()
      }, cardId)
      await wait(320)
    }
    expect(await page.evaluate(() => document.querySelectorAll('.grid .cell').length), '两张已离开工作台').toBe(3)

    // 打开清单 → 点「按版面重摆」
    await page.evaluate(() => document.querySelector<HTMLElement>('.float-wrap > button')!.click())
    await wait(220)
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll<HTMLElement>('.float-menu [role="menuitem"]')).find(
        (b) => b.querySelector('.t')?.textContent?.trim() === '按版面重摆',
      )
      btn!.click()
    })
    await wait(320)

    const calls = await page.evaluate(
      () =>
        ((window as unknown as { __STUB_CALLS__?: { cmd: string; args: Record<string, unknown> }[] })
          .__STUB_CALLS__ ?? []).filter((c) => c.cmd === 'move_float'),
    )
    expect(calls, '两张浮窗各发一条 move_float').toHaveLength(2)
    expect(
      calls.map((c) => String(c.args?.cardId ?? '')).sort(),
      '发命令的对象就是脱离的那两张',
    ).toEqual([...ids].sort())
    for (const c of calls) {
      const x = Number(c.args?.x)
      const y = Number(c.args?.y)
      expect(Number.isInteger(x) && Number.isInteger(y), '坐标是取整后的像素').toBe(true)
      expect(x, '落在屏幕工作区内').toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThan(1440)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThan(900)
    }
    expect(
      `${calls[0]!.args?.x},${calls[0]!.args?.y}`,
      '两张的落点必须不同（否则"按版面"没有意义）',
    ).not.toBe(`${calls[1]!.args?.x},${calls[1]!.args?.y}`)

    // 清单没动：计数仍 2、菜单已收、卡片仍在浮窗里 —— 重摆只搬位置，不改登记
    expect(await page.evaluate(() => document.querySelector('.float-wrap .tx-count')?.textContent?.trim() ?? '')).toBe('2')
    expect(await page.evaluate(() => document.querySelectorAll('.float-menu').length), '菜单随之收起').toBe(0)
    expect(await page.evaluate(() => document.querySelectorAll('.grid .cell').length), '卡片仍在浮窗里').toBe(3)

    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
    await page.close()
  })

  it('F-25：浮窗收到定位事件后滚到那一行并闪一下', async () => {
    const page = await browser.newPage()
    await page.setViewport({ width: 520, height: 420, deviceScaleFactor: 1 })
    await page.evaluateOnNewDocument((src: string) => {
      new Function(src)()
      localStorage.setItem(
        'modulo.__stubdoc.modulo.carddata.v1',
        JSON.stringify({ todos: [{ id: 't1', text: '交周报', done: false }], sticky: '' }),
      )
    }, STUB_SOURCE)
    await page.goto(`${url}/float.html?card=todo`, { waitUntil: 'networkidle2', timeout: 30000 })
    await page.waitForSelector('[data-todo-id="t1"]', { timeout: 10000 })
    // 主窗那条链在这里用 Tauri 事件入口原样补上：载荷形状与 `emitFloatLocate` 一致
    await page.evaluate(() => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> }
      }
      return w.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
        event: 'modulo:float-locate',
        payload: { cardId: 'todo', kind: 'todo', id: 't1' },
      })
    })
    await page.waitForFunction(
      () => Boolean(document.querySelector('[data-todo-id="t1"].artifact-flash')),
      { timeout: 5000 },
    )
    await page.close()
  })

  it('F-25：任务页对浮窗里的卡点「定位」—— 提到最前并广播行级定位', async () => {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
    const taskDoc = JSON.stringify({
      schemaVersion: 1,
      tasks: [
        {
          id: 't1',
          goal: '加一条待办',
          createdAt: 1,
          updatedAt: 1,
          status: 'done',
          conversationId: null,
          runs: [],
          artifacts: [
            {
              id: 'a1',
              kind: 'todo.add',
              label: '待办：交周报',
              at: 1,
              target: { kind: 'todo', id: 'row-1', card: 'todo' },
            },
          ],
        },
      ],
    })
    await page.evaluateOnNewDocument(
      (src: string, tasks: string) => {
        new Function(src)()
        localStorage.setItem('modulo.template.v1', 'general')
        localStorage.setItem('modulo.__stubdoc.modulo.tasks.v1', tasks)
      },
      STUB_SOURCE,
      taskDoc,
    )
    await gotoWorkbench(page, url)
    await wait(900)
    // 把待办卡脱离成浮窗
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-card="todo"] .detach')!.click())
    await wait(500)
    expect(
      await page.evaluate(() => Boolean(document.querySelector('.grid [data-card="todo"]'))),
      '待办卡已离开主区',
    ).toBe(false)

    // 任务页 → 定位
    await page.evaluate(() => (document.querySelector('[data-page="tasks"]') as HTMLElement).click())
    await page.waitForSelector('[data-task-page]', { timeout: 15000 })
    await page.waitForSelector('[data-artifact-open]', { timeout: 15000 })
    await page.evaluate(() => (document.querySelector('[data-artifact-open]') as HTMLElement).click())
    await wait(400)

    const calls = await page.evaluate(
      () =>
        (window as unknown as { __STUB_CALLS__: { cmd: string; args: Record<string, unknown> }[] })
          .__STUB_CALLS__ ?? [],
    )
    expect(calls.some((c) => c.cmd === 'focus_float' && c.args?.cardId === 'todo'), '浮窗被提到最前').toBe(true)
    const emits = await page.evaluate(
      () =>
        (window as unknown as { __STUB_EMITS__: { event: string; payload: unknown }[] }).__STUB_EMITS__ ?? [],
    )
    expect(
      emits.some(
        (e) =>
          e.event === 'modulo:float-locate' &&
          JSON.stringify(e.payload) === JSON.stringify({ cardId: 'todo', kind: 'todo', id: 'row-1' }),
      ),
      '广播了行级定位（卡 id / kind / 行 id 都对）',
    ).toBe(true)
    await page.close()
  })
})
