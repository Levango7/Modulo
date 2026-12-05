import { describe, expect, it } from 'vitest'
import { createContextReader } from '../../src/vue/contextRead'
import type { CardChoice } from '../../src/vue/aiChat'
import type { KnowledgeDoc } from '../../src/vue/knowledge'
import type { Skill } from '../../src/vue/skills'

const cards: CardChoice[] = [
  { id: 'todo', module: 'todo', title: '待办', label: '待办' },
  { id: 'todo:2', module: 'todo', title: '待办', label: '待办 2' },
]
const docs = [{ id: 'd1', name: '周报', text: '周五交周报', chars: 5, addedAt: 0, truncated: false }] as KnowledgeDoc[]
const skills = [{ id: 's1', name: '总结', text: '先列三点', chars: 4, addedAt: 0 }] as Skill[]

function reader() {
  return createContextReader({
    cards: () => cards,
    docs: () => docs,
    skills: () => skills,
    excerptOf: (c) => (c.id === 'todo' ? '交周报' : '体检'),
    fullOf: (c) => (c.id === 'todo' ? '交周报，全文' : '体检，全文'),
    titleOf: (id) => (id === 'todo' ? '待办' : undefined),
  })
}

describe('C11.4b contextRead：只读上下文读取器', () => {
  it('无参数：列出卡 / 资料 / 技能及各自 id', () => {
    const out = reader().read({})
    expect(out).toContain('卡：待办（id todo）、待办 2（id todo:2）')
    expect(out).toContain('资料：「周报」（id d1）')
    expect(out).toContain('技能：「总结」（id s1）')
  })

  it('按内容找：三类一起搜，多词 AND', () => {
    const search = reader().search('周报')
    expect(search.join('\n')).toContain('资料「周报」')
    expect(reader().search('周报 不存在')).toEqual([])
  })

  it('读卡：moduleId / instanceId / full 走同一读取面', () => {
    expect(reader().read({ moduleId: 'todo' })).toBe('交周报')
    expect(reader().read({ instanceId: 'todo:2' })).toBe('体检')
    expect(reader().read({ moduleId: 'todo', full: true })).toBe('交周报，全文')
  })

  it('读资料 / 技能：id 找不到抛错，找到走摘录', () => {
    const r = reader()
    expect(r.read({ docId: 'd1' })).toBe('周五交周报')
    expect(r.read({ skillId: 's1' })).toBe('先列三点')
    expect(() => r.read({ docId: 'nope' })).toThrow('没有「nope」这份资料')
    expect(() => r.read({ skillId: 'nope' })).toThrow('没有「nope」这条技能')
  })

  it('按 moduleIds 读一组；未知卡抛错', () => {
    expect(reader().read({ moduleIds: ['todo'] })).toBe('待办：交周报')
    expect(() => reader().read({ moduleIds: ['nope'] })).toThrow('这张卡')
  })

  it('无 query 命中时回一句人话（不是空串）', () => {
    expect(reader().read({ query: '完全不存在的词' })).toContain('都没有写到')
  })
})
