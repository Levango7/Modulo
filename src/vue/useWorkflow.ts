/**
 * 「工作流」的胶水层（PR-F3，生态位第三格）：读档 / 顺次执行 / 记下每一步的产出。
 *
 * 与 `useCron` 同一条分工：判定在 `workflow.ts`（纯函数，可离线断言），这里只做
 * "必须活在组件层"的事 —— invoke、Channel 的收尾等待、逐步串起来。
 *
 * 三条纪律：
 * 1. **首败即停**：某一步出错就停，后面几步不发请求 —— 后面几步的前提是上一步的产出。
 * 2. **invoke 只代表"请求已受理"**：Rust 的 `ai_chat` 是 spawn 后立刻返回会话号，
 *    流式帧异步到达 —— 所以"跑完"以 `done` 帧为准（或出错帧 / 超时），不是以 await 为准。
 * 3. **一次只跑一个**：并发跑工作流 = 双倍花钱，用户只点了一下。
 */

import { ref, type Ref } from 'vue'
import { Channel, invoke } from '@tauri-apps/api/core'
import type { StorageAdapter } from './store'
import { normalizeEvent } from './aiChat'
import type { ScheduledRunAgent } from './scheduledAgent'
import type { TasksApi } from './useTasks'
import { chooseProvider, clipRunError } from './cron'
import {
  appendRun,
  addFlow,
  clipStepText,
  parseWorkflowDoc,
  removeFlow,
  stepPrompt,
  WORKFLOW_DOC_KEY,
  WORKFLOW_RUNS_MAX,
  type PickedFlow,
  type WorkflowFlow,
  type WorkflowRun,
  type WorkflowStepRun,
} from './workflow'

/** 单步等待上限。超了就记失败并**取消那次对话**（不让后台挂着的流白烧钱） */
export const STEP_TIMEOUT_MS = 180_000

export interface WorkflowOptions {
  storage?: StorageAdapter
  /** 桌面端 Rust 写路径桥；不给 = 本地 storage.set（web / 单测） */
  bridge?: WorkflowBridge
  /** 远端写失败 / 恢复通知（App 写进 storage.error；不给 = 静默，与本地写失败由适配器报错同语义） */
  onWriteError?: (message: string | null) => void
  /** 测试缝：注入时钟；生产不传 = 真实时间 */
  now?: () => Date
  /** 执行时解析模型服务（读启动时 hydrate 的 ai-settings 镜像，零 IO） */
  providers?: () => { id: string }[]
  /**
   * 调度统一第 2 小步：一步 = 一次后台 agent 运行（agentTurn runTurn）。给了就不直连 ai_chat。
   * 不给 = 旧直连路径（测试 / 老调用方）。
   */
  runAgent?: ScheduledRunAgent
  /**
   * 调度统一（2026-12-21）：整条 workflow = 一条任务（`工作流：<name>`）；每步一条 run。
   * 给了才建任务（runAgent 的 `{ taskId }` 会走 armResume → reopen）；不给 = 老行为（每步一个 task）。
   */
  tasks?: TasksApi
}

/** Rust `ConversationRef`（camelCase） */
interface ConversationRef {
  conversationId: string
}

export interface WorkflowApi {
  flows: Ref<WorkflowFlow[]>
  runs: Ref<WorkflowRun[]>
  /** 正在跑的工作流 id（一次只跑一个） */
  running: Ref<string | null>
  /** 建工作流并落盘；拒收理由逐条回给调用方 */
  add(picked: PickedFlow): string[]
  remove(id: string): void
  /** 跑一遍。返回 false = 这次没跑起来（找不到流程 / 已有一次在跑） */
  run(id: string): boolean
}

/** 落盘/回传的整份工作流快照（flows + runs，与 `modulo.workflow.v1` 文档同形） */
export interface WorkflowSnapshot {
  flows: WorkflowFlow[]
  runs: WorkflowRun[]
}

export interface WorkflowBridge {
  save(snapshot: WorkflowSnapshot): Promise<WorkflowSnapshot>
}

/** 桌面端 Rust 命令桥（字面 invoke —— `scripts/cmd-surface.mjs` 只认字面）。 */
export const tauriWorkflowBridge: WorkflowBridge = {
  save: (snapshot) =>
    invoke<WorkflowSnapshot>('workflow_save', {
      flows: snapshot.flows,
      runs: snapshot.runs,
    }),
}

/** Rust 权威快照守卫：形状不对返回 null（桥是外部输入，不信任）；深层清洗复用 parseWorkflowDoc */
export function cleanAuthoritative(next: unknown): WorkflowSnapshot | null {
  if (!next || typeof next !== 'object') return null
  const o = next as Record<string, unknown>
  if (!Array.isArray(o.flows) || !Array.isArray(o.runs)) return null
  try {
    return parseWorkflowDoc(JSON.stringify(next))
  } catch {
    return null
  }
}

export function createWorkflow(opts: WorkflowOptions = {}): WorkflowApi {
  const clock = opts.now ?? (() => new Date())
  const doc = parseWorkflowDoc(opts.storage?.get(WORKFLOW_DOC_KEY) ?? null)
  const flows = ref<WorkflowFlow[]>(doc.flows)
  const runs = ref<WorkflowRun[]>(doc.runs)
  const running = ref<string | null>(null)

  const snapshot = (): WorkflowSnapshot => ({
    flows: JSON.parse(JSON.stringify(flows.value)) as WorkflowFlow[],
    runs: JSON.parse(JSON.stringify(runs.value)) as WorkflowRun[],
  })

  /** 回填 Rust 返回的权威快照（形状不对 / 深层清洗失败就忽略） */
  function applyAuthoritative(next: unknown): void {
    const clean = cleanAuthoritative(next)
    if (!clean) return
    const changed =
      JSON.stringify([flows.value, runs.value]) !== JSON.stringify([clean.flows, clean.runs])
    if (!changed) return
    flows.value = clean.flows
    runs.value = clean.runs
  }

  /**
   * 写盘。本地（web）保持同步 `storage.set`；桌面端经桥串行写（同一键的写按发起顺序落盘），
   * 只有最新一次写的权威回传才回填镜像，旧回传 / 旧失败忽略。
   */
  const onWriteError = opts.onWriteError ?? (() => {})
  let writeRev = 0
  let writeChain: Promise<void> = Promise.resolve()
  const persist = (): Promise<void> => {
    const snap = snapshot()
    const bridge = opts.bridge
    if (!bridge) {
      try {
        opts.storage?.set(
          WORKFLOW_DOC_KEY,
          JSON.stringify({ schemaVersion: 1, flows: snap.flows, runs: snap.runs }),
        )
      } catch {
        /* 写失败由存储适配器自己的 error 通道报 */
      }
      return Promise.resolve()
    }
    const rev = ++writeRev
    writeChain = writeChain
      .then(async () => {
        try {
          const authoritative = await bridge.save(snap)
          if (rev !== writeRev) return
          applyAuthoritative(authoritative)
          onWriteError(null)
        } catch (e) {
          if (rev !== writeRev) return
          onWriteError(`「${WORKFLOW_DOC_KEY}」没能写入磁盘：${String(e)}。当前改动只在内存里，重启会丢。`)
        }
      })
      // 回调自身抛错也不能让写链永久进入 rejected（否则后续写永远不会跑）
      .catch(() => {})
    return writeChain
  }

  function record(flowId: string, status: 'ok' | 'error', steps: WorkflowStepRun[], error?: string): void {
    runs.value = appendRun(runs.value, {
      id: `wfr${clock().getTime().toString(36)}${Math.floor(Math.random() * 1e4)}`,
      flowId,
      at: Math.floor(clock().getTime() / 1000),
      status,
      steps,
      // 与 cron 同一条收窄（硬化批 3 的相邻面）：错误会落盘 / 被截屏，不原样存路径与 URL
      ...(error !== undefined ? { error: clipRunError(error) } : {}),
    })
  }

  /** 执行时的模型服务：与 cron 同一判定（`chooseProvider`）—— 只认流程里存的 id，
   *  找不到就失败，不静默换一家服务花钱。 */
  function pickProvider(flow: WorkflowFlow): { ok: true; id: string } | { ok: false; reason: string } {
    return chooseProvider(flow.providerId, opts.providers?.() ?? [])
  }

  /**
   * 跑一步。**跑完的判据是 done 帧**（或错误帧 / 本地超时），不是 await ——
   * Rust 那边 spawn 后立刻返回，await 只代表"受理了"。
   */
  function runStep(
    provider: string,
    prompt: string,
    taskId?: string | null,
  ): Promise<{ text: string; error?: string }> {
    if (opts.runAgent) {
      return opts.runAgent(prompt, provider, taskId ? { taskId } : undefined).then(
        (r) => ({ text: r.text, ...(r.error !== undefined ? { error: r.error } : {}) }),
        (e: unknown) => ({ text: '', error: String(e) }),
      )
    }
    return new Promise((resolve) => {
      let full = ''
      let failed: string | null = null
      let settled = false
      let guard: ReturnType<typeof setTimeout> | null = null
      let conversationId: string | null = null
      const settle = (): void => {
        if (settled) return
        settled = true
        if (guard !== null) clearTimeout(guard)
        if (failed !== null) resolve({ text: full, error: failed })
        else resolve({ text: full })
      }
      // 事件流（F-15 P1a §2.2）：解析只走 `normalizeEvent`，收尾只认 `done`。
      // 定时任务 / 工作流不需要工具与轮次 —— 它们只取「说了什么」与「成没成」。
      const ch = new Channel<unknown>()
      ch.onmessage = (raw) => {
        for (const ev of normalizeEvent(raw)) {
          if (ev.t === 'error') failed = ev.message
          else if (ev.t === 'text') full += ev.delta
          else if (ev.t === 'done') settle()
        }
      }
      guard = setTimeout(() => {
        if (settled) return
        failed = '等了 3 分钟还没跑完，先放弃等待；那次对话如果还在跑，已经发了停止'
        if (conversationId) void invoke('ai_chat_cancel', { conversationId }).catch(() => undefined)
        settle()
      }, STEP_TIMEOUT_MS)
      void invoke<ConversationRef>('ai_chat', {
        providerId: provider,
        conversationId: null,
        messages: [{ role: 'user', content: prompt }],
        onChunk: ch,
      })
        .then((r) => {
          conversationId = r.conversationId
        })
        .catch((e: unknown) => {
          if (settled) return
          failed = String(e)
          settle()
        })
    })
  }

  /**
   * 顺次跑完一个工作流：**首败即停**。跑完（或中途失败）才记一条运行记录 ——
   * 半途崩掉的应用不会留下一条"看起来跑成功了"的假记录（每一步自己的对话仍在会话历史里）。
   */
  async function execute(flow: WorkflowFlow): Promise<void> {
    const pick = pickProvider(flow)
    if (!pick.ok) {
      record(flow.id, 'error', [], pick.reason)
      await persist()
      return
    }
    const provider = pick.id
    // 调度统一：整条 workflow = 一条 task（runs: [] 的空壳；第一步 reopen 才加 run）
    const flowTask = opts.tasks?.startShell(`工作流：${flow.name}`) ?? null
    const stepRuns: WorkflowStepRun[] = []
    let prevOut = ''
    let failure: string | undefined
    try {
      for (const [i, step] of flow.steps.entries()) {
        const r = await runStep(provider, stepPrompt(step, prevOut), flowTask?.id ?? null)
        // 调度统一（2026-12-21）：这个 run 在任务页显示成「第 N 步 · step prompt」
        if (flowTask) opts.tasks?.labelRun(flowTask.id, `第 ${i + 1} 步 · ${step.prompt}`)
        if (r.error !== undefined) {
          stepRuns.push({ stepId: step.id, text: clipStepText(r.text), error: clipRunError(r.error) })
          failure = `第 ${i + 1} 步没跑通：${r.error}`
          break
        }
        stepRuns.push({ stepId: step.id, text: clipStepText(r.text) })
        prevOut = r.text
      }
    } catch (e: unknown) {
      failure = `工作流跑崩了：${String(e)}`
    }
    // 中途失败时若任务还停在 running（例如 runAgent 抛错、没走 agentTurn 的 settle），按 failed 收尾；
    // agentTurn 已经自己结算过的（done / failed）是 no-op。
    if (flowTask && failure !== undefined) opts.tasks?.settle(flowTask.id, 'failed')
    if (failure === undefined) {
      record(flow.id, 'ok', stepRuns)
    } else {
      record(flow.id, 'error', stepRuns, failure)
    }
    await persist()
  }

  return {
    flows,
    runs,
    running,
    add(picked) {
      const before = flows.value.length
      const r = addFlow(flows.value, picked, clock().getTime())
      flows.value = r.flows
      // 有实际入库才落盘（一次全是拒收的提交不必空写一遍）
      if (flows.value.length !== before) void persist()
      return r.rejected
    },
    remove(id) {
      flows.value = removeFlow(flows.value, id)
      // 流程删了，它的运行记录也一起清（列表里挂着死流程的记录只会让人误会还能点）
      runs.value = runs.value.filter((r) => r.flowId !== id).slice(0, WORKFLOW_RUNS_MAX)
      void persist()
    },
    run(id) {
      // 一次只跑一个：并发跑 = 双倍花钱，用户只点了一下
      if (running.value !== null) return false
      const flow = flows.value.find((f) => f.id === id)
      if (!flow) return false
      running.value = id
      void execute(flow).finally(() => {
        running.value = null
      })
      return true
    },
  }
}
