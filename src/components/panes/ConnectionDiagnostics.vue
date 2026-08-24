<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { getGlobalHealth } from '../../api/resources'
import type { TokenStreamDiagnostics } from '../../composables/useRightPane'
import type { WorkspaceSsePresentation } from '../../features/workspace/useWorkspacePresentation'
import { formatCompactRelative } from '../../utils/time'

const props = defineProps<{
  sse: WorkspaceSsePresentation
  tokenDiagnostics: TokenStreamDiagnostics | null
}>()

const sseStateLabel = computed(() => {
  if (props.sse.connected) return '已连接'
  return props.sse.status === 'connecting' ? '连接中' : '错误'
})

/* 主题切换已迁出至 SystemSettings（连接弹窗第三段「系统设置」）。 */

const TOKEN_STATUS_LABELS: Record<string, string> = {
  connected: '已连接',
  connecting: '连接中',
  idle: '空闲',
  error: '错误',
}

const tokenStateLabel = computed(() => {
  if (props.tokenDiagnostics === null) return '未选择会话'
  return TOKEN_STATUS_LABELS[props.tokenDiagnostics.status] ?? props.tokenDiagnostics.status
})

/** 上游 opencode 版本（诊断性：popover 打开时拉一次，失败降级 '-'）。 */
const opencodeVersion = ref<string | null>(null)

onMounted(async () => {
  try {
    opencodeVersion.value = (await getGlobalHealth()).version
  } catch {
    opencodeVersion.value = null
  }
})

/** 连接新鲜度后缀：connected 时拼接在状态后——<60s → "@now"；更久 → "@N sec/min/hr ago"。 */
function freshnessSuffix(ts: number | null): string {
  if (ts === null) return ''
  if (Date.now() - ts < 60_000) return '@now'
  return `@${formatCompactRelative(ts)} ago`
}

const sseFreshness = computed(() =>
  props.sse.connected ? freshnessSuffix(props.sse.lastEventAt) : '',
)
const tokenFreshness = computed(() =>
  props.tokenDiagnostics !== null && props.tokenDiagnostics.status === 'connected'
    ? freshnessSuffix(props.tokenDiagnostics.lastEventAt)
    : '',
)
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
        <span data-testid="connection-sse-state">{{ sseStateLabel }}</span>
        <span v-if="sseFreshness" class="connection-diagnostics__fresh">{{ sseFreshness }}</span>
      </strong>

      <template v-if="sse.lastError !== null">
        <span>最近错误</span>
        <strong class="status-bad truncate-single">{{ sse.lastError }}</strong>
      </template>

      <span>会话 SSE</span>
      <strong class="truncate-single" data-testid="connection-token-status">
        <span
          class="connection-diagnostics__dot"
          :class="{
            'connection-diagnostics__dot--success':
              tokenDiagnostics?.status === 'connected',
            'connection-diagnostics__dot--info': tokenDiagnostics?.status === 'connecting',
            'connection-diagnostics__dot--error': tokenDiagnostics?.status === 'error',
          }"
          aria-hidden="true"
        />
        <span>{{ tokenStateLabel }}</span>
        <span v-if="tokenFreshness" class="connection-diagnostics__fresh">{{ tokenFreshness }}</span>
      </strong>

      <span>协议版本</span>
      <strong class="mono truncate-single">slim v4</strong>

      <span>opencode</span>
      <strong class="mono truncate-single" data-testid="connection-opencode-version">{{
        opencodeVersion ?? '-'
      }}</strong>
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

/* 新鲜度后缀（@now / @N sec ago）——弱化为次要信息 */
.connection-diagnostics__fresh {
  margin-left: var(--sp-2);
  color: var(--on-surface-variant);
  font-weight: var(--fw-regular);
}

/* 主题切换样式已随 .connection-diagnostics__theme-toggle 迁出至 SystemSettings。 */

.mono {
  font-family: var(--font-mono);
}
</style>
