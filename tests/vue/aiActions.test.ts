/**
 * 「AI 动手」纯函数层的钉子（改天换地第十二笔）。
 *
 * 这一层的输入是**模型写的文本** —— 最不可信的那种输入。测的重点 accordingly：
 * 宽容（围栏 / 空白 / 行中不算）、闸门（三条白名单各自的边界）、可见（坏行必须说人话）、
 * 执行（首败即停、失败不回滚已做的）。
 */
import { describe, expect, it } from 'vitest'
import {
  actionFromObject,
  actionFromToolCall,
  actionLabel,
  actionPrompt,
  actionResultLines,
  artifactOf,
  actionResultText,
  actionsNote,
  actStepStatuses,
  ACTION_BATCH_MAX,
  ACTION_CENTS_MAX,
  ACTION_DOC_NAME_MAX,
  ACTION_DOC_TEXT_MAX,
  ACTION_SKILL_TEXT_MAX,
  ACTION_MAX_PER_REPLY,
  ACTION_NOTE_MAX,
  ACTION_RESULT_MARK,
  ACTION_TEXT_MAX,
  ACTION_TITLE_MAX,
  isActionResult,
  parseActions,
  proposalLabels,
  runActions,
  runOneAction,
  stripActionLines,
  timelineRows,
  toolNameOf,
  toolResultText,
  toolSpecs,
  undoHint,
  type AiAction,
  type ActionContext,
} from '../../src/vue/aiActions'
import { TOOL_ENTRIES } from '../../src/vue/toolRegistry'

const ctx = (over: Partial<ActionContext> = {}): ActionContext => ({
  moduleIds: ['todo', 'sticky', 'ledger', 'clock'],
  today: '2026-11-09',
  ...over,
})

const act = (o: Record<string, unknown>): string => `@@act ${JSON.stringify(o)}`

describe('AI 动作：解析与剥行（最不可信的输入）', () => {
  it('没有动作行：clean 与原文一致（只整理尾空白），两边都空', () => {
    const text = '今天天气不错。\n\n要不要摆张卡？'
    const r = parseActions(text, ctx())
    expect(r.clean).toBe(text)
    expect(r.actions).toEqual([])
    expect(r.bad).toEqual([])
  })

  it('正文里的动作行被剥掉，正文顺序不变', () => {
    const text = ['先给你摆一张待办卡。', act({ type: 'addCard', moduleId: 'todo' }), '顺手加一条。'].join('\n')
    const r = parseActions(text, ctx())
    expect(r.clean).toBe('先给你摆一张待办卡。\n顺手加一条。')
    expect(r.actions).toEqual([{ type: 'addCard', moduleId: 'todo' }])
  })

  it('前缀宽容：行首空白与代码围栏都认', () => {
    const text = ['好的。', `  ${act({ type: 'todo.add', text: '买牛奶' })}  `, '```' + act({ type: 'todo.add', text: '取快递' }) + '```'].join('\n')
    const r = parseActions(text, ctx())
    expect(r.actions.map((a) => (a.type === 'todo.add' ? a.text : ''))).toEqual(['买牛奶', '取快递'])
    expect(r.bad).toEqual([])
  })

  it('行中的 @@act 不算动作（留在正文里）', () => {
    const text = '格式是 @@act {"type":"todo.add","text":"x"} 这样。'
    const r = parseActions(text, ctx())
    expect(r.actions).toEqual([])
    expect(r.clean).toBe(text)
  })

  it('坏 JSON / 不是对象 —— 进 bad 不抛', () => {
    const r = parseActions(['在。', '@@act {oops', '@@act [1,2]'].join('\n'), ctx())
    expect(r.actions).toEqual([])
    expect(r.bad).toHaveLength(2)
    expect(r.bad[0]).toContain('没看懂')
    expect(r.clean).toBe('在。')
  })

  it('未知动作 / 空 type —— 人话说"这一版还不会"', () => {
    const r = parseActions([act({ type: 'canvas.clear' }), act({})].join('\n'), ctx())
    expect(r.actions).toEqual([])
    expect(r.bad).toHaveLength(2)
    expect(r.bad[0]).toContain('还不会')
    expect(r.bad[0]).toContain('canvas.clear')
  })

  it('剥掉动作行后多余空行折叠；stripActionLines 与 clean 同口径', () => {
    const text = ['上面。', '', act({ type: 'todo.add', text: 'x' }), '', '', '下面。'].join('\n')
    const r = parseActions(text, ctx())
    expect(r.clean).toBe('上面。\n\n下面。')
    expect(stripActionLines(text)).toBe(r.clean)
  })
})

describe('AI 动作：三条白名单各自的闸门', () => {
  it('addCard：注册表里有的卡才让摆；variant 可选、不在也不报（卡侧自己兜底）', () => {
    const ok = parseActions(act({ type: 'addCard', moduleId: 'sticky', variant: 'big' }), ctx())
    expect(ok.actions).toEqual([{ type: 'addCard', moduleId: 'sticky', variant: 'big' }])
    const noId = parseActions(act({ type: 'addCard' }), ctx())
    expect(noId.bad[0]).toContain('没写 moduleId')
    const notExist = parseActions(act({ type: 'addCard', moduleId: 'nonexistent' }), ctx())
    expect(notExist.actions).toEqual([])
    expect(notExist.bad[0]).toContain('注册表里没有')
  })

  it('todo.add：空内容 / 超长 —— 不执行并列出来', () => {
    expect(parseActions(act({ type: 'todo.add', text: '  ' }), ctx()).bad[0]).toContain('没写内容')
    const long = parseActions(act({ type: 'todo.add', text: '字'.repeat(ACTION_TEXT_MAX + 1) }), ctx())
    expect(long.actions).toEqual([])
    expect(long.bad[0]).toContain('太长')
  })

  it('ledger.add：金额必须是正的整数分（12.34 元 = 1234）', () => {
    for (const cents of [0, -1, 12.34, ACTION_CENTS_MAX + 1, '1234']) {
      const r = parseActions(act({ type: 'ledger.add', cents, category: '餐饮' }), ctx())
      expect(r.actions, `cents=${String(cents)} 不该过`).toEqual([])
      expect(r.bad[0]).toContain('整数分')
    }
    const ok = parseActions(act({ type: 'ledger.add', cents: 1234, category: '餐饮' }), ctx())
    expect(ok.actions).toEqual([{ type: 'ledger.add', cents: 1234, category: '餐饮', date: '2026-11-09' }])
  })

  it('ledger.add：没写日期落今天；写了坏日期不执行；分类/备注各自封顶', () => {
    const withDate = parseActions(act({ type: 'ledger.add', cents: 1, category: 'a', date: '2026-01-31' }), ctx())
    expect(withDate.actions[0]).toMatchObject({ date: '2026-01-31' })
    const badDate = parseActions(act({ type: 'ledger.add', cents: 1, category: 'a', date: '一月三十一' }), ctx())
    expect(badDate.actions).toEqual([])
    expect(badDate.bad[0]).toContain('YYYY-MM-DD')
    const noCat = parseActions(act({ type: 'ledger.add', cents: 1 }), ctx())
    expect(noCat.bad[0]).toContain('没写分类')
    const longNote = parseActions(act({ type: 'ledger.add', cents: 1, category: 'a', note: '字'.repeat(ACTION_NOTE_MAX + 1) }), ctx())
    expect(longNote.bad[0]).toContain('备注太长')
  })

  it('一次最多 5 个：多出来的不执行、数出来说明', () => {
    const lines = Array.from({ length: ACTION_MAX_PER_REPLY + 2 }, (_, i) => act({ type: 'todo.add', text: `第${i}条` }))
    const r = parseActions(lines.join('\n'), ctx())
    expect(r.actions).toHaveLength(ACTION_MAX_PER_REPLY)
    expect(r.bad).toHaveLength(1)
    expect(r.bad[0]).toContain('多出来的 2 个')
  })
})

describe('AI 动作 v1.1：三个新动作的闸门（便签 / 倒数日 / 习惯）', () => {
  it('sticky.append：空 / 超长 —— 不执行；合法原样留下（只追加，从设计上不覆盖）', () => {
    const ok = parseActions(act({ type: 'sticky.append', text: '还有一件事' }), ctx())
    expect(ok.actions).toEqual([{ type: 'sticky.append', text: '还有一件事' }])
    expect(parseActions(act({ type: 'sticky.append', text: '  ' }), ctx()).bad[0]).toContain('没写要加什么')
    const long = parseActions(act({ type: 'sticky.append', text: '字'.repeat(ACTION_TEXT_MAX + 1) }), ctx())
    expect(long.actions).toEqual([])
    expect(long.bad[0]).toContain('太长')
  })

  it('countdown.set：名字与日期都得在；日期写法看不懂不执行', () => {
    const ok = parseActions(act({ type: 'countdown.set', label: '发版', date: '2026-12-01' }), ctx())
    expect(ok.actions).toEqual([{ type: 'countdown.set', label: '发版', date: '2026-12-01' }])
    expect(parseActions(act({ type: 'countdown.set', date: '2026-12-01' }), ctx()).bad[0]).toContain('没写名字')
    expect(parseActions(act({ type: 'countdown.set', label: '发版', date: '12月1日' }), ctx()).bad[0]).toContain('YYYY-MM-DD')
    const long = parseActions(act({ type: 'countdown.set', label: '字'.repeat(21), date: '2026-12-01' }), ctx())
    expect(long.bad[0]).toContain('太长')
  })

  it('habit.check：无字段也算合法（打今天的卡是执行侧的事）', () => {
    const r = parseActions(act({ type: 'habit.check' }), ctx())
    expect(r.actions).toEqual([{ type: 'habit.check' }])
    expect(r.bad).toEqual([])
  })
})

describe('AI 动作：提议怎么执行（首败即停）', () => {
  const acts: AiAction[] = [
    { type: 'todo.add', text: '一条' },
    { type: 'todo.add', text: '两条' },
    { type: 'todo.add', text: '三条' },
  ]

  it('全部成功：done 数对上、调用顺序就是提议顺序、无产出时 values 占位 undefined', async () => {
    const seen: string[] = []
    const r = await runActions(acts, (a) => void seen.push(a.type === 'todo.add' ? a.text : a.type))
    expect(r).toEqual({ ok: true, done: 3, values: [undefined, undefined, undefined] })
    expect(seen).toEqual(['一条', '两条', '三条'])
  })

  it('读类动作的产出进 values，并原样进回喂文本（写动作没有产出 = 成功）', async () => {
    const planned: AiAction[] = [
      { type: 'context.read', moduleId: 'todo' },
      { type: 'todo.add', text: '买牛奶' },
      { type: 'context.read' },
    ]
    const r = await runActions(planned, (a) => {
      if (a.type === 'context.read') return a.moduleId ? '未完成：交周报' : '待办、便签'
    })
    expect(r.ok).toBe(true)
    expect(r.done).toBe(3)
    expect(r.values).toEqual(['未完成：交周报', undefined, '待办、便签'])
    const lines = actionResultLines(planned, r, (a) => actionLabel(a))
    expect(lines[0]).toBe('看一眼「todo」卡：未完成：交周报')
    expect(lines[1]).toBe('加一条待办：买牛奶：成功')
    expect(lines[2]).toBe('看一眼版面清单：待办、便签')
  })

  it('第二个抛：第一个不回滚、第三个不再跑，错误带出来', async () => {
    const seen: string[] = []
    const r = await runActions(acts, (a) => {
      const t = a.type === 'todo.add' ? a.text : ''
      if (t === '两条') throw new Error('盘子满了')
      seen.push(t)
    })
    expect(r.ok).toBe(false)
    expect(r.done).toBe(1)
    expect(r.error).toContain('盘子满了')
    expect(r.values).toEqual([undefined])
    expect(seen).toEqual(['一条'])
  })
})

describe('AI 动作 v1.3：read 类（先看再动）', () => {
  it('context.read：无 moduleId = 看版面清单；有则过注册表白名单；未知卡 id 拒收', () => {
    expect(parseActions(act({ type: 'context.read' }), ctx()).actions).toEqual([{ type: 'context.read' }])
    expect(parseActions(act({ type: 'context.read', moduleId: 'todo' }), ctx()).actions).toEqual([
      { type: 'context.read', moduleId: 'todo' },
    ])
    const bad = parseActions(act({ type: 'context.read', moduleId: 'nonexistent' }), ctx())
    expect(bad.actions).toEqual([])
    expect(bad.bad[0]).toContain('注册表里没有')
  })

  it('人话：看一眼版面清单 / 看一眼「待办」卡（卡名查不到落回 id）', () => {
    expect(actionLabel({ type: 'context.read' })).toBe('看一眼版面清单')
    expect(actionLabel({ type: 'context.read', moduleId: 'todo' }, () => '待办')).toBe('看一眼「待办」卡')
    expect(actionLabel({ type: 'context.read', moduleId: 'todo' })).toBe('看一眼「todo」卡')
  })

  it('actionPrompt：read 的两种格式在，且点名"只读、结果会回给你"', () => {
    const p = actionPrompt()
    expect(p).toContain('context.read')
    expect(p).toContain('只读')
    expect(p).toContain('会随执行结果回给你')
  })
})

describe('AI 动作 v1.4：多实例定点（instanceId）', () => {
  const instCtx = (): ActionContext => ({
    ...ctx(),
    moduleIds: ['todo', 'sticky', 'ledger', 'clock', 'habit'],
    instances: [
      { id: 'todo', module: 'todo' },
      { id: 'habit', module: 'habit' },
      { id: 'habit:2', module: 'habit' },
    ],
  })

  it('定点写：instanceId 在清单里就过、不在就整行拒收（缺省逐字不变）', () => {
    expect(parseActions(act({ type: 'habit.check', instanceId: 'habit:2' }), instCtx()).actions).toEqual([
      { type: 'habit.check', instanceId: 'habit:2' },
    ])
    // 缺省 = 第一实例：不带 instanceId 的解析结果与 v1.3 逐字同形
    expect(parseActions(act({ type: 'todo.add', text: '买牛奶' }), instCtx()).actions).toEqual([
      { type: 'todo.add', text: '买牛奶' },
    ])
    const bad = parseActions(act({ type: 'habit.check', instanceId: 'habit:9' }), instCtx())
    expect(bad.actions).toEqual([])
    expect(bad.bad[0]).toContain('实例清单里没有这张卡')
  })

  it('context.read 定点读：moduleId 与 instanceId 必须对得上', () => {
    expect(parseActions(act({ type: 'context.read', instanceId: 'habit:2' }), instCtx()).actions).toEqual([
      { type: 'context.read', instanceId: 'habit:2' },
    ])
    expect(parseActions(act({ type: 'context.read', moduleId: 'habit', instanceId: 'habit:2' }), instCtx()).actions).toEqual([
      { type: 'context.read', moduleId: 'habit', instanceId: 'habit:2' },
    ])
    const mismatch = parseActions(act({ type: 'context.read', moduleId: 'todo', instanceId: 'habit:2' }), instCtx())
    expect(mismatch.actions).toEqual([])
    expect(mismatch.bad[0]).toContain('moduleId 与 instanceId 对不上')
    const unknown = parseActions(act({ type: 'context.read', instanceId: 'nope:1' }), instCtx())
    expect(unknown.actions).toEqual([])
    expect(unknown.bad[0]).toContain('实例清单里没有这张卡')
  })

  it('没有实例清单的旧 ctx：instanceId 拒收（清单为空，不会静默定点到别处）', () => {
    const bad = parseActions(act({ type: 'habit.check', instanceId: 'habit:2' }), ctx())
    expect(bad.actions).toEqual([])
    expect(bad.bad[0]).toContain('实例清单里没有这张卡')
  })

  it('actionLabel：定点前缀统一 + 定点读的人话', () => {
    expect(actionLabel({ type: 'habit.check', instanceId: 'habit:2' }, undefined, (id) => `冥想（${id}）`)).toBe(
      '定点「冥想（habit:2）」 · 给习惯卡打上今天的卡',
    )
    expect(actionLabel({ type: 'todo.add', text: '买牛奶', instanceId: 'todo' })).toBe('定点「todo」 · 加一条待办：买牛奶')
    expect(actionLabel({ type: 'context.read', instanceId: 'habit:2' })).toBe('定点「habit:2」 · 看一眼这张卡')
  })
})

describe('AI 动作 v1.5：读侧增强（moduleIds 多卡 + full 全卡）', () => {
  const readCtx = (): ActionContext => ({
    ...ctx(),
    moduleIds: ['todo', 'sticky', 'ledger', 'clock', 'habit', 'notes'],
    instances: [{ id: 'todo', module: 'todo' }],
  })

  it('多卡并行读：moduleIds 数组原样解析（不给时与 v1.4 逐字同形）', () => {
    expect(parseActions(act({ type: 'context.read', moduleIds: ['todo', 'habit', 'ledger'] }), readCtx()).actions).toEqual([
      { type: 'context.read', moduleIds: ['todo', 'habit', 'ledger'] },
    ])
    expect(parseActions(act({ type: 'context.read' }), readCtx()).actions).toEqual([{ type: 'context.read' }])
    expect(parseActions(act({ type: 'context.read', moduleId: 'todo' }), readCtx()).actions).toEqual([
      { type: 'context.read', moduleId: 'todo' },
    ])
  })

  it('moduleIds 与 moduleId / instanceId 互斥（混写不知道读哪张）', () => {
    const both = parseActions(act({ type: 'context.read', moduleIds: ['todo'], moduleId: 'todo' }), readCtx())
    expect(both.actions).toEqual([])
    expect(both.bad[0]).toContain('只能给一个')
    const withInst = parseActions(act({ type: 'context.read', moduleIds: ['todo'], instanceId: 'todo' }), readCtx())
    expect(withInst.actions).toEqual([])
    expect(withInst.bad[0]).toContain('只能给一个')
  })

  it('moduleIds 的闸门：非数组 / 空 / 超上限 / 重复 / 未知 id 逐条人话拒收', () => {
    const notArr = parseActions(act({ type: 'context.read', moduleIds: 'todo' }), readCtx())
    expect(notArr.actions).toEqual([])
    expect(notArr.bad[0]).toContain('不是数组')
    const empty = parseActions(act({ type: 'context.read', moduleIds: [] }), readCtx())
    expect(empty.actions).toEqual([])
    expect(empty.bad[0]).toContain('空的')
    const tooMany = parseActions(
      act({ type: 'context.read', moduleIds: ['todo', 'sticky', 'ledger', 'clock', 'habit', 'notes'] }),
      readCtx(),
    )
    expect(tooMany.actions).toEqual([])
    expect(tooMany.bad[0]).toContain('太多了')
    const dup = parseActions(act({ type: 'context.read', moduleIds: ['todo', 'todo'] }), readCtx())
    expect(dup.actions).toEqual([])
    expect(dup.bad[0]).toContain('重复')
    const unknown = parseActions(act({ type: 'context.read', moduleIds: ['todo', 'nope'] }), readCtx())
    expect(unknown.actions).toEqual([])
    expect(unknown.bad[0]).toContain('注册表里没有这张卡')
  })

  it('full：配 moduleId / moduleIds / instanceId 都过，配 roster 拒收（看清单用不上）', () => {
    expect(parseActions(act({ type: 'context.read', moduleId: 'notes', full: true }), readCtx()).actions).toEqual([
      { type: 'context.read', moduleId: 'notes', full: true },
    ])
    expect(
      parseActions(act({ type: 'context.read', moduleIds: ['todo', 'habit'], full: true }), readCtx()).actions,
    ).toEqual([{ type: 'context.read', moduleIds: ['todo', 'habit'], full: true }])
    const instCtx = (): ActionContext => ({
      ...readCtx(),
      instances: [
        { id: 'notes', module: 'notes' },
        { id: 'notes:2', module: 'notes' },
      ],
    })
    expect(
      parseActions(act({ type: 'context.read', moduleId: 'notes', instanceId: 'notes:2', full: true }), instCtx()).actions,
    ).toEqual([{ type: 'context.read', moduleId: 'notes', instanceId: 'notes:2', full: true }])
    const roster = parseActions(act({ type: 'context.read', full: true }), readCtx())
    expect(roster.actions).toEqual([])
    expect(roster.bad[0]).toContain('full 要配')
    // full 缺省 = 不带：既有读法逐字不变
    expect(parseActions(act({ type: 'context.read', moduleId: 'notes' }), readCtx()).actions).toEqual([
      { type: 'context.read', moduleId: 'notes' },
    ])
  })

  it('actionLabel：多卡一组 + 全卡的人话', () => {
    expect(
      actionLabel({ type: 'context.read', moduleIds: ['todo', 'habit'] }, (id) => (id === 'todo' ? '待办' : '习惯')),
    ).toBe('看一眼 2 张卡（待办、习惯）')
    expect(actionLabel({ type: 'context.read', moduleId: 'notes', full: true }, (id) => (id === 'notes' ? '速记' : id))).toBe(
      '看一眼整张「速记」',
    )
    expect(actionLabel({ type: 'context.read', moduleId: 'todo' })).toBe('看一眼「todo」卡')
  })

  it('actionPrompt：多卡与全卡的写法都写进指令，上限数在', () => {
    const p = actionPrompt()
    expect(p).toContain('moduleIds')
    expect(p).toContain('"full":true')
    expect(p).toContain('5 张')
    expect(p).toContain('2000 字')
  })
})

describe('AI 动作 v1.6：按内容找卡（query）', () => {
  const readCtx = (): ActionContext => ({ ...ctx(), moduleIds: ['todo', 'sticky', 'ledger'] })

  it('query trim 后原样解析，人话叫「找一找写有「…」的东西」（v1.7 起「卡」→「东西」）', () => {
    expect(parseActions(act({ type: 'context.read', query: '  体检  ' }), readCtx()).actions).toEqual([
      { type: 'context.read', query: '体检' },
    ])
    expect(actionLabel({ type: 'context.read', query: '体检' })).toBe('找一找写有「体检」的东西')
  })

  it('query 与 moduleId / moduleIds / instanceId / full 互斥（找卡 vs 读卡）', () => {
    const m = parseActions(act({ type: 'context.read', query: '体检', moduleId: 'todo' }), readCtx())
    expect(m.actions).toEqual([])
    expect(m.bad[0]).toContain('只能给一个')
    const f = parseActions(act({ type: 'context.read', query: '体检', full: true }), readCtx())
    expect(f.actions).toEqual([])
    expect(f.bad[0]).toContain('只能给一个')
    const instCtx = (): ActionContext => ({ ...readCtx(), instances: [{ id: 'todo', module: 'todo' }] })
    const i = parseActions(act({ type: 'context.read', query: '体检', instanceId: 'todo' }), instCtx())
    expect(i.actions).toEqual([])
    expect(i.bad[0]).toContain('只能给一个')
  })

  it('闸门：不是文字 / 空 / 超长逐条人话拒收', () => {
    const notStr = parseActions(act({ type: 'context.read', query: 12 }), readCtx())
    expect(notStr.actions).toEqual([])
    expect(notStr.bad[0]).toContain('不是文字')
    const empty = parseActions(act({ type: 'context.read', query: '   ' }), readCtx())
    expect(empty.actions).toEqual([])
    expect(empty.bad[0]).toContain('空的')
    const long = parseActions(act({ type: 'context.read', query: 'x'.repeat(41) }), readCtx())
    expect(long.actions).toEqual([])
    expect(long.bad[0]).toContain('太长了')
  })

  it('actionPrompt：找卡写法与「互斥」说明都在', () => {
    const p = actionPrompt()
    expect(p).toContain('"query":"体检"')
    expect(p).toContain('互斥')
  })
})

describe('AI 动作 v1.7：找我的东西（多关键词 + 三类来源）', () => {
  const readCtx = (): ActionContext => ({ ...ctx(), moduleIds: ['todo', 'sticky', 'ledger'] })

  it('多关键词：空格分隔，多个空格归一成一个', () => {
    expect(parseActions(act({ type: 'context.read', query: '  体检   挂号  ' }), readCtx()).actions).toEqual([
      { type: 'context.read', query: '体检 挂号' },
    ])
    expect(actionLabel({ type: 'context.read', query: '体检 挂号' })).toBe('找一找写有「体检 挂号」的东西')
  })

  it('词数上限 4：超了整行拒收（人话里说清最多几个）', () => {
    const bad = parseActions(act({ type: 'context.read', query: '一 二 三 四 五' }), readCtx())
    expect(bad.actions).toEqual([])
    expect(bad.bad[0]).toContain('最多 4 个')
  })

  it('单关键词与缺省行为逐字不变（人话里「东西」替换「卡」）', () => {
    expect(parseActions(act({ type: 'context.read', query: '体检' }), readCtx()).actions).toEqual([
      { type: 'context.read', query: '体检' },
    ])
    expect(actionLabel({ type: 'context.read', query: '体检' })).toBe('找一找写有「体检」的东西')
  })

  it('actionPrompt：三类来源与「都要出现」都写进指令', () => {
    const p = actionPrompt()
    expect(p).toContain('卡片 / 资料 / 技能')
    expect(p).toContain('都要出现')
  })
})

describe('AI 动作 v1.8：read 扩到资料 / 技能（docId / skillId 单读）', () => {
  const dCtx = (): ActionContext => ({
    ...ctx(),
    docIds: ['k1', 'k2'],
    skillIds: ['s1'],
    instances: [{ id: 'habit:2', module: 'habit' }],
  })

  it('docId / skillId 过各自白名单，未知 id 拒收说人话（先看清单拿 id）', () => {
    expect(parseActions(act({ type: 'context.read', docId: 'k1' }), dCtx()).actions).toEqual([
      { type: 'context.read', docId: 'k1' },
    ])
    expect(parseActions(act({ type: 'context.read', skillId: 's1' }), dCtx()).actions).toEqual([
      { type: 'context.read', skillId: 's1' },
    ])
    expect(parseActions(act({ type: 'context.read', docId: 'k9' }), dCtx()).bad[0]).toContain('资料清单里没有')
    expect(parseActions(act({ type: 'context.read', skillId: 's9' }), dCtx()).bad[0]).toContain('技能清单里没有')
    // 旧 ctx 没有 docIds / skillIds（可选字段）⇒ 任何 docId / skillId 都判不在清单
    expect(parseActions(act({ type: 'context.read', docId: 'k1' }), ctx()).bad[0]).toContain('资料清单里没有')
  })

  it('互斥：docId 与 skillId 互斥；与 moduleId / moduleIds / instanceId 互斥；与 query 互斥', () => {
    const both = parseActions(act({ type: 'context.read', docId: 'k1', skillId: 's1' }), dCtx())
    expect(both.bad[0]).toContain('只能给一个')
    const withCard = parseActions(act({ type: 'context.read', docId: 'k1', moduleId: 'todo' }), dCtx())
    expect(withCard.bad[0]).toContain('只能给一个')
    const withInst = parseActions(act({ type: 'context.read', skillId: 's1', instanceId: 'habit:2' }), dCtx())
    expect(withInst.bad[0]).toContain('只能给一个')
    const withQuery = parseActions(act({ type: 'context.read', docId: 'k1', query: '体检' }), dCtx())
    expect(withQuery.bad[0]).toContain('只能给一个')
  })

  it('full 配 docId 合法（读全份资料）；full 不配任何目标仍拒收', () => {
    expect(parseActions(act({ type: 'context.read', docId: 'k1', full: true }), dCtx()).actions).toEqual([
      { type: 'context.read', docId: 'k1', full: true },
    ])
    const lonely = parseActions(act({ type: 'context.read', full: true }), dCtx())
    expect(lonely.bad[0]).toContain('full 要配')
  })

  it('人话：看一眼资料 / 技能（名字查不到落回 id）', () => {
    expect(actionLabel({ type: 'context.read', docId: 'k1' }, () => '体检笔记')).toBe('看一眼资料「体检笔记」')
    expect(actionLabel({ type: 'context.read', skillId: 's1' })).toBe('看一眼技能「s1」')
    expect(actionLabel({ type: 'context.read', docId: 'k1' }, () => undefined)).toBe('看一眼资料「k1」')
  })

  it('actionPrompt：docId / skillId 两种格式在，roster 说清三类', () => {
    const p = actionPrompt()
    expect(p).toContain('"docId"')
    expect(p).toContain('"skillId"')
    expect(p).toContain('有哪些卡 / 资料 / 技能')
  })
})

describe('AI 动作 v1.2：工具结果回喂（agent 循环）', () => {
  const acts: AiAction[] = [
    { type: 'todo.add', text: '买牛奶' },
    { type: 'ledger.add', cents: 100, category: 'a', date: '2026-11-09' },
    { type: 'habit.check' },
  ]

  it('actionResultLines：成功 / 失败 / 因前一步失败而没执行 三种行', () => {
    const ok = actionResultLines(acts, { ok: true, done: 3 }, (a) => actionLabel(a))
    expect(ok).toEqual([
      '加一条待办：买牛奶：成功',
      '记一笔：¥1.00 · a：成功',
      '给习惯卡打上今天的卡：成功',
    ])
    const bad = actionResultLines(acts, { ok: false, done: 1, error: '盘子满了' }, (a) => actionLabel(a))
    expect(bad[1]).toContain('失败（盘子满了）')
    expect(bad[2]).toContain('没有执行（前一步失败了）')
  })

  it('actionResultText：带标记、逐条列出、明确让它继续或收尾', () => {
    const t = actionResultText(['甲：成功'])
    expect(t.startsWith(ACTION_RESULT_MARK)).toBe(true)
    expect(t).toContain('- 甲：成功')
    expect(t).toContain('不要重复已经做过的')
  })

  it('isActionResult：认标记（容忍行首空白），不误伤用户自己的话', () => {
    expect(isActionResult(`${ACTION_RESULT_MARK}刚才…`)).toBe(true)
    expect(isActionResult(`   ${ACTION_RESULT_MARK}刚才…`)).toBe(true)
    expect(isActionResult('（工具结果的）这是我自己打的字')).toBe(false)
    expect(isActionResult('普通提问')).toBe(false)
  })
})

describe('AI 动作：人话与指令', () => {
  it('actionLabel：三条各自的人话；卡名给不了落回 id', () => {
    expect(actionLabel({ type: 'addCard', moduleId: 'todo' }, () => '待办')).toBe('摆一张「待办」卡')
    expect(actionLabel({ type: 'addCard', moduleId: 'todo' })).toBe('摆一张「todo」卡')
    expect(actionLabel({ type: 'todo.add', text: '买牛奶' })).toBe('加一条待办：买牛奶')
    expect(actionLabel({ type: 'ledger.add', cents: 1250, category: '餐饮', note: '午饭', date: '2026-11-09' })).toBe(
      '记一笔：¥12.50 · 餐饮 · 午饭',
    )
    expect(actionLabel({ type: 'ledger.add', cents: 1, category: 'a', date: '2026-11-09' })).toBe('记一笔：¥0.01 · a')
    // v1.1 的三条
    expect(actionLabel({ type: 'sticky.append', text: '还有一件事' })).toBe('往便签里加一段：还有一件事')
    expect(actionLabel({ type: 'countdown.set', label: '发版', date: '2026-12-01' })).toBe('把倒数日设成「发版 · 2026-12-01」')
    expect(actionLabel({ type: 'habit.check' })).toBe('给习惯卡打上今天的卡')
  })

  it('actionPrompt：可用动作清单、上限数、常用 id、定点写法都在，且它自己产出的示例能过解析', () => {
    const p = actionPrompt()
    expect(p).toContain('addCard')
    expect(p).toContain('instanceId')
    expect(p).toContain('todo.add')
    expect(p).toContain('ledger.add')
    expect(p).toContain('sticky.append')
    expect(p).toContain('countdown.set')
    expect(p).toContain('habit.check')
    expect(p).toContain(`最多 ${ACTION_MAX_PER_REPLY} 个`)
    expect(p).toContain('提议')
    for (const id of ['todo', 'sticky', 'ledger', 'countdown']) expect(p).toContain(id)
    // 自证：指令里给模型看的示例格式，喂回解析器必须真的能过
    const demo = parseActions('看我的。\n' + act({ type: 'ledger.add', cents: 1234, category: '餐饮' }), ctx())
    expect(demo.actions).toHaveLength(1)
    expect(demo.bad).toEqual([])
  })

  it('actionPrompt 的示例词不与 E2E 夹具撞车（这段字整体进 system 块）', () => {
    // chat-dock「@第二张卡」那条断言钉着系统块里不许出现第一张卡的内容；
    // 实测逃逸：v1.1 初版示例写了 "label":"发版" ⇒ 那条用例红。这里把禁用词钉住，秒级反馈。
    const p = actionPrompt()
    for (const w of ['发版', '团建餐', '跑步']) expect(p).not.toContain(w)
  })
})

/**
 * 执行时间线（F-15 P0 §1.5）：把「提议 → 照做 → 结果」摊成纵向一行一步。
 *
 * 这一层的输入全是**已经在内存里的东西**（动作 / 提议状态 / 执行结果的逐条状态），
 * 所以它能在 node 里穷举 —— 组件那半只负责把行画成点。
 */
describe('执行时间线：一行一步、状态点与执行结果同源', () => {
  const A = (t: string): AiAction => ({ type: 'todo.add', text: t })

  it('actStepStatuses 与 actionResultLines 讲的是同一件事（首败即停的三段）', () => {
    const actions = [A('a'), A('b'), A('c')]
    // 第 2 个失败：前 1 个成功、第 2 个失败、第 3 个没执行
    const run = { ok: false, done: 1, error: '版面上没有这张卡', values: [] }
    expect(actStepStatuses(actions, run)).toEqual(['ok', 'fail', 'skipped'])
    // 同一份 run 喂给回喂文本：措辞不同、判断一致（失败的那条明说原因，后面的说没执行）
    expect(actionResultLines(actions, run, (a) => (a.type === 'todo.add' ? a.text : ''))).toEqual([
      'a：成功',
      'b：失败（版面上没有这张卡）',
      'c：没有执行（前一步失败了）',
    ])
  })

  it('全成功 ⇒ 全 ok；一个都没跑成 ⇒ 首条失败、其余未执行', () => {
    const actions = [A('a'), A('b')]
    expect(actStepStatuses(actions, { ok: true, done: 2 })).toEqual(['ok', 'ok'])
    expect(actStepStatuses(actions, { ok: false, done: 0, error: 'x' })).toEqual(['fail', 'skipped'])
  })

  it('还没点头 ⇒ 全部「待确认」', () => {
    expect(timelineRows({ labels: ['加一条待办'], following: false })).toEqual([
      { label: '加一条待办', step: 'pending' },
    ])
    expect(timelineRows({ labels: ['加一条待办'], state: 'pending', following: false })[0].step).toBe('pending')
  })

  it('「算了」⇒ 全部「未执行」（一条都没写，不是"成功"）', () => {
    expect(timelineRows({ labels: ['a', 'b'], state: 'dismissed', following: false })).toEqual([
      { label: 'a', step: 'skipped' },
      { label: 'b', step: 'skipped' },
    ])
  })

  it('「照做」⇒ 用逐条状态；缺步骤表时按全成功（老的数据形状不画红点）', () => {
    expect(
      timelineRows({ labels: ['a', 'b', 'c'], state: 'done', steps: ['ok', 'fail', 'skipped'], following: false }),
    ).toEqual([
      { label: 'a', step: 'ok' },
      { label: 'b', step: 'fail' },
      { label: 'c', step: 'skipped' },
    ])
    expect(timelineRows({ labels: ['a'], state: 'done', following: false })[0].step).toBe('ok')
  })

  it('坏行**不进**时间线（它是"这一版照做不了"，不是提议的一步；界面另起一行说）', () => {
    // 混进同一列会被读成"它也提议了这个" —— 这里是那条纪律的钉子
    expect(timelineRows({ labels: ['a'], following: false })).toEqual([{ label: 'a', step: 'pending' }])
  })

  it('照做后那轮还在流式 ⇒ 末尾补一行「执行中」；流完了那行就没了', () => {
    const base = { labels: ['a'], state: 'done' as const, steps: ['ok' as const] }
    const withFollow = timelineRows({ ...base, following: true })
    expect(withFollow.at(-1)?.step).toBe('running')
    expect(withFollow.at(-1)?.label).toContain('接着')
    // 同一条 turn 在流式结束后：只剩动作本身，没有"执行中"那行
    expect(timelineRows({ ...base, following: false })).toHaveLength(1)
  })

  it('没点头 / 没坏行时不会长出「执行中」（那行只属于"已照做"）', () => {
    expect(timelineRows({ labels: ['a'], following: true })).toHaveLength(1)
    expect(timelineRows({ labels: [], following: true })).toEqual([])
  })
})

/**
 * F4c-1「工具执行闭环」：`runActions` 拆出单步、工具调用走同一道闸门。
 *
 * 这一组钉的是**两处不许各算一遍**：单步与整体是同一份 `done` / `values` 口径；
 * 原生 tool-calling 的参数与 `@@act` 文本是同一份校验（含同一句错误文案）。
 */
describe('F4c-1：单步执行与整体执行是同一份判断', () => {
  const acts: AiAction[] = [
    { type: 'todo.add', text: 'a' },
    { type: 'todo.add', text: 'b' },
    { type: 'todo.add', text: 'c' },
  ]

  /** 同一个 apply 语义：`todo.add` 有产出（方便看 values 的落点），其余没有 */
  const applyOf =
    (failAt?: string) =>
    (a: AiAction): string | undefined => {
      if (a.type !== 'todo.add') return undefined
      if (a.text === failAt) throw new Error('盘子满了')
      return `ok:${a.text}`
    }

  /** 手工按 `runOneAction` 拼一遍 —— 规格要求 runActions 就是这段循环 */
  const stepwise = async (list: readonly AiAction[], apply: (a: AiAction) => string | void | undefined) => {
    const values: (string | undefined)[] = []
    for (let i = 0; i < list.length; i++) {
      const one = await runOneAction(list[i], apply)
      if (!one.ok) return { ok: false as const, done: i, error: one.error, values }
      values.push(one.value)
    }
    return { ok: true as const, done: list.length, values }
  }

  it('全成功：runActions 与「依次 runOneAction」逐字段相等', async () => {
    expect(await runActions(acts, applyOf())).toEqual(await stepwise(acts, applyOf()))
    expect(await runActions(acts, applyOf())).toEqual({ ok: true, done: 3, values: ['ok:a', 'ok:b', 'ok:c'] })
  })

  it('第 2 个抛错：两条路同为 done=1、error 同一句、values 只到失败之前', async () => {
    const whole = await runActions(acts, applyOf('b'))
    expect(whole).toEqual(await stepwise(acts, applyOf('b')))
    expect(whole.ok).toBe(false)
    expect(whole.done).toBe(1)
    expect(whole.values).toEqual(['ok:a'])
    expect(whole.error).toContain('盘子满了')
  })

  it('runOneAction 抛错 → {ok:false,error}，自己**不抛**', async () => {
    const one = await runOneAction(acts[0], () => {
      throw new Error('盘子满了')
    })
    expect(one).toStrictEqual({ ok: false, error: 'Error: 盘子满了' })
    await expect(
      runOneAction(acts[0], () => {
        throw new Error('x')
      }),
    ).resolves.toMatchObject({ ok: false })
  })

  it('runOneAction 成功：没产出 ⇒ value 是 undefined；有产出 ⇒ 原样带出', async () => {
    expect(await runOneAction(acts[0], () => undefined)).toStrictEqual({ ok: true, value: undefined })
    expect(await runOneAction(acts[0], () => '看到三条待办')).toStrictEqual({ ok: true, value: '看到三条待办' })
  })
})

describe('F4c-1：工具调用走与 @@act 同一道闸门', () => {
  it('两条兜底文案逐字不变（搬到闸门里也不许改一个标点）', () => {
    // 「JSON 不合法」留在 parseLine（只有它知道原文）；「不是对象」在 actionFromObject，
    // 原文由 parseLine 传进去 —— 这两条是用户唯一能拿到的定位信息。
    expect(parseActions('@@act {oops', ctx()).bad).toEqual(['有一行动作没看懂（JSON 不合法）：@@act {oops'])
    expect(parseActions('@@act [1,2]', ctx()).bad).toEqual(['有一行动作没看懂（不是对象）：@@act [1,2]'])
  })

  it('actionFromObject 与 parseActions 对同一段 JSON 结论相等（好的、坏的都比）', () => {
    const good = { type: 'ledger.add', cents: 1234, category: '餐饮', date: '2026-01-31' }
    expect(actionFromObject(good, ctx())).toEqual(parseActions(act(good), ctx()).actions[0])
    const bad = { type: 'ledger.add', cents: 12.34, category: '餐饮' }
    expect(actionFromObject(bad, ctx())).toEqual({ bad: parseActions(act(bad), ctx()).bad[0] })
  })

  it('工具名按 OpenAI 约束换成下划线（点 → 下划线）', () => {
    expect(toolNameOf('todo.add')).toBe('todo_add')
    expect(toolNameOf('context.read')).toBe('context_read')
    expect(toolNameOf('addCard')).toBe('add_card')
  })

  it('todo_add：必填字段过桥后就是一条 todo.add；没给 instanceId 时该字段不出现', () => {
    expect(actionFromToolCall('todo_add', { text: '买牛奶' }, ctx())).toEqual({ type: 'todo.add', text: '买牛奶' })
  })

  it('未知工具名 ⇒ bad 且把名字说出来（不静默丢）', () => {
    const r = actionFromToolCall('canvas_clear', {}, ctx())
    expect('bad' in r).toBe(true)
    if ('bad' in r) {
      expect(r.bad).toContain('canvas_clear')
      expect(r.bad).toContain('没有提供')
    }
  })

  it('原型链上的名字（constructor / toString）也当未知工具（C2 复审 M-6）', () => {
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const r = actionFromToolCall(name, {}, ctx())
      expect('bad' in r, `${name} 不许经原型链命中`).toBe(true)
    }
  })

  it('参数不是对象（null / 数组 / 基本类型）⇒ bad', () => {
    for (const args of [null, [1, 2], 'x', 3]) {
      const r = actionFromToolCall('todo_add', args, ctx())
      expect('bad' in r, `args=${JSON.stringify(args)} 不该过`).toBe(true)
      if ('bad' in r) expect(r.bad).toContain('参数不是一个对象')
    }
  })

  it('args 里瞎写的 type 被工具名覆盖（类型以函数名为准）', () => {
    expect(actionFromToolCall('todo_add', { type: 'memory.add', text: 'x' }, ctx())).toEqual({
      type: 'todo.add',
      text: 'x',
    })
  })

  it('闸门同源：不是整数分的金额，两条路拒收并且是同一句文案', () => {
    const viaTool = actionFromToolCall('ledger_add', { cents: 12.34, category: '餐饮' }, ctx())
    const viaText = parseActions(act({ type: 'ledger.add', cents: 12.34, category: '餐饮' }), ctx())
    expect(viaText.actions).toEqual([])
    expect(viaTool).toEqual({ bad: viaText.bad[0] })
  })

  it('toolSpecs：15 条、名字合法且不重复、描述非空、required 的键都在 properties 里', () => {
    const specs = toolSpecs()
    expect(specs).toHaveLength(15)
    const names = specs.map((s) => s.name)
    for (const n of names) expect(n).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toEqual(
      expect.arrayContaining([
        'add_card',
        'todo_add',
        'ledger_add',
        'sticky_append',
        'countdown_set',
        'habit_check',
        'memory_add',
        'knowledge_add',
        'skill_add',
        'context_read',
      ]),
    )
    for (const s of specs) {
      expect(s.description.trim(), `${s.name} 没写描述`).not.toBe('')
      expect(s.parameters.type, `${s.name} 的参数不是 object`).toBe('object')
      const props = s.parameters.properties as Record<string, unknown>
      const required = s.parameters.required as string[]
      expect(Array.isArray(required), `${s.name} 的 required 不是数组`).toBe(true)
      for (const k of required) expect(Object.keys(props), `${s.name}.${k} 没写 schema`).toContain(k)
    }
    // habit.check 没有必填字段（打今天的卡不需要参数）
    expect(specs.find((s) => s.name === 'habit_check')?.parameters.required).toEqual([])
  })

  it('toolSpecs 的描述里不许出现 E2E 夹具词（这段字会进 system 块）', () => {
    const blob = JSON.stringify(toolSpecs())
    for (const w of ['发版', '团建餐', '跑步']) expect(blob).not.toContain(w)
  })

  it('toolResultText：带 ACTION_RESULT_MARK 的三段结构逐字对拍', () => {
    const t = toolResultText(['a：成功', 'b：失败（原因）'])
    expect(t.startsWith(ACTION_RESULT_MARK)).toBe(true)
    expect(t.split('\n')).toEqual([
      `${ACTION_RESULT_MARK}已处理完，结果如下：`,
      '- a：成功',
      '- b：失败（原因）',
      '如果还要继续调用工具，照常调用（不要重复已经做过的）；都完成了就用一两句话收尾。',
    ])
    // 与动作回喂同一套标记：界面据此渲染小条、回填时也认得出
    expect(isActionResult(t)).toBe(true)
  })
})

describe('AI 动作 v1.9：按标题定点（title 折进 moduleId / instanceId）', () => {
  const titleCtx = (over: Partial<ActionContext> = {}): ActionContext =>
    ctx({
      moduleIds: ['todo', 'sticky', 'ledger', 'clock', 'habit'],
      instances: [
        { id: 'todo', module: 'todo' },
        { id: 'habit', module: 'habit' },
        { id: 'habit:2', module: 'habit' },
      ],
      titles: [
        { title: '待办', moduleId: 'todo' },
        { title: '便签', moduleId: 'sticky' },
        { title: '习惯（2）', moduleId: 'habit', instanceId: 'habit:2' },
      ],
      ...over,
    })

  it('单实例标题折进 moduleId：写类动作的输出与不写 title 逐字同形', () => {
    expect(actionFromObject({ type: 'todo.add', text: '买牛奶', title: '待办' }, titleCtx())).toEqual({
      type: 'todo.add',
      text: '买牛奶',
    })
    expect(actionFromObject({ type: 'context.read', title: '待办' }, titleCtx())).toEqual({
      type: 'context.read',
      moduleId: 'todo',
    })
    expect(actionFromObject({ type: 'addCard', title: '便签' }, titleCtx())).toEqual({ type: 'addCard', moduleId: 'sticky' })
  })

  it('多实例标题折进 instanceId：habit.check 定点到第二实例', () => {
    expect(actionFromObject({ type: 'habit.check', title: '习惯（2）' }, titleCtx())).toEqual({
      type: 'habit.check',
      instanceId: 'habit:2',
    })
    expect(actionFromObject({ type: 'context.read', title: '习惯（2）' }, titleCtx())).toEqual({
      type: 'context.read',
      instanceId: 'habit:2',
    })
  })

  it('标题前后带空白也能折（trim 后精确匹配）', () => {
    expect(actionFromObject({ type: 'todo.add', text: 'x', title: ' 待办 ' }, titleCtx())).toEqual({
      type: 'todo.add',
      text: 'x',
    })
  })

  it('工具调用路与文字路共用同一道折叠闸门', () => {
    expect(actionFromToolCall('habit_check', { title: '习惯（2）' }, titleCtx())).toEqual({
      type: 'habit.check',
      instanceId: 'habit:2',
    })
  })

  it('坏行都要说人话：清单里没有的标题', () => {
    const r = actionFromObject({ type: 'todo.add', text: 'x', title: '没有这张卡' }, titleCtx())
    expect(r).toEqual({ bad: '没有叫「没有这张卡」的卡（标题要一字不差；先 context.read 看一眼版面清单拿标题）' })
  })

  it('坏行：同一标题对上多张卡（拒猜，要 id）', () => {
    const c = titleCtx({
      titles: [
        { title: '待办', moduleId: 'todo' },
        { title: '待办', moduleId: 'sticky' },
      ],
    })
    const r = actionFromObject({ type: 'todo.add', text: 'x', title: '待办' }, c)
    expect(r).toEqual({ bad: '「待办」对上了多张卡（用 id 定点更稳）' })
  })

  it('坏行：标题是空的 / 不是文字 / 太长', () => {
    expect(actionFromObject({ type: 'todo.add', text: 'x', title: '  ' }, titleCtx())).toEqual({
      bad: '它想按标题定点，但标题是空的（标题要一字不差，从 context.read 的清单里抄）',
    })
    expect(actionFromObject({ type: 'todo.add', text: 'x', title: 123 }, titleCtx())).toEqual({
      bad: '它想按标题定点，但 title 不是文字（要写成 "title":"待办"）',
    })
    expect(actionFromObject({ type: 'todo.add', text: 'x', title: '待'.repeat(ACTION_TITLE_MAX + 1) }, titleCtx())).toEqual({
      bad: `它想按标题定点，但标题太长（超过 ${ACTION_TITLE_MAX} 字）—— 用 id 定点更稳`,
    })
  })

  it('坏行：title 与 id 类参数只能给一个（含 context.read 的 docId）', () => {
    expect(actionFromObject({ type: 'todo.add', text: 'x', title: '待办', moduleId: 'todo' }, titleCtx())).toEqual({
      bad: '它一会儿按标题、一会儿按 id 找（title 与 moduleId / instanceId / moduleIds 只能给一个）',
    })
    expect(actionFromObject({ type: 'context.read', title: '待办', docId: 'd1' }, titleCtx())).toEqual({
      bad: '它一会儿按标题、一会儿按 id 找（title 与 moduleId / instanceId / moduleIds 只能给一个）',
    })
  })

  it('坏行：memory.add 没有卡目标，title 一律拒收', () => {
    expect(actionFromObject({ type: 'memory.add', text: 'x', title: '待办' }, titleCtx())).toEqual({
      bad: '它想记住一件事，但这个动作没有能填标题的目标（title 只在卡类动作上接受）',
    })
  })

  it('坏行：旧上下文没有标题清单（缺省逐字不变）', () => {
    expect(actionFromObject({ type: 'todo.add', text: 'x', title: '待办' }, ctx())).toEqual({
      bad: '它想按标题定点，但这份上下文没有标题清单（先 context.read 看一眼版面清单）',
    })
  })

  it('未知动作类型带着 title 也照样走兜底拒收（折叠不改变这一层）', () => {
    expect(actionFromObject({ type: 'nope', title: '待办' }, titleCtx())).toEqual({
      bad: '它想做「nope」这件事 —— 这一版还不会',
    })
  })

  it('toolSpecs：8 个卡目标型带 title 参数，memory.add / knowledge.add / skill.add 没有，required 全不变', () => {
    const specs = toolSpecs()
    expect(specs).toHaveLength(15)
    const withTitle = specs.filter((s) => 'title' in (s.parameters.properties as Record<string, unknown>))
    expect(withTitle.map((s) => s.name).sort()).toEqual(
      ['add_card', 'context_read', 'countdown_set', 'habit_check', 'ledger_add', 'sticky_append', 'todo_add', 'todo_done'].sort(),
    )
    expect(specs.find((s) => s.name === 'memory_add')?.parameters.properties).not.toHaveProperty('title')
    expect(specs.find((s) => s.name === 'knowledge_add')?.parameters.properties).not.toHaveProperty('title')
    expect(specs.find((s) => s.name === 'skill_add')?.parameters.properties).not.toHaveProperty('title')
    expect(specs.find((s) => s.name === 'knowledge_add')?.parameters.required).toEqual(['name', 'text'])
    expect(specs.find((s) => s.name === 'skill_add')?.parameters.required).toEqual(['name', 'text'])
    expect(specs.find((s) => s.name === 'habit_check')?.parameters.required).toEqual([])
    expect(specs.find((s) => s.name === 'todo_add')?.parameters.required).toEqual(['text'])
  })

  it('actionPrompt：教模型用 title（示例值与 E2E 夹具词错开）', () => {
    const p = actionPrompt()
    expect(p).toContain('"title":"习惯（2）"')
    expect(p).toContain('一字不差')
    for (const w of ['发版', '团建餐', '跑步']) expect(p).not.toContain(w)
  })
})

describe('AI 动手 v1.10：资料 / 技能新建 —— 只增不改，名字与正文都有帽', () => {
  it('knowledge.add：合法提议过闸门（两端空白去掉）', () => {
    expect(actionFromObject({ type: 'knowledge.add', name: ' 体检说明 ', text: ' 挂号前空腹。 ' }, ctx())).toEqual({
      type: 'knowledge.add',
      name: '体检说明',
      text: '挂号前空腹。',
    })
  })

  it('skill.add：合法提议过闸门', () => {
    expect(actionFromObject({ type: 'skill.add', name: '复盘模板', text: '本周做了什么；哪一步卡住。' }, ctx())).toEqual({
      type: 'skill.add',
      name: '复盘模板',
      text: '本周做了什么；哪一步卡住。',
    })
  })

  it('坏行都要说人话：空名 / 空文（两种动作各两句）', () => {
    expect(actionFromObject({ type: 'knowledge.add', text: 'x' }, ctx())).toEqual({
      bad: '它想新建一份资料，但没写名字（name）',
    })
    expect(actionFromObject({ type: 'knowledge.add', name: '  ', text: 'x' }, ctx())).toEqual({
      bad: '它想新建一份资料，但没写名字（name）',
    })
    expect(actionFromObject({ type: 'knowledge.add', name: 'x' }, ctx())).toEqual({
      bad: '它想新建一份资料，但没写内容（text）',
    })
    expect(actionFromObject({ type: 'knowledge.add', name: 'x', text: '   ' }, ctx())).toEqual({
      bad: '它想新建一份资料，但没写内容（text）',
    })
    expect(actionFromObject({ type: 'skill.add', text: 'x' }, ctx())).toEqual({
      bad: '它想存一条技能，但没写名字（name）',
    })
    expect(actionFromObject({ type: 'skill.add', name: 'x' }, ctx())).toEqual({
      bad: '它想存一条技能，但没写正文（text）',
    })
  })

  it('名字帽 40：40 字过、41 字拒（资料 / 技能同一顶帽子）', () => {
    const forty = '名'.repeat(ACTION_DOC_NAME_MAX)
    expect('bad' in actionFromObject({ type: 'knowledge.add', name: forty, text: 'x' }, ctx())).toBe(false)
    expect('bad' in actionFromObject({ type: 'skill.add', name: forty, text: 'x' }, ctx())).toBe(false)
    expect(actionFromObject({ type: 'knowledge.add', name: forty + '名', text: 'x' }, ctx())).toEqual({
      bad: `资料名字太长（超过 ${ACTION_DOC_NAME_MAX} 字）—— 这一条没有执行`,
    })
    expect(actionFromObject({ type: 'skill.add', name: forty + '名', text: 'x' }, ctx())).toEqual({
      bad: `技能名字太长（超过 ${ACTION_DOC_NAME_MAX} 字）—— 这一条没有执行`,
    })
  })

  it('正文帽同源：资料 2000（过 / 拒各一）、技能 1200（过 / 拒各一）—— 拒收不截断', () => {
    const docMax = 'x'.repeat(ACTION_DOC_TEXT_MAX)
    expect(actionFromObject({ type: 'knowledge.add', name: 'n', text: docMax }, ctx())).toEqual({
      type: 'knowledge.add',
      name: 'n',
      text: docMax,
    })
    expect(actionFromObject({ type: 'knowledge.add', name: 'n', text: docMax + 'x' }, ctx())).toEqual({
      bad: `资料内容太长（超过 ${ACTION_DOC_TEXT_MAX} 字）—— 这一条没有执行（先精简再提议）`,
    })
    const skillMax = 'x'.repeat(ACTION_SKILL_TEXT_MAX)
    expect(actionFromObject({ type: 'skill.add', name: 'n', text: skillMax }, ctx())).toEqual({
      type: 'skill.add',
      name: 'n',
      text: skillMax,
    })
    expect(actionFromObject({ type: 'skill.add', name: 'n', text: skillMax + 'x' }, ctx())).toEqual({
      bad: `技能正文太长（超过 ${ACTION_SKILL_TEXT_MAX} 字）—— 这一条没有执行（先精简再提议）`,
    })
  })

  it('title 用不上：新建不是卡目标动作，给了 title 整行拒收', () => {
    // 拒收发生在查标题清单之前 ⇒ 任何 ctx 都走同一句人话（连有清单的也拒）
    expect(actionFromObject({ type: 'knowledge.add', name: 'n', text: 'x', title: '待办' }, ctx())).toEqual({
      bad: '它想新建资料 / 技能，但这个动作没有能填标题的目标（title 只在卡类动作上接受）',
    })
    expect(actionFromObject({ type: 'skill.add', name: 'n', text: 'x', title: '待办' }, ctx())).toEqual({
      bad: '它想新建资料 / 技能，但这个动作没有能填标题的目标（title 只在卡类动作上接受）',
    })
  })

  it('工具路与文字路同一道闸门：坏行文案逐字一致', () => {
    const viaTool = actionFromToolCall('knowledge_add', { name: '', text: 'x' }, ctx())
    const viaText = parseActions(act({ type: 'knowledge.add', name: '', text: 'x' }), ctx())
    expect(viaText.actions).toEqual([])
    expect(viaTool).toEqual({ bad: viaText.bad[0] })
    const viaTool2 = actionFromToolCall('skill_add', { name: 'n', text: '' }, ctx())
    const viaText2 = parseActions(act({ type: 'skill.add', name: 'n', text: '' }), ctx())
    expect(viaTool2).toEqual({ bad: viaText2.bad[0] })
    // 工具调用的名字反查表也认这两个新工具
    expect(toolNameOf('knowledge.add')).toBe('knowledge_add')
    expect(toolNameOf('skill.add')).toBe('skill_add')
  })

  it('动作行剥掉：历史里只留人话正文', () => {
    const text = [
      '存好了。',
      act({ type: 'knowledge.add', name: '读书清单', text: '待读：设计的觉醒。' }),
      act({ type: 'skill.add', name: '三步总结', text: '先结论；再两行理由。' }),
    ].join('\n')
    const r = parseActions(text, ctx())
    expect(r.clean).toBe('存好了。')
    expect(r.actions).toHaveLength(2)
    expect(r.bad).toEqual([])
    expect(stripActionLines(text)).toBe('存好了。')
  })

  it('actionLabel 人话：新建资料 / 存技能', () => {
    expect(actionLabel({ type: 'knowledge.add', name: '读书清单', text: 'x' })).toBe('新建一份资料「读书清单」')
    expect(actionLabel({ type: 'skill.add', name: '三步总结', text: 'x' })).toBe('存一条技能「三步总结」')
  })

  it('actionPrompt：教模型新建资料 / 技能，且只增不改说在明处（示例值与 E2E 夹具词错开）', () => {
    const p = actionPrompt()
    expect(p).toContain('"type":"knowledge.add"')
    expect(p).toContain('"type":"skill.add"')
    expect(p).toContain('只增不改')
    for (const w of ['发版', '团建餐', '跑步', '读书清单', '复查模板']) expect(p).not.toContain(w)
  })
})

describe('第四十一笔：跨卡批处理 —— 单条补齐 todo.done + 批量（拒绝猜）', () => {
  const titleCtx = (over: Partial<ActionContext> = {}): ActionContext =>
    ctx({
      moduleIds: ['todo', 'sticky', 'ledger', 'clock', 'habit'],
      instances: [
        { id: 'todo', module: 'todo' },
        { id: 'habit', module: 'habit' },
        { id: 'habit:2', module: 'habit' },
      ],
      titles: [
        { title: '待办', moduleId: 'todo' },
        { title: '便签', moduleId: 'sticky' },
        { title: '习惯（2）', moduleId: 'habit', instanceId: 'habit:2' },
      ],
      ...over,
    })

  it('批量 titles 折成 instanceIds：多张一次勾（含多实例折出 instanceId）', () => {
    expect(actionFromObject({ type: 'todo.done_many', titles: ['待办', '便签'] }, titleCtx())).toEqual({
      type: 'todo.done_many',
      instanceIds: ['todo', 'sticky'],
    })
    expect(actionFromObject({ type: 'habit.check_many', titles: ['习惯（2）'] }, titleCtx())).toEqual({
      type: 'habit.check_many',
      instanceIds: ['habit:2'],
    })
  })

  it('单条 todo.done 与 habit.check 同形（title 折掉 / instanceId 直给）', () => {
    expect(actionFromObject({ type: 'todo.done', title: '待办' }, titleCtx())).toEqual({ type: 'todo.done' })
    expect(actionFromObject({ type: 'todo.done' }, titleCtx())).toEqual({ type: 'todo.done' })
    expect(actionFromObject({ type: 'todo.done', instanceId: 'todo' }, titleCtx())).toEqual({
      type: 'todo.done',
      instanceId: 'todo',
    })
  })

  it('工具调用路与文字路共用折叠闸门', () => {
    expect(actionFromToolCall('todo_done_many', { titles: ['待办', '便签'] }, titleCtx())).toEqual({
      type: 'todo.done_many',
      instanceIds: ['todo', 'sticky'],
    })
  })

  it('坏行：空数组 / 非数组 / 超上限（一次最多 ACTION_BATCH_MAX 张）', () => {
    expect(actionFromObject({ type: 'todo.done_many', titles: [] }, titleCtx())).toEqual({
      bad: '它想批量点几张卡，但一组标题是空的（至少给一个标题）',
    })
    expect(actionFromObject({ type: 'todo.done_many', titles: '待办' }, titleCtx())).toEqual({
      bad: '它想批量点几张卡，但 titles 不是一组标题（要写成 "titles":["待办","习惯"]）',
    })
    const many = Array.from({ length: ACTION_BATCH_MAX + 1 }, (_, i) => 't' + (i + 1))
    const r = actionFromObject({ type: 'todo.done_many', titles: many }, titleCtx())
    expect(r).toEqual({
      bad: `一次最多点 ${ACTION_BATCH_MAX} 张卡（它给了 ${ACTION_BATCH_MAX + 1} 个标题）—— 分批做更稳`,
    })
  })

  it('坏行：批量里有一个标题对不上 ⇒ 整条不执行（批量 ≠ 猜）', () => {
    const r = actionFromObject({ type: 'todo.done_many', titles: ['待办', '没有这张卡'] }, titleCtx())
    expect(r).toEqual({
      bad: '没有叫「没有这张卡」的卡（批量里有一个标题对不上，整条不执行；先 context.read 看一眼版面清单拿标题）',
    })
  })

  it('坏行：批量里有一个标题对上多张卡 ⇒ 整条拒收', () => {
    const c = titleCtx({
      titles: [
        { title: '待办', moduleId: 'todo' },
        { title: '便签', moduleId: 'sticky' },
        { title: '便签', moduleId: 'ledger' },
      ],
    })
    expect(actionFromObject({ type: 'todo.done_many', titles: ['待办', '便签'] }, c)).toEqual({
      bad: '「便签」对上了多张卡（批量里去掉这个歧义标题，或用 id 定点）',
    })
  })

  it('坏行：同一张卡勾两次没有意义（折出的实例 id 重复）', () => {
    expect(actionFromObject({ type: 'todo.done_many', titles: ['待办', '待办'] }, titleCtx())).toEqual({
      bad: '它想批量点待办，但一组标题里有重复的（同一张卡勾两次没有意义）',
    })
  })

  it('工具面：toolSpecs 15 条含三条新（含 titles 数组参数）', () => {
    const specs = toolSpecs()
    expect(specs).toHaveLength(15)
    const byName = Object.fromEntries(specs.map((s) => [s.name, s]))
    expect(byName.todo_done_many.parameters.required).toEqual(['titles'])
    expect(byName.habit_check_many.parameters.required).toEqual(['titles'])
    expect((byName.todo_done_many.parameters.properties as Record<string, { type: string }>).titles.type).toBe('array')
    expect(byName.todo_done).toBeTruthy()
  })

  it('人话：actionLabel 三条新文案', () => {
    expect(actionLabel({ type: 'todo.done' })).toBe('勾掉一条待办')
    expect(actionLabel({ type: 'todo.done_many', instanceIds: ['todo', 'sticky'] })).toBe('一次勾掉 2 条待办')
    expect(actionLabel({ type: 'habit.check_many', instanceIds: ['habit:2'] })).toBe('一次给 1 个习惯打上今天的卡')
  })

  it('指令文案带批量句式（含「一个对不上，整条不执行」）', () => {
    const p = actionPrompt()
    expect(p).toContain('todo.done_many')
    expect(p).toContain('habit.check_many')
    expect(p).toContain('有一个对不上就整条不执行')
  })
})

describe('照做后的撤销提示：按动作类型说真话（C1.1）', () => {
  it('全是卡片类动作：只说卡片改动可撤销', () => {
    const hint = undoHint([{ type: 'todo.add', text: '买牛奶' }, { type: 'sticky.append', text: 'x' }])
    expect(hint).toContain('卡片改动')
    expect(hint).not.toContain('记忆')
    expect(hint).not.toContain('不在撤销栈')
  })

  it('含记忆 / 资料 / 技能新增：明说不在撤销栈（三种都覆盖）', () => {
    for (const a of [
      { type: 'memory.add', text: 'x' },
      { type: 'knowledge.add', name: 'n', text: 'x' },
      { type: 'skill.add', name: 'n', text: 'x' },
    ] as AiAction[]) {
      expect(undoHint([a]), a.type).toContain('不在撤销栈')
      expect(undoHint([{ type: 'todo.add', text: 'y' }, a]), a.type).toContain('不在撤销栈')
    }
  })

  it('纯读 / 空批：根本没有改动，不许提撤销（reviewer I-1）', () => {
    expect(undoHint([{ type: 'context.read' }])).toBe('这次只读，没有改动')
    expect(undoHint([])).toBe('这次只读，没有改动')
  })
})

describe('A1：只读任务工具 task.current（2026-12-01）', () => {
  it('解析：无参数动作照收', () => {
    expect(actionFromObject({ type: 'task.current' }, ctx())).toEqual({ type: 'task.current' })
  })

  it('人话与指令面：两条传输都能看见它', () => {
    expect(actionLabel({ type: 'task.current' })).toBe('看一眼当前任务')
    expect(actionPrompt()).toContain('"type":"task.current"')
  })

  it('撤销归属只读：说了也没有改动', () => {
    expect(undoHint([{ type: 'task.current' }])).toBe('这次只读，没有改动')
  })
})

describe('C5：任务计划 task.plan（2026-12-02）', () => {
  const parse = (steps: unknown) =>
    actionFromObject({ type: 'task.plan', steps } as Record<string, unknown>, ctx())
  const rejected = (steps: unknown): string => {
    const r = parse(steps)
    return 'bad' in r ? r.bad : ''
  }

  it('解析：标题收敛、状态缺省 todo、未知字段丢掉', () => {
    expect(
      parse([
        { title: ' 先读工作区 ', status: 'doing', noise: 1 },
        { title: '写结论' },
      ]),
    ).toEqual({
      type: 'task.plan',
      steps: [{ title: '先读工作区', status: 'doing' }, { title: '写结论' }],
    })
  })

  it('边界：空 / 超 12 步 / 重复标题 / 空标题 / 超长标题 / 坏状态都拒收', () => {
    expect(rejected([])).toContain('没有给步骤')
    expect(rejected(Array.from({ length: 13 }, (_, i) => ({ title: `步骤 ${i}` })))).toContain('最多 12 步')
    expect(rejected([{ title: '同一件' }, { title: '同一件' }])).toContain('重复')
    expect(rejected([{ title: '  ' }])).toContain('没有标题')
    expect(rejected([{ title: '长'.repeat(121) }])).toContain('标题太长')
    expect(rejected([{ title: '做事', status: 'paused' }])).toContain('状态看不懂')
    expect(rejected([{ title: '做事' }, 'x'])).toContain('不是对象')
  })

  it('人话 / 指令 / 撤销提示：计划是元数据，不进撤销栈', () => {
    const plan: AiAction = { type: 'task.plan', steps: [{ title: '读' }, { title: '写' }] }
    expect(actionLabel(plan)).toBe('更新计划（2 步）：读（待办）、写（待办）')
    expect(actionPrompt()).toContain('"type":"task.plan"')
    expect(actionPrompt()).toContain('状态可选')
    expect(undoHint([plan])).toBe('计划变更不进撤销栈')
    expect(undoHint([plan, { type: 'todo.add', text: 'x' }])).toBe(
      '卡片改动可以 Ctrl+Z 撤销；计划变更不进撤销栈',
    )
    expect(undoHint([plan, { type: 'memory.add', text: 'x' }])).toBe(
      '记忆 / 资料 / 技能这类新增不在撤销栈里（可在设置或对应页删除）；计划变更不进撤销栈',
    )
  })

  it('审批行：长标题 / emoji 先按码点截断，后面几步的状态仍看得见', () => {
    const label = actionLabel({
      type: 'task.plan',
      steps: [
        { title: '😀'.repeat(20), status: 'doing' },
        { title: '第二步', status: 'done' },
        { title: '第三步' },
      ],
    })
    expect(label).toContain('第二步（完成）')
    expect(label).toContain('第三步（待办）')
    const allEmoji = actionLabel({
      type: 'task.plan',
      steps: [
        { title: '😀'.repeat(20), status: 'done' },
        { title: '😁'.repeat(20), status: 'doing' },
        { title: '😂'.repeat(20), status: 'todo' },
      ],
    })
    expect(allEmoji).toContain('（完成）')
    expect(allEmoji).toContain('（进行中）')
    expect(allEmoji).toContain('（待办）')
  })
})

describe('C7：产物标签（artifactOf）', () => {
  it('写动作产出一行标签；读 / 计划 / 任务查询不产生产物', () => {
    expect(artifactOf({ type: 'todo.add', text: ' 买 \n 牛奶 ' })).toEqual({
      kind: 'todo.add',
      label: '待办：买 牛奶',
    })
    expect(artifactOf({ type: 'ledger.add', cents: 1234, category: '餐饮', date: '2026-12-03' })).toEqual({
      kind: 'ledger.add',
      label: '记账：¥12.34 · 餐饮',
    })
    expect(artifactOf({ type: 'memory.add', text: '喜欢深色主题' })).toEqual({
      kind: 'memory.add',
      label: '记忆：喜欢深色主题',
    })
    expect(artifactOf({ type: 'knowledge.add', name: '菜谱', text: 'x' })).toEqual({
      kind: 'knowledge.add',
      label: '资料：菜谱',
    })
    expect(artifactOf({ type: 'context.read' })).toBe(null)
    expect(artifactOf({ type: 'task.current' })).toBe(null)
    expect(artifactOf({ type: 'task.plan', steps: [{ title: 'a' }] })).toBe(null)
    // C7.1：勾选 / 打卡可能是无副作用成功，不算产物
    expect(artifactOf({ type: 'habit.check' })).toBe(null)
    expect(artifactOf({ type: 'todo.done' })).toBe(null)
    expect(artifactOf({ type: 'todo.done_many', instanceIds: ['a', 'b'] })).toBe(null)
    expect(artifactOf({ type: 'habit.check_many', instanceIds: ['a'] })).toBe(null)
    expect(artifactOf({ type: 'addCard', moduleId: 'todo' })).toEqual({
      kind: 'addCard',
      label: '摆卡：todo',
    })
    expect(artifactOf({ type: 'skill.add', name: '三步总结', text: 'x' })).toEqual({
      kind: 'skill.add',
      label: '技能：三步总结',
    })
  })

  it('标签 120 码点封顶，换行折成空格，不复制正文', () => {
    const one = artifactOf({ type: 'todo.add', text: '长'.repeat(200) })!
    expect(Array.from(one.label)).toHaveLength(120)
    expect(one.label.startsWith('待办：')).toBe(true)
  })
})

describe('actionPrompt 与注册表同源（C4 覆盖守卫）', () => {
  it('注册表里每个工具都出现在 actionPrompt（防「注册了但模型看不见」）', () => {
    const prompt = actionPrompt()
    for (const e of TOOL_ENTRIES) {
      expect(prompt, `${e.wireName}（${e.actionType}）没进提示词`).toContain(`"type":"${e.actionType}"`)
    }
  })
})

describe('照做后的整句提示：成功 / 半途失败只看已执行前缀（C1.1）', () => {
  const ok = (n: number) => ({ ok: true as const, done: n, values: [] })
  const fail = (done: number) => ({ ok: false as const, done, error: '第几条坏了', values: [] })
  const card: AiAction = { type: 'todo.add', text: 'x' }
  const memory: AiAction = { type: 'memory.add', text: 'x' }

  it('全成功：做完了 + 对应口径', () => {
    expect(actionsNote([card], ok(1))).toContain('做完了')
    expect(actionsNote([card], ok(1))).toContain('卡片改动可以 Ctrl+Z 撤销')
    expect(actionsNote([memory], ok(1))).toContain('不在撤销栈')
    expect(actionsNote([{ type: 'context.read' }], ok(1))).toBe('做完了 —— 这次只读，没有改动')
  })

  it('首条就失败：只说没做成，不提撤销', () => {
    const note = actionsNote([card], fail(0))
    expect(note).toContain('没做成')
    expect(note).not.toContain('Ctrl+Z')
  })

  it('半途失败：前缀里有不可撤销动作时必须警告（不是看整批）', () => {
    // 第 2 条成功（memory），第 3 条失败 ⇒ 已执行前缀 [card, memory] 含不可撤销
    const note = actionsNote([card, memory, card], fail(2))
    expect(note).toContain('前面 2 个已经执行')
    expect(note).toContain('不在撤销栈')
  })

  it('半途失败：已执行前缀全是卡片时只说卡片（后面的 memory 没跑，不该被算进去）', () => {
    const note = actionsNote([card, card, memory], fail(2))
    expect(note).toContain('前面 2 个已经执行')
    expect(note).toContain('卡片改动可以 Ctrl+Z 撤销')
    expect(note).not.toContain('不在撤销栈')
  })
})

/**
 * 动作计划（F-16）：`@@plan` 行 —— 判据①「目标进、计划出」的落地。
 *
 * 六条判据：
 * 1. **步骤内联进动作批次**（按文本顺序）—— 于是首败即停 / 撤销口径 / 逐条状态
 *    全部原样复用，不需要第二套执行路径；
 * 2. **每一步过同一道校验闸门**（`actionFromObject`）—— 一步对不上，整份计划都不执行；
 * 3. **一份回复只给一份计划**；
 * 4. **预算照旧**：计划的步骤算进"一次最多 5 个动作"；放不下就**整份不执行**；
 * 5. **计划行也要被剥掉**（历史里不留 JSON）；
 * 6. 时间线里计划步骤带「计划 N/M」前缀。
 */
describe('动作计划：@@plan 行（F-16）', () => {
  const plan = (o: Record<string, unknown>): string => `@@plan ${JSON.stringify(o)}`

  const twoSteps = {
    title: '两件事',
    steps: [
      { title: '把餐饮那笔记上', action: { type: 'ledger.add', cents: 1234, category: '餐饮', date: '2026-11-09' } },
      { title: '看一眼账卡', action: { type: 'context.read', moduleId: 'ledger' } },
    ],
  }

  it('步骤内联进动作批次；计划只记位置', () => {
    const r = parseActions(plan(twoSteps), ctx())
    expect(r.actions).toHaveLength(2)
    expect(r.actions[0]).toMatchObject({ type: 'ledger.add' })
    expect(r.actions[1]).toMatchObject({ type: 'context.read' })
    expect(r.plan).toEqual({ title: '两件事', start: 0, count: 2, stepTitles: ['把餐饮那笔记上', '看一眼账卡'] })
    expect(r.bad).toEqual([])
  })

  it('计划与别的动作按**文本顺序**混排（计划的位置记在批次里）', () => {
    const text = [act({ type: 'memory.add', text: '先记住' }), plan(twoSteps), act({ type: 'todo.add', text: '再加一条' })].join('\n')
    const r = parseActions(text, ctx())
    expect(r.actions.map((a) => a.type)).toEqual(['memory.add', 'ledger.add', 'context.read', 'todo.add'])
    expect(r.plan).toMatchObject({ start: 1, count: 2 })
  })

  it('每一步都过同一道闸门：一步对不上，整份计划都不执行', () => {
    const bad = { title: 'x', steps: [{ title: '好的', action: { type: 'todo.add', text: 'ok' } }, { title: '坏的', action: { type: 'ledger.add', cents: 1 } }] }
    const r = parseActions(plan(bad), ctx())
    expect(r.actions).toHaveLength(0)
    expect(r.plan).toBeUndefined()
    expect(r.bad[0]).toContain('计划里的一步照做不了')
  })

  it('坏形态各有各的人话：不是对象 / 没写步骤 / 空计划 / 缺 action / 标题太长', () => {
    expect(parseActions('@@plan "文本"', ctx()).bad[0]).toContain('没看懂')
    expect(parseActions(plan({ x: 1 }), ctx()).bad[0]).toContain('没写步骤')
    expect(parseActions(plan({ title: 'x', steps: [] }), ctx()).bad[0]).toContain('空计划')
    expect(parseActions(plan({ steps: [{ title: 'a' }] }), ctx()).bad[0]).toContain('缺 action')
    expect(parseActions(plan({ title: 'x'.repeat(80), steps: [] }), ctx()).bad[0]).toContain('标题太长')
  })

  it('JSON 不合法也是一条坏行（不是异常）', () => {
    const r = parseActions('@@plan {oops', ctx())
    expect(r.actions).toHaveLength(0)
    expect(r.bad[0]).toContain('JSON 不合法')
  })

  it('一份回复只给一份计划：第二份说人话，不静默丢', () => {
    const text = [plan(twoSteps), plan(twoSteps)].join('\n')
    const r = parseActions(text, ctx())
    expect(r.bad[0]).toContain('一份回复里只给一份计划')
    expect(r.actions).toHaveLength(2)
  })

  it('步数超上限 → 整份不执行', () => {
    const many = { title: '太多', steps: Array.from({ length: 6 }, (_, i) => ({ title: `第${i + 1}步`, action: { type: 'todo.add', text: 'x' } })) }
    const r = parseActions(plan(many), ctx())
    expect(r.actions).toHaveLength(0)
    expect(r.bad[0]).toContain('超过')
  })

  it('预算照旧：计划放不下就**整份不执行**（不砍掉其中几步）', () => {
    const two = { title: '两步', steps: [{ title: 'a', action: { type: 'todo.add', text: 'x' } }, { title: 'b', action: { type: 'todo.add', text: 'y' } }] }
    const text = [act({ type: 'todo.add', text: '占位' }), act({ type: 'todo.add', text: '占位' }), act({ type: 'todo.add', text: '占位' }), act({ type: 'todo.add', text: '占位' }), plan(two)].join('\n')
    const r = parseActions(text, ctx())
    expect(r.actions).toHaveLength(4)
    expect(r.plan).toBeUndefined()
    expect(r.bad[0]).toContain('整份没有执行')
  })

  it('计划行也要被剥掉（历史里不留 JSON）', () => {
    const text = ['我说：', plan(twoSteps), '完了'].join('\n')
    expect(stripActionLines(text)).toBe('我说：\n完了')
  })

  it('时间线里计划步骤带「计划 N/M」前缀，其余动作原样', () => {
    const text = [act({ type: 'memory.add', text: '先记住' }), plan(twoSteps)].join('\n')
    const r = parseActions(text, ctx())
    const labels = proposalLabels(r.actions, r.plan)
    expect(labels[0]).toBe('记住：先记住')
    expect(labels[1]).toBe('计划 1/2 · 把餐饮那笔记上（记一笔：¥12.34 · 餐饮）')
    expect(labels[2]).toBe('计划 2/2 · 看一眼账卡（看一眼「ledger」卡）')
  })

  it('计划标题与步骤标题：控制字符 / bidi / 零宽被折掉（审批块里的字必须与动作一致）', () => {
    const weird = {
      title: 'a\u202eb\u200bc',
      steps: [{ title: '排\n日程\t表', action: { type: 'todo.add', text: 'x' } }],
    }
    const r = parseActions(plan(weird), ctx())
    expect(r.plan?.title).toBe('abc')
    expect(r.plan?.stepTitles[0]).toBe('排 日程 表')
  })

  it('没给标题的那一步落回动作的人话', () => {
    const noTitle = { title: 'x', steps: [{ action: { type: 'todo.add', text: '买牛奶' } }] }
    const r = parseActions(plan(noTitle), ctx())
    expect(proposalLabels(r.actions, r.plan)[0]).toBe('计划 1/1 · 加一条待办：买牛奶')
  })

  it('能力说明里写清了计划怎么写（模型看得见格式）', () => {
    const p = actionPrompt()
    expect(p).toContain('@@plan')
    expect(p).toContain('steps')
    expect(p).toContain('任一步对不上')
  })
})
