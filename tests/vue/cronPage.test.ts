import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 定时真实页的源码守卫（2026-11-29）。
 *
 * 本仓**没有组件测试设施**（无 @vue/test-utils / jsdom，见 `vitest.config.ts` 的注释），
 * `.vue` 也不在覆盖率 include 清单里 ⇒ `.vue` 的边界只能靠「读源码」来钉。
 * 这份守卫把板上登记的判据落成可执行断言：
 * 1. 页面不得自带执行工具（计时器 / invoke / ai_chat / createCron / 网络通道）；
 * 2. 网页版形态：只有一句诚实说明，不摆任务列表；
 * 3. 侧栏不留第二份定时入口。
 *
 * 纪律（变异电池判据强度）：
 * - **先剥注释再断言**。CronPanel 的头注释里就写着 invoke / ai_chat / createCron
 *   三个词，直接做子串断言会被自己的说明注释误红。
 * - 剥注释时**保留字符串字面量**（模板里 `:title="..."` 这类不能被吃掉）。
 * - 每条禁令都配正向钉，防止判据退化成「文件空了也绿」。
 */

/**
 * 剥掉 HTML 注释与 JS 注释，**保留字符串字面量**。
 *
 * 为什么不用简单正则：`//` 会出现在字符串里（URL、路径），`/*` 会出现在正则里 ——
 * 直接正则替换会把代码吃掉。逐字符扫一遍最老实：字符串整体照抄，其余按状态机跳过注释。
 */
function stripComments(src: string): string {
  let out = ''
  let i = 0
  const n = src.length
  while (i < n) {
    const c = src[i] as string
    const d = i + 1 < n ? (src[i + 1] as string) : ''
    // HTML 注释
    if (c === '<' && src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4)
      i = end === -1 ? n : end + 3
      out += ' '
      continue
    }
    // 块注释
    if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2)
      i = end === -1 ? n : end + 2
      out += ' '
      continue
    }
    // 行注释
    if (c === '/' && d === '/') {
      const end = src.indexOf('\n', i)
      i = end === -1 ? n : end
      out += ' '
      continue
    }
    // 字符串字面量：整体照抄（里面的 // 与 /* 不是注释）
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      while (j < n) {
        if (src[j] === '\\') {
          j += 2
          continue
        }
        if (src[j] === c) {
          j += 1
          break
        }
        j += 1
      }
      out += src.slice(i, j)
      i = j
      continue
    }
    out += c
    i += 1
  }
  return out
}

const PANEL_RAW = readFileSync(resolve(__dirname, '../../src/vue/components/CronPanel.vue'), 'utf8')
const PAGE_RAW = readFileSync(resolve(__dirname, '../../src/vue/components/CronPage.vue'), 'utf8')
const RAIL_RAW = readFileSync(resolve(__dirname, '../../src/vue/components/SessionRail.vue'), 'utf8')
const CHAT_RAW = readFileSync(resolve(__dirname, '../../src/vue/components/ChatDock.vue'), 'utf8')
const APP_RAW = readFileSync(resolve(__dirname, '../../src/App.vue'), 'utf8')
const AILAB_RAW = readFileSync(resolve(__dirname, '../../src/vue/components/AiLabSection.vue'), 'utf8')
const OPENAI_RAW = readFileSync(resolve(__dirname, '../../src-tauri/src/ai/openai_compat.rs'), 'utf8')
const STORAGE_RAW = readFileSync(resolve(__dirname, '../../src-tauri/src/storage.rs'), 'utf8')
const PROTOCOL_RAW = readFileSync(resolve(__dirname, '../../src-tauri/src/ai/protocol.rs'), 'utf8')

const PANEL = stripComments(PANEL_RAW)
const PAGE = stripComments(PAGE_RAW)
const RAIL = stripComments(RAIL_RAW)
const CHAT = stripComments(CHAT_RAW)
const APP = stripComments(APP_RAW)
const AILAB = stripComments(AILAB_RAW)
const OPENAI = stripComments(OPENAI_RAW)
const STORAGE = stripComments(STORAGE_RAW)
const PROTOCOL = stripComments(PROTOCOL_RAW)

/**
 * 页面层**不许出现**的东西（执行面只在 App 的 `createCron` 单例里）。
 *
 * `fetch` / `WebSocket` / `XMLHttpRequest` / `@tauri-apps/api` 一并禁掉：
 * 页面要联网、要走 IPC，都得经执行面，界面层自己伸手就是越界。
 */
const FORBIDDEN = [
  'setInterval',
  'setTimeout',
  'invoke',
  'ai_chat',
  'createCron',
  'cron.tick',
  'cron.start',
  'cron.stop',
  'fetch',
  'WebSocket',
  'XMLHttpRequest',
  '@tauri-apps/api',
]

/** E2E 依赖的 DOM 钩子：少一个就是契约破口（E2E 会跟着红，这里先钉住） */
const PANEL_HOOKS = [
  'data-cron-add',
  'data-cron-time',
  'data-cron-prompt',
  'data-cron-provider',
  'data-cron-repeat',
  'data-cron-monthday',
  'data-cron-template',
  'data-cron-template-monthly',
  'data-cron-submit',
  'data-cron-cancel',
  'data-cron-task',
  'data-cron-status',
  'data-cron-toggle',
  'data-cron-run-meta',
  'data-cron-run-open',
  'data-cron-run-preview',
  'data-cron-run-error',
]

describe('stripComments（守卫自身可信）', () => {
  it('去掉 HTML 注释与 JS 注释，保留字符串里的 // 与 /*', () => {
    const src = `<!-- html 注记 -->\nconst url = 'http://a/b' /* 块注记 */\n// 行注记\nconst re = "/* 字符串里的 */"`
    const out = stripComments(src)
    expect(out, 'HTML 注记被剥掉').not.toContain('html 注记')
    expect(out, '块注记被剥掉').not.toContain('块注记')
    expect(out, '行注记被剥掉').not.toContain('行注记')
    expect(out, '字符串里的 // 不能被当成注释').toContain("'http://a/b'")
    expect(out, '字符串里的 /* 不能被当成注释').toContain('"/* 字符串里的 */"')
  })

  it('剥注释不会把文件吃掉（比例 sanity check，防止扫描器失灵后判据假绿）', () => {
    expect(PANEL.length, 'CronPanel 剥完仍是大头').toBeGreaterThan(PANEL_RAW.length * 0.5)
    expect(PAGE.length, 'CronPage 剥完仍是大头').toBeGreaterThan(PAGE_RAW.length * 0.5)
    expect(RAIL.length, 'SessionRail 剥完仍是大头').toBeGreaterThan(RAIL_RAW.length * 0.5)
  })
})

describe('定时页不持执行工具（协调层与 UI 层不得持执行工具）', () => {
  it.each(FORBIDDEN)('CronPanel 不出现 %s', (token) => {
    expect(PANEL, `CronPanel.vue 不得出现 ${token}：执行面只在 App 的 createCron 单例里`).not.toContain(token)
  })

  it.each(FORBIDDEN)('CronPage 不出现 %s', (token) => {
    expect(PAGE, `CronPage.vue 不得出现 ${token}：薄壳页只做展示`).not.toContain(token)
  })

  it('CronPanel 的状态来自注入，且带 null 兜底（宿主没 provide 时不白屏）', () => {
    expect(PANEL, 'cron 状态必须是注入来的，不是自己造的').toMatch(/inject<[^>]*>\(\s*'cron',\s*null\s*\)/)
  })

  it('注入缺失时如实说不能写：不摆一套点了没反应的表单', () => {
    const branchAt = PANEL.indexOf('v-else-if="!cron"')
    expect(branchAt, '模板要有「没接上定时状态」这一支').toBeGreaterThan(-1)
    expect(PANEL, '缺注入时给一句人话（不是静默丢弃）').toContain('data-cron-unlinked')
    expect(PANEL.indexOf('<template v-else>'), '有注入才渲染桌面正文').toBeGreaterThan(branchAt)
  })

  it('面板只拿窄口 CronViewApi：执行工具（tick / start / stop）不进 UI 层类型', () => {
    expect(PANEL, '注入类型要收窄成 CronViewApi').toContain('CronViewApi')
    expect(PANEL, '不再直接引整只 CronApi').not.toContain('CronApi')
  })

  it('CronPanel 的平台闸门还在（网页版整块不渲染，只留一句诚实说明）', () => {
    expect(PANEL).toContain('isDesktop')
    expect(PANEL).toContain('data-cron-web-note')
  })

  it('看全文的顺序：先派发 view.chat，再等一帧，最后 load 会话（三步缺一不可）', () => {
    const dispatchAt = PANEL.indexOf("dispatch('view.chat')")
    const tickAt = PANEL.indexOf('await nextTick()')
    const loadAt = PANEL.indexOf('sessions.load(convId)')
    expect(dispatchAt, '得先派发 view.chat').toBeGreaterThan(-1)
    expect(tickAt, '切页后要等一帧让对话坞挂载（watch 没有 immediate）').toBeGreaterThan(-1)
    expect(loadAt, '得再 load 会话').toBeGreaterThan(-1)
    expect(dispatchAt, 'view.chat 必须在 nextTick 之前').toBeLessThan(tickAt)
    expect(tickAt, 'nextTick 必须排在 sessions.load 之前（坞挂载了 watcher 才注册）').toBeLessThan(loadAt)
  })

  it('「看全文」依赖不在就不摆（点了没反应的按钮等于假能力）', () => {
    expect(PANEL, '按钮要同时要求 convId / bus / sessions').toMatch(
      /lastOf\(t\)!\.convId\s*&&\s*bus\s*&&\s*sessions/,
    )
  })

  it('运行记录里文本与错误各判各的：失败前生成的部分不能把失败原因挡住', () => {
    expect(PANEL, '结果正文按自己有没有渲染').toMatch(/v-if="lastOf\(t\)!\.text"/)
    expect(PANEL, '错误必须用 v-if 独立渲染（用 v-else 会被 text 挡住）').toMatch(
      /v-if="lastOf\(t\)!\.error"/,
    )
  })

  it('会话层的错误在对话坞上看得见（读会话失败时不至于静默）', () => {
    expect(CHAT, 'ChatDock 要把 sessions.error 渲染出来').toMatch(
      /v-if="sessions\.error\.value"[\s\S]{0,80}data-chat-load-error/,
    )
  })

  it('E2E 依赖的 DOM 钩子齐全', () => {
    for (const hook of PANEL_HOOKS) {
      expect(PANEL, `CronPanel 缺钩子 ${hook}`).toContain(hook)
    }
  })

  it('模型服务清单可刷新（不是读一次永久缓存的 computed）—— 硬化批 2', () => {
    // fileStorage.get 不是响应式：computed 没依赖 ⇒ 设置里新加的 provider 这页永远看不见
    expect(PANEL, 'providers 必须是可刷新的 ref').toMatch(/const providers = ref<.+?>\(\s*\[\]\s*\)/)
    expect(PANEL, '刷新函数真的读 storage 镜像').toMatch(
      /function refreshProviders\(\): void \{\s*providers\.value = storage \? parseAiDoc\(storage\.get\(AI_DOC_KEY\)\) : \[\]/,
    )
    // 定义 1 处 + 打开表单 / 提交 / 设置版本 watch 3 处（mount 用 `onMounted(refreshProviders)` 不带括号）
    expect(PANEL.match(/refreshProviders\(\)/g) ?? [], '要定义 + 三处调用').toHaveLength(4)
    expect(PANEL, 'mount 时要刷一次').toContain('onMounted(refreshProviders)')
    expect(PANEL, '设置 overlay 关闭后要能刷新（watch 共享版本号）').toContain("'aiSettingsVersion'")
  })

  it('没有模型服务时不摆「建了也跑不了」的按钮；任务行标出服务已删除 —— 硬化批 2', () => {
    expect(PANEL, '无 provider / 未选中时建任务按钮禁用').toMatch(
      /:disabled="!cronPrompt\.trim\(\) \|\| !cronProvider \|\| !providers\.length"/,
    )
    expect(PANEL, '任务行要能看出「指定的服务已删除」').toContain('data-cron-provider-missing')
  })

  it('设置是 overlay：改完 provider 回定时页，版本号把清单刷新的链路齐全 —— 硬化批 2', () => {
    expect(APP, 'App 要 provide 共享版本号').toContain("provide('aiSettingsVersion'")
    expect(APP).toMatch(/const aiSettingsVersion = ref\(0\)/)
    expect(AILAB, 'AI 配置写入后自增版本号').toMatch(/settingsVersion\.value\+\+/)
    expect(AILAB).toContain("inject<{ value: number } | null>('aiSettingsVersion', null)")
    expect(PANEL, '定时页 watch 版本号后刷新').toMatch(/watch\(\s*\(\) => settingsVersion\?\.value/)
  })
})

describe('cron 执行链的 Rust 文案守卫（硬化批 3）', () => {
  it('Rust 源头不再把路径 / reqwest 原文拼进 cron 链（还原成 {e}/path.display() 会红）', () => {
    // storage：读失败只报文档名 + IO 原因
    expect(STORAGE, 'read_doc_raw 不得再拼绝对路径').not.toContain('path.display()')
    expect(STORAGE).toContain('读 {name} 失败')
    // openai：四个固定文案常量在调用点
    for (const used of [
      'BASE_NOT_ALLOWED.to_string()',
      'HTTP_CLIENT_FAILED.to_string()',
      'CONNECT_FAILED',
      'READ_STREAM_FAILED.to_string()',
    ]) {
      expect(OPENAI, `调用点要用固定文案 ${used}`).toContain(used)
    }
    expect(OPENAI, '不得再拼 {e} 到这三种错误里').not.toMatch(
      /format!\("(?:创建 HTTP 客户端失败|连接模型服务失败|读模型响应失败)[^"]*\{e\}/,
    )
    // protocol：常量必须存在（文案本身由 Rust 单测钉）
    for (const name of ['BASE_NOT_ALLOWED', 'HTTP_CLIENT_FAILED', 'CONNECT_FAILED', 'READ_STREAM_FAILED']) {
      expect(PROTOCOL, `protocol 缺常量 ${name}`).toContain(`pub(crate) const ${name}`)
    }
  })
})

describe('CronPage 是薄壳页（标题 + 边界文案 + 面板）', () => {
  it('挂 CronPanel，带页面与边界两个钩子', () => {
    expect(PAGE).toContain('<CronPanel />')
    expect(PAGE).toContain('data-cron-page')
    expect(PAGE).toContain('data-cron-bounds')
  })

  it('三条产品边界文案上页（花钱 / 不自动写版面 / 重复规则怎么算）', () => {
    expect(PAGE, '花钱这件事要说在明面上').toContain('可能花钱')
    expect(PAGE, '结果不自动写进版面要说在明面上').toContain('不自动写进版面')
    expect(PAGE, '重复规则怎么算要说在明面上').toContain('重复规则')
  })

  it('网页版副标题不承诺「到点自动跑」（网页版到点不会跑）', () => {
    expect(PAGE).not.toContain('到点自动跑')
  })
})

describe('侧栏不留第二份定时入口', () => {
  it('SessionRail 上没有 cron 的 DOM 钩子（定时只有一个宿主：定时页）', () => {
    expect(RAIL, '会话栏不该再有 data-cron-* 钩子').not.toContain('data-cron')
  })

  it('SessionRail 不再注入、也不再驱动 cron 状态', () => {
    expect(RAIL, '会话栏不该再注入 CronApi').not.toContain('CronApi')
    expect(RAIL, '会话栏不该自己造/驱动 cron').not.toMatch(/createCron|cron\.(add|remove|toggle|tick|start|stop)\(/)
  })
})
