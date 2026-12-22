import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { createActionExec, type ActionExecDeps, type ActionScope } from '../../src/vue/actionExec'
import type { CardDataApi } from '../../src/vue/cardData'
import type { ContextReaderApi } from '../../src/vue/contextRead'
import type { KnowledgeApi } from '../../src/vue/useKnowledge'
import type { MemoryApi } from '../../src/vue/useMemory'
import type { SkillsApi } from '../../src/vue/useSkills'
import type { TasksApi } from '../../src/vue/useTasks'
import type { LayoutStore } from '../../src/vue/store'
import type { KnowledgeDoc } from '../../src/vue/knowledge'
import type { Skill } from '../../src/vue/skills'
import type { Task } from '../../src/vue/tasks'

const SCOPE: ActionScope = { conversationId: 'c1', taskId: null, actTaskId: null }

function makeTask(over: Partial<Task> = {}): Task {
  return {
    id: 't1',
    goal: '做周报',
    status: 'running',
    plan: null,
    runs: [{ conversationId: 'c1', startedAt: 1, endedAt: null, status: 'running' }],
    createdAt: 1,
    updatedAt: 1,
    ...over,
  } as Task
}

function makeDeps(over: Partial<ActionExecDeps> = {}) {
  const items = [{ id: 'todo' }, { id: 'todo:2', module: 'todo' }]
  const store = {
    reg: [{ id: 'todo', title: '待办' }],
    doc: { value: { items } },
    add: vi.fn(),
  }
  const state = {
    sticky: '旧便签',
    todos: [{ id: 'todo-1', text: '交周报', done: false }],
    habit: { name: '跑步', days: [] as string[] },
    byInstance: {
      'todo:2': {
        todos: [{ id: 'todo-2', text: '体检', done: false }],
      },
    },
  }
  const cardData = {
    state,
    // F-21：写入要返回真实行 id（真实实现会返回；桩默认给一个稳定 id）
    addTodo: vi.fn(() => 't-new'),
    addLedger: vi.fn(() => 'e-new'),
    toggleTodo: vi.fn(),
  }
  const docs = ref<KnowledgeDoc[]>([
    { id: 'd1', name: '周报模板', text: '正文', chars: 2, addedAt: 0, truncated: false },
  ])
  const skills = ref<Skill[]>([{ id: 's1', name: '总结', text: '三点', chars: 2, addedAt: 0 }])
  const knowledge = {
    docs,
    add: vi.fn(() => {
      // 测试桩不实现闸门；成功时补一条新 doc（id 自增）供目标差分取回
      docs.value = [
        ...docs.value,
        { id: `d${docs.value.length + 1}`, name: '新资料', text: '正文', chars: 2, addedAt: 0, truncated: false },
      ]
      return [] as string[]
    }),
  }
  const skillsApi = {
    skills,
    add: vi.fn(() => {
      skills.value = [
        ...skills.value,
        { id: `s${skills.value.length + 1}`, name: '新技能', text: '正文', chars: 2, addedAt: 0 },
      ]
      return [] as string[]
    }),
  }
  const memoryEntries = ref<{ id: string; text: string; at: number }[]>([])
  const memory = {
    entries: memoryEntries,
    add: vi.fn(() => {
      memoryEntries.value = [
        ...memoryEntries.value,
        { id: `m${memoryEntries.value.length + 1}`, text: 'x', at: 1 },
      ]
      return [] as string[]
    }),
  }
  const firstTask = makeTask()
  const secondTask = makeTask({ id: 't2', goal: '做月报' })
  const tasksRef = ref<Task[]>([firstTask, secondTask])
  const tasks = {
    tasks: tasksRef,
    findByConversation: vi.fn((conv: string) =>
      conv === 'c2' ? secondTask : conv === 'c1' ? firstTask : undefined,
    ),
    setPlan: vi.fn(),
  }
  const contextReader = { read: vi.fn((a: { moduleId?: string }) => `读到 ${a.moduleId ?? '全部'}`) }
  const mcpCall = vi.fn(async () => ({ text: '远程结果', isError: false, truncated: false }))
  const deps = {
    store: store as unknown as LayoutStore,
    cardData: cardData as unknown as CardDataApi,
    memory: memory as unknown as Pick<MemoryApi, 'add' | 'entries'>,
    knowledge: knowledge as unknown as Pick<KnowledgeApi, 'add' | 'docs'>,
    skills: skillsApi as unknown as Pick<SkillsApi, 'add' | 'skills'>,
    contextReader: contextReader as unknown as Pick<ContextReaderApi, 'read'>,
    tasks: tasks as unknown as TasksApi,
    mcpCall,
    ...over,
  }
  return { deps, store, cardData, state, docs, skills: skillsApi, memory, knowledge, tasks, contextReader, mcpCall }
}

const ask = (ok = true) => vi.fn(async () => ok)

describe('B1 actionExec：校验上下文', () => {
  it('给出版面 / 实例 / 资料 / 技能 / 标题清单，标题与 cardChoices 同源', () => {
    const { deps } = makeDeps()
    const ctx = createActionExec(deps).actionCtx()
    expect(ctx.moduleIds).toEqual(['todo'])
    expect(ctx.instances).toEqual([
      { id: 'todo', module: 'todo' },
      { id: 'todo:2', module: 'todo' },
    ])
    expect(ctx.docIds).toEqual(['d1'])
    expect(ctx.skillIds).toEqual(['s1'])
    expect(ctx.titles?.length).toBe(2)
    expect(ctx.titles?.[1]).toMatchObject({ moduleId: 'todo', instanceId: 'todo:2' })
  })
})

describe('B1 actionExec：唯一写入口', () => {
  it('卡片类动作走既有 store / cardData 写路径（撤销栈认得）', async () => {
    const { deps, store, cardData, state } = makeDeps()
    const exec = createActionExec(deps)
    await exec.apply({ type: 'addCard', moduleId: 'todo' }, SCOPE)
    await exec.apply({ type: 'todo.add', text: '买牛奶' }, SCOPE)
    await exec.apply({ type: 'ledger.add', date: '2026-12-05', cents: 1200, category: '吃饭' }, SCOPE)
    await exec.apply({ type: 'sticky.append', text: '新一段' }, SCOPE)
    await exec.apply({ type: 'countdown.set', label: '发版', date: '2026-12-10' }, SCOPE)
    await exec.apply({ type: 'habit.check' }, SCOPE)
    await exec.apply({ type: 'todo.done' }, SCOPE)
    expect(store.add).toHaveBeenCalledWith('todo', 0, 0, undefined)
    expect(cardData.addTodo).toHaveBeenCalledWith('买牛奶', undefined, undefined)
    expect(cardData.addLedger).toHaveBeenCalledWith('2026-12-05', 1200, '吃饭', '', undefined, undefined)
    expect(state.sticky).toContain('旧便签')
    expect(state.sticky).toContain('新一段')
    expect(state.habit?.days.length).toBe(1)
    expect(cardData.toggleTodo).toHaveBeenCalledWith('todo-1', undefined, undefined)
  })

  it('instanceId 定点：先解析成模块，再写第二实例；找不到如实报错', async () => {
    const { deps, cardData } = makeDeps()
    const exec = createActionExec(deps)
    await exec.apply({ type: 'todo.add', text: '第二张', instanceId: 'todo:2' }, SCOPE)
    expect(cardData.addTodo).toHaveBeenCalledWith('第二张', 'todo', 'todo:2')
    await expect(exec.apply({ type: 'todo.add', text: 'x', instanceId: 'gone' }, SCOPE)).rejects.toThrow(
      '版面上没有这张卡',
    )
  })

  it('F-21：写成功带真实目标 id；读 / 纯状态变更不带（拿不到就不猜）', async () => {
    const { deps, store } = makeDeps()
    const exec = createActionExec(deps)
    expect((await exec.apply({ type: 'todo.add', text: '买牛奶' }, SCOPE)).target).toEqual({
      kind: 'todo',
      id: 't-new',
      card: 'todo',
    })
    // 版面上没摆账本卡：行 id 照记，卡目标空着
    expect(
      (
        await exec.apply(
          { type: 'ledger.add', date: '2026-12-05', cents: 100, category: '吃饭', note: '' },
          SCOPE,
        )
      ).target,
    ).toEqual({ kind: 'ledger', id: 'e-new' })
    expect((await exec.apply({ type: 'memory.add', text: '记一下' }, SCOPE)).target).toEqual({
      kind: 'memory',
      id: 'm1',
    })
    expect((await exec.apply({ type: 'knowledge.add', name: 'n', text: 't' }, SCOPE)).target).toEqual({
      kind: 'knowledge',
      id: 'd2',
    })
    expect((await exec.apply({ type: 'skill.add', name: 'n', text: 't' }, SCOPE)).target).toEqual({
      kind: 'skill',
      id: 's2',
    })
    // 没有便签 / 倒数日卡：目标空着（写入仍发生，只是无法定位）
    expect((await exec.apply({ type: 'sticky.append', text: '补一句' }, SCOPE)).target).toBeUndefined()
    expect((await exec.apply({ type: 'habit.check' }, SCOPE)).target).toBeUndefined()
    expect((await exec.apply({ type: 'todo.done' }, SCOPE)).target).toBeUndefined()
    // 摆卡：写入路径没有可差分的返回值（stub 不真的加卡）⇒ 空；真加卡时取新实例 id
    expect((await exec.apply({ type: 'addCard', moduleId: 'sticky' }, SCOPE)).target).toBeUndefined()
    ;(store.add as unknown as { mockImplementationOnce: (f: () => void) => void }).mockImplementationOnce(
      () => {
        ;(store.doc.value.items as { id: string; module?: string }[]).push({
          id: 'sticky:2',
          module: 'sticky',
        })
      },
    )
    expect((await exec.apply({ type: 'addCard', moduleId: 'sticky' }, SCOPE)).target).toEqual({
      kind: 'card',
      id: 'sticky:2',
    })
  })

  it('批量勾待办 / 打卡：逐条解析模块与实例，重复打卡幂等', async () => {
    const { deps, cardData, state } = makeDeps()
    const exec = createActionExec(deps)
    await exec.apply({ type: 'todo.done_many', instanceIds: ['todo', 'todo:2'] }, SCOPE)
    await exec.apply({ type: 'habit.check_many', instanceIds: ['todo'] }, SCOPE)
    await exec.apply({ type: 'habit.check_many', instanceIds: ['todo'] }, SCOPE)
    expect(cardData.toggleTodo).toHaveBeenCalledTimes(2)
    expect(cardData.toggleTodo).toHaveBeenNthCalledWith(1, 'todo-1', 'todo', 'todo')
    expect(cardData.toggleTodo).toHaveBeenNthCalledWith(2, 'todo-2', 'todo', 'todo:2')
    expect(state.habit?.days.length).toBe(1)
  })

  it('记忆 / 资料 / 技能走各自闸门；拒收理由逐条抛出', async () => {
    const { deps, memory, knowledge, skills } = makeDeps()
    const exec = createActionExec(deps)
    memory.add.mockReturnValueOnce(['记忆满了'])
    knowledge.add.mockReturnValueOnce(['同名资料'])
    skills.add.mockReturnValueOnce(['技能正文太长'])
    await expect(exec.apply({ type: 'memory.add', text: 'x' }, SCOPE)).rejects.toThrow('记忆满了')
    // M1：来源由写入口写明（AI 在对话里提议、用户点头）
    expect(memory.add).toHaveBeenCalledWith('x', { source: 'agent' })
    await expect(exec.apply({ type: 'knowledge.add', name: 'a', text: 'b' }, SCOPE)).rejects.toThrow(
      '同名资料',
    )
    await expect(exec.apply({ type: 'skill.add', name: 'a', text: 'b' }, SCOPE)).rejects.toThrow(
      '技能正文太长',
    )
  })

  it('context.read 委托 App 级读取器，原样返回', async () => {
    const { deps, contextReader } = makeDeps()
    const out = await createActionExec(deps).apply({ type: 'context.read', moduleId: 'todo' }, SCOPE)
    expect(out.value).toBe('读到 todo')
    expect(contextReader.read).toHaveBeenCalledWith({ type: 'context.read', moduleId: 'todo' })
  })

  it('task.current：有本轮 task id 时只认 id（actTaskId 优先），不被同会话新任务顶替', async () => {
    const { deps } = makeDeps()
    const exec = createActionExec(deps)
    // 没有本轮 id（自动续轮）：才按会话回落
    expect((await exec.apply({ type: 'task.current' }, SCOPE)).value).toContain('做周报')
    expect(
      (
        await exec.apply(
          { type: 'task.current' },
          { conversationId: null, taskId: 't2', actTaskId: null },
        )
      ).value,
    ).toContain('做月报')
    // 有 actTaskId 时它优先：即使会话已指向别的任务，也只读这一条
    expect(
      (
        await exec.apply(
          { type: 'task.current' },
          { conversationId: 'c2', taskId: 't2', actTaskId: 't1' },
        )
      ).value,
    ).toContain('做周报')
    // id 指向的任务被删：如实说没了，绝不改读同会话新建的那条
    const missing = (
      await exec.apply(
        { type: 'task.current' },
        { conversationId: 'c1', taskId: 'gone', actTaskId: null },
      )
    ).value
    expect(missing).toContain('任务已不存在')
    expect(missing).not.toContain('做周报')
  })

  it('task.plan：有本轮 id 时只认 id；旧任务被删不写进同会话新任务', async () => {
    const { deps, tasks } = makeDeps()
    const exec = createActionExec(deps)
    const out = await exec.apply(
      { type: 'task.plan', steps: [{ title: '写提纲', status: 'doing' }] },
      SCOPE,
    )
    expect(out.value).toBe('计划已更新（1 步）')
    expect(tasks.setPlan).toHaveBeenCalledWith('t1', [{ title: '写提纲', status: 'doing' }])

    tasks.setPlan.mockClear()
    await expect(
      exec.apply(
        { type: 'task.plan', steps: [{ title: '不该落到新任务' }] },
        { conversationId: 'c1', taskId: 'gone', actTaskId: null },
      ),
    ).rejects.toThrow('任务已不存在')
    expect(tasks.setPlan).not.toHaveBeenCalled()

    // id 优先于会话：会话 c2 也写 t1
    await exec.apply(
      { type: 'task.plan', steps: [{ title: 'id 优先' }] },
      { conversationId: 'c2', taskId: 't1', actTaskId: null },
    )
    expect(tasks.setPlan).toHaveBeenCalledWith('t1', [{ title: 'id 优先' }])

    await expect(
      exec.apply(
        { type: 'task.plan', steps: [{ title: 'x' }] },
        { conversationId: 'none', taskId: null, actTaskId: null },
      ),
    ).rejects.toThrow('计划无处可放')
  })
})

describe('B1 actionExec：工具执行只认本次 scope', () => {
  it('本地工具：审批 → 校验 → apply，作用域按调用传入', async () => {
    const { deps, cardData, tasks } = makeDeps()
    const exec = createActionExec(deps)
    const a = ask(true)
    const r = await exec.runStep(
      { id: 's1', name: 'todo_add', args: { text: '买牛奶' } },
      a,
      { ...SCOPE, turnIndex: new Map() },
    )
    expect(r.ok).toBe(true)
    expect(r.action).toEqual({ type: 'todo.add', text: '买牛奶' })
    expect(cardData.addTodo).toHaveBeenCalled()
    expect(a).toHaveBeenCalledWith({ id: 's1', name: 'todo_add', args: { text: '买牛奶' } })
    expect(tasks.setPlan).not.toHaveBeenCalled()
  })

  it('两次 runStep 的 task 作用域互不串：task_current 各读各的任务', async () => {
    const { deps } = makeDeps()
    const exec = createActionExec(deps)
    const first = await exec.runStep(
      { id: 's1', name: 'task_current', args: {} },
      ask(true),
      { conversationId: 'c1', taskId: null, actTaskId: null, turnIndex: new Map() },
    )
    const second = await exec.runStep(
      { id: 's2', name: 'task_current', args: {} },
      ask(true),
      { conversationId: 'c2', taskId: null, actTaskId: null, turnIndex: new Map() },
    )
    expect(first.result).toContain('做周报')
    expect(second.result).toContain('做月报')
  })

  it('两次 runStep 并发交错：审批逆序返回时各写各的任务（scope 不串账）', async () => {
    const { deps, tasks } = makeDeps()
    const exec = createActionExec(deps)
    const gates: ((ok: boolean) => void)[] = []
    const deferredAsk = () =>
      new Promise<boolean>((resolve) => {
        gates.push(resolve)
      })
    const scope = (conversationId: string) => ({
      conversationId,
      taskId: null,
      actTaskId: null,
      turnIndex: new Map<string, string>(),
    })
    const first = exec.runStep(
      { id: 'a', name: 'task_plan', args: { steps: [{ title: 'A' }] } },
      deferredAsk,
      scope('c1'),
    )
    const second = exec.runStep(
      { id: 'b', name: 'task_plan', args: { steps: [{ title: 'B' }] } },
      deferredAsk,
      scope('c2'),
    )
    expect(gates).toHaveLength(2)
    // 逆序放行：若执行器把 scope 存成服务级可变状态，先醒来的那次会读到后一次 scope
    gates[1](true)
    expect((await second).ok).toBe(true)
    gates[0](true)
    expect((await first).ok).toBe(true)
    expect(tasks.setPlan).toHaveBeenCalledWith('t1', [{ title: 'A' }])
    expect(tasks.setPlan).toHaveBeenCalledWith('t2', [{ title: 'B' }])
  })

  it('MCP 工具：按当轮索引路由，走 mcpCall 而不是本地写入口', async () => {
    const { deps, mcpCall, cardData } = makeDeps()
    const exec = createActionExec(deps)
    const a = ask(true)
    const r = await exec.runStep(
      { id: 's1', name: 'remote_add', args: { text: '远端' } },
      a,
      { ...SCOPE, turnIndex: new Map([['remote_add', 's1']]) },
    )
    expect(r).toMatchObject({ ok: true, result: 'remote_add：远程结果' })
    expect(mcpCall).toHaveBeenCalledWith('s1', 'remote_add', { text: '远端' })
    expect(cardData.addTodo).not.toHaveBeenCalled()
  })

  it('未知工具：审批后仍拒收，不落到本地 apply', async () => {
    const { deps, cardData } = makeDeps()
    const exec = createActionExec(deps)
    const r = await exec.runStep(
      { id: 's1', name: 'not_a_tool', args: {} },
      ask(true),
      { ...SCOPE, turnIndex: new Map() },
    )
    expect(r.ok).toBe(false)
    expect(r.error).toContain('没有提供')
    expect(cardData.addTodo).not.toHaveBeenCalled()
  })
})
