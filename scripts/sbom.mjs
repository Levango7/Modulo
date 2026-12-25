/**
 * P2-6（2026-12-22）：生成 CycloneDX 1.5 SBOM（npm + cargo 两个锁文件）。
 *
 * - 输入：根 `package-lock.json`（含 workspace 的 `packages/engine`）与 `src-tauri/Cargo.lock`。
 * - 输出：`sbom/modulo.cdx.json`（入库可复现；CI 也作为 artifact 上传）。
 * - 不联网、不安装任何东西、不改锁文件；组件按 (ecosystem, name, version) 排序。
 * - 只列锁定版本（lockfile 为准），依赖关系边不展开（够审计「用了哪些组件 / 什么版本」）。
 *
 * 用法：`npm run sbom` 或 `node scripts/sbom.mjs`。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

/** @type {{name: string, version: string, ecosystem: 'npm' | 'cargo', scope?: string}[]} */
const components = []

// ── npm（package-lock v3：packages 是 path → 元数据）──────────────────────────
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
const engineName = (() => {
  try {
    return JSON.parse(readFileSync(join(root, 'packages', 'engine', 'package.json'), 'utf8')).name
  } catch {
    return '@levango7/engine'
  }
})()
for (const [path, meta] of Object.entries(lock.packages ?? {})) {
  if (!meta || typeof meta !== 'object' || !meta.version || meta.link) continue
  if (path === '') continue
  let name
  if (path === 'packages/engine') name = meta.name ?? engineName
  else if (path.startsWith('node_modules/')) name = meta.name ?? path.slice('node_modules/'.length)
  else continue
  components.push({ name, version: String(meta.version), ecosystem: 'npm' })
}

// ── cargo（Cargo.lock v3/v4：[[package]] 段；跳过没有 source 的根包）────────────
const cargoLock = readFileSync(join(root, 'src-tauri', 'Cargo.lock'), 'utf8')
for (const block of cargoLock.split('[[package]]').slice(1)) {
  const name = /^name = "(.+)"$/m.exec(block)?.[1]
  const version = /^version = "(.+)"$/m.exec(block)?.[1]
  const hasSource = /^source = "/m.test(block)
  if (!name || !version || !hasSource) continue
  components.push({ name, version, ecosystem: 'cargo' })
}

const purlOf = (c) => {
  if (c.ecosystem === 'cargo') return `pkg:cargo/${c.name}@${c.version}`
  // npm 作用域：pkg:npm/%40scope/name@version（scope 的 @ 编码，斜杠保留成 namespace 分隔）
  const n = c.name.startsWith('@') ? c.name.replaceAll('@', '%40') : c.name
  return `pkg:npm/${n}@${c.version}`
}

components.sort((a, b) => purlOf(a).localeCompare(purlOf(b)))
const uniq = new Map(components.map((c) => [purlOf(c), c]))

const bomSeed = JSON.stringify([...uniq.keys()])
const hash = createHash('sha256').update(bomSeed).digest('hex')
const serial = `urn:uuid:${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`

const bom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  serialNumber: serial,
  version: 1,
  metadata: {
    timestamp: new Date().toISOString(),
    tools: [{ vendor: 'Modulo', name: 'scripts/sbom.mjs', version: '1' }],
    component: { type: 'application', name: pkg.name ?? 'modulo', version: pkg.version ?? '0.0.0' },
  },
  components: [...uniq.values()].map((c) => ({
    type: 'library',
    name: c.name,
    version: c.version,
    purl: purlOf(c),
  })),
}

mkdirSync(join(root, 'sbom'), { recursive: true })
const out = join('sbom', 'modulo.cdx.json')
writeFileSync(join(root, out), JSON.stringify(bom, null, 2) + '\n', 'utf8')
console.log(`[sbom] 已写 ${out} · ${bom.components.length} 个组件（npm ${components.filter((c) => c.ecosystem === 'npm').length} / cargo ${components.filter((c) => c.ecosystem === 'cargo').length}）`)
