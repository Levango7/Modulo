/**
 * 全局键盘监听（App.vue `onGlobalKey` 的 composable 化，拆分 ②）。
 *
 * **只返回处理函数，不自己挂载**：挂载/卸载时机留在 App.vue 的 onMounted / onBeforeUnmount ——
 * composable 内部自挂载会按注册顺序插入 Vue 的生命周期队列，改变与"首启开选择器 /
 * 自动备份 / 提醒对表"的先后关系，那是行为变更，不是重构。
 *
 * Esc 的七层级联顺序定在 `keyboard.ts` 的 `appKeyIntent`（含"编辑器先吃"与 thunk 时机）；
 * 这里只提供各层的当前状态与动作。撤销/重做是全局能力：整理、换模板这类动作也可能在
 * 工作台上做，不能只在编辑器里可撤销。
 */

import { ref, type Ref } from 'vue'
import { appKeyIntent, isDockHotkey, isEditableTarget, isPaletteHotkey, isUndoHotkey, type AppKeyLayers, type KeyLike } from './keyboard'
import type { TxView } from './useEditTransaction'

/**
 * 与 `keyboard.ts` 的 `KeyLike` 同宗：结构化输入让单测不必造 KeyboardEvent
 * （vitest 默认 node 环境，没有 DOM）。App.vue 挂载时传的就是真 KeyboardEvent ——
 * 结构完全兼容（key/shift/alt/ctrl/meta/target/preventDefault 它都有）。
 */
export interface GlobalKeyLike extends KeyLike {
  /** 必填（真 KeyboardEvent 一定有 target；测试用 null 表示"无目标"） */
  target: EventTarget | null
  preventDefault: () => void
}

export interface GlobalKeysDeps {
  paletteOpen: Ref<boolean>
  cancelAskOpen: Ref<boolean>
  /** 编辑器自退（清选中 / 关目录下拉）的 thunk —— 问到那层才问 */
  editorEscape: () => boolean
  view: Ref<TxView>
  arrangeOpen: Ref<boolean>
  /** 顶栏「浮窗 N」清单的开合（F-08） */
  floatOpen: Ref<boolean>
  templatesOpen: Ref<boolean>
  settingsOpen: Ref<boolean>
  /** AI 对话坞（F-12 二期）：展开态参与 Esc 级联，可见性决定 Ctrl+J 是否生效 */
  dockExpanded: Ref<boolean>
  dockVisible: Ref<boolean>
  /**
   * 「全部目的地」抽屉（视觉刀 2·二）：开着时 Esc 先关它。
   * 可选 = 旧调用方没有这层（缺省时用**永远为 false 的哨兵 ref**顶上，见 `useGlobalKeys`）。
   */
  moreOpen?: Ref<boolean>
  /**
   * 关掉「放弃这次编辑」确认框的**宿主动作**（可选）。
   *
   * 为什么不能直接写 `cancelAskOpen.value = false`（reviewer I-1）：App 里那个框
   * 不只管一个 ref —— 编辑态换目的地时会记一份「待续导航」（`pendingNav`）。
   * 按 Esc 关框必须**连待续导航一起作废**，否则下一次「放弃改动」会把人送到
   * 上一次的目的地（实测：编辑态点侧栏「任务」→ Esc → 点顶栏「工作台」→ 放弃改动
   * ⇒ 人落在「任务」占位页，而不是他最后要的「工作台」）。
   *
   * 宿主动作注入 = 单一真相源；没注入的旧调用方退回直接写 ref（行为与从前一致）。
   */
  dismissCancelAsk?: () => void
  cancelEdit: () => void
  closeTemplates: () => void
  undo: () => void
  redo: () => void
}

export function useGlobalKeys(deps: GlobalKeysDeps): (e: GlobalKeyLike) => void {
  /**
   * 「更多」抽屉这层可选（旧调用方没有这层）—— 缺省给一个**永远为 false 的哨兵 ref**。
   *
   * 为什么不是"留着 optional、到 `closeMore` 分支里再判空"：判定「这层开没开」的
   * 就是这个 ref（`keyboard.ts` 的 `appKeyIntent` 读的就是 `layers.moreOpen`），
   * 所以 `layers.moreOpen` 为真 ⇔ 这层真的在 —— 分支里的 `if (deps.moreOpen)`
   * 的 false 分支**永远走不到**。那不是漏测，是死分支：它把本文件的分支覆盖率
   * 按在 100% 地板下面（实测 96.77% ⇒ 门禁红）。哨兵把这层判空挪到**装配时**一次，
   * 两边都可达（传了就走左边、没传就走右边），行为与从前完全一致。
   */
  const moreOpen: Ref<boolean> = deps.moreOpen ?? ref<boolean>(false)
  return function onGlobalKey(e: GlobalKeyLike): void {
    if (e.key === 'Escape') {
      /**
       * `editorEscape` 是 thunk 而不是布尔值 —— 问编辑器"这层还有没有可退的"必须发生在
       * 走到这一层的时候，早问会把编辑器本来能吃掉的 Esc 提前判死。
       */
      const layers: AppKeyLayers = {
        paletteOpen: deps.paletteOpen.value,
        cancelAskOpen: deps.cancelAskOpen.value,
        editorEscape: deps.editorEscape,
        view: deps.view.value,
        arrangeOpen: deps.arrangeOpen.value,
        floatOpen: deps.floatOpen.value,
        templatesOpen: deps.templatesOpen.value,
        settingsOpen: deps.settingsOpen.value,
        dockExpanded: deps.dockExpanded.value,
        moreOpen: moreOpen.value,
      }
      switch (appKeyIntent(e, layers)?.kind) {
        case 'closePalette': deps.paletteOpen.value = false; break
        case 'closeCancelAsk':
          // 走宿主动作（连带作废待续导航）；没注入的旧调用方退回直接写 ref
          if (deps.dismissCancelAsk) deps.dismissCancelAsk()
          else deps.cancelAskOpen.value = false
          break
        // 这层真开着才会走到这里（appKeyIntent 读的就是上面那个 ref）⇒ 不用再判空
        case 'closeMore': moreOpen.value = false; break
        case 'editorEscape': break // 编辑器消费掉了（清选中/关目录下拉）
        case 'cancelEdit': deps.cancelEdit(); break
        case 'closeArrange': deps.arrangeOpen.value = false; break
        case 'closeFloats': deps.floatOpen.value = false; break
        case 'closeTemplates': deps.closeTemplates(); break
        case 'closeSettings': deps.settingsOpen.value = false; break
        case 'collapseDock': deps.dockExpanded.value = false; break
        default: break // 级联走到底也没人接
      }
    }
    // Ctrl+K 是全局键：即使在输入框里也生效（这是"任何地方唤出"的语义）
    if (isPaletteHotkey(e)) {
      e.preventDefault()
      deps.paletteOpen.value = true
      return
    }
    /**
     * Ctrl+J 同族：坞不在场（编辑态 / 有浮窗 / 全屏遮罩）时**不拦也不动** ——
     * 否则会留下一个"展开了但渲染不出来"的状态，下次回到工作台自己弹开。
     */
    if (isDockHotkey(e) && deps.dockVisible.value) {
      e.preventDefault()
      deps.dockExpanded.value = !deps.dockExpanded.value
      return
    }
    // 输入控件里不抢撤销/重做（本地原来那份 isEditable 与 keyboard.ts 的
    // isEditableTarget 是同一份逻辑写两遍，拆分时统一到后者）
    if (isEditableTarget(e.target)) return
    const undo = isUndoHotkey(e)
    if (undo) {
      e.preventDefault()
      if (undo === 'redo') deps.redo()
      else deps.undo()
    }
  }
}
