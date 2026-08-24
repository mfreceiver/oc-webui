<script setup lang="ts">
// 应用内在会话阅读区挂载一次。aria-live="polite" 由屏读器在插入时播报；
// 每条 toast 自带 role="status" + 手动关闭钮（常驻型可达）。
import { useToast } from './useToast'

const props = withDefaults(defineProps<{
  placement?: 'chat'
}>(), {
  placement: 'chat',
})

const { toasts, remove } = useToast()
</script>

<template>
  <div class="toast-host" :class="`toast-host--${props.placement}`" aria-live="polite" data-testid="toast-host">
    <TransitionGroup name="toast-host">
      <div
        v-for="toast in toasts"
        :key="toast.id"
        class="toast-host__item"
        :class="`toast-host__item--${toast.kind}`"
        role="status"
        :data-testid="`toast-host-item-${toast.kind}`"
      >
        <svg class="toast-host__icon" viewBox="0 0 24 24" aria-hidden="true">
          <path v-if="toast.kind === 'success'" d="m9 16.17-4.17-4.18-1.42 1.42L9 19 21 7l-1.41-1.41z" />
          <path v-else-if="toast.kind === 'error'" d="M11 7h2v6h-2zm0 8h2v-2h-2z" />
          <path v-else d="M11 17h2v-6h-2zm1-15a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16zM11 9h2V7h-2z" />
        </svg>
        <span class="toast-host__message">{{ toast.message }}</span>
        <button
          type="button"
          class="toast-host__dismiss"
          aria-label="关闭通知"
          data-testid="toast-host-dismiss"
          @click="remove(toast.id)"
        >
          ×
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toast-host {
  position: absolute;
  top: var(--sp-4);
  right: 0;
  left: 0;
  z-index: var(--z-toast);
  display: grid;
  justify-items: center;
  gap: var(--sp-2);
  width: min(460px, calc(100% - var(--sp-8)));
  margin: 0 auto;
  pointer-events: none; /* 容器不挡点击，条目自身恢复 */
}

.toast-host__item {
  display: grid;
  grid-template-columns: var(--icon-sm) minmax(0, 1fr) auto;
  align-items: start;
  gap: var(--sp-2);
  width: 100%;
  padding: var(--sp-3);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-lg);
  background: var(--toast-bg);
  color: var(--toast-fg);
  font-size: var(--fs-small);
  line-height: var(--lh-body);
  box-shadow: var(--elev-2);
  pointer-events: auto;
}

.toast-host__icon { width: var(--icon-sm); height: var(--icon-sm); margin-top: var(--sp-0); fill: currentColor; }
.toast-host__item--info .toast-host__icon { color: var(--primary); }
.toast-host__item--success {
  border-color: color-mix(in srgb, var(--success) 36%, var(--outline-variant));
}
.toast-host__item--success .toast-host__icon {
  color: var(--success);
}
.toast-host__item--error {
  border-color: color-mix(in srgb, var(--error) 36%, var(--outline-variant));
}
.toast-host__item--error .toast-host__icon {
  color: var(--error);
}

.toast-host__message {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.toast-host__dismiss {
  display: grid;
  place-items: center;
  width: var(--icon-sm);
  height: var(--icon-sm);
  flex: none;
  border: 0;
  border-radius: var(--r-pill);
  padding: 0;
  background: transparent;
  color: inherit;
  font-size: var(--fs-body);
  line-height: 1;
  cursor: pointer;
  opacity: 0.8;
}

.toast-host__dismiss:hover {
  background: var(--surface-hover);
  opacity: 1;
}

/* 进出场：轻位移 + 透明度 */
.toast-host-enter-active,
.toast-host-leave-active {
  transition:
    opacity var(--dur-base) var(--ease-out),
    transform var(--dur-base) var(--ease-out);
}

.toast-host-enter-from,
.toast-host-leave-to {
  opacity: 0;
  transform: translateY(var(--sp-2));
}

@media (prefers-reduced-motion: reduce) {
  .toast-host-enter-active,
  .toast-host-leave-active {
    transition: none;
  }
}
</style>
