/**
 * 设置页 MCP 配置面的真浏览器 E2E（组件层 E2E 第一批 · 五条）。
 *
 * 补的是哪一格：`settings-mcp.spec.ts` 证的是**执行半**（本会话允许 / 列工具 / 确认态联动），
 * `mcp.test.ts` + `useMcp.test.ts` 证的是**纯判定与 composable**。两边之间那段
 * 「人在表单里填三格 → 界面报错或落盘 → 刷新还在不在」此前只有单测口径，没有真浏览器口径 ——
 * 本文件补的就是这段，且刻意**不碰** mcp_confirm / mcp_list_tools / mcp_call（执行半已有 spec）。
 *
 * 形态：MCP 卡片在设置的「实验室」组，`settingsNav.ts` 把它标成 `desktopOnly`，纯网页构建里
 * 根本不渲染 ⇒ 必须注 `tauri-stub.js` 让 `isDesktop` 成立。桩把「盘」放在
 * `localStorage['modulo.__stubdoc.<name>']`，配置文档的名字是 `modulo.mcp.v1`；
 * 所有 IPC（含 read_doc / write_doc）都记在 `window.__STUB_CALLS__`，所以「一个 IPC 都没发」
 * 和「确实写穿了」都能被真断言，而不是只看界面画了什么。
 *
 * 选择器真相源：`src/vue/components/McpSection.vue`；字段闸门口径：`src/vue/mcpCore.ts`；
 * 盘上清洗与 8 条上限：`src/vue/mcpDoc.ts`。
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

/** 只上一张待办卡：版面非空（不进首启向导），又不引入与 MCP 无关的卡片噪声 */
const DOC = {
  schemaVersion: 1,
  cols: 12,
  items: [{ id: 'todo', variant: 'list', x: 0, y: 0, w: 4, h: 3 }],
}

/** 空配置但总开关开着：新增用例从「用户已经有准备」的起点出发，不被灰度开关挡住 */
const EMPTY = JSON.stringify({ version: 1, gate: true, servers: [] })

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

/**
 * 开一页：注桩（桌面形态）+ 种版面 + 种 MCP 文档，然后停在「设置 → 实验室 → MCP 服务」。
 * 等顶栏那枚设置按钮出现再切视图：冷启第一页 `enterWorkbench` 会与 Vue 挂载抢跑。
 */
async function open(errs: string[], mcpJson: string = EMPTY): Promise<Page> {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  page.on('pageerror', (e: unknown) => errs.push(String((e as Error).message).slice(0, 160)))
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
  await page.evaluateOnNewDocument(
    (src: string, docJson: string, mcpDoc: string) => {
      new Function(src)()
      localStorage.setItem('modulo.layout.v1', docJson)
      // evaluateOnNewDocument 在**每次**导航（含 reload）都会跑：无哨兵地种盘会把用例中途
      // 写穿的结果在 reload 那一瞬改回种子，于是「reload 后还在」永远测出来是假的。
      if (localStorage.getItem('__E2E_MCP_SEEDED__') !== '1') {
        localStorage.setItem('modulo.__stubdoc.modulo.mcp.v1', mcpDoc)
        localStorage.setItem('__E2E_MCP_SEEDED__', '1')
      }
    },
    STUB_SOURCE,
    JSON.stringify(DOC),
    mcpJson,
  )
  await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 })
  await page.waitForSelector('button.wide[title="外观设置"]', { timeout: 30000 })
  await enterWorkbench(page)
  await openPanel(page)
  return page
}

/** reload 之后视图回到内存默认态，重新走一遍工作台 → 设置 → 实验室 */
async function openPanel(page: Page): Promise<void> {
  await clickEl(page, 'button.wide[title="外观设置"]')
  await page.waitForSelector('.panel .nav-item[data-group="lab"]', { timeout: 10000 })
  await clickEl(page, '.panel .nav-item[data-group="lab"]')
  await page.waitForSelector('[data-mcp-section]', { timeout: 10000 })
}

/** 设置面板内部自己滚动，鼠标坐标点容易被滚出视口的部分接走 —— 一律 el.click() */
const clickEl = (page: Page, sel: string): Promise<void> =>
  page.evaluate((s: string) => {
    const el = document.querySelector<HTMLElement>(s)
    if (!el) throw new Error(`页面上找不到 ${s}`)
    el.click()
  }, sel)

/** 走原生 setter + input 事件：v-model 听 input，且能塞进 \n / \0 / U+2028 这些正常打不出的值 */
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

/**
 * 控制符专用：HTML input 的 API value sanitization 会把 \r / \n 从 .value 里抹掉，
 * 普通 setter 塞不进去。这里只覆盖**实例**上的 value 读口，让 v-model 的 input 处理
 * 读到原始串 —— 表单、闸门、错误文案、落盘判定走的仍全是产品代码。
 */
const setRawValue = (page: Page, sel: string, value: string): Promise<void> =>
  page.evaluate(
    (s: string, v: string) => {
      const el = document.querySelector<HTMLInputElement>(s)
      if (!el) throw new Error(`找不到输入框 ${s}`)
      Object.defineProperty(el, 'value', { configurable: true, get: () => v, set: () => {} })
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

const rowCount = (page: Page): Promise<number> =>
  page.evaluate(() => document.querySelectorAll('[data-mcp-section] li[data-mcp]').length)

const names = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-mcp-name]')].map((el) => (el.textContent ?? '').trim()),
  )

interface WireCall {
  cmd: string
  args: Record<string, unknown>
}
const calls = (page: Page): Promise<WireCall[]> =>
  page.evaluate(
    () =>
      (window as unknown as { __STUB_CALLS__?: WireCall[] }).__STUB_CALLS__ ?? [],
  )

/** 只看这份配置文档的 write_doc：启动时版面/同步/备份各自会写别的键，与 MCP 无关。
 *  F-38 起桌面端走 `mcp_config_*` 命令，配置文档不该再经通用 `write_doc` 落盘。 */
const mcpWrites = async (page: Page): Promise<WireCall[]> =>
  (await calls(page)).filter((c) => c.cmd === 'write_doc' && c.args.name === 'modulo.mcp.v1')

/** F-38：MCP 配置域 Rust 命令调用记录 */
const mcpConfigCalls = async (page: Page): Promise<WireCall[]> =>
  (await calls(page)).filter((c) => c.cmd.startsWith('mcp_config_'))

interface Doc {
  version: number
  gate: boolean
  servers: {
    id: string
    name: string
    command: string
    args: string[]
    enabled: boolean
    env?: Record<string, string>
  }[]
}
const saved = async (page: Page): Promise<Doc> =>
  JSON.parse(
    (await page.evaluate(() => localStorage.getItem('modulo.__stubdoc.modulo.mcp.v1'))) ?? 'null',
  ) as Doc

describe.skipIf(skip)('设置页 MCP 配置面（真浏览器 · 五条）', () => {
  it('新增服务：带空格的参数往返不被拆，落盘后 reload 仍在', async () => {
    const errs: string[] = []
    const page = await open(errs)

    expect(await has(page, '[data-mcp-empty]'), '空配置要有空态提示').toBe(true)
    await clickEl(page, '[data-mcp-add]')
    await page.waitForSelector('[data-mcp-form]', { timeout: 10000 })
    await setValue(page, '[data-mcp-form-name]', 'files')
    await setValue(page, '[data-mcp-form-command]', 'npx')
    // splitArgs 只认双引号包住的空格；早先用 args.join(' ') 的写法会把这一格静默拆成两段（B1）
    await setValue(page, '[data-mcp-form-args]', '-y "--root C:\\My Docs" extra')
    await setValue(page, '[data-mcp-form-env]', 'MODE=fast\nAPI_BASE=http://127.0.0.1:8080')

    await clickEl(page, '[data-mcp-save]')
    await page.waitForSelector('[data-mcp="s1"]', { timeout: 10000 })
    expect(await text(page, '[data-mcp="s1"] [data-mcp-name]')).toBe('files')
    expect(await text(page, '[data-mcp="s1"] [data-mcp-command]')).toBe('npx -y "--root C:\\My Docs" extra')
    expect(await has(page, '[data-mcp-form]'), '保存成功表单要收起').toBe(false)

    // F-38：配置命令经 IPC 异步返回，等命令出现而不是点完立刻读
    await page.waitForFunction(
      () =>
        (window as unknown as { __STUB_CALLS__?: { cmd: string }[] })
          .__STUB_CALLS__?.some((c) => c.cmd === 'mcp_config_add') === true,
      { timeout: 10000 },
    )
    expect(
      (await mcpWrites(page)).length,
      '配置文档必须走 mcp_config_add，不再经通用 write_doc',
    ).toBe(0)
    const doc = await saved(page)
    expect(doc.gate).toBe(true)
    expect(doc.servers).toHaveLength(1)
    expect(doc.servers[0]).toMatchObject({ id: 's1', name: 'files', command: 'npx', enabled: true })
    expect(doc.servers[0].args, '带空格那一格必须是 argv 数组里的一项，不是两项').toEqual([
      '-y',
      '--root C:\\My Docs',
      'extra',
    ])
    expect(doc.servers[0].env, 'F-40：显式 env 原样落盘').toEqual({
      MODE: 'fast',
      API_BASE: 'http://127.0.0.1:8080',
    })
    expect(await text(page, '[data-mcp="s1"] [data-mcp-env-count]')).toContain('2 个环境变量')

    await page.reload({ waitUntil: 'networkidle2' })
    await enterWorkbench(page)
    await openPanel(page)
    await page.waitForSelector('[data-mcp="s1"]', { timeout: 10000 })
    expect(await text(page, '[data-mcp="s1"] [data-mcp-name]')).toBe('files')
    expect(await text(page, '[data-mcp="s1"] [data-mcp-command]')).toBe('npx -y "--root C:\\My Docs" extra')
    expect(await text(page, '[data-mcp="s1"] [data-mcp-env-count]')).toContain('2 个环境变量')
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('字段校验：控制符/行分隔符逐格拒收，原地红字、表单不收、一个 write_doc 都不发', async () => {
    const errs: string[] = []
    const page = await open(errs)
    const before = (await mcpWrites(page)).length
    const beforeCalls = (await mcpConfigCalls(page)).length

    const bads: { label: string; field: 'name' | 'command' | 'args' | 'env'; value: string; want: string }[] = [
      { label: '名字含 LF', field: 'name', value: '名\n字', want: '名字里不能有换行或 NUL' },
      { label: '命令含 CR', field: 'command', value: 'np\rx', want: '命令里不能有换行或 NUL' },
      { label: '参数含 NUL', field: 'args', value: 'bad\0arg', want: '第 1 个参数里有换行或 NUL' },
      { label: '名字含 U+2028', field: 'name', value: '名\u2028字', want: '名字里不能有换行或 NUL' },
      { label: '命令含 U+2029', field: 'command', value: 'np\u2029x', want: '命令里不能有换行或 NUL' },
      { label: '参数含 U+2028', field: 'args', value: 'bad\u2028arg', want: '第 1 个参数里有换行或 NUL' },
      { label: 'env 缺等号', field: 'env', value: 'MODE', want: '第 1 行：环境变量要写成 KEY=VALUE' },
      {
        label: 'env 禁 NODE_OPTIONS',
        field: 'env',
        value: 'NODE_OPTIONS=--require x',
        want: '第 1 行：NODE_OPTIONS 不放行（会向子进程注入代码）',
      },
      { label: 'env 重复', field: 'env', value: 'A=1\na=2', want: '第 2 行：环境变量 a 重复' },
      { label: 'env 含 NUL', field: 'env', value: 'A=a\0b', want: '第 1 行：环境变量 A 的值不能包含 NUL' },
    ]
    for (const b of bads) {
      // 每次先取消再重开：取消会清掉 error，避免上一轮的旧红字让下一轮的 wait 假绿
      if (await has(page, '[data-mcp-form]')) {
        await clickEl(page, '[data-mcp-cancel]')
        await page.waitForFunction(() => !document.querySelector('[data-mcp-form]'), { timeout: 10000 })
      }
      await clickEl(page, '[data-mcp-add]')
      await page.waitForSelector('[data-mcp-form]', { timeout: 10000 })
      await setRawValue(page, '[data-mcp-form-name]', b.field === 'name' ? b.value : 'files')
      await setRawValue(page, '[data-mcp-form-command]', b.field === 'command' ? b.value : 'npx')
      await setRawValue(page, '[data-mcp-form-args]', b.field === 'args' ? b.value : '-y server')
      await setRawValue(page, '[data-mcp-form-env]', b.field === 'env' ? b.value : 'MODE=fast')

      await clickEl(page, '[data-mcp-save]')
      await page.waitForFunction(
        (want: string) => (document.querySelector('[data-mcp-form-error]')?.textContent ?? '').includes(want),
        { timeout: 10000 },
        b.want,
      )
      expect(await has(page, '[data-mcp-form]'), `${b.label}：拒收后表单仍展开`).toBe(true)
      expect(await rowCount(page), `${b.label}：不该冒出一条服务`).toBe(0)
    }

    expect((await mcpWrites(page)).length, '所有非法输入一次盘都不该写').toBe(before)
    expect(
      (await mcpConfigCalls(page)).length,
      '每次保存都要真的走到 Rust 配置命令（拒收由 Rust 判定）',
    ).toBe(beforeCalls + bads.length)
    expect((await saved(page)).servers).toEqual([])
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('两步删除：第一下只是变「确认删除」，真删只动那一条，另一条逐字不变', async () => {
    const errs: string[] = []
    const second = { id: 's2', name: 'second', command: 'node', args: ['b', 'c'], enabled: true }
    const seed = JSON.stringify({
      version: 1,
      gate: true,
      servers: [
        { id: 's1', name: 'first', command: 'npx', args: ['a'], enabled: true },
        second,
      ],
    })
    const page = await open(errs, seed)
    await page.waitForSelector('[data-mcp="s2"]', { timeout: 10000 })
    const secondName = await text(page, '[data-mcp="s2"] [data-mcp-name]')
    const secondCmd = await text(page, '[data-mcp="s2"] [data-mcp-command]')

    await clickEl(page, '[data-mcp="s1"] [data-mcp-delete]')
    expect(await text(page, '[data-mcp="s1"] [data-mcp-delete]')).toContain('确认删除')
    expect(await rowCount(page), '第一下绝不删').toBe(2)

    // confirmDelete 是单值：点另一条会把第一条的待确认状态撤掉，避免跨操作误删
    await clickEl(page, '[data-mcp="s2"] [data-mcp-delete]')
    expect(await text(page, '[data-mcp="s2"] [data-mcp-delete]')).toContain('确认删除')
    expect(await text(page, '[data-mcp="s1"] [data-mcp-delete]')).toBe('删除')
    expect(await rowCount(page)).toBe(2)

    // 上一步把确认闸门转给了 s2，所以 s1 又回到「未确认」；要点两下才是真删
    await clickEl(page, '[data-mcp="s1"] [data-mcp-delete]')
    await clickEl(page, '[data-mcp="s1"] [data-mcp-delete]')
    await page.waitForFunction(() => !document.querySelector('[data-mcp="s1"]'), { timeout: 10000 })
    expect(await rowCount(page)).toBe(1)
    expect(await text(page, '[data-mcp="s2"] [data-mcp-name]')).toBe(secondName)
    expect(await text(page, '[data-mcp="s2"] [data-mcp-command]')).toBe(secondCmd)
    expect(await text(page, '[data-mcp="s2"] [data-mcp-delete]')).toBe('删除')

    const doc = await saved(page)
    expect(doc.servers).toHaveLength(1)
    expect(doc.servers[0]).toEqual(second)
    expect((await mcpConfigCalls(page)).some((c) => c.cmd === 'mcp_config_remove'), '真删走配置命令').toBe(true)
    expect((await mcpWrites(page)).length, '不再经通用 write_doc 落配置文档').toBe(0)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('总开关 + 单服务启停：关掉仍看得见配置，启停改状态，reload 后两者都还在', async () => {
    const errs: string[] = []
    const seed = JSON.stringify({
      version: 1,
      gate: true,
      servers: [{ id: 's1', name: 'files', command: 'npx', args: ['a'], enabled: true }],
    })
    const page = await open(errs, seed)

    expect(await attr(page, '[data-mcp-gate]', 'aria-checked')).toBe('true')
    expect(await text(page, '[data-mcp-gate]')).toContain('已开启')
    expect(await has(page, '[data-mcp-gate-off-note]')).toBe(false)

    await clickEl(page, '[data-mcp-gate]')
    await page.waitForSelector('[data-mcp-gate-off-note]', { timeout: 10000 })
    expect(await attr(page, '[data-mcp-gate]', 'aria-checked')).toBe('false')
    expect(await has(page, '[data-mcp="s1"]'), '关掉只是不执行，配置不许藏').toBe(true)

    await clickEl(page, '[data-mcp="s1"] [data-mcp-toggle]')
    await page.waitForFunction(
      () => document.querySelector('[data-mcp="s1"] [data-mcp-state]')?.getAttribute('data-mcp-state') === 'off',
      { timeout: 10000 },
    )
    expect(await text(page, '[data-mcp="s1"] [data-mcp-state]')).toBe('已关闭')
    const doc = await saved(page)
    expect(doc.gate).toBe(false)
    expect(doc.servers[0].enabled).toBe(false)

    await page.reload({ waitUntil: 'networkidle2' })
    await enterWorkbench(page)
    await openPanel(page)
    await page.waitForSelector('[data-mcp="s1"]', { timeout: 10000 })
    expect(await attr(page, '[data-mcp-gate]', 'aria-checked')).toBe('false')
    expect(await has(page, '[data-mcp-gate-off-note]')).toBe(true)
    expect(await attr(page, '[data-mcp="s1"] [data-mcp-state]', 'data-mcp-state')).toBe('off')

    // 反向再拨一次：两处都要能恢复，不能只有「关」那条路径落盘
    await clickEl(page, '[data-mcp-gate]')
    await page.waitForFunction(() => !document.querySelector('[data-mcp-gate-off-note]'), { timeout: 10000 })
    await clickEl(page, '[data-mcp="s1"] [data-mcp-toggle]')
    await page.waitForFunction(
      () => document.querySelector('[data-mcp="s1"] [data-mcp-state]')?.getAttribute('data-mcp-state') === 'on',
      { timeout: 10000 },
    )
    const back = await saved(page)
    expect(back.gate).toBe(true)
    expect(back.servers[0].enabled).toBe(true)
    const cmds = (await mcpConfigCalls(page)).map((c) => c.cmd)
    expect(cmds.filter((c) => c === 'mcp_config_gate').length).toBeGreaterThanOrEqual(1)
    expect(cmds.filter((c) => c === 'mcp_config_toggle').length).toBeGreaterThanOrEqual(1)
    expect((await mcpWrites(page)).length, '不再经通用 write_doc 落配置文档').toBe(0)
    expect(errs, `页面不该有报错：${errs.join(' | ')}`).toEqual([])
  })

  it('脏文档：坏条目逐条丢弃、坏 id 重新分配、缺 enabled 按 false，数量截到 MCP_MAX=8', async () => {
    const errs: string[] = []
    /** 合法行工厂；over 用来定点制造某一种脏法 */
    const row = (n: number | string, over: Record<string, unknown> = {}) => ({
      id: typeof n === 'number' ? `s${n}` : n,
      name: `keep-${n}`,
      command: 'npx',
      args: ['a'],
      enabled: true,
      ...over,
    })
    // 上限先核实：src/vue/mcpCore.ts MCP_MAX = 8；mcpDoc.ts 的 parseServers 只保留**前 8 条合法**行
    // （坏行不占名额，超出的合法行被截掉）。顺序刻意把坏行夹在中间，钉「逐条清洗」而不是整份作废。
    const dirty = JSON.stringify({
      version: 1,
      gate: true,
      servers: [
        row(1),
        row(99, { id: 'bad-id' }), // id 形状不合法 ⇒ 保留条目、重分配为 s2
        { id: 's3', name: 'keep-no-enabled', command: 'npx', args: ['a'] }, // 缺 enabled ⇒ false
        row(4, { name: 'DROP-control\nname' }), // 控制符 ⇒ 整条丢
        row(5, { command: 'npx\u2028DROP' }), // 行分隔符 ⇒ 整条丢
        row(6, { args: ['DROP\0arg'] }), // NUL ⇒ 整条丢
        null, // 非对象 ⇒ 整条丢
        { id: 's7', name: 'DROP-missing-command', args: [] }, // 缺字段 ⇒ 整条丢
        row(8), row(9), row(10), row(11), row(12), row(13), row(14), row(15), row(16), row(17),
      ],
    })
    const page = await open(errs, dirty)
    await page.waitForSelector('[data-mcp="s1"]', { timeout: 10000 })

    expect(await rowCount(page), 'MCP_MAX = 8').toBe(8)
    const got = await names(page)
    expect(got).toHaveLength(8)
    expect(got).toContain('keep-1')
    expect(got).toContain('keep-99') // 坏 id 那条的显示名还在（id 被改成 s2）
    expect(got).toContain('keep-no-enabled')
    expect(got).not.toContain('keep-13') // 第 9 条合法行开始被上限截掉
    expect(got.some((n) => n.startsWith('DROP')), '坏行一条都不该出现').toBe(false)

    // data-mcp-name 是裸属性（getAttribute 返回空串），判据只能用元素与文本，不能拿属性值
    expect(await has(page, '[data-mcp="s2"] [data-mcp-name]'), '坏 id 那条的条目被重分配后仍在').toBe(true)
    expect(await text(page, '[data-mcp="s2"] [data-mcp-name]')).toBe('keep-99')
    expect(await text(page, '[data-mcp="s3"] [data-mcp-name]')).toBe('keep-no-enabled')
    expect(await attr(page, '[data-mcp="s3"] [data-mcp-state]', 'data-mcp-state')).toBe('off')
    expect(errs, `脏文档不该把界面弄崩：${errs.join(' | ')}`).toEqual([])
  })
})
