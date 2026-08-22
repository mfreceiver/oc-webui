<script setup lang="ts">
import { computed } from 'vue'
import type { TokenStreamDiagnostics } from '../../composables/useRightPane'
import type { SseState } from '../../sse/connect'
import { formatRelativeTime } from '../../utils/time'

const props = defineProps<{
  sse: SseState
  tokenDiagnostics: TokenStreamDiagnostics | null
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
      <strong class="truncate-single">
        <span
          class="connection-diagnostics__dot"
          :class="{
            'connection-diagnostics__dot--success': sse.connected,
            'connection-diagnostics__dot--info': !sse.connected && sse.status === 'connecting',
            'connection-diagnostics__dot--error': sse.status === 'error',
          }"
          aria-hidden="true"
        />
        {{ sseStateLabel }}
      </strong>

      <span>心跳次数</span>
      <strong class="truncate-single" data-testid="connection-sse-heartbeats">{{ sse.heartbeatCount }}</strong>

      <span>最近心跳</span>
      <strong class="truncate-single">{{
        sse.lastHeartbeatAt !== null ? formatRelativeTime(sse.lastHeartbeatAt) : '-'
      }}</strong>

      <template v-if="sse.lastError !== null">
        <span>最近错误</span>
        <strong class="status-bad truncate-single">{{ sse.lastError }}</strong>
      </template>

      <span>token 流</span>
      <strong class="truncate-single" data-testid="connection-token-status">{{
        tokenDiagnostics === null ? '未选择会话' : tokenDiagnostics.status
      }}</strong>

      <template v-if="tokenDiagnostics !== null">
        <span>token 心跳</span>
        <strong class="truncate-single">{{ tokenDiagnostics.heartbeatCount }}</strong>

        <span>最近事件</span>
        <strong class="truncate-single">{{
          tokenDiagnostics.lastEventAt !== null
            ? formatRelativeTime(tokenDiagnostics.lastEventAt)
            : '-'
        }}</strong>
      </template>

      <span>版本协商</span>
      <strong class="mono truncate-single">wire v4</strong>
    </div>
  </section>
</template>

<style scoped>
.connection-diagnostics {
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface);
  padding: var(--sp-3);
}

.connection-diagnostics h3 {
  margin: 0 0 var(--sp-3);
  color: var(--on-surface);
  font-size: var(--fs-small);
}

.connection-diagnostics__grid {
  display: grid;
  grid-template-columns: minmax(5rem, auto) minmax(0, 1fr);
  gap: var(--sp-2) var(--sp-3);
  align-items: baseline;
  font-size: var(--fs-small);
}

.connection-diagnostics__grid > span {
  color: var(--on-surface-variant);
}

/* grid strong 截断由全局 .truncate-single 提供（R6.2）。 */

.connection-diagnostics__dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: var(--sp-2);
  border-radius: 50%;
  background: var(--on-surface-variant);
  vertical-align: 1px;
}

.connection-diagnostics__dot--success {
  background: var(--state-success-fg);
}

.connection-diagnostics__dot--info {
  background: var(--state-info-fg);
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
