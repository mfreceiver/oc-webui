<script setup lang="ts">
import WorkspacePaneToolbar from '../features/workspace/WorkspacePaneToolbar.vue'
import { APP_DISPLAY_NAME } from '../version'
</script>

<template>
  <section class="empty-session" data-testid="empty-session">
    <WorkspacePaneToolbar :title="APP_DISPLAY_NAME" />
    <div class="empty-session__body">从左侧选择一个会话</div>
  </section>
</template>

<style scoped>
.empty-session { display: grid; grid-template-rows: auto minmax(0, 1fr); height: 100%; min-height: 0; background: var(--surface); }
.empty-session__body { display: grid; place-items: center; color: var(--text-muted); }
</style>
