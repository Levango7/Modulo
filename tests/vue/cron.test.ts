import { describe, expect, it } from 'vitest'
import {
  addTask,
  appendRun,
  chooseProvider,
  clipRunError,
  clipRunText,
  CRON_MAX_TASKS,
  CRON_PROMPT_MAX,
  CRON_RUNS_MAX,
  dueTasks,
  lastRun,
  localHM,
  MONTHLY_REPORT_PROMPT,
  monthdayLabel,
  newTaskId,
  parseCronDoc,
  pickFormProvider,
  removeTask,
  RUN_ERROR_HIDDEN,
  RUN_ERROR_MAX,
  serializeCronDoc,
  setTaskEnabled,
  weekdayLabel,
  type CronRun,
  type CronTask,
} from '../../src/vue/cron'

const task = (over: Partial<CronTask> = {}): CronTask => ({
  id: 'c1',
  prompt: '把今天的待办整理成三句话',
  time: '09:00',
  providerId: 'p1',
  enabled: true,
  createdAt: 0,
  ...over,
})

describe('定时任务：盘上的文档不可信（PR-F2）', () => {
  it('没有文档 / 坏 JSON / 形状不对 —— 一律空档，不抛', () => {
    expect(parseCronDoc(null)).toEqual({ tasks: [], runs: [] })
    expect(parseCronDoc('{oops')).toEqual({ tasks: [], runs: [] })
    expect(parseCronDoc('{"tasks":"nope"}')).toEqual({ tasks: [], runs: [] })
  })

  it('坏任务丢弃、好任务留下（缺 id / 重 id / 空提示词 / 坏时间）', () => {
    const raw = JSON.stringify({
      tasks: [
        { id: 'a', prompt: '好的', time: '09:00' },
        { id: '', prompt: '没 id', time: '09:00' },
        { id: 'b', prompt: '  ', time: '09:00' },
        { id: 'c', prompt: '坏时间', time: '9:5' },
        { id: 'a', prompt: '重复 id', time: '10:00' },
        { id: 'd', prompt: ' 补默认 ', time: ' 22:30 ', enabled: false },
      ],
      runs: [{ taskId: 'a', status: 'ok', text: '结果', at: 1 }, null, { taskId: 'a', status: 'wat' }],
    })
    const doc = parseCronDoc(raw)
    expect(doc.tasks.map((t) => t.id)).toEqual(['a', 'd'])
    // 坏掉的 enabled / providerId / createdAt 回默认，不让 undefined 进界面
    expect(doc.tasks[1].enabled).toBe(false)
    expect(doc.tasks[1].providerId).toBe('')
    // 运行记录：合法的留、非法的丢；缺 id 的兜底生成
    expect(doc.runs).toHaveLength(1)
    expect(doc.runs[0].text).toBe('结果')
    expect(doc.runs[0].id).not.toBe('')
  })

  it('份数与记录条数的上限：盘上多出来的尾部丢掉', () => {
    const many = Array.from({ length: CRON_MAX_TASKS + 2 }, (_, i) => ({
      id: `c${i}`,
      prompt: `p${i}`,
      time: '09:00',
    }))
    expect(parseCronDoc(JSON.stringify({ tasks: many })).tasks).toHaveLength(CRON_MAX_TASKS)
    const runs: CronRun[] = Array.from({ length: CRON_RUNS_MAX + 5 }, (_, i) => ({
      id: `r${i}`,
      taskId: 'a',
      status: 'ok',
      at: i,
    }))
    expect(parseCronDoc(JSON.stringify({ tasks: [], runs })).runs).toHaveLength(CRON_RUNS_MAX)
  })

  it('序列化 → 解析往返一致', () => {
    const doc = parseCronDoc(
      serializeCronDoc({
        tasks: [task()],
        runs: [{ id: 'r1', taskId: 'c1', status: 'missed', at: 5, error: '错过了' }],
      }),
    )
    expect(doc.tasks).toEqual([task()])
    expect(doc.runs).toEqual([{ id: 'r1', taskId: 'c1', status: 'missed', at: 5, error: '错过了' }])
  })
})

describe('定时任务：建任务的三条闸门', () => {
  it('空提示词 / 太长 / 坏时间 —— 逐条拒收；**超长拒收不截断**（截断会改任务语义）', () => {
    const empty = addTask([], { prompt: '   ', time: '09:00' }, 1)
    expect(empty.rejected[0]).toContain('不能为空')
    const long = addTask([], { prompt: '字'.repeat(CRON_PROMPT_MAX + 1), time: '09:00' }, 1)
    expect(long.rejected[0]).toContain('太长')
    const badTime = addTask([], { prompt: '好的', time: '9:5' }, 1)
    expect(badTime.rejected[0]).toContain('HH:MM')
    // 三条全被拒：清单一个都没动
    expect(empty.tasks).toHaveLength(0)
    expect(long.tasks).toHaveLength(0)
    expect(badTime.tasks).toHaveLength(0)
  })

  it('同一时间同一条提示词不重复；份数上限', () => {
    const first = addTask([], { prompt: '早安', time: '09:00' }, 1)
    expect(first.tasks).toHaveLength(1)
    const dup = addTask(first.tasks, { prompt: ' 早安 ', time: '09:00' }, 2)
    expect(dup.tasks).toHaveLength(1)
    expect(dup.rejected[0]).toContain('一样的任务')
    const base = Array.from({ length: CRON_MAX_TASKS }, (_, i) =>
      task({ id: `c${i}`, prompt: `p${i}`, time: `0${i}:00` }),
    )
    const over = addTask(base, { prompt: '再来', time: '23:00' }, 3)
    expect(over.tasks).toHaveLength(CRON_MAX_TASKS)
    expect(over.rejected[0]).toContain(String(CRON_MAX_TASKS))
  })

  it('成功的路径：id 唯一、createdAt 落盘', () => {
    const r = addTask([], { prompt: 'a', time: '09:00' }, 1_700_000_000_123)
    const r2 = addTask(r.tasks, { prompt: 'b', time: '10:00' }, 1_700_000_000_123)
    expect(new Set(r2.tasks.map((t) => t.id)).size).toBe(2)
    expect(r.tasks[0].createdAt).toBe(1_700_000_000)
    expect(newTaskId(1, [r.tasks[0].id])).not.toBe(r.tasks[0].id)
  })

  it('移除与启停只动目标那一行', () => {
    const list = [task({ id: 'a' }), task({ id: 'b', enabled: false })]
    expect(removeTask(list, 'a').map((t) => t.id)).toEqual(['b'])
    expect(setTaskEnabled(list, 'b', true).find((t) => t.id === 'b')?.enabled).toBe(true)
    expect(setTaskEnabled(list, 'nope', true)).toHaveLength(2)
  })
})

describe('定时任务：调度判定（纯函数，now 注入）', () => {
  const at = (hm: string): Date => {
    const [h, m] = hm.split(':').map(Number)
    const d = new Date(2026, 10, 8, h, m, 0, 0)
    return d
  }

  it('到点 → due；已过 → missed；没到 → 两边都不是', () => {
    const list = [task({ time: '09:00' }), task({ time: '08:00' }), task({ time: '23:00' })]
    const r = dueTasks(list, [], at('09:00'))
    expect(r.due.map((t) => t.time)).toEqual(['09:00'])
    expect(r.missed.map((t) => t.time)).toEqual(['08:00'])
    const later = dueTasks(list, [], at('12:30'))
    expect(later.due).toHaveLength(0)
    expect(later.missed.map((t) => t.time)).toEqual(['09:00', '08:00'])
  })

  it('跑过 / 记过错过的（done 并集）不再出现；停用的任务两头都不进', () => {
    const list = [task(), task({ id: 'c2', time: '09:00', enabled: false })]
    expect(dueTasks(list, ['c1'], at('09:00'))).toEqual({ due: [], missed: [] })
    expect(dueTasks(list, [], at('10:00')).missed.map((t) => t.id)).toEqual(['c1'])
  })

  it('localHM 补零；错过与到点共用同一把尺', () => {
    expect(localHM(at('09:05'))).toBe('09:05')
    expect(localHM(at('23:07'))).toBe('23:07')
  })
})

describe('定时任务：运行记录', () => {
  it('截断要说明全文在哪（会话历史），不装成全文', () => {
    const short = '桩回复：收到。'
    expect(clipRunText(short)).toBe(short)
    const long = '字'.repeat(3000)
    expect(clipRunText(long).endsWith('（结果很长，全文在那次对话里）')).toBe(true)
    expect(clipRunText(long).length).toBeLessThan(3000)
  })

  it('convId：合法字符串保留；空串 / 数字 / 缺字段都不认（旧档照样读）', () => {
    const doc = parseCronDoc(
      JSON.stringify({
        tasks: [],
        runs: [
          { id: 'r1', taskId: 'c1', at: 1, status: 'ok', text: '摘要', convId: 'conv-1' },
          { id: 'r2', taskId: 'c1', at: 2, status: 'missed', error: '错过了', convId: '' },
          { id: 'r3', taskId: 'c1', at: 3, status: 'ok', text: '旧档', convId: 42 },
          { id: 'r4', taskId: 'c.dir', at: 4, status: 'ok', text: '没有这个字段' },
        ],
      }),
    )
    expect(doc.runs[0].convId).toBe('conv-1')
    expect(doc.runs[1].convId).toBeUndefined()
    expect(doc.runs[2].convId).toBeUndefined()
    expect(doc.runs[3].convId).toBeUndefined()
  })

  it('序列化往返：convId 原样回来，undefined 不写成 null', () => {
    const runs: CronRun[] = [
      { id: 'r1', taskId: 'c1', status: 'ok', at: 1, text: 'a', convId: 'conv-1' },
      { id: 'r2', taskId: 'c1', status: 'ok', at: 2, text: 'b' },
    ]
    const raw = serializeCronDoc({ tasks: [], runs })
    const back = parseCronDoc(raw)
    expect(back.runs[0].convId).toBe('conv-1')
    expect(back.runs[1].convId).toBeUndefined()
    expect(raw).not.toContain('"convId":null')
  })
  it('头插 + 环形丢弃最旧的；lastRun 取该任务最近一条', () => {
    let runs: CronRun[] = []
    for (let i = 0; i < CRON_RUNS_MAX + 3; i++) {
      runs = appendRun(runs, { id: `r${i}`, taskId: 'c1', status: 'ok', at: i, text: String(i) })
    }
    expect(runs).toHaveLength(CRON_RUNS_MAX)
    expect(runs[0].id).toBe(`r${CRON_RUNS_MAX + 2}`)
    runs = appendRun(runs, { id: 'rx', taskId: 'c2', status: 'error', at: 99, error: '坏了' })
    expect(lastRun(runs, 'c2')?.status).toBe('error')
    expect(lastRun(runs, 'c1')?.taskId).toBe('c1')
    expect(lastRun(runs, 'nope')).toBeUndefined()
  })
})

describe('cron：每周几（周报场景，第四十笔）', () => {
  it('parse：weekday 合法数组去重升序；坏形态不再是每天 —— 整条任务丢弃', () => {
    const doc = parseCronDoc(
      JSON.stringify({
        tasks: [
          { id: 'c1', prompt: '周报', time: '17:30', weekday: [5, 1, 5], providerId: 'p1', enabled: true },
          { id: 'c2', prompt: '坏形态', time: '08:00', weekday: ['x', 9, null], providerId: 'p1', enabled: true },
          { id: 'c3', prompt: '不是数组', time: '08:01', weekday: 3, providerId: 'p1', enabled: true },
        ],
        runs: [],
      }),
    )
    // 硬化批 1：坏档的 weekday 若回落成「每天」，就是每天自动花钱 ⇒ 直接丢弃
    expect(doc.tasks.map((t) => t.id)).toEqual(['c1'])
    expect(doc.tasks[0].weekday).toEqual([1, 5])
  })

  it('weekday: [] 仍是每天（空选择不是坏形态）；旧档语义不变', () => {
    const { tasks } = parseCronDoc(
      JSON.stringify({
        tasks: [{ id: 'c1', prompt: '每天', time: '09:00', weekday: [], providerId: 'p1', enabled: true }],
        runs: [],
      }),
    )
    expect(tasks).toHaveLength(1)
    expect('weekday' in tasks[0]).toBe(false)
    expect(dueTasks(tasks, [], new Date(2026, 10, 18, 9, 0)).due).toHaveLength(1)
  })

  it('旧档没有 weekday：每天照跑（逐字兼容，一天不少）', () => {
    const legacy = parseCronDoc(JSON.stringify({
      tasks: [{ id: 'c1', prompt: '旧任务', time: '09:00', providerId: 'p1', enabled: true }],
      runs: [],
    }))
    expect('weekday' in legacy.tasks[0]).toBe(false)
    for (const day of [0, 3, 6]) {
      const r = dueTasks(legacy.tasks, [], new Date(2026, 10, 8 + day, 9, 0))
      expect(r.due).toHaveLength(1)
    }
  })

  it('周五的任务：周三不跑也不记错过；周五才 due；周六出现算错过', () => {
    const { tasks } = parseCronDoc(
      JSON.stringify({
        tasks: [{ id: 'c1', prompt: '周报', time: '17:30', weekday: [5], providerId: 'p1', enabled: true }],
        runs: [],
      }),
    )
    // 2026-11-18 是周三
    const wed = dueTasks(tasks, [], new Date(2026, 10, 18, 17, 30))
    expect(wed.due).toHaveLength(0)
    expect(wed.missed).toHaveLength(0)
    // 2026-11-20 是周五
    const fri = dueTasks(tasks, [], new Date(2026, 10, 20, 17, 30))
    expect(fri.due.map((t) => t.id)).toEqual(['c1'])
    // 2026-11-21 是周六：过了 17:30 但今天不该跑 ⇒ 不记错过
    const sat = dueTasks(tasks, [], new Date(2026, 10, 21, 18, 0))
    expect(sat.due).toHaveLength(0)
    expect(sat.missed).toHaveLength(0)
  })

  it('addTask：weekday 持久化；空 = 不写字段（与旧档同形）', () => {
    const { tasks } = addTask([], { prompt: '周报', time: '17:30', weekday: [5] }, 0)
    expect(tasks[0].weekday).toEqual([5])
    const plain = addTask([], { prompt: '每天', time: '09:00' }, 0)
    expect('weekday' in plain.tasks[0]).toBe(false)
  })

  it('weekdayLabel：升序拼接；空 / 未给 = 空串（调用方显示「每天」）', () => {
    expect(weekdayLabel([5, 1])).toBe('一五')
    expect(weekdayLabel([])).toBe('')
    expect(weekdayLabel(undefined)).toBe('')
  })
})

describe('cron：每月几日（月报场景，第四十二笔）', () => {
  it('parse：monthday 只认真整数 1–31；坏形态不再是每天 —— 整条任务丢弃', () => {
    const doc = parseCronDoc(
      JSON.stringify({
        tasks: [
          { id: 'c1', prompt: '月报', time: '09:00', monthday: 1, providerId: 'p1', enabled: true },
          { id: 'c2', prompt: '月末', time: '09:01', monthday: 31, providerId: 'p1', enabled: true },
          { id: 'c3', prompt: '零', time: '09:02', monthday: 0, providerId: 'p1', enabled: true },
          { id: 'c4', prompt: '三十二', time: '09:03', monthday: 32, providerId: 'p1', enabled: true },
          { id: 'c5', prompt: '小数', time: '09:04', monthday: 1.5, providerId: 'p1', enabled: true },
          { id: 'c6', prompt: '字符串', time: '09:05', monthday: '5', providerId: 'p1', enabled: true },
        ],
        runs: [],
      }),
    )
    // 硬化批 1：坏月日不再回落「每天」，整条丢弃
    expect(doc.tasks.map((t) => t.id)).toEqual(['c1', 'c2'])
    expect(doc.tasks[0].monthday).toBe(1)
    expect(doc.tasks[1].monthday).toBe(31)
  })

  // 2026 年 11 月：1 号是周日、8 号是周日、18 号是周三；2 月只有 28 天
  it('旧档没有 monthday：每天照跑（逐字兼容）', () => {
    const legacy = parseCronDoc(
      JSON.stringify({
        tasks: [{ id: 'c1', prompt: '旧任务', time: '09:00', providerId: 'p1', enabled: true }],
        runs: [],
      }),
    )
    expect('monthday' in legacy.tasks[0]).toBe(false)
    for (const day of [1, 8, 18]) {
      const r = dueTasks(legacy.tasks, [], new Date(2026, 10, day, 9, 0))
      expect(r.due).toHaveLength(1)
    }
  })

  it('每月 1 号的任务：1 号才 due；8 号 / 18 号不跑也不记错过', () => {
    const { tasks } = parseCronDoc(
      JSON.stringify({
        tasks: [{ id: 'c1', prompt: '月报', time: '09:00', monthday: 1, providerId: 'p1', enabled: true }],
        runs: [],
      }),
    )
    const d1 = dueTasks(tasks, [], new Date(2026, 10, 1, 9, 0))
    expect(d1.due.map((t) => t.id)).toEqual(['c1'])
    for (const day of [8, 18]) {
      const r = dueTasks(tasks, [], new Date(2026, 10, day, 9, 0))
      expect(r.due).toHaveLength(0)
      expect(r.missed).toHaveLength(0)
    }
  })

  it('该月没有这一天（2 月 31 号）：安静跳过，不报错也不记错过', () => {
    const { tasks } = parseCronDoc(
      JSON.stringify({
        tasks: [{ id: 'c1', prompt: '月报', time: '09:00', monthday: 31, providerId: 'p1', enabled: true }],
        runs: [],
      }),
    )
    // 2026 年 2 月只有 28 天：扫到 28 号都不该跑
    for (const day of [20, 28]) {
      const r = dueTasks(tasks, [], new Date(2026, 1, day, 9, 0))
      expect(r.due).toHaveLength(0)
      expect(r.missed).toHaveLength(0)
    }
    // 12 月 31 号照跑
    const dec = dueTasks(tasks, [], new Date(2026, 11, 31, 9, 0))
    expect(dec.due.map((t) => t.id)).toEqual(['c1'])
  })

  it('weekday 与 monthday 同设 = AND：周几与月几都要满足', () => {
    const { tasks } = parseCronDoc(
      JSON.stringify({
        tasks: [{ id: 'c1', prompt: '周五的月报', time: '09:00', weekday: [5], monthday: 20, providerId: 'p1', enabled: true }],
        runs: [],
      }),
    )
    // 2026-11-20 是周五、又是 20 号 ⇒ 跑
    const both = dueTasks(tasks, [], new Date(2026, 10, 20, 9, 0))
    expect(both.due.map((t) => t.id)).toEqual(['c1'])
    // 2026-11-13 是周五但不是 20 号 ⇒ 不跑
    const friOnly = dueTasks(tasks, [], new Date(2026, 10, 13, 9, 0))
    expect(friOnly.due).toHaveLength(0)
    // 2026-12-20 是 20 号但不是周五 ⇒ 不跑
    const dayOnly = dueTasks(tasks, [], new Date(2026, 11, 20, 9, 0))
    expect(dayOnly.due).toHaveLength(0)
  })

  it('addTask：monthday 持久化；不给 = 不写字段', () => {
    const { tasks } = addTask([], { prompt: '月报', time: '09:00', monthday: 1 }, 0)
    expect(tasks[0].monthday).toBe(1)
    const plain = addTask([], { prompt: '每天', time: '09:00' }, 0)
    expect('monthday' in plain.tasks[0]).toBe(false)
  })

  it('monthdayLabel 与 MONTHLY_REPORT_PROMPT：人话 + 只读边界写死在文案里', () => {
    expect(monthdayLabel(1)).toBe('每月 1 号')
    expect(monthdayLabel(31)).toBe('每月 31 号')
    expect(monthdayLabel(undefined)).toBe('')
    expect(MONTHLY_REPORT_PROMPT).toContain('本月')
    expect(MONTHLY_REPORT_PROMPT).toContain('不要修改任何卡片')
  })
})

describe('定时任务硬化批 1：读档同口径 + 不重复花钱', () => {
  it('读档 prompt 超长：丢弃（与新建口同口径）；恰好上限保留', () => {
    const ok = 'x'.repeat(CRON_PROMPT_MAX)
    const { tasks } = parseCronDoc(
      JSON.stringify({
        tasks: [
          { id: 'c1', prompt: ok, time: '09:00', providerId: 'p1', enabled: true },
          { id: 'c2', prompt: `${ok}y`, time: '09:01', providerId: 'p1', enabled: true },
        ],
        runs: [],
      }),
    )
    expect(tasks.map((t) => t.id)).toEqual(['c1'])
  })

  it('读档 (time, prompt) 重复：只留第一条；同时间不同提示 / 同提示不同时间都保留', () => {
    const base = { providerId: 'p1', enabled: true }
    const { tasks } = parseCronDoc(
      JSON.stringify({
        tasks: [
          { id: 'c1', prompt: '周报', time: '09:00', ...base },
          { id: 'c2', prompt: '周报', time: '09:00', ...base },
          { id: 'c3', prompt: '日报', time: '09:00', ...base },
          { id: 'c4', prompt: '周报', time: '09:30', ...base },
        ],
        runs: [],
      }),
    )
    expect(tasks.map((t) => t.id)).toEqual(['c1', 'c3', 'c4'])
  })

  it('addTask：坏 weekday / monthday 拒收，不落成每天', () => {
    const badWd = addTask([], { prompt: '周报', time: '09:00', weekday: 3 as unknown as number[] }, 0)
    expect(badWd.tasks).toHaveLength(0)
    expect(badWd.rejected.join()).toContain('重复规则不合法')
    const badMd = addTask([], { prompt: '月报', time: '09:00', monthday: 32 }, 0)
    expect(badMd.tasks).toHaveLength(0)
    expect(badMd.rejected.join()).toContain('重复规则不合法')
  })
})

describe('定时任务硬化批 1.1：双复审回执', () => {
  it('weekday 的 0 / 6 边界：归一升序，周日与周六都 due、周一不 due（reviewer I-1）', () => {
    const { tasks } = parseCronDoc(
      JSON.stringify({
        tasks: [{ id: 'c1', prompt: '周末', time: '09:00', weekday: [6, 0], providerId: 'p1', enabled: true }],
        runs: [],
      }),
    )
    expect(tasks[0]!.weekday).toEqual([0, 6])
    // 2026-11-15 周日 / 11-14 周六 / 11-16 周一
    expect(dueTasks(tasks, [], new Date(2026, 10, 15, 9, 0)).due).toHaveLength(1)
    expect(dueTasks(tasks, [], new Date(2026, 10, 14, 9, 0)).due).toHaveLength(1)
    expect(dueTasks(tasks, [], new Date(2026, 10, 16, 9, 0)).due).toHaveLength(0)
  })

  it('显式 null 字段算坏形态（不是「缺失」）：weekday / monthday 各丢整条（reviewer I-2）', () => {
    const { tasks } = parseCronDoc(
      JSON.stringify({
        tasks: [
          { id: 'wd', prompt: '坏周几', time: '09:00', weekday: null, providerId: 'p1', enabled: true },
          { id: 'md', prompt: '坏月日', time: '09:01', monthday: null, providerId: 'p1', enabled: true },
        ],
        runs: [],
      }),
    )
    expect(tasks).toEqual([])
  })

  it('盘上的 monthday: "" 仍算坏档丢弃（只有 addTask 入参把「清空」当每天）', () => {
    const { tasks } = parseCronDoc(
      JSON.stringify({
        tasks: [{ id: 'c1', prompt: '坏月日', time: '09:00', monthday: '', providerId: 'p1', enabled: true }],
        runs: [],
      }),
    )
    expect(tasks).toEqual([])
  })

  it('去重先 trim 再比、并折叠零宽 / 全半角：变体只留一条（reviewer I-3 / security M-1）', () => {
    const base = { time: '09:00', providerId: 'p1', enabled: true }
    const { tasks } = parseCronDoc(
      JSON.stringify({
        tasks: [
          { id: 'c1', prompt: '周报（周五）', ...base },
          { id: 'c2', prompt: ' 周报（周五） ', ...base },
          { id: 'c3', prompt: '周\u200B报（周五）', ...base },
          { id: 'c4', prompt: '周报(周五)', ...base },
          { id: 'c5', prompt: '周报（周五）', ...base, time: '09:01' },
        ],
        runs: [],
      }),
    )
    // c4 是全角/半角 NFKC 等价（security M-1 的覆盖点），也应折叠
    expect(tasks.map((t) => t.id)).toEqual(['c1', 'c5'])
  })

  it('去重先于上限：重复项不占 8 条名额（reviewer I-3）', () => {
    const base = { time: '09:00', providerId: 'p1', enabled: true }
    const uniq = Array.from({ length: 8 }, (_, i) => ({ id: `u${i}`, prompt: `任务${i}`, ...base }))
    // 夹在中间的两条重复（不改变「8 条唯一」的结论）
    const { tasks: parsed } = parseCronDoc(
      JSON.stringify({
        tasks: [...uniq.slice(0, 4), { id: 'd1', prompt: '任务0', ...base }, ...uniq.slice(4), { id: 'd2', prompt: '任务7', ...base }],
        runs: [],
      }),
    )
    expect(parsed).toHaveLength(CRON_MAX_TASKS)
    expect(parsed.map((t) => t.id)).toEqual(uniq.map((t) => t.id))
  })

  it('addTask：monthday 清空（v-model.number 给空串）= 每天；0 / 32 仍拒收', () => {
    const daily = addTask([], { prompt: '每天', time: '09:00', monthday: '' }, 0)
    expect(daily.rejected).toEqual([])
    expect('monthday' in daily.tasks[0]!).toBe(false)
    expect(addTask([], { prompt: '零', time: '09:01', monthday: 0 }, 0).rejected.join()).toContain('重复规则不合法')
    expect(addTask([], { prompt: '三二', time: '09:02', monthday: 32 }, 0).rejected.join()).toContain('重复规则不合法')
  })

  it('addTask：恰好 4000 字保留、4001 拒收（M-6 边界）', () => {
    const ok = addTask([], { prompt: 'x'.repeat(CRON_PROMPT_MAX), time: '09:00' }, 0)
    expect(ok.tasks).toHaveLength(1)
    const bad = addTask([], { prompt: 'y'.repeat(CRON_PROMPT_MAX + 1), time: '09:01' }, 0)
    expect(bad.tasks).toHaveLength(0)
    expect(bad.rejected.join()).toContain('提示词太长')
  })
})

describe('定时任务硬化批 2：provider 严格化（不静默换家）', () => {
  const list = [{ id: 'p1' }, { id: 'p2' }]

  it('空列表 / 空 id / 未知 id 都是人话失败，且未知 id 绝不回落第一个', () => {
    const empty = chooseProvider('p1', [])
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.reason).toContain('没有可用的模型服务')
    expect(chooseProvider('', list)).toMatchObject({ ok: false })
    const unknown = chooseProvider('p9', list)
    expect(unknown.ok).toBe(false)
    expect(unknown).not.toHaveProperty('id')
    if (!unknown.ok) expect(unknown.reason).toContain('已不存在')
  })

  it('匹配用原串（不 trim）：` p1` 不会命中 `p1` 那一家（security M-2）', () => {
    expect(chooseProvider(' p1', list).ok).toBe(false)
    expect(chooseProvider('p1 ', list).ok).toBe(false)
  })

  it('已知 id 原样返回（不换字母、不 trim 掉内部字符）', () => {
    expect(chooseProvider('p2', list)).toEqual({ ok: true, id: 'p2' })
  })

  it('addTask：NFKC 等价提示词同时间拒收（与读档同口径，security M-1）', () => {
    const first = addTask([], { prompt: '周报（周五）', time: '09:00' }, 0)
    expect(first.tasks).toHaveLength(1)
    const second = addTask(first.tasks, { prompt: '周报(周五)', time: '09:00' }, 1000)
    expect(second.tasks).toHaveLength(1)
    expect(second.rejected.join()).toContain('已经有一条一样')
  })

  it('pickFormProvider：还在就保留，删了就落第一个，空清单给空串（校正逻辑的行为判据）', () => {
    expect(pickFormProvider('p2', list)).toBe('p2')
    expect(pickFormProvider('p9', list)).toBe('p1')
    expect(pickFormProvider('p2', [])).toBe('')
  })
})

describe('定时任务硬化批 3：运行记录错误截断 / 脱敏', () => {
  it('恰好 RUN_ERROR_MAX 字原样返回、不缀截断标记；超长才截', () => {
    const exact = 'x'.repeat(RUN_ERROR_MAX)
    expect(clipRunError(exact)).toBe(exact)
    const out = clipRunError('x'.repeat(RUN_ERROR_MAX + 50))
    expect(out.startsWith('x'.repeat(RUN_ERROR_MAX))).toBe(true)
    expect(out.length).toBeLessThan(RUN_ERROR_MAX + 30)
    expect(out).toContain('错误信息已截断')
  })

  it('先隐去再截断：落在 300 字之后的 URL 也必须被隐去', () => {
    const out = clipRunError(`${'x'.repeat(280)} https://10.0.0.5/secret 失败`)
    expect(out).not.toContain('10.0.0.5')
    expect(out).toContain('地址已隐去')
  })

  it('占位符被截断点切开时回退（不输出半个「（地址已」）', () => {
    // 295 + 空格 + 7 字占位 > 300 ⇒ 截断点落在占位符内部，必须回退到它前面
    const out = clipRunError(`${'x'.repeat(295)} https://10.0.0.5/secret`)
    expect(out.includes('（地址已隐去）') || !out.includes('（地址')).toBe(true)
  })

  it('URL / Windows 路径 / UNC 反斜杠 / UNC 正斜杠 / POSIX 用户目录都隐去', () => {
    expect(clipRunError('连接 https://10.0.0.5/v1/chat 失败')).not.toContain('10.0.0.5')
    expect(clipRunError('连接 https://10.0.0.5/v1/chat 失败')).toContain('地址已隐去')
    expect(clipRunError('命令 C:\\Users\\alice\\node.exe 失败')).not.toContain('alice')
    expect(clipRunError('命令 C:\\Users\\alice\\node.exe 失败')).toContain('路径已隐去')
    expect(clipRunError('读 \\\\srv\\share\\x 失败')).not.toContain('srv')
    expect(clipRunError('读 //srv/share/x 失败')).not.toContain('srv')
    expect(clipRunError('打开 /Users/alice/app/data.json 失败')).not.toContain('alice')
    // IPv6 的方括号不能被当成停字符（否则只隐去 scheme 一半）
    expect(clipRunError('连 http://[::1]:11434/v1 失败')).not.toContain('11434')
  })

  it('旧档 validate_base_url 形态：括号内网 IP / 裸 host:port 也隐去（reviewer I-1）', () => {
    expect(clipRunError('私网/保留地址（10.0.0.5）—— 模型服务要么是公网 https')).not.toContain('10.0.0.5')
    expect(clipRunError('连 metadata.internal:8080 失败')).not.toContain('metadata.internal')
    expect(clipRunError('连 192.168.1.10 失败')).not.toContain('192.168.1.10')
    expect(clipRunError('连 [fe80::1] 失败')).not.toContain('fe80')
    expect(clipRunError('连 localhost:11434 失败')).not.toContain('localhost')
  })

  it('带空格的用户名路径整段隐去（security Minor-1）', () => {
    const win = clipRunError('读 C:\\Users\\John Doe\\AppData\\Roaming\\x.json 失败')
    expect(win).not.toContain('Doe')
    expect(win).toContain('路径已隐去')
    const mac = clipRunError('打开 /Users/John Doe/Library/x.json 失败')
    expect(mac).not.toContain('Doe')
    expect(mac).toContain('路径已隐去')
  })

  it('URL 后紧跟中文（全角标点/汉字）时只隐去地址，不吞后文', () => {
    expect(clipRunError('连接https://x.example：失败')).toContain('失败')
    expect(clipRunError('连接https://x.example失败')).toContain('失败')
  })

  it('短文案与旧的「错过」说明逐字不变', () => {
    expect(clipRunError('API key 无效，去设置里重新填入')).toBe('API key 无效，去设置里重新填入')
    const missed = '错过了（09:00，到点那一刻没跑成）—— 不补跑，这次没跑成'
    expect(clipRunError(missed)).toBe(missed)
  })

  it('整条只剩占位符时给中性兜底（不允许一条没有排查价值的原因）', () => {
    expect(clipRunError('https://10.0.0.5/x')).toBe(RUN_ERROR_HIDDEN)
    expect(clipRunError('   ')).toBe(RUN_ERROR_HIDDEN)
  })

  it('读档时旧的长 / 带路径错误也被收窄（下一次 persist 后盘上变短）', () => {
    const { runs } = parseCronDoc(
      JSON.stringify({
        tasks: [],
        runs: [
          {
            id: 'r1',
            taskId: 'c1',
            at: 1,
            status: 'error',
            error: `读 C:\\Users\\alice\\secret.json 失败 ${'x'.repeat(400)}`,
          },
        ],
      }),
    )
    expect(runs[0]!.error).not.toContain('alice')
    expect(runs[0]!.error).toContain('路径已隐去')
    expect(runs[0]!.error?.length).toBeLessThan(RUN_ERROR_MAX + 30)
  })

  it('成功记录不携带 error（手改档 ok+error 不收，免得「跑完」下挂红字）', () => {
    const { runs } = parseCronDoc(
      JSON.stringify({
        tasks: [],
        runs: [{ id: 'r1', taskId: 'c1', at: 1, status: 'ok', error: '不该出现' }],
      }),
    )
    expect(runs[0]!.error).toBeUndefined()
  })
})
