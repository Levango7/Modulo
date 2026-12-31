/**
 * 桌面壳最小桩：让网页构建在 headless 里走"桌面形态"（内置测试专用，不是产品代码）。
 *
 * 为什么需要它：脱离浮窗的入口按 `isDesktop`（`'__TAURI_INTERNALS__' in window`）显隐，
 * 而真实窗口创建只在桌面壳里发生 —— 网页构建里桩掉 Tauri 核心，就能把**前端这一段**
 * （按钮 → invoke('float_card') → floats-changed → 投影过滤）在 CI 里真跑一遍。
 * 窗口系统那一半由 Rust 单测与真机验收覆盖。
 */
;(() => {
  const floats = []
  const win = {
    label: 'main',
    isAlwaysOnTop: async () => true,
    setAlwaysOnTop: async () => {},
    startDragging: async () => {},
    close: async () => {},
    show: async () => {},
    hide: async () => {},
    destroy: async () => {},
    setFocus: async () => {},
    onMoved: async () => () => {},
    onResized: async () => () => {},
    onCloseRequested: async () => () => {},
  }
  // —— 事件协议（按 @tauri-apps/api v2 的真实形状实现）——
  // api 的 listen() 会 invoke('plugin:event|listen', { event, handler })，
  // handler 是 transformCallback 注册得到的**数字 id**；事件到达时按 id 找到并调用。
  const callbacks = new Map()
  const eventListeners = new Map()
  let cbId = 1
  const transformCallback = (cb, once) => {
    const id = cbId++
    callbacks.set(id, { cb, once })
    return id
  }
  const unregisterCallback = (id) => callbacks.delete(id)
  const emit = (event, payload) => {
    // F-25：记一份广播视图，E2E 要断言「主窗真的发出了定位事件」
    window.__STUB_EMITS__ = window.__STUB_EMITS__ || []
    window.__STUB_EMITS__.push({ event, payload })
    for (const id of eventListeners.get(event) ?? []) {
      const entry = callbacks.get(id)
      if (!entry) continue
      try {
        entry.cb({ event, payload, id })
      } finally {
        if (entry.once) {
          callbacks.delete(id)
          eventListeners.get(event)?.delete(id)
        }
      }
    }
  }
  const listen = async (event, handler) => {
    const id = transformCallback(handler)
    const set = eventListeners.get(event) ?? new Set()
    set.add(id)
    eventListeners.set(event, set)
    return id
  }
  const unlisten = async (id) => {
    unregisterCallback(id)
    for (const set of eventListeners.values()) set.delete(id)
  }

  // —— WebDAV 网盘桩（2026-10-27，多端同步 E2E）——
  // 「盘」是 localStorage，但前缀与本机数据根**分开**：`__stubdoc.` 是这台机器的数据目录，
  // `__stubdav.` 是远端网盘。混成一个前缀，"远端那份有没有被动过"这类断言就自证不了自己了。
  // 形状对齐 Rust `webdav.rs`，报错文案照 `humanize_status` 抄 —— 测试据此断言的才是
  // 用户真会看到的那句话。**412 走 `{conflict:true}` 而不是异常**：整条链能分清
  // "别的设备抢先写了"和"网络坏了"，前提就是这个形状。
  const DAV_FILE = 'modulo.__stubdav.file.'
  const DAV_ETAG = 'modulo.__stubdav.etag.'
  const DAV_SEQ = 'modulo.__stubdav.seq'
  const DAV_CRED = 'modulo.__stubdav.cred'
  const davCfg = () => {
    try {
      return JSON.parse(localStorage.getItem('modulo.__stubdav.cfg') ?? '{}')
    } catch {
      return {}
    }
  }
  const davNames = () => {
    const out = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) ?? ''
      if (k.startsWith(DAV_FILE)) out.push(k.slice(DAV_FILE.length))
    }
    return out
  }
  const davCred = () => {
    try {
      return JSON.parse(localStorage.getItem(DAV_CRED) ?? 'null')
    } catch {
      return null
    }
  }
  /** 口令核对：内存里那份不对，就只看凭据库里有没有这一对（Rust `resolve_password` 同一条顺序） */
  const davDeny = (user, password) => {
    const cfg = davCfg()
    if (cfg.unreachable) return new Error('连不上网盘：stub 按配置拒绝')
    if (!user) return new Error('用户名不能为空')
    if (password === cfg.password) return null
    const stored = davCred()
    if (password === null && stored && stored.user === user) return null
    return new Error('网盘说口令不对或没有权限（401）')
  }
  const davPut = (name, body, ifMatch) => {
    const current = localStorage.getItem(DAV_ETAG + name) ?? null
    if (ifMatch !== null && ifMatch !== current) return { conflict: true }
    // 「别的设备抢先写了」的确定性模拟：条件写撞上 412，但不改盘上内容。
    // 真环境里这一撞发生在 GET 与 PUT 之间，E2E 没法掐那个瞬间，只能由测试安排。
    const cfg = davCfg()
    if (ifMatch !== null && Number(cfg.conflictPuts) > 0) {
      localStorage.setItem('modulo.__stubdav.cfg', JSON.stringify({ ...cfg, conflictPuts: Number(cfg.conflictPuts) - 1 }))
      return { conflict: true }
    }
    const seq = Number(localStorage.getItem(DAV_SEQ) ?? '0') + 1
    localStorage.setItem(DAV_SEQ, String(seq))
    localStorage.setItem(DAV_FILE + name, body)
    localStorage.setItem(DAV_ETAG + name, `"${seq}"`)
    return { conflict: false }
  }

  /** AI 对话历史（F-12 二期）：与配置文档、密钥分开存 —— 测试才能断言历史真的落盘了 */
  const AI_HIST = 'modulo.__stubai.hist'
  const aiHist = () => {
    try {
      return JSON.parse(localStorage.getItem(AI_HIST) ?? '[]')
    } catch {
      return []
    }
  }
  const aiHistSave = (list) => localStorage.setItem(AI_HIST, JSON.stringify(list))
  // F-47：历史坏档留档（键 `modulo.__stubai.corrupt.<at>` 存原文；list/read/restore 与 Rust 同形）
  const AI_CORRUPT = 'modulo.__stubai.corrupt.'
  const aiCorruptName = (at) => `history.corrupt-${at}.json`
  const aiCorruptKeys = () => {
    const out = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) ?? ''
      if (!k.startsWith(AI_CORRUPT)) continue
      const suffix = k.slice(AI_CORRUPT.length)
      if (!/^\d+$/.test(suffix)) continue
      const at = Number(suffix)
      if (!Number.isSafeInteger(at) || at < 0) continue
      out.push({ name: aiCorruptName(at), at, raw: localStorage.getItem(k) ?? '' })
    }
    return out.sort((a, b) => b.at - a.at)
  }
  const aiCorruptFind = (name) => aiCorruptKeys().find((c) => c.name === String(name ?? ''))
  /** F-36：AI 记忆域 Rust 写命令的桩（与 ai::memory 同形的 `{entries, rejected}`） */
  const MEMORY_STUB_KEY = 'modulo.__stubdoc.modulo.memory.v1'
  const memoryStubLoad = () => {
    try {
      const d = JSON.parse(localStorage.getItem(MEMORY_STUB_KEY) ?? '{}')
      return Array.isArray(d.entries) ? d.entries : []
    } catch {
      return []
    }
  }
  const memoryStubSave = (entries) =>
    localStorage.setItem(MEMORY_STUB_KEY, JSON.stringify({ schemaVersion: 1, entries }))
  const memorySame = (a, b) =>
    String(a ?? '').replace(/\s+/g, ' ').trim() === String(b ?? '').replace(/\s+/g, ' ').trim()
  /** F-37：资料域 / 技能域 Rust 写命令的桩（与 ai::knowledge / ai::skills 同形） */
  const KNOWLEDGE_STUB_KEY = 'modulo.__stubdoc.modulo.knowledge.v1'
  const SKILLS_STUB_KEY = 'modulo.__stubdoc.modulo.skills.v1'
  const stubPoints = (s) => Array.from(String(s ?? '')).length
  const stubCut = (s, max) => {
    const a = Array.from(String(s ?? ''))
    return { text: a.slice(0, max).join(''), truncated: a.length > max }
  }
  const stubFfmd = (s) => {
    const a = Array.from(String(s ?? ''))
    return a.length ? a.filter((c) => c === '\uFFFD').length / a.length : 0
  }
  const stubId = (prefix, i, taken) => {
    const base = `${prefix}${Date.now().toString(36)}${i}`
    let id = base
    let n = 1
    while (taken.some((x) => x.id === id)) id = `${base}-${n++}`
    return id
  }
  const knowledgeStubClean = (list) => {
    const out = []
    const seen = new Set()
    for (const it of list) {
      if (!it || typeof it !== 'object') continue
      if (typeof it.id !== 'string' || !it.id || seen.has(it.id)) continue
      if (typeof it.name !== 'string' || !it.name.trim()) continue
      if (typeof it.text !== 'string') continue
      seen.add(it.id)
      const name = stubCut(it.name.trim(), 200).text
      const body = stubCut(it.text, 20000)
      out.push({
        id: it.id,
        name,
        text: body.text,
        chars: stubPoints(body.text),
        addedAt: typeof it.addedAt === 'number' && Number.isFinite(it.addedAt) ? it.addedAt : 0,
        truncated: it.truncated === true || body.truncated,
      })
      if (out.length >= 12) break
    }
    return out
  }
  const knowledgeStubLoad = () => {
    try {
      const d = JSON.parse(localStorage.getItem(KNOWLEDGE_STUB_KEY) ?? '{}')
      return knowledgeStubClean(Array.isArray(d.docs) ? d.docs : [])
    } catch {
      return []
    }
  }
  const knowledgeStubSave = (docs) =>
    localStorage.setItem(KNOWLEDGE_STUB_KEY, JSON.stringify({ schemaVersion: 1, docs }))
  const skillStubClean = (list) => {
    const out = []
    const seen = new Set()
    for (const it of list) {
      if (!it || typeof it !== 'object') continue
      if (typeof it.id !== 'string' || !it.id || seen.has(it.id)) continue
      if (typeof it.name !== 'string' || !it.name.trim()) continue
      const name = it.name.trim()
      if (stubPoints(name) > 40) continue
      if (typeof it.text !== 'string' || it.text.includes('\u0000')) continue
      const text = it.text.replace(/\r\n/g, '\n')
      if (!text.trim() || stubPoints(text) > 1200 || text.length > 1200) continue
      seen.add(it.id)
      out.push({
        id: it.id,
        name,
        text,
        chars: stubPoints(text),
        addedAt: typeof it.addedAt === 'number' && Number.isFinite(it.addedAt) ? it.addedAt : 0,
      })
      if (out.length >= 12) break
    }
    return out
  }
  const skillsStubLoad = () => {
    try {
      const d = JSON.parse(localStorage.getItem(SKILLS_STUB_KEY) ?? '{}')
      return skillStubClean(Array.isArray(d.skills) ? d.skills : [])
    } catch {
      return []
    }
  }
  const skillsStubSave = (skills) =>
    localStorage.setItem(SKILLS_STUB_KEY, JSON.stringify({ schemaVersion: 1, skills }))
  /** F-38：MCP 配置域 Rust 写命令的桩（与 ai::mcp::config 同形 `{servers, gate, error}`） */
  const MCP_STUB_KEY = 'modulo.__stubdoc.modulo.mcp.v1'
  const mcpStubHasControl = (s) => /[\n\r\0\u2028\u2029]/.test(s)
  const mcpStubSplit = (text) => {
    const out = []
    let cur = ''
    let quoted = false
    let started = false
    for (const ch of String(text ?? '')) {
      if (ch === '"') {
        quoted = !quoted
        started = true
        continue
      }
      if (!quoted && (ch === ' ' || ch === '\t')) {
        if (started) {
          out.push(cur)
          cur = ''
          started = false
        }
        continue
      }
      cur += ch
      started = true
    }
    if (quoted) return { ok: false, error: '参数里的双引号没有配对' }
    if (started) out.push(cur)
    return { ok: true, args: out }
  }
  const mcpStubEnvKey = (s) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s)
  const mcpStubSplitEnv = (text) => {
    const normalized = String(text ?? '').replace(/\r\n?/g, '\n')
    const out = {}
    const seen = new Set()
    const lines = normalized.split('\n')
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      const n = i + 1
      if (!line.trim()) continue
      const eq = line.indexOf('=')
      if (eq < 0) return { ok: false, error: `第 ${n} 行：环境变量要写成 KEY=VALUE` }
      const key = line.slice(0, eq).trim()
      const value = line.slice(eq + 1).trim()
      if (!mcpStubEnvKey(key)) {
        return { ok: false, error: `第 ${n} 行：环境变量名只能由字母、数字、下划线组成，且不能以数字开头` }
      }
      if (stubPoints(key) > 64) return { ok: false, error: `第 ${n} 行：环境变量名最多 64 个字符` }
      if (key.toUpperCase() === 'NODE_OPTIONS') {
        return { ok: false, error: `第 ${n} 行：NODE_OPTIONS 不放行（会向子进程注入代码）` }
      }
      if (seen.has(key.toLowerCase())) {
        return { ok: false, error: `第 ${n} 行：环境变量 ${key} 重复` }
      }
      if (value.includes('\0')) return { ok: false, error: `第 ${n} 行：环境变量 ${key} 的值不能包含 NUL` }
      if (stubPoints(value) > 1024) {
        return { ok: false, error: `第 ${n} 行：环境变量 ${key} 的值最多 1024 个字` }
      }
      if (Object.keys(out).length >= 16) {
        return { ok: false, error: `第 ${n} 行：环境变量最多 16 个（每行 KEY=VALUE）` }
      }
      seen.add(key.toLowerCase())
      out[key] = value
    }
    return { ok: true, env: out }
  }
  const mcpStubCleanEnv = (raw) => {
    if (raw === undefined) return {}
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const entries = Object.entries(raw)
    if (entries.length > 16) return null
    const out = {}
    const seen = new Set()
    for (const [key, value] of entries) {
      if (typeof value !== 'string') return null
      if (!mcpStubEnvKey(key) || stubPoints(key) > 64 || key.toUpperCase() === 'NODE_OPTIONS') return null
      if (seen.has(key.toLowerCase()) || value.includes('\0') || stubPoints(value) > 1024) return null
      seen.add(key.toLowerCase())
      out[key] = value
    }
    return out
  }
  const mcpStubCheck = (name, command, args, env = {}) => {
    const nameTrim = String(name ?? '').trim()
    if (!nameTrim) return { ok: false, error: '给它起个名字，方便在列表里认出来' }
    if (mcpStubHasControl(nameTrim)) return { ok: false, error: '名字里不能有换行或 NUL' }
    const nameLen = stubPoints(nameTrim)
    if (nameLen > 40) return { ok: false, error: `名字最多 40 个字（现在 ${nameLen} 个）` }
    const cmdTrim = String(command ?? '').trim()
    if (!cmdTrim) return { ok: false, error: '命令不能为空，比如 npx' }
    if (mcpStubHasControl(cmdTrim)) return { ok: false, error: '命令里不能有换行或 NUL' }
    if (cmdTrim.includes('"')) return { ok: false, error: '命令里不能有双引号' }
    if (cmdTrim.includes('\u3000')) return { ok: false, error: '命令里有全角空格，换成半角空格' }
    const cmdLen = stubPoints(cmdTrim)
    if (cmdLen > 260) return { ok: false, error: `命令最多 260 个字（现在 ${cmdLen} 个）` }
    if (args.length > 12) return { ok: false, error: `参数最多 12 个（现在 ${args.length} 个）` }
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i]
      if (mcpStubHasControl(a)) return { ok: false, error: `第 ${i + 1} 个参数里有换行或 NUL` }
      if (a.includes('"')) return { ok: false, error: `第 ${i + 1} 个参数里有双引号，这一层不支持转义` }
      if (a.includes('\u3000')) return { ok: false, error: `第 ${i + 1} 个参数里有全角空格，换成半角空格` }
      if (stubPoints(a) > 260) return { ok: false, error: `第 ${i + 1} 个参数太长（最多 260 个字）` }
    }
    return { ok: true, value: { name: nameTrim, command: cmdTrim, args: args.slice(), env: { ...env } } }
  }
  const mcpStubNextId = (list) => {
    let n = 1
    while (list.some((s) => s.id === `s${n}`)) n += 1
    return `s${n}`
  }
  const mcpStubClean = (row, taken) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null
    if (typeof row.name !== 'string' || typeof row.command !== 'string') return null
    if (!Array.isArray(row.args) || row.args.some((a) => typeof a !== 'string')) return null
    const env = mcpStubCleanEnv(row.env)
    if (!env) return null
    const checked = mcpStubCheck(row.name, row.command, row.args, env)
    if (!checked.ok) return null
    const id =
      typeof row.id === 'string' && /^s[1-9][0-9]*$/.test(row.id) && !taken.some((s) => s.id === row.id)
        ? row.id
        : mcpStubNextId(taken)
    const base = { id, enabled: row.enabled === true, name: checked.value.name, command: checked.value.command, args: checked.value.args }
    if (Object.keys(env).length > 0) base.env = checked.value.env
    return base
  }
  const mcpStubLoad = () => {
    let data = null
    try {
      data = JSON.parse(localStorage.getItem(MCP_STUB_KEY) ?? 'null')
    } catch {
      data = null
    }
    const rows = Array.isArray(data)
      ? data
      : data && typeof data === 'object' && Array.isArray(data.servers)
        ? data.servers
        : []
    const servers = []
    for (const row of rows) {
      if (servers.length >= 8) break
      const clean = mcpStubClean(row, servers)
      if (clean) servers.push(clean)
    }
    const explicit =
      data && typeof data === 'object' && !Array.isArray(data) && typeof data.gate === 'boolean'
        ? data.gate
        : null
    const gate = explicit !== null ? explicit : servers.some((s) => s.enabled)
    return { servers, gate }
  }
  const mcpStubSave = (servers, gate) =>
    localStorage.setItem(MCP_STUB_KEY, JSON.stringify({ version: 1, gate, servers }))
  const mcpStubResult = (servers, gate, error) => ({ servers, gate, error: error ?? null })
  const mcpStubDraft = (draft) => {
    const split = mcpStubSplit(draft?.args)
    if (!split.ok) return { ok: false, error: split.error }
    const env = mcpStubSplitEnv(draft?.env)
    if (!env.ok) return { ok: false, error: env.error }
    return mcpStubCheck(draft?.name, draft?.command, split.args, env.env)
  }
  /** convId → 推帧函数：挂着不结束的流，等 ai_chat_cancel 来收尾 */
  const aiPending = new Map()
  /** MCP 确认记录：**只在内存**（Rust `McpState.confirmed` 同生命周期，刷新即清） */
  const mcpConfirmed = new Set()

  /** F-41：AI 设置域 Rust 写命令的桩（与 ai::settings::ai_settings_save 同形） */
  const aiSettingsStubSave = (args) => {
    const outProviders = (Array.isArray(args?.providers) ? args.providers : []).map((p) => {
      const out = {
        id: String(p?.id ?? ''),
        kind: p?.kind === 'ollama' ? 'ollama' : 'openai-compatible',
        baseUrl: String(p?.baseUrl ?? ''),
        model: String(p?.model ?? ''),
        supportsTools: p?.supportsTools === true,
      }
      if (
        typeof p?.historyChars === 'number' &&
        Number.isInteger(p.historyChars) &&
        p.historyChars >= 2000 &&
        p.historyChars <= 200000
      ) {
        out.historyChars = p.historyChars
      }
      if (
        typeof p?.contextWindow === 'number' &&
        Number.isInteger(p.contextWindow) &&
        p.contextWindow >= 1024 &&
        p.contextWindow <= 2000000
      ) {
        out.contextWindow = p.contextWindow
      }
      if (
        typeof p?.maxOutputTokens === 'number' &&
        Number.isInteger(p.maxOutputTokens) &&
        p.maxOutputTokens >= 16 &&
        p.maxOutputTokens <= 131072
      ) {
        out.maxOutputTokens = p.maxOutputTokens
      }
      if (
        typeof out.contextWindow === 'number' &&
        typeof out.maxOutputTokens === 'number' &&
        out.maxOutputTokens >= out.contextWindow
      ) {
        delete out.contextWindow
        delete out.maxOutputTokens
      }
      if (
        typeof p?.tokenBudget === 'number' &&
        Number.isInteger(p.tokenBudget) &&
        p.tokenBudget >= 100 &&
        p.tokenBudget <= 10000000
      ) {
        out.tokenBudget = p.tokenBudget
      }
      if (p?.usageStream === false) out.usageStream = false
      if (typeof p?.inputPricePerM === 'number' && typeof p?.outputPricePerM === 'number') {
        out.inputPricePerM = p.inputPricePerM
        out.outputPricePerM = p.outputPricePerM
        if (p.currency === 'USD' || p.currency === 'CNY') out.currency = p.currency
      }
      return out
    })
    const autoCorrect = args?.autoCorrect === true
    const budget = {}
    const b = args?.budget
    for (const key of ['globalTokenBudget', 'monthlyTokenBudget', 'taskTokenBudget']) {
      const n = b?.[key]
      if (typeof n === 'number' && Number.isInteger(n) && n >= 100 && n <= 10000000) budget[key] = n
    }
    const doc = { providers: outProviders }
    if (autoCorrect) doc.autoCorrect = true
    Object.assign(doc, budget)
    localStorage.setItem('modulo.__stubdoc.ai-settings.v1', JSON.stringify(doc))
    return { providers: outProviders, autoCorrect, budget }
  }

  /** F-53：任务账本 Rust 写命令的桩（与 ai::tasks::tasks_save 同形） */
  const TASKS_STUB_KEY = 'modulo.__stubdoc.modulo.tasks.v1'
  const tkNum = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
  const tkSave = (args) => {
    const arr = Array.isArray(args?.tasks)
      ? args.tasks.filter((t) => t && typeof t === 'object' && !Array.isArray(t))
      : []
    const out = arr
      .slice()
      .sort((a, b) => tkNum(b.updatedAt) - tkNum(a.updatedAt) || tkNum(b.createdAt) - tkNum(a.createdAt))
      .slice(0, 50)
    localStorage.setItem(TASKS_STUB_KEY, JSON.stringify({ schemaVersion: 1, tasks: out }))
    return JSON.parse(JSON.stringify(out))
  }

  /** F-42：任务队列 Rust 写命令的桩（与 ai::taskqueue 同形） */
  const TASKQUEUE_STUB_KEY = 'modulo.__stubdoc.modulo.taskqueue.v1'
  const tqCut = (s) => {
    const chars = Array.from(String(s ?? '').trim())
    return chars.slice(0, 4000).join('')
  }
  const tqAccept = (v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    if (v.kind === 'any_tool') return { kind: 'any_tool' }
    if (v.kind !== 'tool' && v.kind !== 'artifact') return null
    const raw = v.kind === 'tool' ? v.tool : v.artifact
    if (typeof raw !== 'string') return null
    const name = raw.trim()
    if (!name || name.length > 64 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(name)) return null
    return v.kind === 'tool' ? { kind: 'tool', tool: name } : { kind: 'artifact', artifact: name }
  }
  const tqLoad = () => {
    let doc = null
    try {
      doc = JSON.parse(localStorage.getItem(TASKQUEUE_STUB_KEY) ?? 'null')
    } catch {
      doc = null
    }
    if (!doc || doc.schemaVersion !== 1 || !Array.isArray(doc.items)) return []
    const out = []
    const seen = new Set()
    for (const row of doc.items) {
      if (!row || typeof row !== 'object') continue
      if (typeof row.id !== 'string' || typeof row.goal !== 'string') continue
      if (typeof row.providerId !== 'string' || typeof row.thinking !== 'string') continue
      if (typeof row.createdAt !== 'number' || !Number.isFinite(row.createdAt) || row.createdAt < 0) continue
      const goal = tqCut(row.goal)
      if (!row.id.trim() || !goal || seen.has(row.id)) continue
      seen.add(row.id)
      const item = {
        id: row.id,
        goal,
        providerId: row.providerId,
        thinking: row.thinking,
        createdAt: Math.floor(row.createdAt),
      }
      const accept = tqAccept(row.accept)
      if (accept) item.accept = accept
      out.push(item)
      if (out.length >= 5) break
    }
    return out
  }
  const tqSave = (items) =>
    localStorage.setItem(
      TASKQUEUE_STUB_KEY,
      JSON.stringify({ schemaVersion: 1, items: items.slice(0, 5) }),
    )
  const tqNextId = (items) => {
    const base = `q${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`
    let id = base
    let n = 1
    while (items.some((x) => x.id === id)) id = `${base}-${n++}`
    return id
  }

  /** F-54：壳偏好域写命令的桩（与 ai::shell_prefs::shell_prefs_save 同形） */
  const SHELL_PREFS_STUB_KEY = 'modulo.__stubdoc.modulo.shell.v1'
  const shSave = (args) => {
    const out = { hideOnClose: args?.hideOnClose === true }
    if (typeof args?.summon === 'string') out.summon = args.summon
    if (typeof args?.ontop === 'string') out.ontop = args.ontop
    localStorage.setItem(SHELL_PREFS_STUB_KEY, JSON.stringify(out))
    return out
  }

  /** F-56：方案册域写命令的桩（与 ai::schemes::schemes_save 同形） */
  const SCHEMES_STUB_KEY = 'modulo.__stubdoc.modulo.schemes.v1'
  const scCleanName = (v) => {
    const s = typeof v === 'string' ? v.trim().slice(0, 32) : ''
    return s || '未命名版面'
  }
  const scSave = (args) => {
    const raw = args?.book && typeof args.book === 'object' && !Array.isArray(args.book) ? args.book : {}
    const list = Array.isArray(raw.schemes) ? raw.schemes : []
    const schemes = []
    const seen = new Set()
    for (const entry of list) {
      if (schemes.length >= 24) break
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      if (typeof entry.id !== 'string' || !entry.id || seen.has(entry.id)) continue
      const doc = entry.doc
      if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !Array.isArray(doc.items)) continue
      seen.add(entry.id)
      schemes.push({
        id: entry.id,
        name: scCleanName(entry.name),
        doc: { schemaVersion: 1, cols: 12, items: doc.items },
        updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
      })
    }
    const activeId = typeof raw.activeId === 'string' && seen.has(raw.activeId) ? raw.activeId : null
    const out = { schemaVersion: 1, activeId, schemes }
    localStorage.setItem(SCHEMES_STUB_KEY, JSON.stringify(out))
    return out
  }

  /** F-57：版面域写命令的桩（与 ai::layout::layout_save 同形） */
  const LAYOUT_STUB_KEY = 'modulo.__stubdoc.modulo.layout.v1'
  const lySave = (args) => {
    const raw = args?.doc && typeof args.doc === 'object' && !Array.isArray(args.doc) ? args.doc : null
    if (!raw || !Array.isArray(raw.items)) throw new Error('版面文档不是对象或 items 不是数组，拒绝写入')
    const cols = typeof raw.cols === 'number' && raw.cols > 0 ? Math.min(raw.cols, 12) : 12
    const out = { schemaVersion: 1, cols, items: raw.items }
    if (raw.rows !== undefined && raw.rows !== null) {
      if (!Array.isArray(raw.rows)) throw new Error('版面 rows 不是数组，拒绝写入')
      if (raw.rows.length) out.rows = raw.rows
    }
    localStorage.setItem(LAYOUT_STUB_KEY, JSON.stringify(out))
    return out
  }

  /** F-52：外观域写命令的桩（与 ai::appearance::appearance_save 同形） */
  const APPEARANCE_STUB_KEY = 'modulo.__stubdoc.modulo.appearance.v1'
  const apSkins = ['ink', 'aurora', 'candy', 'glass']
  const apModes = ['light', 'dark', 'system']
  const apSave = (args) => {
    const accent = args?.accent
    const okAccent =
      accent === 'auto' || (typeof accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(accent))
    const out = {
      skin: apSkins.includes(args?.skin) ? args.skin : 'aurora',
      mode: apModes.includes(args?.mode) ? args.mode : 'system',
      accent: okAccent ? accent : 'auto',
    }
    localStorage.setItem(APPEARANCE_STUB_KEY, JSON.stringify(out))
    return out
  }

  /** F-44：提醒域写命令的桩（与 ai::reminders::reminders_save 同形） */
  const REMINDERS_STUB_KEY = 'modulo.__stubdoc.modulo.reminders.v1'
  const rmHm = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(s.trim())
  const rmTime = (v, fallback) => (rmHm(v) ? v.trim() : fallback)
  const rmSave = (args) => {
    const src =
      args?.settings && typeof args.settings === 'object' && !Array.isArray(args.settings) ? args.settings : {}
    const out = {
      settings: {
        enabled: typeof src.enabled === 'boolean' ? src.enabled : true,
        quietStart: rmTime(src.quietStart, '00:00'),
        quietEnd: rmTime(src.quietEnd, '00:00'),
        habitAfter: rmTime(src.habitAfter, '20:00'),
        systemNotifications: typeof src.systemNotifications === 'boolean' ? src.systemNotifications : true,
      },
      day: typeof args?.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.day) ? args.day : '',
      fired: Array.isArray(args?.fired) ? args.fired.filter((x) => typeof x === 'string') : [],
    }
    localStorage.setItem(REMINDERS_STUB_KEY, JSON.stringify(out))
    return out
  }

  /** F-45：工作流域写命令的桩（与 ai::workflow::workflow_save 同形） */
  const WORKFLOW_STUB_KEY = 'modulo.__stubdoc.modulo.workflow.v1'
  const WF_ERROR_HIDDEN = '出错了（细节已隐去，请检查模型服务设置）'
  const wfNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  const wfClipErr = (text) => {
    const s = String(text).trim()
    if (!s || /^(（(?:地址|路径)已隐去）)+$/.test(s)) return WF_ERROR_HIDDEN
    const chars = Array.from(s)
    if (chars.length <= 300) return s
    let cut = chars.slice(0, 300).join('')
    const open = cut.lastIndexOf('（')
    if (open >= 0 && ['（地址已隐去）', '（路径已隐去）'].some((p) => p.startsWith(cut.slice(open)))) cut = cut.slice(0, open)
    return `${cut}…（错误信息已截断）`
  }
  const wfStep = (v, taken) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    if (typeof v.id !== 'string' || !v.id || taken.has(v.id)) return null
    if (typeof v.prompt !== 'string' || !v.prompt.trim()) return null
    taken.add(v.id)
    return { id: v.id, prompt: v.prompt.trim() }
  }
  const wfFlow = (v, taken) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    if (typeof v.id !== 'string' || !v.id || taken.has(v.id)) return null
    const name = typeof v.name === 'string' ? v.name.trim() : ''
    if (!name) return null
    const stepTaken = new Set()
    const steps = []
    if (Array.isArray(v.steps)) {
      for (const s of v.steps) {
        const st = wfStep(s, stepTaken)
        if (st) steps.push(st)
        if (steps.length >= 6) break
      }
    }
    if (steps.length < 2) return null
    taken.add(v.id)
    return {
      id: v.id,
      name: Array.from(name).slice(0, 40).join(''),
      steps,
      providerId: typeof v.providerId === 'string' ? v.providerId : '',
      createdAt: wfNum(v.createdAt),
    }
  }
  const wfStepRun = (s) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return null
    if (typeof s.stepId !== 'string') return null
    const out = { stepId: s.stepId, text: typeof s.text === 'string' ? s.text : '' }
    if (typeof s.error === 'string') out.error = wfClipErr(s.error)
    return out
  }
  const wfRun = (v, i) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    if (typeof v.flowId !== 'string' || !v.flowId) return null
    const status = v.status === 'ok' || v.status === 'error' ? v.status : null
    if (!status) return null
    const steps = []
    if (Array.isArray(v.steps)) {
      for (const s of v.steps) {
        const sr = wfStepRun(s)
        if (sr) steps.push(sr)
      }
    }
    const out = {
      id: typeof v.id === 'string' && v.id ? v.id : `wf-run-fallback-${i}`,
      flowId: v.flowId,
      at: wfNum(v.at),
      status,
      steps,
    }
    if (typeof v.error === 'string') out.error = wfClipErr(v.error)
    return out
  }
  const wfSave = (args) => {
    const taken = new Set()
    const flows = []
    if (Array.isArray(args?.flows)) {
      for (const f of args.flows) {
        const out = wfFlow(f, taken)
        if (out) flows.push(out)
        if (flows.length >= 6) break
      }
    }
    const runs = []
    if (Array.isArray(args?.runs)) {
      for (let i = 0; i < args.runs.length; i++) {
        const out = wfRun(args.runs[i], i)
        if (out) runs.push(out)
        if (runs.length >= 20) break
      }
    }
    localStorage.setItem(WORKFLOW_STUB_KEY, JSON.stringify({ schemaVersion: 1, flows, runs }))
    return { flows, runs }
  }

  /** F-48：定时任务域写命令的桩（与 ai::cron::cron_save 同形） */
  const CRON_STUB_KEY = 'modulo.__stubdoc.modulo.cron.v1'
  const CRON_STUB_PROMPT_MAX = 4000
  const CRON_STUB_RUN_ERROR_HIDDEN = '出错了（细节已隐去，请检查模型服务设置）'
  const crNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  const crClipErr = (text) => {
    const s = String(text).trim()
    if (!s || /^(（(?:地址|路径)已隐去）)+$/.test(s)) return CRON_STUB_RUN_ERROR_HIDDEN
    const chars = Array.from(s)
    if (chars.length <= 300) return s
    let cut = chars.slice(0, 300).join('')
    const open = cut.lastIndexOf('（')
    if (open >= 0 && ['（地址已隐去）', '（路径已隐去）'].some((p) => p.startsWith(cut.slice(open)))) cut = cut.slice(0, open)
    return `${cut}…（错误信息已截断）`
  }
  const crWeekday = (v) => {
    if (v === undefined) return { ok: true, val: undefined }
    if (!Array.isArray(v)) return { ok: false }
    const set = new Set()
    for (const d of v) {
      if (typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6) set.add(d)
    }
    const out = [...set].sort((a, b) => a - b)
    if (v.length > 0 && out.length === 0) return { ok: false }
    return { ok: true, val: out.length ? out : undefined }
  }
  const crMonthday = (v) => {
    if (v === undefined) return { ok: true, val: undefined }
    if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 31) return { ok: true, val: v }
    return { ok: false }
  }
  const crTask = (v, taken) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    if (typeof v.id !== 'string' || !v.id || taken.has(v.id)) return null
    if (typeof v.prompt !== 'string') return null
    const prompt = v.prompt.trim()
    if (!prompt || prompt.length > CRON_STUB_PROMPT_MAX) return null
    if (typeof v.time !== 'string' || !/^([01]\d|2[0-3]):([0-5]\d)$/.test(v.time.trim())) return null
    const wd = crWeekday(v.weekday)
    if (!wd.ok) return null
    const md = crMonthday(v.monthday)
    if (!md.ok) return null
    taken.add(v.id)
    const out = {
      id: v.id,
      prompt,
      time: v.time.trim(),
    }
    if (wd.val !== undefined) out.weekday = wd.val
    if (md.val !== undefined) out.monthday = md.val
    out.providerId = typeof v.providerId === 'string' ? v.providerId : ''
    out.enabled = v.enabled !== false
    out.createdAt = crNum(v.createdAt)
    return out
  }
  const crSlot = (prompt) => prompt.replace(/[\u200B-\u200D\uFEFF]/g, '')
  const crRun = (v, i) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    if (typeof v.taskId !== 'string') return null
    const status = v.status === 'ok' || v.status === 'error' || v.status === 'missed' ? v.status : null
    if (!status) return null
    const out = {
      id: typeof v.id === 'string' && v.id ? v.id : `r-fallback-${i}`,
      taskId: v.taskId,
      at: crNum(v.at),
      status,
    }
    if (typeof v.text === 'string') out.text = v.text
    if (status !== 'ok' && typeof v.error === 'string') out.error = crClipErr(v.error)
    if (typeof v.convId === 'string' && v.convId) out.convId = v.convId
    return out
  }
  const crSave = (args) => {
    const taken = new Set()
    const slots = new Set()
    const tasks = []
    if (Array.isArray(args?.tasks)) {
      for (const row of args.tasks) {
        const t = crTask(row, taken)
        if (t) {
          const key = `${t.time}\u0000${crSlot(t.prompt)}`
          if (!slots.has(key)) {
            slots.add(key)
            tasks.push(t)
          }
        }
        if (tasks.length >= 8) break
      }
    }
    const runs = []
    if (Array.isArray(args?.runs)) {
      for (let i = 0; i < args.runs.length; i++) {
        const r = crRun(args.runs[i], i)
        if (r) runs.push(r)
        if (runs.length >= 20) break
      }
    }
    const day = typeof args?.day === 'string' ? args.day : ''
    const fired = Array.isArray(args?.fired) ? args.fired.filter((x) => typeof x === 'string') : []
    const missed = Array.isArray(args?.missed) ? args.missed.filter((x) => typeof x === 'string') : []
    localStorage.setItem(CRON_STUB_KEY, JSON.stringify({ schemaVersion: 1, tasks, runs, day, fired, missed }))
    return { tasks, runs, day, fired, missed }
  }

  /** 记账时把 Channel 换成占位串：Channel 带私有字段，跨 evaluate 序列化会直接抛 */
  const sanitizeArgs = (args) => {
    if (!args || typeof args !== 'object') return args
    const out = {}
    for (const [k, v] of Object.entries(args)) {
      out[k] = v && typeof v === 'object' && v.constructor && v.constructor.name === 'Channel' ? '[channel]' : v
    }
    return out
  }

  const invoke = (cmd, args) => {
    window.__STUB_CALLS__ = window.__STUB_CALLS__ || []
    window.__STUB_CALLS__.push({ cmd, args: sanitizeArgs(args) })
    // 事件插件：listen/unlisten/emit 都经它的命令名进来
    if (cmd === 'plugin:event|listen') return listen(args?.event, callbacks.get(args?.handler)?.cb ?? (() => {}))
    if (cmd === 'plugin:event|unlisten') return unlisten(args?.eventId)
    if (cmd === 'plugin:event|emit') {
      emit(args?.event, args?.payload)
      return Promise.resolve()
    }
    switch (cmd) {
      case 'list_floats':
        return Promise.resolve(floats.slice())
      case 'float_card': {
        const id = String(args?.cardId ?? '')
        if (!floats.some((f) => f.card_id === id)) {
          floats.push({ card_id: id, x: null, y: null, w: Number(args?.defaultW ?? 320), h: Number(args?.defaultH ?? 260) })
        }
        // 广播：主窗订阅了 modulo:floats-changed
        queueMicrotask(() => emit('modulo:floats-changed', floats.slice()))
        return Promise.resolve(true)
      }
      case 'unfloat_card': {
        const id = String(args?.cardId ?? '')
        for (let i = floats.length - 1; i >= 0; i--) if (floats[i].card_id === id) floats.splice(i, 1)
        queueMicrotask(() => emit('modulo:floats-changed', floats.slice()))
        return Promise.resolve(undefined)
      }
      case 'focus_float': {
        // 聚焦是纯窗口操作：改 z 序，**不动登记、不广播**。桩里只需要如实回答"那张窗还在不在"
        // （不在 ⇒ false，前端静默），调用本身由 __STUB_CALLS__ 记账，测试据此断言真的发了命令。
        const id = String(args?.cardId ?? '')
        return Promise.resolve(floats.some((f) => f.card_id === id))
      }
      case 'move_float': {
        // 搬运（F-08「按版面重摆」）：更新桩内几何即可（真 Rust 会经 Moved 事件落盘，
        // 桩里没有那条链）。与 focus_float 同款幂等：窗不在 ⇒ false；调用由 __STUB_CALLS__
        // 记账，测试据此断言「按版面重摆」逐张发了命令、坐标是屏内整数。
        const id = String(args?.cardId ?? '')
        const entry = floats.find((f) => f.card_id === id)
        if (!entry) return Promise.resolve(false)
        entry.x = Math.round(Number(args?.x ?? 0))
        entry.y = Math.round(Number(args?.y ?? 0))
        return Promise.resolve(true)
      }
      case 'read_doc':
        return Promise.resolve(localStorage.getItem('modulo.__stubdoc.' + args?.name) ?? null)
      case 'write_doc':
        localStorage.setItem('modulo.__stubdoc.' + args?.name, String(args?.content ?? ''))
        return Promise.resolve(undefined)
      case 'data_dir':
        return Promise.resolve('/stub')
      // —— 原生卡 cards 目录扫描（形状与 Rust extcards.rs 的 ScannedPack 逐字段一致：
      //    { dir, json }，json 是 card.json 的原文，判定全在 TS 引擎）。数据由测试经
      //    __STUB_EXT_PACKS__ 预置；不预置 = 空数组（= 界面那句"cards 目录里没有卡包"）。
      case 'extcards_scan':
        return Promise.resolve((window.__STUB_EXT_PACKS__ ?? []).slice())
      case 'set_hide_on_close':
      case 'set_shortcut':
        return Promise.resolve(undefined)
      case 'global_shortcuts':
        return Promise.resolve([{ kind: 'summon', keys: 'Ctrl+Shift+Space' }, { kind: 'ontop', keys: 'Ctrl+Shift+T' }])
      // —— 会议速记桩（2026-10-17）：数据由测试经 __STUB_MEETINGS__ / __STUB_TRANSCRIPTS__
      //    预置，形状与 Rust session_store.rs 的 serde camelCase 输出逐字段一致。
      //    删除/摘要**原地改桩数据**：这样「列表徽标回读落盘值」这条前端行为也能被真测 ——
      //    桩数据不变的话，reload 回来的永远是旧值，那条断言就成了摆设。
      case 'meeting_list':
        return Promise.resolve((window.__STUB_MEETINGS__ ?? []).slice())
      case 'meeting_get': {
        const t = (window.__STUB_TRANSCRIPTS__ ?? {})[String(args?.id ?? '')]
        return t
          ? Promise.resolve(t)
          : Promise.reject(new Error('找不到会话 ' + String(args?.id)))
      }
      case 'meeting_delete': {
        const id = String(args?.id ?? '')
        const list = window.__STUB_MEETINGS__
        if (Array.isArray(list)) {
          const i = list.findIndex((m) => m.id === id)
          if (i >= 0) list.splice(i, 1)
        }
        if (window.__STUB_TRANSCRIPTS__) delete window.__STUB_TRANSCRIPTS__[id]
        return Promise.resolve(undefined)
      }
      case 'meeting_summarize': {
        const id = String(args?.id ?? '')
        const t = (window.__STUB_TRANSCRIPTS__ ?? {})[id]
        const summary = (t && t.summary) || '桩摘要：' + id + ' 的要点已生成'
        if (t) t.summary = summary
        const m = (window.__STUB_MEETINGS__ ?? []).find((x) => x.id === id)
        if (m) m.hasSummary = true
        return Promise.resolve({ summary })
      }
      // —— AI 模型服务（F-12 一期，形状与 Rust 的 ai_providers / ai_set_key / ai_delete_key
      //    逐字段一致）。F-41 起配置文档经 `ai_settings_save` 落到
      //    `modulo.__stubdoc.ai-settings.v1`；探测结果由 `window.__STUB_AI_READY__` 决定
      //    （默认 false = 「连不上」）。
      //    **密钥另存一格**（`modulo.__stubai.key.<id>`）：与配置文档分开，测试才能证明
      //    "密钥确实没进文档" —— 同一个格子里存的就自证不了自己。
      case 'ai_settings_save':
        return Promise.resolve(aiSettingsStubSave(args))
      // —— F-42 任务队列写命令（与 ai::taskqueue 同形 `{items, accepted}` / `{item, items}`）——
      case 'taskqueue_enqueue': {
        const items = tqLoad()
        const goal = tqCut(args?.goal)
        if (!goal || items.length >= 5) return Promise.resolve({ items, accepted: false })
        const accept = tqAccept(args?.accept)
        const item = {
          id: tqNextId(items),
          goal,
          providerId: String(args?.providerId ?? ''),
          thinking: String(args?.thinking ?? ''),
          createdAt: Math.floor(Date.now() / 1000),
        }
        if (accept) item.accept = accept
        const next = items.concat(item)
        tqSave(next)
        return Promise.resolve({ items: next, accepted: true })
      }
      case 'taskqueue_remove': {
        const items = tqLoad()
        const id = String(args?.id ?? '')
        if (!items.some((x) => x.id === id)) {
          return Promise.resolve({ items, accepted: false })
        }
        const next = items.filter((x) => x.id !== id)
        tqSave(next)
        return Promise.resolve({ items: next, accepted: true })
      }
      case 'taskqueue_take_next': {
        const items = tqLoad()
        if (!items.length) return Promise.resolve({ item: null, items })
        const [item, ...rest] = items
        tqSave(rest)
        return Promise.resolve({ item, items: rest })
      }
      // —— F-53 任务账本写命令（与 ai::tasks::tasks_save 同形）——
      case 'tasks_save':
        return Promise.resolve(tkSave(args))
      // —— F-54 壳偏好域写命令（与 ai::shell_prefs::shell_prefs_save 同形）——
      case 'shell_prefs_save':
        return Promise.resolve(shSave(args))
      // —— F-56 方案册域写命令（与 ai::schemes::schemes_save 同形）——
      case 'schemes_save':
        return Promise.resolve(scSave(args))
      // —— F-57 版面域写命令（与 ai::layout::layout_save 同形）——
      case 'layout_save':
        return Promise.resolve(lySave(args))
      // —— F-52 外观域写命令（与 ai::appearance::appearance_save 同形）——
      case 'appearance_save':
        return Promise.resolve(apSave(args))
      // —— F-44 提醒域写命令（与 ai::reminders::reminders_save 同形）——
      case 'reminders_save':
        return Promise.resolve(rmSave(args))
      // —— F-45 工作流域写命令（与 ai::workflow::workflow_save 同形）——
      case 'workflow_save':
        return Promise.resolve(wfSave(args))
      // —— F-48 定时任务域写命令（与 ai::cron::cron_save 同形）——
      case 'cron_save':
        return Promise.resolve(crSave(args))
      case 'ai_providers': {
        let doc = {}
        try {
          doc = JSON.parse(localStorage.getItem('modulo.__stubdoc.ai-settings.v1') ?? '{}')
        } catch {
          doc = {}
        }
        const ready = window.__STUB_AI_READY__ === true
        return Promise.resolve(
          (doc.providers ?? []).map((p) => ({
            id: String(p.id ?? ''),
            kind: String(p.kind ?? ''),
            baseUrl: String(p.baseUrl ?? ''),
            model: String(p.model ?? ''),
            keyConfigured: localStorage.getItem('modulo.__stubai.key.' + String(p.id)) !== null,
            ready,
            supportsTools: p.supportsTools === true,
          })),
        )
      }
      case 'ai_set_key': {
        const id = String(args?.providerId ?? '')
        const key = String(args?.key ?? '')
        if (!key.trim()) return Promise.reject(new Error('密钥不能为空'))
        localStorage.setItem('modulo.__stubai.key.' + id, key)
        return Promise.resolve(undefined)
      }
      case 'ai_delete_key':
        // 凭据库被锁/拒绝访问是可发生的一路：Rust 的 `humanize` 对 NoStorageAccess 就是这么说的。
        // 测试用它逼出「删不掉密钥就别删配置」那条分支 —— 否则只能靠读顺序猜，而顺序在 IPC
        // 记账里量不准（`write_doc` 走串行队列，永远排在同步的 invoke 之后）。
        if (window.__STUB_AI_DELETE_KEY_FAIL__ === true) {
          return Promise.reject(new Error('系统凭据库被锁或拒绝访问，解锁 Windows 后再试'))
        }
        localStorage.removeItem('modulo.__stubai.key.' + String(args?.providerId ?? ''))
        return Promise.resolve(undefined)
      // —— AI 对话与历史（F-12 二期 / F-15 P1a 事件流）：形状照 ai/openai_compat.rs 的
      //    `ConversationRef`、`events.rs` 的 `AiEvent` 与 history.rs 的四个命令。
      //    **只写新形状**（`{t:'text'|'toolStart'|'toolEnd'|'round'|'done'|'error'}`）——
      //    读侧的旧形状兼容在前端 `normalizeEvent` 里，由单测钉着；桩是写入端，不产旧帧。
      //    回复内容与节奏由 `__STUB_AI_REPLY__` / `__STUB_AI_HANG__` 控制；
      //    历史落在 `modulo.__stubai.hist`（与配置文档、密钥都分开存）。
      case 'ai_chat': {
        const ch = args?.onChunk
        const msgs = Array.isArray(args?.messages) ? args.messages : []
        // 回复可以是一句话，也可以是一个**序列**（v1.2 的 agent 循环要两轮回复：先提议、
        // 收到工具结果后收尾）—— 序列按 ai_chat 的调用次数依次取，取完停在最后一个。
        const seq = Array.isArray(window.__STUB_AI_REPLIES__) ? window.__STUB_AI_REPLIES__ : null
        const callN = Number(window.__STUB_AI_CALL_N__ ?? 0)
        window.__STUB_AI_CALL_N__ = callN + 1
        const reply = String(
          (seq ? seq[Math.min(callN, seq.length - 1)] : null) ?? window.__STUB_AI_REPLY__ ?? '桩回复：收到。',
        )
        const convId =
          String(args?.conversationId ?? '') ||
          'conv-stub-' +
            String(Date.now()) +
            '-' +
            String((window.__STUB_CONV_SEQ__ = Number(window.__STUB_CONV_SEQ__ ?? 0) + 1))
        // 探针（F4c-1）：把这一趟的真实入参记下来，测试才能断言「tools 真传了 / round 真进到 2」
        window.__STUB_AI_LAST_ROUND__ = Number(args?.round ?? 1)
        window.__STUB_AI_LAST_TOOLS__ = Array.isArray(args?.tools)
          ? args.tools.map((t) => String(t?.name ?? ''))
          : null
        window.__STUB_AI_LAST_ROLES__ = msgs.map((m) => String(m?.role ?? ''))
        window.__STUB_AI_LAST_MSGS__ = msgs.map((m) => ({ role: String(m?.role ?? ''), content: String(m?.content ?? '') }))
        // F-58：完整原始消息（含 tool_calls/tool_call_id/tool_steps），断言刷新后回放形状用
        window.__STUB_AI_LAST_MSGS_RAW__ = JSON.parse(JSON.stringify(msgs))
        let idx = 0
        const push = (msg) => {
          const entry = callbacks.get(ch?.id)
          if (entry) entry.cb({ index: idx++, message: msg })
        }
        const finish = (reason = 'stop') => {
          // F-58：与 Rust `history_view` 同形 —— role:tool 投影成带前缀的 user（保留 call id），
          // assistant 保留 tool_calls / tool_steps（tool_steps 只随历史走，不进请求体）。
          const all = msgs
            .map((m) => {
              const role = String(m?.role ?? '')
              const content = String(m?.content ?? '')
              if (role === 'tool') {
                return {
                  role: 'user',
                  content: `（工具结果）${content}`,
                  ...(typeof m?.tool_call_id === 'string' ? { toolCallId: m.tool_call_id } : {}),
                }
              }
              return {
                role,
                content,
                ...(m?.tool_calls !== undefined ? { toolCalls: m.tool_calls } : {}),
                ...(m?.tool_steps !== undefined ? { toolSteps: m.tool_steps } : {}),
              }
            })
            .filter((m) => m.role === 'user' || m.role === 'assistant')
          if (reply.trim()) all.push({ role: 'assistant', content: reply })
          const list = aiHist().filter((c) => c.id !== convId)
          const firstUser = all.find((m) => m.role === 'user')
          const now = Math.floor(Date.now() / 1000)
          list.unshift({
            id: convId,
            title: firstUser ? firstUser.content.slice(0, 24) : '新对话',
            updatedAt: now,
            messages: all.map((m) => ({ ...m, ts: now })),
          })
          aiHistSave(list)
          // 契约 §2.2：每条流有且只有一条 `done`，错误路径也是 —— 前端只认它收尾
          // F-32：`__STUB_AI_USAGE__` 可预置 usage（测试用），没设就不带 usage 键
          const u = window.__STUB_AI_USAGE__
          push({ t: 'done', reason, ...(u && typeof u === 'object' ? { usage: u } : {}) })
        }
        const holdResponse = () =>
          new Promise((resolve) => {
            window.__STUB_AI_CHAT_RESOLVE__ = () => resolve({ conversationId: convId })
          })
        if (window.__STUB_AI_HANG__ === true) {
          // 「一直不结束」的流：测试在此之上点「停止」，断言 ai_chat_cancel 真发了命令
          aiPending.set(convId, { push })
          // C10 队列用例：放行这一条（推 done、关 HANG），让下一条排队任务真的开始
          window.__STUB_AI_FINISH_HANG__ = () => {
            window.__STUB_AI_HANG__ = false
            window.__STUB_AI_FINISH_HANG__ = null
            aiPending.delete(convId)
            finish('stop')
          }
          // C10：流级失败路径（401/429/断网在 Rust 也是 error + done{error}）
          window.__STUB_AI_FAIL_HANG__ = () => {
            window.__STUB_AI_HANG__ = false
            window.__STUB_AI_FAIL_HANG__ = null
            aiPending.delete(convId)
            push({ t: 'error', message: '模拟流级失败' })
            push({ t: 'done', reason: 'error' })
          }
          setTimeout(() => push({ t: 'text', delta: '写到一半' }), 0)
          return Promise.resolve({ conversationId: convId })
        }
        // 多轮工具循环（F4c-1 轮次上限）：第 n 条对应第 n 次 ai_chat 调用，用完后落回
        // 下面的普通回复 —— 语义是"模型每轮都在调工具，看前端把上限拦在哪一轮"。
        const loopRounds = Array.isArray(window.__STUB_AI_TOOL_LOOP_ROUNDS__) ? window.__STUB_AI_TOOL_LOOP_ROUNDS__ : null
        if (loopRounds && callN < loopRounds.length) {
          const steps = Array.isArray(loopRounds[callN]) ? loopRounds[callN] : []
          setTimeout(() => {
            push({ t: 'round', n: Number(args?.round ?? 1) })
            for (const step of steps) {
              push({
                t: 'toolStart',
                id: String(step?.id ?? ''),
                name: String(step?.name ?? ''),
                args: step?.args ?? {},
              })
            }
            finish('tool')
          }, 0)
          return Promise.resolve({ conversationId: convId })
        }
        // 工具执行闭环（F4c-1）：第 1 次只发 `toolStart`（**不发 toolEnd**）再 `done{tool}`，
        // 第 2 次落回下面的普通回复。真实形状就是这样：已提供的工具 Rust 不代跑。
        const loop = Array.isArray(window.__STUB_AI_TOOL_LOOP__) ? window.__STUB_AI_TOOL_LOOP__ : null
        if (loop && callN === 0) {
          const emitLoop = () => {
            push({ t: 'round', n: Number(args?.round ?? 1) })
            for (const step of loop) {
              push({
                t: 'toolStart',
                id: String(step?.id ?? ''),
                name: String(step?.name ?? ''),
                args: step?.args ?? {},
              })
            }
            if (window.__STUB_AI_TOOL_LOOP_HANG__ === true) {
              aiPending.set(convId, { push })
              return
            }
            finish('tool')
          }
          if (window.__STUB_AI_DONE_BEFORE_RESOLVE__ === true) {
            emitLoop()
            return holdResponse()
          }
          setTimeout(emitLoop, 0)
          return Promise.resolve({ conversationId: convId })
        }
        // 结构化工具事件（P1a）：`__STUB_AI_TOOLS__` 摆一条「它自己动手」的流。
        // 形状：`[{ round: 1, tools: [{ id, name, args?, ok, result?, error? }] }, …]` ——
        // 每轮先发 `round`，每个工具 `toolStart` → `toolEnd`（Rust 拒收的也是这个形状，
        // 只是 ok:false；这正是"So it shows a named failed row"那条契约）。
        const rounds = Array.isArray(window.__STUB_AI_TOOLS__) ? window.__STUB_AI_TOOLS__ : null
        if (rounds) {
          setTimeout(() => {
            for (const r of rounds) {
              push({ t: 'round', n: Number(r?.round ?? 1) })
              for (const step of Array.isArray(r?.tools) ? r.tools : []) {
                const id = String(step?.id ?? '')
                push({ t: 'toolStart', id, name: String(step?.name ?? ''), args: step?.args ?? {} })
                push(
                  step?.ok === true
                    ? { t: 'toolEnd', id, ok: true, result: step?.result ?? null, error: null }
                    : { t: 'toolEnd', id, ok: false, result: null, error: String(step?.error ?? '这一步没做成') },
                )
              }
            }
            if (reply.trim()) push({ t: 'text', delta: reply })
            finish('tool')
          }, 0)
          return Promise.resolve({ conversationId: convId })
        }
        // 一帧轮次 + 两帧增量 + 一条 done：前端必须把两段拼成一句，而不是只留最后一帧
        const emitReply = () => {
          push({ t: 'round', n: Number(args?.round ?? 1) })
          push({ t: 'text', delta: reply.slice(0, 2) })
          push({ t: 'text', delta: reply.slice(2) })
          // F-55：模拟历史写盘失败的非终止提示（在 done 之前，与真实 Rust 同步）
          const warning = window.__STUB_AI_WARNING__
          if (typeof warning === 'string' && warning) push({ t: 'warning', message: warning })
          finish()
        }
        if (window.__STUB_AI_DONE_BEFORE_RESOLVE__ === true) {
          emitReply()
          return holdResponse()
        }
        setTimeout(emitReply, 0)
        return Promise.resolve({ conversationId: convId })
      }
      case 'ai_chat_cancel': {
        const id = String(args?.conversationId ?? '')
        const pending = aiPending.get(id)
        if (pending) {
          aiPending.delete(id)
          // Rust 侧中止后补的是 error + done{error}（两条，契约 §2.2）—— 前端据此标红并收尾
          pending.push({ t: 'error', message: '已中止' })
          pending.push({ t: 'done', reason: 'error' })
        }
        return Promise.resolve(undefined)
      }
      // —— 一次性摘要（F-12 三期）：形状照 Rust 的 `SummaryRef{summary}`。
      //    **不落历史**（只有 ai_chat 会 upsert）—— 测试据此断言"摘要之后历史没变"。
      case 'ai_summarize': {
        const summary = String(window.__STUB_AI_SUMMARY__ ?? '桩摘要：这三句是要点。')
        if (window.__STUB_AI_SUMMARY_HANG__ === true) {
          return new Promise((resolve) => {
            window.__STUB_AI_SUMMARY_RELEASE__ = () => resolve({ summary })
          })
        }
        return Promise.resolve({ summary })
      }
      case 'ai_history_list':
        return Promise.resolve(
          aiHist()
            .slice()
            .sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))
            .map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, messageCount: (c.messages ?? []).length })),
        )
      case 'ai_history_get': {
        const hit = aiHist().find((c) => c.id === String(args?.id ?? ''))
        return hit ? Promise.resolve({ id: hit.id, messages: hit.messages ?? [] }) : Promise.reject(new Error('找不到这条对话，可能已删除'))
      }
      case 'ai_history_delete': {
        const id = String(args?.id ?? '')
        aiHistSave(aiHist().filter((c) => c.id !== id))
        return Promise.resolve(undefined)
      }
      case 'ai_history_clear':
        aiHistSave([])
        return Promise.resolve(undefined)
      // —— F-47：历史坏档留档（与 ai::history 的 corrupt_list / read / restore 同形）——
      case 'ai_history_corrupt_list':
        return Promise.resolve(
          aiCorruptKeys().map((c) => ({ name: c.name, at: c.at, size: new TextEncoder().encode(c.raw).length })),
        )
      case 'ai_history_corrupt_read': {
        const hit = aiCorruptFind(args?.name)
        return hit ? Promise.resolve(hit.raw) : Promise.reject(new Error('找不到这份坏档留档'))
      }
      case 'ai_history_corrupt_restore': {
        const hit = aiCorruptFind(args?.name)
        if (!hit) return Promise.reject(new Error('找不到这份坏档留档'))
        let doc = null
        try {
          doc = JSON.parse(hit.raw)
        } catch {
          doc = null
        }
        if (!doc || typeof doc !== 'object' || !Array.isArray(doc.conversations)) {
          return Promise.reject(
            new Error(
              '这份留档不是能解析的对话历史（JSON 已损坏或不是历史格式），无法自动恢复；可以先导出原文再手工抢救',
            ),
          )
        }
        const rawCount = doc.conversations.length
        const parsed = []
        for (const c of doc.conversations) {
          if (!c || typeof c !== 'object' || Array.isArray(c)) continue
          if (typeof c.id !== 'string' || !c.id) continue
          if (typeof c.title !== 'string') continue
          if (typeof c.updatedAt !== 'number' || !Number.isInteger(c.updatedAt) || c.updatedAt < 0) continue
          if (c.messages !== undefined && !Array.isArray(c.messages)) continue
          parsed.push({ ...c, messages: Array.isArray(c.messages) ? c.messages : [] })
        }
        const malformed = rawCount - parsed.length
        if (rawCount > 0 && parsed.length === 0) {
          return Promise.reject(
            new Error(
              `留档里有 ${rawCount} 条对话，但都解析不出来（条目字段损坏），无法自动恢复；可以先导出原文再手工抢救`,
            ),
          )
        }
        const current = aiHist()
        const ids = new Set(current.map((x) => x.id))
        const added = []
        let existing = 0
        for (const c of parsed) {
          if (ids.has(c.id)) {
            existing += 1
            continue
          }
          ids.add(c.id)
          added.push(c.id)
          current.push(c)
        }
        if (current.length > 200) {
          current.sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))
          current.length = 200
        }
        const finalIds = new Set(current.map((x) => x.id))
        const restored = added.filter((id) => finalIds.has(id)).length
        const dropped = added.length - restored
        if (restored === 0 && dropped > 0) {
          return Promise.reject(
            new Error('当前历史已达 200 条上限，留档里的对话都比当前历史更旧，没能恢复（留档仍在）'),
          )
        }
        aiHistSave(current)
        if (malformed === 0 && dropped === 0) localStorage.removeItem(AI_CORRUPT + hit.at)
        return Promise.resolve({ restored, existing, dropped, malformed, total: current.length })
      }
      // —— F-34：历史 usage 聚合（形状照 Rust `UsageStats`，serde camelCase）。
      //    只统计 assistant 消息；totalTokens 缺/坏记 unknownMessages；since 为 Unix 秒。
      case 'ai_usage_stats': {
        const since = Number(args?.since ?? 0)
        let totalTokens = 0
        let sinceTokens = 0
        let knownMessages = 0
        let unknownMessages = 0
        for (const c of aiHist()) {
          for (const m of Array.isArray(c?.messages) ? c.messages : []) {
            if (!m || m.role !== 'assistant') continue
            const u = m.usage
            const t = u && typeof u.totalTokens === 'number' ? u.totalTokens : null
            if (t === null || !Number.isSafeInteger(t) || t < 0) {
              unknownMessages += 1
              continue
            }
            knownMessages += 1
            totalTokens += t
            if (Number(m.ts ?? 0) >= since) sinceTokens += t
          }
        }
        return Promise.resolve({ totalTokens, sinceTokens, knownMessages, unknownMessages })
      }
      // —— F-36：AI 记忆域写路径下沉 Rust（memory_add / edit / remove / replace）。
      //    形状照 `ai::memory::MemoryResult`；落盘到同一 `modulo.__stubdoc.modulo.memory.v1`，
      //    既有 E2E 对盘上内容的断言继续成立。
      case 'memory_add': {
        const entries = memoryStubLoad()
        const text = String(args?.text ?? '').trim()
        const rejected = []
        if (!text) rejected.push('要记的事是空的')
        else if (text.length > 200) rejected.push('这一条太长（上限 200 字）—— 超长不截断，请你精简后再说一次')
        else if (entries.some((e) => memorySame(e.text, text))) rejected.push('这条已经记过了')
        else if (entries.length >= 40) rejected.push('最多记 40 条 —— 先去设置里删掉几条旧记忆')
        if (!rejected.length) {
          const base = 'm' + Date.now().toString(36)
          let id = base
          let n = 1
          while (entries.some((e) => e.id === id)) id = `${base}-${n++}`
          const source = args?.source === 'agent' || args?.source === 'manual' ? args.source : undefined
          entries.push({ id, text, at: Math.floor(Date.now() / 1000), ...(source ? { source } : {}) })
          memoryStubSave(entries)
        }
        return Promise.resolve({ entries, rejected })
      }
      case 'memory_edit': {
        const entries = memoryStubLoad()
        const id = String(args?.id ?? '')
        const text = String(args?.text ?? '').trim()
        const idx = entries.findIndex((e) => e.id === id)
        const rejected = []
        if (idx < 0) rejected.push('这条记忆已经不在了（可能刚被删）')
        else if (!text) rejected.push('要记的事是空的')
        else if (text.length > 200) rejected.push('这一条太长（上限 200 字）—— 超长不截断，请你精简后再说一次')
        else if (entries.some((e, i) => i !== idx && memorySame(e.text, text))) rejected.push('这条已经记过了')
        if (!rejected.length) {
          entries[idx] = { ...entries[idx], text }
          memoryStubSave(entries)
        }
        return Promise.resolve({ entries, rejected })
      }
      case 'memory_remove': {
        const id = String(args?.id ?? '')
        const entries = memoryStubLoad().filter((e) => e.id !== id)
        memoryStubSave(entries)
        return Promise.resolve({ entries, rejected: [] })
      }
      case 'memory_replace': {
        const list = Array.isArray(args?.entries) ? args.entries : []
        const seen = new Set()
        const entries = []
        for (const it of list) {
          if (!it || typeof it !== 'object') continue
          const id = typeof it.id === 'string' ? it.id : ''
          const text = typeof it.text === 'string' ? it.text.trim() : ''
          if (!id || !text || seen.has(id)) continue
          seen.add(id)
          const source = it.source === 'agent' || it.source === 'manual' ? it.source : undefined
          entries.push({
            id,
            text,
            at: typeof it.at === 'number' && Number.isFinite(it.at) ? it.at : 0,
            ...(source ? { source } : {}),
          })
          if (entries.length >= 40) break
        }
        memoryStubSave(entries)
        return Promise.resolve({ entries, rejected: [] })
      }
      // —— F-37：资料域 / 技能域写命令桩（形状照 ai::knowledge / ai::skills）
      case 'knowledge_add': {
        const docs = knowledgeStubLoad()
        const before = docs.length
        const rejected = []
        for (const [i, p] of (Array.isArray(args?.picked) ? args.picked : []).entries()) {
          const name = String(p?.name ?? '').trim()
          if (!name) {
            rejected.push('有一份没有文件名，先没入库')
            continue
          }
          if (docs.some((d) => d.name === name)) {
            rejected.push(`「${name}」已经在资料里了`)
            continue
          }
          if (docs.length >= 12) {
            rejected.push(`最多 12 份资料，「${name}」先没入库`)
            continue
          }
          const body = String(p?.text ?? '').replace(/\r\n/g, '\n')
          if (!body.trim()) {
            rejected.push(`「${name}」是空的，没有可入库的内容`)
            continue
          }
          if (body.includes('\u0000')) {
            rejected.push(`「${name}」不像文本文件（读到了二进制内容）`)
            continue
          }
          if (stubFfmd(body) > 0.005) {
            rejected.push(`「${name}」不是 UTF-8 文本（可能是 GBK 等编码），先别入库`)
            continue
          }
          const cut = stubCut(body, 20000)
          docs.push({
            id: stubId('k', i, docs),
            name,
            text: cut.text,
            chars: stubPoints(cut.text),
            addedAt: Math.floor(Date.now() / 1000),
            truncated: cut.truncated,
          })
        }
        if (docs.length !== before) knowledgeStubSave(docs)
        return Promise.resolve({ docs, rejected })
      }
      case 'knowledge_edit': {
        const docs = knowledgeStubLoad()
        const id = String(args?.id ?? '')
        const idx = docs.findIndex((d) => d.id === id)
        const rejected = []
        if (idx < 0) rejected.push('这份资料已经不在了（可能刚被删）')
        else {
          const body = String(args?.text ?? '').replace(/\r\n/g, '\n')
          if (!body.trim()) rejected.push('正文是空的，没有可保存的内容')
          else if (body.includes('\u0000')) rejected.push('不像文本（读到了二进制内容）')
          else if (stubFfmd(body) > 0.005) rejected.push('不是 UTF-8 文本（可能是 GBK 等编码）')
          else {
            const cut = stubCut(body, 20000)
            docs[idx] = {
              ...docs[idx],
              text: cut.text,
              chars: stubPoints(cut.text),
              truncated: cut.truncated,
            }
            knowledgeStubSave(docs)
          }
        }
        return Promise.resolve({ docs, rejected })
      }
      case 'knowledge_remove': {
        const id = String(args?.id ?? '')
        const docs = knowledgeStubLoad().filter((d) => d.id !== id)
        knowledgeStubSave(docs)
        return Promise.resolve({ docs, rejected: [] })
      }
      case 'knowledge_clear': {
        knowledgeStubSave([])
        return Promise.resolve({ docs: [], rejected: [] })
      }
      case 'knowledge_replace': {
        const list = Array.isArray(args?.docs) ? args.docs.slice(0, 12) : []
        const docs = knowledgeStubClean(list)
        knowledgeStubSave(docs)
        return Promise.resolve({ docs, rejected: [] })
      }
      case 'skills_add': {
        const skills = skillsStubLoad()
        const before = skills.length
        const rejected = []
        for (const [i, p] of (Array.isArray(args?.picked) ? args.picked : []).entries()) {
          const name = String(p?.name ?? '').trim()
          if (!name) {
            rejected.push('有一条没有名字，先没存')
            continue
          }
          if (stubPoints(name) > 40) {
            rejected.push(`「${name.slice(0, 10)}…」名字太长（上限 40 字），请改短再存`)
            continue
          }
          if (skills.some((s) => s.name === name)) {
            rejected.push(`「${name}」已经有这条技能了`)
            continue
          }
          if (skills.length >= 12) {
            rejected.push(`最多 12 条技能，「${name}」先没存`)
            continue
          }
          const body = String(p?.text ?? '').replace(/\r\n/g, '\n')
          if (!body.trim()) {
            rejected.push(`「${name}」是空的，没有可存的内容`)
            continue
          }
          if (body.includes('\u0000')) {
            rejected.push(`「${name}」不像文本（读到了二进制内容）`)
            continue
          }
          if (stubPoints(body) > 1200 || body.length > 1200) {
            rejected.push(`「${name}」太长（上限 1200 字），请改短再存`)
            continue
          }
          skills.push({
            id: stubId('s', i, skills),
            name,
            text: body,
            chars: stubPoints(body),
            addedAt: Math.floor(Date.now() / 1000),
          })
        }
        if (skills.length !== before) skillsStubSave(skills)
        return Promise.resolve({ skills, rejected })
      }
      case 'skills_edit': {
        const skills = skillsStubLoad()
        const id = String(args?.id ?? '')
        const idx = skills.findIndex((s) => s.id === id)
        const rejected = []
        if (idx < 0) rejected.push('这条技能已经不在了（可能刚被删）')
        else {
          const body = String(args?.text ?? '').replace(/\r\n/g, '\n')
          if (!body.trim()) rejected.push('正文是空的，没有可保存的内容')
          else if (body.includes('\u0000')) rejected.push('不像文本（读到了二进制内容）')
          else if (stubPoints(body) > 1200 || body.length > 1200)
            rejected.push('太长（上限 1200 字），请改短再存')
          else {
            skills[idx] = { ...skills[idx], text: body, chars: stubPoints(body) }
            skillsStubSave(skills)
          }
        }
        return Promise.resolve({ skills, rejected })
      }
      case 'skills_remove': {
        const id = String(args?.id ?? '')
        const skills = skillsStubLoad().filter((s) => s.id !== id)
        skillsStubSave(skills)
        return Promise.resolve({ skills, rejected: [] })
      }
      case 'skills_clear': {
        skillsStubSave([])
        return Promise.resolve({ skills: [], rejected: [] })
      }
      case 'skills_replace': {
        const list = Array.isArray(args?.skills) ? args.skills.slice(0, 12) : []
        const skills = skillStubClean(list)
        skillsStubSave(skills)
        return Promise.resolve({ skills, rejected: [] })
      }
      // —— F-38 MCP 配置域写命令（与 ai::mcp::config 同形 `{servers, gate, error}`）——
      case 'mcp_config_add': {
        const doc = mcpStubLoad()
        if (doc.servers.length >= 8) {
          return Promise.resolve(mcpStubResult(doc.servers, doc.gate, '最多 8 个服务，先删一个再加'))
        }
        const checked = mcpStubDraft(args?.draft)
        if (!checked.ok) return Promise.resolve(mcpStubResult(doc.servers, doc.gate, checked.error))
        const { name, command, args: cmdArgs, env } = checked.value
        const added = { id: mcpStubNextId(doc.servers), enabled: true, name, command, args: cmdArgs }
        if (Object.keys(env).length > 0) added.env = env
        const next = doc.servers.concat(added)
        mcpStubSave(next, doc.gate)
        return Promise.resolve(mcpStubResult(next, doc.gate))
      }
      case 'mcp_config_update': {
        const doc = mcpStubLoad()
        const id = String(args?.id ?? '')
        if (!doc.servers.some((s) => s.id === id)) {
          return Promise.resolve(mcpStubResult(doc.servers, doc.gate, '这条服务已经不在了，刷新一下列表'))
        }
        const checked = mcpStubDraft(args?.draft)
        if (!checked.ok) return Promise.resolve(mcpStubResult(doc.servers, doc.gate, checked.error))
        const { name, command, args: cmdArgs, env } = checked.value
        const next = doc.servers.map((s) => {
          if (s.id !== id) return s
          const updated = { id: s.id, enabled: s.enabled, name, command, args: cmdArgs }
          if (Object.keys(env).length > 0) updated.env = env
          return updated
        })
        mcpStubSave(next, doc.gate)
        return Promise.resolve(mcpStubResult(next, doc.gate))
      }
      case 'mcp_config_remove': {
        const doc = mcpStubLoad()
        const id = String(args?.id ?? '')
        const next = doc.servers.filter((s) => s.id !== id)
        mcpStubSave(next, doc.gate)
        return Promise.resolve(mcpStubResult(next, doc.gate))
      }
      case 'mcp_config_toggle': {
        const doc = mcpStubLoad()
        const id = String(args?.id ?? '')
        const enabled = args?.enabled === true
        const next = doc.servers.map((s) => (s.id === id ? { ...s, enabled } : s))
        mcpStubSave(next, doc.gate)
        return Promise.resolve(mcpStubResult(next, doc.gate))
      }
      case 'mcp_config_gate': {
        const doc = mcpStubLoad()
        const gate = args?.enabled === true
        mcpStubSave(doc.servers, gate)
        return Promise.resolve(mcpStubResult(doc.servers, gate))
      }
      // —— MCP 三条命令（J1 执行半）。形状照 Rust `ai::mcp::client` 的 serde camelCase
      //    逐字段一致（`ToolOut` / `ToolsOut` / `CallOut`），**报错文案照 Rust 的两句**
      //    （`列工具失败：…` / `调用「x」失败：…`）—— 测试据此断言的才是用户真会看到的那句话。
      //    数据由测试经 `__STUB_MCP_TOOLS__`（serverId → { tools, notice }）与
      //    `__STUB_MCP_CALL__`（工具名 → { text, isError, truncated, notice }）预置。
      //    确认记录只在**内存**（`mcpConfirmed`）：与 Rust `McpState.confirmed` 同生命周期，
      //    刷新页面即清 —— 这正是「前端自持、与后端同清」那条语义，桩里也要真这样。
      case 'mcp_list_tools': {
        const id = String(args?.serverId ?? '')
        if (window.__STUB_MCP_LIST_FAIL__ === id) {
          return Promise.reject(new Error('列工具失败：stub 按配置拒绝'))
        }
        const preset = (window.__STUB_MCP_TOOLS__ ?? {})[id] ?? {}
        const tools = (preset.tools ?? []).map((t) => ({
          serverId: id,
          name: String(t?.name ?? ''),
          // 线上 Option<String> 序列化成 null，不是缺键 —— 桩照抄，前端的「null 折成缺键」才被真测到
          title: t?.title ?? null,
          description: t?.description ?? null,
          inputSchema: t?.inputSchema ?? { type: 'object', properties: {} },
        }))
        return Promise.resolve({ tools, notice: preset.notice ?? null })
      }
      case 'mcp_call': {
        const tool = String(args?.tool ?? '')
        const preset = (window.__STUB_MCP_CALL__ ?? {})[tool] ?? null
        // 字符串 'reject' = RPC 层失败（进程起不来 / 超时），与 isError 那条「工具跑了但失败」分开
        if (preset === 'reject') {
          return Promise.reject(new Error(`调用「${tool}」失败：stub 按配置拒绝`))
        }
        const result = {
          text: String(preset?.text ?? `桩返回：${tool} 跑完了`),
          isError: preset?.isError === true,
          truncated: preset?.truncated === true,
          notice: preset?.notice ?? null,
        }
        if (window.__STUB_MCP_CALL_HANG__ === true) {
          return new Promise((resolve) => {
            window.__STUB_MCP_RELEASE__ = () => resolve(result)
          })
        }
        return Promise.resolve(result)
      }
      case 'mcp_confirm': {
        const id = String(args?.serverId ?? '')
        mcpConfirmed.add(id)
        // Rust 是 `Result<(), String>` —— `()` 序列化成 null，桩要回同一个形状
        return Promise.resolve(null)
      }
      // 织布机运行时（β1/r47）：`__STUB_LOOM_STATE__` 给安装状态；默认 null = 还没装
      case 'loom_runtime_state':
        return Promise.resolve(window.__STUB_LOOM_STATE__ ?? null)
      // —— WebDAV 同步命令（形状与 Rust webdav.rs 的 8 条命令一一对应）——
      case 'webdav_probe': {
        const deny = davDeny(String(args?.user ?? ''), args?.password ?? null)
        if (deny) return Promise.reject(deny)
        return Promise.resolve({ status: davCfg().probeStatus ?? 207 })
      }
      case 'webdav_get': {
        const user = String(args?.user ?? '')
        const deny = davDeny(user, args?.password ?? null)
        if (deny) return Promise.reject(deny)
        if (davCfg().getFails) return Promise.reject(new Error('读网盘响应失败：stub 按配置拒绝'))
        const name = String(args?.name ?? '')
        const body = localStorage.getItem(DAV_FILE + name)
        // null = 网盘上还没有这个文件（404）。前端据此走"首次同步"，而不是当成错误
        if (body === null) return Promise.resolve(null)
        return Promise.resolve({ body, etag: localStorage.getItem(DAV_ETAG + name) })
      }
      case 'webdav_put': {
        const user = String(args?.user ?? '')
        const deny = davDeny(user, args?.password ?? null)
        if (deny) return Promise.reject(deny)
        if (davCfg().putFails) return Promise.reject(new Error('写网盘失败：stub 按配置拒绝'))
        return Promise.resolve(
          davPut(String(args?.name ?? ''), String(args?.body ?? ''), args?.ifMatch ?? null),
        )
      }
      case 'webdav_list': {
        const deny = davDeny(String(args?.user ?? ''), args?.password ?? null)
        if (deny) return Promise.reject(deny)
        const cfg = davCfg()
        if (cfg.listFails) {
          // 「下一次 list 失败」用一次就消掉：轮转失败只该记一条 warning，
          // 而"点刷新列表"仍然要能成 —— 否则这两条路径分不开。
          localStorage.setItem(
            'modulo.__stubdav.cfg',
            JSON.stringify({ ...cfg, listFails: Number(cfg.listFails) - 1 }),
          )
          return Promise.reject(new Error('网盘拒绝了这个操作（403）'))
        }
        return Promise.resolve(davNames())
      }
      case 'webdav_delete': {
        const deny = davDeny(String(args?.user ?? ''), args?.password ?? null)
        if (deny) return Promise.reject(deny)
        const name = String(args?.name ?? '')
        localStorage.removeItem(DAV_FILE + name)
        localStorage.removeItem(DAV_ETAG + name)
        return Promise.resolve(undefined)
      }
      // 凭据库：status 只回答"存过没有"，**口令永不回传渲染层**（Rust 侧同一条规矩）
      case 'sync_cred_status':
        return Promise.resolve(localStorage.getItem(DAV_CRED) !== null)
      case 'sync_cred_set':
        localStorage.setItem(
          DAV_CRED,
          JSON.stringify({ endpoint: String(args?.endpoint ?? ''), user: String(args?.user ?? ''), password: String(args?.password ?? '') }),
        )
        return Promise.resolve(undefined)
      case 'sync_cred_clear':
        localStorage.removeItem(DAV_CRED)
        return Promise.resolve(undefined)
      default:
        return Promise.resolve(null)
    }
  }
  const once = (event, handler) => listen(event, handler)
  window.__TAURI_INTERNALS__ = {
    // 注意：应用经 `@tauri-apps/api` 的包装调用的是**这里的 invoke** ——
    // 早期版本我在这里塞了个不带广播的副本，结果 float_card 记了调用却没人收到事件
    // （卡片不从工作台消失）。所有桩行为都必须走上面那一个 invoke。
    invoke,
    transformCallback,
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
    plugins: { path: { sep: String.fromCharCode(92), delimiter: ';' }, event: { TauriEvent: { WINDOW_RESIZED: 'tauri://resize' } } },
    convertFileSrc: (p) => p,
    os: { platform: () => 'windows' },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: unlisten }
  window.__TAURI_INTERNALS__.listen = listen
  window.__TAURI_INTERNALS__.once = once
  // 供测试断言：测试发起的"关浮窗"（模拟 Rust 侧广播）
  window.__STUB_UNFLOAT__ = (id) => invoke('unfloat_card', { cardId: id })
  // —— 供网盘同步的用例直接摆弄"远端"（绕开前端，才能断言前端真的读的是盘而不是内存）——
  /** 模拟**另一台设备**直接往网盘写一份：无条件写 + ETag 前进，于是本机那次条件写该撞 412 */
  window.__STUB_DAV_WRITE__ = (name, body) => davPut(String(name), String(body ?? ''), null)
  window.__STUB_DAV_ETAG__ = (name) => localStorage.getItem(DAV_ETAG + String(name))
  window.__STUB_DAV_NAMES__ = davNames
  window.__STUB_DAV_CFG__ = (patch) =>
    localStorage.setItem('modulo.__stubdav.cfg', JSON.stringify({ ...davCfg(), ...patch }))
  /** 凭据库里存的那条原文（只有测试用它来证明"口令确实进过这条通道"，界面从不读它） */
  window.__STUB_DAV_CRED__ = davCred
  /** AI 探测结果的开合：true = `GET /models` 通（`ready:true`），false = 连不上 */
  window.__STUB_AI_READY__ = false
  /** AI 对话的回复正文与节奏成对出现：默认两帧推完；HANG = 只推半句、等 cancel */
  window.__STUB_AI_REPLY__ = '桩回复：收到。'
  /** 回复序列（可选，v1.2）：按 ai_chat 调用次数依次取；不设就用上面那一句 */
  window.__STUB_AI_REPLIES__ = null
  /** 本页 ai_chat 已调用次数（序列取值的游标；测试可读） */
  window.__STUB_AI_CALL_N__ = 0
  window.__STUB_AI_HANG__ = false
  /** HANG 流的放行句柄（C10 队列用例）：调用后推 done 并把 HANG 关掉 */
  window.__STUB_AI_FINISH_HANG__ = null
  /** HANG 流的失败句柄（C10）：推 error + done{reason:error}，让队列必须暂停 */
  window.__STUB_AI_FAIL_HANG__ = null
  /** 每个新会话的 id 后缀：同一毫秒两次 ai_chat 也不能撞 convId */
  window.__STUB_CONV_SEQ__ = 0
  /** 先同步推完流事件，再挂住 ai_chat 响应；用例调 `__STUB_AI_CHAT_RESOLVE__` 放行 */
  window.__STUB_AI_DONE_BEFORE_RESOLVE__ = false
  window.__STUB_AI_CHAT_RESOLVE__ = null
  /**
   * 工具执行闭环（F4c-1）：`[{ id, name, args? }]`。
   *
   * 与 `__STUB_AI_TOOLS__` 的差别是**这一份不发 `toolEnd`** —— 那正是真实的形状：
   * 已提供的工具，Rust 只发 `toolStart`，`ToolEnd` 要前端真跑完补。第 1 次 `ai_chat`
   * 走这条（以 `done{reason:'tool'}` 收尾），第 2 次走普通回复。
   */
  window.__STUB_AI_TOOL_LOOP__ = null
  /** 发完 toolStart 后挂住，供“工具执行前停止”用例点击停止 */
  window.__STUB_AI_TOOL_LOOP_HANG__ = false
  /** 多轮版：第 n 条 = 第 n 次 `ai_chat` 推的工具循环（轮次上限用例） */
  window.__STUB_AI_TOOL_LOOP_ROUNDS__ = null
  /** 最近一次 `ai_chat` 收到的 `round`（断言"续跑用的是第 2 轮"用） */
  window.__STUB_AI_LAST_ROUND__ = null
  /** 最近一次 `ai_chat` 收到的工具清单名字（断言"前端真的把 tools 传下去了"用） */
  window.__STUB_AI_LAST_TOOLS__ = null
  /** 每一次 `ai_chat` 收到的 messages 角色序列（断言工具结果真的以消息回灌了） */
  window.__STUB_AI_LAST_ROLES__ = null
  /** 最近一次 `ai_chat` 收到的完整 messages（断言回灌正文用 —— 小条渲染的是固定标签） */
  window.__STUB_AI_LAST_MSGS__ = null
  window.__STUB_AI_LAST_MSGS_RAW__ = null
  /** 一次性摘要的返回正文（三期）：它与对话回复分开，测试才能区分"走的是哪条命令" */
  window.__STUB_AI_SUMMARY__ = '桩摘要：这三句是要点。'
  window.__STUB_AI_SUMMARY_HANG__ = false
  window.__STUB_AI_SUMMARY_RELEASE__ = null
  /** 历史原文（测试预置 / 复核"真的写进去了"都走它，绕开界面） */
  window.__STUB_AI_HISTORY__ = aiHist
  /**
   * MCP 工具清单（J1 执行半）：`{ [serverId]: { tools: [{ name, title?, description?, inputSchema? }], notice? } }`。
   * 不预置 = 该服务连上了但没有工具（空清单），不是报错 —— 与 Rust 侧同形。
   */
  window.__STUB_MCP_TOOLS__ = {}
  /** MCP 调用的返回：`{ [工具名]: { text, isError?, truncated?, notice? } }`；给字符串 'reject' = RPC 层失败 */
  window.__STUB_MCP_CALL__ = {}
  /** 让 MCP 调用停在途；用例点停止后调 `__STUB_MCP_RELEASE__` 放行结果 */
  window.__STUB_MCP_CALL_HANG__ = false
  window.__STUB_MCP_RELEASE__ = null
  /** 只让某一个服务的 list_tools 失败（填 serverId）：用来测「单个服务挂了不拖垮整批」 */
  window.__STUB_MCP_LIST_FAIL__ = null
  /** 本页已确认的 server id（测试据此断言"真的记了确认"，**刷新即清**） */
  window.__STUB_MCP_CONFIRMED__ = () => [...mcpConfirmed]
  /** 织布机运行时状态（r47）：`{ current, root, versions }`；默认 null = 还没装运行时 */
  window.__STUB_LOOM_STATE__ = null
})()
