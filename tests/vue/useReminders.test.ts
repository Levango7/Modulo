/**
 * 提醒胶水层（P0-④ 阶段 1）：去重、静默、跨天、设置落盘、桌面重启。
 *
 * 这一层最容易出的不是"算错"，而是"**每分钟重复弹同一条**"与"**重启后又弹一遍**"——
 * 前者靠 fired + 稳定 key，后者靠 `modulo.reminders.v1` 在 `DATA_KEYS` 里（桌面 `get` 只读
 * hydrate 出来的镜像；P0-③ 在自动备份上踩过一次同形状的坑）。最后一条用例把整条链跑真。
 */
import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { reactive } from 'vue'
import { createFallbackCardData } from '../../src/vue/cardDataFallback'
import { createFileStorage, hydrateData } from '../../src/vue/fileStorage'
import { memoryStorage, type StorageAdapter } from '../../src/vue/store'
import { DEFAULT_REMINDER_SETTINGS } from '../../src/vue/reminders'
import type { Reminder } from '../../src/vue/reminders'
import {
  cleanAuthoritative,
  REMINDERS_KEY,
  tauriRemindersBridge,
  useReminders,
  type RemindersBridge,
  type RemindersSnapshot,
} from '../../src/vue/useReminders'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => null),
}))

const at = (y: number, m: number, d: number, h = 9, min = 0) => new Date(y, m - 1, d, h, min, 0, 0)
const settle = async (n = 4): Promise<void> => {
  for (let i = 0; i < n; i++) await Promise.resolve()
}

function setup(
  opts: {
    clock: { now: Date }
    storage?: StorageAdapter
    deliver?: (items: Reminder[]) => void
    bridge?: RemindersBridge
    onWriteError?: (message: string | null) => void
  } = { clock: { now: at(2026, 10, 21) } },
) {
  const state = reactive(createFallbackCardData())
  const delivered: Reminder[][] = []
  const reminders = useReminders(() => state, {
    storage: opts.storage ?? memoryStorage(),
    bridge: opts.bridge,
    onWriteError: opts.onWriteError,
    now: () => opts.clock.now,
    deliver: (items) => {
      delivered.push(items)
      opts.deliver?.(items)
    },
  })
  return { state, reminders, delivered, clock: opts.clock }
}

describe('去重与静默', () => {
  it('同一天同一件事只投递一次（tick 每分钟都在跑）', () => {
    const { state, reminders, delivered, clock } = setup()
    state.countdown = { label: '发布', date: '2026-10-21' }
    expect(reminders.tick().map((r) => r.kind)).toEqual(['countdown'])
    clock.now = at(2026, 10, 21, 9, 1)
    expect(reminders.tick()).toEqual([])
    clock.now = at(2026, 10, 21, 23, 59)
    expect(reminders.tick()).toEqual([])
    expect(delivered).toHaveLength(1)
  })

  it('静默时段压住投递、但**不记**已提醒 —— 静默结束后同一天内补弹', () => {
    const clock = { now: at(2026, 10, 21, 13, 0) }
    const { state, reminders, delivered } = setup({ clock })
    state.countdown = { label: '发布', date: '2026-10-21' }
    reminders.setSettings({ quietStart: '12:00', quietEnd: '14:00' })
    expect(reminders.quietNow.value).toBe(true)
    expect(reminders.tick()).toEqual([])
    expect(delivered).toHaveLength(0)

    clock.now = at(2026, 10, 21, 14, 0)
    expect(reminders.tick().map((r) => r.kind)).toEqual(['countdown'])
  })

  it('关掉开关：事实还在（pending 不为空），但一条都不投', () => {
    const { state, reminders, delivered } = setup()
    state.countdown = { label: '发布', date: '2026-10-21' }
    reminders.setSettings({ enabled: false })
    expect(reminders.pending.value).toEqual([])
    expect(reminders.tick()).toEqual([])
    expect(delivered).toHaveLength(0)
  })

  it('跨天：昨天提醒过的，今天换了日子要重新提醒', () => {
    const clock = { now: at(2026, 10, 21, 9, 0) }
    const { state, reminders, delivered } = setup({ clock })
    state.countdown = { label: '发布', date: '2026-10-21' }
    reminders.tick()
    clock.now = at(2026, 10, 22, 9, 0)
    state.countdown = { label: '发布', date: '2026-10-22' }
    expect(reminders.tick().map((r) => r.key)).toEqual(['countdown:2026-10-22'])
    expect(delivered).toHaveLength(2)
  })

  it('第二张倒数日到站也照提醒（只看顶层会让它静默错过）', () => {
    const clock = { now: at(2026, 10, 21, 9, 0) }
    const { state, reminders, delivered } = setup({ clock })
    state.byInstance = { 'countdown:2': { countdown: { label: '验收', date: '2026-10-21' } } }
    expect(reminders.tick().map((r) => r.key)).toEqual(['countdown:2026-10-21'])
    expect(delivered).toHaveLength(1)
  })

  it('两张同一天到站：合成一条，名字都列上', () => {
    const clock = { now: at(2026, 10, 21, 9, 0) }
    const { state, reminders } = setup({ clock })
    state.countdown = { label: '发布', date: '2026-10-21' }
    state.byInstance = { 'countdown:2': { countdown: { label: '验收', date: '2026-10-21' } } }
    const r = reminders.tick()
    expect(r).toHaveLength(1)
    expect(r[0].title).toBe('今天是「发布」「验收」')
  })
})

describe('设置：落盘、读回、坏数据不炸', () => {
  it('改完立刻落盘；换一个实例读得回来', () => {
    const storage = memoryStorage()
    const first = setup({ clock: { now: at(2026, 10, 21) }, storage })
    first.reminders.setSettings({ quietStart: '21:30', habitAfter: '19:00', enabled: false })
    expect(JSON.parse(storage.get(REMINDERS_KEY)!).settings).toMatchObject({ quietStart: '21:30', habitAfter: '19:00', enabled: false })

    const second = setup({ clock: { now: at(2026, 10, 21) }, storage })
    expect(second.reminders.state.settings).toMatchObject({ quietStart: '21:30', habitAfter: '19:00', enabled: false })
  })

  it('时间串认不出时保留原值，不写进一个用户没选过的时段', () => {
    const { reminders } = setup()
    const before = { ...reminders.state.settings }
    reminders.setSettings({ quietStart: '9:5' })
    expect(reminders.state.settings.quietStart).toBe(before.quietStart)
    reminders.setSettings({ habitAfter: '' })
    expect(reminders.state.settings.habitAfter).toBe(before.habitAfter)
  })

  it('系统通知开关：默认开、可关、非布尔值不覆盖原值', () => {
    const storage = memoryStorage()
    const first = setup({ clock: { now: at(2026, 10, 21) }, storage })
    expect(first.reminders.state.settings.systemNotifications).toBe(true)
    first.reminders.setSettings({ systemNotifications: false })
    expect(JSON.parse(storage.get(REMINDERS_KEY)!).settings.systemNotifications).toBe(false)

    const second = setup({ clock: { now: at(2026, 10, 21) }, storage })
    expect(second.reminders.state.settings.systemNotifications).toBe(false)
    second.reminders.setSettings({ systemNotifications: 'yes' as unknown as boolean })
    expect(second.reminders.state.settings.systemNotifications).toBe(false)
  })

  it('盘上是坏 JSON / 坏字段：回默认值，不抛', () => {
    const storage = memoryStorage()
    storage.set(REMINDERS_KEY, '{坏')
    expect(setup({ clock: { now: at(2026, 10, 21) }, storage }).reminders.state.settings).toEqual(DEFAULT_REMINDER_SETTINGS)

    storage.set(REMINDERS_KEY, JSON.stringify({ settings: { enabled: 'yes', quietStart: '99:99', quietEnd: '08:00' }, day: 'x', fired: [1, 'a'] }))
    const r = setup({ clock: { now: at(2026, 10, 21) }, storage }).reminders
    expect(r.state.settings.enabled).toBe(DEFAULT_REMINDER_SETTINGS.enabled)
    expect(r.state.settings.quietStart).toBe(DEFAULT_REMINDER_SETTINGS.quietStart)
    expect(r.state.settings.quietEnd).toBe('08:00')
    expect(r.state.day).toBe('')
    expect(r.state.fired).toEqual(['a'])
  })
})

describe('定时器与存储的边角', () => {
  it('start 幂等、stop 之后不再对表（每分钟那条真的在跑）', async () => {
    vi.useFakeTimers()
    try {
      const clock = { now: at(2026, 10, 21, 9, 0) }
      const { state, reminders, delivered } = setup({ clock })
      state.countdown = { label: '发布', date: '2026-10-21' }
      reminders.start()
      expect(delivered).toHaveLength(1)
      reminders.start() // 幂等：不会多一个定时器
      clock.now = at(2026, 10, 21, 9, 30)
      state.birthdays = [{ id: 'b1', name: '妈妈', month: 10, day: 21 }]
      vi.advanceTimersByTime(60_000)
      expect(delivered).toHaveLength(2)

      reminders.stop()
      state.birthdays = [
        { id: 'b1', name: '妈妈', month: 10, day: 21 },
        { id: 'b2', name: '老陈', month: 10, day: 21 },
      ]
      vi.advanceTimersByTime(120_000)
      expect(delivered, 'stop 之后不该再投').toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('不给 storage 也能跑（内存态），setSettings 不抛', () => {
    const state = reactive(createFallbackCardData())
    const r = useReminders(() => state, { now: () => at(2026, 10, 21) })
    r.setSettings({ enabled: false })
    expect(r.state.settings.enabled).toBe(false)
    expect(r.tick()).toEqual([])
  })

  it('不注入时钟也能构造（生产路径：默认取真实时间）', () => {
    const state = reactive(createFallbackCardData())
    const r = useReminders(() => state)
    expect(r.state.settings).toEqual(DEFAULT_REMINDER_SETTINGS)
    expect(r.pending.value).toEqual([]) // 空内容下没有事实，与真实时钟无关
  })

  it('stop 在没启动时调用是安全的', () => {
    const { reminders } = setup()
    expect(() => reminders.stop()).not.toThrow()
  })

  it('盘上是对象但没有 settings 段：设置回默认值，其余字段照读', () => {
    const storage = memoryStorage()
    storage.set(REMINDERS_KEY, JSON.stringify({ day: '2026-10-21', fired: ['countdown:2026-10-21'] }))
    const r = setup({ clock: { now: at(2026, 10, 21) }, storage }).reminders
    expect(r.state.settings).toEqual(DEFAULT_REMINDER_SETTINGS)
    expect(r.state.fired).toEqual(['countdown:2026-10-21'])
  })

  it('盘上是 null / fired 不是数组：回默认值', () => {
    const storage = memoryStorage()
    storage.set(REMINDERS_KEY, 'null')
    expect(setup({ clock: { now: at(2026, 10, 21) }, storage }).reminders.state.fired).toEqual([])
    storage.set(REMINDERS_KEY, JSON.stringify({ settings: {}, day: '2026-10-21', fired: 'nope' }))
    expect(setup({ clock: { now: at(2026, 10, 21) }, storage }).reminders.state.fired).toEqual([])
  })

  it('存储写失败不拦投递（提醒不能因为写盘挂了就不响）', () => {
    const disk = memoryStorage()
    const throwing: StorageAdapter = {
      get: (k) => disk.get(k),
      set: () => {
        throw new Error('quota')
      },
    }
    const clock = { now: at(2026, 10, 21, 9, 0) }
    const { state, reminders, delivered } = setup({ clock, storage: throwing })
    state.countdown = { label: '发布', date: '2026-10-21' }
    expect(reminders.tick()).toHaveLength(1)
    expect(delivered).toHaveLength(1)
  })
})

/** 桌面适配器"启动 hydrate 成内存镜像、之后 get 只读镜像" —— 键没进 DATA_KEYS 就重启读不到 */describe('扛得住桌面重启（hydrate 只认 DATA_KEYS）', () => {
  const settle = () => new Promise((r) => setTimeout(r, 0))

  it('提醒过的事重启后不会再弹一遍', async () => {
    const disk = new Map<string, string>()
    const write = async (name: string, content: string) => void disk.set(name, content)
    const clock = { now: at(2026, 10, 21, 9, 0) }

    const first = setup({ clock, storage: createFileStorage({}, write) })
    first.state.countdown = { label: '发布', date: '2026-10-21' }
    expect(first.reminders.tick()).toHaveLength(1)
    await settle()
    expect(disk.has(REMINDERS_KEY), '提醒记录确实落了盘').toBe(true)

    const read = async (name: string) => disk.get(name) ?? null
    const second = setup({ clock, storage: createFileStorage(await hydrateData(read, async () => undefined, () => null), write) })
    second.state.countdown = { label: '发布', date: '2026-10-21' }
    expect(second.reminders.tick(), '重启后同一条不该再弹').toEqual([])
  })
})

describe('F-44：桌面端经 Rust 命令落盘', () => {
  it('落盘走 bridge 并回填权威快照；tick 的 day/fired 也经 bridge，不再写 storage', async () => {
    const storage = memoryStorage()
    const calls: RemindersSnapshot[] = []
    const bridge: RemindersBridge = {
      save: async (snap) => {
        calls.push(snap)
        // 模拟 Rust 同口径规范化：时间 trim、坏值过滤
        return {
          settings: {
            ...snap.settings,
            quietStart: snap.settings.quietStart.trim(),
            quietEnd: snap.settings.quietEnd.trim(),
            habitAfter: snap.settings.habitAfter.trim(),
          },
          day: /^\d{4}-\d{2}-\d{2}$/.test(snap.day) ? snap.day : '',
          fired: snap.fired.filter((x) => typeof x === 'string'),
        }
      },
    }
    const clock = { now: at(2026, 10, 21, 9, 0) }
    const { state, reminders } = setup({ clock, storage, bridge })
    reminders.setSettings({ quietStart: ' 21:30 ' })
    await settle()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.settings.quietStart).toBe(' 21:30 ')
    expect(reminders.state.settings.quietStart).toBe('21:30')
    expect(calls, '回填权威值不触发第二次写').toHaveLength(1)
    expect(storage.get(REMINDERS_KEY), '远端路径不写本地 storage').toBeNull()

    state.countdown = { label: '发布', date: '2026-10-21' }
    expect(reminders.tick()).toHaveLength(1)
    await settle()
    expect(calls).toHaveLength(2)
    expect(calls[1]!.day).toBe('2026-10-21')
    expect(calls[1]!.fired).toEqual(['countdown:2026-10-21'])
    expect(storage.get(REMINDERS_KEY)).toBeNull()
  })

  it('连续两次改动串行写；旧回传不回填', async () => {
    const pending: Array<(s: RemindersSnapshot) => void> = []
    const calls: RemindersSnapshot[] = []
    const bridge: RemindersBridge = {
      save: (snap) => {
        calls.push(snap)
        return new Promise<RemindersSnapshot>((resolve) => pending.push(resolve))
      },
    }
    const { reminders } = setup({ clock: { now: at(2026, 10, 21, 9, 0) }, bridge })
    reminders.setSettings({ enabled: false })
    reminders.setSettings({ habitAfter: '19:00' })
    await settle()
    expect(calls, '第二次写排队等第一次落盘').toHaveLength(1)
    expect(calls[0]!.settings.enabled).toBe(false)

    // 第一次的权威回传（旧）不能覆盖第二次已改的状态
    pending[0]!({
      settings: {
        enabled: false,
        quietStart: '00:00',
        quietEnd: '00:00',
        habitAfter: '20:00',
        systemNotifications: true,
      },
      day: '',
      fired: [],
    })
    await settle()
    expect(reminders.state.settings.habitAfter).toBe('19:00')
    expect(calls).toHaveLength(2)
    expect(calls[1]!.settings).toMatchObject({ enabled: false, habitAfter: '19:00' })

    pending[1]!({
      settings: {
        enabled: false,
        quietStart: '00:00',
        quietEnd: '00:00',
        habitAfter: '19:00',
        systemNotifications: true,
      },
      day: '',
      fired: [],
    })
    await settle()
    expect(reminders.state.settings).toMatchObject({ enabled: false, habitAfter: '19:00' })
    expect(calls).toHaveLength(2)
  })

  it('bridge 抛错 / 坏响应不脏镜像；错误经 onWriteError 报出并可清除', async () => {
    const errors: (string | null)[] = []
    let mode: 'throw' | 'bad' | 'ok' = 'throw'
    const seen: RemindersSnapshot[] = []
    const bridge: RemindersBridge = {
      save: async (snap) => {
        seen.push(snap)
        if (mode === 'throw') throw new Error('磁盘只读')
        if (mode === 'bad') return null as never
        return { settings: { ...snap.settings }, day: snap.day, fired: snap.fired }
      },
    }
    const { reminders } = setup({
      clock: { now: at(2026, 10, 21, 9, 0) },
      bridge,
      onWriteError: (m) => errors.push(m),
    })
    reminders.setSettings({ enabled: false })
    await settle()
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('「modulo.reminders.v1」没能写入磁盘')
    expect(errors[0]).toContain('磁盘只读')
    expect(reminders.state.settings.enabled).toBe(false)

    mode = 'bad'
    reminders.setSettings({ habitAfter: '19:00' })
    await settle()
    expect(seen).toHaveLength(2)
    expect(reminders.state.settings).toMatchObject({ enabled: false, habitAfter: '19:00' })
    expect(errors[1]).toBeNull()

    mode = 'ok'
    reminders.setSettings({ systemNotifications: false })
    await settle()
    expect(seen).toHaveLength(3)
    expect(errors[2]).toBeNull()
    expect(reminders.state.settings.systemNotifications).toBe(false)
  })

  it('tauriRemindersBridge 字面 invoke reminders_save，参数同形', async () => {
    const inv = vi.mocked(invoke)
    inv.mockReset()
    const snapshot: RemindersSnapshot = {
      settings: {
        enabled: false,
        quietStart: '21:30',
        quietEnd: '08:00',
        habitAfter: '19:00',
        systemNotifications: false,
      },
      day: '2026-10-21',
      fired: ['countdown:2026-10-21'],
    }
    const returned: RemindersSnapshot = {
      settings: { ...snapshot.settings },
      day: snapshot.day,
      fired: [...snapshot.fired],
    }
    inv.mockResolvedValueOnce(returned)
    await expect(tauriRemindersBridge.save(snapshot)).resolves.toEqual(returned)
    expect(inv.mock.calls[0]).toEqual([
      'reminders_save',
      { settings: snapshot.settings, day: '2026-10-21', fired: ['countdown:2026-10-21'] },
    ])
  })

  it('cleanAuthoritative：逐字段守卫，坏形状一律 null', () => {
    const ok = {
      settings: {
        enabled: false,
        quietStart: '21:30',
        quietEnd: '08:00',
        habitAfter: '19:00',
        systemNotifications: false,
      },
      day: '2026-10-21',
      fired: ['countdown:2026-10-21'],
    }
    expect(cleanAuthoritative(ok)).toEqual(ok)
    expect(cleanAuthoritative({ ...ok, fired: [] })).toEqual({ ...ok, fired: [] })
    expect(cleanAuthoritative({ ...ok, day: '' })).toEqual({ ...ok, day: '' })

    const bads: unknown[] = [
      null,
      'x',
      {},
      { ...ok, settings: 'x' },
      { ...ok, settings: { ...ok.settings, enabled: 'no' } },
      { ...ok, settings: { ...ok.settings, quietStart: 2130 } },
      { ...ok, settings: { ...ok.settings, quietStart: '99:99' } },
      { ...ok, settings: { ...ok.settings, quietEnd: null } },
      { ...ok, settings: { ...ok.settings, quietEnd: '9:5' } },
      { ...ok, settings: { ...ok.settings, habitAfter: [] } },
      { ...ok, settings: { ...ok.settings, habitAfter: '24:00' } },
      { ...ok, settings: { ...ok.settings, systemNotifications: 1 } },
      { ...ok, day: 20261021 },
      { ...ok, day: '2026-1-1' },
      { ...ok, fired: 'countdown:x' },
      { ...ok, fired: ['countdown:x', 42] },
    ]
    for (const bad of bads) expect(cleanAuthoritative(bad), JSON.stringify(bad)).toBeNull()
  })

  it('旧写的失败被忽略：不把新鲜状态报成写失败', async () => {
    const pending: Array<{ resolve: (s: RemindersSnapshot) => void; reject: (e: Error) => void }> = []
    const calls: RemindersSnapshot[] = []
    const errors: (string | null)[] = []
    const bridge: RemindersBridge = {
      save: (snap) => {
        calls.push(snap)
        return new Promise<RemindersSnapshot>((resolve, reject) => pending.push({ resolve, reject }))
      },
    }
    const { reminders } = setup({
      clock: { now: at(2026, 10, 21, 9, 0) },
      bridge,
      onWriteError: (m) => errors.push(m),
    })
    reminders.setSettings({ enabled: false })
    reminders.setSettings({ habitAfter: '19:00' })
    await settle()
    expect(calls).toHaveLength(1)
    pending[0]!.reject(new Error('旧写失败'))
    await settle()
    expect(errors, '旧写失败不报给用户').toEqual([])
    expect(calls).toHaveLength(2)

    pending[1]!.resolve({
      settings: { ...calls[1]!.settings },
      day: calls[1]!.day,
      fired: [...calls[1]!.fired],
    })
    await settle()
    expect(errors).toEqual([null])
    expect(reminders.state.settings).toMatchObject({ enabled: false, habitAfter: '19:00' })
  })
})

