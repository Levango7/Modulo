/**
 * `useMcp` 的胶水层单测（backlog ①「composable 层补测」第三十三笔）。
 *
 * 判定层（`mcp.ts` / `mcpCore.ts` / `mcpDoc.ts`）已有独立测试，这里**不重复测判定** ——
 * 只钉「必须活在 composable 里」的那几条：
 * ① 总开关与服务器列表是**同一份文档、同一个键**：拨完 gate 再做增删改不会把 gate 写丢；
 * ② 构造时只读档一次（种子必须在 `createMcp` 之前写进去），坏档不抛；
 * ③ add / update 失败把判定层的文案**原样**回传，且一次空写都不做；
 * ④ remove / toggle 无条件 save —— 连「设成同一个值」也写盘（按源码实际行为断言，不猜）。
 *
 * 夹具照 `useCron.test.ts` 前 60 行：`memoryStorage()` 给内存实现；这里多包一层 `vi.fn`
 * 计数并记下所有写过的键 —— 「写没写盘 / 写了几个键」光看最后内容是看不出来的。
 */
import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { memoryStorage, type StorageAdapter } from '../../src/vue/store'
import { MCP_DOC_KEY, serializeServers, validateDraft, type McpDraft, type McpServer } from '../../src/vue/mcp'
import {
  createMcp,
  createMcpRemote,
  tauriMcpBridge,
  type McpBridge,
  type McpResult,
} from '../../src/vue/useMcp'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => ({ servers: [], gate: false, error: null })),
}))

const draft = (over: Partial<{ name: string; command: string; args: string }> = {}): McpDraft => ({
  name: '文件',
  command: 'npx',
  args: '-y @modelcontextprotocol/server-filesystem',
  ...over,
})

const server = (over: Partial<McpServer> = {}): McpServer => ({
  id: 's1',
  name: '文件',
  command: 'npx',
  args: ['-y', 'server-filesystem'],
  enabled: true,
  ...over,
})

/** 带 set 调用记录的 storage：既能读回盘上内容，也能数「写了几次 / 写了哪几个键」。 */
function spyStorage(seed?: string) {
  const inner = memoryStorage()
  if (seed !== undefined) inner.set(MCP_DOC_KEY, seed)
  const set = vi.fn((key: string, value: string) => inner.set(key, value))
  const storage: StorageAdapter = { get: inner.get, set }
  return { storage, set, read: () => inner.get(MCP_DOC_KEY) }
}

describe('useMcp：总开关与列表共用一份文档', () => {
  it('构造时读档：种子必须在 createMcp 之前写入，servers 与 gate 从同一份文档读出', () => {
    const { storage } = spyStorage(serializeServers([server({ name: '种下的' })], true))
    const mcp = createMcp(storage)
    expect(mcp.servers.value.map((s) => s.name)).toEqual(['种下的'])
    expect(mcp.gate.value).toBe(true)
  })

  it('setGate 立即落盘：gate 与 servers 写进同一个键、形状齐全，不另开一把键', async () => {
    const { storage, set, read } = spyStorage()
    const mcp = createMcp(storage)
    expect(await mcp.add(draft())).toBeNull()
    set.mockClear()
    await mcp.setGate(false)
    expect(set).toHaveBeenCalledTimes(1)
    expect(set.mock.calls.map((c) => c[0])).toEqual([MCP_DOC_KEY])
    const doc = JSON.parse(read()!)
    expect(doc).toMatchObject({ version: 1, gate: false })
    expect(doc.servers).toHaveLength(1)
    expect(doc.servers[0].name).toBe('文件')
  })

  it('拨完 gate 再 add：落盘仍带着刚拨的值，不被「按启用条目推导」顶回 true', async () => {
    const { storage, read } = spyStorage()
    const mcp = createMcp(storage)
    expect(await mcp.add(draft())).toBeNull()
    await mcp.setGate(false)
    expect(await mcp.add(draft({ name: '第二个' }))).toBeNull()
    const doc = JSON.parse(read()!)
    expect(doc.gate).toBe(false)
    expect(doc.servers).toHaveLength(2)
    expect(doc.servers.map((s: McpServer) => s.name)).toEqual(['文件', '第二个'])
  })

  it('remove 之后 gate 与 servers 仍在同一份文档里，gate 不随删除丢失', async () => {
    const { storage, read } = spyStorage()
    const mcp = createMcp(storage)
    await mcp.add(draft())
    await mcp.setGate(false)
    await mcp.remove('s1')
    expect(mcp.servers.value).toEqual([])
    expect(JSON.parse(read()!)).toMatchObject({ gate: false, servers: [] })
  })
})

describe('useMcp：读档容错与总开关两条路径', () => {
  it('坏档不抛：坏 JSON 落成空列表 + 总开关关', () => {
    const { storage } = spyStorage('{oops')
    expect(() => createMcp(storage)).not.toThrow()
    const mcp = createMcp(storage)
    expect(mcp.servers.value).toEqual([])
    expect(mcp.gate.value).toBe(false)
  })

  it('盘上显式 bool 优先：gate: false 即使有启用条目也保持关', () => {
    const { storage } = spyStorage(serializeServers([server({ enabled: true })], false))
    expect(createMcp(storage).gate.value).toBe(false)
  })

  it.each([
    { label: '有启用条目', list: [server({ enabled: true })], want: true },
    { label: '全部停用', list: [server({ enabled: false })], want: false },
    { label: '空列表', list: [], want: false },
  ])('盘上缺 gate（老档）时按启用条目推导：$label ⇒ $want', ({ list, want }) => {
    const seed = JSON.stringify({ version: 1, servers: list })
    const { storage } = spyStorage(seed)
    expect(createMcp(storage).gate.value).toBe(want)
  })
})

describe('useMcp：失败文案如实回传且不空写盘', () => {
  it.each([
    { label: '名字空', bad: draft({ name: '   ' }) },
    { label: '命令含换行', bad: draft({ command: 'npx\r\nwhoami' }) },
    { label: '参数含全角空格', bad: draft({ args: '-y\u3000server' }) },
    { label: '参数超过 12 个', bad: draft({ args: Array.from({ length: 13 }, (_, i) => `a${i}`).join(' ') }) },
  ])('add 失败（$label）：原样回传判定层文案，且一次都不写盘', async ({ bad }) => {
    const { storage, set, read } = spyStorage()
    const mcp = createMcp(storage)
    const expected = validateDraft(bad)
    expect(expected.ok).toBe(false)
    const err = await mcp.add(bad)
    expect(err).toBe(expected.ok ? null : expected.error)
    expect(err).not.toBeNull()
    expect(read()).toBeNull()
    expect(set).not.toHaveBeenCalled()
  })

  it('update 失败：文案如实回传，盘上文档一字不变', async () => {
    const before = serializeServers([server()], true)
    const { storage, read } = spyStorage(before)
    const mcp = createMcp(storage)
    const err = await mcp.update('s1', draft({ name: '' }))
    expect(err).toContain('起个名字')
    expect(read()).toBe(before)
  })
})

describe('useMcp：无条件落盘的两种操作', () => {
  it('toggle 设成同一个值也写盘（源码无条件 save，按实际行为钉住）', async () => {
    const { storage, set, read } = spyStorage()
    const mcp = createMcp(storage)
    expect(await mcp.add(draft())).toBeNull()
    expect(mcp.servers.value[0]!.enabled).toBe(true)
    set.mockClear()
    await mcp.toggle('s1', true)
    expect(set).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenCalledWith(MCP_DOC_KEY, expect.any(String))
    expect(JSON.parse(read()!).servers[0].enabled).toBe(true)
  })

  it('toggle 改值时同样写盘，且 gate 跟着一起落到同一份文档', async () => {
    const { storage, read } = spyStorage()
    const mcp = createMcp(storage)
    await mcp.add(draft())
    await mcp.setGate(true)
    await mcp.toggle('s1', false)
    const doc = JSON.parse(read()!)
    expect(doc.gate).toBe(true)
    expect(doc.servers[0].enabled).toBe(false)
  })
})

describe('F-38：桌面端 Rust MCP 配置写路径（createMcpRemote）', () => {
  const result = (over: Partial<McpResult> = {}): McpResult => ({
    servers: [],
    gate: false,
    error: null,
    ...over,
  })
  const bridgeOf = (over: Partial<McpBridge> = {}): McpBridge => ({
    setGate: async () => result(),
    add: async () => result(),
    update: async () => result(),
    remove: async () => result(),
    toggle: async () => result(),
    ...over,
  })

  it('初始镜像读 storage；五条命令都走 bridge 并同步权威 servers / gate', async () => {
    const storage = memoryStorage()
    storage.set(MCP_DOC_KEY, serializeServers([server()], true))
    const calls: unknown[] = []
    const bridge = bridgeOf({
      add: async (d) => {
        calls.push(['add', d.name])
        return result({ servers: [server(), server({ id: 's2', name: '新' })], gate: true })
      },
      update: async (id, d) => {
        calls.push(['update', id, d.name])
        return result({ servers: [server({ name: d.name })], gate: true })
      },
      toggle: async (id, enabled) => {
        calls.push(['toggle', id, enabled])
        return result({ servers: [server({ enabled })], gate: enabled })
      },
      setGate: async (enabled) => {
        calls.push(['gate', enabled])
        return result({ servers: [server()], gate: enabled })
      },
      remove: async (id) => {
        calls.push(['remove', id])
        return result({ servers: [], gate: true })
      },
    })
    const mcp = createMcpRemote(storage, bridge)
    expect(mcp.servers.value.map((s) => s.id)).toEqual(['s1'])
    expect(mcp.gate.value).toBe(true)

    expect(await mcp.add(draft())).toBeNull()
    expect(mcp.servers.value.map((s) => s.id)).toEqual(['s1', 's2'])
    expect(await mcp.update('s1', draft({ name: '改名' }))).toBeNull()
    expect(mcp.servers.value[0]!.name).toBe('改名')
    await mcp.toggle('s1', false)
    expect(mcp.servers.value[0]!.enabled).toBe(false)
    expect(mcp.gate.value).toBe(false)
    await mcp.setGate(true)
    expect(mcp.gate.value).toBe(true)
    await mcp.remove('s1')
    expect(mcp.servers.value).toEqual([])
    expect(calls).toEqual([
      ['add', '文件'],
      ['update', 's1', '改名'],
      ['toggle', 's1', false],
      ['gate', true],
      ['remove', 's1'],
    ])
  })

  it('error 原样回传且不脏镜像；bridge 抛错转文案或保持旧镜像', async () => {
    const storage = memoryStorage()
    storage.set(MCP_DOC_KEY, serializeServers([server()], true))
    const refused = bridgeOf({
      add: async () => result({ servers: [], gate: false, error: '最多 8 个服务，先删一个再加' }),
      update: async () => result({ servers: [], gate: false, error: '这条服务已经不在了，刷新一下列表' }),
      setGate: async () => result({ error: '写失败' }),
    })
    const a = createMcpRemote(storage, refused)
    expect(await a.add(draft())).toBe('最多 8 个服务，先删一个再加')
    expect(await a.update('s1', draft())).toBe('这条服务已经不在了，刷新一下列表')
    await a.setGate(false)
    expect(a.servers.value.map((s) => s.id)).toEqual(['s1'])
    expect(a.gate.value).toBe(true)

    const bad = bridgeOf({
      add: async () => {
        throw '坏字符串'
      },
      update: async () => {
        throw new Error('磁盘只读')
      },
      remove: async () => {
        throw new Error('写失败')
      },
      toggle: async () => {
        throw new Error('写失败')
      },
    })
    const b = createMcpRemote(storage, bad)
    expect(await b.add(draft())).toBe('坏字符串')
    expect(await b.update('s1', draft())).toBe('磁盘只读')
    await b.remove('s1')
    await b.toggle('s1', false)
    expect(b.servers.value.map((s) => s.id)).toEqual(['s1'])
  })

  it('tauriMcpBridge 五条命令都走字面 invoke；默认 bridge / 坏响应兜底', async () => {
    const inv = vi.mocked(invoke)
    inv.mockReset()
    inv.mockResolvedValue(result({ servers: [server()], gate: true }))
    await tauriMcpBridge.setGate(true)
    await tauriMcpBridge.add(draft())
    await tauriMcpBridge.update('s1', draft({ name: '改名' }))
    await tauriMcpBridge.remove('s1')
    await tauriMcpBridge.toggle('s1', false)
    expect(inv.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['mcp_config_gate', { enabled: true }],
      ['mcp_config_add', { draft: draft() }],
      ['mcp_config_update', { id: 's1', draft: draft({ name: '改名' }) }],
      ['mcp_config_remove', { id: 's1' }],
      ['mcp_config_toggle', { id: 's1', enabled: false }],
    ])

    const storage = memoryStorage()
    storage.set(MCP_DOC_KEY, serializeServers([server()], true))
    // 省略 bridge 走默认 tauriMcpBridge
    const def = createMcpRemote(storage)
    expect(await def.add(draft())).toBeNull()
    expect(def.servers.value.map((s) => s.id)).toEqual(['s1'])

    // 坏响应：非对象 / 缺 servers / 非 bool gate / 非 string error 都按空或推导兜底，不抛
    const weird = createMcpRemote(
      storage,
      bridgeOf({
        add: async () => null as never,
        update: async () => ({} as never),
        setGate: async () => ({ servers: [], gate: true, error: '' }) as never,
        remove: async () => ({ servers: 'nope', gate: 'nope', error: 123 }) as never,
        toggle: async () => ({ servers: [server({ enabled: true })] }) as never,
      }),
    )
    expect(await weird.add(draft())).toBeNull()
    expect(weird.servers.value).toEqual([])
    expect(await weird.update('s1', draft())).toBeNull()
    expect(weird.servers.value).toEqual([])
    await weird.setGate(true)
    expect(weird.gate.value).toBe(true)
    await weird.remove('s1')
    expect(weird.servers.value).toEqual([])
    expect(weird.gate.value).toBe(false)
    await weird.toggle('s1', true)
    expect(weird.gate.value).toBe(true)
  })
})
