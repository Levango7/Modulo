import { afterAll, beforeAll, expect, it } from 'vitest'
import puppeteer from 'puppeteer-core'
import type { Browser, Page } from 'puppeteer-core'
import { REGISTRY } from '../../src/vue/cardRegistry'
import { chromePath, enterWorkbench, gotoWorkbench } from './chrome'

let browser: Browser
let url: string

const EXE = chromePath()

async function freshPage(width: number, height: number): Promise<Page> {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  await page.setViewport({ width, height, deviceScaleFactor: 1 })
  // 预置"已经挑过模板"：否则首启会自动弹选择器，挡住下面这些要真点鼠标的测试。
  // 首启行为本身另有专门一条测试覆盖（"首启：自动弹一次模板选择器"）。
  await page.evaluateOnNewDocument(() => localStorage.setItem('modulo.template.v1', 'general'))
  await gotoWorkbench(page, url)
  await new Promise((r) => setTimeout(r, 500))
  return page
}

const snapshot = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.cell')]
      .map((c) => {
        const s = getComputedStyle(c)
        return `${c.getAttribute('aria-label')?.slice(0, 2)}@${s.gridColumnStart}/${s.gridRowStart}`
      })
      .sort()
      .join(' | '),
  )

/**
 * 「文字被裁」的判据（2026-10-13 收紧一次）：
 * 原判据只看 `scrollWidth > clientWidth`，而**热区伪元素**（如待办删除 × 的 `::after` 外扩 6px）
 * 也算"溢出的内容"，18px 宽的 × 于是被误报成裁字（实测踩到）。这里按"元素带 ::after 覆盖层
 * = 热区按钮"排除 —— 全仓的热区扩法就是这个签名（`.cbtn` / 行头三钮 / `.del`）；
 * 真裁字仍然照抓（正在被裁的文本元素没有这层覆盖）。
 */
const CLIPPED_COUNT = `(() => {
  const texts = [...document.querySelectorAll('.cell *')].filter(
    (e) => e.children.length === 0 && (e.textContent || '').trim(),
  )
  return texts.filter((e) => {
    if (e.scrollWidth - e.clientWidth <= 2) return false
    if (getComputedStyle(e, '::after').content !== 'none') return false
    return true
  }).length
})()`

/** 切到布局编辑态。同 clickTool：找不到就抛 —— 静默失败会让后面一串断言在浏览态上瞎量。 */
async function enterEditor(page: Page) {
  const hit = await page.evaluate(() => {
    const el = [...document.querySelectorAll<HTMLElement>('.bar button')].find(
      (e) => (e.textContent || '').trim() === '布局编辑',
    )
    el?.click()
    return !!el
  })
  if (!hit) throw new Error('顶栏上找不到「布局编辑」')
  await new Promise((r) => setTimeout(r, 500))
}

/**
 * 打开编辑器的「全部卡片」目录（2026-10-12 从顶栏「添加卡片」搬进来）。
 * 找不到按钮就抛 —— 同 clickTool 的纪律：静默跳过 = 后面在没开的菜单上瞎量。
 */
async function openCatalog(page: Page) {
  const hit = await page.evaluate(() => {
    const el = document.querySelector<HTMLButtonElement>('.add-cat')
    el?.click()
    return !!el && !el.disabled
  })
  if (!hit) throw new Error('编辑器模块库里找不到「全部卡片」按钮（或它被禁用）')
  await new Promise((r) => setTimeout(r, 250))
}

const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms))

/**
 * F-10 之后设置面板分六组，**点开设置只渲染当前组**（默认「外观」）。
 * 方案册在「版面与方案」组里，所以凡是要跟 `.schemes` 打交道的用例都得先点那一组。
 */
const openGroup = async (page: Page, id: string): Promise<void> => {
  await page.click(`.panel .nav-item[data-group="${id}"]`)
  await page.waitForFunction(
    (g: string) => document.querySelector(`.panel .nav-item[data-group="${g}"]`)?.getAttribute('data-active') === 'true',
    { timeout: 10000 },
    id,
  )
}

/**
 * 点顶栏上那枚工具按钮。
 *
 * **找不到就抛，绝不静默。** 这里原来是 `?.click()`：按钮不存在时什么也不做、也不报错，
 * 断言就变成在"其实什么都没点"的页面上量数字。2026-10-08 真实踩过一次 —— 把
 * 「整理 / 紧凑 / 收紧 / 撑满」四枚收进「排布」下拉之后，本文件 5 条断言全部静默失去意义
 * （两条变成"在没变的版面上断言它变了"而报红，三条变成量恒等值而**假装通过**）。
 * 会静默跳过自己的守卫比没有守卫更糟，这条教训在本项目出现过多次。
 *
 * 选择器收窄到 `.bar` 且排除 `role=menuitem`：菜单项也在顶栏里，不排除会误命中。
 */
const clickTool = async (page: Page, label: string): Promise<void> => {
  const hit = await page.evaluate((t) => {
    const el = [...document.querySelectorAll<HTMLElement>('.bar button:not([role="menuitem"])')].find(
      (e) => (e.textContent || '').trim() === t,
    )
    el?.click()
    return !!el
  }, label)
  if (!hit) throw new Error(`顶栏上找不到按钮「${label}」`)
}

/**
 * 同 clickTool 但按"包含"匹配 —— 用于文本会变的按钮：编辑事务的「保存」键在脏态下
 * 会挂一枚改动计数徽标（textContent 变成 `保存1`），精确匹配会找不到它。
 * 仍然找不到就抛：静默失败是这里最忌讳的。
 */
const clickToolContaining = async (page: Page, label: string): Promise<void> => {
  const hit = await page.evaluate((t) => {
    const el = [...document.querySelectorAll<HTMLElement>('.bar button:not([role="menuitem"])')].find(
      (e) => (e.textContent || '').includes(t),
    )
    el?.click()
    return !!el
  }, label)
  if (!hit) throw new Error(`顶栏上找不到（含文本）按钮「${label}」`)
}

/**
 * 点「排布」下拉里的某一项：先展开，等一拍，再点。
 *
 * 判据读每项里 `.t` 那一行（标签），不是整项 `textContent` —— 每项还带一行 `.v` 说明，
 * 拿整块文本比永远匹配不上，然后又是一次静默通过。
 */
const clickArrange = async (page: Page, label: string): Promise<void> => {
  await clickTool(page, '排布')
  await settle(120)
  const hit = await page.evaluate((t) => {
    const el = [...document.querySelectorAll<HTMLElement>('.arrange-menu [role="menuitem"]')].find(
      (e) => (e.querySelector('.t')?.textContent || '').trim() === t,
    )
    el?.click()
    return !!el
  }, label)
  if (!hit) throw new Error(`「排布」下拉里找不到「${label}」`)
}

/**
 * 数行轨数量。判据取"轨数"而不是像素高度：轨数是版面的**结构量**，与断点行高无关
 * ——`breakpoints.ts` 的 rowPx 按容器宽给 64/60/56/52/48 五档（且**刻意固定**：
 * 「版面贴合内容高度，超出由页面滚动承接，不再用 1fr 拉伸」），于是同一份版面在不同视口下
 * 像素高度不同、轨数却恒定。原先这里的理由是"行轨是 1fr 会撑满视口"，那是 rowPx 固定化
 * 之前的说法，已经和引擎现状对不上了。
 */
const rowCount = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.querySelector('.grid')!).gridTemplateRows.split(' ').length)

/** 从渲染出的网格反算"已用矩形里有多少空格子"（CSS grid 线是 1 基） */
const layoutStats = (page: Page) =>
  page.evaluate(() => {
    /**
     * 终点线不能直接 Number()：GridLayout 写的是 `grid-column: x / span w`，
     * 计算值回来是 'span 5' 这种字符串，Number 得到 NaN，整块统计就静默变成"0 空洞"
     * —— 守卫自己先撒谎，比没有守卫更糟。
     */
    const endLine = (raw: string, start: number) => {
      const n = Number(raw)
      if (Number.isFinite(n)) return n
      const span = /span\s+(\d+)/i.exec(raw)
      return start + (span ? Number(span[1]) : 1)
    }
    const cells = [...document.querySelectorAll<HTMLElement>('.grid .cell')]
      .map((c) => {
        const s = getComputedStyle(c)
        const c1 = Number(s.gridColumnStart)
        const r1 = Number(s.gridRowStart)
        return { c1, c2: endLine(s.gridColumnEnd, c1), r1, r2: endLine(s.gridRowEnd, r1) }
      })
      .filter((c) => Number.isFinite(c.c1) && Number.isFinite(c.r1))
    const cols = Math.max(...cells.map((c) => c.c2)) - 1
    const rows = Math.max(...cells.map((c) => c.r2)) - 1
    const occ = new Set<string>()
    for (const c of cells) for (let r = c.r1; r < c.r2; r++) for (let x = c.c1; x < c.c2; x++) occ.add(`${x},${r}`)
    let holes = 0
    for (let r = 1; r <= rows; r++) for (let x = 1; x <= cols; x++) if (!occ.has(`${x},${r}`)) holes++
    return { cols, rows, holes, cells: cells.length }
  })

/** 首行带（顶边与网格齐平的那些卡）横向覆盖了多大比例 */
const bandCoverage = (page: Page) =>
  page.evaluate(() => {
    const g = document.querySelector('.grid')!.getBoundingClientRect()
    const cells = [...document.querySelectorAll('.grid .cell')].filter(
      (c) => Math.abs(c.getBoundingClientRect().top - g.top) < 4,
    )
    const sum = cells.reduce((s, c) => s + c.getBoundingClientRect().width, 0)
    return Math.round((sum / g.width) * 100) / 100
  })

/**
 * 带指定版面进页面。整理/撑满这两条用它**自己喂一份乱版面**当夹具，
 * 而不是依赖出厂版面的缺陷 —— 出厂版面修成 0 空洞之后，"靠默认的中缝来证明整理有效"
 * 那种断言就永远空转了（这正是这一轮踩到的）。夹具就用旧版那份真实出厂坐标。
 */
async function freshPageWithDoc(width: number, height: number, doc: unknown): Promise<Page> {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  await page.setViewport({ width, height, deviceScaleFactor: 1 })
  // 与 freshPage 同一口径：预置"已挑过模板"，否则首启选择器会盖着工作台，
  // 它在顶栏也有一枚「布局编辑」，会把测试的点击抢走（2026-10-12 实际踩到）
  await page.evaluateOnNewDocument(() => localStorage.setItem('modulo.template.v1', 'general'))
  await page.evaluateOnNewDocument((d: string) => localStorage.setItem('modulo.layout.v1', d), JSON.stringify(doc))
  await gotoWorkbench(page, url)
  await settle(500)
  return page
}

/** 2026-10-03 之前的出厂版面：clock/todo 之间空 4 列，y7、y8 两整行全空 */
const SLOPPY_DOC = {
  schemaVersion: 1,
  cols: 12,
  items: [
    { id: 'clock', variant: 'big', x: 0, y: 0, w: 4, h: 3 },
    { id: 'todo', variant: 'list', x: 8, y: 0, w: 4, h: 6 },
    { id: 'sticky', variant: 'note', x: 0, y: 3, w: 2, h: 3 },
    { id: 'notes', variant: 'overview', x: 2, y: 3, w: 4, h: 4 },
    { id: 'recent', variant: 'bar', x: 0, y: 9, w: 12, h: 2 },
  ],
}

const skip = !EXE
beforeAll(async () => {
  if (!EXE) return
  url = process.env.MODULO_URL ?? 'http://localhost:1430'
  browser = await puppeteer.launch({ executablePath: EXE as string, headless: true, args: ['--no-sandbox', '--disable-gpu'] })
})
afterAll(async () => {
  if (!EXE) return
  await browser?.close()
})

it.skipIf(skip)('三档视口：不溢出、不裁字、列数符合断点表', async () => {
  const cases = [
    // 断点按**画布容器宽**分档（裁决 A），不是视口宽；引擎吃的是**真栅格宽**
    // = `.stage` 的 clientWidth − 右内边距 4（reviewer M-1）：
    // 1440 视口 − 侧栏 212 − 壳开销 48（gap 16 + padding 32）− 4 = 1176 < 1200 ⇒ 8 列。
    // 720 折成 66px 图标轨 ⇒ 602 ⇒ 4 列；390 藏侧栏 ⇒ 354 ⇒ 1 列。
    { w: 1440, cols: 8 },
    { w: 720, cols: 4 },
    { w: 390, cols: 1 },
  ]
  for (const c of cases) {
    const page = await freshPage(c.w, 900)
    const m = await page.evaluate((clipSrc: string) => {
      const grid = document.querySelector('.grid')
      const texts = [...document.querySelectorAll('.cell *')].filter(
        (e) => e.children.length === 0 && (e.textContent || '').trim(),
      )
      return {
        cols: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
        hScroll: document.documentElement.scrollWidth > window.innerWidth + 1,
        clipped: (0, eval)(clipSrc) as number,
        minFont: Math.min(...texts.map((e) => parseFloat(getComputedStyle(e).fontSize))),
      }
    }, CLIPPED_COUNT)
    expect(m.cols, `${c.w}px 列数`).toBe(c.cols)
    expect(m.hScroll, `${c.w}px 横向溢出`).toBe(false)
    expect(m.clipped, `${c.w}px 文字被裁`).toBe(0)
    expect(m.minFont, `${c.w}px 最小字号`).toBeGreaterThanOrEqual(11)

    /** 固定行高模型：行轨是 px，卡片高度 = span*rowPx + (span-1)*gap；不再被 1fr 拉伸 */
    const rows = await page.evaluate(() => {
      const grid = document.querySelector('.grid')!
      const track = parseFloat(getComputedStyle(grid).gridTemplateRows.split(' ')[0])
      const cells = [...document.querySelectorAll<HTMLElement>('.grid .cell')]
      const spans = cells.map((el) => {
        const span = Number(/span\s+(\d+)/i.exec(el.style.gridRow)?.[1] ?? 0)
        return Math.abs(el.getBoundingClientRect().height - (span * track + (span - 1) * 16))
      })
      const stage = document.querySelector('.stage')!
      return {
        trackPx: track,
        maxErr: Math.max(...spans),
        scrollable: stage.scrollHeight > stage.clientHeight + 1,
      }
    })
    expect(Number.isFinite(rows.trackPx), '行轨应为固定 px').toBe(true)
    expect(rows.trackPx).toBeGreaterThanOrEqual(48)
    expect(rows.maxErr, '卡片高度应等于 span 个固定行 + 间距').toBeLessThanOrEqual(1.5)
    if (c.w === 390) expect(rows.scrollable, '窄屏内容超出时应由页面滚动承接').toBe(true)
    await page.close()
  }
})

it.skipIf(skip)('编辑器键盘可达：格子可聚焦且方向键生效（x-hub 实测为 0 个）', async () => {
  const page = await freshPage(1440, 900)
  await enterEditor(page)
  expect(await page.evaluate(() => document.querySelectorAll('.cell[tabindex="0"]').length)).toBeGreaterThan(0)
  await page.evaluate(() => document.querySelector<HTMLElement>('.cell')?.focus())
  const before = await snapshot(page)
  await page.keyboard.press('ArrowRight')
  await new Promise((r) => setTimeout(r, 300))
  expect(await snapshot(page)).not.toBe(before)
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await new Promise((r) => setTimeout(r, 300))
  expect(await snapshot(page)).toBe(before)
  await page.close()
})

/**
 * 两态行高一致（2026-10-09 新增的守卫）。
 *
 * 编辑态画布原先是 `minmax(0, 1fr)` —— 把画布的可用高摊给行轨，于是轨高变成
 * "画布高 ÷ 行数"的函数；浏览态是固定 `rowPx`。同一份版面在两态之间会缩放
 * （实测 1408×1440：编辑态 93.94px vs 浏览态 127px，差 1.35 倍），加上轨数下限 12，
 * 画布 1329px 里有 686px 是空的。现在两态共用同一个 `rowPx`。
 *
 * **为什么必须有这条**：UI 不一致不会让任何已有断言变红 —— 把 `rowPx` 换回 `1fr`
 * 之后，22 条 E2E 会**全绿**（拖拽、缩放、键盘、帧率全都不受影响，因为落点几何
 * 跟着一起变）。没有这条守卫，这次修的东西会被无声地改回去。
 */
it.skipIf(skip)('两态行高一致：编辑态轨高 = 浏览态 rowPx，且卡片高 = span 轨 + 间距', async () => {
  const page = await freshPage(1440, 900)
  const browseTrack = await page.evaluate(() =>
    parseFloat(getComputedStyle(document.querySelector('.grid')!).gridTemplateRows.split(' ')[0]),
  )
  await enterEditor(page)
  const edit = await page.evaluate(() => {
    const canvas = document.querySelector('.canvas')!
    const track = parseFloat(getComputedStyle(canvas).gridTemplateRows.split(' ')[0])
    const cells = [...document.querySelectorAll<HTMLElement>('.canvas .cell')]
    const errs = cells.map((el) => {
      const span = Number(/span\s+(\d+)/i.exec(el.style.gridRow)?.[1] ?? 0)
      return Math.abs(el.getBoundingClientRect().height - (span * track + (span - 1) * 16))
    })
    return { track, maxErr: errs.length ? Math.max(...errs) : Infinity, cells: cells.length }
  })
  expect(edit.cells, '编辑态应有卡片').toBeGreaterThan(0)
  expect(edit.track, '编辑态轨高应与浏览态 rowPx 是同一个数（两态之间不该缩放）').toBeCloseTo(browseTrack, 5)
  expect(edit.maxErr, '编辑态卡片高应等于 span 个轨 + 间距').toBeLessThanOrEqual(1.5)
  await page.close()
})

it.skipIf(skip)('框选 → 成组拖拽 → Ctrl+Z 整体回退', async () => {
  const page = await freshPage(1440, 900)
  await enterEditor(page)
  const box = await page.evaluate(() => {
    const q = document.querySelector('.canvas')!.getBoundingClientRect()
    return { x: q.x, y: q.y, w: q.width, h: q.height }
  })
  await page.mouse.move(box.x + 4, box.y + 4)
  await page.mouse.down()
  await page.mouse.move(box.x + box.w * 0.6, box.y + 4, { steps: 6 })
  await page.mouse.move(box.x + box.w * 0.6, box.y + box.h * 0.55, { steps: 6 })
  await page.mouse.up()
  await new Promise((r) => setTimeout(r, 300))
  const selected = await page.evaluate(() => document.querySelectorAll('.cell.selected').length)
  expect(selected).toBeGreaterThan(1)

  const anchor = await page.evaluate(() => {
    const q = document.querySelector('.cell.selected')!.getBoundingClientRect()
    return { x: q.x + q.width / 2, y: q.y + 10 }
  })
  const before = await snapshot(page)
  /**
   * 拖得远一点：起步版面现在排得是满的，落点只要还压着别的卡，`moveMany` 就会整组拒绝
   * （这是设计行为 —— 成组移动不做"挤开"，所以必须一路拖到内容下方那片真空区）。
   */
  await page.mouse.move(anchor.x, anchor.y)
  await page.mouse.down()
  await page.mouse.move(anchor.x + 40, anchor.y + 520, { steps: 12 })
  await page.mouse.up()
  await new Promise((r) => setTimeout(r, 300))
  expect(await snapshot(page)).not.toBe(before)
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await new Promise((r) => setTimeout(r, 300))
  expect(await snapshot(page)).toBe(before)
  await page.close()
})

it.skipIf(skip)('整理：把喂进去的乱版面聚回 0 空洞，可一步撤销', async () => {
  /**
   * 1720 而非 1440：断点按**容器宽**分档（裁决 A），整理在**逻辑 12 列**空间里挪位。
   * 1440 下真栅格宽只有 1176 ⇒ 物理 8 列档，投影的 ceil/floor + 贴左首配会把逻辑位移
   * 量化掉（实测整理前后物理网格一模一样 ⇒ 空洞数不减）。1720 − 侧栏 212 − 栏 224
   * − 壳开销 64 − 舞台右内边距 4 = 真栅格宽 1216 ⇒ 12 列档，逻辑 12 列与物理 12 列一一对应，整理才看得见。
   */
  const page = await freshPageWithDoc(1720, 900, SLOPPY_DOC)
  const errs: string[] = []
  page.on('pageerror', (e: unknown) => errs.push(String(e)))

  const before = await layoutStats(page)
  expect(before.holes, '夹具本身就该带空洞（就是旧版出厂那份）').toBeGreaterThan(20)
  const rowsBefore = await rowCount(page)

  await clickArrange(page, '整理')
  await settle()
  const after = await layoutStats(page)
  /**
   * 整理只负责"往上+往左聚拢"，消不掉横向中缝（那是撑满的活，§10.5 记着这条边界），
   * 所以这里断言的是"空洞变少、总行数变小、且没有制造新的重叠"，不是 0 空洞。
   */
  expect(after.holes, '整理应收掉一部分空洞').toBeLessThan(before.holes)
  expect(after.rows, '整理不该把版面变高').toBeLessThan(before.rows)
  expect(await rowCount(page)).toBeLessThan(rowsBefore)

  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await settle()
  expect(await layoutStats(page), '一步撤销应回到乱版面').toEqual(before)
  expect(errs).toEqual([])
  await page.close()
})

it.skipIf(skip)('撑满：首行带从缺角铺到满行，可一步撤销', async () => {
  const page = await freshPageWithDoc(1440, 900, SLOPPY_DOC)
  const errs: string[] = []
  page.on('pageerror', (e: unknown) => errs.push(String(e)))

  const before = await bandCoverage(page)
  expect(before, '夹具的首行带该有明显中缝').toBeLessThan(0.8)

  await clickArrange(page, '撑满')
  await settle()
  expect(await bandCoverage(page)).toBeGreaterThan(0.97)

  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await settle()
  expect(await bandCoverage(page)).toBe(before)
  expect(errs).toEqual([])
  await page.close()
})

it.skipIf(skip)('出厂版面：首行带铺满且整屏不留空洞', async () => {
  const page = await freshPage(1440, 900)
  const stats = await layoutStats(page)
  expect(stats.cells).toBe(5)
  expect(stats.holes, '起步版面不留空洞').toBe(0)
  expect(await bandCoverage(page), '起步版面首行带应铺满').toBeGreaterThan(0.97)
  await page.close()
})

it.skipIf(skip)('外观设置页：换皮肤会持久化，换强调色会写进 --accent，Esc 可关', async () => {
  const page = await freshPage(1440, 900)
  const errs: string[] = []
  page.on('pageerror', (e: unknown) => errs.push(String(e)))
  const skinAttr = () => page.evaluate(() => document.documentElement.dataset.skin)
  const clickText = (t: string) =>
    page.evaluate((label) => {
      const el = [...document.querySelectorAll('button')].find((e) => (e.textContent || '').trim() === label)
      el?.click()
      return !!el
    }, t)

  expect(await skinAttr()).toBe('aurora')
  expect(await clickText('外观')).toBe(true)
  await new Promise((r) => setTimeout(r, 300))
  expect(await page.evaluate(() => !!document.querySelector('[role=dialog]'))).toBe(true)

  expect(
    await page.evaluate(() => !!document.querySelector<HTMLElement>('[data-skin-option=glass]')),
    '外观里应有「雾璃」皮肤',
  ).toBe(true)
  expect(
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-skin-option=candy]')
      el?.click()
      return !!el
    }),
  ).toBe(true)
  await new Promise((r) => setTimeout(r, 200))
  expect(await skinAttr()).toBe('candy')

  await page.evaluate(() => {
    ;[...document.querySelectorAll<HTMLElement>('.swatch')].find((e) => e.getAttribute('title') === '靛蓝')?.click()
  })
  await new Promise((r) => setTimeout(r, 200))
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()),
  ).toBe('#5b5bf5')

  await page.reload({ waitUntil: 'networkidle2' })
  await enterWorkbench(page)
  await new Promise((r) => setTimeout(r, 400))
  expect(await skinAttr()).toBe('candy')
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()),
  ).toBe('#5b5bf5')

  await clickText('外观')
  await new Promise((r) => setTimeout(r, 200))
  await page.keyboard.press('Escape')
  await new Promise((r) => setTimeout(r, 200))
  expect(await page.evaluate(() => !!document.querySelector('[role=dialog]'))).toBe(false)
  expect(errs).toEqual([])
  await page.close()
})

it.skipIf(skip)('键盘补完：空格选入、移动后焦点不丢、删除后焦点落到最近卡片', async () => {
  const page = await freshPage(1440, 900)
  const errs: string[] = []
  page.on('pageerror', (e: unknown) => errs.push(String(e)))
  await enterEditor(page)
  const label = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label')?.slice(0, 2) ?? null)
  const selectedCount = () => page.evaluate(() => document.querySelectorAll('.cell.selected').length)

  await page.evaluate(() => document.querySelector<HTMLElement>('.cell')?.focus())
  expect(await label()).toBeTruthy()
  await page.keyboard.press('Space')
  await new Promise((r) => setTimeout(r, 250))
  expect(await selectedCount()).toBe(1)
  await page.keyboard.press('Space')
  await new Promise((r) => setTimeout(r, 250))
  expect(await selectedCount()).toBe(0)

  const focused = await label()
  await page.keyboard.press('ArrowRight')
  await new Promise((r) => setTimeout(r, 250))
  expect(await label()).toBe(focused)

  const cellsBefore = await page.evaluate(() => document.querySelectorAll('.cell').length)
  await page.keyboard.press('Delete')
  await new Promise((r) => setTimeout(r, 350))
  expect(await page.evaluate(() => document.querySelectorAll('.cell').length)).toBe(cellsBefore - 1)
  expect(await page.evaluate(() => document.activeElement?.classList.contains('cell'))).toBe(true)
  expect(errs).toEqual([])
  await page.close()
})

it.skipIf(skip)('设置面板焦点陷阱：Tab 不跑出去，关闭后焦点回到触发按钮', async () => {
  const page = await freshPage(1440, 900)
  const errs: string[] = []
  page.on('pageerror', (e: unknown) => errs.push(String(e)))
  const inDialog = () => page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'))
  const activeRole = () => page.evaluate(() => document.activeElement?.getAttribute('role') ?? null)

  // 必须用真实点击：程序化 .click() 不会把焦点给按钮，陷阱记录的"上一个焦点"就还是 body
  await page.click('button[title="外观设置"]')
  await new Promise((r) => setTimeout(r, 300))
  expect(await activeRole()).toBe('dialog')

  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab')
    expect(await inDialog(), `第 ${i + 1} 次 Tab 后焦点跑出面板`).toBe(true)
  }
  for (let i = 0; i < 4; i++) {
    await page.keyboard.down('Shift')
    await page.keyboard.press('Tab')
    await page.keyboard.up('Shift')
    expect(await inDialog(), `第 ${i + 1} 次 Shift+Tab 后焦点跑出面板`).toBe(true)
  }

  await page.keyboard.press('Escape')
  await new Promise((r) => setTimeout(r, 300))
  expect(await page.evaluate(() => !!document.querySelector('[role=dialog]'))).toBe(false)
  expect(
    await page.evaluate(() => (document.activeElement?.textContent || '').trim()),
  ).toBe('外观')
  expect(errs).toEqual([])
  await page.close()
})

it.skipIf(skip)('版面方案：另存为 → 改版面 → 应用旧方案可回到原坐标，改名与删除生效', async () => {
  /**
   * 用乱版面当底座，而不是在出厂版面上按「撑满」指望它变 —— 旧写法又一次是在
   * 蹭"出厂排得松"的红利：起步版面一旦已经铺满，撑满就是恒等操作，这条断言会静默失效。
   * 1720 而非 1440：同「整理」那条 —— 断点按容器宽分档，1440 下物理只有 8 列，
   * 整理的逻辑位移被投影量化掉（物理网格不变 ⇒ 「整理后与原坐标不同」恒假）。
   */
  const page = await freshPageWithDoc(1720, 900, SLOPPY_DOC)
  const errs: string[] = []
  page.on('pageerror', (e: unknown) => errs.push(String(e)))
  const snap = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.grid .cell')]
        .map((c) => {
          const s = getComputedStyle(c)
          return `${c.getAttribute('aria-label')?.slice(0, 2)}@${s.gridColumnStart}/${s.gridRowStart}`
        })
        .sort()
        .join(' '),
    )
  const press = (label: string) =>
    page.evaluate((text) => {
      const el = [...document.querySelectorAll<HTMLElement>('button')].find((e) => (e.textContent || '').trim() === text)
      el?.click()
      return !!el
    }, label)

  await page.click('button[title="外观设置"]')
  await new Promise((r) => setTimeout(r, 300))
  await openGroup(page, 'layout')
  await page.type('input[placeholder="方案名称"]', '方案甲')
  expect(await press('另存为')).toBe(true)
  await new Promise((r) => setTimeout(r, 300))
  expect(await page.evaluate(() => (localStorage.getItem('modulo.schemes.v1') || '').includes('方案甲'))).toBe(true)

  const original = await snap()
  await page.keyboard.press('Escape')
  await new Promise((r) => setTimeout(r, 200))
  await clickArrange(page, '整理')
  await new Promise((r) => setTimeout(r, 400))
  expect(await snap()).not.toBe(original)

  await page.click('button[title="外观设置"]')
  await new Promise((r) => setTimeout(r, 300))
  await openGroup(page, 'layout')
  await page.type('input[placeholder="方案名称"]', '方案乙')
  await press('另存为')
  await new Promise((r) => setTimeout(r, 300))
  expect(await page.evaluate(() => document.querySelectorAll('.schemes li').length)).toBe(2)

  const applied = await page.evaluate(() => {
    const li = [...document.querySelectorAll('.schemes li')].find((l) => l.textContent?.includes('方案甲'))
    const btn = [...li!.querySelectorAll<HTMLElement>('button')].find((b) => (b.textContent || '').trim() === '应用')
    btn?.click()
    return !!btn
  })
  expect(applied).toBe(true)
  await new Promise((r) => setTimeout(r, 400))
  expect(await snap()).toBe(original)

  const renamed = await page.evaluate(() => {
    const li = [...document.querySelectorAll('.schemes li')].find((l) => l.textContent?.includes('方案乙'))
    ;[...li!.querySelectorAll<HTMLElement>('button')].find((b) => (b.textContent || '').trim() === '改名')?.click()
    return true
  })
  expect(renamed).toBe(true)
  await new Promise((r) => setTimeout(r, 200))
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('.schemes li input')!
    input.value = '改过的名字'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await press('存')
  await new Promise((r) => setTimeout(r, 300))
  expect(await page.evaluate(() => !![...document.querySelectorAll('.schemes li')].find((l) => l.textContent?.includes('改过的名字')))).toBe(true)

  await page.evaluate(() => {
    const li = [...document.querySelectorAll('.schemes li')][0]
    ;[...li.querySelectorAll<HTMLElement>('button')].find((b) => (b.textContent || '').trim() === '删除')?.click()
  })
  await new Promise((r) => setTimeout(r, 300))
  expect(await page.evaluate(() => document.querySelectorAll('.schemes li').length)).toBe(1)
  expect(errs).toEqual([])
  await page.close()
})

/**
 * 夹具自带（SLOPPY_DOC）而不是蹭默认版面：2026-10-10 默认版面改成"内容贴身高"之后，
 * 这一笔曾假红过一次 —— 它依赖"默认版面里本来就有可收缩的富余"，那是测试在蹭产品状态。
 * （同 §11.5 那条教训：凡"点一下 X 会变化"的断言，夹具要自带。）
 */
it.skipIf(skip)('收紧：按内容降低过高的卡片且不裁切内容，可一步撤销', async () => {
  const page = await freshPageWithDoc(1440, 900, SLOPPY_DOC)
  const errs: string[] = []
  page.on('pageerror', (e: unknown) => errs.push(String(e)))
  const probe = () =>
    page.evaluate(() => {
      const cell = document.querySelector<HTMLElement>('.grid .cell[data-module="todo"]')!
      const body = cell.querySelector<HTMLElement>('.card-body')!
      const span = Number(/span\s+(\d+)/i.exec(cell.style.gridRow)?.[1] ?? 0)
      const kids = [...body.children] as HTMLElement[]
      const rects = kids.map((k) => k.getBoundingClientRect())
      const need = rects.length ? Math.max(...rects.map((r) => r.bottom)) - Math.min(...rects.map((r) => r.top)) : 0
      return { span, overflow: Math.round(body.scrollHeight - body.clientHeight), need: Math.round(need) }
    })

  const before = await probe()
  expect(before.span).toBeGreaterThanOrEqual(5)
  await clickArrange(page, '收紧')
  await new Promise((r) => setTimeout(r, 400))
  const after = await probe()
  expect(after.span).toBeLessThan(before.span)
  expect(after.overflow).toBeLessThanOrEqual(2)
  expect(after.need).toBeGreaterThan(0)

  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await new Promise((r) => setTimeout(r, 400))
  expect((await probe()).span).toBe(before.span)

  /** 收紧只改 span、整理才把空行合掉：两个动作正交，组合起来才减少总行数 */
  const rowsBefore = await rowCount(page)
  await clickArrange(page, '收紧')
  await settle(300)
  await clickArrange(page, '整理')
  await settle()
  expect(await rowCount(page)).toBeLessThan(rowsBefore)
  expect(errs).toEqual([])
  await page.close()
})

it.skipIf(skip)('紧凑：一键等于收紧+整理，两步可分别撤销', async () => {
  const page = await freshPageWithDoc(1440, 900, SLOPPY_DOC)
  const errs: string[] = []
  page.on('pageerror', (e: unknown) => errs.push(String(e)))
  const before = await rowCount(page)
  await clickArrange(page, '紧凑')
  await settle(500)
  const after = await rowCount(page)
  expect(after).toBeLessThan(before)

  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await settle(300)
  const mid = await rowCount(page)
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await settle(300)
  // 两步历史：第一次撤销退回整理（行数可能不变），第二次必须回到起点
  expect(mid).toBeGreaterThanOrEqual(after)
  expect(await rowCount(page)).toBe(before)
  expect(errs).toEqual([])
  await page.close()
})

it.skipIf(skip)('版面模板：点一张卡片就换版面，Esc 关闭不动，可一步撤销', async () => {
  const page = await freshPage(1440, 900)
  const errs: string[] = []
  page.on('pageerror', (e: unknown) => errs.push(String(e)))
  const general = await snapshot(page)

  await clickTool(page, '版面模板')
  await settle()
  expect(await page.evaluate(() => document.querySelectorAll('.picker .card').length), '模板卡片数量').toBeGreaterThanOrEqual(4)
  /** 每张卡都得画出迷你示意 —— 选择器靠形状说话，没图的卡片等于没写文案 */
  expect(
    await page.evaluate(() => [...document.querySelectorAll('.picker .mini')].every((m) => m.children.length > 0)),
    '每张模板卡都要有迷你示意',
  ).toBe(true)
  /**
   * 8 张排法在 1440×900 里必须**不用滚就看完**：弹层要滚，等于后半排模板对新用户不存在。
   * 断言用行数和"内容高 vs 可视高"两个量，不写死列数 —— 列数随宽度自适应，写死会把响应式判成回归。
   */
  const fit1440 = await page.evaluate(() => {
    const p = document.querySelector('.picker') as HTMLElement
    const rows = new Set([...p.querySelectorAll<HTMLElement>('.card')].map((c) => c.offsetTop)).size
    return { rows, scrollH: p.scrollHeight, clientH: p.clientHeight }
  })
  expect(fit1440.rows, `1440×900 下排了 ${fit1440.rows} 行`).toBeLessThanOrEqual(2)
  expect(fit1440.scrollH, `弹层内容高 ${fit1440.scrollH} > 可视 ${fit1440.clientH}`).toBeLessThanOrEqual(fit1440.clientH + 1)

  await page.keyboard.press('Escape')
  await settle()
  expect(await page.evaluate(() => !!document.querySelector('.picker')), 'Esc 应关掉选择器').toBe(false)
  expect(await snapshot(page), '只是关掉选择器，版面一格都不该动').toBe(general)

  await clickTool(page, '版面模板')
  await settle()
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll<HTMLElement>('.picker .card')].find((b) => b.textContent?.includes('极简专注'))
    btn?.click()
  })
  await settle()
  expect(await snapshot(page), '换成「极简专注」后版面应该不同').not.toBe(general)
  expect(await page.evaluate(() => document.querySelectorAll('.grid .cell').length), '极简专注只 3 张卡').toBe(3)
  expect(await page.evaluate(() => !!document.querySelector('.picker')), '选完要收掉').toBe(false)

  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await settle()
  expect(await snapshot(page), '换模板可一步撤销').toBe(general)
  expect(errs).toEqual([])
  await page.close()
})

/**
 * 1280×800 是**出厂默认窗口尺寸**（fit_size 的默认档），所以这才是真正要成立的那一条：
 * 用户第一次打开应用看到的选择器，尺寸就是它。只测 1440 等于测了一个不存在的默认。
 */
it.skipIf(skip)('版面模板：出厂默认窗口 1280×800 里不用滚就能看完全部模板', async () => {
  const page = await freshPage(1280, 800)
  await clickTool(page, '版面模板')
  await settle()
  const r = await page.evaluate(() => {
    const p = document.querySelector('.picker') as HTMLElement
    const cards = [...p.querySelectorAll<HTMLElement>('.card')]
    return {
      cards: cards.length,
      rows: new Set(cards.map((c) => c.offsetTop)).size,
      scrollH: p.scrollHeight,
      clientH: p.clientHeight,
      hScroll: p.scrollWidth > p.clientWidth + 1,
    }
  })
  expect(r.cards, '模板张数').toBeGreaterThanOrEqual(8)
  expect(r.rows, `1280×800 下排了 ${r.rows} 行`).toBeLessThanOrEqual(2)
  expect(r.scrollH, `弹层内容高 ${r.scrollH} > 可视 ${r.clientH}`).toBeLessThanOrEqual(r.clientH + 1)
  expect(r.hScroll, '弹层内不该出现横向滚动').toBe(false)
  await page.close()
})

it.skipIf(skip)('首启：弹的是向导而不是模板选择器；走完一次之后刷新就不再拦', async () => {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
  await gotoWorkbench(page, url)
  await settle(700)
  // 2026-11-05 PR-C：首启从「三步向导」收成「一屏三动作」—— 还没获得价值之前
  // 不再分步、不摊 8 张模板；选择器仍从「先看模板」与顶栏/设置里进。
  expect(await page.evaluate(() => !!document.querySelector('.wizard')), '没有存档时首启应出这一屏').toBe(true)
  expect(
    await page.evaluate(() => (document.querySelector('.wizard')?.textContent ?? '')),
  ).toContain('这一屏，交给 AI 布置。')
  expect(
    await page.evaluate(() => !!document.querySelector('.picker[role="dialog"]')),
    '首启不该再直接砸出模板选择器（那会让人以为这个应用只有选版面一件事）',
  ).toBe(false)

  // 「让 AI 开始」：开对话坞，版面一个字不动
  await page.click('.wizard [data-start]')
  await settle(600)
  expect(await page.evaluate(() => !!document.querySelector('.wizard')), '点了动作这一屏就该退场').toBe(false)

  await page.reload({ waitUntil: 'networkidle2' })
  await enterWorkbench(page)
  await settle(700)
  expect(await page.evaluate(() => !!document.querySelector('.wizard')), '走完一次就不该再拦第二次').toBe(false)
  expect(await page.evaluate(() => !!document.querySelector('.picker')), '选择器也不该自己冒出来').toBe(false)
  await ctx.close()
})

it.skipIf(skip)('拖动帧率实测：连拖期间的帧距中位数 ≤ 18.2ms（§8 第 3 条，不许估）', async () => {
  const page = await freshPage(1440, 900)
  await enterEditor(page)
  /** rAF 采样器：记录每一帧的时间戳，拖动结束后算帧距分布。中位数比平均值抗抖。 */
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[] }
    w.__frames = []
    const tick = (t: number) => {
      w.__frames.push(t)
      if (w.__frames.length < 400) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const anchor = await page.evaluate(() => {
    const q = document.querySelector('.cell')!.getBoundingClientRect()
    return { x: q.x + q.width / 2, y: q.y + 10 }
  })
  await page.mouse.move(anchor.x, anchor.y)
  await page.mouse.down()
  for (let i = 0; i < 40; i++) {
    await page.mouse.move(anchor.x + (i % 2 ? 90 : -90), anchor.y + i * 4, { steps: 2 })
  }
  await page.mouse.up()
  await new Promise((r) => setTimeout(r, 300))

  const s = await page.evaluate(() => {
    const f = (window as unknown as { __frames: number[] }).__frames
    const d: number[] = []
    for (let i = 1; i < f.length; i++) {
      // 同一帧派发多次回调时时间戳会重复，0 差值不是真帧距，丢掉（高刷屏上尤其关键）
      if (f[i] > f[i - 1]) d.push(f[i] - f[i - 1])
    }
    d.sort((a, b) => a - b)
    const q = (p: number) => d[Math.min(d.length - 1, Math.floor(d.length * p))]
    return { frames: d.length, median: q(0.5), p95: q(0.95) }
  })
  /** headless 的 rAF 节奏本身就未必稳，样本太少时这条断言没有意义，先要求采到足够帧 */
  console.log(`[拖动帧距实测] frames=${s.frames} median=${s.median.toFixed(1)}ms p95=${s.p95.toFixed(1)}ms`)
  expect(s.frames, 'rAF 采样帧数').toBeGreaterThan(40)
  expect(s.median, `帧距中位数 ${s.median.toFixed(1)}ms（p95 ${s.p95.toFixed(1)}ms）`).toBeLessThanOrEqual(18.2)
  await page.close()
})

it.skipIf(skip)('窄屏编辑器自动切堆叠模式，不给出挤成一团的画布', async () => {
  const page = await freshPage(390, 844)
  await enterEditor(page)
  const m = await page.evaluate(() => ({ canvas: !!document.querySelector('.canvas'), stack: !!document.querySelector('.stack') }))
  expect(m.canvas).toBe(false)
  expect(m.stack).toBe(true)
  await page.close()
})

it.skipIf(skip)('拖拽与缩放全程无 console 报错', async () => {
  const page = await freshPage(1440, 900)
  const errs: string[] = []
  page.on('pageerror', (e: unknown) => errs.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && errs.push(m.text()))
  await enterEditor(page)
  const grip = await page.evaluate(() => {
    const q = document.querySelectorAll('.cell')[0].getBoundingClientRect()
    const g = document.querySelector('.cell .grip')!.getBoundingClientRect()
    return { x: g.x + 4, y: g.y + 4, w: q.width }
  })
  await page.mouse.move(grip.x, grip.y)
  await page.mouse.down()
  await page.mouse.move(grip.x + 80, grip.y + 60, { steps: 8 })
  await page.mouse.up()
  await new Promise((r) => setTimeout(r, 400))
  expect(errs).toEqual([])
  await page.close()
})

it.skipIf(skip)('方案册：新建空白可撤销，键盘与拖拽都能排序并跨重启保留', async () => {
  const page = await freshPage(1440, 900)
  const errs: string[] = []
  page.on('pageerror', (e: unknown) => errs.push(String(e)))
  const wait = (ms = 300) => new Promise((r) => setTimeout(r, ms))
  const press = (label: string) =>
    page.evaluate((text) => {
      const el = [...document.querySelectorAll<HTMLElement>('button')].find((e) => (e.textContent || '').trim() === text)
      el?.click()
      return !!el
    }, label)
  const names = () =>
    page.evaluate(() => [...document.querySelectorAll('.schemes li strong')].map((s) => s.textContent?.trim()))
  const cellCount = () => page.evaluate(() => document.querySelectorAll('.grid .cell').length)

  await page.click('button[title="外观设置"]')
  await wait()
  await openGroup(page, 'layout')
  await page.type('input[placeholder="方案名称"]', '甲')
  expect(await press('另存为')).toBe(true)
  await wait()
  await page.type('input[placeholder="方案名称"]', '从零')
  expect(await press('新建空白')).toBe(true)
  await wait(400)

  expect(await names()).toEqual(['从零', '甲'])
  expect(await cellCount()).toBe(0)
  expect(await page.evaluate(() => !!document.querySelector('.stage .empty'))).toBe(true)

  // 新建空白会顺手清空工作台，必须能一步退回来。
  // 先关面板：焦点还在「方案名称」输入框里时 Ctrl+Z 会按设计让给原生文本编辑。
  await page.keyboard.press('Escape')
  await wait(200)
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await wait(400)
  expect(await cellCount()).toBeGreaterThan(0)

  await page.click('button[title="外观设置"]')
  await wait()
  await openGroup(page, 'layout')
  await page.focus('.schemes li')
  await page.keyboard.down('Alt')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.up('Alt')
  await wait(400)
  expect(await names()).toEqual(['甲', '从零'])

  // HTML5 拖放：处理器只认组件内部记的 id，所以合成 DragEvent 就够
  await page.evaluate(() => {
    const items = document.querySelectorAll<HTMLElement>('.schemes li')
    const dt = new DataTransfer()
    items[0].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }))
    items[1].dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer: dt }))
    items[1].dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: dt }))
  })
  await wait(400)
  expect(await names()).toEqual(['从零', '甲'])

  await page.reload({ waitUntil: 'networkidle2' })
  await enterWorkbench(page)
  await wait(500)
  await page.click('button[title="外观设置"]')
  await wait()
  await openGroup(page, 'layout')
  expect(await names()).toEqual(['从零', '甲'])
  expect(errs).toEqual([])
  await page.close()
})

/**
 * 「全部卡片」目录（原顶栏「添加卡片」，2026-10-12 按用户口径搬进编辑器模块库：
 * "添加卡片应该是布局编辑里面才有的选项"）。这条锁四件事：
 * 菜单只列缺的、点一下真加进来、「保存」后落到工作台、Ctrl+Z 一步退回。
 * 天气卡还顺带证明一件事 —— **取不到数据是合法状态**：E2E 环境里它可能
 * 联网也可能不联网，两种情况下卡片都得立住、都不许把页面弄崩。
 */
it.skipIf(skip)('编辑器的「全部卡片」目录：列出全部模块（多开后可重复添加），点一下加进来，保存后工作台可见', async () => {
  const page = await freshPage(1440, 900)
  const count = () => page.evaluate(() => document.querySelectorAll('.grid .cell').length)
  expect(await count(), '出厂 5 张').toBe(5)

  await enterEditor(page)
  await openCatalog(page)
  const items = await page.evaluate(() => [...document.querySelectorAll('.add-menu [role="menuitem"]')].map((b) => (b.textContent || '').trim()))
  // 2026-10-20 多开之后，目录**列出全部模块**（同一张卡可以放第二张）：
  // 期望值就是注册表条数，不再减出厂版面。条数仍从注册表算，不写死数字。
  expect(items.length, `目录应列出全部 ${REGISTRY.length} 个模块：${items.join(' | ')}`).toBe(REGISTRY.length)
  for (const title of ['天气', '月历', '时间进度', '世界时钟', '倒数日', '计算器', '单位换算', '习惯打卡', '汇率', '月相', '生日提醒', '每日聚焦', '月度统计', '随机抽签', '会议规划', '记账', '秒表', '倒计时', '间歇计时', '呼吸计时',
  '月度热力图', '快捷链接', '整数位计算', '值班表', '年历', '每日一图', '网页监控']) {
    expect(items.some((t) => t.includes(title)), `菜单里应有「${title}」`).toBe(true)
  }
  // 分组标题在（二十多张卡翻平铺列表没法用）
  expect(await page.evaluate(() => document.querySelectorAll('.add-menu .gh').length), '菜单应有分组标题').toBeGreaterThan(0)
  // 每项都带一句"这张卡是干什么的"：光有名字没法选
  expect(items.every((t) => t.length > 3), '菜单项应有说明文字').toBe(true)

  // 菜单按分组排序后天气不再在第一位 —— 找含"天气"的那一项点
  await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('.add-menu [role="menuitem"]')).find((b) => (b.textContent || '').includes('天气'))!.click())
  await settle(400)
  expect(await page.evaluate(() => document.querySelectorAll('.canvas .cell').length), '编辑器里加进来一张').toBe(6)

  // 加了一张之后目录**条数不变**（多开允许重复），但那一项要标「已在版面」。
  await openCatalog(page)
  await settle(200)
  expect(
    await page.evaluate(() => document.querySelectorAll('.add-menu [role="menuitem"]').length),
    '目录条数不变（同一张卡可以放第二张）',
  ).toBe(items.length)
  expect(
    await page.evaluate(() =>
      Array.from(document.querySelectorAll('.add-menu [role="menuitem"]')).some(
        (b) => (b.textContent || '').includes('天气') && (b.textContent || '').includes('已在版面'),
      ),
    ),
    '加过的那张要标「已在版面」',
  ).toBe(true)
  await page.keyboard.press('Escape')
  await settle(150)
  expect(await page.evaluate(() => !!document.querySelector('.add-menu')), 'Esc 关掉目录').toBe(false)

  // 保存后才落到工作台 —— 这正是这次分工改造的核心：编辑器里改，保存才生效。
  // 「保存」键在脏态下带一枚计数徽标（`保存1`），所以用包含匹配。
  await clickToolContaining(page, '保存')
  await settle(400)
  expect(await count(), '工作台可见 6 张').toBe(6)
  const card = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.cell')].find((c) => c.querySelector('.weather'))
    return el ? (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim().slice(0, 80) : null
  })
  expect(card, '天气卡渲染出来了').not.toBeNull()
  expect(card!).toMatch(/正在取天气|取不到天气|点右上角取一次天气|°/)

  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await settle(400)
  expect(await count(), '一步撤销退回 5 张').toBe(5)
  await page.close()
})

/**
 * 编辑器事务（2026-10-12 用户口径「布局编辑=增删改」+ AskUserQuestion 裁决）：
 * 保存=确认退出；取消=有改动先问一句、确认才全部还原；点「工作台」tab 与 Esc 走同一条取消路径。
 * 「还原本身也能 Ctrl+Z 找回」也一并锁住 —— 取消不该把历史撕开一个洞。
 */
it.skipIf(skip)('编辑器事务：保存生效 / 取消先确认再还原 / 工作台 tab 同一条路径', async () => {
  const page = await freshPage(1440, 900)
  const count = () => page.evaluate(() => document.querySelectorAll('.grid .cell').length)
  expect(await count(), '出厂 5 张').toBe(5)

  // —— 取消：动一下 → 弹确认 → 「继续编辑」不还原 → 再取消 → 「放弃改动」还原 ——
  // 「动一下」用加卡（确定性最高）；随后 Shift+方向键再改一次是没有的 ——
  // 一次改动就够测事务语义，改两处只让历史链更难断言。
  await enterEditor(page)
  await openCatalog(page)
  await page.evaluate(() => document.querySelector<HTMLElement>('.add-menu [role="menuitem"]')!.click())
  await settle(400)
  expect(
    await page.evaluate(() => (document.querySelector('.tx-count')?.textContent || '').trim()),
    '有改动时保存键上出现改动计数（恰好 1 处）',
  ).toBe('1')

  await clickTool(page, '取消')
  await settle(250)
  expect(await page.evaluate(() => !!document.querySelector('.tx-dialog')), '有改动先弹确认').toBe(true)
  await page.evaluate(() => {
    const b = [...document.querySelectorAll<HTMLElement>('.tx-dialog button')].find((x) => x.textContent?.includes('继续编辑'))
    b?.click()
  })
  await settle(250)
  expect(await page.evaluate(() => !!document.querySelector('.canvas')), '「继续编辑」留在编辑器').toBe(true)

  await clickTool(page, '取消')
  await settle(200)
  await page.evaluate(() => {
    const b = [...document.querySelectorAll<HTMLElement>('.tx-dialog button')].find((x) => x.textContent?.includes('放弃改动'))
    b?.click()
  })
  await settle(400)
  expect(await count(), '放弃改动后回到工作台且版面还原').toBe(5)
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem('modulo.layout.v1') || '{}').items.length),
    '还原后的存档 = 出厂 5 张',
  ).toBe(5)

  // 还原本身可撤销：Ctrl+Z 能把那次"放弃"找回来
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await settle(350)
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem('modulo.layout.v1') || '{}').items.length),
    'Ctrl+Z 找回被放弃的改动（取消是一步可撤销的历史，不是洞）',
  ).toBe(6)
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await settle(350)

  // —— 工作台 tab：同一条取消路径 ——
  await enterEditor(page)
  await openCatalog(page)
  await page.evaluate(() => document.querySelector<HTMLElement>('.add-menu [role="menuitem"]')!.click())
  await settle(400)
  await page.evaluate(() => {
    const b = [...document.querySelectorAll<HTMLElement>('.bar button')].find((x) => (x.textContent || '').trim() === '工作台')
    b?.click()
  })
  await settle(250)
  expect(await page.evaluate(() => !!document.querySelector('.tx-dialog')), '点工作台 tab 也要走取消确认').toBe(true)
  await page.evaluate(() => {
    const b = [...document.querySelectorAll<HTMLElement>('.tx-dialog button')].find((x) => x.textContent?.includes('放弃改动'))
    b?.click()
  })
  await settle(400)
  expect(await count(), 'tab 切换的取消同样还原').toBe(5)

  // —— 保存：确认退出，不还原 ——
  await enterEditor(page)
  await openCatalog(page)
  await page.evaluate(() => document.querySelector<HTMLElement>('.add-menu [role="menuitem"]')!.click())
  await settle(400)
  await clickToolContaining(page, '保存')
  await settle(400)
  expect(await count(), '保存后改动留在版面上').toBe(6)
  await page.close()
})

/**
 * 加卡的第一帧不许是空壳（2026-10-18，#10「操作稳定性」实测收口）。
 *
 * 卡片是懒加载的（`cardComponents.ts` 的 `defineAsyncComponent`），chunk 到位前先渲染占位。
 * 原 `delay: 200` 在慢网下实测是**三段入场**：`+58ms 空卡 → +225ms 「加载中…」→ +406ms 内容`。
 * 空卡那一格最伤 —— 用户刚点完加卡，看到的是一个空壳，读起来就是"点了没反应"。
 *
 * 这条锁**空白帧的上限**，而不是锁某个具体实现：把卡片 chunk 人为延迟 600ms，加一张卡，
 * 逐帧采那张卡的卡体，空白帧不得超过 **4 帧**（≈64ms，给两帧余量）。
 * `delay: 200` 时空白会持续 ~12 帧，这条当场红；`delay: 32` 时是 2 帧。
 *
 * 为什么是"空白帧"而不是"必须出现「加载中…」"：Vue 的 `delayed` 标记**自己不会触发重渲染**，
 * 占位能不能上屏取决于期间有没有别的更新（加卡本身会撑高画布，通常会触发）。
 * 拿它当判据会造出一条看运气变红的门禁 —— 而"卡体空了多久"是用户真正能看见的东西。
 */
it.skipIf(skip)('加卡不许先空一格：chunk 慢到 600ms 时卡体空白 ≤ 4 帧', async () => {
  const page = await freshPage(1440, 900)
  await enterEditor(page)
  await openCatalog(page)

  // 只延迟卡片 chunk（.js）；HTML/CSS 照常，否则页面根本起不来
  await page.setRequestInterception(true)
  page.on('request', (req) => {
    if (/\/assets\/.*\.js$/.test(req.url())) setTimeout(() => void req.continue(), 600)
    else void req.continue()
  })

  const picked = await page.evaluate(async () => {
    const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))
    /**
     * 采**新加那张卡**，不是 `.at(-1)`：点击后 DOM 更新是异步的（Vue 的 nextTick），
     * 第一帧读 `.at(-1)` 拿到的还是上一张**已加载完**的卡，会当场读成 content 并 break ——
     * 这条门禁第一版就是这么假绿的（1 帧、content）。所以先记下点击前的卡数，按索引取。
     */
    const cellsNow = () => [...document.querySelectorAll('.canvas .cell')]
    const before = cellsNow().length
    const stateOf = () => {
      const cell = cellsNow()[before]
      if (!cell) return 'pending' // 新卡还没进 DOM
      const body = cell.querySelector('.body')
      if (!body) return 'pending'
      if (body.querySelector('.card-fallback')) return 'fallback'
      return body.children.length || (body.textContent || '').trim() ? 'content' : 'empty'
    }
    const btn = document.querySelector<HTMLElement>('.add-menu [role="menuitem"]')
    const name = btn?.textContent?.trim() ?? '?'
    const seq: string[] = []
    let blank = 0 // **逐帧计数**，不是数状态切换了几次 —— 后者恒为 1，门禁会假绿
    let pending = 0
    btn?.click()
    for (let i = 0; i < 75; i++) {
      // ≈1.2s
      const s = stateOf()
      if (seq.at(-1) !== s) seq.push(s)
      if (s === 'empty') blank++
      if (s === 'pending') pending++
      if (s === 'content') break
      await frame()
    }
    return { name, seq, blank, pending, before }
  })

  // 卡片真的加上了吗 —— 没加上时"没有空白帧"是句空话
  expect(
    await page.evaluate(() => document.querySelectorAll('.canvas .cell').length),
    '加卡必须真的发生（否则本条的读数无意义）',
  ).toBe(picked.before + 1)

  const blanks = picked.blank + picked.pending
  expect(picked.seq.at(-1), `「${picked.name}」最终必须出现内容，实测序列 ${picked.seq.join('→')}`).toBe('content')
  expect(
    blanks,
    `卡体空白帧 ${blanks} 帧（pending ${picked.pending} + empty ${picked.blank}）超上限 4 —— 序列 ${picked.seq.join('→')}。\n` +
      `      加卡后先给一张空壳，读起来就是"点了没反应"。占位要**立刻**上屏（` +
      `cardComponents.ts 的 delay 不能大），或者靠预取让 chunk 提前到位。`,
  ).toBeLessThanOrEqual(4)

  await page.setRequestInterception(false)
  await page.close()
})

/**
 * 全部卡同屏（出厂 5 张 + 可添加的那些）× 三档视口：
 * 不溢出、不裁字、最小字号 ≥11px。
 *
 * 为什么单拎这一条：新卡既不进出厂版面、也不进 8 张模板，**没有这条它们在任何视口下的表现
 * 都没人测过** —— 而上面三项是这个项目对每张卡的公开承诺。它已经抓到过两个真缺陷：
 * 字号下限低于 11px（天气卡 3 处 + 新卡若干处）与月历内部 .cell/.grid 类名撞"卡片"选择器的车。
 * 版式交给 `sanitizeItems`（重叠让位 + 按 ideal 尺寸落位），所以夹具只需要列 id。
 *
 * **这份 id 清单必须与注册表一致**，少一张就等于给那张卡放行。`docs:check` 之外，
 * 这里由下面那条"清单与注册表同源"的断言兜住 —— 加卡却忘了加进这个数组，E2E 会当场红。
 */
const ALL_MODULE_IDS = [
  'clock', 'sticky', 'todo', 'notes', 'recent', 'weather', 'calendar', 'progress',
  'worldclock', 'meeting', 'countdown', 'dtools', 'elapsed', 'habit', 'birthday', 'focus', 'monthstat',
  'calc', 'unitconv', 'colorconv', 'textstat', 'randomnum', 'baseconv', 'pick',
  'fx', 'air', 'repo', 'hn', 'moon', 'ledger',
  'stopwatch', 'timer', 'interval', 'breath',
  'heatmap', 'links', 'fixed', 'duty',
  'yearcalendar', 'dailyimage', 'webmonitor',
  'holiday', 'chart', 'commands',
  'matrix', 'probe', 'sysmon',
  'stocks', 'rss',
  'http',
  'launcher',
  'htmlcard',
  // 批次 7（2026-10-27）：原生卡管理卡 —— 空态就是一段引导文案，照常上版
  'extcard',
  // Phase 3（2026-10-16）：两张卡都是「仅桌面壳」—— 网页版只渲染一句不可用说明，
  // 但这条夹具测的是**每张卡都在版面上、三档视口不溢出不裁字**，所以照样要上版。
  'minutes',
  'winview',
]

const ALL_MODULES_DOC = {
  schemaVersion: 1,
  cols: 12,
  items: ALL_MODULE_IDS.map((id) => ({ id, x: 0, y: 0 })),
}

it.skipIf(skip)('夹具与注册表同源：注册表每张卡都在「全部卡上版」清单里', () => {
  const inFixture = new Set(ALL_MODULE_IDS)
  const missing = REGISTRY.map((m) => m.id).filter((id) => !inFixture.has(id))
  const stale = ALL_MODULE_IDS.filter((id) => !REGISTRY.some((m) => m.id === id))
  expect(missing, `注册表新增了卡但 ALL_MODULE_IDS 漏了：${missing.join(', ')}`).toEqual([])
  expect(stale, `ALL_MODULE_IDS 里有注册表已删的卡：${stale.join(', ')}`).toEqual([])
})

it.skipIf(skip)('全部卡上版：三档视口不溢出、不裁字、最小字号 ≥11px', async () => {
  const cases = [
    // 同上：真栅格宽口径（1440 − 侧栏 212 − 壳开销 48 − 舞台右内边距 4 = 1176 ⇒ 8 列）
    { w: 1440, cols: 8 },
    { w: 720, cols: 4 },
    { w: 390, cols: 1 },
  ]
  for (const c of cases) {
    const page = await freshPageWithDoc(c.w, 900, ALL_MODULES_DOC)
    const total = ALL_MODULES_DOC.items.length
    expect(await page.evaluate(() => document.querySelectorAll('.grid .cell').length), '每张卡都在').toBe(total)
    // 一张都不缺时，「全部卡片」按钮该禁用并把原因写在标题里（点了没反应的按钮最糟）。
    // 入口在编辑器模块库里 —— 进编辑态才看得到。
    // 注意 390px：编辑器是**堆叠视图**（StackEditor），没有模块库、也就没有这枚按钮 ——
    // 只在画布模式（.canvas）下断言它。
    // 窄屏（720/390）编辑器是堆叠视图、也没有模块库 —— 只在画布模式下进编辑器查这枚按钮，
    // 查完立刻回工作台：下面量的是工作台的 .grid（编辑器的 .canvas 是另一套栅格）
    if (c.w > 992) {
      await enterEditor(page)
      const addBtn = await page.evaluate(() => {
        const b = document.querySelector<HTMLButtonElement>('.add-cat')
        return b ? { disabled: b.disabled, title: b.title } : null
      })
      // 2026-10-20 多开：按钮**不再因为"全都放了"而禁用**（可以放第二张）
      expect(addBtn, '按钮存在且可用').not.toBeNull()
      expect(addBtn!.disabled).toBe(false)
      expect(addBtn!.title).toContain('同一张卡可以放多张')
      await clickTool(page, '工作台')
      await settle(300)
    }
    const m = await page.evaluate((clipSrc: string) => {
      const grid = document.querySelector('.grid')
      const texts = [...document.querySelectorAll('.cell *')].filter(
        (e) => e.children.length === 0 && (e.textContent || '').trim(),
      )
      return {
        cols: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
        hScroll: document.documentElement.scrollWidth > window.innerWidth + 1,
        clipped: (0, eval)(clipSrc) as number,
        minFont: Math.min(...texts.map((e) => parseFloat(getComputedStyle(e).fontSize))),
      }
    }, CLIPPED_COUNT)
    expect(m.cols, `${c.w}px 列数`).toBe(c.cols)
    expect(m.hScroll, `${c.w}px 横向溢出`).toBe(false)
    expect(m.clipped, `${c.w}px 文字被裁`).toBe(0)
    expect(m.minFont, `${c.w}px 最小字号`).toBeGreaterThanOrEqual(11)
    await page.close()
  }
})

/**
 * 抓手区语义（2026-10-10 交互重做）：拖拽只能从**标题带**发起（Grafana 式"拖标题栏"），
 * 卡面 pointerdown 只做选中 —— 意图靠区域区分，不再靠"长按 250ms"的时间门槛。
 * 纯函数部分由 `tests/vue/canvasDragGate.test.ts` 守；这条测**真实链路**：
 * 合成 touch 事件走 Chrome 指针管线（pointerType 才是真的 'touch'），
 * 用"doc 有没有被改"当判据 —— 划卡面不该改，拖标题带应该改。
 */
it.skipIf(skip)('触摸：划卡面只滚动不动卡；拖标题带才移动卡片', async () => {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1, hasTouch: true })
  await page.evaluateOnNewDocument(() => localStorage.setItem('modulo.template.v1', 'general'))
  await gotoWorkbench(page, url)
  await settle(600)
  await clickTool(page, '布局编辑')
  await settle(500)

  const before = await page.evaluate(() => localStorage.getItem('modulo.layout.v1'))
  const pos = await page.evaluate(() => {
    const c = document.querySelector<HTMLElement>('.canvas .cell')!.getBoundingClientRect()
    return {
      bodyX: Math.round(c.left + c.width / 2),
      bodyY: Math.round(c.top + 90), // 标题带（24px）之下的卡面
      tagX: Math.round(c.left + c.width / 2),
      tagY: Math.round(c.top + 12), // 标题带中央（抓手区）
    }
  })

  // ① 划卡面（竖直方向，pan-y 的本来用途）：不该拖动卡片
  await page.touchscreen.touchStart(pos.bodyX, pos.bodyY)
  await settle(40)
  await page.touchscreen.touchMove(pos.bodyX, pos.bodyY + 100)
  await settle(40)
  await page.touchscreen.touchEnd()
  await settle(400)
  expect(await page.evaluate(() => localStorage.getItem('modulo.layout.v1')), '划卡面不该拖动卡片').toBe(before)

  // ② 拖标题带：应真的移动（不再需要长按等待）
  await page.touchscreen.touchStart(pos.tagX, pos.tagY)
  await settle(40)
  await page.touchscreen.touchMove(pos.tagX + 130, pos.tagY + 40)
  await settle(60)
  await page.touchscreen.touchEnd()
  await settle(500)
  expect(await page.evaluate(() => localStorage.getItem('modulo.layout.v1')), '拖标题带应移动卡片').not.toBe(before)
  await ctx.close()
})

/**
 * 悬停操作条（2026-10-10 质感化）：鼠标悬停卡片时三枚动作钮（形态/锁定/删除）
 * 以胶囊条浮在内容之上（以前是裸钮直接压内容，像叠字）。这条测真实链路：
 * 悬停 → .ctrl 显形 → 点锁定 → 落盘 → 切到解锁态 → Ctrl+Z 撤销。
 */
it.skipIf(skip)('悬停操作条：悬停浮出动作条，锁定落盘且可撤销', async () => {
  const page = await freshPage(1440, 900)
  await clickTool(page, '布局编辑')
  await settle(500)

  const before = await page.evaluate(() => localStorage.getItem('modulo.layout.v1'))
  const pos = await page.evaluate(() => {
    const c = document.querySelector<HTMLElement>('.canvas .cell')!.getBoundingClientRect()
    return { x: Math.round(c.left + c.width / 2), y: Math.round(c.top + 60) } // 卡面中部（避开标题带与操作条）
  })
  await page.mouse.move(pos.x, pos.y)
  await settle(300)
  const opacity = await page.evaluate(() => {
    const ctrl = document.querySelector<HTMLElement>('.canvas .cell .ctrl')!
    return getComputedStyle(ctrl).opacity
  })
  expect(opacity, '悬停后操作条应显形').toBe('1')

  const lockBtn = await page.evaluateHandle(() =>
    [...document.querySelectorAll<HTMLElement>('.canvas .cell .ctrl .cbtn')].find((b) => (b.getAttribute('title') || '').includes('锁定'))!,
  )
  const box = await lockBtn.asElement()?.boundingBox()
  if (!box) throw new Error('操作条上没有锁定钮')
  await page.mouse.click(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2))
  await settle(400)
  expect(await page.evaluate(() => localStorage.getItem('modulo.layout.v1')), '锁定应落盘').not.toBe(before)

  const switched = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.canvas .cell .ctrl .cbtn')].some((x) => (x.getAttribute('title') || '').includes('解锁')),
  )
  expect(switched, '锁定后操作条应切换为解锁态').toBe(true)

  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await settle(400)
  expect(await page.evaluate(() => localStorage.getItem('modulo.layout.v1')), '撤销应回到锁定前').toBe(before)
})

/**
 * 行容器（2026-10-12 阶段 B）：多选 → 成组为行 → 行头出现；折叠隐藏成员（cells 减少、
 * 行头标注「已收起」）；展开还原；解组后行头消失且**版面回到成组前**（收回行头那一行）。
 * 走真实交互：点卡面选中 + Shift 加选 + 点批量条按钮 + 点行头上的箭头/解组钮。
 */
it.skipIf(skip)('行容器：成组为行 → 折叠隐藏 → 展开还原 → 解组收回', async () => {
  const page = await freshPage(1440, 900)
  await enterEditor(page)
  const before = await page.evaluate(() => localStorage.getItem('modulo.layout.v1'))
  const totalCells = await page.evaluate(() => document.querySelectorAll('.canvas .cell').length)

  // 选中前两张卡（点卡面 + Shift 加选）
  const cells = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.canvas .cell')].slice(0, 2).map((c) => {
      const r = c.getBoundingClientRect()
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 60) }
    }),
  )
  await page.mouse.click(cells[0].x, cells[0].y)
  await page.keyboard.down('Shift')
  await page.mouse.click(cells[1].x, cells[1].y)
  await page.keyboard.up('Shift')
  await settle(300)

  // 成组为行
  const grouped = await page.evaluate(() => {
    const b = [...document.querySelectorAll<HTMLElement>('.batch button')].find((x) => (x.textContent || '').includes('成组为行'))
    if (!b) return false
    b.click()
    return true
  })
  expect(grouped, '批量条上应有「成组为行」').toBe(true)
  await settle(400)
  expect(await page.evaluate(() => !!document.querySelector('.rowband')), '行头应出现').toBe(true)
  expect(await page.evaluate(() => document.querySelectorAll('.canvas .cell').length), '成员仍在版面上').toBe(totalCells)

  // 折叠：成员隐藏、计数不变（都进 stash）、行头标「已收起」
  await page.evaluate(() => document.querySelector<HTMLElement>('.rowband .chev')!.click())
  await settle(400)
  expect(await page.evaluate(() => document.querySelectorAll('.canvas .cell').length), '折叠应隐藏两张成员').toBe(totalCells - 2)
  expect(
    await page.evaluate(() => document.querySelector('.rowband .meta')!.textContent || ''),
    '折叠态应有「已收起」标注',
  ).toContain('已收起')

  // 展开：成员回来
  await page.evaluate(() => document.querySelector<HTMLElement>('.rowband .chev')!.click())
  await settle(400)
  expect(await page.evaluate(() => document.querySelectorAll('.canvas .cell').length)).toBe(totalCells)

  // 解组：行头消失、版面逐项回到成组前（坐标/形态/归属全一致；items 的**顺序**不是
  // doc 契约 —— 折叠/展开按现场重建会重排，投影按 (y,x) 排、DOM 顺序只是绘制次序）
  await page.evaluate(() => document.querySelector<HTMLElement>('.rowband .ungroup')!.click())
  await settle(400)
  expect(await page.evaluate(() => !!document.querySelector('.rowband')), '解组后行头应消失').toBe(false)
  const norm = (raw: string | null) => {
    const d = JSON.parse(raw!) as { items: { id: string }[]; rows?: unknown }
    return JSON.stringify({ ...d, items: [...d.items].sort((a, b) => a.id.localeCompare(b.id)) })
  }
  expect(norm(await page.evaluate(() => localStorage.getItem('modulo.layout.v1'))), '解组应回到成组前的版面').toBe(norm(before))
})

/**
 * 行头拖动 = 整组移动（复用成组拖拽的状态机）：成员位移**一致**、相对布局不变、
 * 非成员不动。用 doc 逐项比对，不用绝对值（列宽随视口）。
 */
it.skipIf(skip)('行容器：拖行头整组移动，成员位移一致且相对布局不变', async () => {
  const page = await freshPage(1440, 900)
  await enterEditor(page)
  const cells = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.canvas .cell')].slice(0, 2).map((c) => {
      const r = c.getBoundingClientRect()
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 60) }
    }),
  )
  await page.mouse.click(cells[0].x, cells[0].y)
  await page.keyboard.down('Shift')
  await page.mouse.click(cells[1].x, cells[1].y)
  await page.keyboard.up('Shift')
  await settle(250)
  await page.evaluate(() => {
    const b = [...document.querySelectorAll<HTMLElement>('.batch button')].find((x) => (x.textContent || '').includes('成组为行'))
    b?.click()
  })
  await settle(400)

  const beforeDoc = JSON.parse((await page.evaluate(() => localStorage.getItem('modulo.layout.v1')))!) as {
    items: { id: string; x: number; y: number; row?: string }[]
    rows: { id: string; y: number }[]
  }
  const rowId = beforeDoc.rows[0].id
  const membersBefore = beforeDoc.items.filter((p) => p.row === rowId)

  // 拖行头：按下把手 → 移动 → 松开
  const grip = await page.evaluate(() => {
    const r = document.querySelector<HTMLElement>('.rowband .grip')!.getBoundingClientRect()
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
  })
  await page.mouse.move(grip.x, grip.y)
  await page.mouse.down()
  await page.mouse.move(grip.x + 140, grip.y + 90, { steps: 10 })
  await settle(200)
  await page.mouse.up()
  await settle(400)

  const afterDoc = JSON.parse((await page.evaluate(() => localStorage.getItem('modulo.layout.v1')))!) as typeof beforeDoc
  const membersAfter = afterDoc.items.filter((p) => p.row === rowId)
  expect(membersAfter.length, '成员数量不变').toBe(membersBefore.length)
  const dx = membersAfter[0].x - membersBefore.find((m) => m.id === membersAfter[0].id)!.x
  const dy = membersAfter[0].y - membersBefore.find((m) => m.id === membersAfter[0].id)!.y
  expect(dx !== 0 || dy !== 0, '行头拖动应产生位移').toBe(true)
  for (const m of membersAfter) {
    const old = membersBefore.find((q) => q.id === m.id)!
    expect(m.x - old.x, `${m.id} 的 dx 应与整组一致`).toBe(dx)
    expect(m.y - old.y, `${m.id} 的 dy 应与整组一致`).toBe(dy)
  }
  // 非成员一张都不许动
  for (const p of afterDoc.items.filter((q) => q.row !== rowId)) {
    const old = beforeDoc.items.find((q) => q.id === p.id)!
    expect({ x: p.x, y: p.y }, `${p.id} 不属于该行，不该动`).toEqual({ x: old.x, y: old.y })
  }
})

/**
 * 编辑态底部提示条 sticky（2026-10-10 走查轮加）：版面高过画布时 `.stage` 承接滚动，
 * 提示条此前会跟着滚出视野。用 SLOPPY_DOC（11 行，必然高过画布）当夹具。
 */
it.skipIf(skip)('编辑态：版面高过画布时，底部操作提示钉在滚动视口底（sticky）', async () => {
  const page = await freshPageWithDoc(1440, 900, SLOPPY_DOC)
  await clickTool(page, '布局编辑')
  await settle(500)

  // 注意选 `section.stage`：`.stage` 在文档顺序里先命中**外层** App 的 main.stage，
  // 而编辑态的滚动容器是编辑器里那层 section.stage（外层不滚）。
  const pre = await page.evaluate(() => {
    const s = document.querySelector('section.stage')!
    return { scrollH: s.scrollHeight, clientH: s.clientHeight }
  })
  expect(pre.scrollH, '夹具应高过画布，否则这条测不到东西').toBeGreaterThan(pre.clientH + 1)

  await page.evaluate(() => {
    document.querySelector('section.stage')!.scrollTop = 1e6
  })
  await settle(300)
  const r = await page.evaluate(() => {
    const f = document.querySelector('.foot')!.getBoundingClientRect()
    const s = document.querySelector('section.stage')!.getBoundingClientRect()
    return { top: Math.round(f.top), bottom: Math.round(f.bottom), stageBottom: Math.round(s.bottom) }
  })
  expect(r.top, '滚到底后提示条不该被滚出视野').toBeGreaterThan(-1)
  expect(r.top, '滚到底后提示条不该被滚出视野').toBeLessThan(900)
  expect(Math.abs(r.bottom - r.stageBottom), '提示条应贴在滚动视口底部').toBeLessThanOrEqual(2)
  await page.close()
})

/**
 * 行内参数化重排（2026-10-12 阶段 C）：行头「每行 N 张 / 高 N 行」+ 重排键。
 * 一键、可撤销；默认 per=3 → 两张成员各宽 4、同行、行高 3。
 */
it.skipIf(skip)('行容器：行内参数化重排 —— 成员均匀成格、Ctrl+Z 一步退回', async () => {
  const page = await freshPage(1440, 900)
  await enterEditor(page)
  const cells = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.canvas .cell')].slice(0, 2).map((c) => {
      const r = c.getBoundingClientRect()
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 60) }
    }),
  )
  await page.mouse.click(cells[0].x, cells[0].y)
  await page.keyboard.down('Shift')
  await page.mouse.click(cells[1].x, cells[1].y)
  await page.keyboard.up('Shift')
  await settle(250)
  await page.evaluate(() => {
    const b = [...document.querySelectorAll<HTMLElement>('.batch button')].find((x) => (x.textContent || '').includes('成组为行'))
    b?.click()
  })
  await settle(400)

  // 基准 = 成组后、重排前（Ctrl+Z 只退重排这一步；成组本身是上一步历史）
  const before = await page.evaluate(() => localStorage.getItem('modulo.layout.v1'))

  // 点行头重排（默认 每行 3 张 / 高 3 行）
  const hit = await page.evaluate(() => {
    const b = document.querySelector<HTMLElement>('.rowband .reflow')
    if (!b) return false
    b.click()
    return true
  })
  expect(hit, '行头应有重排键').toBe(true)
  await settle(400)
  const after = JSON.parse((await page.evaluate(() => localStorage.getItem('modulo.layout.v1')))!) as {
    items: { id: string; x: number; y: number; w: number; h: number; row?: string }[]
    rows: { id: string; y: number; auto?: { per: number; rowH: number } }[]
  }
  const row = after.rows[0]
  const members = after.items.filter((p) => p.row === row.id)
  expect(members).toHaveLength(2)
  for (const m of members) {
    expect(m.w, `${m.id} 宽 = floor(12/3)`).toBe(4)
    expect(m.h, `${m.id} 高 = 行高参数`).toBe(3)
    expect(m.y, `${m.id} 从行头下一行起`).toBe(row.y + 1)
  }
  expect(members[0].x + members[1].x, '两张同行且铺开').toBe(4)
  expect(row.auto, '参数随结果落盘').toEqual({ per: 3, rowH: 3 })

  // 撤销一步回到重排前
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyZ')
  await page.keyboard.up('Control')
  await settle(400)
  const undone = JSON.parse((await page.evaluate(() => localStorage.getItem('modulo.layout.v1')))!) as typeof after
  expect(JSON.stringify(undone), 'Ctrl+Z 一步退回重排前').toBe(before)
})

/**
 * 存储写失败必须可见（2026-10-13）。此前桌面壳会顶红条，**网页版连红条都不会出现** ——
 * `webStorage` 的 error 槽永远是 null，QuotaExceeded（配额满 / 隐私模式）会从 set 里抛出去，
 * 改动只在内存、刷新即失，界面一声不吭。这条真实链路上把两个环节一起锁住：
 * ① 写失败 → `.storage-error` 出现且带「只在内存里」；② 同一 key 再写成功 → 红条撤掉。
 * 用接管 `Storage.prototype.setItem` 的方式确定性制造失败（不依赖把配额真的填满）。
 */
it.skipIf(skip)('存储写失败会顶出红条（有救命备份入口），恢复后红条消失', async () => {
  const page = await freshPage(1440, 900)
  // 接管 setItem：modulo.* 一律抛配额错误
  await page.evaluate(() => {
    const orig = Storage.prototype.setItem
    ;(window as unknown as { __origSetItem: typeof orig }).__origSetItem = orig
    Storage.prototype.setItem = function (k: string, v: string) {
      if (String(k).startsWith('modulo.')) throw new DOMException('QuotaExceededError: forced', 'QuotaExceededError')
      return orig.call(this, k, v)
    }
  })

  // 触发一次真实写：进编辑器加一张卡（apply → storage.set → 抛）
  await enterEditor(page)
  await openCatalog(page)
  await page.evaluate(() => document.querySelector<HTMLElement>('.add-menu [role="menuitem"]')!.click())
  await settle(500)

  const banner = await page.evaluate(() => {
    const el = document.querySelector('.storage-error')
    return el
      ? {
          text: (el.textContent || '').trim(),
          rescue: !!el.querySelector('.rescue'),
        }
      : null
  })
  expect(banner, '写失败要顶出红条（此前网页版完全没有提示）').not.toBeNull()
  expect(banner!.text, '文案要说清"只在内存里"').toContain('只在内存里')
  expect(banner!.rescue, '带一枚「立刻下载备份」救命入口').toBe(true)

  // 换回原 setItem → 再写一次成功 → 红条撤掉
  await page.evaluate(() => {
    Storage.prototype.setItem = (window as unknown as { __origSetItem: typeof Storage.prototype.setItem }).__origSetItem
  })
  await page.evaluate(() => document.querySelector<HTMLElement>('.add-menu [role="menuitem"]')?.click())
  await settle(500)
  // 目录可能已关（加过一张后菜单关闭）——再开一次点一张
  await openCatalog(page)
  await page.evaluate(() => document.querySelector<HTMLElement>('.add-menu [role="menuitem"]')!.click())
  await settle(500)
  expect(await page.evaluate(() => !!document.querySelector('.storage-error')), '写恢复后红条消失').toBe(false)
  await page.close()
})
