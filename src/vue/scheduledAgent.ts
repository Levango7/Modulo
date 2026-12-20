/**
 * 调度统一第 2 小步（2026-12-21）：后台 agent 宿主的**串行队列**。
 *
 * 设计见 `docs/design/SCHEDULED-AGENT.md`：cron / workflow 不能直接把任务塞进前台
 * `agentForeground.runTurn`（那会写进用户当前对话、用用户的 provider、并撞上审批面）。
 * 所以为调度建一个**独立的后台宿主**（同一个 createAgentForeground 工厂、独立的
 * turns/busy/run/providerId），由这里的 runner 串行喂任务：并发度 1、FIFO、互不打断。
 *
 * 这一层只做队列与「等宿主真正闲下来再读结果」；不碰 IPC / 不做 UI。宿主接口裁剪成
 * 本文件用到的 7 个成员（Pick<AgentForegroundApi,...>），测试用假宿主即可。
 */
import { ref, watch, type Ref } from 'vue'
import type { AgentForegroundApi } from './agentForeground'
import type { Turn } from './agentTurn'
import { toolArgsHint } from './aiChat'

/** runner 用到的宿主面（真正的 agentForeground 结构上满足） */
export type ScheduledHost = Pick<
  AgentForegroundApi,
  | 'turns'
  | 'busy'
  | 'providerId'
  | 'notice'
  | 'reset'
  | 'runTurn'
  | 'currentConversationId'
  | 'armResume'
>

export interface ScheduledRunOutcome {
  /** 最后一条 assistant 的正文（没有就是空串） */
  text: string
  /** 失败原因；成功时没有这个键 */
  error?: string
  conversationId: string | null
}

export interface ScheduledRunnerApi {
  /** 入队一次后台运行；返回的 Promise 一定 resolve（错误在 outcome.error 里） */
  run(prompt: string, providerId: string, opts?: ScheduledRunOptions): Promise<ScheduledRunOutcome>
  /** 尚未开始的排队数（不含正在跑的那一个） */
  pending: Ref<number>
  /** 是否有后台任务在跑 */
  running: Ref<boolean>
}

export interface ScheduledRunOptions {
  /**
   * 调度统一（2026-12-21）：把这次运行挂到**已有的任务**上（workflow 整条 = 一条 task）。
   * runner 会 `host.armResume(taskId, null)` → agentTurn 的 beginTask 走 reopen → 给这条任务
   * 追加一条 run（工作流每一步一条 run），而不是新建 task。
   */
  taskId?: string
}

export interface ScheduledRunnerOptions {
  /**
   * 前后台并发策略（2026-12-21）：**后台每个 job 起跑前先等前台空闲**（前台优先）。
   * 只做「起跑前」这一道：后台开跑后用户再发消息，两者仍可并行（不抢占在飞的后台）。
   */
  waitUntilIdle?: () => Promise<void>
}

/** cron / workflow 注入的统一「跑一次」入口（替代它们自己 invoke ai_chat） */
export type ScheduledRunAgent = (
  prompt: string,
  providerId: string,
  opts?: ScheduledRunOptions,
) => Promise<{ text: string; error?: string; conversationId?: string | null }>

/** 后台宿主里等用户点头的工具（UI 用；2026-12-21 起不再自动拒绝） */
export interface ScheduledApproval {
  id: string
  name: string
  argsHint: string | null
  round: number
}

/**
 * 从后台宿主的 turns 里挑出 `step === 'pending'` 的工具步骤（`waitApproval` 挂着的那些）。
 * 纯函数：任务页据此渲染「允许 / 拒绝」，点了走 `scheduledHost.resolveApproval(id, ok)`。
 */
export function pendingScheduledApprovals(turns: readonly Turn[]): ScheduledApproval[] {
  const out: ScheduledApproval[] = []
  for (const t of turns) {
    for (const s of t.tools?.steps ?? []) {
      if (s.step === 'pending') {
        out.push({ id: s.id, name: s.name, argsHint: toolArgsHint(s.args), round: s.round })
      }
    }
  }
  return out
}

/** 任务页注入的窄口（App 提供）：待审批列表 + 一个 resolve */
export interface ScheduledApprovalsApi {
  list: Readonly<Ref<ScheduledApproval[]>>
  resolve(id: string, ok: boolean): void
}

/** 后台审批等待超时（2026-12-21）：等这么久还没人点 → 按拒绝收尾（默认 5 分钟） */
export const SCHEDULED_APPROVAL_TIMEOUT_MS = 5 * 60 * 1000

/**
 * 后台（定时 / 工作流）的审批没人点会永远挂着。挂起审批出现后开始计时：
 * - 到点还挂着 → `run.flushApprovals()`（按拒绝收尾，复用 agentRun 既有语义）+ notice 说明；
 * - 期间用户点了允许 / 拒绝（approvalCount 回 0）→ 清掉计时器，不再触发；
 * - 返回 stop（卸监听 + 清 timer；测试 / HMR 用）。
 */
export function startScheduledApprovalTimeout(
  host: Pick<AgentForegroundApi, 'run' | 'notice'>,
  ms: number = SCHEDULED_APPROVAL_TIMEOUT_MS,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const stopWatch = watch(host.run.approvalCount, (n) => {
    if (n > 0) {
      if (timer !== null) return
      timer = setTimeout(() => {
        timer = null
        if (host.run.approvalCount.value <= 0) return
        host.run.flushApprovals()
        host.notice.value = `后台审批等了 ${Math.round(ms / 60_000)} 分钟没人处理，已按拒绝收尾 —— 需要这次写操作请在对话里重新发出`
      }, ms)
    } else if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  })
  return () => {
    stopWatch()
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
}

interface Job {
  prompt: string
  providerId: string
  taskId?: string
  resolve: (outcome: ScheduledRunOutcome) => void
}

/** 等宿主 busy 回 false（工具续轮 / 收尾总结都在 busy=true 之内） */
function waitIdle(host: ScheduledHost): Promise<void> {
  if (!host.busy.value) return Promise.resolve()
  return new Promise((resolve) => {
    const stop = watch(host.busy, (busy) => {
      if (!busy) {
        stop()
        resolve()
      }
    })
  })
}

async function runOne(host: ScheduledHost, job: Job): Promise<ScheduledRunOutcome> {
  // 每个后台任务从空白对话开始：不接上一个任务的 turns（也要清掉上一个的会话指针）。
  host.reset()
  // workflow：挂到同一条任务上 —— armResume 让 beginTask 走 reopen（追加一条 run，不新建 task）。
  if (job.taskId) host.armResume(job.taskId, null)
  host.providerId.value = job.providerId
  try {
    await host.runTurn(job.prompt, [], [], 'user')
    await waitIdle(host)
  } catch (err) {
    return { text: '', error: String(err), conversationId: host.currentConversationId() }
  }
  const turns = host.turns.value
  const last = [...turns].reverse().find((t) => t.role === 'assistant')
  const conversationId = host.currentConversationId()
  if (!last) {
    // runTurn 没起来（缺 provider / busy 拒绝等）：宿主把原因写在 notice 里
    const why = (host.notice.value ?? '').trim()
    return {
      text: '',
      error: why || '后台运行未启动（模型服务不可用或宿主忙碌）',
      conversationId,
    }
  }
  const text = last.content
  if (last.status === 'error') {
    return { text, error: last.error ?? '模型调用失败', conversationId }
  }
  return { text, conversationId }
}

/**
 * 给一个后台宿主套上串行队列：`run()` 入队并返回该次结果；同一时刻只跑一个，
 * 上一个跑完（busy 回 false）才轮到下一个。不同任务互不影响（每个都 reset）。
 */
export function createScheduledRunner(
  host: ScheduledHost,
  opts: ScheduledRunnerOptions = {},
): ScheduledRunnerApi {
  const pending = ref(0)
  const running = ref(false)
  const queue: Job[] = []
  let draining = false

  async function drain(): Promise<void> {
    if (draining) return
    draining = true
    try {
      while (queue.length) {
        const job = queue.shift()!
        pending.value = queue.length
        running.value = true
        if (opts.waitUntilIdle) {
          try {
            await opts.waitUntilIdle()
          } catch (err) {
            // 等前台失败也不能让队列卡死：这一条按错误交结果，下一条照跑
            job.resolve({ text: '', error: String(err), conversationId: null })
            continue
          }
        }
        job.resolve(await runOne(host, job))
      }
    } finally {
      draining = false
      running.value = false
      pending.value = queue.length
    }
  }

  return {
    pending,
    running,
    run(prompt, providerId, opts) {
      return new Promise<ScheduledRunOutcome>((resolve) => {
        queue.push({ prompt, providerId, ...(opts?.taskId ? { taskId: opts.taskId } : {}), resolve })
        pending.value = queue.length
        void drain()
      })
    },
  }
}
