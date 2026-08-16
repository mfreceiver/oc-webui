<script setup lang="ts">
import { computed } from 'vue'
import { useControlSse } from '../sse/connect'

const sse = useControlSse()

const badge = computed(() => {
  switch (sse.value.status) {
    case 'connected':
      return { cls: 'ok', label: '已连接' }
    case 'error':
      return { cls: 'err', label: '连接错误' }
    default:
      return { cls: 'wait', label: '连接中' }
  }
})

const framesDesc = computed(() => [...sse.value.frames].reverse())

function fmtTime(at: number | null): string {
  return at === null ? '—' : new Date(at).toLocaleTimeString()
}
</script>

<template>
  <div class="sse-status">
    <div class="row">
      <span class="badge" :class="badge.cls">{{ badge.label }}</span>
      <span class="metric">心跳 {{ sse.heartbeatCount }}</span>
      <span class="metric">最近心跳 {{ fmtTime(sse.lastHeartbeatAt) }}</span>
    </div>
    <p v-if="sse.lastError" class="error">{{ sse.lastError }}</p>
    <p v-if="framesDesc.length === 0" class="empty">尚无帧</p>
    <ul v-else class="frames">
      <li v-for="(f, i) in framesDesc" :key="i">
        <code>{{ f.event }}</code>
        <span class="t">{{ fmtTime(f.at) }}</span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.sse-status {
  font: 13px/1.5 system-ui, sans-serif;
  color: #222;
  max-width: 420px;
}

.row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.badge {
  padding: 2px 10px;
  border-radius: 999px;
  color: #fff;
  font-weight: 600;
}

.badge.ok {
  background: #2e9e5b;
}

.badge.wait {
  background: #c9930a;
}

.badge.err {
  background: #c0392b;
}

.metric {
  color: #555;
  font-variant-numeric: tabular-nums;
}

.error {
  margin: 6px 0 0;
  color: #c0392b;
}

.empty {
  margin: 8px 0 0;
  color: #999;
}

.frames {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  max-height: 180px;
  overflow-y: auto;
}

.frames li {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 1px 0;
}

.frames code {
  font-size: 12px;
}

.t {
  color: #999;
  font-variant-numeric: tabular-nums;
}
</style>
