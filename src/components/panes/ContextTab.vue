<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SessionSkeleton } from '../../api/protocol'
import type { ContextUsage } from './UsageRing.vue'
import { narrowSessionModel } from '../../utils/model'
import { getSessionSkeleton } from '../../api/endpoints'
import { useModelCatalog } from '../../composables/useModelCatalog'

const props = defineProps<{
  session: SessionSkeleton | null
  contextUsage?: ContextUsage | null
  /** 会话列表页级降级（v4-adoption T1：MainShell→RightPane 透传；T3 ContextTab 权威化消费）。 */
  sessionPageDegraded?: boolean
}>()

function stringField(source: Record<string, unknown> | null, key: string): string | null {
  const value = source?.[key]
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

const sessionRecord = computed<Record<string, unknown> | null>(() => props.session ?? null)
const sessionName = computed(() => {
  const title = stringField(sessionRecord.value, 'title')
  return title ?? props.session?.id.slice(0, 8) ?? '—'
})
const sessionAgent = computed(() => stringField(sessionRecord.value, 'agent') ?? '—')
const sessionModel = computed(
  () =>
    narrowSessionModel(sessionRecord.value?.modelID) ??
    narrowSessionModel(sessionRecord.value?.model) ??
    '—',
)

const contextUsage = computed(() => props.contextUsage ?? null)
const numberFormatter = new Intl.NumberFormat('en-US')
const formatNumber = (value: number) => numberFormatter.format(value)

/* ------------------------------------------------------------------------- *
 * T3（v4-adoption Task 3 / B3）：tokens 权威化。
 * - 五列 = input/output/reasoning/cache_read/cache_write；null=显式归零（T1 协议语义）；
 *   undefined/非有限/负数 = 列缺失（不完整）。
 * - skeleton 五列完整且 !partial && !sessionPageDegraded → 五列和=权威总量；
 *   否则单查 getSessionSkeleton（v4 single projection，经 modeGet 自动 ?v=4）
 *   拿 canonical 五列（平铺 tokens_* 列）；单查失败或不完整 → 已知值并集求和
 *   + 「数据不完整」标记。
 * ------------------------------------------------------------------------- */
const TOKEN_COLUMN_KEYS = ['input', 'output', 'reasoning', 'cache_read', 'cache_write'] as const
type TokenColumnKey = (typeof TOKEN_COLUMN_KEYS)[number]
interface TokenRead {
  known: Partial<Record<TokenColumnKey, number>>
  complete: boolean
}

function isKnownTokenValue(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0)
}

function emptyTokenRead(): TokenRead {
  return { known: {}, complete: true }
}

/** 兼容两种形态：T1 列表投影的 tokenColumns 嵌套列 / v4 single projection 平铺 tokens_* 列。 */
function readTokenColumns(source: SessionSkeleton | null): TokenRead {
  const known: Partial<Record<TokenColumnKey, number>> = {}
  let complete = true
  const record = source as Record<string, unknown> | null
  const nested = record?.['tokenColumns']
  const nestedRecord =
    typeof nested === 'object' && nested !== null && !Array.isArray(nested)
      ? (nested as Record<string, unknown>)
      : null
  for (const key of TOKEN_COLUMN_KEYS) {
    const raw =
      nestedRecord !== null && key in nestedRecord ? nestedRecord[key] : record?.[`tokens_${key}`]
    if (!isKnownTokenValue(raw)) {
      complete = false
      continue
    }
    known[key] = raw ?? 0 // null = 显式归零
  }
  return { known, complete }
}

function sumKnown(read: TokenRead): number {
  let total = 0
  for (const key of TOKEN_COLUMN_KEYS) {
    const value = read.known[key]
    if (value !== undefined) total += value
  }
  return total
}

/** 已知值并集（单查结果覆盖同列）；并集后仍缺列 → 不完整。 */
function mergeTokenReads(a: TokenRead, b: TokenRead): TokenRead {
  const known: Partial<Record<TokenColumnKey, number>> = { ...a.known }
  let complete = true
  for (const key of TOKEN_COLUMN_KEYS) {
    if (b.known[key] !== undefined) known[key] = b.known[key]
    if (known[key] === undefined) complete = false
  }
  return { known, complete }
}

const skeletonRead = computed(() => readTokenColumns(props.session))
const skeletonAuthoritative = computed(
  () =>
    props.session !== null &&
    skeletonRead.value.complete &&
    props.session.partial !== true &&
    props.sessionPageDegraded !== true,
)

/** 单查结果（按 session id 锚定；失败也锚定=已尝试，不重复单查同一 id）。 */
const fetchedRead = ref<{ id: string; read: TokenRead } | null>(null)
let fetchInFlightFor: string | null = null

watch(
  [() => props.session, skeletonAuthoritative],
  () => {
    const session = props.session
    if (session === null) {
      fetchedRead.value = null
      fetchInFlightFor = null
      return
    }
    if (skeletonAuthoritative.value) return
    if (fetchedRead.value?.id === session.id || fetchInFlightFor === session.id) return
    fetchInFlightFor = session.id
    const sid = session.id
    void getSessionSkeleton(sid, { directory: session.directory }).then(
      (single) => {
        if (fetchInFlightFor === sid) fetchInFlightFor = null
        if (props.session?.id !== sid) return
        fetchedRead.value = { id: sid, read: readTokenColumns(single) }
      },
      () => {
        if (fetchInFlightFor === sid) fetchInFlightFor = null
        if (props.session?.id !== sid) return
        fetchedRead.value = { id: sid, read: emptyTokenRead() }
      },
    )
  },
  { immediate: true },
)

const mergedRead = computed(() => {
  const fetched = fetchedRead.value
  return mergeTokenReads(
    skeletonRead.value,
    fetched !== null && fetched.id === props.session?.id ? fetched.read : emptyTokenRead(),
  )
})
const tokenTotal = computed(() => {
  if (props.session === null) return null
  return sumKnown(skeletonAuthoritative.value ? skeletonRead.value : mergedRead.value)
})
const tokenIncompleteMarker = computed(
  () => props.session !== null && !skeletonAuthoritative.value && !mergedRead.value.complete,
)

/* 模型 limit 仍走 useModelCatalog（目录跟随会话资源目录；按需 ensure）算百分比。 */
const catalogDirectory = computed(() => props.session?.directory ?? '')
const catalog = useModelCatalog(catalogDirectory)
watch(
  catalogDirectory,
  (directory) => {
    if (directory !== '') catalog.ensure()
  },
  { immediate: true },
)
const modelLimit = computed(() => {
  const target = sessionModel.value
  if (target === '—') return null
  for (const provider of catalog.providers.value) {
    const hit = provider.models.find((entry) => entry.id === target)
    // v4 投影模型元数据可不带 limit（上下文上限未知）→ 只显 token 数。
    if (hit) return hit.limit?.context ?? null
  }
  return null
})
const tokenTotalText = computed(() => {
  const total = tokenTotal.value
  if (total === null) return '—'
  const limit = modelLimit.value
  if (limit === null || !Number.isFinite(limit) || limit <= 0) return formatNumber(total)
  return `${formatNumber(total)} / ${formatNumber(limit)}（${Math.round((total / limit) * 100)}%）`
})
</script>

<template>
  <div class="context-tab">
    <section class="context-card context-session-card">
      <h3>会话信息</h3>
      <div class="context-kv-grid">
        <span>会话名称</span>
        <strong data-testid="context-session-name">{{ sessionName }}</strong>
        <span>会话 ID</span>
        <strong data-testid="context-session-id">{{ session?.id ?? '—' }}</strong>
        <span>agent</span>
        <strong data-testid="context-session-agent">{{ sessionAgent }}</strong>
        <span>模型</span>
        <strong data-testid="context-session-model">{{ sessionModel }}</strong>
        <span class="context-usage-label">上下文长度</span>
        <strong v-if="contextUsage" data-testid="context-usage-text">
          {{ formatNumber(contextUsage.tokens.total) }} / {{ formatNumber(contextUsage.limit) }}
        </strong>
        <strong v-else data-testid="context-usage-missing">—</strong>
        <span class="context-usage-label">tokens 总量</span>
        <strong data-testid="context-token-total">{{ tokenTotalText }}<span v-if="tokenIncompleteMarker" data-testid="context-token-partial">（数据不完整）</span></strong>
      </div>
    </section>
  </div>
</template>

<style scoped>
.context-tab {
  display: grid;
  gap: 10px;
  padding: 12px;
}

.context-card {
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface);
  padding: 12px;
}

.context-card h3 {
  margin: 0 0 10px;
  color: var(--on-surface);
  font-size: var(--fs-small);
}

.context-kv-grid {
  display: grid;
  grid-template-columns: minmax(5rem, auto) minmax(0, 1fr);
  gap: 7px 10px;
  align-items: baseline;
  font-size: var(--fs-small);
}

.context-kv-grid > span {
  color: var(--on-surface-variant);
}

.context-kv-grid > strong {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--on-surface);
  text-align: right;
}

.context-usage-label {
  align-self: start;
  padding-top: 4px;
}
</style>
