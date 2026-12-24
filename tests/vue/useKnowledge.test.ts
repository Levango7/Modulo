/**
 * `useKnowledge` 的胶水层单测（backlog ① 第三十三笔）。
 *
 * 与 `useSkills.test.ts` 逐字同构：判定全在 `knowledge.ts` 的纯函数里（那里已有独立测试），
 * 这里只钉必须活在 composable 的那一层：构造时读档、入库才落盘、全拒收不空写、
 * remove/clearAll 无条件落盘、ref 共享。
 *
 * 三条夹具纪律（与 `useCron.test.ts` / `mcp.test.ts` 同源）：
 * - 种子必须在 `createKnowledge` **之前**写进 storage —— 构造时就读档，事后写它看不见；
 * - "写没写盘"一律读 `storage.get(KEY)` 反序列化（辅以 spy 计数），不只看 ref 变了；
 * - `Date.now()` 用假时钟钉死，重复 add 的 id 分配才能逐字断言。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import {
  createKnowledge,
  createKnowledgeRemote,
  tauriKnowledgeBridge,
  type KnowledgeBridge,
} from '../../src/vue/useKnowledge'
import {
  KNOWLEDGE_DOC_KEY,
  parseKnowledge,
  serializeKnowledge,
  type KnowledgeDoc,
} from '../../src/vue/knowledge'
import { memoryStorage } from '../../src/vue/store'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => ({ docs: [], rejected: [] })),
}))

const NOW = 1_760_000_000_000
const BASE = NOW.toString(36)

const seedDoc = (over: Partial<KnowledgeDoc> = {}): KnowledgeDoc => ({
  id: 'k-seed',
  name: '种下的',
  text: '种下的正文',
  chars: 5,
  addedAt: 1,
  truncated: false,
  ...over,
})

function makeKnowledge(seedRaw?: string) {
  const storage = memoryStorage()
  if (seedRaw !== undefined) storage.set(KNOWLEDGE_DOC_KEY, seedRaw)
  const set = vi.spyOn(storage, 'set')
  const api = createKnowledge(storage)
  set.mockClear() // 构造期本就不写盘；计数只从"动作"开始
  const disk = (): KnowledgeDoc[] => parseKnowledge(storage.get(KNOWLEDGE_DOC_KEY))
  return { storage, set, api, disk }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useKnowledge：构造时读档', () => {
  it('种子在 createKnowledge 之前写进盘上，构造出来就是那一份', async () => {
    const { api } = makeKnowledge(serializeKnowledge([seedDoc()]))
    expect(api.docs.value.map((d) => d.name)).toEqual(['种下的'])
  })

  it('缺档 / 坏档 / 结构不对都不抛，构造期也不写盘', async () => {
    for (const raw of [undefined, 'not json', '{}', '{"docs":"nope"}']) {
      const { api, storage, set } = makeKnowledge(raw)
      expect(api.docs.value).toEqual([])
      expect(storage.get(KNOWLEDGE_DOC_KEY)).toBe(raw === undefined ? null : raw)
      expect(set).not.toHaveBeenCalled()
    }
  })
})

describe('useKnowledge：add 才有条件落盘', () => {
  it('入库即落盘，读回来是同一个列表', async () => {
    const { api, disk, set } = makeKnowledge()
    const rejected = await api.add([
      { name: '甲', text: '正文甲' },
      { name: '乙', text: '正文乙' },
    ])
    expect(rejected).toEqual([])
    expect(set).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenCalledWith(KNOWLEDGE_DOC_KEY, expect.any(String))
    expect(disk().map((d) => d.name)).toEqual(['甲', '乙'])
    expect(disk()[0]!.addedAt).toBe(Math.floor(NOW / 1000))
    expect(disk()[0]!.truncated).toBe(false)
  })

  it('一份入库一份被拒：只落入库那份，理由逐条传出来', async () => {
    const { api, disk, set } = makeKnowledge()
    const rejected = await api.add([
      { name: '甲', text: '正文甲' },
      { name: '甲', text: '同名再来' },
    ])
    expect(rejected).toHaveLength(1)
    expect(rejected[0]).toContain('已经在资料里了')
    expect(set).toHaveBeenCalledTimes(1)
    expect(disk().map((d) => d.name)).toEqual(['甲'])
  })

  it('一次全拒收不空写盘', async () => {
    const { storage, api, set } = makeKnowledge()
    const rejected = await api.add([{ name: '', text: '没有文件名' }])
    expect(rejected).toHaveLength(1)
    expect(rejected[0]).toContain('没有文件名')
    expect(api.docs.value).toEqual([])
    expect(storage.get(KNOWLEDGE_DOC_KEY)).toBeNull()
    expect(set).not.toHaveBeenCalled()
  })

  it('盘上已有老档时全拒收也不重写一遍', async () => {
    const seed = serializeKnowledge([seedDoc()])
    const { storage, api, set } = makeKnowledge(seed)
    expect(await api.add([{ name: '种下的', text: '同名会被拒' }])).toHaveLength(1)
    expect(set).not.toHaveBeenCalled()
    expect(storage.get(KNOWLEDGE_DOC_KEY)).toBe(seed)
  })

  it('重复 add 的 id 分配：同毫秒撞车时按 -1/-2 让位', async () => {
    const { api, disk } = makeKnowledge()
    await api.add([
      { name: '甲', text: '甲' },
      { name: '乙', text: '乙' },
    ])
    await api.add([
      { name: '丙', text: '丙' },
      { name: '丁', text: '丁' },
    ])
    expect(disk().map((d) => d.id)).toEqual([
      `k${BASE}0`,
      `k${BASE}1`,
      `k${BASE}0-1`,
      `k${BASE}1-1`,
    ])
    const ids = disk().map((d) => d.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('useKnowledge：remove / clearAll 无条件落盘', () => {
  it('remove 命中即落盘，盘上少了那份', async () => {
    const { api, disk, set } = makeKnowledge(
      serializeKnowledge([seedDoc(), seedDoc({ id: 'k-2', name: '第二份' })]),
    )
    await api.remove('k-seed')
    expect(set).toHaveBeenCalledTimes(1)
    expect(disk().map((d) => d.name)).toEqual(['第二份'])
  })

  it('remove 未知 id 也照写一遍盘（源码无条件 save），内容不变', async () => {
    const seed = serializeKnowledge([seedDoc()])
    const { storage, api, disk, set } = makeKnowledge(seed)
    await api.remove('不存在')
    expect(set).toHaveBeenCalledTimes(1)
    expect(storage.get(KNOWLEDGE_DOC_KEY)).toBe(seed)
    expect(disk().map((d) => d.name)).toEqual(['种下的'])
  })

  it('clearAll 后盘上是空数组', async () => {
    const { storage, api, disk, set } = makeKnowledge(serializeKnowledge([seedDoc()]))
    await api.clearAll()
    expect(api.docs.value).toEqual([])
    expect(set).toHaveBeenCalledTimes(1)
    expect(disk()).toEqual([])
    expect(JSON.parse(storage.get(KNOWLEDGE_DOC_KEY)!)).toEqual({ schemaVersion: 1, docs: [] })
  })
})

describe('useKnowledge：ref 响应式共享', () => {
  it('两处持有同一个 ref：经 API 加 / 删 / 清，两侧同步且同步触发监听', async () => {
    const { api } = makeKnowledge()
    const left = api.docs
    const right = api.docs
    expect(left).toBe(right)
    const lengths: number[] = []
    const stop = watch(left, (v) => lengths.push(v.length), { flush: 'sync' })

    await api.add([{ name: '甲', text: '正文' }])
    expect(right.value.map((d) => d.name)).toEqual(['甲'])
    await api.remove(right.value[0]!.id)
    expect(left.value).toEqual([])
    await api.clearAll()
    expect(lengths).toEqual([1, 0, 0])
    stop()
  })
})

describe('F-28：useKnowledge.replaceAll 回填并落盘', () => {
  it('整份替换后盘上同步；坏条目经 serialize→parse 清洗丢弃', async () => {
    const { api, disk, set } = makeKnowledge(serializeKnowledge([seedDoc()]))
    await api.replaceAll([seedDoc({ id: 'k-2', name: '换上的', text: '新正文' })])
    expect(set).toHaveBeenCalledTimes(1)
    expect(api.docs.value.map((d) => d.id)).toEqual(['k-2'])
    expect(disk()[0]).toMatchObject({ id: 'k-2', name: '换上的', text: '新正文' })

    await api.replaceAll([{ ...seedDoc({ id: 'k-3' }), name: '   ' }])
    expect(api.docs.value).toEqual([])
    expect(disk()).toEqual([])
  })
})

describe('F-26：useKnowledge.editText 落盘', () => {
  it('改正文即落盘；拒收理由回传且不写盘', async () => {
    const { api, disk, set } = makeKnowledge(serializeKnowledge([seedDoc()]))
    expect(await api.editText('k-seed', '新正文')).toEqual([])
    expect(set).toHaveBeenCalledTimes(1)
    expect(disk()[0]).toMatchObject({ id: 'k-seed', name: '种下的', text: '新正文', chars: 3 })

    set.mockClear()
    expect((await api.editText('k-seed', '   ')).length).toBe(1)
    expect(set).not.toHaveBeenCalled()
    expect(disk()[0]!.text).toBe('新正文')
  })
})

describe('F-37：桌面端 Rust 资料写路径（createKnowledgeRemote）', () => {
  const bridgeOf = (over: Partial<KnowledgeBridge> = {}): KnowledgeBridge => ({
    add: async () => ({ docs: [], rejected: [] }),
    editText: async () => ({ docs: [], rejected: [] }),
    remove: async () => ({ docs: [], rejected: [] }),
    clearAll: async () => ({ docs: [], rejected: [] }),
    replaceAll: async () => ({ docs: [], rejected: [] }),
    ...over,
  })

  it('初始镜像读 storage；五条命令都走 bridge 并同步权威 docs', async () => {
    const storage = memoryStorage()
    storage.set(KNOWLEDGE_DOC_KEY, serializeKnowledge([seedDoc()]))
    const calls: unknown[] = []
    const added = seedDoc({ id: 'k-2', name: '新资料', text: '正文' })
    const bridge = bridgeOf({
      add: async (picked) => {
        calls.push(['add', picked.length])
        return { docs: [seedDoc(), added], rejected: [] }
      },
      editText: async (id, text) => {
        calls.push(['edit', id, text])
        return { docs: [seedDoc({ id, text, chars: text.length })], rejected: [] }
      },
      replaceAll: async (docs) => {
        calls.push(['replace', docs.length])
        return { docs: docs as KnowledgeDoc[], rejected: [] }
      },
      remove: async (id) => {
        calls.push(['remove', id])
        return { docs: [], rejected: [] }
      },
      clearAll: async () => {
        calls.push(['clear'])
        return { docs: [], rejected: [] }
      },
    })
    const api = createKnowledgeRemote(storage, bridge)
    expect(api.docs.value.map((d) => d.id)).toEqual(['k-seed'])
    expect(await api.add([{ name: '新资料', text: '正文' }])).toEqual([])
    expect(api.docs.value.map((d) => d.id)).toEqual(['k-seed', 'k-2'])
    expect(await api.editText('k-seed', '改')).toEqual([])
    expect(api.docs.value[0]!.text).toBe('改')
    await api.replaceAll([seedDoc({ id: 'k-9', text: '回填', chars: 2 })])
    expect(api.docs.value.map((d) => d.id)).toEqual(['k-9'])
    await api.remove('k-9')
    expect(api.docs.value).toEqual([])
    await api.clearAll()
    expect(calls).toEqual([
      ['add', 1],
      ['edit', 'k-seed', '改'],
      ['replace', 1],
      ['remove', 'k-9'],
      ['clear'],
    ])
  })

  it('部分入库 + 拒收：镜像仍以权威 docs 为准并回传理由；bridge 抛错不脏旧镜像', async () => {
    const storage = memoryStorage()
    storage.set(KNOWLEDGE_DOC_KEY, serializeKnowledge([seedDoc()]))
    const partial = bridgeOf({
      add: async () => ({
        docs: [seedDoc(), seedDoc({ id: 'k-2', name: '新', text: '正文' })],
        rejected: ['「重复」已经在资料里了'],
      }),
    })
    const a = createKnowledgeRemote(storage, partial)
    expect(await a.add([{ name: '新', text: '正文' }])).toEqual(['「重复」已经在资料里了'])
    expect(a.docs.value.map((d) => d.id)).toEqual(['k-seed', 'k-2'])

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
    const b = createKnowledgeRemote(storage, bad)
    expect((await b.editText('k-seed', '改'))[0]).toContain('磁盘只读')
    expect(b.docs.value.map((d) => d.id)).toEqual(['k-seed'])
    await b.remove('k-seed')
    await b.clearAll()
    await b.replaceAll([seedDoc({ id: 'k-3', name: '不该进', text: 'x', chars: 1 })])
    expect(b.docs.value.map((d) => d.id)).toEqual(['k-seed'])
  })

  it('tauriKnowledgeBridge 五条命令都走字面 invoke；默认 bridge / 坏响应 / 非 Error 抛错兜底', async () => {
    const inv = vi.mocked(invoke)
    inv.mockClear()
    await tauriKnowledgeBridge.add([{ name: 'a', text: 'b' }])
    await tauriKnowledgeBridge.editText('k', 'x')
    await tauriKnowledgeBridge.remove('k')
    await tauriKnowledgeBridge.clearAll()
    await tauriKnowledgeBridge.replaceAll([seedDoc()])
    expect(inv.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['knowledge_add', { picked: [{ name: 'a', text: 'b' }] }],
      ['knowledge_edit', { id: 'k', text: 'x' }],
      ['knowledge_remove', { id: 'k' }],
      ['knowledge_clear', undefined],
      ['knowledge_replace', { docs: [seedDoc()] }],
    ])

    const storage = memoryStorage()
    storage.set(KNOWLEDGE_DOC_KEY, serializeKnowledge([seedDoc()]))
    // 省略 bridge 走默认 tauriKnowledgeBridge
    const def = createKnowledgeRemote(storage)
    expect(await def.add([{ name: 'x', text: 'y' }])).toEqual([])
    expect(def.docs.value).toEqual([])

    const weird = createKnowledgeRemote(storage, bridgeOf({
      add: async () => null as never,
      editText: async () => ({ docs: 'nope', rejected: 'nope' }) as never,
    }))
    expect(await weird.add([])).toEqual([])
    expect(await weird.editText('k', 'x')).toEqual([])
    expect(weird.docs.value).toEqual([])

    const bad = createKnowledgeRemote(storage, bridgeOf({
      add: async () => {
        throw '坏字符串'
      },
      editText: async () => {
        throw new Error('e')
      },
    }))
    expect(await bad.add([])).toEqual(['坏字符串'])
    expect((await bad.editText('k', 'x'))[0]).toBe('e')
    expect(bad.docs.value.map((d) => d.id)).toEqual(['k-seed'])
  })
})
