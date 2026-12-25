/**
 * B1：动作执行的**非 UI 服务**（2026-12-05）。
 *
 * 这一层接管原来长在 `ChatDock.vue` 里的三件事：
 * 1. **校验上下文**（`actionCtx`）—— 版面 / 资料 / 技能 / 标题清单；
 * 2. **唯一写入口**（`apply`）—— 提议「照做」与原生工具调用共用；
 * 3. **工具路由装配**（`runStep`）—— 本地 / MCP / 未知名的唯一执行器在这里构造。
 *
 * 组件从此只传「这一轮是谁」：会话 id、本轮 task id、`@@act` 的批次 task id，
 * 以及当轮工具路由表。执行代码与 store 写路径都不再住在 `.vue` 里 —— 这是 B 方案
 * （App 拥有前台 turns / 任务 / 工具循环）的硬前置，也是「UI 层不持执行工具」的
 * 最小结构落点。
 *
 * 边界：
 * - 不 import 任何组件；不碰 turns / DOM / 焦点 / 滚动。
 * - 任务账本的**记账**（trace / artifact / 计划状态）仍由调用方做：这里只执行动作，
 *   并返回读类动作的产出。这样服务可以同时服务前台与将来的后台宿主。
 * - 失败一律 `throw`（与既有写入口同一条契约）：调用方决定是首败即停还是转成 `ok:false`。
 */
import * as E from '@levango7/engine'
import { cardChoices } from './aiChat'
import { localDay } from './reminders'
import {
  habitOf,
  stickyOf,
  todosOf,
  writeCountdown,
  writeHabit,
  writeSticky,
} from './instanceData'
import { pickCurrentTask, taskSummary } from './tasks'
import type { ActionContext, AiAction, ApplyOutcome } from './aiActions'
import { toolSpecs } from './aiActions'
import type { CardDataApi } from './cardData'
import type { ContextReaderApi } from './contextRead'
import type { KnowledgeApi } from './useKnowledge'
import type { MemoryApi } from './useMemory'
import type { SkillsApi } from './useSkills'
import type { TasksApi } from './useTasks'
import type { LayoutStore } from './store'
import { routeToolCall, type McpCallResult } from './mcpTools'
import { createToolExecutor, type ToolAsk, type ToolStepLike } from './toolExec'
import type { ToolResult } from './aiChat'

/** 一次动作执行归属（由调用方按本轮状态现读后传入）。 */
export interface ActionScope {
  /** 本轮 / 本次动作所属会话；`streamConv ?? sessions.activeId` 的口径。 */
  conversationId: string | null
  /** 本轮任务 id（`beginTask` 立、`settleCurrentTask` 清）。 */
  taskId: string | null
  /** `@@act` 批处理的 task id；工具路径为 null。 */
  actTaskId: string | null
}

/** 工具执行还要带上当轮路由表（`prepareTurnTools` 与清单一同生命周期）。 */
export interface ActionToolScope extends ActionScope {
  turnIndex: ReadonlyMap<string, string>
}

export interface ActionExecDeps {
  store: LayoutStore
  cardData: CardDataApi
  /** F-21：`entries` 用来在写入后取回新记忆的真实 id（目标账本要 id，不猜标签） */
  memory: Pick<MemoryApi, 'add' | 'entries'>
  knowledge: Pick<KnowledgeApi, 'add' | 'docs'>
  skills: Pick<SkillsApi, 'add' | 'skills'>
  contextReader: Pick<ContextReaderApi, 'read'>
  tasks: TasksApi | null
  /** MCP 唯一通道（App 级 `mcpExecution.callTool`） */
  mcpCall: (serverId: string, tool: string, args: Record<string, unknown>) => Promise<McpCallResult>
}

export interface ActionExecApi {
  /** 动作 / 工具调用共用的校验上下文 */
  actionCtx(): ActionContext
  /** 唯一写入口（提议「照做」逐条走它；原生工具经 `runStep` 也走它）；F-36 起异步 */
  apply(a: AiAction, scope: ActionScope): Promise<ApplyOutcome>
  /** 一步工具调用：判定 → 审批 → 执行 → 结算全在 `toolExec` 里 */
  runStep(step: ToolStepLike, ask: ToolAsk, scope: ActionToolScope): Promise<ToolResult>
}

/** 写入前后对 id 集合求差：一次动作最多新增一条，新出现的那个就是目标 */
function addedIdOf<T extends { id: string }>(before: ReadonlySet<string>, after: readonly T[]): string | undefined {
  return after.find((x) => !before.has(x.id))?.id
}

function idsOf(list: readonly { id: string }[]): Set<string> {
  return new Set(list.map((x) => x.id))
}

/**
 * 执行一条**已校验**的动作，返回它的产出（读类动作才有）与真实目标（F-21）。
 *
 * 这是全仓唯一写入口：两条路各写一份，就会出现「照着做能撤销、工具做的撤不掉」
 * 那种最难查的分叉。卡片类 `write*` 都进内容历史；记忆 / 资料 / 技能走各自清单的
 * 存储（不进撤销栈）—— 既有取舍，不在这里替它们另造一层。
 *
 * 目标 id 只从**本次写入的真实返回 / 前后差**里取：拿不到就空着（例如数据在、
 * 那张卡已不在版面上），绝不按标签或顺序猜一个。
 */
async function applyAction(deps: ActionExecDeps, a: AiAction, scope: ActionScope): Promise<ApplyOutcome> {
  // 多实例定点：instanceId 先解析成板上那个 item 的 (module, instance)，找不到就如实报错
  const instId = 'instanceId' in a ? a.instanceId : undefined
  const inst = instId ? deps.store.doc.value.items.find((it) => it.id === instId) : undefined
  if (instId && !inst) throw new Error(`它想定点写到「${instId}」，但版面上没有这张卡（可能刚被删了）`)
  const mId = inst ? inst.module ?? inst.id : undefined
  /**
   * 这次写入落在哪张卡：定点写就是那张；没定点就是该模块的第一实例
   * （第一实例的 item id 就是模块 id）。模块卡没摆在版面上 ⇒ 空。
   */
  const cardOf = (module: string): string | undefined =>
    inst?.id ?? deps.store.doc.value.items.find((it) => it.id === module)?.id

  if (a.type === 'addCard') {
    const before = idsOf(deps.store.doc.value.items)
    deps.store.add(a.moduleId, 0, 0, a.variant)
    const id = addedIdOf(before, deps.store.doc.value.items)
    return id ? { target: { kind: 'card', id } } : {}
  }
  if (a.type === 'todo.add') {
    const id = deps.cardData.addTodo(a.text, mId, instId)
    const card = cardOf('todo')
    return id ? { target: { kind: 'todo', id, ...(card ? { card } : {}) } } : {}
  }
  if (a.type === 'ledger.add') {
    const id = deps.cardData.addLedger(a.date, a.cents, a.category, a.note ?? '', mId, instId)
    const card = cardOf('ledger')
    return id ? { target: { kind: 'ledger', id, ...(card ? { card } : {}) } } : {}
  }
  if (a.type === 'sticky.append') {
    // 追加不覆盖：便签是用户的原文，AI 只往上添
    const cur = stickyOf(deps.cardData.state, mId, instId)
    writeSticky(deps.cardData.state, mId, instId, cur ? `${cur}\n${a.text}` : a.text)
    const card = cardOf('sticky')
    return card ? { target: { kind: 'card', id: card } } : {}
  }
  if (a.type === 'countdown.set') {
    writeCountdown(deps.cardData.state, mId, instId, { label: a.label, date: a.date })
    const card = cardOf('countdown')
    return card ? { target: { kind: 'card', id: card } } : {}
  }
  if (a.type === 'habit.check') {
    // 幂等：今天已打过就不重复加
    const h = habitOf(deps.cardData.state, mId, instId)
    writeHabit(deps.cardData.state, mId, instId, {
      name: h.name,
      days: [...new Set([...h.days, localDay(new Date())])].sort(),
    })
    return {}
  }
  if (a.type === 'todo.done') {
    // 勾掉这张卡**第一条没做完**的待办；全做完 = 目标已达成，安静成功
    const open = todosOf(deps.cardData.state, mId, instId).find((t) => !t.done)
    if (open) deps.cardData.toggleTodo(open.id, mId, instId)
    return {}
  }
  if (a.type === 'todo.done_many' || a.type === 'habit.check_many') {
    // 批量：titles 已在纯层折成 instanceIds；id 可能是实例 id 也可能是模块 id
    const today = localDay(new Date())
    for (const cardId of a.instanceIds) {
      const it = deps.store.doc.value.items.find((x) => x.id === cardId)
      const oneId = it?.id
      const oneM = it ? it.module ?? it.id : cardId
      if (a.type === 'todo.done_many') {
        const open = todosOf(deps.cardData.state, oneM, oneId).find((t) => !t.done)
        if (open) deps.cardData.toggleTodo(open.id, oneM, oneId)
      } else {
        const h = habitOf(deps.cardData.state, oneM, oneId)
        if (!h.days.includes(today)) {
          writeHabit(deps.cardData.state, oneM, oneId, {
            name: h.name,
            days: [...h.days, today].sort(),
          })
        }
      }
    }
    return {}
  }
  if (a.type === 'memory.add') {
    // M1：来源由写入口写明（对话里 AI 提议、用户点头）；旧入口不传 = 未记录
    const before = idsOf(deps.memory.entries.value)
    const rejected = await deps.memory.add(a.text, { source: 'agent' })
    if (rejected.length) throw new Error(rejected.join('；'))
    // 判重拒收在上面就抛了；走到这里必然新增了一条，差分拿得到它的 id
    const id = addedIdOf(before, deps.memory.entries.value)
    return id ? { target: { kind: 'memory', id } } : {}
  }
  if (a.type === 'knowledge.add') {
    // 走资料自己的入库闸门；拒收理由逐条回给回喂那条消息
    const before = idsOf(deps.knowledge.docs.value)
    const rejected = await deps.knowledge.add([{ name: a.name, text: a.text }])
    if (rejected.length) throw new Error(rejected.join('；'))
    const id = addedIdOf(before, deps.knowledge.docs.value)
    return id ? { target: { kind: 'knowledge', id } } : {}
  }
  if (a.type === 'skill.add') {
    // 同款：技能闸门在 addSkills 里
    const before = idsOf(deps.skills.skills.value)
    const rejected = await deps.skills.add([{ name: a.name, text: a.text }])
    if (rejected.length) throw new Error(rejected.join('；'))
    const id = addedIdOf(before, deps.skills.skills.value)
    return id ? { target: { kind: 'skill', id } } : {}
  }
  if (a.type === 'context.read') {
    return { value: deps.contextReader.read(a) }
  }
  if (a.type === 'task.current') {
    // A1 只读：**有本轮 task id 就只认 id**（actTaskId 优先），不被同会话的新任务顶替；
    // 没有 id 的自动续轮才回落到会话。id 指向的任务已删 ⇒ 如实说没了，不改读别的任务。
    const list = deps.tasks?.tasks.value ?? []
    const wanted = scope.actTaskId ?? scope.taskId
    const byId = pickCurrentTask(wanted, list)
    const found =
      byId ??
      (!wanted && scope.conversationId && deps.tasks
        ? deps.tasks.findByConversation(scope.conversationId)
        : undefined)
    if (!found && wanted) return { value: '这一轮的任务已不存在（可能刚被删除）；不会改读别的任务' }
    return { value: taskSummary(found) }
  }
  // task.plan：C5 计划写任务账本，不写用户卡片内容。同上：有本轮 id 就只认 id；
  // 旧提议绝不能因为「同一会话又建了新任务」把计划写进新任务。
  const wanted = scope.actTaskId ?? scope.taskId
  const byId = pickCurrentTask(wanted, deps.tasks?.tasks.value ?? [])
  const found =
    byId ??
    (!wanted && scope.conversationId && deps.tasks
      ? deps.tasks.findByConversation(scope.conversationId)
      : undefined)
  if (!found || !deps.tasks) {
    if (wanted) throw new Error('这一轮的任务已不存在（可能刚被删除），计划不能写到别的任务上')
    throw new Error('这条会话还没有任务，计划无处可放')
  }
  deps.tasks.setPlan(found.id, a.steps)
  return { value: `计划已更新（${a.steps.length} 步）` }
}

/** 造一个 App 级动作执行服务。 */
export function createActionExec(deps: ActionExecDeps): ActionExecApi {
  const localToolNames = toolSpecs().map((t) => t.name)

  const actionCtx = (): ActionContext => ({
    moduleIds: deps.store.reg.map((m) => m.id),
    today: localDay(new Date()),
    instances: deps.store.doc.value.items.map((it) => ({ id: it.id, module: it.module ?? it.id })),
    docIds: deps.knowledge.docs.value.map((d) => d.id),
    skillIds: deps.skills.skills.value.map((x) => x.id),
    titles: cardChoices(deps.store.doc.value.items, (m) => E.findModule(deps.store.reg, m)?.title ?? m).map(
      (c) => ({
        title: c.label,
        moduleId: c.module,
        ...(c.id !== c.module ? { instanceId: c.id } : {}),
      }),
    ),
  })

  return {
    actionCtx,
    apply(a, scope) {
      return applyAction(deps, a, scope)
    },
    runStep(step, ask, scope) {
      // 每步构造一次执行器：`apply` 闭包必须捕获**本次** scope，不能把 scope 存成
      // 服务级可变状态（两轮/两个宿主同时跑时会串账）。构造本身无 IO，代价可忽略。
      const runner = createToolExecutor({
        route: (name) => routeToolCall(name, localToolNames, scope.turnIndex),
        actionCtx,
        apply: (a) => applyAction(deps, a, scope),
        mcpCall: deps.mcpCall,
      })
      return runner.runStep(step, ask)
    },
  }
}
