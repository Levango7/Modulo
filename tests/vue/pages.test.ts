import { describe, expect, it } from 'vitest'
import {
  isCanvasPage,
  isPlaceholderPage,
  isRealPage,
  PAGE_LABEL,
  PLACEHOLDER_NOTE,
  REAL_PAGE_IDS,
  type PageId,
} from '../../src/vue/pages'

/**
 * 目的地三分类（视觉刀 2·二 → 刀 2b 知识库页迁出 → 刀 3 定时页迁出）。
 *
 * 这一页的产物有「知识库」「定时」两个真实页，但它们改的是**整张导航表的分类口径**：
 * 每个目的地必须恰好落在「画布页 / 真实页 / 占位页 / 设置面板」四选一里。
 * 落进两个集合 = 同一页被两套渲染分支抢；一个都没落 = App 舞台渲染出空白。
 * 两条都是「页面白了但没人报错」的那种坏，所以在这里钉死。
 */

/** 全局导航的全部目的地（九项一级 IA + 功能手风琴两项 + 设置面板） */
const ALL: readonly PageId[] = [
  'chat',
  'workbench',
  'tasks',
  'cron',
  'agent',
  'plugins',
  'docs',
  'minutes',
  'knowledge',
  'remote',
  'user',
  'notify',
  'settings',
]

describe('知识库与定时是真实页，不再是占位页', () => {
  it('知识库三分类各归其位：既不占画布，也不是占位页', () => {
    expect(isRealPage('knowledge')).toBe(true)
    expect(isCanvasPage('knowledge')).toBe(false)
    expect(isPlaceholderPage('knowledge')).toBe(false)
  })

  it('定时三分类各归其位：既不占画布，也不是占位页', () => {
    expect(isRealPage('cron')).toBe(true)
    expect(isCanvasPage('cron')).toBe(false)
    expect(isPlaceholderPage('cron')).toBe(false)
  })

  it('占位页集合：知识库 / 定时 / 任务迁走后剩七个', () => {
    const placeholders = ALL.filter((p) => isPlaceholderPage(p))
    expect(placeholders).toEqual([
      'agent',
      'plugins',
      'docs',
      'minutes',
      'remote',
      'user',
      'notify',
    ])
  })

  it('占位说明表里不再有知识库 / 定时 / 任务（留着就是自相矛盾：它们已经不是占位页）', () => {
    expect(PLACEHOLDER_NOTE.knowledge).toBeUndefined()
    expect(PLACEHOLDER_NOTE.cron).toBeUndefined()
    expect(PLACEHOLDER_NOTE.tasks).toBeUndefined()
  })

  it('任务也归真实页：既不占画布，也不是占位页（C3）', () => {
    expect(isRealPage('tasks')).toBe(true)
    expect(isCanvasPage('tasks')).toBe(false)
    expect(isPlaceholderPage('tasks')).toBe(false)
  })
})

describe('三分类互斥且覆盖全部可渲染目的地', () => {
  it('每个可渲染目的地恰好落进一个集合 —— 落进两个会抢渲染，一个不落会白屏', () => {
    // **分工**：这一条钉的是**分类层**（守卫判得对不对）。
    // 渲染层（每个真实页都有宿主组件）由 App.vue 的
    // `Record<RealPageId, Component>` 穷尽映射交给**类型检查**兜住 ——
    // 那里漏一个 id 就是编译错，不需要（也不能）在这里断言。
    for (const p of ALL.filter((x) => x !== 'settings')) {
      const kinds = [isCanvasPage(p), isRealPage(p), isPlaceholderPage(p)].filter(Boolean).length
      expect(kinds, `${p} 落进 ${kinds} 个集合`).toBe(1)
    }
  })

  it('真实页的 id 清单与类型守卫是同一份（reviewer I-2）', () => {
    // 清单（REAL_PAGE_IDS）与守卫（isRealPage）各写一份时，新增一个真实页只改一处
    // ⇒ 那一页落进「谁都不收」的黑洞：白屏且类型检查照样全绿。
    // 顺序也钉死：清单顺序 = REAL_PAGE_FLAGS 的声明顺序（知识库先、定时后）；
    // 不按 ALL 的顺序比 —— ALL 是导航表顺序，与清单顺序本来就不是一回事。
    expect([...REAL_PAGE_IDS]).toEqual(['knowledge', 'cron', 'tasks'])
    expect([...ALL.filter(isRealPage)].sort()).toEqual([...REAL_PAGE_IDS].sort())
  })

  it('画布页只有对话与工作台（它们写穿到既有 view，不另开宿主）', () => {
    expect(ALL.filter((p) => isCanvasPage(p))).toEqual(['chat', 'workbench'])
  })

  it('设置是第四类：三个集合都不收它（它开设置面板，不占导航目的地）', () => {
    // App.vue 的 onSelectPage 对 'settings' 直接开面板并 return —— 它永远不会成为 activePage，
    // 所以「不在任何页面集合里」是设计，不是漏网。
    expect(isPlaceholderPage('settings')).toBe(false)
    expect(isRealPage('settings')).toBe(false)
    expect(isCanvasPage('settings')).toBe(false)
  })
})

describe('文案表跟得上分类', () => {
  it('标签表覆盖全部目的地（侧栏与抽屉都靠它说话）', () => {
    expect(Object.keys(PAGE_LABEL).sort()).toEqual([...ALL].sort())
    for (const p of ALL) expect(PAGE_LABEL[p].trim(), `${p} 缺标签`).not.toBe('')
  })

  it('占位说明表恰好覆盖全部占位页 —— 多一条（知识库）与少一条都是骗自己', () => {
    const placeholders = ALL.filter((p) => isPlaceholderPage(p)).sort()
    expect(Object.keys(PLACEHOLDER_NOTE).sort()).toEqual(placeholders)
    for (const p of placeholders) {
      expect(PLACEHOLDER_NOTE[p]?.trim(), `${p} 缺口径说明`).not.toBe('')
    }
  })
})
