/**
 * 「定时任务」的**纯函数层**（改天换地 PR-F2，生态位第二格）。
 *
 * 与 `reminders.ts` 同一条纪律：全是纯函数 —— `now` 注入、不读时钟、不碰存储、不发请求；
 * 调度才可能被穷举断言（"到点跑 / 当天错过"这两种事实都必须能离线证明）。
 *
 * 四条产品边界（都是刻意的，§12.67 如实记）：
 * 1. **到点自动跑 AI = 未经确认花钱** —— 所以任务只能由用户显式创建，且**错过不补跑**：
 *    应用当时没开着，就记一条「错过」，不静默追赶（追赶等于替用户做"这笔钱该花"的决定）。
 * 2. **结果不自动写进版面**：跑完的结果存进运行记录（每条截 2000 字），全文落在那次
 *    ai_chat 自己的会话历史里 —— 会话列表看得见、点得进去。替用户改卡片是另一层决定，不在这笔里。
 * 3. **不做 cron 表达式**：v1 只有「每天 HH:MM」+ 可选的「每周几」多选（周报场景，第四十笔）
 *    + 可选的「每月几日」（月报场景，第四十二笔）；两者可同时设（**AND**，都要满足才跑）；
 *    表达式那套语法对普通人是一座山，先把「每天一次」和「每周一次」做对，语法面等真有需求再加。
 * 4. **粒度是分钟**：判定按 `HH:MM` 精确匹配（胶水层每分钟对一次表），错过与否在同一天内判定。
 */

/** 存储文档名；**必须登记进 `fileStorage.ts` 的 `DATA_KEYS`**（漏登记 = 写得下去、重启读不到） */
export const CRON_DOC_KEY = 'modulo.cron.v1'
/** 最多几个任务：再多就不是"替你盯几件事"，是拿后台当队列灌 */
export const CRON_MAX_TASKS = 8
/** 运行记录留最近几条（环形丢弃最旧的） */
export const CRON_RUNS_MAX = 20
/** 单条提示词的上限。**超长拒收不截断** —— 截断会悄悄改变任务语义 */
export const CRON_PROMPT_MAX = 4000
/** 运行结果进存档的上限；全文在 ai_chat 自己的会话历史里（会话列表可见） */
export const RUN_TEXT_MAX = 2000
/** 运行记录里错误文本的上限（硬化批 3）：错误是给人排查的，不是日志转储 */
export const RUN_ERROR_MAX = 300
/** 错误完全被隐去时的中性兜底（不能给空串 —— 界面会显示一条没有原因的失败） */
export const RUN_ERROR_HIDDEN = '出错了（细节已隐去，请检查模型服务设置）'

export const HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

/** 周几的展示标签（index 0 = 周日，与 `Date.getDay()` 同口径） */
export const WEEKDAY_LABELS: readonly string[] = ['日', '一', '二', '三', '四', '五', '六']

/** 每周几的人话（如 `[1, 5]` → 「一五」）；空 = 空串（调用方显示「每天」） */
export function weekdayLabel(days: readonly number[] | undefined): string {
  if (!days?.length) return ''
  const sorted = [...days].sort((a, b) => a - b)
  return sorted.map((d) => WEEKDAY_LABELS[d] ?? String(d)).join('')
}

/**
 * 「周报」预设模板（第四十笔）：一键填入表单的提示词骨架。
 * 只读口径写死在文案里 —— 与「智囊笔」的只读边界同一立场（无人值守不改卡）。
 */
export const WEEKLY_REPORT_PROMPT =
  '写一份本周小结，先结论后细节，不编造摘要里没有的数据：' +
  '①待办：本周勾选了几条、新增几条、还剩几条没做完（逐条列标题）；' +
  '②习惯：每个打卡步骤本周完成情况；' +
  '③倒数日：本周到期或三天内将到期的；' +
  '④记账：本周收入与支出合计；' +
  '⑤速记 / 资料：本周新增了什么。' +
  '这是定时任务，只输出报告，不要修改任何卡片。'

/**
 * 「月报」预设模板（第四十二笔）：一键填入表单的提示词骨架。
 * 与周报同源同立场：只读口径写死在文案里，无人值守不改卡。
 */
export const MONTHLY_REPORT_PROMPT =
  '写一份本月小结，先结论后细节，不编造摘要里没有的数据：' +
  '①待办：本月勾选了几条、新增几条、月末还剩几条没做完（逐条列标题）；' +
  '②习惯：每个打卡步骤本月完成天数与达标情况；' +
  '③倒数日：本月到期或下月三天内将到期的；' +
  '④记账：本月收入与支出合计，与上月比是多是少；' +
  '⑤速记 / 资料：本月新增了什么。' +
  '这是定时任务，只输出报告，不要修改任何卡片。'

/** 每月几日的人话（如 1 → 「每月 1 号」）；undefined = 每天（调用方不显示这一段） */
export function monthdayLabel(day: number | undefined): string {
  if (day === undefined) return ''
  return `每月 ${day} 号`
}

export interface CronTask {
  id: string
  prompt: string
  /** `HH:MM`，本地时间 */
  time: string
  /**
   * 每周几跑（0=周日 … 6=周六）。**缺省 / 空 = 每天**（旧档逐字兼容 —— 老任务没有这
   * 个字段，行为必须一天不少；周报类任务填具体几天，如 `[5]` = 只在周五跑）。
   */
  weekday?: number[]
  /**
   * 每月几日跑（**1–31，单选**；第四十二笔）。缺省 = 每天（旧档逐字兼容）；月报类
   * 任务填具体哪天，如 1 = 只在每月 1 号跑。**该月没有这一天**（2 月的 31 号）⇒
   * 当天 `getDate()` 永远不等于它，天然安静跳过，不报错也不记错过。
   * 与 `weekday` 同设 = **AND**（周几与月几都要满足）。
   */
  monthday?: number
  /** 用哪个模型服务跑；执行时**只认这个 id**，找不到就失败（不许静默换家，硬化批 2） */
  providerId: string
  enabled: boolean
  createdAt: number
}

export interface CronRun {
  id: string
  taskId: string
  /** 完成时刻（秒） */
  at: number
  status: 'ok' | 'error' | 'missed'
  /** `ok` 时的结果正文（截到 `RUN_TEXT_MAX`；全文在会话历史） */
  text?: string
  /** `error` / `missed` 时的人话原因 */
  error?: string
  /**
   * 那次对话的会话 id（第四十三笔）。运行记录只截 2000 字，全文在会话历史里 ——
   * 从前界面只能写「全文在那次对话里」，用户还得自己去列表里翻；带上 id 就能
   * 一键切过去。**旧档没有它也能读**（缺省 = 不显示那个按钮，其余逐字不变）。
   */
  convId?: string
}

export interface CronDoc {
  tasks: CronTask[]
  runs: CronRun[]
}

const isStr = (v: unknown): v is string => typeof v === 'string'

function cleanTask(it: Partial<CronTask> | null | undefined, taken: Set<string>): CronTask | null {
  if (!it || typeof it !== 'object') return null
  if (!isStr(it.id) || !it.id || taken.has(it.id)) return null
  const prompt = isStr(it.prompt) ? it.prompt.trim() : ''
  if (!prompt) return null
  // 读档也要有上限（硬化批 1）：新建路径一直拒收超长，手改 / 坏档却能把 10MB 提示词
  // 反复落盘、每个 due 分钟再发一次 —— 与 addTask 同口径丢弃，不改写用户原文
  if (prompt.length > CRON_PROMPT_MAX) return null
  if (!isStr(it.time) || !HM_RE.test(it.time.trim())) return null
  const wd = cleanWeekday(it.weekday)
  const md = cleanMonthday(it.monthday)
  // 坏形态**不回落每天**（硬化批 1）：一个坏档的 weekday 变成每天，就是每天自动花钱。
  // 只有「字段缺失」和「`weekday: []`」表示每天（旧档逐字兼容）。
  if (wd === null || md === null) return null
  taken.add(it.id)
  return {
    id: it.id,
    prompt,
    time: it.time.trim(),
    ...(wd.length ? { weekday: wd } : {}),
    ...(md !== undefined ? { monthday: md } : {}),
    providerId: isStr(it.providerId) ? it.providerId : '',
    enabled: it.enabled !== false,
    createdAt: typeof it.createdAt === 'number' && Number.isFinite(it.createdAt) ? it.createdAt : 0,
  }
}

/**
 * 每周几的清洗：整数 0–6、去重、升序。
 *
 * 返回 `null` = **坏形态**（键存在但不是数组，或非空数组清洗后一个合法值都没有）——
 * `cleanTask` 据此丢弃整条任务。`undefined`（字段缺失）与 `[]`（七个都不选）仍返回 `[]`，
 * 语义是「每天」：旧档与 UI 的默认表示，不能一起判坏。
 */
function cleanWeekday(raw: unknown): number[] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return null
  const seen = new Set<number>()
  for (const d of raw) {
    if (typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6) seen.add(d)
  }
  const out = [...seen].sort((a, b) => a - b)
  if (raw.length > 0 && out.length === 0) return null
  return out
}

/**
 * 每月几日的清洗：**整数 1–31 单选**。
 *
 * 返回 `null` = 坏形态（键存在但值不是合法月日）⇒ 丢弃整条任务；`undefined`（字段缺失）
 * 语义是「每天」。`null` / 字符串 / 0 / 32 / 小数都在这里被拦下，不再回落每天。
 */
function cleanMonthday(raw: unknown): number | undefined | null {
  if (raw === undefined) return undefined
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 31) return raw
  return null
}

function cleanRun(it: Partial<CronRun> | null | undefined, i: number): CronRun | null {
  if (!it || typeof it !== 'object') return null
  if (!isStr(it.taskId)) return null
  const status = it.status === 'ok' || it.status === 'error' || it.status === 'missed' ? it.status : null
  if (!status) return null
  return {
    // 运行记录的 id 允许兜底生成（旧档可能没写）
    id: isStr(it.id) && it.id ? it.id : `r-fallback-${i}`,
    taskId: it.taskId,
    at: typeof it.at === 'number' && Number.isFinite(it.at) ? it.at : 0,
    status,
    text: isStr(it.text) ? it.text : undefined,
    // 旧档里的长 / 带路径错误在**读回时**就收窄（下次 persist 后盘上也变短）；
    // 成功记录不该带错误（手改档里 `ok+error` 的组合不收，免得界面在「跑完」下行红字）
    error: status !== 'ok' && isStr(it.error) ? clipRunError(it.error) : undefined,
    convId: isStr(it.convId) && it.convId ? it.convId : undefined,
  }
}

/** 去重比较用的归一化（**只用于比较，不改用户原文**）：NFC/NFD 与零宽字符不该让
 * 视觉上同一句话的各一份在同一分钟各扣一次费。 */
function slotPrompt(prompt: string): string {
  return prompt.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '')
}

/** 盘上的文档不可信：逐条清洗，坏条目丢弃（同 parseKnowledge / parseAiDoc） */
export function parseCronDoc(raw: string | null): CronDoc {
  const empty: CronDoc = { tasks: [], runs: [] }
  if (!raw) return empty
  let o: unknown = null
  try {
    o = JSON.parse(raw)
  } catch {
    return empty
  }
  const doc = o as Partial<CronDoc> | null
  if (!doc || typeof doc !== 'object') return empty
  const taken = new Set<string>()
  const slots = new Set<string>()
  const tasks: CronTask[] = []
  if (Array.isArray(doc.tasks)) {
    for (const it of doc.tasks) {
      const t = cleanTask(it as Partial<CronTask>, taken)
      // 同一 (time, prompt) 只留第一条（硬化批 1）：新建路径本来就拒重，能出现重复的只有
      // 手改 / 坏档 —— 不折叠的话同一分钟会把这些任务全跑一遍，同一句话扣 N 次费。
      if (t) {
        const key = `${t.time}\u0000${slotPrompt(t.prompt)}`
        if (!slots.has(key)) {
          slots.add(key)
          tasks.push(t)
        }
      }
      if (tasks.length >= CRON_MAX_TASKS) break
    }
  }
  const runs: CronRun[] = []
  if (Array.isArray(doc.runs)) {
    for (const [i, it] of doc.runs.entries()) {
      const r = cleanRun(it as Partial<CronRun>, i)
      if (r) runs.push(r)
      if (runs.length >= CRON_RUNS_MAX) break
    }
  }
  return { tasks, runs }
}

export function serializeCronDoc(doc: CronDoc): string {
  return JSON.stringify({
    schemaVersion: 1,
    tasks: doc.tasks.slice(0, CRON_MAX_TASKS),
    runs: doc.runs.slice(0, CRON_RUNS_MAX),
  })
}

export function newTaskId(nowMs: number, taken: readonly string[] = []): string {
  const base = `c${nowMs.toString(36)}`
  let id = base
  let n = 0
  while (taken.includes(id)) id = `${base}-${++n}`
  return id
}

/** 模型服务候选（本层只用 id；与设置层 provider 形状兼容） */
export interface ProviderLite {
  id: string
}

export type ProviderPick = { ok: true; id: string } | { ok: false; reason: string }

/**
 * 执行 / 建任务时选择模型服务（硬化批 2）。
 *
 * **只认任务里存的那个 id**：一个都没有、id 为空、id 找不到 —— 都返回人话失败。
 * 以前「找不到就回落第一个可用」等于**替用户换了一家服务花钱**，而且运行记录不写实际
 * 使用的是谁；Rust 侧 `load_provider` 本来就 fail-closed，静默换家只发生在前端。
 */
export function chooseProvider(taskProviderId: string, providers: readonly ProviderLite[]): ProviderPick {
  if (!providers.length) {
    return { ok: false, reason: '没有可用的模型服务：先去「设置 → 实验室」配置并点「测试连接」' }
  }
  // 只把 trim 用于**判空**；匹配用原串（security M-2）：任务里存 ` p1` 时若 trim 后命中
  // 另一条 `p1`，就等于把执行落到了用户没指定的那家 —— 宁可 fail-closed。
  if (!taskProviderId.trim()) return { ok: false, reason: '这个任务还没指定模型服务：删掉重建并选一个服务' }
  if (!providers.some((p) => p.id === taskProviderId)) {
    return { ok: false, reason: '指定的模型服务已不存在：请选择一个现有服务' }
  }
  return { ok: true, id: taskProviderId }
}

/** 表单里的服务选择校正：清单里还有它就保留，否则落第一个（空清单 → `''`）。
 *  抽成纯函数是为了让「显示 A、提交 B」的校正逻辑有行为判据（仓库无组件测试设施）。 */
export function pickFormProvider(current: string, providers: readonly ProviderLite[]): string {
  return providers.some((p) => p.id === current) ? current : (providers[0]?.id ?? '')
}

export interface PickedTask {
  prompt: string
  time: string
  /** 每周几（0=周日…6=周六）；不给 / 空 = 每天 */
  weekday?: number[]
  /**
   * 每月几日（1–31 单选）；不给 = 每天。
   * **`''` 也是「不给」**：`v-model.number` 清空输入时给的是空串（批 1.1 回执 C-1），
   * 组件不必自己转一遍；盘上的 `monthday: ''` 仍按坏档丢弃（`cleanTask` 不归一化）。
   */
  monthday?: number | ''
  providerId?: string
}

/**
 * 建任务。三条闸门：提示词非空且 ≤ 上限（**超长拒收**，截断会改语义）、时间格式、
 * 同一时间同一条提示词不重复。
 */
export function addTask(
  tasks: readonly CronTask[],
  picked: PickedTask,
  nowMs: number,
): { tasks: CronTask[]; rejected: string[] } {
  const out = tasks.slice()
  const rejected: string[] = []
  const prompt = picked.prompt.trim()
  const time = picked.time.trim()
  if (!prompt) {
    rejected.push('提示词不能为空')
  } else if (prompt.length > CRON_PROMPT_MAX) {
    rejected.push(`提示词太长（上限 ${CRON_PROMPT_MAX} 字）——太长的活不适合一句话交给后台`)
  }
  if (!HM_RE.test(time)) rejected.push('时间要是 HH:MM（比如 09:00）')
  if (rejected.length) return { tasks: out, rejected }
  const weekday = cleanWeekday(picked.weekday)
  // UI 的「不限」在 v-model.number 清空时是空串（批 1.1 C-1）；只有这一种「空」被归一，
  // 0 / 32 / 1.5 / '5' 仍是坏值（盘上读到的 '' 也不归一，见 cleanTask）
  const monthday = cleanMonthday(picked.monthday === '' ? undefined : picked.monthday)
  // 新建口同样不放过坏重复规则（硬化批 1）：组件传进来的可能是 0 / 32 / 小数 / 杂数组，
  // 不能因为"反正是用户刚选的"就落成每天
  if (weekday === null || monthday === null) {
    if (weekday === null) rejected.push('重复规则不合法（周几要是 0–6 的整数）')
    if (monthday === null) rejected.push('重复规则不合法（每月几日要是 1–31 的整数）')
    return { tasks: out, rejected }
  }
  // 与读档同一条归一比较（security M-1）：新建口若只比原串，全角/半角等 NFKC 等价的两条
  // 会各入一条、同一分钟各扣一次费，重启后又被读档去重静默吞掉一条
  const slot = slotPrompt(prompt)
  if (out.some((t) => t.time === time && slotPrompt(t.prompt) === slot)) {
    rejected.push('这个时间已经有一条一样的任务了')
    return { tasks: out, rejected }
  }
  if (out.length >= CRON_MAX_TASKS) {
    rejected.push(`最多 ${CRON_MAX_TASKS} 个任务`)
    return { tasks: out, rejected }
  }
  out.push({
    id: newTaskId(nowMs, out.map((t) => t.id)),
    prompt,
    time,
    ...(weekday.length ? { weekday } : {}),
    ...(monthday !== undefined ? { monthday } : {}),
    providerId: picked.providerId ?? '',
    enabled: true,
    createdAt: Math.floor(nowMs / 1000),
  })
  return { tasks: out, rejected }
}

export function removeTask(tasks: readonly CronTask[], id: string): CronTask[] {
  return tasks.filter((t) => t.id !== id)
}

export function setTaskEnabled(tasks: readonly CronTask[], id: string, enabled: boolean): CronTask[] {
  return tasks.map((t) => (t.id === id ? { ...t, enabled } : t))
}

/** 今天的 `HH:MM`（本地时间；胶水层每分钟对一次表，靠这个相等判定"到点"） */
export function localHM(now: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(now.getHours())}:${p(now.getMinutes())}`
}

/**
 * 纯调度判定：**该跑的**（到点且今天没跑过）与**该记错过的**（时间已过、没跑过也没记过）。
 *
 * `done` 由胶水层传"今天已跑 ∪ 今天已记错过"的并集 —— 这一层不做状态机，只做判定，
 * 状态（day 翻天清空）归胶水层（与 useReminders 同一条分工）。
 */
export function dueTasks(
  tasks: readonly CronTask[],
  done: readonly string[],
  now: Date,
): { due: CronTask[]; missed: CronTask[] } {
  const hm = localHM(now)
  const today = now.getDay()
  const did = new Set(done)
  const due: CronTask[] = []
  const missed: CronTask[] = []
  for (const t of tasks) {
    if (!t.enabled || did.has(t.id)) continue
    // 周几过滤：不该跑的日子**直接跳过** —— 既不 due 也不 missed（周三扫一个周五才该跑的
    // 任务并记「错过」，等于每周都在提醒用户一个不存在的错过）。
    if (t.weekday?.length && !t.weekday.includes(today)) continue
    // 月几过滤（第四十二笔，与周几**同级**）：不该跑的日子直接跳过，既不 due 也不 missed。
    // 该月没有这一天（2 月 31）时 getDate() 永远不等于它 ⇒ 天然安静跳过。
    if (t.monthday !== undefined && t.monthday !== now.getDate()) continue
    if (t.time === hm) due.push(t)
    else if (t.time < hm) missed.push(t)
  }
  return { due, missed }
}

/** 结果进存档的截断：末尾说明全文在哪（会话历史），不装成全文 */
export function clipRunText(text: string, max: number = RUN_TEXT_MAX): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}…（结果很长，全文在那次对话里）`
}

/**
 * 错误进存档前的人话收窄（硬化批 3）：
 * - 截到 `RUN_ERROR_MAX`（末尾注明截断）；
 * - URL / Windows 盘符路径 / UNC / POSIX 用户目录替换成占位 —— 这些会随运行记录落盘，
 *   也会被用户截屏 / 转发；真正要排查的细节应在配置页看；
 * - 全被隐去时给中性兜底（空原因的失败行比不显示更糟）。
 * 旧档读回时也走这里（`cleanRun`）：长 / 带路径的旧记录在下次 persist 后被收窄。
 */
export function clipRunError(text: string, max: number = RUN_ERROR_MAX): string {
  // 停字符：空白 + 中英文常见标点 + 汉字（全角标点/汉字必须在内，否则 `https://x失败` 会把后文一起吞掉）
  const stop = '\\s，。；、：！？）)】\\]"\'【「」《》\\u4e00-\\u9fff'
  // URL 的停字符不放 `]`：IPv6 主机写成 `http://[::1]:11434/v1`，在 `]` 处截断会漏出后半段
  const urlStop = '\\s，。；、：！？）)】"\'【「」《》\\u4e00-\\u9fff'
  const out = text
    .replace(new RegExp(`https?:\\/\\/[^${urlStop}]+`, 'gi'), '（地址已隐去）')
    .replace(new RegExp(`\\\\\\\\[^${stop}]+`, 'g'), '（路径已隐去）')
    // UNC 正斜杠形态（`//server/share/x`）；URL 先替换过，这里不会误吞 scheme
    .replace(new RegExp(`\\/\\/[A-Za-z0-9._-]+\\/[^${stop}]*`, 'g'), '（路径已隐去）')
    // 用户目录整段隐去（含带空格的用户名）：Windows/macOS 账户目录完全可能带空格，
    // 只隐到第一个空格会留下姓氏与后续目录（security Minor-1）
    .replace(/[A-Za-z]:\\Users\\[^\r\n]+/g, '（路径已隐去）')
    .replace(/\/(?:Users|home)\/[^\r\n]+/g, '（路径已隐去）')
    .replace(new RegExp(`[A-Za-z]:[\\\\/][^${stop}]+`, 'g'), '（路径已隐去）')
    .replace(new RegExp(`(?:~\\/|\\/root\\/)[^${stop}]+`, 'g'), '（路径已隐去）')
    // 旧档里 validate_base_url 的「私网/保留地址（10.0.0.5）」与裸 host:port（reviewer I-1 / security I-1）
    .replace(/（\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?）/g, '（地址已隐去）')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}:\d{2,5}\b/g, '（地址已隐去）')
    // 私网 / 回环 / link-local：这些只可能是地址，不会误伤版本号（security I-1）
    .replace(/\b(?:10|127)\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '（地址已隐去）')
    .replace(/\b192\.168\.\d{1,3}\.\d{1,3}\b/g, '（地址已隐去）')
    .replace(/\b169\.254\.\d{1,3}\.\d{1,3}\b/g, '（地址已隐去）')
    .replace(/\b172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/g, '（地址已隐去）')
    .replace(/\[[0-9a-fA-F:]+\]/g, '（地址已隐去）')
    .replace(/\b(?:fe80|fc[0-9a-f]{2}|fd[0-9a-f]{2})[0-9a-f:]*\b/gi, '（地址已隐去）')
    .replace(/\blocalhost\b(?::\d+)?/gi, '（地址已隐去）')
    // 内网后缀域名（`router.local` / `metadata.internal` 等）
    .replace(/\b[A-Za-z][A-Za-z0-9._-]*\.(?:local|internal|lan|corp|home\.arpa)(?::\d+)?\b/gi, '（地址已隐去）')
    .trim()
  // 整条只剩占位符（或本来就是空白）⇒ 中性兜底：一条「原因就是一段地址」的记录没有排查价值
  if (!out || /^(（(?:地址|路径)已隐去）)+$/.test(out)) return RUN_ERROR_HIDDEN
  // 按码点截断（不切开代理对）；恰好 max 字原样返回
  const chars = Array.from(out)
  if (chars.length > max) {
    let cut = chars.slice(0, max).join('')
    // 截断点落在占位符内部时回退到它前面，别输出半个「（地址已」
    const open = cut.lastIndexOf('（')
    if (open >= 0 && ['（地址已隐去）', '（路径已隐去）'].some((p) => p.startsWith(cut.slice(open)))) {
      cut = cut.slice(0, open)
    }
    return `${cut}…（错误信息已截断）`
  }
  return out
}

/** 运行记录头插 + 环形丢弃最旧的 */
export function appendRun(runs: readonly CronRun[], run: CronRun): CronRun[] {
  return [run, ...runs].slice(0, CRON_RUNS_MAX)
}

/** 某个任务最近的一条运行记录（没有就是 undefined —— 界面据此显示"还没跑过"） */
export function lastRun(runs: readonly CronRun[], taskId: string): CronRun | undefined {
  return runs.find((r) => r.taskId === taskId)
}
