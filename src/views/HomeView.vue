<script setup lang="ts">
// M0 连通自检页：health JSON + 版本/能力门闩（Lane A）+ 控制面 SSE 心跳（Lane B）。
// M1 起会被侧栏/会话视图替换为真实布局，本页降级为 /#/debug。
import HealthPanel from '../components/HealthPanel.vue'
import SseStatus from '../components/SseStatus.vue'
</script>

<template>
  <main class="home">
    <h1>oc-webui <span class="m0-tag">M0 自检</span></h1>
    <div class="panels">
      <HealthPanel />
      <SseStatus />
    </div>
  </main>
</template>

<style scoped>
.home {
  max-width: 72rem;
  margin: 0 auto;
  padding: 1.5rem;
}

h1 {
  font-size: 1.25rem;
  margin: 0 0 1rem;
}

.m0-tag {
  font-size: 0.75rem;
  font-weight: 500;
  color: #888;
  border: 1px solid currentColor;
  border-radius: 4px;
  padding: 0.1rem 0.4rem;
  vertical-align: middle;
}

.panels {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1rem;
  align-items: start;
}

@media (max-width: 60rem) {
  .panels {
    grid-template-columns: 1fr;
  }
}
</style>
