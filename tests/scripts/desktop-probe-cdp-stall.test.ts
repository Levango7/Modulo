/**
 * 探针「CDP 连上了但 target 不响应」那一档的退出形状（`scripts/desktop-probe.mjs`）。
 *
 * 起因（2026-12-09，v0.8.16 本机真机验收）：`/json/list` 列得出 `url=""` 的 page target，
 * 但它 24 秒不导航、`puppeteer.connect().pages()` 返回 0、`Runtime.evaluate` 全 timeout ——
 * 旧探针把空串当成「外站 URL」，直接判成「二进制是 dev 版」并退出 1，后面 ~58 条断言一条没跑。
 * 这一组钉住新分流：dev 地址要心跳通过才算 dev；空 URL / 无响应 / 外站一律退 3（环境异常未判）。
 *
 * 用例真跑 CLI，但用两个注入缝（`PROBE_CDP_TARGETS_FORCE` / `PROBE_CDP_HEARTBEAT_FORCE`）
 * 把「本机 WebView2/CDP 现况」换成固定值：不起应用、不等 30 秒。每条在临时 cwd 里跑，
 * `evidence/` 与 `APPDATA` 都落在临时目录，不碰仓库台账和用户存档。
 */
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = join(REPO, 'scripts', 'desktop-probe.mjs')
const TIMEOUT = 30_000

type Heartbeat = 'ok' | 'timeout'
type Report = { verdict?: string; category?: string; passed?: number; total?: number; checks?: unknown[] }

type Run = {
  code: number
  out: string
  report: Report | null
  elapsed: number
}

const runProbe = (urls: string[], heartbeat: Heartbeat): Run => {
  const cwd = mkdtempSync(join(tmpdir(), 'modulo-probe-cdp-'))
  const at = Date.now()
  try {
    const r = spawnSync(process.execPath, [SCRIPT], {
      cwd,
      env: {
        ...process.env,
        APPDATA: cwd,
        // warnIfStale 要一个存在的路径；注入缝下不会真 spawn 它
        MODULO_EXE: join(REPO, 'package.json'),
        PROBE_PRECHECK_FORCE: JSON.stringify({ verdict: 'FREE', detail: '' }),
        PROBE_CDP_TARGETS_FORCE: JSON.stringify(
          urls.map((url, i) => ({ type: 'page', url, webSocketDebuggerUrl: `ws://127.0.0.1:1/page/${i}` })),
        ),
        PROBE_CDP_HEARTBEAT_FORCE: heartbeat,
      },
      encoding: 'utf8',
      timeout: TIMEOUT,
    })
    const reportPath = join(cwd, 'evidence', 'probe-report.json')
    let report: Report | null = null
    if (existsSync(reportPath)) {
      try {
        report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report
      } catch {
        report = null
      }
    }
    return { code: r.status ?? -1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, report, elapsed: Date.now() - at }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

/** 环境异常的共同判据：退 3 + 落 CDP_ENV 账 + 没有任何一条真跑的检查结果 */
const expectEnvironmentAbort = (r: Run, category: string) => {
  expect(r.code).toBe(3)
  expect(r.out).toContain('CDP-ENV')
  expect(r.out).toContain(category)
  // 关键反例：旧探针在这里报的是「二进制是 dev 版」+ 一条 FAIL（0/2 的错归因）
  expect(r.out).not.toContain('二进制是 dev 版')
  expect(r.out).not.toMatch(/^FAIL  /m)
  expect(r.report).toMatchObject({ verdict: 'CDP_ENV', category, passed: 0, total: 0, checks: [] })
  // 注入缝不该白等 30 秒
  expect(r.elapsed).toBeLessThan(20_000)
}

describe('探针 CDP：空 URL / 无响应 target 归环境异常，不误判 dev 版', () => {
  it('url="" + 心跳超时 → TARGET_STALL，退 3，不落 FAIL', () => {
    expectEnvironmentAbort(runProbe([''], 'timeout'), 'TARGET_STALL')
  }, TIMEOUT)

  it('http://localhost:5173/ + 心跳通 → 仍是 dev 版，退 1（能力不退化）', () => {
    const r = runProbe(['http://localhost:5173/'], 'ok')
    expect(r.code).toBe(1)
    expect(r.out).toContain('二进制是 dev 版')
    expect(r.out).toContain('FAIL  ')
  }, TIMEOUT)

  it('http://localhost:1430/ + 心跳通 → 同样判 dev 版，退 1', () => {
    const r = runProbe(['http://localhost:1430/'], 'ok')
    expect(r.code).toBe(1)
    expect(r.out).toContain('二进制是 dev 版')
  }, TIMEOUT)

  it('url="" + 心跳通 → EMPTY_URL，退 3（空 URL 心跳再通也不算 dev）', () => {
    expectEnvironmentAbort(runProbe([''], 'ok'), 'EMPTY_URL')
  }, TIMEOUT)

  it('http://example.com/ + 心跳通 → FOREIGN_TARGET，退 3', () => {
    expectEnvironmentAbort(runProbe(['http://example.com/'], 'ok'), 'FOREIGN_TARGET')
  }, TIMEOUT)
})
