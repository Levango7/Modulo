/**
 * 本地用量台账的存储胶水（v3，2026-12-20）。
 *
 * 与 `useTasks` 同一条纪律：构造时读档、每次变更落盘；清洗 / 累计 / 预算状态全在
 * `usageLedger.ts`。App 级一份（`provide('usageLedger')`）：agentTurn 的 usage 事件是
 * 唯一写入方，设置页 / 任务页读的是同一份。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import type { StorageAdapter } from './store'
import {
  USAGE_DOC_KEY,
  addUsage,
  budgetStateOf,
  monthUsageOf,
  parseUsageLedger,
  serializeUsageLedger,
  withBudget,
  type BudgetState,
  type UsageLedgerDoc,
  type UsageMonth,
} from './usageLedger'
import type { UsageDelta } from './tasks'

export interface UsageLedgerApi {
  doc: Ref<UsageLedgerDoc>
  /** 当前月用量（没记录 = null，界面不显示 0） */
  month: ComputedRef<UsageMonth | null>
  /** 当前月预算状态（无预算 → over=false / usedPercent=null） */
  state: ComputedRef<BudgetState>
  /** 记一次模型调用到「当前月」（agentTurn 的 usage 事件调用；也接受显式时间戳） */
  record(usage: UsageDelta, atMs?: number): void
  /** 设 / 清月预算（tokens）；null = 清除。非法数字 / 无变化返回 false（不写盘） */
  setBudget(budget: number | null): boolean
}

export function createUsageLedger(
  storage: StorageAdapter,
  now: () => number = () => Date.now(),
): UsageLedgerApi {
  const doc = ref<UsageLedgerDoc>(parseUsageLedger(storage.get(USAGE_DOC_KEY)))
  const save = (): void => storage.set(USAGE_DOC_KEY, serializeUsageLedger(doc.value))
  // now() 不是响应式的：跨零点后要等下一次 doc 变化（或重新构造）才会换到新月份 —
  // 与任务页的日期显示同一个取舍，不为一个跨零点的偶发刷新加计时器。
  const month = computed(() => monthUsageOf(doc.value, now()))
  const state = computed(() => budgetStateOf(doc.value, now()))
  return {
    doc,
    month,
    state,
    record(usage, atMs = now()) {
      doc.value = addUsage(doc.value, atMs, usage)
      save()
    },
    setBudget(budget) {
      const next = withBudget(doc.value, budget)
      if (next === doc.value) return false
      doc.value = next
      save()
      return true
    },
  }
}
