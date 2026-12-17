/**
 * 「资料」的**纯函数层**（改天换地 PR-F1 知识库第一格）。
 *
 * 这里放的是「不开浏览器也能断言」的那些：入库清洗、上限与截断、摘录、引用候选。
 * 组件那半（文件选择框、栏里的清单、两步删除）留给 E2E。
 *
 * 三条纪律，与前两条线逐字同源：
 * 1. **盘上的 JSON 不可信**：可能是手改的、旧版的、写坏的 —— 逐条清洗，坏条目丢弃
 *    （一条坏的不能让另外三份资料一起消失，同 `aiSettings.parseAiDoc`）。
 * 2. **截断一定明说**：单份上限 20000 字，超了按字符裁并把 `truncated` 记在资料上，
 *    清单里要写出来（同 E3 附件那条：静默截断会让模型以为资料就到这儿）。
 * 3. **喂给模型的是摘录不是全文**：每份进上下文取前 1200 字，且整块仍受
 *    `contextBlock` 的 2000 字总预算约束 —— 两道闸门都在，别只留一道。
 * 4. **闸门要提到读进内存之前**：体积、份数、单次选择的数量都在**读之前**判 ——
 *    读完再拒收，内存已经吃穿了（用户看到的是应用无响应，不是「最多 12 份」）。
 */

import type { CardChoice } from './aiChat'

/**
 * 按**码点**取前 `max` 个（返回切片与是否截断）。
 *
 * 为什么不复用 `aiChat.ts` 的 `cut`：那个按 UTF-16 单元切、只服务卡片摘录的展示；
 * 这里要报「这份资料共 N 字」，被切在 emoji 中间会让数字对不上。两处需求不同，
 * 各自一行、各自有测试 —— 也比让两个模块互相 import 成环强。
 *
 * 为什么不再 `Array.from(s)` 再 slice：一次导入的文件有 2MB 量级，摊成码点数组
 * 就是几十 MB 的临时对象（还要再来一份 slice 的副本），峰值内存翻几倍。
 * 这里按 `codePointAt` 走一遍、只留切点 —— 结果口径不变，临时分配没了。
 */
function cutPoints(s: string, max: number): { text: string; truncated: boolean } {
  let count = 0
  let end = 0
  while (count < max && end < s.length) {
    const cp = s.codePointAt(end)!
    end += cp > 0xffff ? 2 : 1
    count++
  }
  return { text: s.slice(0, end), truncated: end < s.length }
}

/** 按码点计数（与 `cutPoints` 同一个口径）：「这份资料共 N 字」报的就是它 */
export function countPoints(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; ) {
    const cp = s.codePointAt(i)!
    i += cp > 0xffff ? 2 : 1
    n++
  }
  return n
}

/**
 * 替换字符（U+FFFD）的占比：`File.text()` 固定按 UTF-8 解码，遇到非法字节
 * **不抛错**，只把每个坏字节换成 U+FFFD —— 中文 Windows 上一份 GBK 的 txt 会被
 * 静默入库，喂给模型的是一屏「�」，而界面全程显示「这是你的文件内容」。
 * 占比超过阈值就按「不是 UTF-8 文本」拒收，并把文件名与原因回给用户。
 */
export function replacementRatio(text: string): number {
  let bad = 0
  let total = 0
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!
    if (cp === 0xfffd) bad++
    total++
    i += cp > 0xffff ? 2 : 1
  }
  return total > 0 ? bad / total : 0
}

/**
 * 存储文档名（与卡片数据、AI 配置、会话历史各占一格，互不覆盖）。
 * **必须登记进 `fileStorage.ts` 的 `DATA_KEYS`** —— 那张表是桌面 `get` 的唯一来源
 * （启动 hydrate 成内存镜像），漏登记的症状不是报错，而是"写得下去、重启读不到"。
 */
export const KNOWLEDGE_DOC_KEY = 'modulo.knowledge.v1'
/** 最多几份资料：再多就不是"带材料"，是拿资料库灌提示词 */
export const KNOWLEDGE_MAX_DOCS = 12
/** 单份资料的字符上限（超了截断并记账） */
export const KNOWLEDGE_CHARS_MAX = 20_000
/** 单份资料**进对话**时的摘录上限；整块总预算仍是 `contextBlock` 的 2000 字 */
export const KNOWLEDGE_EXCERPT_MAX = 1200
/**
 * 单个文件的体积上限：再大的文件读进内存只为留下前 20000 字，不值当。
 * 组件在 `File.text()` **之前**用它拦一道（读之前拦，才真的省下那次内存）。
 */
export const KNOWLEDGE_FILE_MAX_BYTES = 2_000_000
/**
 * 一次选择里最多处理几个文件。
 *
 * 为什么有这条：文件对话框能一次框选一整个目录（几百个日志），每个都可能 2MB。
 * 份数闸门若在**读完之后**才判，峰值内存就是「全部读进来」那一份 —— 读完再拒收
 * 已经晚了（内存吃穿，用户看到的是应用无响应）。所以：**读之前**先筛。
 */
export const KNOWLEDGE_PICK_MAX_FILES = 20
/** 文件名长度上限（码点）：盘上的名字也按这条裁，超长串不进 DOM */
export const KNOWLEDGE_NAME_MAX = 200
/**
 * 非 UTF-8 解码的判据（U+FFFD 占比）。
 *
 * 0.5%：正常 UTF-8 文本里几乎不会出现替换字符（真出现了也是文件自带的 U+FFFD，
 * 占比极低）；而 GBK / Shift-JIS / UTF-16 误读的中文 txt 几乎全是替换字符。
 */
export const KNOWLEDGE_FFMD_RATIO_MAX = 0.005

export interface KnowledgeDoc {
  id: string
  name: string
  text: string
  /** 实际存下的字符数（截断后） */
  chars: number
  /** 导入时写进去的时间戳（秒） */
  addedAt: number
  /** 原文件比上限长，只留了前面一段 */
  truncated: boolean
}

const isStr = (v: unknown): v is string => typeof v === 'string'

/**
 * 盘上的文档 → 资料清单。**不可信输入**：逐条清洗，坏条目丢弃而不是整份报废。
 * 判据只有四条：id 是非空字符串且不重复、name 是非空字符串、text 是字符串、chars 是有限数。
 */
export function parseKnowledge(raw: string | null): KnowledgeDoc[] {
  if (!raw) return []
  let o: unknown = null
  try {
    o = JSON.parse(raw)
  } catch {
    return []
  }
  const list = (o as { docs?: unknown } | null)?.docs
  if (!Array.isArray(list)) return []
  const out: KnowledgeDoc[] = []
  const seen = new Set<string>()
  for (const it of list) {
    const d = it as Partial<KnowledgeDoc> | null
    if (!d || typeof d !== 'object') continue
    if (!isStr(d.id) || !d.id || seen.has(d.id)) continue
    if (!isStr(d.name) || !d.name.trim()) continue
    if (!isStr(d.text)) continue
    seen.add(d.id)
    // 盘上的正文不可信：与入库那条**共用同一条上限**（读进来的和写出去的一个口径）
    const name = cutPoints(d.name.trim(), KNOWLEDGE_NAME_MAX)
    const body = cutPoints(d.text, KNOWLEDGE_CHARS_MAX)
    out.push({
      id: d.id,
      name: name.text,
      text: body.text,
      // 字数一律按落库正文**重算**：盘上那个 chars 可以是任意数（手改过），
      // 报「这份资料共 N 字」要用真的那份数
      chars: countPoints(body.text),
      addedAt: typeof d.addedAt === 'number' && Number.isFinite(d.addedAt) ? d.addedAt : 0,
      // 盘上记着截断过，或者这次解析时截了 —— 两种都算截断，清单里都要写出来
      truncated: d.truncated === true || body.truncated,
    })
    if (out.length >= KNOWLEDGE_MAX_DOCS) break
  }
  return out
}

export function serializeKnowledge(docs: readonly KnowledgeDoc[]): string {
  return JSON.stringify({ schemaVersion: 1, docs: docs.slice(0, KNOWLEDGE_MAX_DOCS) })
}

/** 新资料的 id：时间戳 + 序号，够短也够不撞（同一次导入里 idx 递增） */
export function newDocId(nowMs: number, idx: number, taken: readonly string[] = []): string {
  const base = `k${nowMs.toString(36)}${idx}`
  let id = base
  let n = 0
  while (taken.includes(id)) id = `${base}-${++n}`
  return id
}

export interface PickedDoc {
  name: string
  text: string
}

/** 一次选择里的文件（只要名字与体积：这道闸门在**读进内存之前**跑，纯函数层不碰 DOM） */
export interface PickedFileMeta {
  name: string
  size: number
}

/** 读之前那道闸门的结论 */
export interface PickScreen {
  /** 可以读进内存的文件下标（按选择顺序，对应调用方的原数组） */
  readIdx: number[]
  /** 逐条拒收理由 */
  rejected: string[]
}

/** 同名的拒收理由（入库闸门与读之前那道闸门共用一份文案） */
export function dupReason(name: string): string {
  return `「${name}」已经在资料里了`
}

/** 体积超限的拒收理由（2_000_000 字节 = 2.0MB，文案与数字对齐） */
export function tooBigReason(name: string): string {
  return `「${name}」超过 ${(KNOWLEDGE_FILE_MAX_BYTES / 1_000_000).toFixed(1)}MB，先别入库`
}

/**
 * 读进内存**之前**的那道闸门：体积、份数预算、一次选中的份数上限、同名。
 *
 * 为什么要有这一层：`addDocs` 的份数闸门是「读完才判」—— 一次框选 200 个日志
 * 会先把 400MB 文本读进内存，再被份数闸门拒掉；那时内存已经吃穿，用户看到的是
 * 应用无响应，而不是「最多 12 份」。这里把闸门提到**读之前**。
 *
 * 返回可以读的下标（而不是文件本身）：DOM 侧的 `File` 留在组件里，纯函数层只碰
 * 名字与体积 —— 这样这道闸门可以不开浏览器就断言。
 */
export function screenPickedFiles(
  existing: readonly KnowledgeDoc[],
  files: readonly PickedFileMeta[],
): PickScreen {
  const readIdx: number[] = []
  const rejected: string[] = []
  const names = new Set(existing.map((d) => d.name))
  const picked = new Set<string>()
  const budget = Math.max(0, KNOWLEDGE_MAX_DOCS - existing.length)
  const considered = Math.min(files.length, KNOWLEDGE_PICK_MAX_FILES)
  if (files.length > considered) {
    rejected.push(`一次选了 ${files.length} 个文件，只处理前 ${considered} 个`)
  }
  if (budget === 0) {
    rejected.push(`资料最多 ${KNOWLEDGE_MAX_DOCS} 份，先删一份再导入`)
    return { readIdx, rejected }
  }
  for (let i = 0; i < considered; i++) {
    const f = files[i]
    const name = f.name.trim()
    if (!name) {
      rejected.push('有一份没有文件名，先没入库')
      continue
    }
    if (names.has(name)) {
      rejected.push(dupReason(name))
      continue
    }
    if (picked.has(name)) {
      rejected.push(`「${name}」和这次选里的另一份重名`)
      continue
    }
    if (f.size > KNOWLEDGE_FILE_MAX_BYTES) {
      rejected.push(tooBigReason(name))
      continue
    }
    if (readIdx.length >= budget) {
      // 预算用完了：剩下这些**同样进不来**，逐条报只会把理由刷屏 ——
      // 归成一条，说清还有几份没入库（读者要的是「还差多少」，不是逐个点名）
      rejected.push(`最多 ${KNOWLEDGE_MAX_DOCS} 份资料，另有 ${considered - i} 份先没入库`)
      break
    }
    picked.add(name)
    readIdx.push(i)
  }
  return { readIdx, rejected }
}

/**
 * 把选中的文件并进资料清单。守住三条：同名不重复、份数不超、单份截断明说。
 *
 * 拒收理由**逐条**回给用户（`rejected`）—— 一次选五个文件，用户要知道哪个没进、为什么
 * （与 E3 `addFiles` 同一条）。
 */
export function addDocs(
  docs: readonly KnowledgeDoc[],
  picked: readonly PickedDoc[],
  nowMs: number,
): { docs: KnowledgeDoc[]; rejected: string[] } {
  const out = docs.slice()
  const rejected: string[] = []
  for (const [i, p] of picked.entries()) {
    const name = p.name.trim()
    if (!name) {
      rejected.push('有一份没有文件名，先没入库')
      continue
    }
    if (out.some((d) => d.name === name)) {
      rejected.push(`「${name}」已经在资料里了`)
      continue
    }
    if (out.length >= KNOWLEDGE_MAX_DOCS) {
      rejected.push(`最多 ${KNOWLEDGE_MAX_DOCS} 份资料，「${name}」先没入库`)
      continue
    }
    // CRLF → LF：Windows 上选的 txt 全是 CRLF，不统一的话同一份资料两种系统下字数不同
    const body = p.text.replace(/\r\n/g, '\n')
    if (!body.trim()) {
      rejected.push(`「${name}」是空的，没有可入库的内容`)
      continue
    }
    if (body.includes('\u0000')) {
      rejected.push(`「${name}」不像文本文件（读到了二进制内容）`)
      continue
    }
    // 非 UTF-8 的文本（GBK / Shift-JIS / UTF-16 误读）：解码器不抛错，只留一屏 U+FFFD。
    // 静默入库 = 喂给模型一屏「�」而界面说「这是你的文件内容」⇒ 当场拒收并说清
    if (replacementRatio(body) > KNOWLEDGE_FFMD_RATIO_MAX) {
      rejected.push(`「${name}」不是 UTF-8 文本（可能是 GBK 等编码），先别入库`)
      continue
    }
    // 按码点算（与 docExcerpt / E3 附件同一个口径）：中文与 emoji 的字数才不会各算一套
    const { text, truncated } = cutPoints(body, KNOWLEDGE_CHARS_MAX)
    out.push({
      id: newDocId(nowMs, i, out.map((d) => d.id)),
      name,
      text,
      chars: countPoints(text),
      addedAt: Math.floor(nowMs / 1000),
      truncated,
    })
  }
  return { docs: out, rejected }
}

export function removeDoc(docs: readonly KnowledgeDoc[], id: string): KnowledgeDoc[] {
  return docs.filter((d) => d.id !== id)
}

/**
 * F-26：用户改一份已有资料的正文（任务页「改这一条」走这里）。
 *
 * 闸门与 `addDocs` 同一套：CRLF 归一、空 / 二进制 / 非 UTF-8 拒收；超长按码点截断并
 * 标 `truncated`（与新增时的口径一致）。名字、id、导入时间原样保留 —— 只改正文。
 */
export function editDocText(
  docs: readonly KnowledgeDoc[],
  id: string,
  text: string,
): { docs: KnowledgeDoc[]; rejected: string[] } {
  const out = docs.slice()
  const idx = out.findIndex((d) => d.id === id)
  if (idx < 0) return { docs: out, rejected: ['这份资料已经不在了（可能刚被删）'] }
  const body = text.replace(/\r\n/g, '\n')
  if (!body.trim()) return { docs: out, rejected: ['正文是空的，没有可保存的内容'] }
  if (body.includes('\u0000')) return { docs: out, rejected: ['不像文本（读到了二进制内容）'] }
  if (replacementRatio(body) > KNOWLEDGE_FFMD_RATIO_MAX) {
    return { docs: out, rejected: ['不是 UTF-8 文本（可能是 GBK 等编码）'] }
  }
  const { text: cut, truncated } = cutPoints(body, KNOWLEDGE_CHARS_MAX)
  out[idx] = { ...out[idx]!, text: cut, chars: countPoints(cut), truncated }
  return { docs: out, rejected: [] }
}

/**
 * 一份资料**进对话**时的摘录：前 1200 字；被截了就在末尾说明还剩多少 ——
 * 模型据此知道"这不是全部"，用户也看得见自己引用进去的是哪一段。
 */
export function docExcerpt(doc: KnowledgeDoc, max: number = KNOWLEDGE_EXCERPT_MAX): string {
  const text = doc.text.trim()
  if (!text) return ''
  // 截没截，判据与"怎么截"必须同一个口径（都按码点）—— 否则 1200 个 emoji 会被
  // 判成超限（UTF-16 长度 2400），于是整段留下却挂一句"摘录到此"
  const { text: head, truncated } = cutPoints(text, max)
  if (!truncated) return text
  return `${head}\n…（摘录到此，这份资料共 ${doc.chars} 字）`
}

/**
 * 坞里用的摘录入口：资料走 `docExcerpt`，其余原样交给卡片摘录（由调用方注入）。
 *
 * 为什么单独一层而不是把 `knowledge` 塞进 `aiChat.excerptFor` 的 switch：那样
 * `aiChat.ts` 就要 import 这个模块（或反过来），两边成环；这层薄壳既保住了
 * 「判定在纯函数里」，也让卡片那条路一个字符都不用改。
 */
export function excerptWithDocs(
  docs: readonly KnowledgeDoc[],
  cardExcerpt: (c: CardChoice) => string,
): (c: CardChoice) => string {
  return (c) => {
    if (c.module !== 'knowledge') return cardExcerpt(c)
    const d = docs.find((x) => x.id === c.id)
    // 资料被删了但 chip 还挂着：不替它编内容，如实回空
    // （与「这张卡没有可引用的文字内容」同一条口径：界面负责说清，模型侧不编）
    return d ? docExcerpt(d) : ''
  }
}

/**
 * 资料 → `@` 候选。与卡片候选同一形状（`CardChoice`），所以坞里的候选列表、
 * chip、删除路径一行都不用改 —— 差别只在 `module='knowledge'` 与摘录来源。
 */
export function docChoices(docs: readonly KnowledgeDoc[]): CardChoice[] {
  return docs.map((d) => ({ id: d.id, module: 'knowledge', title: d.name, label: d.name }))
}
