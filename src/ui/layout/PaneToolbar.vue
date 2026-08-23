<script setup lang="ts">
// v5 原语：面板工具条（--size-pane-toolbar 48px）。视觉对齐 FilesTab files-toolbar：
// surface-band 底 + outline-variant 下边线；start/end 两组槽分列两端。
withDefaults(
  defineProps<{
    /** 工具条 aria-label（role=toolbar 必备命名）。 */
    label?: string
  }>(),
  { label: undefined },
)
</script>

<template>
  <header class="pane-toolbar" role="toolbar" :aria-label="label" data-testid="pane-toolbar">
    <div class="pane-toolbar__group" data-testid="pane-toolbar-start">
      <slot name="start" />
    </div>
    <div class="pane-toolbar__group" data-testid="pane-toolbar-end">
      <slot name="end" />
    </div>
  </header>
</template>

<style scoped>
.pane-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  min-height: var(--size-pane-toolbar);
  padding: 0 var(--sp-3);
  border-bottom: 1px solid var(--outline-variant);
  background: var(--surface-band);
}

.pane-toolbar__group {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
}
</style>
