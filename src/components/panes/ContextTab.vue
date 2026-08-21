<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SessionSkeleton } from '../../api/protocol'
import type { ContextUsage } from './UsageRing.vue'
import type { MessageTokenUsage } from '../chat/ChatMessageList.vue'
import type { TodoSnapshot } from '../../chat/todoState'
import { getSessionSkeleton } from '../../api/endpoints'
import { directoryColor } from '../../composables/useDirectoryColor'
import { copyText } from '../../utils/clipboard'
import { formatTokens } from '../../utils/formatTokens'
import { IconContentCopy } from '../chat/icons'

/**
 * ChatView lastRequestTokens expose 的镜像形状（结构一致；MainShell/RightPane
 * 透传链接线在独立车道）。tokens=最后一条 tokens.total>0 的 assistant 消息
 * 的完整 MessageTokenUsage 分解；model/agent 供「最近消息」区标注（⑥⑦：
 * agent/模型是最近一次消息的属性，非会话属性）。
 * agent 为扩展字段：ChatView 侧 expose 由车道 A 接线，缺省视为未知（不渲染）。
 */
interface LastRequestTokensSample {
  tokens: MessageTokenUsage
  model: string | null
  providerID: string | null
  agent?: string | null
}

const props = defineProps<{
  session: SessionSkeleton | null
  contextUsage?: ContextUsage | null
  /** 会话列表页级降级（v4-adoption T1：MainShell→RightPane 透传；T3 ContextTab 权威化消费）。 */
  sessionPageDegraded?: boolean
  /** 最近一次请求的 token 分解（右栏明细区数据源）；缺省/null → 显示占位提示。 */
  lastRequestTokens?: LastRequestTokensSample | null
  /** 待办快照（由后续车道从 contextMessages 提取并传入）。 */
  todos?: TodoSnapshot | null
}>()

const emit = defineEmits<{
  /** T2（#12）：toast 带 variant 语义（success/error 等经 RightPane 转发 MainShell）。 */
  toast: [message: string, variant?: 'info' | 'success' | 'warning' | 'error']
}>()

const contextUsage = computed(() => props.contextUsage ?? null)
const numberFormatter = new Intl.NumberFormat('en-US')
const formatNumber = (value: number) => numberFormatter.format(value)

/** 项目 hash 色注入（待办 busy 环 ✓ 高亮同源；目录缺省回退默认色）。 */
const hashStyle = computed(() => {
  const dir = props.session?.directory?.trim()
  if (!dir) return undefined
  const hash = directoryColor(dir)
  return { '--spin-tint': hash, '--todo-accent': hash }
})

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

/* ⑥⑦：tokens 总量只显 total——不做与模型上下文上限的 limit 比对（用户反馈：
 * Token 只需区分输入/输出等维度；modelLimit/useModelCatalog 链随之从本组件
 * 移除，UsageRing 的 contextUsage 数据链不受影响）。 */
const tokenTotalText = computed(() => {
  const total = tokenTotal.value
  return total === null ? '-' : formatTokens(total)
})

/* ------------------------------------------------------------------------- *
 * #11（ux-batch-d Task 3）：会话信息 token 分项。五行固定顺序；列缺失
 * （undefined）该行不渲染；null 已被 readTokenColumns 归零为 0（恒显 0）。
 * ------------------------------------------------------------------------- */
const TOKEN_ROWS: Array<[TokenColumnKey, string]> = [
  ['input', '输入'], ['output', '输出'], ['reasoning', '推理'],
  ['cache_read', '缓存读'], ['cache_write', '缓存写']]
const tokenRows = computed(() =>
  TOKEN_ROWS.filter(([k]) => mergedRead.value.known[k] !== undefined)
    .map(([k, label]) => ({ label, value: formatTokens(mergedRead.value.known[k]!) })))

/* ------------------------------------------------------------------------- *
 * 「最近消息」（原「最近请求」，⑥⑦ 升级）token 分解区（ocdroid ListItem kv
 * 风格：label 灰、value 加粗右对齐）。六行=输入/缓存读/缓存写/推理/输出/合计；
 * 值为 0 或缺省的行隐藏，唯输入与合计恒显（无数据显示 —）。样本缺省 → 整区
 * 显示「暂无请求数据」。agent/model 为最近一次消息属性，在卡片标题处标注。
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
      text: row.value === undefined ? '-' : formatNumber(row.value),
    }))
})

const requestBreakdownModelText = computed(() => {
  const model = props.lastRequestTokens?.model ?? null
  return model !== null && model !== '' ? model : null
})

/** 最近消息的模型标识优先采用完整 modelID，否则由 providerID/model 组成。 */
const requestProviderModelText = computed(() => {
  const sample = props.lastRequestTokens
  const model = sample?.model?.trim() || null
  const providerID = sample?.providerID?.trim() || null
  if (model?.includes('/')) return model
  return [providerID, model].filter((value): value is string => value !== null).join('/') || null
})

/* ------------------------------------------------------------------------- *
 * 复制会话 ID（需求⑤b）
 * ------------------------------------------------------------------------- */
async function handleCopySessionId(): Promise<void> {
  const id = props.session?.id
  if (!id) return
  const ok = await copyText(id)
  // T2（#12）：复制结果带 variant（MainShell toast 配色）。
  if (ok) emit('toast', '会话 ID 已复制', 'success')
  else emit('toast', '复制失败', 'error')
}

/* ------------------------------------------------------------------------- *
 * Todo 卡数据（需求①）
 * ------------------------------------------------------------------------- */
const todoCompletedText = computed(() => {
  const t = props.todos
  if (!t) return ''
  return `待办 · ${t.completed}/${t.items.length}`
})

/** ⑥⑦：最近一次消息的 agent 标注（车道 A 接线 ChatView expose 前缺省不渲染）。 */
const requestBreakdownAgentText = computed(() => {
  const agent = props.lastRequestTokens?.agent ?? null
  return typeof agent === 'string' && agent !== '' ? agent : null
})
</script>

<template>
  <div class="context-tab" :style="hashStyle">
    <section class="context-card context-session-card">
      <h3>会话信息</h3>
      <div class="context-kv-grid">
        <span class="context-session-id-label">
          会话 ID
          <button
            v-if="session?.id"
            type="button"
            class="context-copy-btn"
            data-testid="context-session-id-copy"
            aria-label="复制会话 ID"
            :title="'复制会话 ID'"
            @click="handleCopySessionId"
          >
            <IconContentCopy :size="14" />
          </button>
        </span>
        <strong data-testid="context-session-id">{{ session?.id ?? '-' }}</strong>
        <span class="context-usage-label">上下文长度</span>
        <strong v-if="contextUsage" data-testid="context-usage-text">
          {{ formatTokens(contextUsage.tokens.total) }} / {{ formatTokens(contextUsage.limit) }}
        </strong>
        <strong v-else data-testid="context-usage-missing">-</strong>
        <span class="context-usage-label">tokens 总量</span>
        <strong data-testid="context-token-total">{{ tokenTotalText }}<span v-if="tokenIncompleteMarker" data-testid="context-token-partial">（数据不完整）</span></strong>
        <!-- #11：token 分项（与总量同一区块；列缺失的行不渲染）。 -->
        <div v-if="tokenRows.length > 0" class="ctx-tokens" data-testid="context-token-breakdown">
          <dl class="ctx-tokens__rows">
            <template v-for="r in tokenRows" :key="r.label">
              <dt>{{ r.label }}</dt>
              <dd>{{ r.value }}</dd>
            </template>
          </dl>
        </div>
      </div>
    </section>

    <section
      v-if="todos"
      class="context-card context-todo-card"
      data-testid="context-todo-card"
    >
      <h3>{{ todoCompletedText }}</h3>
      <ul class="context-todo-list">
        <li
          v-for="(item, i) in todos.items"
          :key="i"
          class="context-todo-item"
          :class="{ 'context-todo-item--done': item.status === 'completed' }"
        >
          <span class="context-todo-icon" aria-hidden="true">
            <span v-if="item.status === 'completed'" class="context-todo-check">✓</span>
            <span v-else-if="item.status === 'in_progress'" class="spinner" />
            <span v-else class="context-todo-circle" />
          </span>
          <span class="context-todo-text">{{ item.content }}</span>
        </li>
      </ul>
    </section>

    <section
      v-if="requestBreakdownRows !== null"
      class="context-card context-request-card"
      data-testid="context-request-card"
    >
      <h3>
        <!-- ⑥⑦：agent/模型是「最近一次消息」的属性——标题改「最近消息」，agent/model
             均从 lastRequestTokens 数据源标注（agent 字段由车道 A 扩展 ChatView expose）。 -->
        最近消息
        <span
          v-if="requestBreakdownAgentText !== null"
          class="context-request-model"
          data-testid="context-request-agent"
        >{{ requestBreakdownAgentText }}</span>
        <span
          v-if="requestBreakdownModelText !== null"
          class="context-request-model"
          data-testid="context-request-model"
        >{{ requestBreakdownModelText }}</span>
      </h3>
      <p
        v-if="requestProviderModelText !== null"
        class="context-request-provider-model"
        data-testid="context-request-provider-model"
      >{{ requestProviderModelText }}</p>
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
  --context-kv-line-height: 1.5;
  --context-kv-row-min-height: 30px;
  --context-kv-row-gap: 6px;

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
  column-gap: 10px;
  row-gap: var(--context-kv-row-gap);
  align-items: center;
  font-size: var(--fs-small);
}

.context-kv-grid > span,
.context-kv-grid > strong {
  display: flex;
  align-items: center;
  min-height: var(--context-kv-row-min-height);
  line-height: var(--context-kv-line-height);
}

.context-kv-grid > span {
  color: var(--on-surface-variant);
}

.context-kv-grid > strong {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--on-surface);
  text-align: right;
  font-variant-numeric: tabular-nums;
  justify-content: flex-end;
}

[data-testid='context-session-id'] {
  font-family: var(--font-mono);
}

/* #11：token 分项列表——挂在 kv 网格内、跨双列，与 tokens 总量同区块。 */
.ctx-tokens {
  grid-column: 1 / -1;
}

.ctx-tokens__rows {
  display: grid;
  grid-template-columns: auto 1fr;
  column-gap: var(--sp-2);
  row-gap: var(--context-kv-row-gap);
  font-size: 12px;
  margin: 0;
}

.ctx-tokens__rows dt,
.ctx-tokens__rows dd {
  display: flex;
  align-items: center;
  min-height: var(--context-kv-row-min-height);
  line-height: var(--context-kv-line-height);
}

.ctx-tokens__rows dt {
  color: var(--on-surface-variant);
}

.ctx-tokens__rows dd {
  margin: 0;
  text-align: right;
  color: var(--on-surface);
  font-variant-numeric: tabular-nums;
  justify-content: flex-end;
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

/* 最近消息正文首行：用标签色轻度强调实际使用的供应商/模型。 */
.context-request-provider-model {
  min-height: var(--context-kv-row-min-height);
  margin: 0 0 var(--context-kv-row-gap);
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
  font-weight: 600;
  line-height: var(--context-kv-line-height);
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

/* 会话 ID 标签和复制按钮共享统一行高。 */
.context-session-id-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.context-copy-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--on-surface-variant);
  cursor: pointer;
  padding: 0;
}
.context-copy-btn:hover {
  background: var(--surface-hover);
  color: var(--on-surface);
}

/* Todo 卡 */
.context-todo-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.context-todo-item {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: var(--fs-small);
  line-height: 1.4;
}

.context-todo-item--done .context-todo-text {
  color: var(--on-surface-variant);
  text-decoration: line-through;
}

.context-todo-icon {
  flex: none;
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 2px;
}

.context-todo-check {
  color: var(--todo-accent, var(--state-success-fg));
  font-size: 14px;
  font-weight: bold;
}

.context-todo-circle {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid var(--outline);
}

.context-todo-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--on-surface);
}
</style>
