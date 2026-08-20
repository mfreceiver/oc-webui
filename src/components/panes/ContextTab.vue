<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SessionSkeleton } from '../../api/protocol'
import type { ContextUsage } from './UsageRing.vue'
import type { MessageTokenUsage } from '../chat/ChatMessageList.vue'
import { narrowSessionModel } from '../../utils/model'
import { getSessionSkeleton } from '../../api/endpoints'
import { useModelCatalog } from '../../composables/useModelCatalog'

/**
 * ChatView lastRequestTokens expose 的镜像形状（结构一致；MainShell/RightPane
 * 透传链接线在独立车道）。tokens=最后一条 tokens.total>0 的 assistant 消息
 * 的完整 MessageTokenUsage 分解；model 供分区标注。
 */
interface LastRequestTokensSample {
  tokens: MessageTokenUsage
  model: string | null
  providerID: string | null
}

const props = defineProps<{
  session: SessionSkeleton | null
  contextUsage?: ContextUsage | null
  /** 会话列表页级降级（v4-adoption T1：MainShell→RightPane 透传；T3 ContextTab 权威化消费）。 */
  sessionPageDegraded?: boolean
  /** 最近一次请求的 token 分解（右栏明细区数据源）；缺省/null → 显示占位提示。 */
  lastRequestTokens?: LastRequestTokensSample | null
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

/* ------------------------------------------------------------------------- *
 * 「最近请求」token 分解区（ocdroid ListItem kv 风格：label 灰、value 加粗
 * 右对齐）。六行=输入/缓存读/缓存写/推理/输出/合计；值为 0 或缺省的行隐藏，
 * 唯输入与合计恒显（无数据显示 —）。样本缺省 → 整区显示「暂无请求数据」。
 * ------------------------------------------------------------------------- */
interface RequestBreakdownRow {
  key: string
  label: string
  testid: string
  /** undefined=字段缺失；恒显行缺失时显示 —。 */
  value: number | undefined
  text: string
}

const requestBreakdownRows = computed<RequestBreakdownRow[] | null>(() => {
  const sample = props.lastRequestTokens ?? null
  if (sample === null) return null
  const tokens = sample.tokens
  const defs: Array<{
    key: string
    label: string
    testid: string
    value: number | undefined
    /** 恒显行：值为 0/缺省也保留（缺省显示 —）；其余行 0/缺省即隐藏。 */
    always: boolean
  }> = [
    { key: 'input', label: '输入', testid: 'context-request-input', value: tokens.input, always: true },
    { key: 'cache-read', label: '缓存读', testid: 'context-request-cache-read', value: tokens.cache?.read, always: false },
    { key: 'cache-write', label: '缓存写', testid: 'context-request-cache-write', value: tokens.cache?.write, always: false },
    { key: 'reasoning', label: '推理', testid: 'context-request-reasoning', value: tokens.reasoning, always: false },
    { key: 'output', label: '输出', testid: 'context-request-output', value: tokens.output, always: false },
    { key: 'total', label: '合计', testid: 'context-request-total', value: tokens.total, always: true },
  ]
  return defs
    .filter((row) => row.always || (row.value !== undefined && row.value > 0))
    .map((row) => ({
      key: row.key,
      label: row.label,
      testid: row.testid,
      value: row.value,
      text: row.value === undefined ? '—' : formatNumber(row.value),
    }))
})

const requestBreakdownModelText = computed(() => {
  const model = props.lastRequestTokens?.model ?? null
  return model !== null && model !== '' ? model : null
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

    <section
      v-if="requestBreakdownRows !== null"
      class="context-card context-request-card"
      data-testid="context-request-card"
    >
      <h3>
        最近请求
        <span
          v-if="requestBreakdownModelText !== null"
          class="context-request-model"
          data-testid="context-request-model"
        >{{ requestBreakdownModelText }}</span>
      </h3>
      <div class="context-kv-grid context-request-grid">
        <template v-for="row in requestBreakdownRows" :key="row.key">
          <span>{{ row.label }}</span>
          <strong :data-testid="row.testid" class="context-request-value">{{ row.text }}</strong>
        </template>
      </div>
    </section>
    <p v-else class="context-request-empty" data-testid="context-request-empty">暂无请求数据</p>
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

/* 「最近请求」分区（ocdroid ListItem kv 风格）：model 标注灰、小号；
 * 值等宽数字（同 UsageRing tabular-nums 惯例）右对齐加粗。 */
.context-request-model {
  margin-left: 6px;
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
  font-weight: normal;
  overflow-wrap: anywhere;
}

.context-request-value {
  font-variant-numeric: tabular-nums;
}

.context-request-empty {
  margin: 0;
  padding: 0 2px;
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
}
</style>
