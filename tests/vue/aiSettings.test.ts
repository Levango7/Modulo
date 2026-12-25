import { describe, expect, it } from 'vitest'
import { DATA_KEYS } from '../../src/vue/fileStorage'
import {
  addProvider,
  AI_DOC_KEY,
  checkBaseUrl,
  checkDraft,
  keySaveOutcome,
  makeProviderId,
  mergeProbe,
  parseAiAutoCorrect,
  parseAiBudget,
  parseAiDoc,
  PROVIDER_KINDS,
  providerHost,
  providerPrice,
  removeProvider,
  serializeAiDoc,
  updateProvider,
  type AiProvider,
  type ProviderView,
} from '../../src/vue/aiSettings'

/**
 * AI 配置的纯函数层。
 *
 * 最要紧的一组是**地址判据**：它与 `src-tauri/src/ai/protocol.rs::validate_base_url` 走
 * 同一张表（黑名单直接复用 `@levango7/engine/watch` 的 `blockedReason`），所以这里的断言
 * 与 Rust 那组用例是同一批输入 —— 任一侧放宽，另一侧的单测不会跟着变，两边都得改才算过。
 */

const P = (over: Partial<AiProvider> = {}): AiProvider => ({
  id: 'p-1',
  kind: 'openai-compatible',
  baseUrl: 'https://api.example.com/v1',
  model: 'gpt-4o-mini',
  supportsTools: false,
  ...over,
})

describe('地址判据（与 Rust 同一张表）', () => {
  it('设计稿 §4 那张表的七行逐条对齐', () => {
    expect(checkBaseUrl('https://api.openai.com/v1')).toBeNull()
    expect(checkBaseUrl('https://')).toBe('模型服务地址缺少主机名')
    expect(checkBaseUrl('http://localhost:11434')).toBeNull()
    expect(checkBaseUrl('http://127.0.0.1:8080/v1')).toBeNull()
    expect(checkBaseUrl('http://ai.example.com')).toBe('明文 http 只允许本机地址（localhost / 127.0.0.1），云端必须用 https')
    expect(checkBaseUrl('ftp://x')).toBe('模型服务地址必须以 https:// 或 http:// 开头')
    expect(checkBaseUrl('api.example.com')).toBe('模型服务地址必须以 https:// 或 http:// 开头')
    // 本期新增的黑名单
    expect(checkBaseUrl('https://169.254.169.254/')).toContain('169.254')
    expect(checkBaseUrl('https://router.internal/')).toContain('internal')
  })

  it('本机豁免是"整个主机相等"，不是"包含这几个字"', () => {
    expect(checkBaseUrl('https://LOCALHOST:8443/v1')).toBeNull()
    expect(checkBaseUrl('https://[::1]:11434/v1')).toBeNull()
    // 公网域名里带 localhost 不能被误伤 —— 误伤边界等于逼用户绕过边界
    expect(checkBaseUrl('https://localhost.example.com/v1')).toBeNull()
    expect(checkBaseUrl('https://local.example.com/v1')).toBeNull()
  })

  it('私网与保留网段整片拒掉，理由能看懂', () => {
    for (const [url, hint] of [
      ['https://10.0.0.5/v1', '10/8'],
      ['https://192.168.1.10:8080/v1', '192.168'],
      ['https://172.20.1.1/v1', '172.16'],
      ['https://100.64.1.1/v1', '100.64'],
    ] as const) {
      const msg = checkBaseUrl(url)
      expect(msg, url).toContain(hint)
      expect(msg, url).toContain('模型服务要么是公网 https 地址，要么是本机地址')
    }
  })

  it('userinfo 改不了真正要连的主机', () => {
    // 实际主机是后面那个（云元数据端点），前面那截只是 rc
    expect(checkBaseUrl('https://evil.com@169.254.169.254/latest')).toContain('169.254')
    // 带 userinfo 的本机地址仍然放行
    expect(checkBaseUrl('http://user:pw@localhost:11434/v1')).toBeNull()
    // 畸形未闭合的 IPv6 也整段当主机看（Rust 的 extract_host 同处置），仍然是回环
    expect(checkBaseUrl('https://[::1')).toContain('本机回环')
  })

  it('空输入与大小写 scheme：结论与 Rust 一致（都拒）', () => {
    expect(checkBaseUrl('')).toBe('模型服务地址不能为空')
    expect(checkBaseUrl('   ')).toBe('模型服务地址不能为空')
    // Rust 的 strip_prefix 大小写敏感，前端放宽就会变成"前端放行、Rust 拒绝"
    expect(checkBaseUrl('HTTPS://api.example.com/v1')).toBe('模型服务地址必须以 https:// 或 http:// 开头')
  })

  it('表单校验：地址先过判据，模型名必填', () => {
    const draft = {
      kind: 'openai-compatible' as const,
      baseUrl: 'https://api.example.com/v1',
      model: '',
      supportsTools: false,
    }
    expect(checkDraft({ ...draft, baseUrl: 'http://ai.example.com' })).toContain('明文 http')
    expect(checkDraft(draft)).toBe('模型名不能为空（例如 gpt-4o-mini 或 qwen2.5:7b）')
    expect(checkDraft({ ...draft, model: 'gpt-4o-mini' })).toBeNull()
  })

  it('C12 历史预算：只在 2000–200000 的整数内放行，留空合法', () => {
    const draft = {
      kind: 'openai-compatible' as const,
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o-mini',
      supportsTools: false,
    }
    expect(checkDraft(draft)).toBeNull()
    expect(checkDraft({ ...draft, historyChars: 2_000 })).toBeNull()
    expect(checkDraft({ ...draft, historyChars: 200_000 })).toBeNull()
    expect(checkDraft({ ...draft, historyChars: 1_999 })).toContain('历史预算')
    expect(checkDraft({ ...draft, historyChars: 200_001 })).toContain('历史预算')
    expect(checkDraft({ ...draft, historyChars: 8_000.5 })).toContain('历史预算')
    expect(checkDraft({ ...draft, historyChars: 8_000.5 })).toContain('整数')
  })
})

describe('配置文档：不可信输入逐条清洗', () => {
  it('读不出东西时是空列表，不抛', () => {
    for (const raw of [null, '', '{oops', '[]', 'null', '{"providers":{}}', '{"providers":"x"}']) {
      expect(parseAiDoc(raw), String(raw)).toEqual([])
    }
  })

  it('缺字段兜底：kind → openai-compatible，地址/模型 → 空串，supportsTools → false', () => {
    expect(parseAiDoc('{"providers":[{"id":"a"}]}')).toEqual([
      { id: 'a', kind: 'openai-compatible', baseUrl: '', model: '', supportsTools: false },
    ])
    // 不认识的 kind 也按同一个兜底（Rust 只把它当字符串转回去，不校验）
    expect(parseAiDoc('{"providers":[{"id":"a","kind":"anthropic","baseUrl":"x","model":"y"}]}')[0].kind).toBe(
      'openai-compatible',
    )
    expect(parseAiDoc('{"providers":[{"id":"a","kind":"ollama"}]}')[0].kind).toBe('ollama')
  })

  it('没有 id 的条目、重复 id 的后来者一律丢', () => {
    const raw = JSON.stringify({
      providers: [
        { id: '', baseUrl: 'https://a.example.com' },
        { id: 'dup', baseUrl: 'https://first.example.com', model: 'm1' },
        { id: 'dup', baseUrl: 'https://second.example.com', model: 'm2' },
        'not-an-object',
        { id: 'ok', baseUrl: 'https://ok.example.com', model: 'm3' },
      ],
    })
    expect(parseAiDoc(raw)).toEqual([
      { id: 'dup', kind: 'openai-compatible', baseUrl: 'https://first.example.com', model: 'm1', supportsTools: false },
      { id: 'ok', kind: 'openai-compatible', baseUrl: 'https://ok.example.com', model: 'm3', supportsTools: false },
    ])
  })

  it('supportsTools 只认真 true：老文档缺键=false，坏值逐条清洗', () => {
    expect(parseAiDoc('{"providers":[{"id":"a","supportsTools":true}]}')[0].supportsTools).toBe(true)
    // 契约 §2.3：缺键 = false（老条目零改动）；非布尔值不猜
    expect(parseAiDoc('{"providers":[{"id":"a"}]}')[0].supportsTools).toBe(false)
    expect(parseAiDoc('{"providers":[{"id":"a","supportsTools":"true"}]}')[0].supportsTools).toBe(false)
    expect(parseAiDoc('{"providers":[{"id":"a","supportsTools":1}]}')[0].supportsTools).toBe(false)
    // 往返保留
    const on = [P({ supportsTools: true })]
    expect(parseAiDoc(serializeAiDoc(on))).toEqual(on)
  })

  it('C12 historyChars：范围内整数往返保留；缺键 / 坏值 / 超界不猜', () => {
    const on = [P({ historyChars: 16_000 })]
    expect(parseAiDoc(serializeAiDoc(on))).toEqual(on)
    for (const bad of [1_999, 200_001, 8_000.5, '8000', null, true]) {
      const raw = JSON.stringify({ providers: [{ id: 'a', historyChars: bad }] })
      expect(parseAiDoc(raw)[0].historyChars, String(bad)).toBeUndefined()
    }
  })

  it('序列化只写点名字段（historyChars 仅在设置时出现），往返一致', () => {
    const list = [P(), P({ id: 'p-2', kind: 'ollama', baseUrl: 'http://localhost:11434', model: 'qwen2.5:7b' })]
    expect(parseAiDoc(serializeAiDoc(list))).toEqual(list)
    const withBudget = [P({ historyChars: 12_000 })]
    expect(JSON.parse(serializeAiDoc(withBudget)).providers[0]).toMatchObject({ historyChars: 12_000 })
    // 盘上多出来的键不该被带回去
    const dirty = JSON.stringify({ providers: [{ id: 'a', kind: 'ollama', baseUrl: 'u', model: 'm', name: '旧版' }] })
    expect(JSON.parse(serializeAiDoc(parseAiDoc(dirty))).providers[0]).toEqual({
      id: 'a',
      kind: 'ollama',
      baseUrl: 'u',
      model: 'm',
      supportsTools: false,
    })
  })
})

describe('增删改与 id', () => {
  it('id 是 p-<36 进制毫秒>，同毫秒撞车加后缀', () => {
    expect(makeProviderId(0, [])).toBe('p-0')
    expect(makeProviderId(1_700_000_000_000, [])).toBe(`p-${(1_700_000_000_000).toString(36)}`)
    const taken = [P({ id: 'p-abc' }), P({ id: 'p-abc-2' })]
    expect(makeProviderId(parseInt('abc', 36), taken)).toBe('p-abc-3')
    // 负数/小数不炸，也不产出非法字符（密钥库只认小写/数字/连字符）
    expect(makeProviderId(-5, [])).toBe('p-0')
    expect(makeProviderId(1.9, [])).toBe('p-1')
  })

  it('增：地址与模型去首尾空格；不改原数组；supportsTools 跟着草稿走', () => {
    const before = [P()]
    const after = addProvider(before, 'p-new', {
      kind: 'ollama',
      baseUrl: '  http://localhost:11434 ',
      model: ' qwen2.5:7b ',
      supportsTools: true,
    })
    expect(before).toHaveLength(1)
    expect(after[1]).toEqual({
      id: 'p-new',
      kind: 'ollama',
      baseUrl: 'http://localhost:11434',
      model: 'qwen2.5:7b',
      supportsTools: true,
    })
  })

  it('C12 historyChars 随草稿增改；超界 / 小数不写入', () => {
    const added = addProvider([], 'p-new', {
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      model: 'm',
      supportsTools: false,
      historyChars: 16_000,
    })
    expect(added[0].historyChars).toBe(16_000)
    const updated = updateProvider(added, 'p-new', {
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      model: 'm2',
      supportsTools: false,
      historyChars: 24_000,
    })
    expect(updated[0]).toMatchObject({ model: 'm2', historyChars: 24_000 })
    const bad = addProvider([], 'p-bad', {
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      model: 'm',
      supportsTools: false,
      historyChars: 1_000,
    })
    expect(bad[0].historyChars).toBeUndefined()
  })

  it('改：id 不变，找不到就原样返回', () => {
    const after = updateProvider([P()], 'p-1', {
      kind: 'ollama',
      baseUrl: ' http://127.0.0.1:11434 ',
      model: ' llama3 ',
      supportsTools: true,
    })
    expect(after).toEqual([
      { id: 'p-1', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'llama3', supportsTools: true },
    ])
    expect(
      updateProvider([P()], 'nope', { kind: 'ollama', baseUrl: 'x', model: 'y', supportsTools: false }),
    ).toEqual([P()])
  })

  it('删：删到空列表也不炸', () => {
    expect(removeProvider([P(), P({ id: 'p-2' })], 'p-1')).toEqual([P({ id: 'p-2' })])
    expect(removeProvider([], 'p-1')).toEqual([])
  })
})

describe('展示与探测结果', () => {
  it('列表那行字取地址里的主机名', () => {
    expect(providerHost('https://api.example.com/v1')).toBe('api.example.com')
    expect(providerHost('http://127.0.0.1:11434')).toBe('127.0.0.1')
    expect(providerHost('https://[::1]:8443/v1')).toBe('::1')
    expect(providerHost('https://LOCALHOST/v1')).toBe('localhost')
    expect(providerHost('api.example.com')).toBe('api.example.com')
    expect(providerHost('')).toBe('（未填地址）')
    expect(providerHost('https://')).toBe('（未填地址）')
  })

  it('ai_providers 的返回折成两张按 id 查的表', () => {
    const views: ProviderView[] = [
      { id: 'a', kind: 'ollama', baseUrl: 'u', model: 'm', keyConfigured: false, ready: true, supportsTools: false },
      { id: 'b', kind: 'openai-compatible', baseUrl: 'u', model: 'm', keyConfigured: true, ready: false, supportsTools: true },
    ]
    expect(mergeProbe(views)).toEqual({ ready: { a: true, b: false }, keys: { a: false, b: true } })
    expect(mergeProbe([])).toEqual({ ready: {}, keys: {} })
  })

  it('密钥草稿：空的不许保存，存成功后输入框清空', () => {
    expect(keySaveOutcome('')).toEqual({ ok: false, error: '密钥不能为空', draftAfter: '' })
    // 全是空白也算空，且草稿原样留着（用户还能接着改）
    expect(keySaveOutcome('   ')).toEqual({ ok: false, error: '密钥不能为空', draftAfter: '   ' })
    expect(keySaveOutcome('sk-test')).toEqual({ ok: true, error: null, draftAfter: '' })
  })
})

describe('契约与纪律', () => {
  it('文档名与 Rust 的 SETTINGS_DOC 一致，且已登记进 DATA_KEYS', () => {
    expect(AI_DOC_KEY).toBe('ai-settings.v1')
    // 漏登记的症状是"设置页写着三个服务、重启后一个都不见了"（`get` 只读启动时的镜像）
    expect(DATA_KEYS).toContain(AI_DOC_KEY)
    expect(PROVIDER_KINDS).toEqual(['openai-compatible', 'ollama'])
  })

  it('序列化里永远没有密钥 —— 它只经 ai_set_key 进凭据库', () => {
    const raw = serializeAiDoc([P()])
    expect(raw).not.toContain('key')
    expect(Object.keys(JSON.parse(raw).providers[0]).sort()).toEqual(['baseUrl', 'id', 'kind', 'model', 'supportsTools'])
  })
})

describe('F-20 自动补一轮开关（AI 文档顶层字段）', () => {
  it('缺省关；坏文档 / 非 true 值一律 false', () => {
    expect(parseAiAutoCorrect(null)).toBe(false)
    expect(parseAiAutoCorrect('{')).toBe(false)
    expect(parseAiAutoCorrect(JSON.stringify({ providers: [] }))).toBe(false)
    expect(parseAiAutoCorrect(JSON.stringify({ autoCorrect: 'true' }))).toBe(false)
    expect(parseAiAutoCorrect(JSON.stringify({ autoCorrect: 1 }))).toBe(false)
  })

  it('打开才写顶层字段；关着时老文档形状不变', () => {
    expect(parseAiAutoCorrect(serializeAiDoc([], true))).toBe(true)
    expect(parseAiAutoCorrect(serializeAiDoc([], false))).toBe(false)
    const closed = JSON.parse(serializeAiDoc([P()], false)) as Record<string, unknown>
    expect(closed).not.toHaveProperty('autoCorrect')
    const opened = JSON.parse(serializeAiDoc([P()], true)) as Record<string, unknown>
    expect(opened.autoCorrect).toBe(true)
    expect(parseAiDoc(JSON.stringify(opened))).toHaveLength(1)
  })
})

describe('上下文预算 v2：contextWindow / maxOutputTokens', () => {
  const draft = {
    kind: 'openai-compatible' as const,
    baseUrl: 'https://api.example.com/v1',
    model: 'gpt-4o-mini',
    supportsTools: false,
  }

  it('checkDraft：范围内的整数放行；小数 / 越界拒；输出上限必须小于窗口', () => {
    expect(checkDraft({ ...draft, contextWindow: 1_024 })).toBeNull()
    expect(checkDraft({ ...draft, contextWindow: 2_000_000, maxOutputTokens: 131_072 })).toBeNull()
    expect(checkDraft({ ...draft, contextWindow: 1_023 })).toContain('上下文窗口')
    expect(checkDraft({ ...draft, contextWindow: 2_000_001 })).toContain('上下文窗口')
    expect(checkDraft({ ...draft, contextWindow: 128_000.5 })).toContain('上下文窗口')
    expect(checkDraft({ ...draft, maxOutputTokens: 15 })).toContain('输出上限')
    expect(checkDraft({ ...draft, maxOutputTokens: 131_073 })).toContain('输出上限')
    expect(checkDraft({ ...draft, maxOutputTokens: 100.5 })).toContain('输出上限')
    expect(checkDraft({ ...draft, contextWindow: 8_000, maxOutputTokens: 8_000 })).toBe(
      '输出上限必须小于上下文窗口',
    )
    expect(checkDraft({ ...draft, contextWindow: 8_000, maxOutputTokens: 7_999 })).toBeNull()
  })

  it('读档往返：合法整数保留、缺键不补、坏值 / 越界不猜', () => {
    const on = [P({ contextWindow: 128_000, maxOutputTokens: 4_096 })]
    expect(parseAiDoc(serializeAiDoc(on))).toEqual(on)
    expect(parseAiDoc('{"providers":[{"id":"a"}]}')[0].contextWindow).toBeUndefined()
    const bad = parseAiDoc('{"providers":[{"id":"a","contextWindow":1000,"maxOutputTokens":15}]}')[0]!
    expect(bad.contextWindow).toBeUndefined()
    expect(bad.maxOutputTokens).toBeUndefined()
    expect(parseAiDoc('{"providers":[{"id":"a","contextWindow":"128000"}]}')[0].contextWindow).toBeUndefined()
    expect(JSON.parse(serializeAiDoc([P()])).providers[0].contextWindow).toBeUndefined()
    expect(JSON.parse(serializeAiDoc([P()])).providers[0].maxOutputTokens).toBeUndefined()
  })

  it('add / update 随草稿写入：合法保留、缺省不写、越界丢掉', () => {
    const added = addProvider([], 'p-new', { ...draft, contextWindow: 32_000, maxOutputTokens: 2_048 })
    expect(added[0]).toMatchObject({ contextWindow: 32_000, maxOutputTokens: 2_048 })
    const kept = updateProvider(added, 'p-new', { ...draft, contextWindow: 64_000, maxOutputTokens: 4_096 })
    expect(kept[0]).toMatchObject({ contextWindow: 64_000, maxOutputTokens: 4_096 })
    const updated = updateProvider(added, 'p-new', draft)
    expect(updated[0].contextWindow).toBeUndefined()
    expect(updated[0].maxOutputTokens).toBeUndefined()
    const bad = addProvider([], 'p-bad', { ...draft, contextWindow: 500, maxOutputTokens: 1 })
    expect(bad[0].contextWindow).toBeUndefined()
    expect(bad[0].maxOutputTokens).toBeUndefined()
  })
})

describe('F-32 tokenBudget（单会话 token 上限）', () => {
  const base = {
    kind: 'openai-compatible' as const,
    baseUrl: 'https://api.example.com/v1',
    model: 'm',
    supportsTools: false,
  }

  it('checkDraft：范围边界放行，越界/小数拒收', () => {
    expect(checkDraft({ ...base, tokenBudget: 100 })).toBeNull()
    expect(checkDraft({ ...base, tokenBudget: 10_000_000 })).toBeNull()
    expect(checkDraft({ ...base, tokenBudget: 99 })).toContain('token 上限')
    expect(checkDraft({ ...base, tokenBudget: 10_000_001 })).toContain('token 上限')
    expect(checkDraft({ ...base, tokenBudget: 1000.5 })).toContain('整数')
  })

  it('解析 / 序列化：范围内整数往返；坏值不猜，缺键不写', () => {
    expect(
      parseAiDoc(JSON.stringify({ providers: [{ id: 'a', tokenBudget: 5000 }] }))[0].tokenBudget,
    ).toBe(5000)
    for (const bad of [99, 10_000_001, 1000.5, '5000', null]) {
      expect(
        parseAiDoc(JSON.stringify({ providers: [{ id: 'a', tokenBudget: bad }] }))[0].tokenBudget,
        String(bad),
      ).toBeUndefined()
    }
    const raw = JSON.parse(serializeAiDoc([P({ tokenBudget: 5000 })])) as {
      providers: Record<string, unknown>[]
    }
    expect(raw.providers[0]!.tokenBudget).toBe(5000)
    const bare = JSON.parse(serializeAiDoc([P()])) as { providers: Record<string, unknown>[] }
    expect(bare.providers[0]).not.toHaveProperty('tokenBudget')
  })

  it('addProvider / updateProvider：合法值随草稿写入，坏值丢弃', () => {
    const draft = { ...base, tokenBudget: 2000 }
    expect(addProvider([], 'p-x', draft)[0]!.tokenBudget).toBe(2000)
    expect(updateProvider([P()], 'p-1', draft)[0]!.tokenBudget).toBe(2000)
    expect(addProvider([], 'p-x', { ...base, tokenBudget: 10 })[0]!.tokenBudget).toBeUndefined()
  })
})

describe('F-33 usageStream 兼容开关', () => {
  it('缺省不写、按 true 解释；只有 false 落盘并往返保留', () => {
    const bare = parseAiDoc(JSON.stringify({ providers: [{ id: 'a' }] }))[0]!
    expect(bare.usageStream).toBeUndefined()
    const off = parseAiDoc(JSON.stringify({ providers: [{ id: 'a', usageStream: false }] }))[0]!
    expect(off.usageStream).toBe(false)
    const raw = JSON.parse(serializeAiDoc([P({ usageStream: false })])) as {
      providers: Record<string, unknown>[]
    }
    expect(raw.providers[0]!.usageStream).toBe(false)
    const trueRaw = JSON.parse(serializeAiDoc([P({ usageStream: true })])) as {
      providers: Record<string, unknown>[]
    }
    expect(trueRaw.providers[0]).not.toHaveProperty('usageStream')
  })

  it('addProvider / updateProvider：false 写盘、缺省 / true 不写', () => {
    const base = {
      kind: 'openai-compatible' as const,
      baseUrl: 'https://api.example.com/v1',
      model: 'm',
      supportsTools: false,
    }
    expect(addProvider([], 'p-x', { ...base, usageStream: false })[0]!.usageStream).toBe(false)
    expect(updateProvider([P()], 'p-1', { ...base, usageStream: false })[0]!.usageStream).toBe(false)
    expect(addProvider([], 'p-x', { ...base, usageStream: true })[0]).not.toHaveProperty('usageStream')
  })
})

describe('F-34 顶层全局/月度/任务预算与 provider 单价', () => {
  const base = {
    kind: 'openai-compatible' as const,
    baseUrl: 'https://api.example.com/v1',
    model: 'm',
    supportsTools: false,
  }

  it('parseAiBudget：合法整数读回；坏文档/坏值/越界/小数丢弃；缺键不猜', () => {
    expect(parseAiBudget(null)).toEqual({})
    expect(parseAiBudget('not json')).toEqual({})
    expect(parseAiBudget('[]')).toEqual({})
    expect(
      parseAiBudget(
        JSON.stringify({
          globalTokenBudget: 100,
          monthlyTokenBudget: 10_000_000,
          taskTokenBudget: 5000,
        }),
      ),
    ).toEqual({ globalTokenBudget: 100, monthlyTokenBudget: 10_000_000, taskTokenBudget: 5000 })
    expect(
      parseAiBudget(
        JSON.stringify({
          globalTokenBudget: 99,
          monthlyTokenBudget: 10_000_001,
          taskTokenBudget: 1000.5,
        }),
      ),
    ).toEqual({})
    expect(parseAiBudget(JSON.stringify({ globalTokenBudget: '5000', taskTokenBudget: null }))).toEqual({})
  })

  it('serializeAiDoc：合法预算写顶层；缺省/坏值不写（老文档形状不变）', () => {
    const raw = JSON.parse(
      serializeAiDoc([P()], false, {
        globalTokenBudget: 5000,
        monthlyTokenBudget: 3000,
        taskTokenBudget: 2000,
      }),
    ) as Record<string, unknown>
    expect(raw.globalTokenBudget).toBe(5000)
    expect(raw.monthlyTokenBudget).toBe(3000)
    expect(raw.taskTokenBudget).toBe(2000)
    const partial = JSON.parse(
      serializeAiDoc([P()], false, { globalTokenBudget: 5000, monthlyTokenBudget: 0 }),
    ) as Record<string, unknown>
    expect(partial).not.toHaveProperty('monthlyTokenBudget')
    const bare = JSON.parse(serializeAiDoc([P()], false, { globalTokenBudget: 10 })) as Record<string, unknown>
    expect(bare).not.toHaveProperty('globalTokenBudget')
  })

  it('provider 单价：校验成对与范围；解析/序列化/增改往返；坏值整组丢弃', () => {
    expect(checkDraft({ ...base, inputPricePerM: 2, outputPricePerM: 8 })).toBeNull()
    expect(checkDraft({ ...base, currency: 'USD', inputPricePerM: 0, outputPricePerM: 1_000_000 })).toBeNull()
    expect(checkDraft({ ...base, inputPricePerM: 2 })).toContain('同时填写')
    expect(checkDraft({ ...base, outputPricePerM: 8 })).toContain('同时填写')
    expect(checkDraft({ ...base, inputPricePerM: -1, outputPricePerM: 8 })).toContain('单价')
    expect(checkDraft({ ...base, inputPricePerM: 1_000_001, outputPricePerM: 8 })).toContain('单价')
    expect(checkDraft({ ...base, inputPricePerM: Number.NaN, outputPricePerM: 8 })).toContain('单价')

    const parsed = parseAiDoc(
      JSON.stringify({
        providers: [
          { id: 'a', currency: 'USD', inputPricePerM: 1.5, outputPricePerM: 6 },
          { id: 'b', inputPricePerM: 2 },
          { id: 'c', currency: 'EUR', inputPricePerM: 2, outputPricePerM: 8 },
          { id: 'd', inputPricePerM: -1, outputPricePerM: 8 },
          { id: 'e', currency: 'CNY', inputPricePerM: 0, outputPricePerM: 1_000_000 },
        ],
      }),
    )
    expect(providerPrice(parsed[0])).toEqual({ currency: 'USD', inputPerM: 1.5, outputPerM: 6 })
    expect(providerPrice(parsed[1])).toBeNull()
    expect(providerPrice(parsed[2])).toEqual({ currency: 'CNY', inputPerM: 2, outputPerM: 8 })
    expect(providerPrice(parsed[3])).toBeNull()
    expect(providerPrice(parsed[4])).toEqual({ currency: 'CNY', inputPerM: 0, outputPerM: 1_000_000 })
    expect(providerPrice(undefined)).toBeNull()

    const raw = JSON.parse(
      serializeAiDoc([P({ currency: 'USD', inputPricePerM: 1.5, outputPricePerM: 6 })]),
    ) as { providers: Record<string, unknown>[] }
    expect(raw.providers[0]).toMatchObject({ currency: 'USD', inputPricePerM: 1.5, outputPricePerM: 6 })
    expect(parseAiDoc(serializeAiDoc([P({ currency: 'USD', inputPricePerM: 1.5, outputPricePerM: 6 })]))[0])
      .toMatchObject({ currency: 'USD', inputPricePerM: 1.5, outputPricePerM: 6 })
    expect(
      addProvider([], 'p-x', { ...base, currency: 'USD', inputPricePerM: 1, outputPricePerM: 2 })[0],
    ).toMatchObject({ currency: 'USD', inputPricePerM: 1, outputPricePerM: 2 })
    expect(
      updateProvider([P()], 'p-1', { ...base, inputPricePerM: 3, outputPricePerM: 9 })[0],
    ).toMatchObject({ inputPricePerM: 3, outputPricePerM: 9 })
    expect(addProvider([], 'p-x', { ...base, inputPricePerM: 3 })[0]).not.toHaveProperty('inputPricePerM')
  })
})
