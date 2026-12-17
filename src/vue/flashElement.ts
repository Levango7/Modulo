/**
 * F-25：瞬态高亮一个元素（任务页产物定位 / 浮窗行级定位共用）。
 *
 * 类名给测试认（`.artifact-flash` 保留到动画结束），描边动画给人看；1.9s 后摘类。
 * 只碰 DOM 表现，不改任何数据 / 组件状态。找不到元素返回 false（调用方决定要不要回退）。
 */
export function flashElement(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  el.classList.add('artifact-flash')
  el.animate(
    [
      { outline: '2px solid var(--accent)', outlineOffset: '2px' },
      { outline: '2px solid transparent', outlineOffset: '2px' },
    ],
    { duration: 1800, easing: 'ease-out' },
  )
  window.setTimeout(() => el.classList.remove('artifact-flash'), 1900)
  return true
}
