<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SessionSkeleton } from '../../api/protocol'
import type { ContextUsage } from './UsageRing.vue'
import type { MessageTokenUsage } from '../chat/ChatMessageList.vue'
import type { TodoSnapshot } from '../../chat/todoState'
import { getSessionSkeleton } from '../../api/endpoints'
import { directoryColor, paletteForegroundColor } from '../../composables/useDirectoryColor'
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
const numberFormatter = new Intl.NumberFormat('zh-CN')
const formatNumber = (value: number) => numberFormatter.format(value)

/** 项目 hash 色注入（待办 busy 环 ✓ 高亮同源；目录缺省回退默认色）。 */
const hashStyle = computed(() => {
  const dir = props.session?.directory?.trim()
  if (!dir) return undefined
  const hash = directoryColor(dir)
  const todoAccentLight = paletteForegroundColor(hash)
  return { '--spin-tint': hash, '--todo-accent': hash, '--todo-accent-light': todoAccentLight }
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

/** 单查结果按 directory + session id 锚定；失败也锚定=已尝试。 */
const fetchedRead = ref<{ key: string; read: TokenRead } | null>(null)
let fetchInFlightFor: string | null = null

function tokenReadKey(session: Pick<SessionSkeleton, 'directory' | 'id'>): string {
  return `${session.directory}\u0000${session.id}`
}

watch(
  [() => props.session, skeletonAuthoritative],
  () => {
    const session = props.session
    if (session === null) {
      fetchedRead.value = null
      fetchInFlightFor = null
      return
    }
    const key = tokenReadKey(session)
    if (skeletonAuthoritative.value) {
      if (fetchedRead.value?.key === key) fetchedRead.value = null
      return
    }
    if (fetchedRead.value?.key === key || fetchInFlightFor === key) return
    fetchInFlightFor = key
    const sid = session.id
    const directory = session.directory
    void getSessionSkeleton(sid, { directory }).then(
      (single) => {
        if (fetchInFlightFor === key) fetchInFlightFor = null
        if (props.session === null || skeletonAuthoritative.value || tokenReadKey(props.session) !== key) return
        fetchedRead.value = { key, read: readTokenColumns(single) }
      },
      () => {
        if (fetchInFlightFor === key) fetchInFlightFor = null
        if (props.session === null || skeletonAuthoritative.value || tokenReadKey(props.session) !== key) return
        fetchedRead.value = { key, read: emptyTokenRead() }
      },
    )
  },
  { immediate: true },
)

const mergedRead = computed(() => {
  const fetched = fetchedRead.value
  return mergeTokenReads(
    skeletonRead.value,
    fetched !== null && props.session !== null && fetched.key === tokenReadKey(props.session)
      ? fetched.read
      : emptyTokenRead(),
  )
})
const tokenTotal = computed(() => {
  if (props.session === null) return null
  return sumKnown(skeletonAuthoritative.value ? skeletonRead.value : mergedRead.value)
})
const tokenIncompleteMarker = computed(
  () => props.session !== null && !skeletonAuthoritative.value && !mergedRead.value.complete,
)

/* ⑥⑦：词元总量只显 total——不做与模型上下文上限的 limit 比对（用户反馈：
 * Token 只需区分输入/输出等维度；modelLimit/useModelCatalog 链随之从本组件
 * 移除，UsageRing 的 contextUsage 数据链不受影响）。 */
const tokenTotalText = computed(() => {
  const total = tokenTotal.value
  return total === null ? '-' : formatTokens(total)
})

/** 会话词元分项：缓存写不展示，缺列跳过，四项均缺失时不渲染。 */
const TOKEN_BREAKDOWN_KEYS: TokenColumnKey[] = ['input', 'cache_read', 'reasoning', 'output']
const tokenBreakdownText = computed(() => {
  const values = TOKEN_BREAKDOWN_KEYS
    .map((key) => mergedRead.value.known[key])
    .filter((value): value is number => value !== undefined)
  return values.length > 0 ? values.map(formatTokens).join(' / ') : null
})

/* ------------------------------------------------------------------------- *
 * 「最近消息」（原「最近请求」，⑥⑦ 升级）token 分解区（ocdroid ListItem kv
 * 风格：label 灰、value 加粗右对齐）。四行=输入/缓存读/推理/输出；值为 0 或
 * 缺省的行隐藏，唯输入恒显（无数据显示 —）。样本缺省 → 整区显示「暂无请求数据」。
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
    { key: 'reasoning', label: '推理', testid: 'context-request-reasoning', value: tokens.reasoning, always: false },
    { key: 'output', label: '输出', testid: 'context-request-output', value: tokens.output, always: false },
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
  // T2（#12）：复制结果带 variant（MainShell toast 配色）。
  // copyText 失败上抛（v5 契约，无 execCommand 回退），此处就地转 toast。
  try {
    await copyText(id)
    emit('toast', '会话 ID 已复制', 'success')
  } catch {
    emit('toast', '复制失败', 'error')
  }
}

/* ------------------------------------------------------------------------- *
 * Todo 卡数据（需求①）
 * ------------------------------------------------------------------------- */
const todoCompletedText = computed(() => {
  const t = props.todos
  if (!t) return ''
  return `待办 · ${t.completed}/${t.items.length}`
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
        <span class="context-usage-label">词元总量</span>
        <strong data-testid="context-token-total">{{ tokenTotalText }}<span v-if="tokenIncompleteMarker" data-testid="context-token-partial">（数据不完整）</span></strong>
        <template v-if="tokenBreakdownText !== null">
          <span>词元分项</span>
          <strong data-testid="context-token-breakdown">{{ tokenBreakdownText }}</strong>
        </template>
      </div>
      <p
        v-if="sessionPageDegraded === true"
        class="context-page-degraded"
        data-testid="context-page-degraded"
      >会话列表数据可能滞后</p>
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
      <h3>最近消息</h3>
      <div class="context-kv-grid context-request-grid">
        <template v-if="requestProviderModelText !== null">
          <span>模型</span>
          <strong data-testid="context-request-provider-model" class="context-request-value">{{ requestProviderModelText }}</strong>
        </template>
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
  --context-kv-line-height: var(--lh-body);
  --context-kv-row-min-height: 30px;
  --context-kv-row-gap: var(--sp-2);

  display: grid;
  gap: var(--sp-3);
  padding: var(--sp-3);
}

.context-card {
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface);
  padding: var(--sp-3);
}

.context-card h3 {
  margin: 0 0 var(--sp-3);
  color: var(--on-surface);
  font-size: var(--fs-small);
}

.context-kv-grid {
  display: grid;
  grid-template-columns: minmax(5rem, auto) minmax(0, 1fr);
  column-gap: var(--sp-3);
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

.context-request-value {
  font-variant-numeric: tabular-nums;
}

.context-request-empty {
  margin: 0;
  padding: 0 var(--sp-0);
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
}

/* v4 会话页降级（dbaux 回退窗口）——弱化常显提示，非告警级（同 chat-list__replay-degraded 风格）。 */
.context-page-degraded {
  margin: var(--sp-2) 0 0;
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}

/* 会话 ID 标签和复制按钮共享统一行高。 */
.context-session-id-label {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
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
  gap: var(--sp-2);
}

.context-todo-item {
  display: flex;
  align-items: flex-start;
  gap: var(--sp-2);
  font-size: var(--fs-small);
  line-height: var(--lh-body);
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
  margin-top: var(--sp-0);
}

.context-todo-check {
  color: var(--todo-accent, var(--state-success-fg));
  font-size: var(--fs-body);
  font-weight: var(--fw-bold);
}
/* 审计③：浅色下色板原色作 14px 文字 CR 1.77-3.68 全败 → 用混黑变体 */
:global(:root[data-theme='light']) .context-todo-check {
  color: var(--todo-accent-light, var(--todo-accent, var(--state-success-fg)));
}
@media (prefers-color-scheme: light) {
  :global(:root:not([data-theme='dark'])) .context-todo-check {
    color: var(--todo-accent-light, var(--todo-accent, var(--state-success-fg)));
  }
}

.context-todo-circle {
  width: var(--icon-todo-check);
  height: var(--icon-todo-check);
  border-radius: 50%;
  border: 2px solid var(--outline);
}

.context-todo-text {
  color: var(--on-surface);
  /* 长待办自动换行（不截断）：flex 行内占满剩余宽，超长词（路径/URL）强制断行 */
  flex: 1;
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}
</style>
