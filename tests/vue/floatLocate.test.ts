import { describe, expect, it } from 'vitest'
import { floatLocateAttr } from '../../src/float/locate'

/**
 * F-25：主窗 → 浮窗的定位消息只做**形状清洗**。
 *
 * 这条判据守两件事：① 浮窗不会拿坏载荷去 querySelector（空串 / 未知 kind 直接忽略）；
 * ② todo 与 ledger 各自映射到自己的行锚点，不互相串（串了就会在错误的列表里找）。
 */
describe('F-25 floatLocateAttr：跨窗定位载荷清洗', () => {
  it('todo / ledger 各自映射到自己的行锚点', () => {
    expect(floatLocateAttr({ cardId: 'todo', kind: 'todo', id: 't1' })).toBe('data-todo-id')
    expect(floatLocateAttr({ cardId: 'ledger', kind: 'ledger', id: 'e1' })).toBe('data-ledger-id')
  })

  it('坏形状 / 空串 / 未知 kind 一律 null（浮窗不猜）', () => {
    expect(floatLocateAttr(null)).toBeNull()
    expect(floatLocateAttr('todo')).toBeNull()
    expect(floatLocateAttr({})).toBeNull()
    expect(floatLocateAttr({ cardId: '', kind: 'todo', id: 't1' })).toBeNull()
    expect(floatLocateAttr({ cardId: 'todo', kind: 'todo', id: '' })).toBeNull()
    expect(floatLocateAttr({ cardId: 'todo', kind: 'sticky', id: 's1' })).toBeNull()
    expect(floatLocateAttr({ cardId: 'todo', kind: 'todo', id: 42 })).toBeNull()
  })
})
