/**
 * 「脱离浮窗」的前端 API（2026-10-13 第一批）。
 *
 * 全部命令只在桌面壳存在；网页版走 `floatingSupported()` 分支一律返回"不支持"，
 * 调用点据此隐藏入口 —— 与 sysmon / feeds 的"网页版如实降级"同一口径。
 * 浮窗几何是窗口属性、持久化在 Rust 侧（detached.json），前端只维护**哪些卡在浮动**。
 */
import { invoke } from '@tauri-apps/api/core'
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event'
import { isDesktop } from '../vue/useShell'
import type { FloatLocate } from './locate'

export interface FloatEntry {
  card_id: string
  x: number | null
  y: number | null
  w: number
  h: number
}

export const floatingSupported = (): boolean => isDesktop

/** 当前在浮动的卡（启动时拉一次；之后靠 floats-changed 事件增量同步） */
export async function fetchFloats(): Promise<FloatEntry[]> {
  if (!isDesktop) return []
  try {
    return await invoke<FloatEntry[]>('list_floats')
  } catch {
    return []
  }
}

/**
 * 把卡片脱离成浮窗。返回 false = 已浮动（只聚焦了已有窗口）。
 * `defaultW/H` 是首次脱离时的窗口尺寸（像素）——之后由用户拖动/缩放决定并记忆。
 */
export async function floatCard(cardId: string, defaultW: number, defaultH: number): Promise<boolean> {
  if (!isDesktop) throw new Error('浮窗只在桌面壳可用')
  return invoke<boolean>('float_card', { cardId, defaultW: Math.round(defaultW), defaultH: Math.round(defaultH) })
}

/** 关掉浮窗（卡片由主窗按 floats-changed 事件放回工作台） */
export async function unfloatCard(cardId: string): Promise<void> {
  if (!isDesktop) return
  await invoke('unfloat_card', { cardId })
}

/**
 * 把某张卡的浮窗提到最前（F-08 的「置顶 / 定位」）。
 *
 * 返回 false = 那张窗已经不在了（刚被关掉 / 从没脱离）—— 这是**正常结果不是错误**，
 * 不必弹错误：清单会由 `floats-changed` 广播自己收敛，不必为此重拉。
 * 网页版直接返回 false（没有浮窗这回事）。
 */
export async function focusFloat(cardId: string): Promise<boolean> {
  if (!isDesktop) return false
  try {
    return await invoke<boolean>('focus_float', { cardId })
  } catch {
    return false
  }
}

/**
 * 把某张卡的浮窗移到指定位置（F-08「按版面重摆」的搬运半，2026-10-29）。
 *
 * 坐标是**逻辑像素**，与浮窗创建时 `builder.position` 同一口径；落盘不在这里做 ——
 * Rust 侧 `set_position` 触发 `Moved` 事件走既有的 `remember_geometry` 链（与手拖同路）。
 * 返回 false = 那张窗已经不在了（与 `focusFloat` 同一种幂等，不是错误）；网页版恒 false。
 */
export async function moveFloat(cardId: string, x: number, y: number): Promise<boolean> {
  if (!isDesktop) return false
  try {
    return await invoke<boolean>('move_float', { cardId, x, y })
  } catch {
    return false
  }
}

/** 浮动清单变化（任意窗口触发都广播）：返回退订函数 */
export function onFloatsChanged(cb: (floats: FloatEntry[]) => void): () => void {
  if (!isDesktop) return () => {}
  let un: UnlistenFn | null = null
  void listen<FloatEntry[]>('modulo:floats-changed', (e) => cb(e.payload)).then((u) => (un = u))
  return () => un?.()
}

/** 主窗写盘通知（主窗写 doc 后广播）：浮窗据此重读数据 */
export function onDocWritten(cb: () => void): () => void {
  if (!isDesktop) return () => {}
  let un: UnlistenFn | null = null
  void listen('modulo:doc-written', () => cb()).then((u) => (un = u))
  return () => un?.()
}

/**
 * F-25：主窗 → 浮窗「定位到某一行」。只在桌面壳存在；网页版没有浮窗，静默。
 * 浮窗自己按 `cardId` 认领，别的窗收到也忽略。
 */
export function emitFloatLocate(payload: FloatLocate): void {
  if (!isDesktop) return
  void emit('modulo:float-locate', payload).catch(() => {})
}

/** 浮窗监听定位消息：返回退订函数 */
export function onFloatLocate(cb: (payload: unknown) => void): () => void {
  if (!isDesktop) return () => {}
  let un: UnlistenFn | null = null
  void listen<unknown>('modulo:float-locate', (e) => cb(e.payload)).then((u) => (un = u))
  return () => un?.()
}
