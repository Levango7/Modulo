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
 * 2. **只读自动**：`risk: read`（`context.read` 与 `task.current`）不打断用户。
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
import type { ToolRoute } from './mcpTools'
import type { ToolResult } from './aiChat'
import { truncateResult } from './aiChat'
import type { ToolApproval, ToolRisk } from './toolRegistry'
import { MCP_TOOL_META, toolEntryOf } from './toolRegistry'
import { traceEntryFrom, type TraceDecision, type ToolTraceEntry } from './toolTrace'

/** 路由形状（`mcpTools.routeToolCall` 的返回值；这里只是为调用方起个别名，不再重复声明） */
export type ToolRouteLike = ToolRoute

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

/* ───────────────────────── 唯一执行路由（C2.1 / C2.2） ───────────────────────── */

/** 一步工具调用的最小形状（组件与执行器共用） */
export interface ToolStepLike {
  id: string
  name: string
  args: unknown
}

/**
 * 「问用户」的回调（C2.2）。
 *
 * **它是 `runStep` 的必填参数**：执行器不可能自己在没有答案的情况下决定要不要问 ——
 * 调用方必须交出「怎么问」。这就把 C2 复审 I-2 的「执行前查一次只是一段 if」堵在
 * 类型层面：唯一执行入口 `runStep(step, ask)` 自己判断风险，需要点头时**一定**会 `await ask`。
 * 回调返回 `true` = 允许，`false` = 拒绝或调用方撤回（两种情况都不得执行）。
 */
export type ToolAsk = (step: ToolStepLike) => Promise<boolean>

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
  /**
   * 执行链回调（C4）：**每一步都报一条** —— 成功、失败、被用户拒绝，一样不少。
   *
   * 装在这层是因为它是**唯一执行路由**：只有在这里记账，才不会出现
   * "某条路漏记 ⇒ 这条链是假的"。`@@act` 那条路（用户点「照做」）另在调用侧记，
   * 但形状同源（都走 `toolTrace.traceEntryFrom`）。
   */
  onTrace?: (entry: ToolTraceEntry) => void
  /** 时钟（毫秒）；测试可注入，生产走 `Date.now` */
  now?: () => number
}

/** 发往 Rust 之前的参数上限（与 Rust 侧 `MCP_ARGS_MAX` 同值：64 KiB）；超了直接不发 */
export const MCP_ARGS_MAX_BYTES = 64 * 1024

/** 快照失败的人话：**不发 IPC**。失败即不执行，绝不拿空参数蒙混过去。 */
export const MCP_ARGS_BAD_TEXT = '这次 MCP 调用的参数没法安全发出去（超过 64 KiB 或含无法序列化的内容），没有执行'

/**
 * MCP 传输失败的人话（C2.2，security I-2）：**不回喂本机细节**。
 * Rust 的启动错误里带着命令绝对路径与用户名；`String(err)` 一路进回喂消息与历史，
 * 就等于把本机路径送给了远端模型。细节留在本机，对话里只留稳定的一句话。
 */
export const MCP_TRANSPORT_FAIL_TEXT = '没能连上 MCP 服务（本机细节没有回喂给模型）'

/**
 * MCP 参数快照：Rust 侧拿到的必须是**拷贝**，不受模型对象后续改动影响。
 *
 * 返回 `null` = 快照失败（循环引用 / 序列化后不是对象 / 超过 `MCP_ARGS_MAX_BYTES`）。
 * 调用方必须按失败处理 —— **不许回落到 `{}`**：那会让工具拿一份用户没批准过的参数执行。
 * 非对象入参（`undefined` / 数组）仍按「没给参数」处理（Rust 侧是 `Option<Value>`，与 `{}` 等价）。
 */
export function snapshotArgs(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  try {
    const text = JSON.stringify(raw)
    if (new TextEncoder().encode(text).length > MCP_ARGS_MAX_BYTES) return null
    const copy: unknown = JSON.parse(text)
    return copy && typeof copy === 'object' && !Array.isArray(copy) ? (copy as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export interface ToolRunner {
  /**
   * 执行一步。**`ask` 是必填参数**（C2.2）：要不要点头由执行器按 `needsApproval` 判定，
   * 需要时一定先 `await ask(step)`；拒绝 / 撤回（`false` 或回调抛错）一律不执行。
   * 调用方只负责「怎么问用户」，不能自己决定跳过问的环节。
   */
  runStep(step: ToolStepLike, ask: ToolAsk): Promise<ToolResult>
  /** `@@act` 批处理的单条执行（原样转交给 `runActions`，首败即停仍由它保证） */
  apply: (a: AiAction) => string | void | undefined
}

/**
 * 造一个执行器（C2.1，reviewer I-2；C2.2 把审批变成入口的前置条件）。
 *
 * 意义不是"多一层"，而是把**判定 → 执行 → 结算**收进同一个地方：组件只负责 `await`
 * 与界面。C2 只做到"执行前查一次"；C2.1 执行收进来但审批仍是调用点约定；C2.2 起
 * `runStep` 自己判定、需要点头时必定先 `await ask` —— 不存在一条"忘了查"的执行路。
 */
export function createToolExecutor(deps: ToolRunnerDeps): ToolRunner {
  const applyOne = (a: AiAction) => runOneAction(a, deps.apply)
  const now = deps.now ?? (() => Date.now())
  return {
    apply: deps.apply,
    async runStep(step, ask) {
      const route = deps.route(step.name)
      const startedAt = now()
      const { risk, approval } = approvalFor(step.name, route)
      // 只读工具自动走（decision = auto）；要点头的那条，等答案出来才知道是允许还是拒绝
      let decision: TraceDecision = 'auto'
      /**
       * **执行链的唯一出口**（C4）：每一步无论成败、无论有没有执行过，都报一条。
       * 放在这里而不是各分支里，是因为"漏记一条"就等于这条链是假的 ——
       * 而链的价值恰恰在于它不撒谎。
       */
      const finish = (r: ToolResult): ToolResult => {
        deps.onTrace?.(
          traceEntryFrom({
            id: step.id,
            name: step.name,
            source: route.kind === 'mcp' ? 'mcp' : 'builtin',
            risk,
            approval,
            decision,
            args: step.args,
            result: r.result,
            ok: r.ok,
            error: r.error,
            startedAt,
            endedAt: now(),
          }),
        )
        return r
      }
      if (needsApproval(step.name, route)) {
        let ok = false
        try {
          ok = await ask(step)
        } catch {
          ok = false
        }
        decision = ok ? 'allowed' : 'denied'
        if (!ok) {
          // 与工具失败同一条通道回喂；主语写给模型看，别让它下一轮重复同一个调用
          return finish({ id: step.id, name: step.name, ok: false, result: null, error: TOOL_DENY_TEXT, truncated: false })
        }
      }
      if (route.kind === 'mcp') {
        const args = snapshotArgs(step.args)
        if (!args) {
          return finish({ id: step.id, name: step.name, ok: false, result: null, error: MCP_ARGS_BAD_TEXT, truncated: false })
        }
        try {
          const r = await deps.mcpCall(route.serverId, route.tool, args)
          const line = mcpResultLine(step.name, r)
          if (r.isError) {
            return finish({ id: step.id, name: step.name, ok: false, result: null, error: line, truncated: false })
          }
          return finish({ id: step.id, name: step.name, ok: true, result: line, error: null, truncated: false })
        } catch {
          // 传输失败（spawn / RPC）：只给稳定文案。`String(err)` 可能带本机命令路径 / 用户名，
          // 而这条 error 会随回喂与历史出机器 —— 细节留在本机，不进对话。
          return finish({
            id: step.id,
            name: step.name,
            ok: false,
            result: null,
            error: `${step.name}：${MCP_TRANSPORT_FAIL_TEXT}`,
            truncated: false,
          })
        }
      }
      // 本地 / 未知名：与 `@@act` 完全同一套校验闸门（模型换条路进来，门槛不许跟着变低）
      const one = actionFromToolCall(step.name, step.args, deps.actionCtx())
      if ('bad' in one) {
        return finish({ id: step.id, name: step.name, ok: false, result: null, error: one.bad, truncated: false })
      }
      const run = applyOne(one)
      if (!run.ok) {
        return finish({ id: step.id, name: step.name, ok: false, result: null, error: run.error, truncated: false })
      }
      const cut = truncateResult(run.value ?? '')
      return finish({ id: step.id, name: step.name, ok: true, result: cut.text || null, error: null, truncated: cut.truncated })
    },
  }
}
