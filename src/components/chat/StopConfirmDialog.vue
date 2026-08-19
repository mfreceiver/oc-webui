<script setup lang="ts">
/**
 * 停止确认对话框（redesign §3.7 StopConfirmDialog）：Stop 点击后的模态确认——
 * 「确认停止当前生成？」，确认 → emit confirm（父级 abortSession），取消/遮罩/
 * Esc → emit cancel。surfaceContainerHigh 容器、12px 圆角、遮罩 rgba(0,0,0,.32)。
 */
import { onUnmounted, watch } from 'vue'
import { IconWarning } from './icons'

const props = defineProps<{
  open: boolean
  /** 中止请求在途：确认按钮显示「停止中…」并禁用。 */
  aborting?: boolean
}>()

const emit = defineEmits<{
  confirm: []
  cancel: []
}>()

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && props.open) emit('cancel')
}

watch(
  () => props.open,
  (open) => {
    if (open) window.addEventListener('keydown', onKeydown)
    else window.removeEventListener('keydown', onKeydown)
  },
)
onUnmounted(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="stop-confirm__overlay"
      data-testid="stop-confirm-overlay"
      @click.self="emit('cancel')"
    >
      <div
        class="stop-confirm"
        data-testid="stop-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="stop-confirm-title"
      >
        <!-- Wave 3 F4：Material `warning` 前缀（警示色）。 -->
        <h3 id="stop-confirm-title" class="stop-confirm__title">
          <IconWarning :size="18" />停止生成
        </h3>
        <p class="stop-confirm__body">确认停止当前生成？已输出的内容会保留，未完成的回复将被中止。</p>
        <div class="stop-confirm__actions">
          <button
            type="button"
            class="stop-confirm__btn"
            data-testid="stop-confirm-cancel"
            @click="emit('cancel')"
          >
            取消
          </button>
          <button
            type="button"
            class="stop-confirm__btn stop-confirm__btn--danger"
            data-testid="stop-confirm-ok"
            :disabled="aborting"
            @click="emit('confirm')"
          >
            {{ aborting ? '停止中…' : '确认停止' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.stop-confirm__overlay {
  position: fixed;
  inset: 0;
  z-index: 70;
  background: rgba(0, 0, 0, 0.32);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--sp-4);
}

.stop-confirm {
  width: 100%;
  max-width: 480px;
  background: var(--surface-c-high);
  border-radius: var(--r-xl);
  box-shadow: var(--elev-2);
  padding: var(--sp-6);
}

.stop-confirm__title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-title);
  font-weight: 600;
  color: var(--warning);
  margin: 0 0 var(--sp-2);
}

.stop-confirm__body {
  font-size: var(--fs-body);
  color: var(--on-surface-variant);
  margin: 0 0 var(--sp-4);
}

.stop-confirm__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--sp-2);
}

.stop-confirm__btn {
  padding: var(--sp-2) var(--sp-4);
  border-radius: var(--r-pill);
  font-size: var(--fs-body);
  color: var(--on-surface);
}

.stop-confirm__btn:hover {
  background: var(--surface-c-highest);
}

.stop-confirm__btn--danger {
  background: var(--error);
  color: var(--on-primary);
}

.stop-confirm__btn--danger:not(:disabled):hover {
  background: var(--error);
  filter: brightness(1.08);
}

.stop-confirm__btn--danger:disabled {
  opacity: 0.6;
}
</style>
