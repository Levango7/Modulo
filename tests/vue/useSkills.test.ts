/**
 * `useSkills` 的胶水层单测（backlog ① 第三十三笔）。
 *
 * 判定全在 `skills.ts` 的纯函数里（那里已有独立测试），这里只钉必须活在 composable 的
 * 那一层：构造时读档、入库才落盘、全拒收不空写、remove/clearAll 无条件落盘、ref 共享。
 *
 * 三条夹具纪律（与 `useCron.test.ts` / `mcp.test.ts` 同源）：
 * - 种子必须在 `createSkills` **之前**写进 storage —— 构造时就读档，事后写它看不见；
 * - "写没写盘"一律读 `storage.get(KEY)` 反序列化（辅以 spy 计数），不只看 ref 变了；
 * - `Date.now()` 用假时钟钉死，重复 add 的 id 分配才能逐字断言。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import {
  createSkills,
  createSkillsRemote,
  tauriSkillsBridge,
  type SkillsBridge,
} from '../../src/vue/useSkills'
import { SKILL_DOC_KEY, parseSkills, serializeSkills, type Skill } from '../../src/vue/skills'
import { memoryStorage } from '../../src/vue/store'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => ({ skills: [], rejected: [] })),
}))

const NOW = 1_760_000_000_000
const BASE = NOW.toString(36)

const seedSkill = (over: Partial<Skill> = {}): Skill => ({
  id: 's-seed',
  name: '种下的',
  text: '种下的正文',
  chars: 5,
  addedAt: 1,
  ...over,
})

function makeSkills(seedRaw?: string) {
  const storage = memoryStorage()
  if (seedRaw !== undefined) storage.set(SKILL_DOC_KEY, seedRaw)
  const set = vi.spyOn(storage, 'set')
  const api = createSkills(storage)
  set.mockClear() // 构造期本就不写盘；计数只从"动作"开始
  const disk = (): Skill[] => parseSkills(storage.get(SKILL_DOC_KEY))
  return { storage, set, api, disk }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useSkills：构造时读档', () => {
  it('种子在 createSkills 之前写进盘上，构造出来就是那一条', async () => {
    const { api } = makeSkills(serializeSkills([seedSkill()]))
    expect(api.skills.value.map((s) => s.name)).toEqual(['种下的'])
  })

  it('缺档 / 坏档 / 结构不对都不抛，构造期也不写盘', async () => {
    for (const raw of [undefined, 'not json', '{}', '{"skills":"nope"}']) {
      const { api, storage, set } = makeSkills(raw)
      expect(api.skills.value).toEqual([])
      expect(storage.get(SKILL_DOC_KEY)).toBe(raw === undefined ? null : raw)
      expect(set).not.toHaveBeenCalled()
    }
  })
})

describe('useSkills：add 才有条件落盘', () => {
  it('入库即落盘，读回来是同一个列表', async () => {
    const { api, disk, set } = makeSkills()
    const rejected = await api.add([
      { name: '甲', text: '正文甲' },
      { name: '乙', text: '正文乙' },
    ])
    expect(rejected).toEqual([])
    expect(set).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenCalledWith(SKILL_DOC_KEY, expect.any(String))
    expect(disk().map((s) => s.name)).toEqual(['甲', '乙'])
    expect(disk()[0]!.addedAt).toBe(Math.floor(NOW / 1000))
  })

  it('一条入库一条被拒：只落入库那条，理由逐条传出来', async () => {
    const { api, disk, set } = makeSkills()
    const rejected = await api.add([
      { name: '甲', text: '正文甲' },
      { name: '甲', text: '同名再来' },
    ])
    expect(rejected).toHaveLength(1)
    expect(rejected[0]).toContain('已经有这条技能')
    expect(set).toHaveBeenCalledTimes(1)
    expect(disk().map((s) => s.name)).toEqual(['甲'])
  })

  it('一次全拒收不空写盘', async () => {
    const { storage, api, set } = makeSkills()
    const rejected = await api.add([{ name: '', text: '没有名字' }])
    expect(rejected).toHaveLength(1)
    expect(rejected[0]).toContain('没有名字')
    expect(api.skills.value).toEqual([])
    expect(storage.get(SKILL_DOC_KEY)).toBeNull()
    expect(set).not.toHaveBeenCalled()
  })

  it('盘上已有老档时全拒收也不重写一遍', async () => {
    const seed = serializeSkills([seedSkill()])
    const { storage, api, set } = makeSkills(seed)
    expect(await api.add([{ name: '种下的', text: '同名会被拒' }])).toHaveLength(1)
    expect(set).not.toHaveBeenCalled()
    expect(storage.get(SKILL_DOC_KEY)).toBe(seed)
  })

  it('重复 add 的 id 分配：同毫秒撞车时按 -1/-2 让位', async () => {
    const { api, disk } = makeSkills()
    await api.add([
      { name: '甲', text: '甲' },
      { name: '乙', text: '乙' },
    ])
    await api.add([
      { name: '丙', text: '丙' },
      { name: '丁', text: '丁' },
    ])
    expect(disk().map((s) => s.id)).toEqual([
      `s${BASE}0`,
      `s${BASE}1`,
      `s${BASE}0-1`,
      `s${BASE}1-1`,
    ])
    const ids = disk().map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('useSkills：remove / clearAll 无条件落盘', () => {
  it('remove 命中即落盘，盘上少了那条', async () => {
    const { api, disk, set } = makeSkills(
      serializeSkills([seedSkill(), seedSkill({ id: 's-2', name: '第二条' })]),
    )
    await api.remove('s-seed')
    expect(set).toHaveBeenCalledTimes(1)
    expect(disk().map((s) => s.name)).toEqual(['第二条'])
  })

  it('remove 未知 id 也照写一遍盘（源码无条件 save），内容不变', async () => {
    const seed = serializeSkills([seedSkill()])
    const { storage, api, disk, set } = makeSkills(seed)
    await api.remove('不存在')
    expect(set).toHaveBeenCalledTimes(1)
    expect(storage.get(SKILL_DOC_KEY)).toBe(seed)
    expect(disk().map((s) => s.name)).toEqual(['种下的'])
  })

  it('clearAll 后盘上是空数组', async () => {
    const { storage, api, disk, set } = makeSkills(serializeSkills([seedSkill()]))
    await api.clearAll()
    expect(api.skills.value).toEqual([])
    expect(set).toHaveBeenCalledTimes(1)
    expect(disk()).toEqual([])
    expect(JSON.parse(storage.get(SKILL_DOC_KEY)!)).toEqual({ schemaVersion: 1, skills: [] })
  })
})

describe('useSkills：ref 响应式共享', () => {
  it('两处持有同一个 ref：经 API 加 / 删 / 清，两侧同步且同步触发监听', async () => {
    const { api } = makeSkills()
    const left = api.skills
    const right = api.skills
    expect(left).toBe(right)
    const lengths: number[] = []
    const stop = watch(left, (v) => lengths.push(v.length), { flush: 'sync' })

    await api.add([{ name: '甲', text: '正文' }])
    expect(right.value.map((s) => s.name)).toEqual(['甲'])
    await api.remove(right.value[0]!.id)
    expect(left.value).toEqual([])
    await api.clearAll()
    expect(lengths).toEqual([1, 0, 0])
    stop()
  })
})

describe('F-26：useSkills.editText 落盘', () => {
  it('改正文即落盘；拒收理由回传且不写盘', async () => {
    const { api, disk, set } = makeSkills(serializeSkills([seedSkill()]))
    expect(await api.editText('s-seed', '新正文')).toEqual([])
    expect(set).toHaveBeenCalledTimes(1)
    expect(disk()[0]).toMatchObject({ id: 's-seed', name: '种下的', text: '新正文', chars: 3 })

    set.mockClear()
    expect((await api.editText('s-seed', '   ')).length).toBe(1)
    expect(set).not.toHaveBeenCalled()
    expect(disk()[0]!.text).toBe('新正文')
  })
})

describe('F-28：useSkills.replaceAll 回填并落盘', () => {
  it('整份替换后盘上同步；坏条目经 serialize→parse 清洗丢弃', async () => {
    const { api, disk, set } = makeSkills(serializeSkills([seedSkill()]))
    await api.replaceAll([seedSkill({ id: 's-2', name: '换上的', text: '新正文' })])
    expect(set).toHaveBeenCalledTimes(1)
    expect(api.skills.value.map((s) => s.id)).toEqual(['s-2'])
    expect(disk()[0]).toMatchObject({ id: 's-2', name: '换上的', text: '新正文' })

    await api.replaceAll([{ ...seedSkill({ id: 's-3' }), name: '   ' }])
    expect(api.skills.value).toEqual([])
    expect(disk()).toEqual([])
  })
})

describe('F-37：桌面端 Rust 技能写路径（createSkillsRemote）', () => {
  const bridgeOf = (over: Partial<SkillsBridge> = {}): SkillsBridge => ({
    add: async () => ({ skills: [], rejected: [] }),
    editText: async () => ({ skills: [], rejected: [] }),
    remove: async () => ({ skills: [], rejected: [] }),
    clearAll: async () => ({ skills: [], rejected: [] }),
    replaceAll: async () => ({ skills: [], rejected: [] }),
    ...over,
  })

  it('初始镜像读 storage；五条命令都走 bridge 并同步权威 skills', async () => {
    const storage = memoryStorage()
    storage.set(SKILL_DOC_KEY, serializeSkills([seedSkill()]))
    const calls: unknown[] = []
    const added = seedSkill({ id: 's-2', name: '新技能', text: '正文' })
    const bridge = bridgeOf({
      add: async (picked) => {
        calls.push(['add', picked.length])
        return { skills: [seedSkill(), added], rejected: [] }
      },
      editText: async (id, text) => {
        calls.push(['edit', id, text])
        return { skills: [seedSkill({ id, text, chars: text.length })], rejected: [] }
      },
      replaceAll: async (skills) => {
        calls.push(['replace', skills.length])
        return { skills: skills as Skill[], rejected: [] }
      },
      remove: async (id) => {
        calls.push(['remove', id])
        return { skills: [], rejected: [] }
      },
      clearAll: async () => {
        calls.push(['clear'])
        return { skills: [], rejected: [] }
      },
    })
    const api = createSkillsRemote(storage, bridge)
    expect(api.skills.value.map((s) => s.id)).toEqual(['s-seed'])
    expect(await api.add([{ name: '新技能', text: '正文' }])).toEqual([])
    expect(api.skills.value.map((s) => s.id)).toEqual(['s-seed', 's-2'])
    expect(await api.editText('s-seed', '改')).toEqual([])
    expect(api.skills.value[0]!.text).toBe('改')
    await api.replaceAll([seedSkill({ id: 's-9', text: '回填', chars: 2 })])
    expect(api.skills.value.map((s) => s.id)).toEqual(['s-9'])
    await api.remove('s-9')
    expect(api.skills.value).toEqual([])
    await api.clearAll()
    expect(calls).toEqual([
      ['add', 1],
      ['edit', 's-seed', '改'],
      ['replace', 1],
      ['remove', 's-9'],
      ['clear'],
    ])
  })

  it('部分入库 + 拒收：镜像仍以权威 skills 为准并回传理由；bridge 抛错不脏旧镜像', async () => {
    const storage = memoryStorage()
    storage.set(SKILL_DOC_KEY, serializeSkills([seedSkill()]))
    const partial = bridgeOf({
      add: async () => ({
        skills: [seedSkill(), seedSkill({ id: 's-2', name: '新', text: '正文' })],
        rejected: ['「重复」已经有这条技能了'],
      }),
    })
    const a = createSkillsRemote(storage, partial)
    expect(await a.add([{ name: '新', text: '正文' }])).toEqual(['「重复」已经有这条技能了'])
    expect(a.skills.value.map((s) => s.id)).toEqual(['s-seed', 's-2'])

    const bad = bridgeOf({
      editText: async () => {
        throw new Error('磁盘只读')
      },
      remove: async () => {
        throw new Error('写失败')
      },
      clearAll: async () => {
        throw new Error('写失败')
      },
      replaceAll: async () => {
        throw new Error('写失败')
      },
    })
    const b = createSkillsRemote(storage, bad)
    expect((await b.editText('s-seed', '改'))[0]).toContain('磁盘只读')
    expect(b.skills.value.map((s) => s.id)).toEqual(['s-seed'])
    await b.remove('s-seed')
    await b.clearAll()
    await b.replaceAll([seedSkill({ id: 's-3', name: '不该进', text: 'x', chars: 1 })])
    expect(b.skills.value.map((s) => s.id)).toEqual(['s-seed'])
  })

  it('tauriSkillsBridge 五条命令都走字面 invoke；默认 bridge / 坏响应 / 非 Error 抛错兜底', async () => {
    const inv = vi.mocked(invoke)
    inv.mockClear()
    await tauriSkillsBridge.add([{ name: 'a', text: 'b' }])
    await tauriSkillsBridge.editText('s', 'x')
    await tauriSkillsBridge.remove('s')
    await tauriSkillsBridge.clearAll()
    await tauriSkillsBridge.replaceAll([seedSkill()])
    expect(inv.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['skills_add', { picked: [{ name: 'a', text: 'b' }] }],
      ['skills_edit', { id: 's', text: 'x' }],
      ['skills_remove', { id: 's' }],
      ['skills_clear', undefined],
      ['skills_replace', { skills: [seedSkill()] }],
    ])

    const storage = memoryStorage()
    storage.set(SKILL_DOC_KEY, serializeSkills([seedSkill()]))
    const def = createSkillsRemote(storage)
    expect(await def.add([{ name: 'x', text: 'y' }])).toEqual([])
    expect(def.skills.value).toEqual([])

    const weird = createSkillsRemote(storage, bridgeOf({
      add: async () => null as never,
      editText: async () => ({ skills: 'nope', rejected: 'nope' }) as never,
    }))
    expect(await weird.add([])).toEqual([])
    expect(await weird.editText('s', 'x')).toEqual([])
    expect(weird.skills.value).toEqual([])

    const bad = createSkillsRemote(storage, bridgeOf({
      add: async () => {
        throw '坏字符串'
      },
      editText: async () => {
        throw new Error('e')
      },
    }))
    expect(await bad.add([])).toEqual(['坏字符串'])
    expect((await bad.editText('s', 'x'))[0]).toBe('e')
    expect(bad.skills.value.map((s) => s.id)).toEqual(['s-seed'])
  })
})
