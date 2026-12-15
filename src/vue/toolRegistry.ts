/**
 * 工具注册表（2026-11-30，C1；正本 `docs/design/AGENT-APP-PIVOT.md` §3.3 / §四 C1）。
 *
 * 为什么要有这张表：此前「工具」这个概念散在三处 —— 动作白名单与下发清单在
 * `aiActions.ts`（`TOOL_NAME_OF` / `TOOL_DESC_OF` / `toolSpecs`），界面人话在
 * `aiChat.ts`（`TOOL_LABELS`），MCP 动态工具在 `mcpTools.ts`。加一个工具要改三遍，
 * 而 C2 的审批闸门还需要回答「这个工具是读还是写、要不要每次确认」—— 那三处都没有答案。
 *
 * 这一层只做一件事：**一条工具一条记录**。它是元数据的唯一真相；`toolSpecs()` 与
 * `TOOL_LABELS` 都变成它的投影。
 *
 * 三条纪律：
 * 1. **下发形状只放三字段**（`name` / `description` / `parameters`）—— 多一个字节都会
 *    进请求体；wire 由 `toolSpecs.golden.json` 逐字节钉住，**任何变更都必须是有意的**
 *    （同步审查夹具 diff），不是顺手改。
 * 2. **不执行**：这里没有 invoke、没有写入口、没有计时器。执行仍在 `aiActions` 的校验
 *    闸门与组件层（C2 才把它们收进唯一路由）。
 * 3. **风险分类穷尽**：内置工具每条要么 read、要么 write；MCP 动态工具一律 unknown ——
 *    不让「没想过」的工具默认落进任何一侧。
 */

/** 下发给模型的工具形状（OpenAI `tools[].function` 的本地镜像）。**只放这三字段。** */
export interface ToolSpecLite {
  name: string
  description: string
  parameters: Record<string, unknown>
}

/** 风险：读（不改用户数据）/ 写（会改）/ 未知（MCP 动态工具，未分类） */
export type ToolRisk = 'read' | 'write' | 'unknown'
/** 审批：自动执行 / 每次都要用户点头。C1 只做**分类**，闸门本身在 C2 落地。 */
export type ToolApproval = 'auto' | 'always'
/** 来源：内置动作 / 外部服务（MCP） */
export type ToolSource = 'builtin' | 'mcp'
/** 执行归属：本机产品数据（local）/ 外部服务（mcp）。未来节点执行再扩。 */
export type ToolExecutor = 'local' | 'mcp'

export interface ToolEntry {
  /** 下发给模型的名字（`^[a-zA-Z0-9_-]{1,64}$`） */
  wireName: string
  /** 内置工具的 `AiAction['type']`；MCP 动态工具没有（只有 `MCP_TOOL_META` 那组元数据） */
  actionType?: string
  /** 界面人话（`aiChat.ts` 的 `TOOL_LABELS` 由它派生） */
  label: string
  /** 描述（同时是下发给模型的 description 与界面说明） */
  description: string
  /** JSON Schema（下发给模型的 parameters；MCP 为服务给的 inputSchema） */
  parameters: Record<string, unknown>
  source: ToolSource
  executor: ToolExecutor
  risk: ToolRisk
  approval: ToolApproval
}

/** 静态表里的一条：**动作类型必有**（MCP 动态工具不进这张表，只用 `MCP_TOOL_META`） */
export interface BuiltinToolEntry extends ToolEntry {
  actionType: string
}

/** 下发给模型的形状：**只投影三字段**，顺序即清单顺序 */
export function builtinToolSpecs(entries: readonly ToolEntry[] = TOOL_ENTRIES): ToolSpecLite[] {
  return entries.map(({ wireName, description, parameters }) => ({
    name: wireName,
    description,
    parameters,
  }))
}

/** 按 wire 名查一条（内置清单内查找；MCP 动态工具不在表里） */
export function toolEntryOf(wireName: string): ToolEntry | undefined {
  return TOOL_ENTRIES.find((e) => e.wireName === wireName)
}

/**
 * S1：工具名 → 来源。**内置表优先**（与 `routeToolCall` 的本地优先同序 —— 同名 MCP 工具
 * 本来就不会进下发表）；只有本轮 MCP 索引里确实存在的名字才算 `mcp`；未知回 `null`，
 * 不冒充任何一侧。时间线徽标与回喂前缀都从这一处取，避免三处各判一套。
 */
export function toolSourceOf(
  wireName: string,
  mcpNames?: { has(name: string): boolean },
): ToolSource | null {
  if (toolEntryOf(wireName)) return 'builtin'
  return mcpNames?.has(wireName) ? 'mcp' : null
}

/** 按动作类型查一条（`@@act` 那条路：动作类型 → 工具） */
export function toolEntryOfAction(actionType: string): ToolEntry | undefined {
  return TOOL_ENTRIES.find((e) => e.actionType === actionType)
}

/**
 * MCP 动态工具的元数据（同一套分类，但名字与 schema 由服务给，不进静态表）：
 * **来源 mcp、执行在 mcp、风险 unknown、审批 always** —— C2 的闸门按这一组取值。
 */
export const MCP_TOOL_META = {
  source: 'mcp',
  executor: 'mcp',
  risk: 'unknown',
  approval: 'always',
} as const satisfies Pick<ToolEntry, 'source' | 'executor' | 'risk' | 'approval'>

/** 参数片段：卡实例 id / 按标题定点（与引入注册表之前逐字相同） */
const id = { type: 'string', description: '卡实例 id（多实例时定点到某一实例；从 context.read 的清单里抄）' }
const title = { type: 'string', description: '按标题定点（标签从 context.read 的清单里抄，要一字不差；与 id 类参数只能给一个）' }

/** 只读动作（不写用户数据）；其余动作都会写 */
const READ_ACTIONS: ReadonlySet<string> = new Set(['context.read', 'task.current'])

/** 造一条内置工具记录（下发的 `parameters` 就是这里拼出来的对象） */
function entry(
  actionType: string,
  wireName: string,
  label: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[] = [],
): BuiltinToolEntry {
  return {
    wireName,
    actionType,
    label,
    description,
    parameters: { type: 'object', properties, required },
    source: 'builtin',
    executor: 'local',
    // 只读动作清单在上一行；登记表测试按这条兜底
    risk: READ_ACTIONS.has(actionType) ? 'read' : 'write',
    approval: READ_ACTIONS.has(actionType) ? 'auto' : 'always',
  }
}

/**
 * 内置工具清单 —— **顺序即下发顺序**（`toolSpecs()` 逐字节钉住）。
 * 加一个动作 = 这里加一条 + `aiActions.ts` 加一个 case + 测试；缺一处都会被登记表测试咬出来。
 */
export const TOOL_ENTRIES: readonly BuiltinToolEntry[] = [
  entry(
    'addCard',
    'add_card',
    '摆一张卡',
    '把一张卡摆上版面；moduleId 必须是已装卡片的 id，variant 可选；也可以用 title 按标题定点。',
    {
      title,
      moduleId: { type: 'string', description: '要摆的卡 id（必须是已装卡片）' },
      variant: { type: 'string', description: '卡片变体（可选，卡侧不认识就自己兜底）' },
    },
    ['moduleId'],
  ),
  entry(
    'todo.add',
    'todo_add',
    '加一条待办',
    '往待办里加一条；正文最多 200 字；多实例可用 instanceId 定点，也可以用 title 按标题定点。',
    {
      text: { type: 'string', description: '待办正文' },
      instanceId: id,
      title,
    },
    ['text'],
  ),
  entry(
    'ledger.add',
    'ledger_add',
    '记一笔账',
    '记一笔账；金额用正整数分（12.34 元写成 1234），分类必填、日期写 YYYY-MM-DD，缺省今天；多实例可用 instanceId 定点，也可以用 title 按标题定点。',
    {
      cents: { type: 'integer', description: '金额，正整数分（12.34 元 = 1234）' },
      category: { type: 'string', description: '分类，最多 20 字' },
      note: { type: 'string', description: '备注（可选，最多 200 字）' },
      date: { type: 'string', description: '日期 YYYY-MM-DD（可选，缺省今天）' },
      instanceId: id,
      title,
    },
    ['cents', 'category'],
  ),
  entry(
    'sticky.append',
    'sticky_append',
    '往便签里加一段',
    '往便签里追加一段（不覆盖原有内容）；正文最多 200 字；多实例可用 instanceId 定点，也可以用 title 按标题定点。',
    {
      text: { type: 'string', description: '要追加的那一段' },
      instanceId: id,
      title,
    },
    ['text'],
  ),
  entry(
    'countdown.set',
    'countdown_set',
    '设一张倒数日',
    '设一张倒数日；名字最多 20 字，日期必须写成 YYYY-MM-DD；多实例可用 instanceId 定点，也可以用 title 按标题定点。',
    {
      label: { type: 'string', description: '倒数日名字，最多 20 字' },
      date: { type: 'string', description: '目标日期 YYYY-MM-DD' },
      instanceId: id,
      title,
    },
    ['label', 'date'],
  ),
  // 没有必填字段：打今天的卡不需要参数
  entry('habit.check', 'habit_check', '给习惯卡打卡', '给习惯卡打上今天的卡；多实例用 instanceId 定点，不给就写第一张；也可以用 title 按标题定点。', {
    instanceId: id,
    title,
  }),
  entry('memory.add', 'memory_add', '记住一件事', '记住一件关于用户的事（跨对话有效，用户可在设置里删）；正文最多 200 字。', {
    text: { type: 'string', description: '要记住的那件事' },
  }, ['text']),
  entry(
    'knowledge.add',
    'knowledge_add',
    '新建一份资料',
    '新建一份资料（只增不改；名字最多 40 字、正文最多 2000 字；资料库里已有同名会被拒收）。',
    {
      name: { type: 'string', description: '资料名，最多 40 字（与已有资料同名会被拒收）' },
      text: { type: 'string', description: '资料正文，最多 2000 字' },
    },
    ['name', 'text'],
  ),
  entry(
    'skill.add',
    'skill_add',
    '存一条技能',
    '存一条技能（可复用的提示词模板；只增不改；名字最多 40 字、正文最多 1200 字；已有同名会被拒收）。',
    {
      name: { type: 'string', description: '技能名，最多 40 字（与已有技能同名会被拒收）' },
      text: { type: 'string', description: '技能正文（提示词模板），最多 1200 字' },
    },
    ['name', 'text'],
  ),
  entry(
    'context.read',
    'context_read',
    '看一眼卡片',
    '只读地看一眼版面清单 / 某张卡 / 一份资料 / 一条技能（moduleId / instanceId / moduleIds / query / docId / skillId / full），不改任何东西；也可以用 title 按标题定点到一张卡。',
    {
      moduleId: { type: 'string', description: '看这张卡（可选）' },
      instanceId: id,
      query: { type: 'string', description: '按内容找（可选，与读某一张互斥）' },
      moduleIds: { type: 'array', items: { type: 'string' }, description: '一次看一组卡（最多 5 张）' },
      docId: { type: 'string', description: '看这一份资料（可选，与读卡 / 搜索互斥；id 从 context.read 的清单抄）' },
      skillId: { type: 'string', description: '看这一条技能（可选，与读卡 / 搜索互斥；id 从 context.read 的清单抄）' },
      full: { type: 'boolean', description: '读全卡不截断（要配 moduleId / moduleIds / instanceId / docId / skillId）' },
      title,
    },
  ),
  entry('todo.done', 'todo_done', '勾掉一条待办', '勾掉一条待办；不给 id 就勾第一张上的；也可以用 title 按标题定点（要与 id 二选一）。', {
    instanceId: id,
    title,
  }),
  // 第四十一笔「跨卡批处理」：批量只收 titles（不收 id/title，避免半标题半 id 的歧义面）
  entry(
    'todo.done_many',
    'todo_done_many',
    '一次勾掉多条待办',
    '一次勾掉多条待办：给一组标题（titles，每个一字不差、≤ 8 个）—— 有一个对不上就整条不执行，不猜。',
    {
      titles: {
        type: 'array',
        items: { type: 'string' },
        description: '要勾掉的待办标题（每张一字不差，≤ 8 个；有一个对不上整条不执行，不猜）',
      },
    },
    ['titles'],
  ),
  entry(
    'habit.check_many',
    'habit_check_many',
    '一次给多个习惯打卡',
    '一次给多个习惯打上今天的卡：给一组标题（titles，每个一字不差、≤ 8 个）—— 有一个对不上就整条不执行，不猜。',
    {
      titles: {
        type: 'array',
        items: { type: 'string' },
        description: '要打卡的习惯标题（每张一字不差，≤ 8 个；有一个对不上整条不执行，不猜）',
      },
    },
    ['titles'],
  ),
  // A1（2026-12-01）：只读当前任务 —— 只看目标 / 状态 / 运行次数与最近一次状态，
  // 不读消息正文、不跨会话、不列全部任务（ARCHITECTURE §12.127）
  entry(
    'task.current',
    'task_current',
    '看一眼当前任务',
    '只读地看一眼当前这条任务：目标、状态、运行次数与最近一次运行的状态。不读消息正文，也不列别的会话。',
    {},
  ),
  // C5（2026-12-02）：任务计划 —— 写的是任务账本里的计划元数据，不写用户卡片内容；
  // 仍是 write / always：用户点「照做」或原生工具审批后才落账。
  entry(
    'task.plan',
    'task_plan',
    '更新任务计划',
    '给当前任务定计划或更新进度：steps 是 1–12 步，每步 title + 可选 status（todo / doing / done）。这是提案，用户确认后才落账。',
    {
      steps: {
        type: 'array',
        description: '计划步骤（1–12 步；标题不重复，状态可选）',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '这一步做什么（最多 120 字）' },
            status: { type: 'string', enum: ['todo', 'doing', 'done'], description: '步骤状态（可选，缺省 todo）' },
          },
          required: ['title'],
        },
      },
    },
    ['steps'],
  ),
]
