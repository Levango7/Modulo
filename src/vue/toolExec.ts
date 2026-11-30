/**
 * 工具审批的判定层 + **唯一执行路由**（通用 agent 应用转型 C2 / C2.1，2026-11-30）。
 *
 * 这一层回答两个问题：
 * 1. **这一步工具调用，要不要用户现在点一下「允许」？**（C2，表驱动的纯判定）
 * 2. **点了允许之后，谁来真的执行？**（C2.1，唯一执行器）
 *
 * 铁律（`docs/design/F-13-AI-ACTIONS.md`）：「AI 永不直接写」。C2 之前，这条铁律
 * 只在 `@@act` 那条路成立（模型写提议、用户点「照做」）；原生 tool-calling 与 MCP
 * 在 `done{tool}` 之后**自动执行** —— 两条信任模型打架。这一层就是把它收口的判据。
 *
 * 三条规则（与正本 `docs/design/AGENT-APP-PIVOT.md` §四 C2 一致）：
 * 1. **写与外部逐次确认**：内置写工具（`risk: write`）与全部 MCP 工具 → 每次都要点头。
 * 2. **只读自动**：`risk: read`（当前只有 `context.read`）不打断用户。
 * 3. **未知一律最严**：查不到注册表条目的工具（MCP 动态工具、或将来新来源）按
 *    `unknown` 处理 —— 风险未知就叫用户看一眼，不拿"没想过"当"安全"。
 *
 * **UI 审批不是安全边界**：它防的是"模型自作主张写用户数据"，不是防恶意代码；
 * 真要边界必须 Rust 侧策略（登记为 C2 之后的一刀）。这句话也写在 E2E 用例的注释里，
 * 别让后续读代码的人把确认框当成沙箱。
 *
 * **执行也在这里**（C2.1，reviewer I-2）：判定与执行分开写时，"执行前查一次"只是组件
 * 里的一段 `if` —— 任何一次重构把执行挪到检查之前/之外，都没有结构性拦截。
 * 现在组件只做一件事：把写入口与 MCP 通道**在构造时交进来一次**，之后只 `await`。
 */

import type { ActionContext, AiAction } from './aiActions'
import { actionFromToolCall, runOneAction } from './aiActions'
import type { McpCallResult } from './mcpTools'
import { mcpResultLine } from './mcpTools'
import type { ToolResult } from './aiChat'
import { truncateResult } from './aiChat'
import type { ToolApproval, ToolRisk } from './toolRegistry'
import { MCP_TOOL_META, toolEntryOf } from './toolRegistry'

/** 路由形状（与 `mcpTools.routeToolCall` 的返回值一致；这里只声明用得到的部分） */
export type ToolRouteLike =
  | { kind: 'local' }
  | { kind: 'mcp'; serverId: string; tool: string }
  | { kind: 'unknown' }

export interface ApprovalDecision {
  risk: ToolRisk
  approval: ToolApproval
}

/**
 * 一步调用的风险与审批取值。
 *
 * 本地工具查注册表；MCP 与未知工具用 `MCP_TOOL_META` 那一组（unknown / always）。
 * 注意**入参给的是 wire 名**：注册表按 `wireName` 查，不是动作类型。
 */
export function approvalFor(name: string, route: ToolRouteLike): ApprovalDecision {
  if (route.kind !== 'local') return { risk: MCP_TOOL_META.risk, approval: MCP_TOOL_META.approval }
  const entry = toolEntryOf(name)
  if (!entry) return { risk: MCP_TOOL_META.risk, approval: MCP_TOOL_META.approval }
  return { risk: entry.risk, approval: entry.approval }
}

/**
 * 要不要现在打断用户。
 *
 * **没有 bypass 参数**（C2 安全复审 M-1）：`@@act` 的「照做」根本不经过这里 ——
 * 那条路用户点过一次、整批已批准。留一个「跳过闸门」的通用布尔，等于给未来留一个
 * 一次改参就能关掉全部审批的开关；要那样做必须另立一个命名入口并单独审查。
 */
export function needsApproval(name: string, route: ToolRouteLike): boolean {
  return approvalFor(name, route).approval === 'always'
}

/**
 * 用户拒绝时回喂给模型的那句话（与工具失败同一条通道：`ToolEnd{ok:false}`）。
 *
 * 主语写给模型看（C2 复审 M-4）：它要知道这是**用户**拒绝，不是工具本身坏了 ——
 * 否则下一轮会重复同一个调用，变成同意疲劳。
 */
export const TOOL_DENY_TEXT = '用户拒绝了这次工具调用（没有允许执行），不要重复调用同一工具'

/* ───────────────────────── 唯一执行路由（C2.1） ───────────────────────── */

/** 执行器需要的宿主能力 —— **一处装配**，组件之后不再直接碰写入口 / MCP 通道。 */
export interface ToolRunnerDeps {
  /** 工具名 → 路由（`mcpTools.routeToolCall` 的结果；本地优先、未知最严） */
  route: (name: string) => ToolRouteLike
  /** 动作校验上下文（`actionFromToolCall` 用） */
  actionCtx: () => ActionContext
  /** 真正的写入口（既有 store / cardData 写路径）。**整个仓只在这里被交给执行层一次**。 */
  apply: (a: AiAction) => string | void | undefined
  /** MCP 调用（真 IPC）；连不上由它抛出 */
  mcpCall: (serverId: string, tool: string, args: Record<string, unknown>) => Promise<McpCallResult>
}

/** MCP 参数快照：Rust 侧拿到的必须是**拷贝**，不受模型对象后续改动影响 */
export function snapshotArgs(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  try {
    const copy: unknown = JSON.parse(JSON.stringify(raw))
    return copy && typeof copy === 'object' && !Array.isArray(copy) ? (copy as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export interface ToolRunner {
  /** 这一步要不要用户点头（判定在 `needsApproval`） */
  needsApproval(name: string): boolean
  /** 就地执行一步：MCP → `mcpCall`；本地 → 校验闸门 + 写入口；未知 → 人话失败 */
  runStep(step: { id: string; name: string; args: unknown }): Promise<ToolResult>
  /** `@@act` 批处理的单条执行（原样转交给 `runActions`，首败即停仍由它保证） */
  apply: (a: AiAction) => string | void | undefined
}

/**
 * 造一个执行器（C2.1，reviewer I-2）。
 *
 * 意义不是"多一层"，而是把**判定 → 执行 → 结算**收进同一个地方：组件只负责 `await`
 * 与界面。C2 只做到"执行前查一次"；执行本身仍散在组件里，重构时把执行挪到检查之前/
 * 之外没有任何结构性拦截 —— 现在没有那条路可挪。
 */
export function createToolExecutor(deps: ToolRunnerDeps): ToolRunner {
  const applyOne = (a: AiAction) => runOneAction(a, deps.apply)
  return {
    needsApproval(name) {
      return needsApproval(name, deps.route(name))
    },
    apply: deps.apply,
    async runStep(step) {
      const route = deps.route(step.name)
      if (route.kind === 'mcp') {
        const args = snapshotArgs(step.args)
        try {
          const r = await deps.mcpCall(route.serverId, route.tool, args)
          const line = mcpResultLine(step.name, r)
          if (r.isError) {
            return { id: step.id, name: step.name, ok: false, result: null, error: line, truncated: false }
          }
          return { id: step.id, name: step.name, ok: true, result: line, error: null, truncated: false }
        } catch (err) {
          return { id: step.id, name: step.name, ok: false, result: null, error: String(err), truncated: false }
        }
      }
      // 本地 / 未知名：与 `@@act` 完全同一套校验闸门（模型换条路进来，门槛不许跟着变低）
      const one = actionFromToolCall(step.name, step.args, deps.actionCtx())
      if ('bad' in one) {
        return { id: step.id, name: step.name, ok: false, result: null, error: one.bad, truncated: false }
      }
      const run = applyOne(one)
      if (!run.ok) {
        return { id: step.id, name: step.name, ok: false, result: null, error: run.error, truncated: false }
      }
      const cut = truncateResult(run.value ?? '')
      return { id: step.id, name: step.name, ok: true, result: cut.text || null, error: null, truncated: cut.truncated }
    },
  }
}
