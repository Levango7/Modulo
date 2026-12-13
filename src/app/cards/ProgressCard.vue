<script setup lang="ts">
/**
 * 时间进度卡：今天 / 本月 / 今年 各过去了多少。**唯一一张不用输入、也不会过时的卡** ——
 * 每看一眼都在动，摆在那儿就是在说话。
 *
 * 算术在引擎（`@levango7/engine/progress`，含闰年与"还剩几小时"的边界）；这里 30 秒一跳，
 * 只为让百分比跟着走 —— 没必要每秒重画。
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { formatPct, progressOf } from '@levango7/engine/progress'

const props = defineProps<{ variant: string }>()

const now = ref(new Date())
const tick = window.setInterval(() => (now.value = new Date()), 30_000)
onBeforeUnmount(() => window.clearInterval(tick))

const p = computed(() => progressOf(now.value))
const rows = computed(() => [
  { key: 'today', label: '今天', value: p.value.today },
  { key: 'month', label: '本月', value: p.value.month },
  { key: 'year', label: '今年', value: p.value.year },
])
/** 环形变体：r=17、周长 2πr；与 SysMon 的双环同一口径。 */
const RING_LEN = 2 * Math.PI * 17
const ringDash = (frac: number): string => `${Math.max(0, Math.min(1, frac)) * RING_LEN} ${RING_LEN}`
</script>

<template>
  <div class="card progress" :data-v="variant">
    <div class="card-body">
      <template v-if="variant === 'year'">
        <div class="big">{{ formatPct(p.year) }}</div>
        <div class="bar"><i :style="{ width: formatPct(p.year) }" /></div>
        <p class="cap">今年第 {{ p.dayOfYear }} 天 · 还剩 {{ p.daysLeftYear }} 天</p>
      </template>
      <template v-else-if="variant === 'rings'">
        <div class="rings">
          <div v-for="r in rows" :key="r.key" class="ring">
            <svg viewBox="0 0 44 44" aria-hidden="true">
              <circle class="track" cx="22" cy="22" r="17" />
              <circle class="fill" cx="22" cy="22" r="17" :stroke-dasharray="ringDash(r.value)" />
            </svg>
            <span class="ring-txt">
              <b>{{ formatPct(r.value) }}</b>
              <em>{{ r.label }}</em>
            </span>
          </div>
        </div>
        <p class="cap">今天还剩 {{ p.hoursLeftToday }} 小时 · 今年还剩 {{ p.daysLeftYear }} 天</p>
      </template>
      <template v-else>
        <div v-for="r in rows" :key="r.key" class="row">
          <span class="lab">{{ r.label }}</span>
          <span class="bar"><i :style="{ width: formatPct(r.value) }" /></span>
          <span class="pct">{{ formatPct(r.value) }}</span>
        </div>
        <p class="cap">今天还剩 {{ p.hoursLeftToday }} 小时 · 今年还剩 {{ p.daysLeftYear }} 天</p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.progress .card-body {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: clamp(3px, 1.2cqw, 10px);
  padding: clamp(8px, 2.2cqw, 18px);
}
.row {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: clamp(4px, 1.6cqw, 10px);
  min-width: 0;
}
.lab {
  font-size: clamp(11px, 2.6cqw, 13px);
  color: var(--text-2);
  white-space: nowrap;
}
.pct {
  font-size: clamp(11px, 2.6cqw, 13px);
  color: var(--text-1);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.bar {
  display: block;
  height: clamp(4px, 1.2cqw, 8px);
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--text-3) 18%, transparent);
  overflow: hidden;
}
.bar > i {
  display: block;
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--mod, var(--brand-500));
}
.big {
  font-size: clamp(24px, 10cqw, 46px);
  line-height: 1.05;
  font-variant-numeric: tabular-nums;
}
.cap {
  margin: 0;
  font-size: clamp(11px, 2.2cqw, 11px);
  color: var(--text-3);
}
.rings {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: clamp(4px, 1.4cqw, 10px);
  align-items: center;
}
.ring {
  position: relative;
  display: grid;
  place-items: center;
  min-width: 0;
}
.ring svg {
  width: min(100%, 78px);
  aspect-ratio: 1;
  transform: rotate(-90deg);
}
.ring circle {
  fill: none;
  stroke-width: 4;
  stroke-linecap: round;
}
.ring .track {
  stroke: color-mix(in srgb, var(--text-3) 20%, transparent);
}
.ring .fill {
  stroke: var(--mod, var(--brand-500));
  transition: stroke-dasharray var(--dur-pop) var(--ease-out);
}
.ring-txt {
  position: absolute;
  display: grid;
  justify-items: center;
  line-height: 1.1;
}
.ring-txt b {
  font-size: clamp(10px, 2.8cqw, 14px);
  font-variant-numeric: tabular-nums;
  color: var(--text-1);
}
.ring-txt em {
  font-style: normal;
  font-size: clamp(9px, 1.9cqw, 10px);
  color: var(--text-3);
}
</style>
