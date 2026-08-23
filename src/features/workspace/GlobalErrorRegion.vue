<script setup lang="ts">
import type { GlobalErrorRecord } from '../../state/ErrorStore'
import SurfaceCard from '../../ui/cards/SurfaceCard.vue'
import IconButton from '../../ui/controls/IconButton.vue'

defineProps<{
  workspaceErrors: readonly GlobalErrorRecord[]
  applicationErrors: readonly GlobalErrorRecord[]
}>()
defineEmits<{ dismiss: [eventID: string] }>()
</script>

<template>
  <section
    v-if="workspaceErrors.length > 0 || applicationErrors.length > 0"
    class="global-error-region"
    aria-label="工作区与应用错误"
    data-testid="global-error-region"
  >
    <SurfaceCard
      v-for="error in workspaceErrors"
      :key="error.eventID"
      title="工作区错误"
      :testid="`workspace-error-${error.eventID}`"
      role="alert"
    >
      <template #actions>
        <IconButton :ariaLabel="'关闭工作区错误'" @click="$emit('dismiss', error.eventID)">
          <template #icon><span aria-hidden="true">×</span></template>
        </IconButton>
      </template>
      <strong>{{ error.provider ? `${error.provider} · ${error.name}` : error.name }}</strong>
      <p>{{ error.message }}</p>
    </SurfaceCard>

    <SurfaceCard
      v-for="error in applicationErrors"
      :key="error.eventID"
      title="应用错误"
      :testid="`application-error-${error.eventID}`"
      role="alert"
    >
      <template #actions>
        <IconButton :ariaLabel="'关闭应用错误'" @click="$emit('dismiss', error.eventID)">
          <template #icon><span aria-hidden="true">×</span></template>
        </IconButton>
      </template>
      <strong>{{ error.provider ? `${error.provider} · ${error.name}` : error.name }}</strong>
      <p>{{ error.message }}</p>
      <small>该错误没有 session 归属</small>
    </SurfaceCard>
  </section>
</template>

<style scoped>
.global-error-region {
  position: absolute;
  z-index: var(--z-toast);
  top: var(--sp-3);
  right: var(--sp-3);
  display: grid;
  gap: var(--sp-2);
  width: min(420px, calc(100% - var(--sp-6)));
}

.global-error-region :deep(.surface-card) {
  border-color: color-mix(in srgb, var(--error) 35%, var(--outline-variant));
  background: var(--error-container);
  color: var(--on-error-container);
}

.global-error-region strong,
.global-error-region p,
.global-error-region small { display: block; overflow-wrap: anywhere; }
.global-error-region p { margin: var(--sp-1) 0 0; }
.global-error-region small { margin-top: var(--sp-1); }
</style>
