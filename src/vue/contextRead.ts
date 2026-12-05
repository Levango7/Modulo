/**
 * C11.4b：只读上下文读取器。
 *
 * 从 ChatDock 的 `readContext` / `searchMine` 原样搬出，依赖由 App 注入（store / cardData /
 * knowledge / skills）。主对话的 `context.read` 与只读旁路的同名工具共用这一份 ——
 * **只取不写**，不碰 toolRunner / 审批 / 任务账本。
 */
import {
  type CardChoice,
} from './aiChat'
import {
  ACTION_QUERY_MAX,
  ACTION_QUERY_WORDS_MAX,
  ACTION_READ_FULL_MAX,
  ACTION_READ_MAX,
  ACTION_READ_MULTI_MAX,
  ACTION_SEARCH_MAX,
  ACTION_SEARCH_RADIUS,
} from './aiActions'
import { docExcerpt, type KnowledgeDoc } from './knowledge'
import { skillExcerpt, type Skill } from './skills'

export interface ContextReadArgs {
  moduleId?: string
  instanceId?: string
  moduleIds?: string[]
  full?: boolean
  query?: string
  docId?: string
  skillId?: string
}

export interface ContextReadDeps {
  cards(): CardChoice[]
  docs(): readonly KnowledgeDoc[]
  skills(): readonly Skill[]
  excerptOf(c: CardChoice): string
  fullOf(c: CardChoice): string
  titleOf(id: string): string | undefined
}

export interface ContextReaderApi {
  /** 读类工具/动作的唯一执行体；找不到目标抛错（由调用方折成失败） */
  read(a: ContextReadArgs): string
  /** 按内容找卡片 / 资料 / 技能（多词 AND） */
  search(query: string): string[]
}

export type ContextReadValidation =
  | { ok: true; args: ContextReadArgs }
  | { ok: false; error: string }

const READ_KEYS = new Set([
  'moduleId',
  'instanceId',
  'moduleIds',
  'full',
  'query',
  'docId',
  'skillId',
])

/**
 * 只读工具参数的**最小闸门**（C11.4b）：主对话由 `actionFromToolCall` 校验，
 * 只读旁路不走动作层，所以在这里补一份同口径的互斥 / 上限校验，挡住无界读取。
 */
export function validateContextReadArgs(raw: unknown): ContextReadValidation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '参数不是对象' }
  }
  const o = raw as Record<string, unknown>
  const unknown = Object.keys(o).find((k) => !READ_KEYS.has(k))
  if (unknown) return { ok: false, error: `不认识的参数：${unknown}` }
  const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  if (o.full !== undefined && typeof o.full !== 'boolean') {
    return { ok: false, error: 'full 只能是布尔值' }
  }
  const moduleId = text(o.moduleId)
  const instanceId = text(o.instanceId)
  const docId = text(o.docId)
  const skillId = text(o.skillId)
  let moduleIds: string[] | undefined
  if (o.moduleIds !== undefined) {
    if (!Array.isArray(o.moduleIds)) return { ok: false, error: 'moduleIds 必须是数组' }
    moduleIds = o.moduleIds.map(text).filter(Boolean)
    if (!moduleIds.length) return { ok: false, error: 'moduleIds 不能为空' }
    if (moduleIds.length > ACTION_READ_MULTI_MAX) {
      return { ok: false, error: `一次最多读 ${ACTION_READ_MULTI_MAX} 张卡` }
    }
    if (new Set(moduleIds).size !== moduleIds.length) {
      return { ok: false, error: 'moduleIds 不能重复' }
    }
    if (moduleId || instanceId) return { ok: false, error: 'moduleIds 与 moduleId / instanceId 只能给一个' }
  }
  if (docId && skillId) return { ok: false, error: 'docId 与 skillId 只能给一个' }
  if ((docId || skillId) && (moduleId || instanceId || moduleIds || o.query !== undefined)) {
    return { ok: false, error: 'docId / skillId 与读卡 / 搜索只能给一个' }
  }
  if (o.query !== undefined) {
    if (typeof o.query !== 'string') return { ok: false, error: 'query 必须是文字' }
    if (moduleId || instanceId || moduleIds) return { ok: false, error: 'query 与读卡只能给一个' }
    if (o.full === true) return { ok: false, error: 'query 与 full 只能给一个' }
    const q = o.query.trim()
    if (!q) return { ok: false, error: 'query 不能为空' }
    if (q.length > ACTION_QUERY_MAX) return { ok: false, error: `query 最多 ${ACTION_QUERY_MAX} 字` }
    const words = q.split(/\s+/).filter(Boolean)
    if (words.length > ACTION_QUERY_WORDS_MAX) {
      return { ok: false, error: `query 最多 ${ACTION_QUERY_WORDS_MAX} 个词` }
    }
    return { ok: true, args: { query: words.join(' ') } }
  }
  const full = o.full === true
  if (full && !moduleId && !instanceId && !moduleIds && !docId && !skillId) {
    return { ok: false, error: 'full 必须配读卡 / 资料 / 技能' }
  }
  return {
    ok: true,
    args: {
      ...(moduleId ? { moduleId } : {}),
      ...(instanceId ? { instanceId } : {}),
      ...(moduleIds ? { moduleIds } : {}),
      ...(docId ? { docId } : {}),
      ...(skillId ? { skillId } : {}),
      ...(full ? { full: true as const } : {}),
    },
  }
}

/** 找卡片段：关键词前后各留半径，超出两端画省略号 */
function snippetAround(text: string, at: number, len: number): string {
  const from = Math.max(0, at - ACTION_SEARCH_RADIUS)
  const to = Math.min(text.length, at + len + ACTION_SEARCH_RADIUS)
  return `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`
}

interface Searchable {
  label: string
  source: string
  text: string
}

export function createContextReader(deps: ContextReadDeps): ContextReaderApi {
  function search(query: string): string[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const cards = deps.cards()
    const all: Searchable[] = [
      ...deps.docs().map((d) => ({ label: d.name, source: '资料', text: d.text })),
      ...deps.skills().map((s) => ({ label: s.name, source: '技能', text: s.text })),
      ...cards.map((c) => ({ label: c.label, source: '', text: deps.fullOf(c) })),
    ]
    const hits: string[] = []
    for (const it of all) {
      const hay = it.text.toLowerCase()
      const name = it.label.toLowerCase()
      if (!words.every((w) => hay.includes(w) || name.includes(w))) continue
      let at = -1
      let len = 0
      for (const w of words) {
        const i = hay.indexOf(w)
        if (i >= 0 && (at < 0 || i < at)) {
          at = i
          len = w.length
        }
      }
      const snippet = at >= 0 ? snippetAround(it.text, at, len) : '（名字对得上，里面没有可读正文）'
      hits.push(`${it.source ? `${it.source}「${it.label}」` : it.label}：「${snippet}」`)
    }
    const shown = hits.slice(0, ACTION_SEARCH_MAX)
    if (hits.length > shown.length) shown.push(`（另有 ${hits.length - shown.length} 条也提到了，没列出来）`)
    return shown
  }

  function read(a: ContextReadArgs): string {
    const cards = deps.cards()
    if (a.query) return search(a.query).join('\n') || `卡片、资料、技能里都没有写到「${a.query}」的`
    if (a.docId) {
      const d = deps.docs().find((x) => x.id === a.docId)
      if (!d) throw new Error(`版面上没有「${a.docId}」这份资料（可能刚被删了）`)
      const text = docExcerpt(d, a.full ? ACTION_READ_FULL_MAX : ACTION_READ_MAX).trim()
      return text || '这份资料里没有可读的文字内容'
    }
    if (a.skillId) {
      const s = deps.skills().find((x) => x.id === a.skillId)
      if (!s) throw new Error(`版面上没有「${a.skillId}」这条技能（可能刚被删了）`)
      const text = skillExcerpt(s).trim()
      if (!text) return '这条技能里没有可读的文字内容'
      return text.length > ACTION_READ_FULL_MAX ? `${text.slice(0, ACTION_READ_FULL_MAX)}…（全文共 ${text.length} 字）` : text
    }
    if (!a.moduleId && !a.instanceId && !a.moduleIds) {
      const lines: string[] = []
      if (cards.length) lines.push(`卡：${cards.map((c) => `${c.label}（id ${c.id}）`).join('、')}`)
      const docs = deps.docs()
      if (docs.length) lines.push(`资料：${docs.map((d) => `「${d.name}」（id ${d.id}）`).join('、')}`)
      const sk = deps.skills()
      if (sk.length) lines.push(`技能：${sk.map((x) => `「${x.name}」（id ${x.id}）`).join('、')}`)
      return lines.length ? lines.join('\n') : '版面上没有卡，也没有资料和技能'
    }
    const cap = a.full ? ACTION_READ_FULL_MAX : ACTION_READ_MAX
    const readOne = (c: CardChoice): string => {
      const text = (a.full ? deps.fullOf(c) : deps.excerptOf(c)).trim()
      if (!text) return `${c.label}：这张卡里没有可读的文字内容`
      return text.length > cap ? `${text.slice(0, cap)}…（全卡共 ${text.length} 字）` : text
    }
    if (a.moduleIds) {
      return a.moduleIds
        .map((id) => {
          const c = cards.find((x) => x.module === id)
          if (!c) throw new Error(`版面上没有「${deps.titleOf(id) ?? id}」这张卡`)
          return `${deps.titleOf(id) ?? id}：${readOne(c)}`
        })
        .join('\n')
    }
    const c = a.instanceId ? cards.find((x) => x.id === a.instanceId) : cards.find((x) => x.module === a.moduleId)
    if (!c) {
      throw new Error(
        `版面上没有「${deps.titleOf(a.moduleId ?? a.instanceId ?? '') ?? a.instanceId ?? a.moduleId}」这张卡`,
      )
    }
    return readOne(c)
  }

  return { read, search }
}
