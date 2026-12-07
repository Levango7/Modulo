/**
 * C11.1：agent 执行控制的**边界原语**（2026-12-04）。
 *
 * 从 ChatDock 里抽出的不是 UI，而是「这一轮还作不作数」的共享状态：
 * token、busy / stoppable / streamConv、停止标志、审批等待者。目标是让后续
 * C11.2（把流与工具循环搬出组件）和 C11.3（第二只读 lane）不再复制这套闸门。
 *
 * 三条不变量：
 * 1. `bump()` 先按「拒绝」清掉所有挂起审批，再让 token 前移 —— 作废的一轮不能留着 await；
 * 2. 只有当前 token 的帧 / 回执能写 UI（`isCurrent`）；
 * 3. 停止标志在每轮用户发送时由调用方清掉，取消只是置位，不自动复位。
 */
import { ref, type Ref } from 'vue'

export interface AgentRunControl {
  busy: Ref<boolean>
  /** 模型轮次（含工具执行）可停止；摘要忙碌态不置这里 */
  stoppable: Ref<boolean>
  /** 正在流式输出的会话 id（停止要取消的那一条） */
  streamConv: Ref<string | null>
  /** 用户可见的一行提示（由调用方决定怎么渲染） */
  notice: Ref<string | null>
  /** 挂起审批数（B2b：跨页时侧栏角标要能响应式看到） */
  approvalCount: Ref<number>
  /**
   * 当前 token；迟到帧带旧 token 时一律丢弃。
   * **不要解构**（`const { token } = run` 会拿到快照），始终读 `run.token`。
   */
  readonly token: number
  /** 用户按过停止（或本轮作废）—— 工具循环每步都看它。同样不要解构。 */
  readonly aborted: boolean
  /** 作废本轮：清挂起审批 + token 前移，返回新 token */
  bump(): number
  isCurrent(token: number): boolean
  /** 用户发出新一轮：旧的停止标志不再作数 */
  clearAbort(): void
  abort(): void
  /** 等用户允许 / 拒绝；resolve 只有「用户点了」或「本轮作废」两条路 */
  waitApproval(id: string): Promise<boolean>
  /** 返回是否命中一个挂起项（重复点 / 迟到点不会二次 resolve） */
  resolveApproval(id: string, ok: boolean): boolean
  /** 挂着的审批一律按拒绝收尾 */
  flushApprovals(): void
  pendingApprovals(): number
}

export function createAgentRunControl(): AgentRunControl {
  const busy = ref(false)
  const stoppable = ref(false)
  const streamConv = ref<string | null>(null)
  const notice = ref<string | null>(null)
  const approvalCount = ref(0)
  const approvalWaiters = new Map<string, (ok: boolean) => void>()
  let token = 0
  let aborted = false
  /** bump / flush 共用：把所有挂起审批按拒绝收尾 */
  const flushWaiters = (): void => {
    for (const fn of approvalWaiters.values()) fn(false)
    approvalWaiters.clear()
    approvalCount.value = 0
  }

  const run: AgentRunControl = {
    busy,
    stoppable,
    streamConv,
    notice,
    approvalCount,
    get token() {
      return token
    },
    get aborted() {
      return aborted
    },
    bump() {
      flushWaiters()
      token += 1
      return token
    },
    isCurrent(t) {
      return t === token
    },
    clearAbort() {
      aborted = false
    },
    abort() {
      aborted = true
    },
    waitApproval(id) {
      // 同 id 重登记：旧等待者先按拒绝收尾，绝不留一个永不 resolve 的 await。
      // 单轮里 step id 唯一（执行器有 executed 集合）；这条是给 C11.2 多 lane 的防线。
      const old = approvalWaiters.get(id)
      if (old) old(false)
      return new Promise<boolean>((resolve) => {
        approvalWaiters.set(id, resolve)
        approvalCount.value = approvalWaiters.size
      })
    },
    resolveApproval(id, ok) {
      const fn = approvalWaiters.get(id)
      if (!fn) return false
      approvalWaiters.delete(id)
      approvalCount.value = approvalWaiters.size
      fn(ok)
      return true
    },
    flushApprovals() {
      flushWaiters()
    },
    pendingApprovals() {
      return approvalCount.value
    },
  }
  return run
}
