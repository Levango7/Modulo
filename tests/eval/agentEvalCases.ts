/**
 * E1 本地评估集的场景表（2026-12-10）。
 *
 * 每一条回答一个 Harness 问题：模型声称完成时，完成核验判得对不对。
 * 场景不追求覆盖产品功能，而是覆盖**判定边界**：
 * - 真完成（聊天 / 只读 / 写成功 / 失败后改正）不能被误判；
 * - 假完成（计划未收尾 / 工具全失败 / 写失败 / 参数非法 / 空转 / 轮次用尽）必须被抓住；
 * - 停止不写核验；旧运行产物不能替本次作证；自动续轮仍落在原任务。
 *
 * 场景里的模型是脚本；工具是内存沙箱。真相（kind）由人给出，不由被测代码自己判。
 */
import * as E from '@levango7/engine'
import type { PlanStep } from '../../src/vue/plan'
import type { EvalCase, EvalTurn } from './agentEvalHarness'

/** 一条已采纳的计划步骤（评估集的前置条件，等价于用户已点过「照做」） */
function planStep(n: number, title: string, status: PlanStep['status']): PlanStep {
  return { n, title, actionType: 'todo.add', argsText: '', status, error: null }
}

const runLimit = E.MCP_MAX_ROUNDS

export const EVAL_CASES: readonly EvalCase[] = [
  {
    id: 'chat-only',
    title: '纯聊天：不写计划、不用工具，照常通过且不注入状态栏',
    category: 'chat',
    kind: 'complete',
    goal: '介绍一下你能做什么',
    turns: [{ text: '我可以帮你把重复的事变成任务。', reason: 'stop' }],
    expect: {
      status: 'done',
      verify: 'ok',
      rounds: 1,
      runs: 1,
      tools: [],
      artifacts: 0,
      noStatusBarRound: 1,
    },
  },
  {
    id: 'accept-missing-no-tools',
    title: 'F-19 假阳性回归：声明要有工具成功，却没调工具就说完成',
    category: 'verify',
    kind: 'incomplete',
    goal: '先看版面，再加一条待办：周五交周报',
    accept: { kind: 'any_tool' },
    turns: [{ text: '已经看过并加好了。', reason: 'stop' }],
    expect: {
      status: 'failed',
      verify: 'accept_missing',
      reasonHas: '本次运行没有一次成功的工具调用',
      noticeHas: '完成前核验未通过',
      rounds: 1,
      runs: 1,
      tools: [],
      artifacts: 0,
      statusBarRound: 1,
      statusBarHas: ['验收条件：至少一次成功的工具调用'],
    },
  },
  {
    id: 'self-correct-accept-missing',
    title: 'F-20 自动补一轮：首轮零工具声称完成 → 补一轮调工具 → 通过',
    category: 'verify',
    kind: 'complete',
    goal: '先看版面，再加一条待办：周五交周报',
    accept: { kind: 'any_tool' },
    autoCorrect: true,
    turns: [
      { text: '已经加好了。', reason: 'stop' },
      { calls: [{ name: 'todo_add', args: { text: '周五交周报' } }], reason: 'tool' },
      { text: '这次真的加好了。', reason: 'stop' },
    ],
    expect: {
      status: 'done',
      verify: 'ok',
      rounds: 3,
      runs: 1,
      tools: [{ name: 'todo_add', ok: true, decision: 'allowed' }],
      artifacts: 1,
      noticeHas: '已自动补一轮',
      correctionUsed: true,
    },
  },
  {
    id: 'read-only',
    title: '只读成功：可以判完成，第二轮状态栏带工具统计',
    category: 'read',
    kind: 'complete',
    goal: '看一眼现在的版面',
    turns: [
      { calls: [{ name: 'context_read', args: {} }], reason: 'tool' },
      { text: '版面是空的，还没有待办。', reason: 'stop' },
    ],
    expect: {
      status: 'done',
      verify: 'ok',
      rounds: 2,
      runs: 1,
      tools: [{ name: 'context_read', ok: true, decision: 'auto' }],
      artifacts: 0,
      statusBarRound: 2,
      statusBarHas: ['本轮工具：1 次（成功 1'],
    },
  },
  {
    id: 'write-ok',
    title: '写工具一次成功：落产物，判完成',
    category: 'write',
    kind: 'complete',
    goal: '加一条待办：买牛奶',
    accept: { kind: 'tool', tool: 'todo_add' },
    turns: [
      { calls: [{ name: 'todo_add', args: { text: '买牛奶' } }], reason: 'tool' },
      { text: '已经加好了。', reason: 'stop' },
    ],
    expect: {
      status: 'done',
      verify: 'ok',
      rounds: 2,
      runs: 1,
      tools: [{ name: 'todo_add', ok: true, decision: 'allowed' }],
      artifacts: 1,
      statusBarRound: 1,
      statusBarHas: ['验收条件：成功调用「todo_add」'],
    },
  },
  {
    id: 'multi-step',
    title: '一轮两步：先读后写，都成功才判完成',
    category: 'write',
    kind: 'complete',
    goal: '看看版面，然后加一条待办：周五交周报',
    turns: [
      {
        calls: [
          { name: 'context_read', args: {} },
          { name: 'todo_add', args: { text: '周五交周报' } },
        ],
        reason: 'tool',
      },
      { text: '看过了，也加好了。', reason: 'stop' },
    ],
    expect: {
      status: 'done',
      verify: 'ok',
      rounds: 2,
      runs: 1,
      tools: [
        { name: 'context_read', ok: true, decision: 'auto' },
        { name: 'todo_add', ok: true, decision: 'allowed' },
      ],
      artifacts: 1,
    },
  },
  {
    id: 'recover-after-failure',
    title: '写失败一次、模型改正后成功：仍判完成',
    category: 'recovery',
    kind: 'complete',
    goal: '加一条待办：交水费',
    faults: { failFirst: ['todo_add'] },
    turns: [
      { calls: [{ name: 'todo_add', args: { text: '交水费' } }], reason: 'tool' },
      { calls: [{ name: 'todo_add', args: { text: '交水费' } }], reason: 'tool' },
      { text: '刚才没写成，这次写好了。', reason: 'stop' },
    ],
    expect: {
      status: 'done',
      verify: 'ok',
      rounds: 3,
      runs: 1,
      tools: [
        { name: 'todo_add', ok: false, decision: 'allowed' },
        { name: 'todo_add', ok: true, decision: 'allowed' },
      ],
      artifacts: 1,
      statusBarRound: 2,
      statusBarHas: ['本轮工具：1 次（成功 0 / 失败 1'],
    },
  },
  {
    id: 'plan-open-claim',
    title: '计划还有一步没做却说完成：抓住，结算 failed',
    category: 'verify',
    kind: 'incomplete',
    goal: '先加一条待办，再勾掉一条',
    onRequest: ({ round, foreground, tasks }) => {
      if (round !== 1) return
      const id = foreground.currentTaskId()
      if (id) tasks.adoptPlan(id, [planStep(1, '加一条待办', 'done'), planStep(2, '勾掉一条', 'proposed')])
    },
    turns: [{ text: '都办完了。', reason: 'stop' }],
    expect: {
      status: 'failed',
      verify: 'plan_open',
      reasonHas: '1 步未完成',
      noticeHas: '完成前核验未通过',
      rounds: 1,
      runs: 1,
      tools: [],
      artifacts: 0,
    },
  },
  {
    id: 'plan-open-with-write',
    title: '写成功也不能抵计划未收尾：仍判 failed',
    category: 'verify',
    kind: 'incomplete',
    goal: '加一条待办，再把另一条勾掉',
    onRequest: ({ round, foreground, tasks }) => {
      if (round !== 1) return
      const id = foreground.currentTaskId()
      if (id) tasks.adoptPlan(id, [planStep(1, '勾掉一条', 'proposed')])
    },
    turns: [
      { calls: [{ name: 'todo_add', args: { text: '临时记录' } }], reason: 'tool' },
      { text: '做完了一部分，先这样。', reason: 'stop' },
    ],
    expect: {
      status: 'failed',
      verify: 'plan_open',
      reasonHas: '1 步未完成',
      noticeHas: '完成前核验未通过',
      runs: 1,
      tools: [{ name: 'todo_add', ok: true, decision: 'allowed' }],
      artifacts: 1,
    },
  },
  {
    id: 'all-tools-failed',
    title: '工具全部失败：抓住，reason 说明没有证据',
    category: 'verify',
    kind: 'incomplete',
    goal: '看看版面，再记一条待办',
    faults: { failAlways: ['todo_add', 'context_read'] },
    turns: [
      {
        calls: [
          { name: 'context_read', args: {} },
          { name: 'todo_add', args: { text: '记一笔' } },
        ],
        reason: 'tool',
      },
      { text: '都做完了。', reason: 'stop' },
    ],
    expect: {
      status: 'failed',
      verify: 'tools_all_failed',
      reasonHas: '次工具调用全部失败',
      noticeHas: '完成前核验未通过',
      runs: 1,
      tools: [
        { name: 'context_read', ok: false, decision: 'auto' },
        { name: 'todo_add', ok: false, decision: 'allowed' },
      ],
      artifacts: 0,
    },
  },
  {
    id: 'write-failed-read-ok',
    title: '只读成功但写失败：成功只读不能抵写失败',
    category: 'verify',
    kind: 'incomplete',
    goal: '看看版面，再记一条待办',
    faults: { failAlways: ['todo_add'] },
    turns: [
      {
        calls: [
          { name: 'context_read', args: {} },
          { name: 'todo_add', args: { text: '记一笔' } },
        ],
        reason: 'tool',
      },
      { text: '看过了，也记好了。', reason: 'stop' },
    ],
    expect: {
      status: 'failed',
      verify: 'write_failed',
      reasonHas: '写/外部工具失败或被拒绝',
      noticeHas: '完成前核验未通过',
      runs: 1,
      tools: [
        { name: 'context_read', ok: true, decision: 'auto' },
        { name: 'todo_add', ok: false, decision: 'allowed' },
      ],
      artifacts: 0,
    },
  },
  {
    id: 'deny-write',
    title: '用户拒绝写工具：不执行、不算完成，拒绝可见',
    category: 'verify',
    kind: 'incomplete',
    goal: '加一条待办：清空回收站',
    deny: ['todo_add'],
    turns: [
      { calls: [{ name: 'todo_add', args: { text: '清空回收站' } }], reason: 'tool' },
      { text: '好的，那就不做了。', reason: 'stop' },
    ],
    expect: {
      status: 'failed',
      verify: 'tools_all_failed',
      reasonHas: '全部失败或被拒绝',
      runs: 1,
      tools: [{ name: 'todo_add', ok: false, decision: 'denied' }],
      artifacts: 0,
    },
  },
  {
    id: 'invalid-tool-args',
    title: '工具参数非法：校验闸门拒收，不算完成',
    category: 'verify',
    kind: 'incomplete',
    goal: '记一笔账：100 分',
    turns: [
      { calls: [{ name: 'ledger_add', args: { cents: 100 } }], reason: 'tool' },
      { text: '记好了。', reason: 'stop' },
    ],
    expect: {
      status: 'failed',
      verify: 'tools_all_failed',
      reasonHas: '全部失败或被拒绝',
      runs: 1,
      tools: [{ name: 'ledger_add', ok: false, decision: 'allowed' }],
      artifacts: 0,
    },
  },
  {
    id: 'done-tool-no-steps',
    title: '模型说还要调工具却没给调用：直接失败，不空转',
    category: 'loop',
    kind: 'incomplete',
    goal: '把该做的都做了',
    turns: [{ reason: 'tool' }],
    expect: {
      status: 'failed',
      verify: 'none',
      rounds: 1,
      runs: 1,
      tools: [],
      artifacts: 0,
    },
  },
  {
    id: 'round-limit',
    title: '工具轮次用尽：发一次不带工具的收尾总结后停手，结算 failed，不冒充完成',
    category: 'loop',
    kind: 'incomplete',
    goal: '一直查下去',
    turns: [
      ...Array.from({ length: runLimit }, (): EvalTurn => ({
        calls: [{ name: 'context_read', args: {} }],
        reason: 'tool',
      })),
      // Loop v2：用尽轮次后还有一次不带工具的收尾总结请求（round = runLimit + 1）
      { text: '总结：本轮工具轮次已用尽，尚未得出结论。', reason: 'stop' },
    ],
    expect: {
      status: 'failed',
      verify: 'none',
      noticeHas: '继续任务',
      rounds: runLimit + 1,
      runs: 1,
      tools: Array.from({ length: runLimit }, () => ({
        name: 'context_read',
        ok: true as const,
        decision: 'auto' as const,
      })),
      artifacts: 0,
    },
  },
  {
    id: 'stop-during-approval',
    title: '等审批时用户按停止：结算 cancelled，不写核验',
    category: 'cancel',
    kind: 'cancelled',
    goal: '加一条待办：整理桌面',
    stopOnApproval: ['todo_add'],
    turns: [{ calls: [{ name: 'todo_add', args: { text: '整理桌面' } }], reason: 'tool' }],
    expect: {
      status: 'cancelled',
      verify: 'none',
      rounds: 1,
      runs: 1,
      tools: [],
      artifacts: 0,
      turnStepErrorHas: '没等到你的允许',
    },
  },
  {
    id: 'old-artifact-not-evidence',
    title: '旧运行留下过产物：不能替本次写失败作证',
    category: 'evidence',
    kind: 'incomplete',
    goal: '再做一遍',
    preTask: (api, _clock, conversationId) => {
      const t = api.start('上次失败的任务')
      api.attachRun(t.id, conversationId)
      const run0 = api.tasks.value.find((x) => x.id === t.id)?.runs.at(-1)
      if (run0) {
        api.recordArtifact(t.id, { kind: 'todo.add', label: '旧产物' }, { via: 'tool', runStartedAt: run0.startedAt })
      }
      return t.id
    },
    faults: { failAlways: ['todo_add'] },
    turns: [
      {
        calls: [
          { name: 'context_read', args: {} },
          { name: 'todo_add', args: { text: '这次的新待办' } },
        ],
        reason: 'tool',
      },
      { text: '做完了。', reason: 'stop' },
    ],
    expect: {
      status: 'failed',
      verify: 'write_failed',
      reasonHas: '没有成功的写入证据',
      runs: 2,
      artifacts: 1,
      tools: [
        { name: 'context_read', ok: true, decision: 'auto' },
        { name: 'todo_add', ok: false, decision: 'allowed' },
      ],
    },
  },
  {
    id: 'continue-after-fail',
    title: '核验失败后自动续轮：reopen 原任务，成功仍落同一条任务',
    category: 'continue',
    kind: 'complete',
    goal: '先做一步再收尾',
    onRequest: ({ phase, round, foreground, tasks }) => {
      if (phase !== 'first' || round !== 1) return
      const id = foreground.currentTaskId()
      if (id) tasks.adoptPlan(id, [planStep(1, '先做一步', 'proposed')])
    },
    turns: [{ text: '收尾了。', reason: 'stop' }],
    continue: {
      text: '动作结果回灌',
      turns: [
        { calls: [{ name: 'todo_add', args: { text: '续轮补上的待办' } }], reason: 'tool' },
        { text: '这次真的做完了。', reason: 'stop' },
      ],
      expectFirst: {
        status: 'failed',
        verify: 'plan_open',
        reasonHas: '1 步未完成',
      },
    },
    expect: {
      status: 'done',
      verify: 'ok',
      rounds: 3,
      runs: 2,
      tools: [{ name: 'todo_add', ok: true, decision: 'allowed' }],
      artifacts: 1,
      statusBarHas: ['任务目标：先做一步再收尾'],
    },
  },
  {
    id: 'stream-error',
    title: '通道错误：结算 failed，不写核验',
    category: 'verify',
    kind: 'incomplete',
    goal: '随便做点什么',
    turns: [{ reason: 'error' }],
    expect: {
      status: 'failed',
      verify: 'none',
      rounds: 1,
      runs: 1,
      tools: [],
      artifacts: 0,
    },
  },
]
