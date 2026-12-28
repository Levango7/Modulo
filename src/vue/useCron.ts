/**
 * 「定时任务」的胶水层（PR-F2）：读档 / 每分钟对表 / 到点执行 / 记录运行。
 *
 * 与 `useReminders` 同一条分工：判定在 `cron.ts`（纯函数，时钟注入可测），这里只做
 * "必须活在组件层"的事 —— setInterval、invoke、Channel 的收尾等待。
 *
 * 三条纪律：
 * 1. **先记账后执行**（mirror reminders）：到点的任务先把 id 记进 fired 再发请求 ——
 *    执行通道挂了也不该下一分钟再跑一遍，用户看到两次同样的结果比漏一次更糟。
 * 2. **错过不补跑**：到点那一刻没跑成，记一条 `missed`（原因写明几点、那一刻没跑成），
 *    不静默追赶 —— 追赶等于替用户做"这笔钱该花"的决定（§12.67 边界 1）。
 *    （触发条件不能写成"应用没开着"：机器睡眠、窗口最小化后浏览器把 60s 定时器节流，
 *    都会让那一分钟没 tick，那一刻应用其实开着。）
 * 3. **invoke 只代表"请求已受理"**：Rust 的 `ai_chat` 是 spawn 后立刻返回会话号，
 *    流式帧异步到达 —— 所以"跑完"以 `done` 帧为准（或出错帧 / 超时），不是以 await 为准。
 */

import { ref, type Ref } from 'vue'
import { Channel, invoke } from '@tauri-apps/api/core'
import type { StorageAdapter } from './store'
import { normalizeEvent } from './aiChat'
import { cronSystemBlock } from './aiBrief'
import {
  appendRun,
  addTask,
  chooseProvider,
  clipRunError,
  clipRunText,
  CRON_DOC_KEY,
  CRON_RUNS_MAX,
  dueTasks,
  parseCronDoc,
  removeTask,
  setTaskEnabled,
  type CronRun,
  type CronTask,
  type PickedTask,
} from './cron'
// 今天的口径（YYYY-MM-DD 本地日）不另写一份：与提醒共用同一个已测的纯函数
import { localDay } from './reminders'
import type { TasksApi } from './useTasks'
import type { ScheduledRunAgent } from './scheduledAgent'

/** 单次执行的整体等待上限。超了就记失败并**取消那次对话**（不让后台挂着的流白烧钱） */
export const RUN_TIMEOUT_MS = 180_000

interface RuntimeState {
  day: string
  fired: string[]
  missed: string[]
}

export interface CronOptions {
  storage?: StorageAdapter
  /** 桌面端 Rust 写路径桥；不给 = 本地 storage.set（web / 单测） */
  bridge?: CronBridge
  /** 远端写失败 / 恢复通知（App 写进 storage.error；不给 = 静默，与本地写失败由适配器报错同语义） */
  onWriteError?: (message: string | null) => void
  /** 测试缝：注入时钟；生产不传 = 真实时间 */
  now?: () => Date
  /** 执行时解析模型服务（读启动时 hydrate 的 ai-settings 镜像，零 IO） */
  providers?: () => { id: string }[]
  /** 桌面壳才有 ai_chat 通道；网页版 start() 不开定时器（定时页整片不渲染这套） */
  canRun?: () => boolean
  /**
   * 「智囊笔」（第三十九笔）：定时任务请求的只读版面简报。给了才带 system 块，
   * 不给 = 单条 user 逐字退回旧行为（测试缝与网页版）
   */
  brief?: () => string
  /**
   * 调度统一第一刀（2026-12-21）：定时任务每次执行也在任务账本落一条（给 App 的同一份 tasks）。
   * 给了才记：测试 / 没有账本的调用方照旧零副作用。仍走直连 ai_chat（不带工具循环）。
   */
  tasks?: TasksApi
  /**
   * 调度统一第 2 小步（2026-12-21）：走后台 agent 宿主（agentTurn runTurn）而不是直连 ai_chat。
   * 给了它就不在这里走流式通道 / 不再自己建任务账（后台宿主会 beginTask / recordUsage / settle）。
   * 不给 = 旧直连路径（测试 / 老调用方）。
   */
  runAgent?: ScheduledRunAgent
}

/** Rust `ConversationRef`（camelCase） */
interface ConversationRef {
  conversationId: string
}

export interface CronApi {
  tasks: Ref<CronTask[]>
  runs: Ref<CronRun[]>
  now: Ref<Date>
  /** 建任务并落盘；拒收理由逐条回给调用方 */
  add(picked: PickedTask): string[]
  remove(id: string): void
  toggle(id: string): void
  /** 对一次表。返回这次真正**开始执行**的任务（测试用它断言"到点真的跑了"） */
  tick(): CronTask[]
  start(): void
  stop(): void
}

/**
 * 界面层可见的窄口（2026-11-30 security 复审后收窄）：**不含 tick / start / stop**。
 * 「协调层与 UI 层不得持执行工具」由类型兜住，不再只靠源码文本守卫 ——
 * 面板只该看清单、加/删/启停任务；对表与起停定时器是 App 单例的事。
 */
export type CronViewApi = Pick<CronApi, 'tasks' | 'runs' | 'add' | 'remove' | 'toggle'>

/** 落盘/回传的整份定时任务快照（tasks + runs + 当日调度状态，与 `modulo.cron.v1` 同形） */
export interface CronSnapshot {
  tasks: CronTask[]
  runs: CronRun[]
  day: string
  fired: string[]
  missed: string[]
}

export interface CronBridge {
  save(snapshot: CronSnapshot): Promise<CronSnapshot>
}

/** 桌面端 Rust 命令桥（字面 invoke —— `scripts/cmd-surface.mjs` 只认字面）。 */
export const tauriCronBridge: CronBridge = {
  save: (snapshot) =>
    invoke<CronSnapshot>('cron_save', {
      tasks: snapshot.tasks,
      runs: snapshot.runs,
      day: snapshot.day,
      fired: snapshot.fired,
      missed: snapshot.missed,
    }),
}

/** Rust 权威快照守卫：形状不对返回 null（桥是外部输入，不信任）；深层复用 `parseCronDoc` */
export function cleanAuthoritative(next: unknown): CronSnapshot | null {
  if (!next || typeof next !== 'object') return null
  const o = next as Record<string, unknown>
  if (
    !Array.isArray(o.tasks) ||
    !Array.isArray(o.runs) ||
    typeof o.day !== 'string' ||
    !Array.isArray(o.fired) ||
    !Array.isArray(o.missed)
  ) {
    return null
  }
  try {
    const doc = parseCronDoc(JSON.stringify({ schemaVersion: 1, tasks: o.tasks, runs: o.runs }))
    return {
      tasks: doc.tasks,
      runs: doc.runs,
      day: o.day,
      fired: o.fired.filter((x): x is string => typeof x === 'string'),
      missed: o.missed.filter((x): x is string => typeof x === 'string'),
    }
  } catch {
    return null
  }
}

export function createCron(opts: CronOptions = {}): CronApi {
  const clock = opts.now ?? (() => new Date())
  const raw = opts.storage?.get(CRON_DOC_KEY) ?? null
  const doc = parseCronDoc(raw)
  const tasks = ref<CronTask[]>(doc.tasks)
  const runs = ref<CronRun[]>(doc.runs)
  const now = ref(clock())

  // 今天的调度状态与任务/记录放同一个键（mirror reminders：写它们的时机天然在一起）
  const sched = ref<RuntimeState>({ day: '', fired: [], missed: [] })
  try {
    const o = raw ? (JSON.parse(raw) as Partial<RuntimeState>) : null
    if (o && typeof o === 'object') {
      if (typeof o.day === 'string') sched.value.day = o.day
      if (Array.isArray(o.fired)) sched.value.fired = o.fired.filter((x) => typeof x === 'string')
      if (Array.isArray(o.missed)) sched.value.missed = o.missed.filter((x) => typeof x === 'string')
    }
  } catch {
    /* parseCronDoc 已兜住主文档；这三个字段读不到就当全新一天 */
  }

  const snapshot = (): CronSnapshot => ({
    tasks: JSON.parse(JSON.stringify(tasks.value)) as CronTask[],
    runs: JSON.parse(JSON.stringify(runs.value)) as CronRun[],
    day: sched.value.day,
    fired: [...sched.value.fired],
    missed: [...sched.value.missed],
  })

  /** 回填 Rust 返回的权威快照（形状不对 / 深层清洗失败就忽略） */
  function applyAuthoritative(next: unknown): void {
    const clean = cleanAuthoritative(next)
    if (!clean) return
    const changed =
      JSON.stringify([tasks.value, runs.value, sched.value]) !==
      JSON.stringify([
        clean.tasks,
        clean.runs,
        { day: clean.day, fired: clean.fired, missed: clean.missed },
      ])
    if (!changed) return
    tasks.value = clean.tasks
    runs.value = clean.runs
    sched.value = { day: clean.day, fired: clean.fired, missed: clean.missed }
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
          CRON_DOC_KEY,
          JSON.stringify({
            schemaVersion: 1,
            tasks: snap.tasks,
            runs: snap.runs,
            day: snap.day,
            fired: snap.fired,
            missed: snap.missed,
          }),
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
          onWriteError(`「${CRON_DOC_KEY}」没能写入磁盘：${String(e)}。当前改动只在内存里，重启会丢。`)
        }
      })
      .catch(() => {})
    return writeChain
  }

  function record(
    taskId: string,
    status: CronRun['status'],
    text: string | undefined,
    error: string | undefined,
    convId?: string | null,
  ): void {
    runs.value = appendRun(runs.value, {
      id: `r${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`,
      taskId,
      at: Math.floor(clock().getTime() / 1000),
      status,
      ...(text !== undefined ? { text: clipRunText(text) } : {}),
      // 错误统一收窄（截断 + URL/路径隐去）：它会落盘，也会被用户截屏转发（硬化批 3）
      ...(error !== undefined ? { error: clipRunError(error) } : {}),
      ...(convId ? { convId } : {}),
    })
  }

  /**
   * 执行与建任务共用的服务选择（硬化批 2，纯函数在 `cron.chooseProvider`）：
   * **只认任务里存的那个 id**，找不到不回落 —— 静默换家等于替用户换一家服务花钱。
   */
  function pickProvider(taskProviderId: string): { ok: true; id: string } | { ok: false; reason: string } {
    return chooseProvider(taskProviderId, opts.providers?.() ?? [])
  }

  /**
   * 跑一个任务。**跑完的判据是 done 帧**（或错误帧 / 本地超时），不是 await ——
   * Rust 那边 spawn 后立刻返回，await 只代表"受理了"。
   */
  async function execute(task: CronTask): Promise<void> {
    const pick = pickProvider(task.providerId)
    if (!pick.ok) {
      record(task.id, 'error', undefined, pick.reason)
      // 找不到 provider 也是「这次触发发生过」：同样在任务账本留一条 failed（给了 tasks 才记）
      const orphan = opts.tasks?.start(task.prompt)
      if (orphan) opts.tasks?.settle(orphan.id, 'failed')
      await persist()
      return
    }
    const provider = pick.id
    if (opts.runAgent) {
      // 真正的 agentTurn 循环：工具 / 轮次 / usage / 任务账本都由后台宿主负责（runAgent 一定 resolve）
      const r = await opts.runAgent(task.prompt, provider).catch((e: unknown) => ({
        text: '',
        error: String(e),
        conversationId: null as string | null,
      }))
      if (r.error !== undefined) record(task.id, 'error', r.text || undefined, r.error, r.conversationId ?? null)
      else record(task.id, 'ok', r.text, undefined, r.conversationId ?? null)
      await persist()
      return
    }
    /** 调度统一的账本条目：这一次触发 = 一条任务；成功 / 失败跟着本次运行的收尾一起结算。 */
    const ledgerTask = opts.tasks?.start(task.prompt) ?? null
    let full = ''
    let failed: string | null = null
    let settled = false
    let guard: ReturnType<typeof setTimeout> | null = null
    let conversationId: string | null = null
    const settle = (): void => {
      if (settled) return
      settled = true
      if (guard !== null) clearTimeout(guard)
      if (failed !== null) record(task.id, 'error', full || undefined, failed, conversationId)
      else record(task.id, 'ok', full, undefined, conversationId)
      if (ledgerTask) opts.tasks?.settle(ledgerTask.id, failed !== null ? 'failed' : 'done')
      void persist()
    }
    // 事件流（F-15 P1a §2.2）：解析只走 `normalizeEvent`，收尾只认 `done`。
    // 定时任务不带 tools（工具面只在对话坞）；第三十九笔起注只读版面简报（system 块）。
    const ch = new Channel<unknown>()
    ch.onmessage = (raw) => {
      for (const ev of normalizeEvent(raw)) {
        if (ev.t === 'error') failed = ev.message
        else if (ev.t === 'text') full += ev.delta
        else if (ev.t === 'done') {
          // F-34：done.usage 挂到任务级累计（v1 独立 usage 帧已被 F-32 的 done.usage 取代）
          if (ledgerTask && ev.usage && ev.usage.totalTokens !== null) {
            opts.tasks?.recordUsage(ledgerTask.id, { totalTokens: ev.usage.totalTokens })
          }
          settle()
        }
      }
    }
    guard = setTimeout(() => {
      if (settled) return
      failed = '等了 3 分钟还没跑完，先放弃等待；那次对话如果还在跑，已经发了停止'
      if (conversationId) void invoke('ai_chat_cancel', { conversationId }).catch(() => undefined)
      settle()
    }, RUN_TIMEOUT_MS)
    /** 简报生成失败不能把定时任务弄死：降级成一句话如实带进 system 块 */
    const briefText = (): string => {
      if (!opts.brief) return ''
      try {
        return opts.brief()
      } catch {
        return '（版面简报生成失败）'
      }
    }
    void invoke<ConversationRef>('ai_chat', {
      providerId: provider,
      conversationId: null,
      // 「智囊笔」：注入了简报才有 system 块；没注入 = 数组里只有 user，逐字退回旧行为
      messages: [
        ...(opts.brief ? [{ role: 'system' as const, content: cronSystemBlock(briefText()) }] : []),
        { role: 'user' as const, content: task.prompt },
      ],
      onChunk: ch,
    })
      .then((r) => {
        conversationId = r.conversationId
        if (ledgerTask) opts.tasks?.attachRun(ledgerTask.id, r.conversationId)
      })
      .catch((e: unknown) => {
        if (settled) return
        failed = String(e)
        settle()
      })
  }

  function tick(): CronTask[] {
    now.value = clock()
    const today = localDay(now.value)
    if (sched.value.day !== today) {
      sched.value = { day: today, fired: [], missed: [] }
    }
    const { due, missed: toMiss } = dueTasks(tasks.value, [...sched.value.fired, ...sched.value.missed], now.value)
    if (toMiss.length) {
      for (const t of toMiss) {
        sched.value.missed.push(t.id)
        record(t.id, 'missed', undefined, `错过了（${t.time}，到点那一刻没跑成）—— 不补跑，这次没跑成`)
      }
    }
    const started: CronTask[] = []
    for (const t of due) {
      // 先记账后执行：执行通道挂了也不该下一分钟再跑一遍
      sched.value.fired.push(t.id)
      started.push(t)
      void execute(t)
    }
    if (toMiss.length || due.length) void persist()
    return started
  }

  let timer: ReturnType<typeof setInterval> | null = null

  function start(): void {
    if (timer !== null) return
    if (opts.canRun && !opts.canRun()) return
    tick()
    timer = setInterval(tick, 60_000)
  }

  function stop(): void {
    if (timer === null) return
    clearInterval(timer)
    timer = null
  }

  return {
    tasks,
    runs,
    now,
    add(picked) {
      // 建任务口也走同一判定（硬化批 2）：未知 / 空 providerId 不落盘 —— 否则会造出
      // 一条永远跑不了、每天记一次错的任务（批 1.1：'' / null 归一见 cron.addTask）
      const pick = pickProvider(picked.providerId ?? '')
      if (!pick.ok) return [pick.reason]
      const before = tasks.value.length
      const r = addTask(tasks.value, picked, clock().getTime())
      tasks.value = r.tasks
      // 有实际入库才落盘（一次全是拒收的提交不必空写一遍）
      if (tasks.value.length !== before) void persist()
      return r.rejected
    },
    remove(id) {
      tasks.value = removeTask(tasks.value, id)
      // 任务删了，它的运行记录也一起清（列表里挂着死任务的记录只会让人误会还能点）
      runs.value = runs.value.filter((r) => r.taskId !== id).slice(0, CRON_RUNS_MAX)
      void persist()
    },
    toggle(id) {
      const t = tasks.value.find((x) => x.id === id)
      if (!t) return
      tasks.value = setTaskEnabled(tasks.value, id, !t.enabled)
      void persist()
    },
    tick,
    start,
    stop,
  }
}
