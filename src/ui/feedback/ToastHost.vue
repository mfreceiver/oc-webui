<script setup lang="ts">
// v5 原语：全局 toast 栈渲染（右下角）。与 useToast 模块级单例配对，
// 应用内挂载一次。aria-live="polite" 由屏读器在插入时播报；
// 每条 toast 自带 role="status" + 手动关闭钮（常驻型可达）。
// 视觉：info 用 --toast-bg/--toast-fg 反白底，success/error 用对应 container。
import { useToast } from './useToast'

const { toasts, remove } = useToast()
</script>

<template>
  <div class="toast-host" aria-live="polite" data-testid="toast-host">
    <TransitionGroup name="toast-host">
      <div
        v-for="toast in toasts"
        :key="toast.id"
        class="toast-host__item"
        :class="`toast-host__item--${toast.kind}`"
        role="status"
        :data-testid="`toast-host-item-${toast.kind}`"
      >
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
  position: fixed;
  right: var(--sp-4);
  bottom: var(--sp-4);
  z-index: var(--z-toast);
  display: grid;
  gap: var(--sp-2);
  width: max-content;
  max-width: min(360px, calc(100vw - var(--sp-8)));
  pointer-events: none; /* 容器不挡点击，条目自身恢复 */
}

.toast-host__item {
  display: flex;
  align-items: start;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-md);
  background: var(--toast-bg);
  color: var(--toast-fg);
  font-size: var(--fs-small);
  line-height: var(--lh-body);
  box-shadow: var(--shadow-popover);
  pointer-events: auto;
}

.toast-host__item--success {
  background: var(--toast-success-container);
}

.toast-host__item--error {
  background: var(--toast-error-container);
}

.toast-host__message {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.toast-host__dismiss {
  flex: none;
  border: 0;
  padding: 0;
  background: transparent;
  color: inherit;
  font-size: var(--fs-body);
  line-height: 1;
  cursor: pointer;
  opacity: 0.8;
}

.toast-host__dismiss:hover {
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
