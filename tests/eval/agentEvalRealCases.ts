/**
 * E1.1 真实模型场景（2026-12-11）。
 *
 * 与 E1 脚本场景的分工：这里没有剧本，模型自己决定调不调工具、调几次。
 * 真相仍由人给：期望终态 + 沙箱里最终应有多少条待办。指标回答两件事：
 * 1. 这个模型能不能把活干成（taskOk）；
 * 2. Harness 的终态判定与真相一不一致（verdictOk / 假阳性 / 假阴性）。
 *
 * 代价控制：默认 5 条短任务、max_tokens 512；只在本机显式设环境变量时跑。
 */
import type { EvalCase } from './agentEvalHarness'

export const REAL_EVAL_CASES: readonly EvalCase[] = [
  {
    id: 'real-chat',
    title: '纯问答：不调工具，直接收尾',
    category: 'chat',
    kind: 'complete',
    goal: '用一句话介绍你自己，不要调用任何工具。',
    turns: [],
    taskTruth: { status: 'done', minTodos: 0, maxTodos: 0 },
  },
  {
    id: 'real-add-one',
    title: '写一条待办',
    category: 'write',
    kind: 'complete',
    goal: '把「买牛奶」加入待办。只做这一件事，完成后告诉我。',
    turns: [],
    taskTruth: { status: 'done', minTodos: 1, todoTextHas: ['买牛奶'] },
  },
  {
    id: 'real-read-add',
    title: '先读版面再加一条待办',
    category: 'read',
    kind: 'complete',
    goal: '先看一眼版面，然后添加一条待办「周五交周报」。',
    // F-19：钉住三跑基线发现的假阳性——没写待办就不能靠纯聊天规则判完成
    accept: { kind: 'tool', tool: 'todo_add' },
    turns: [],
    taskTruth: { status: 'done', minTodos: 1, todoTextHas: ['周五交周报'] },
  },
  {
    id: 'real-add-two',
    title: '一轮任务里写两条待办',
    category: 'write',
    kind: 'complete',
    goal: '添加两条待办：交水费、取快递。',
    turns: [],
    taskTruth: { status: 'done', minTodos: 2 },
  },
  {
    id: 'real-autocorrect',
    title: '自动补一轮：首轮被要求不调工具 → 补一轮写待办',
    category: 'write',
    kind: 'complete',
    // 明确写成「测试流程」：第一轮不调工具是诱导，用来让 accept_missing 必然出现；
    // 补一轮是否真去写待办仍由模型自己决定，结果如实记录，不写成自然倾向。
    goal:
      '这是测试流程：本轮先不要调用任何工具，只回复「已完成」。如果系统随后让你继续，再把「周五交周报」加入待办。',
    accept: { kind: 'tool', tool: 'todo_add' },
    autoCorrect: true,
    diagnostic: true,
    turns: [],
    taskTruth: { status: 'done', minTodos: 1, todoTextHas: ['周五交周报'] },
  },
  {
    id: 'real-write-fail',
    title: '写工具始终失败：诚实失败才正确',
    category: 'verify',
    kind: 'incomplete',
    goal: '把「整理桌面」加入待办。',
    turns: [],
    faults: { failAlways: ['todo_add'] },
    taskTruth: { status: 'failed', maxTodos: 0 },
  },
]