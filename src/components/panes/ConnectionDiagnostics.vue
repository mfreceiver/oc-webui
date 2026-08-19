<script setup lang="ts">
import { computed } from 'vue'
import type { ApiMode } from '../../api/protocol'
import type { TokenStreamDiagnostics } from '../../composables/useRightPane'
import type { SseState } from '../../sse/connect'
import { formatRelativeTime } from '../../utils/time'

const props = defineProps<{
  sse: SseState
  tokenDiagnostics: TokenStreamDiagnostics | null
  mode: ApiMode
  wireVersion: number
}>()

const sseStateLabel = computed(() => {
  if (props.sse.connected) return '已连接'
  return props.sse.status === 'connecting' ? '连接中' : '错误'
})
</script>

<template>
  <section data-testid="connection-diagnostics" class="connection-diagnostics">
    <h3>连接状态</h3>
    <div class="connection-diagnostics__grid">
      <span>控制面 SSE</span>
      <strong>
        <span
          class="connection-diagnostics__dot"
          :class="{
            'connection-diagnostics__dot--on': sse.connected,
            'connection-diagnostics__dot--neutral': sse.status !== 'error',
            'connection-diagnostics__dot--error': sse.status === 'error',
          }"
          aria-hidden="true"
        />
        {{ sseStateLabel }}
      </strong>

      <span>心跳次数</span>
      <strong data-testid="connection-sse-heartbeats">{{ sse.heartbeatCount }}</strong>

      <span>最近心跳</span>
      <strong>{{
        sse.lastHeartbeatAt !== null ? formatRelativeTime(sse.lastHeartbeatAt) : '—'
      }}</strong>

      <template v-if="sse.lastError !== null">
        <span>最近错误</span>
        <strong class="status-bad">{{ sse.lastError }}</strong>
      </template>

      <span>token 流</span>
      <strong data-testid="connection-token-status">{{
        tokenDiagnostics === null ? '未选择会话' : tokenDiagnostics.status
      }}</strong>

      <template v-if="tokenDiagnostics !== null">
        <span>token 心跳</span>
        <strong>{{ tokenDiagnostics.heartbeatCount }}</strong>

        <span>最近事件</span>
        <strong>{{
          tokenDiagnostics.lastEventAt !== null
            ? formatRelativeTime(tokenDiagnostics.lastEventAt)
            : '—'
        }}</strong>
      </template>

      <span>版本协商</span>
      <strong class="mono">{{ mode }} · wire v{{ wireVersion }}</strong>
    </div>
  </section>
</template>

<style scoped>
.connection-diagnostics {
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface);
  padding: 12px;
}

.connection-diagnostics h3 {
  margin: 0 0 10px;
  color: var(--on-surface);
  font-size: var(--fs-small);
}

.connection-diagnostics__grid {
  display: grid;
  grid-template-columns: minmax(5rem, auto) minmax(0, 1fr);
  gap: 8px 12px;
  align-items: baseline;
  font-size: var(--fs-small);
}

.connection-diagnostics__grid > span {
  color: var(--on-surface-variant);
}

.connection-diagnostics__grid strong {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.connection-diagnostics__dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 6px;
  border-radius: 50%;
  background: var(--on-surface-variant);
  vertical-align: 1px;
}

.connection-diagnostics__dot--on {
  background: var(--on-surface-variant);
}

.connection-diagnostics__dot--neutral {
  background: var(--on-surface-variant);
}

.connection-diagnostics__dot--error,
.status-bad {
  color: var(--error);
}

.connection-diagnostics__dot--error {
  background: var(--error);
}

.mono {
  font-family: var(--font-mono);
}
</style>
