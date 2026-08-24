<script setup lang="ts">
import WorkspacePaneToolbar from '../features/workspace/WorkspacePaneToolbar.vue'
import ToastHost from '../ui/feedback/ToastHost.vue'
import { APP_DISPLAY_NAME } from '../version'
</script>

<template>
  <section class="empty-session" data-testid="empty-session">
    <WorkspacePaneToolbar :title="APP_DISPLAY_NAME" />
    <div class="empty-session__body">
      <span>从左侧选择一个会话</span>
      <!-- 空态也挂 toast：归档等操作反馈不依赖已打开会话（与 ChatSessionView 互斥路由，无双份）。 -->
      <ToastHost placement="chat" />
    </div>
  </section>
</template>

<style scoped>
.empty-session { display: grid; grid-template-rows: auto minmax(0, 1fr); height: 100%; min-height: 0; background: var(--surface); }
.empty-session__body { position: relative; display: grid; place-items: center; color: var(--text-muted); }
</style>
