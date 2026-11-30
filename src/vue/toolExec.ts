/**
 * 工具审批的判定层（通用 agent 应用转型 C2，2026-11-30）。
 *
 * 这一层回答一个问题：**这一步工具调用，要不要用户现在点一下「允许」？**
 * 它刻意做成纯函数、单独成文件 —— 判定（表驱动）与执行（组件里的 await）分开，
 * 前者能被单测穷举，后者留给 E2E。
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
 */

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
