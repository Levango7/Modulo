/**
 * F-25：主窗 → 浮窗的「定位到某一行」消息（跨窗事件 `modulo:float-locate`）。
 *
 * 浮窗是独立 WebView，主窗的 `document.querySelector` 碰不到它的 DOM；所以定位
 * 只能经 Tauri 事件广播。这里只放**纯判定**：消息形状 → 要查哪个行锚点属性。
 * 真正的 `CSS.escape` / `querySelector` 留在浮窗入口（需要 DOM）。
 */
export interface FloatLocate {
  /** 目标卡（浮窗按 card id 认领；别的浮窗直接忽略） */
  cardId: string
  /** 行级目标的类型（目前只有待办 / 记账两种行） */
  kind: 'todo' | 'ledger'
  /** 行 id（账本里的真实 id，不是序号） */
  id: string
}

export type FloatLocateAttr = 'data-todo-id' | 'data-ledger-id'

/** 事件载荷清洗：坏形状 / 空串 / 未知 kind ⇒ null（浮窗不猜） */
export function floatLocateAttr(payload: unknown): FloatLocateAttr | null {
  if (!payload || typeof payload !== 'object') return null
  const p = payload as Partial<FloatLocate>
  if (typeof p.cardId !== 'string' || !p.cardId) return null
  if (typeof p.id !== 'string' || !p.id) return null
  if (p.kind === 'todo') return 'data-todo-id'
  if (p.kind === 'ledger') return 'data-ledger-id'
  return null
}
