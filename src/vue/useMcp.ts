/**
 * MCP server 配置的共享状态（PR-F4a）。薄薄一层 API 管落盘与响应式，
 * 判定全在 `mcp.ts` 的纯函数里（那半不开浏览器也能断言）。
 *
 * 与 `useKnowledge` / `useCron` 同一手法，同一个 `StorageAdapter` 闸门 ——
 * 测试给内存实现，桌面/网页各走各的真实实现。
 *
 * **真去连 server 的动作不在这里**：那要 spawn 子进程、说 JSON-RPC，属 Rust 侧
 * （F4c）。这一层只保证「配置能存下来、重启读得回来」。
 *
 * F-38：桌面端把 add / update / remove / toggle / setGate 的校验与落盘下沉到 Rust 命令
 * （`mcp_config_*`），Rust 为权威、前端只保留异步镜像；web / 单测仍走本地 `createMcp`。
 * 命令返回形状 `{servers, gate, error}` 与 `McpApi` 对齐（error 是给用户看的那句话或 null）。
 */
import { ref, type Ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { StorageAdapter } from './store'
import {
  addServer,
  MCP_DOC_KEY,
  parseGate,
  parseServers,
  removeServer,
  serializeServers,
  toggleServer,
  updateServer,
  type McpDraft,
  type McpServer,
} from './mcp'

export interface McpResult {
  servers: McpServer[]
  gate: boolean
  error: string | null
}

export interface McpBridge {
  setGate(enabled: boolean): Promise<McpResult>
  add(draft: McpDraft): Promise<McpResult>
  update(id: string, draft: McpDraft): Promise<McpResult>
  remove(id: string): Promise<McpResult>
  toggle(id: string, enabled: boolean): Promise<McpResult>
}

export interface McpApi {
  servers: Ref<McpServer[]>
  /** 功能总开关。与 servers 同一个键落盘；关掉后 Rust 侧三条命令一律拒。 */
  gate: Ref<boolean>
  /** 拨总开关；立即落盘。 */
  setGate(enabled: boolean): Promise<void>
  /** 新增；成功返回 null，失败返回**要念给用户听的那句话** */
  add(draft: McpDraft): Promise<string | null>
  /** 改一个；同上 */
  update(id: string, draft: McpDraft): Promise<string | null>
  remove(id: string): Promise<void>
  toggle(id: string, enabled: boolean): Promise<void>
}

export function createMcp(storage: StorageAdapter): McpApi {
  // 盘上的数据不可信：解析与逐条清洗都在 parseServers 里（坏条目丢弃，不整份报废）
  const raw = storage.get(MCP_DOC_KEY)
  const servers = ref<McpServer[]>(parseServers(raw))
  // 总开关与 servers 同一份文档：显式 bool 优先，缺失时按「有启用条目」推导（存量兼容）
  const gate = ref(parseGate(raw))
  const save = (): void => storage.set(MCP_DOC_KEY, serializeServers(servers.value, gate.value))
  return {
    servers,
    gate,
    async setGate(enabled) {
      gate.value = enabled
      save()
    },
    async add(draft) {
      const r = addServer(servers.value, draft)
      if (!r.ok) return r.error
      servers.value = r.list
      save()
      return null
    },
    async update(id, draft) {
      const r = updateServer(servers.value, id, draft)
      if (!r.ok) return r.error
      servers.value = r.list
      save()
      return null
    },
    async remove(id) {
      servers.value = removeServer(servers.value, id)
      save()
    },
    async toggle(id, enabled) {
      servers.value = toggleServer(servers.value, id, enabled)
      save()
    },
  }
}

/** 桌面端 Rust 命令桥（字面 invoke —— `scripts/cmd-surface.mjs` 只认字面）。 */
export const tauriMcpBridge: McpBridge = {
  setGate: (enabled) => invoke<McpResult>('mcp_config_gate', { enabled }),
  add: (draft) => invoke<McpResult>('mcp_config_add', { draft }),
  update: (id, draft) => invoke<McpResult>('mcp_config_update', { id, draft }),
  remove: (id) => invoke<McpResult>('mcp_config_remove', { id }),
  toggle: (id, enabled) => invoke<McpResult>('mcp_config_toggle', { id, enabled }),
}

function serversOf(raw: unknown): McpServer[] {
  const servers =
    raw && typeof raw === 'object' && 'servers' in raw
      ? (raw as { servers?: unknown }).servers
      : undefined
  return parseServers(JSON.stringify({ servers: Array.isArray(servers) ? servers : [] }))
}

function gateOf(raw: unknown, servers: readonly McpServer[]): boolean {
  const gate = raw && typeof raw === 'object' ? (raw as { gate?: unknown }).gate : undefined
  return typeof gate === 'boolean' ? gate : servers.some((s) => s.enabled)
}

function errorOf(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null
  const err = (raw as { error?: unknown }).error
  return typeof err === 'string' && err ? err : null
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** F-38：桌面端实现 —— 写与校验都在 Rust，前端只镜像返回的权威 servers / gate。 */
export function createMcpRemote(
  storage: Pick<StorageAdapter, 'get'>,
  bridge: McpBridge = tauriMcpBridge,
): McpApi {
  const rawInit = storage.get(MCP_DOC_KEY)
  const servers = ref<McpServer[]>(parseServers(rawInit))
  const gate = ref(parseGate(rawInit))
  const sync = (raw: unknown): void => {
    const list = serversOf(raw)
    servers.value = list
    gate.value = gateOf(raw, list)
  }
  const syncIfOk = (raw: unknown): string | null => {
    const err = errorOf(raw)
    if (err) return err
    sync(raw)
    return null
  }
  const runVoid = async (call: () => Promise<McpResult>): Promise<void> => {
    try {
      const raw = await call()
      if (!errorOf(raw)) sync(raw)
    } catch {
      // 写失败时保持旧镜像（不假装写入成功）
    }
  }
  return {
    servers,
    gate,
    setGate: (enabled) => runVoid(() => bridge.setGate(enabled)),
    async add(draft) {
      try {
        return syncIfOk(await bridge.add(draft))
      } catch (e) {
        return errText(e)
      }
    },
    async update(id, draft) {
      try {
        return syncIfOk(await bridge.update(id, draft))
      } catch (e) {
        return errText(e)
      }
    },
    remove: (id) => runVoid(() => bridge.remove(id)),
    toggle: (id, enabled) => runVoid(() => bridge.toggle(id, enabled)),
  }
}
