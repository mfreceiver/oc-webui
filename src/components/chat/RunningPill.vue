<script setup lang="ts">
/**
 * 运行指示（redesign §3.6 RunningPill）：右下 pill 胶囊——脉冲圆点 + 「运行中」
 * + mm:ss 计时（useElapsedTimer）。组件由 StatusSlot v-if 门控挂载，挂载即
 * active=true 起计时；卸载即停。
 */
import { toRef } from 'vue'
import { useElapsedTimer } from '../../composables/useElapsedTimer'

const props = withDefaults(defineProps<{
  active?: boolean
  /** 前缀文案（缺省「运行中」）。 */
  label?: string
}>(), { active: true, label: '运行中' })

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
  align-self: flex-end;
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
</style>
