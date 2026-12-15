import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MCP_DENY_PREFIX, MCP_POLICY_PREFIX } from '../../src/vue/mcpTools'
import {
  approvalFor,
  createToolExecutor,
  MCP_ARGS_BAD_TEXT,
  MCP_ARGS_MAX_BYTES,
  MCP_TRANSPORT_FAIL_TEXT,
  needsApproval,
  snapshotArgs,
  TOOL_DENY_TEXT,
  toolElapsedMs,
  type ToolRouteLike,
} from '../../src/vue/toolExec'
import type { ActionContext, AiAction, ApplyActionFn } from '../../src/vue/aiActions'
import type { McpCallResult } from '../../src/vue/mcpTools'
import { MCP_TOOL_META, TOOL_ENTRIES } from '../../src/vue/toolRegistry'
import { TOOL_RESULT_MAX } from '../../src/vue/aiChat'

/**
 * C2 审批判定的判据（2026-11-30）与 C2.1 / C2.2 唯一执行路由的判据（2026-12-01）。
 *
 * 前半张表就是「哪一步要打断用户」的唯一真相；后半部分是执行器本身的行为判据 ——
 * **审批是执行的入口前置条件**（`runStep(step, ask)` 必填 ask），不是调用点约定。
 * 三条必钉：
 * 1. 内置写工具**全要**点头（漏一个 = 一条无审批的写路径）；
 * 2. 只读工具（`context.read` / `task.current`）**不要**点头（用户不该为看一眼而点五次）；
 * 3. MCP / 未知工具**一律**要点头（风险未知按最严处理）。
 */

const LOCAL: ToolRouteLike = { kind: 'local' }
const MCP: ToolRouteLike = { kind: 'mcp', serverId: 's1', tool: 'whatever' }
const UNKNOWN: ToolRouteLike = { kind: 'unknown' }

describe('C4：工具纯执行耗时（reviewer I-4）', () => {
  it('扣除等审批时间；负等待 / 时钟倒挂都按 0 收口', () => {
    expect(toolElapsedMs(1000, 1500, 0)).toBe(500)
    expect(toolElapsedMs(1000, 1500, 300)).toBe(200)
    expect(toolElapsedMs(1000, 1500, 900)).toBe(0)
    expect(toolElapsedMs(1500, 1000, 0)).toBe(0)
    expect(toolElapsedMs(1000, 1500, -50)).toBe(500)
  })
})

describe('内置写工具：逐次确认', () => {
  // 手抄的 wire 名全集（security M-3a：不拿 `risk` 字段自证 —— 新工具若被误标 read，
  // 这份清单会缺一条而红，不能靠同一个字段证明自己）
  const WRITE_NAMES = [
    'add_card',
    'countdown_set',
    'habit_check',
    'habit_check_many',
    'knowledge_add',
    'ledger_add',
    'memory_add',
    'skill_add',
    'sticky_append',
    'task_plan',
    'todo_add',
    'todo_done',
    'todo_done_many',
  ]

  it('15 条内置里恰好 13 条写工具（只读是 context_read 与 task_current）', () => {
    expect(TOOL_ENTRIES).toHaveLength(15)
    expect(TOOL_ENTRIES.filter((e) => e.wireName !== 'context_read' && e.wireName !== 'task_current').map((e) => e.wireName).sort()).toEqual(WRITE_NAMES)
  })

  it('这 13 条每一条都要求点头（按名字逐条，不看 risk 字段）', () => {
    for (const name of WRITE_NAMES) {
      expect(needsApproval(name, LOCAL), `${name} 必须逐次确认`).toBe(true)
      expect(approvalFor(name, LOCAL)).toEqual({ risk: 'write', approval: 'always' })
    }
  })

  it('判定层没有「跳过闸门」的布尔开关（C2 复审 M-1）：参数表恰好两个，无第三参', () => {
    // `.length` 抓不到带默认值的第三参（`(a, b, bypass = false)` 仍是 2），
    // 所以直接读源码断言参数声明 —— 多一个参数当场红。
    const src = readFileSync(resolve(__dirname, '../../src/vue/toolExec.ts'), 'utf8')
    const sig = /export function needsApproval\(([^)]*)\)/.exec(src)?.[1] ?? ''
    expect(sig.split(',').map((s) => s.trim())).toEqual(['name: string', 'route: ToolRouteLike'])
  })
})

describe('只读工具：自动执行', () => {
  it('context_read 不打断用户', () => {
    expect(needsApproval('context_read', LOCAL)).toBe(false)
    expect(approvalFor('context_read', LOCAL)).toEqual({ risk: 'read', approval: 'auto' })
    // A1：只读任务工具同样自动（不让用户为看一眼任务点五次）
    expect(needsApproval('task_current', LOCAL)).toBe(false)
    expect(approvalFor('task_current', LOCAL)).toEqual({ risk: 'read', approval: 'auto' })
  })

  it('路由未知时按最严：context_read 也不当只读放行（路由先于名字）', () => {
    expect(needsApproval('context_read', UNKNOWN)).toBe(true)
  })
})

describe('MCP 与未知：一律最严', () => {
  it('MCP 路由：不看注册表，直接 unknown / always', () => {
    expect(approvalFor('todo_add', MCP)).toEqual({ risk: MCP_TOOL_META.risk, approval: MCP_TOOL_META.approval })
    expect(needsApproval('todo_add', MCP)).toBe(true)
    expect(needsApproval('some_server_tool', MCP)).toBe(true)
  })

  it('未知路由：同样最严（查不到不等于安全）', () => {
    expect(approvalFor('whatever', UNKNOWN)).toEqual({ risk: 'unknown', approval: 'always' })
    expect(needsApproval('whatever', UNKNOWN)).toBe(true)
  })

  it('本地路由但名字不在注册表：按 unknown 处理，不放行', () => {
    expect(approvalFor('not_a_tool', LOCAL)).toEqual({ risk: 'unknown', approval: 'always' })
    expect(needsApproval('not_a_tool', LOCAL)).toBe(true)
  })
})

describe('拒绝文案', () => {
  it('主语写给模型看：是**用户**拒绝、且别重复调用（C2 复审 M-4）', () => {
    expect(TOOL_DENY_TEXT).toContain('用户拒绝')
    expect(TOOL_DENY_TEXT).toContain('没有允许')
    expect(TOOL_DENY_TEXT).toContain('不要重复调用')
  })
})

describe('组件侧：唯一执行入口 + 审批不可跳过（源码守卫）', () => {
  const DOCK = readFileSync(resolve(__dirname, '../../src/vue/components/ChatDock.vue'), 'utf8')
  /** C11.3：运行循环（含 ask 回调）已搬到 agentTurn；守卫要跟着走，别只守旧位置 */
  const TURN = readFileSync(resolve(__dirname, '../../src/vue/agentTurn.ts'), 'utf8')
  /** B1：写入口 + 执行器装配搬到 App 级 actionExec；守卫跟着走 */
  const EXEC = readFileSync(resolve(__dirname, '../../src/vue/actionExec.ts'), 'utf8')
  /** B2a：工具清单 / 工具执行委托 / 后台循环搬进 App 级 agentForeground；守卫跟过去 */
  const FG = readFileSync(resolve(__dirname, '../../src/vue/agentForeground.ts'), 'utf8')
  /** 全仓源码快照：不只守 ChatDock，别把第二个装配点/注入点漏在别的文件里 */
  const SRC = resolve(__dirname, '../../src')
  const walk = (dir: string): string[] => {
    const out: string[] = []
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = resolve(dir, ent.name)
      if (ent.isDirectory()) out.push(...walk(p))
      else if (/\.(?:ts|vue)$/.test(ent.name)) out.push(p)
    }
    return out
  }
  const SRC_FILES = walk(SRC).map((p) => ({
    rel: p.slice(SRC.length + 1).replace(/\\/g, '/'),
    src: readFileSync(p, 'utf8'),
  }))

  it('B1：执行器**恰好装配一处**，且只在非 UI 服务里（`createToolExecutor(` 只出现一次）', () => {
    expect(EXEC.match(/createToolExecutor\(/g) ?? [], 'actionExec 是唯一装配点').toHaveLength(1)
    expect(DOCK, '对话坞不再装配执行器').not.toContain('createToolExecutor(')
    const elsewhere = SRC_FILES.filter(
      ({ rel, src }) =>
        rel !== 'vue/toolExec.ts' && rel !== 'vue/actionExec.ts' && src.includes('createToolExecutor'),
    ).map(({ rel }) => rel)
    expect(elsewhere, '装配点只许在 actionExec.ts（toolExec.ts 只是定义）').toEqual([])
  })

  it('B1：动作执行只有两类调用点 —— 写入口只在对话坞（用户点击），runStep 只在宿主', () => {
    const callers = (re: RegExp): string[] =>
      SRC_FILES.filter(({ src }) => re.test(src)).map(({ rel }) => rel)
    expect(callers(/actionExec\.apply\(/), '照做仍由 UI 发起').toEqual([
      'vue/components/ChatDock.vue',
    ])
    expect(callers(/actionExec\.runStep\(/), '工具执行委托在宿主').toEqual([
      'vue/agentForeground.ts',
    ])
    const injectors = SRC_FILES.filter(({ src }) => /inject[^\n]*['"]actionExec['"]/.test(src)).map(
      ({ rel }) => rel,
    )
    expect(injectors).toEqual(['vue/components/ChatDock.vue'])
    // B2a/B2b：控件面（runTurn / resolveApproval / detachDock）只能在对话坞里注入；
    // 别的组件拿到它就能绕过「用户点按钮」直接驱动一轮或批准工具
    const fgInjectors = SRC_FILES.filter(
      ({ src }) => /inject[^\n]*['"]agentForeground['"]/.test(src),
    ).map(({ rel }) => rel)
    expect(fgInjectors).toEqual(['vue/components/ChatDock.vue'])
  })

  it('组件里不再直调写入口 / MCP 通道 / 校验器 / 判定（都收在 toolExec）', () => {
    for (const gone of [
      'applyAction(',
      'mcpExec.callTool(',
      'runOneAction(',
      'actionFromToolCall(',
      'mcpResultLine(',
      'snapshotArgs',
      'needsApproval(',
      'TOOL_DENY_TEXT',
    ]) {
      expect(DOCK, `组件不该再出现 ${gone}`).not.toContain(gone)
      // C11.3：循环也在受测层，守卫要同时扫新位置
      expect(TURN, `agentTurn 不该再出现 ${gone}`).not.toContain(gone)
    }
  })

  it('执行只有一条路：`executeToolStep` 内一对一调 `actionExec.runStep`（绑定形态）', () => {
    expect(FG.match(/actionExec\.runStep\(/g) ?? [], 'runStep 只许在宿主的 executeToolStep 里').toHaveLength(1)
    expect(FG).toMatch(/actionExec\.runStep\(s, ask, \{ \.\.\.actionScope\(null\), turnIndex \}\)/)
    expect(DOCK, '对话坞不再直调 runStep').not.toContain('actionExec.runStep(')
    // C11.3：循环在 agentTurn，但执行仍只经宿主注入的同一个 runStep 委托
    expect(TURN.match(/deps\.runStep\(s, ask\)/g) ?? [], '循环里只许一处 runStep 委托').toHaveLength(1)
    expect(FG).toMatch(/runStep: \(s, ask\) => executeToolStep\(s, ask\)/)
  })

  it('B1：UI 不再持有写入口 / 执行器 / MCP 直调；`@@act` 只经 actionExec.apply', () => {
    for (const gone of ['toolRunner', 'writeAction(', 'createToolExecutor(', 'routeToolCall(', 'mcpExec.callTool(']) {
      expect(DOCK, `对话框不该再出现 ${gone}`).not.toContain(gone)
    }
    expect(DOCK.match(/actionExec\.apply\(/g) ?? [], '照做只许经 App 级执行服务').toHaveLength(1)
    expect(DOCK).toMatch(/actionExec\.apply\(a, writeScope\)/)
  })

  it('ask 回调是唯一问法：先落 pending，批准后回 running', () => {
    expect(TURN, '等答案之前把这一步落到 pending').toMatch(/setToolStepState\(idx, s\.id, 'pending'\)/)
    expect(TURN, '批准之后回到 running 再执行').toMatch(/setToolStepState\(idx, s\.id, 'running'\)/)
    expect(TURN.match(/await run\.waitApproval\(/g) ?? [], '等待答案只许有一处调用').toHaveLength(1)
  })
})

describe('其他组件不得持有执行通道（源码守卫）', () => {
  const dir = resolve(__dirname, '../../src/vue/components')
  const others = readdirSync(dir)
    .filter((f) => f.endsWith('.vue') && f !== 'ChatDock.vue')
    .map((f) => ({ f, src: readFileSync(resolve(dir, f), 'utf8') }))

  it('除对话坞外，没有组件直接调用写入口 / MCP 通道 / 执行器', () => {
    for (const { f, src } of others) {
      for (const gone of ['mcpExec.callTool(', 'toolRunner.runStep(', 'applyAction(', 'writeAction(']) {
        expect(src, `${f} 不该出现 ${gone}`).not.toContain(gone)
      }
    }
  })
})

describe('唯一执行路由（C2.1 / C2.2）：判定 → 审批 → 执行 → 结算都在这一层', () => {
  type Apply = ApplyActionFn
  const step = (name: string, args: unknown = { text: '买牛奶' }) => ({ id: 'c1', name, args })
  const MCP_ECHO = async () => ({ text: '回声：你好', isError: false, truncated: false })

  function makeRunner(
    over: {
      route?: ToolRouteLike
      apply?: Apply
      mcp?: (serverId: string, tool: string, args: Record<string, unknown>) => Promise<McpCallResult>
      deny?: boolean
      askThrows?: boolean
    } = {},
  ) {
    const applied: AiAction[] = []
    const mcpCalls: Array<{ serverId: string; tool: string; args: Record<string, unknown> }> = []
    const asked: string[] = []
    const routed: string[] = []
    const runner = createToolExecutor({
      route: (name) => {
        routed.push(name)
        return over.route ?? { kind: 'local' }
      },
      actionCtx: () => ({ moduleIds: [], docIds: [], skillIds: [], titles: [] }) as unknown as ActionContext,
      apply: (a) => {
        applied.push(a)
        return (over.apply ?? (() => '已加：买牛奶'))(a)
      },
      mcpCall: (serverId, tool, args) => {
        mcpCalls.push({ serverId, tool, args })
        return (over.mcp ?? MCP_ECHO)(serverId, tool, args)
      },
    })
    const ask = async (s: { name: string }): Promise<boolean> => {
      asked.push(s.name)
      if (over.askThrows) throw new Error('UI 没接上')
      return !over.deny
    }
    return { runner, applied, mcpCalls, asked, routed, ask }
  }

  it('本地：直接跑同一道校验闸门 + 写入口，结果截断后回填', async () => {
    const { runner, applied, asked, routed, ask } = makeRunner()
    const r = await runner.runStep(step('todo_add'), ask)
    expect(r).toMatchObject({ id: 'c1', name: 'todo_add', ok: true, error: null })
    expect(r.source, 'S1：本机内置工具的来源').toBe('builtin')
    expect(r.result).toContain('已加：买牛奶')
    expect(r.action).toEqual({ type: 'todo.add', text: '买牛奶' })
    expect(applied).toHaveLength(1)
    expect(applied[0]).toMatchObject({ type: 'todo.add', text: '买牛奶' })
    // 写工具：先问一次；判定与执行用的是同一条路由（每步只取一次 route）
    expect(asked).toEqual(['todo_add'])
    expect(routed).toEqual(['todo_add'])
    expect(r.target, '读类 / 裸字符串入口不带目标').toBeUndefined()
  })

  it('F-21：写入口给出结构化结果时，真实目标随 ToolResult 透传', async () => {
    const { runner, ask } = makeRunner({
      apply: () => ({ value: '已加：买牛奶', target: { kind: 'todo', id: 't9', card: 'todo' } }),
    })
    const r = await runner.runStep(step('todo_add'), ask)
    expect(r.ok).toBe(true)
    expect(r.result).toContain('已加：买牛奶')
    expect(r.target).toEqual({ kind: 'todo', id: 't9', card: 'todo' })
  })

  it('只读工具：**不问**直接执行（context.read 自动）', async () => {
    const { runner, asked, routed, ask } = makeRunner()
    const r = await runner.runStep(step('context_read', {}), ask)
    expect(asked).toHaveLength(0)
    expect(routed).toEqual(['context_read'])
    expect(r.ok).toBe(true)
  })

  it('拒绝：一问就停 —— 写入口一次都不调，回喂 TOOL_DENY_TEXT', async () => {
    const { runner, applied, asked, ask } = makeRunner({ deny: true })
    const r = await runner.runStep(step('todo_add'), ask)
    expect(asked).toEqual(['todo_add'])
    expect(applied).toHaveLength(0)
    expect(r).toMatchObject({ ok: false, result: null, truncated: false })
    expect(r.error).toBe(TOOL_DENY_TEXT)
    expect(r.action, '拒绝不产生动作 / 产物').toBeUndefined()
  })

  it('MCP 拒绝：连 IPC 都不发（不是"发了再取消"）', async () => {
    const { runner, mcpCalls, ask } = makeRunner({
      route: { kind: 'mcp', serverId: 's1', tool: 'echo' },
      deny: true,
    })
    const r = await runner.runStep(step('echo'), ask)
    expect(mcpCalls).toHaveLength(0)
    expect(r.error).toBe(TOOL_DENY_TEXT)
    expect(r.source, 'S1：被拒的 MCP 调用仍标外部来源').toBe('mcp')
  })

  it('问的回调抛错：按拒绝处理（不冒异常、不执行）', async () => {
    const { runner, applied, ask } = makeRunner({ askThrows: true })
    const r = await runner.runStep(step('todo_add'), ask)
    expect(applied).toHaveLength(0)
    expect(r.error).toBe(TOOL_DENY_TEXT)
    expect(r.source, 'S1：被拒的本机写工具仍标本机来源').toBe('builtin')
  })

  it('本地：校验不过（未知工具）⇒ 人话失败，写入口零调用', async () => {
    const { runner, applied, ask } = makeRunner()
    const r = await runner.runStep(step('nope'), ask)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('没有提供')
    expect(applied).toHaveLength(0)
    expect(r.source, 'S1：本地校验失败也带路由来源').toBe('builtin')
  })

  it('未知路由：先按最严问一次；允许后仍走校验闸门（未知工具名拒收）', async () => {
    const { runner, applied, asked, ask } = makeRunner({ route: { kind: 'unknown' } })
    const r = await runner.runStep(step('whatever'), ask)
    expect(asked).toEqual(['whatever'])
    expect(applied).toHaveLength(0)
    expect(r.ok).toBe(false)
    expect(r.source, 'S1：未知路由不冒充任何来源').toBeUndefined()
  })

  it('本地：写入口抛错 ⇒ 折成失败（不冒出异常）', async () => {
    const { runner, ask } = makeRunner({
      apply: () => {
        throw new Error('版面上没有这张卡')
      },
    })
    const r = await runner.runStep(step('todo_add'), ask)
    expect(r).toMatchObject({ ok: false })
    expect(r.error).toContain('版面上没有这张卡')
  })

  it('本地：写入口不返回文案（void）⇒ 成功行但没有结果文本', async () => {
    const { runner, ask } = makeRunner({ apply: () => undefined })
    const r = await runner.runStep(step('todo_add'), ask)
    expect(r).toMatchObject({ ok: true, result: null, error: null, truncated: false })
  })

  it('本地：超长结果走 truncateResult，truncated 如实置真', async () => {
    const { runner, ask } = makeRunner({ apply: () => 'x'.repeat(TOOL_RESULT_MAX + 50) })
    const r = await runner.runStep(step('todo_add'), ask)
    expect(r.ok).toBe(true)
    expect(r.truncated).toBe(true)
  })

  it('MCP：参数先做纯 JSON 快照（不是 Proxy），成功走 mcpResultLine 的同一句话', async () => {
    let seen: Record<string, unknown> | null = null
    const { runner, mcpCalls, ask } = makeRunner({
      route: { kind: 'mcp', serverId: 's1', tool: 'echo' },
      mcp: async (_s, _t, args) => {
        seen = args
        return { text: '回声：你好', isError: false, truncated: false }
      },
    })
    const args = { text: '在途调用' }
    const r = await runner.runStep(step('echo', args), ask)
    expect(r).toMatchObject({ ok: true, error: null, truncated: false })
    expect(r.source, 'S1：MCP 结果的来源').toBe('mcp')
    expect(r.result).toContain('回声：你好')
    expect(r.action, 'MCP 工具不产生本地动作 / 产物').toBeUndefined()
    expect(seen).toEqual({ text: '在途调用' })
    // 快照与入参不是同一个对象（模型对象后续怎么变都不影响已发出的这次调用）
    expect(seen).not.toBe(args)
    expect(mcpCalls).toHaveLength(1)
  })

  it('MCP：工具自己报错（isError）⇒ 失败行是「名：失败（原因）」', async () => {
    const { runner, ask } = makeRunner({
      route: { kind: 'mcp', serverId: 's1', tool: 'echo' },
      mcp: async () => ({ text: 'boom', isError: true, truncated: false }),
    })
    const r = await runner.runStep(step('echo'), ask)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('失败')
    expect(r.error).toContain('boom')
    expect(r.source).toBe('mcp')
  })

  it('MCP：连不上（抛）⇒ 只回稳定文案，**本机路径 / 异常原文不回喂**（security I-2）', async () => {
    const { runner, ask } = makeRunner({
      route: { kind: 'mcp', serverId: 's1', tool: 'echo' },
      mcp: async () => {
        throw new Error('启动失败（命令 C:\\Users\\alice\\AppData\\node.exe）：MCP_OFFLINE')
      },
    })
    const r = await runner.runStep(step('echo'), ask)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('echo')
    expect(r.error).toContain(MCP_TRANSPORT_FAIL_TEXT)
    expect(r.source).toBe('mcp')
    // 明细出机器就是泄漏（会进回喂消息与历史）—— 逐项钉住
    expect(r.error).not.toContain('C:\\')
    expect(r.error).not.toContain('alice')
    expect(r.error).not.toContain('MCP_OFFLINE')
  })

  it('MCP：策略拒绝（MCP_POLICY: 前缀）⇒ 透传安全人话，不折成传输失败', async () => {
    const { runner, ask } = makeRunner({
      route: { kind: 'mcp', serverId: 's1', tool: 'delete_all' },
      mcp: async () => {
        throw new Error(`${MCP_POLICY_PREFIX}「文件服务」没有广告工具「delete_all」；先刷新工具清单`)
      },
    })
    const r = await runner.runStep(step('delete_all'), ask)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('没有广告工具')
    expect(r.error).toContain('delete_all')
    // 前缀只给机器看，不进回喂；也不能被当成"连不上"
    expect(r.error).not.toContain(MCP_POLICY_PREFIX)
    expect(r.error).not.toContain(MCP_TRANSPORT_FAIL_TEXT)
  })

  it('MCP：原生确认拒绝（MCP_DENY: 前缀）⇒ 透传固定人话，不折成传输失败', async () => {
    const { runner, ask } = makeRunner({
      route: { kind: 'mcp', serverId: 's1', tool: 'read_file' },
      mcp: async () => {
        throw new Error(`${MCP_DENY_PREFIX}用户在原生确认里拒绝了这次 MCP 调用（没有执行）`)
      },
    })
    const r = await runner.runStep(step('read_file'), ask)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('拒绝了这次 MCP 调用')
    expect(r.error).not.toContain(MCP_DENY_PREFIX)
    expect(r.error).not.toContain(MCP_TRANSPORT_FAIL_TEXT)
  })

  it('MCP：参数快照失败（循环引用 / 超 64 KiB）⇒ 不发 IPC，按失败落账', async () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    const bad = makeRunner({ route: { kind: 'mcp', serverId: 's1', tool: 'echo' } })
    const r1 = await bad.runner.runStep(step('echo', circular), bad.ask)
    expect(r1.ok).toBe(false)
    expect(r1.error).toBe(MCP_ARGS_BAD_TEXT)
    expect(bad.mcpCalls).toHaveLength(0)

    const huge = makeRunner({ route: { kind: 'mcp', serverId: 's1', tool: 'echo' } })
    const r2 = await huge.runner.runStep(step('echo', { text: 'x'.repeat(MCP_ARGS_MAX_BYTES + 10) }), huge.ask)
    expect(r2.ok).toBe(false)
    expect(r2.error).toBe(MCP_ARGS_BAD_TEXT)
    expect(huge.mcpCalls).toHaveLength(0)
  })

  it('apply 原样转交（@@act 批处理走同一写入口，首败即停由 runActions 保证）', () => {
    const apply = () => 'ok'
    const runner = createToolExecutor({
      route: () => ({ kind: 'local' }),
      actionCtx: () => ({ moduleIds: [], docIds: [], skillIds: [], titles: [] }) as unknown as ActionContext,
      apply,
      mcpCall: MCP_ECHO,
    })
    expect(runner.apply).toBe(apply)
  })

  it('snapshotArgs：非对象按「没给参数」；失败形态返回 null（不许回落 {}）；嵌套对象是深拷贝', () => {
    expect(snapshotArgs(null)).toEqual({})
    expect(snapshotArgs('文本')).toEqual({})
    expect(snapshotArgs([1, 2])).toEqual({})
    // JSON 往返后是字符串（不是对象）：快照失败，必须让调用方按失败处理
    expect(snapshotArgs(new Date(0))).toBeNull()
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(snapshotArgs(circular)).toBeNull()
    expect(snapshotArgs({ text: 'x'.repeat(MCP_ARGS_MAX_BYTES + 10) })).toBeNull()
    const src = { a: { b: 1 } }
    const snap = snapshotArgs(src)
    expect(snap).toEqual({ a: { b: 1 } })
    src.a.b = 2
    expect(snap).toEqual({ a: { b: 1 } })
  })
})
