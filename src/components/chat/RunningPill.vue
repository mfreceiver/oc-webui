<script setup lang="ts">
/**
 * 运行指示（redesign §3.6 RunningPill）：小号胶囊——脉冲圆点 + 「Busy」
 * + mm:ss 计时（useElapsedTimer）。现由 ChatComposer chip 行 v-if 门控挂载
 * （chips 居左、「Busy」居右），挂载即 active=true 起计时；卸载即停。
 * 本组件样式即 chip 行的尺寸基准（ChatComposer 的 agent/model chip 对齐
 * 此规格：同字号/padding/圆角/底色）。
 */
import { toRef } from 'vue'
import { useElapsedTimer } from '../../composables/useElapsedTimer'

const props = withDefaults(defineProps<{
  active?: boolean
  /** 前缀文案（缺省「Busy」）。 */
  label?: string
}>(), { active: true, label: 'Busy' })

const { elapsedLabel } = useElapsedTimer(toRef(props, 'active'))
</script>

<template>
  <div class="running-pill" data-testid="running-pill" role="status">
    <span class="running-pill__dot" aria-hidden="true"></span>
    <span class="running-pill__label">{{ label }}</span>
    <span class="running-pill__elapsed" data-testid="running-pill-elapsed">{{ elapsedLabel }}</span>
  </div>
</template>

<style scoped>
.running-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-1) var(--sp-3);
  border-radius: var(--r-pill);
  background: var(--surface-c-high);
  color: var(--on-surface);
  font-size: var(--fs-small);
  box-shadow: var(--elev-1);
}

.running-pill__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--state-success-fg);
  animation: running-pill-pulse 1.2s ease-in-out infinite;
}

@keyframes running-pill-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}

.running-pill__elapsed {
  font-variant-numeric: tabular-nums;
  color: var(--on-surface-variant);
}

@media (prefers-reduced-motion: reduce) {
  .running-pill__dot {
    animation: none;
  }
}
</style>
