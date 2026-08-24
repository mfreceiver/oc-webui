<script setup lang="ts">
import { computed } from 'vue'
import { formatTokens } from '../../utils/formatTokens'

export interface UsageTokenDetails {
  total: number
  input?: number
  output?: number
  reasoning?: number
  cache?: {
    read?: number
    write?: number
  }
}

export interface ContextUsage {
  tokens: UsageTokenDetails
  limit: number
  /**
   * 分母为估算值（临时兜底：sidecar 4.2.0 providers v4 投影剥掉 limit 字段——
   * 同 provider max / 200k 常量兜底）→ tooltip/title/aria 对估算值显示「约」。
   */
  estimated?: boolean
}

const props = defineProps<{
  usage?: UsageTokenDetails | null
  limit?: number | null
  compact?: boolean
  /** 分母为估算值 → 无障碍文案/悬浮提示带「约」前缀（ChatView 兜底路径透传）。 */
  estimated?: boolean
}>()

const detailFormatter = new Intl.NumberFormat('zh-CN')
const radius = 42
const circumference = 2 * Math.PI * radius

const hasValidUsage = computed(
  () =>
    props.usage !== null &&
    props.usage !== undefined &&
    typeof props.limit === 'number' &&
    Number.isFinite(props.limit) &&
    props.limit > 0,
)
const ratio = computed(() => {
  const usage = props.usage
  const limit = props.limit
  return usage !== null && usage !== undefined && typeof limit === 'number' && Number.isFinite(limit) && limit > 0
    ? Math.max(0, usage.total / limit)
    : 0
})
const displayRatio = computed(() => Math.min(ratio.value, 1))
const percentage = computed(() => Math.round(ratio.value * 100))
const level = computed(() => {
  if (ratio.value < 0.25) return 'low'
  if (ratio.value < 0.5) return 'medium'
  if (ratio.value < 0.75) return 'high'
  return 'critical'
})
const dashOffset = computed(() => circumference * (1 - displayRatio.value))

const details = computed(() => {
  const rows: Array<{ label: string; value: number; testid: string }> = [
    { label: 'total / limit', value: props.usage?.total ?? 0, testid: 'usage-total' },
  ]
  if (props.usage?.input !== undefined)
    rows.push({ label: 'input', value: props.usage.input, testid: 'usage-input' })
  if (props.usage?.output !== undefined)
    rows.push({ label: 'output', value: props.usage.output, testid: 'usage-output' })
  if (props.usage?.reasoning !== undefined)
    rows.push({ label: 'reasoning', value: props.usage.reasoning, testid: 'usage-reasoning' })
  if (props.usage?.cache?.read !== undefined)
    rows.push({ label: 'cache read', value: props.usage.cache.read, testid: 'usage-cache-read' })
  if (props.usage?.cache?.write !== undefined)
    rows.push({ label: 'cache write', value: props.usage.cache.write, testid: 'usage-cache-write' })
  return rows
})

function formatDetail(label: string, value: number): string {
  return label === 'total / limit'
    ? `${formatTokens(value)} / ${formatTokens(props.limit ?? 0)}`
    : detailFormatter.format(value)
}
</script>

<template>
  <div
    data-testid="usage-ring"
    class="usage-ring"
    :class="{ 'usage-ring--compact': compact, 'usage-ring--empty': !hasValidUsage }"
    :data-level="level"
    :role="hasValidUsage ? 'meter' : undefined"
    :title="
      hasValidUsage
        ? `上下文 ${formatTokens(usage!.total)} / ${formatTokens(limit!)}${estimated ? '（约' : ' ('}${percentage}%${estimated ? '，估算分母）' : ')'}`
        : '上下文用量不可用'
    "
    :aria-label="
      hasValidUsage
        ? `上下文用量 ${estimated ? '约 ' : ''}${percentage}%`
        : '上下文用量不可用'
    "
    aria-valuemin="0"
    :aria-valuemax="hasValidUsage ? (limit ?? undefined) : undefined"
    :aria-valuenow="hasValidUsage ? usage?.total : undefined"
  >
    <div class="usage-ring__visual">
      <svg class="usage-ring__svg" viewBox="0 0 100 100" aria-hidden="true">
        <circle data-testid="usage-ring-circle" class="usage-ring__track" cx="50" cy="50" :r="radius" />
        <circle
          data-testid="usage-ring-circle"
          class="usage-ring__progress"
          cx="50"
          cy="50"
          :r="radius"
          :stroke-dasharray="circumference"
          :stroke-dashoffset="dashOffset"
        />
      </svg>
    </div>

    <dl v-if="!compact" class="usage-ring__details">
      <div v-for="row in details" :key="row.label" class="usage-ring__detail">
        <dt>{{ row.label }}</dt>
        <dd :data-testid="row.testid">{{ formatDetail(row.label, row.value) }}</dd>
      </div>
    </dl>
  </div>
</template>

<style scoped>
.usage-ring {
  --usage-color: var(--primary);
  display: grid;
  grid-template-columns: 3.25rem minmax(0, 1fr);
  gap: var(--sp-3);
  align-items: center;
  width: 100%;
}

.usage-ring--compact {
  display: block;
  width: var(--icon-md);
}

.usage-ring--compact .usage-ring__visual {
  width: var(--icon-md);
  height: var(--icon-md);
}

.usage-ring--compact .usage-ring__track,
.usage-ring--compact .usage-ring__progress {
  stroke-width: 10;
}

.usage-ring[data-level="low"] {
  --usage-color: var(--usage-low-fg);
}

.usage-ring[data-level="medium"] {
  --usage-color: var(--usage-medium-fg);
}

.usage-ring[data-level="high"] {
  --usage-color: var(--usage-high-fg);
}

.usage-ring[data-level="critical"] {
  --usage-color: var(--usage-critical-fg);
}

.usage-ring__visual {
  position: relative;
  display: grid;
  place-items: center;
  aspect-ratio: 1;
}

.usage-ring__svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
}

.usage-ring__track,
.usage-ring__progress {
  fill: none;
  stroke-width: 8;
}

.usage-ring__track {
  /* 未用满占位：用量色低透明度——浅/深主题都可辨认为圆环而非扇形。 */
  stroke: color-mix(in srgb, var(--usage-color) 18%, transparent);
}

.usage-ring__progress {
  stroke: var(--usage-color);
  stroke-linecap: round;
  transition: stroke-dashoffset var(--dur-quick) ease;
}

.usage-ring__details {
  display: grid;
  gap: var(--sp-1);
  min-width: 0;
  margin: 0;
}

.usage-ring__detail {
  display: flex;
  justify-content: space-between;
  gap: var(--sp-2);
  font-size: var(--fs-caption);
}

.usage-ring__detail dt {
  color: var(--on-surface-variant);
}

.usage-ring__detail dd {
  margin: 0;
  color: var(--on-surface);
  font-variant-numeric: tabular-nums;
}
</style>
