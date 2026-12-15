import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { toolNameOf, toolSpecs, type AiAction } from '../../src/vue/aiActions'
import {
  builtinToolSpecs,
  MCP_TOOL_META,
  TOOL_ENTRIES,
  toolEntryOf,
  toolEntryOfAction,
  toolSourceOf,
} from '../../src/vue/toolRegistry'

/**
 * 工具注册表（2026-11-30，C1）的判据。
 *
 * 三条主线：
 * 1. **wire 逐字节不变** —— 黄金夹具是**重构前**从原 `toolSpecs()` 抓的基线快照
 *    （`tests/vue/fixtures/toolSpecs.golden.json`）；注册表只要抄错一个字、挪一个顺序，
 *    这条当场红。
 * 2. **覆盖穷尽** —— 15 个动作 ↔ 15 条注册表项一一对应，没有孤儿 wire 名，
 *    也没有哪个动作漏登记（漏了模型就永远调不到它）。
 * 3. **风险分类穷尽** —— 每条非 read 即 write；`context.read` 与 `task.current` 是只读。
 */

const GOLDEN_RAW = readFileSync(resolve(__dirname, 'fixtures/toolSpecs.golden.json'), 'utf8')

/** 动作类型的显式全集（15 个）—— 与 `AiAction['type']` 手抄对照，正是为了让"漏一个"当场红 */
const ALL_ACTIONS: AiAction['type'][] = [
  'addCard',
  'todo.add',
  'ledger.add',
  'sticky.append',
  'countdown.set',
  'habit.check',
  'memory.add',
  'context.read',
  'knowledge.add',
  'skill.add',
  'todo.done',
  'todo.done_many',
  'habit.check_many',
  'task.current',
  'task.plan',
]

describe('wire 形状与基线逐字节相同', () => {
  it('toolSpecs() 序列化后与黄金夹具完全一致（顺序、描述、schema 一个字都不能动）', () => {
    expect(JSON.stringify(toolSpecs(), null, 2) + '\n').toBe(GOLDEN_RAW)
  })

  it('注册表投影 == toolSpecs()（同一份清单的两个入口）', () => {
    expect(builtinToolSpecs()).toEqual(toolSpecs())
    // 非默认参数的那条路也走一遍（投影是纯函数，传子集就该出子集）
    expect(builtinToolSpecs(TOOL_ENTRIES.slice(0, 2)).map((s) => s.name)).toEqual([
      TOOL_ENTRIES[0]!.wireName,
      TOOL_ENTRIES[1]!.wireName,
    ])
  })

  it('15 条，名字合法且不重复', () => {
    expect(TOOL_ENTRIES).toHaveLength(15)
    const names = TOOL_ENTRIES.map((e) => e.wireName)
    expect(new Set(names).size).toBe(names.length)
    for (const n of names) expect(n).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
  })

  it('每条都有 label 与非空描述；parameters 是 object schema 且 required ⊆ properties', () => {
    for (const e of TOOL_ENTRIES) {
      expect(e.label.trim(), `${e.wireName} 缺人话`).not.toBe('')
      expect(e.description.trim().length, `${e.wireName} 描述为空`).toBeGreaterThan(0)
      const p = e.parameters as { type?: string; properties?: Record<string, unknown>; required?: string[] }
      expect(p.type).toBe('object')
      expect(p.properties && typeof p.properties === 'object').toBe(true)
      for (const r of p.required ?? []) expect(Object.keys(p.properties ?? {})).toContain(r)
    }
  })
})

describe('覆盖穷尽：动作 ↔ 注册表一一对应', () => {
  it('15 个动作每个都恰好有一条注册表项', () => {
    for (const t of ALL_ACTIONS) {
      const hits = TOOL_ENTRIES.filter((e) => e.actionType === t)
      expect(hits, `动作 ${t} 的注册表条目数`).toHaveLength(1)
    }
  })

  it('注册表里没有孤儿 actionType（都在 15 个之内）', () => {
    for (const e of TOOL_ENTRIES) {
      expect(e.actionType, `${e.wireName} 缺 actionType`).toBeTruthy()
      expect(ALL_ACTIONS).toContain(e.actionType as AiAction['type'])
    }
  })

  it('toolNameOf 与注册表同源（抽样三条）', () => {
    expect(toolNameOf('addCard')).toBe(toolEntryOfAction('addCard')!.wireName)
    expect(toolNameOf('context.read')).toBe('context_read')
    expect(toolNameOf('habit.check_many')).toBe('habit_check_many')
  })
})

describe('风险与审批分类穷尽', () => {
  it('只读的是 context.read 与 task.current，其余全是写', () => {
    const reads = TOOL_ENTRIES.filter((e) => e.risk === 'read').map((e) => e.actionType)
    expect(reads).toEqual(['context.read', 'task.current'])
    for (const e of TOOL_ENTRIES) {
      expect(['read', 'write']).toContain(e.risk)
      if (e.risk === 'write') expect(['context.read', 'task.current']).not.toContain(e.actionType)
    }
  })

  it('审批取值与风险同步：read → auto，write → always', () => {
    for (const e of TOOL_ENTRIES) {
      expect(e.approval).toBe(e.risk === 'read' ? 'auto' : 'always')
    }
  })

  it('内置工具来源与执行归属都是本机（builtin / local）', () => {
    for (const e of TOOL_ENTRIES) {
      expect(e.source).toBe('builtin')
      expect(e.executor).toBe('local')
    }
  })

  it('MCP 动态工具的元数据：来源 mcp、执行 mcp、风险 unknown、审批 always', () => {
    expect(MCP_TOOL_META).toEqual({
      source: 'mcp',
      executor: 'mcp',
      risk: 'unknown',
      approval: 'always',
    })
  })
})

describe('查表入口', () => {
  it('按 wire 名 / 动作类型都能查到同一条', () => {
    const byWire = toolEntryOf('todo_add')
    const byAction = toolEntryOfAction('todo.add')
    expect(byWire).toBeTruthy()
    expect(byWire).toBe(byAction)
  })

  it('查不到返回 undefined（不猜）', () => {
    expect(toolEntryOf('nope')).toBeUndefined()
    expect(toolEntryOfAction('nope')).toBeUndefined()
  })

  it('S1 来源：内置优先、MCP 只认本轮索引、未知不冒充', () => {
    const mcp = new Set(['remote_x'])
    expect(toolSourceOf('todo_add', mcp)).toBe('builtin')
    expect(toolSourceOf('remote_x', mcp)).toBe('mcp')
    expect(toolSourceOf('nope', mcp)).toBeNull()
    // 同名冒充：名字在内置表里就按内置（与 routeToolCall 的本地优先同序）
    expect(toolSourceOf('todo_add', new Set(['todo_add']))).toBe('builtin')
    // 没有索引（关闭 MCP / 旧调用方）时，表外名字不猜
    expect(toolSourceOf('remote_x')).toBeNull()
  })
})
