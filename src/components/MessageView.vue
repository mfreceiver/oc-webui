<script setup lang="ts">
// 消息主视图（mvp-plan §4 屏 2）：M1 只读骨架/分页/展开 + M2 发送/token 流。
// 头部（会话 id 缩略 + 返回）+ 升序消息列表（旧→新，新在底）+ 底部输入区。
// 数据流由 useMessages 供给（本组件创建 composable，HomeView 只做挂载与 back 接线）。
// R4：placeholder（thin_placeholder_* part）未展开是正常状态 —— 渲染为
// 「[未展开消息]」占位行 + 「加载全文」按钮，不算错误；展开失败才有独立错误 + 重试。
//
// M2（Wave2-T1）：
//  - 发送 = sendPrompt(sessionId, {parts:[{type:'text',text}]}, directory, mode)
//    ——directory 用 props 传入的资源目录（§6.1 红线），mode 由 HomeView 下传；
//  - token 流：useTokenStream 独立连接（挂载 open / 卸载 close / sid 切换自动
//    重开）；流式期间列表底部渲染 live 区块（renderMarkdown 渲染累积文本 +
//    「生成中…」）+ abort（abortSession）；
//  - token 流 resync 帧 → useMessages.onResync（重连无 replay → 权威冷启动）；
//  - 终态权威覆盖：流无明确 end 帧——digest → refresh → 权威列表落地，
//    liveMessageID 出现在权威列表时 live 区块消失（liveInList）。
import { computed, onMounted, onUnmounted, ref, toRef, watch } from 'vue'
import { PLACEHOLDER_PART_PREFIX, type ApiMode, type MessageSkeleton } from '../api/protocol'
import { abortSession, sendPrompt } from '../api/endpoints'
import { useMessages } from '../composables/useMessages'
import { useTokenStream } from '../composables/useTokenStream'
import { renderMarkdown } from '../markdown/renderer'
import MessageInput from './MessageInput.vue'

const props = defineProps<{
  sessionId: string
  directory: string
  /** 双模（v2/v3）：写端点与 token 流 URL/头分叉，由 HomeView 检测后下传。 */
  mode: ApiMode
}>()

// 预留：返回会话列表（集成层接线）。
const emit = defineEmits<{
  back: []
}>()

// F2（rev-sgpt 终审）：directory 必填非空——会话资源按目录绑定，缺失属编程错误。
const directoryRef = computed<string>(() => props.directory)

const {
  messages,
  loading,
  loadingMore,
  refreshing,
  recovering,
  error,
  recoveryError,
  hasMore,
  expanded,
  expanding,
  expandErrors,
  loadInitial,
  loadMore,
  refresh,
  expandMessage,
  retryRecovery,
  onDigest,
  onResync,
} = useMessages(toRef(props, 'sessionId'), { directory: directoryRef })

// Token 流（M2）：挂载开流、卸载/切换关闭（composable 内 watch sid + scope dispose）。
// resync 帧上抛 → useMessages.onResync（payload 形态适配：token 流 resync 是
// {reason, sessionID}，useMessages 恢复无需 payload——帧到达即要求权威冷启动）。
const token = useTokenStream(toRef(props, 'sessionId'), toRef(props, 'mode'), {
  onResync: () => onResync(),
})
onMounted(() => token.open())
onUnmounted(() => token.close())

// 集成层（HomeView）经模板 ref 投递 SSE 帧：
//  - onDigest：选中会话的 digest → 节流首页刷新；
//  - onResync：server.connected / resync → 节流恢复（M1 出口「断网重连恢复」）。
defineExpose({ onDigest, onResync })

const TEXT_SUMMARY_LIMIT = 200

interface PartRow {
  key: string
  kind: 'text' | 'placeholder' | 'other'
  text: string
  /**
   * M2：assistant 消息展开态的 markdown 渲染 HTML（renderer 输出已 sanitize）；
   * user 消息与摘要态保持纯文本插值（{{ }} 天然转义）。
   */
  html?: string
}

interface MessageRow {
  key: string
  id: string | null
  role: string
  time: string
  parts: PartRow[]
  isExpanded: boolean
  expanding: boolean
  error: string | null
}

/** 缺省角色（info.role 缺失时不空白）。 */
function roleOf(m: MessageSkeleton): string {
  const role = m.info?.role
  return typeof role === 'string' && role !== '' ? role : '?'
}

/** info.time.updated（ISO）安全读取。 */
function updatedOf(m: MessageSkeleton): string | undefined {
  const time = m.info?.['time']
  if (typeof time === 'object' && time !== null && 'updated' in time) {
    const updated = (time as { updated?: unknown }).updated
    if (typeof updated === 'string') return updated
  }
  return undefined
}

/** 简单相对时间（与 SessionList 相同规则；按 lane 约定复制而非 import）。 */
function relTime(iso?: string): string {
  if (!iso) return '—'
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return '—'
  const diff = Date.now() - t
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return `${Math.floor(diff / 86_400_000)} 天前`
}

function isPlaceholderPart(part: { id?: string; [key: string]: unknown }): boolean {
  return typeof part.id === 'string' && part.id.startsWith(PLACEHOLDER_PART_PREFIX)
}

/** 骨架文本摘要截断 ~200 字；已展开的 full 消息渲染全文。 */
function summarize(text: string, isExpanded: boolean): string {
  return isExpanded || text.length <= TEXT_SUMMARY_LIMIT
    ? text
    : `${text.slice(0, TEXT_SUMMARY_LIMIT)}…`
}

function partsOf(m: MessageSkeleton): Array<{ id?: string; [key: string]: unknown }> {
  return Array.isArray(m.parts) ? m.parts : []
}

const rows = computed<MessageRow[]>(() =>
  messages.value.map((m, i) => {
    const rawId = m.info?.id
    const id = typeof rawId === 'string' && rawId !== '' ? rawId : null
    const isExpanded = id !== null && expanded.value.has(id)
    const parts: PartRow[] = partsOf(m).map((part, j) => {
      if (isPlaceholderPart(part)) return { key: `p${j}`, kind: 'placeholder', text: '' }
      if (typeof part.text === 'string') {
        const text = summarize(part.text, isExpanded)
        // M2：assistant 展开态走 markdown（renderMarkdown sanitize 后 v-html）。
        const html =
          isExpanded && roleOf(m) === 'assistant' ? renderMarkdown(part.text) : undefined
        return html === undefined
          ? { key: `p${j}`, kind: 'text', text }
          : { key: `p${j}`, kind: 'text', text, html }
      }
      const type = typeof part.type === 'string' && part.type !== '' ? part.type : 'part'
      return { key: `p${j}`, kind: 'other', text: `[${type}]` }
    })
    return {
      key: id ?? `idx${i}`,
      id,
      role: roleOf(m),
      time: relTime(updatedOf(m)),
      parts,
      isExpanded,
      expanding: id !== null && expanding.value.has(id),
      error: id !== null ? (expandErrors.value[id] ?? null) : null,
    }
  }),
)

/** 列表为空时的初始加载态（全屏态；loadMore/refresh 不置 loading）。 */
const initialLoading = computed(() => loading.value)
/**
 * 列表为空时的错误态（含重试）。恢复失败优先于普通错误展示，重试按钮按
 * 状态分派（rev F2）：recoveryError → retryRecovery（完整冷启动），
 * 普通 error → loadInitial。
 */
const initialIsRecovery = computed(
  () => messages.value.length === 0 && recoveryError.value !== null,
)
const initialError = computed(() =>
  messages.value.length === 0 ? (recoveryError.value ?? error.value) : null,
)
/** 恢复失败横幅（列表非空时；重试走 retryRecovery，不降级 refresh）。 */
const bannerRecoveryError = computed(() =>
  messages.value.length > 0 ? recoveryError.value : null,
)
/** 列表非空时的普通刷新/翻页失败横幅（列表保持旧数据；重试走 refresh）。 */
const bannerError = computed(() =>
  messages.value.length > 0 && recoveryError.value === null ? error.value : null,
)

/** 权威加载在途（F1：与翻页按钮同公式）——展开按钮同步禁用，防死态交错。 */
const authorityBusy = computed(() => loading.value || refreshing.value || recovering.value)

function expand(mid: string): void {
  void expandMessage(mid)
}

/* --------------------------------------------------------------------------
 * M2：发送 / token 流式 / abort
 * ------------------------------------------------------------------------ */

/** 发送链路（§6.1 红线：directory 用 props 传入的资源目录，mode 同 props）。 */
const sending = ref(false)
const sendError = ref<string | null>(null)
/**
 * F6（rev-3）草稿所有权在父级：MessageInput 受控（v-model）。发送乐观清空；
 * 失败恢复 merge 策略——仅当用户未在发送期间重新输入（当前框为空）才回填，
 * 用户已重新输入则不打扰（新草稿优先，失败原因仍可见于横幅）。
 */
const draft = ref('')

async function send(text: string): Promise<void> {
  const trimmed = text.trim()
  if (trimmed === '' || sending.value) return
  sending.value = true
  sendError.value = null
  draft.value = '' // 乐观清空：成功路径即时爽快（F6）
  try {
    await sendPrompt(
      props.sessionId,
      { parts: [{ type: 'text', text: trimmed }] },
      props.directory,
      props.mode,
    )
    // 终态不在此处落地：流式渲染由 token 流驱动，权威列表由 digest → refresh 覆盖。
  } catch (err) {
    sendError.value = err instanceof Error ? err.message : String(err)
    // 失败恢复：仅当框为空（用户未在发送期间重新输入）才回填旧稿。
    if (draft.value.trim() === '') draft.value = trimmed
  } finally {
    sending.value = false
  }
}

/** 中止当前生成（abortSession 写端点；失败静默——流可能已结束，digest 兜底）。 */
const aborting = ref(false)

async function abort(): Promise<void> {
  if (aborting.value) return
  aborting.value = true
  try {
    await abortSession(props.sessionId, props.directory, props.mode)
  } catch {
    // 不设错误态：abort 是尽力而为的取消信号。
  } finally {
    aborting.value = false
  }
}

/** 输入区禁用 = 仅权威加载/恢复在途（发送中不禁输入——F6：用户可在发送期间继续编辑下一稿；send() 内 sending 防重入）。 */

/**
 * 终态权威覆盖判定：live 消息已出现在权威列表（digest → refresh 落地）→
 * 流式 live 区块消失。id 读取规则与 rows 一致（info.id 字符串）。
 */
const liveInList = computed(() => {
  const mid = token.liveMessageID.value
  if (mid === null) return false
  return messages.value.some((m) => m.info?.['id'] === mid)
})

/**
 * F2（rev-3）live→权威交接终态判据 = 权威列表已含该消息（digest 落地）
 * **且** 该消息全部已见 part 收到 done:true（token.liveDone）。仅凭列表
 * 出现同 ID 会在生成中途的 digest 刷新时提前清 live（后续 delta 被丢、
 * 发送按钮错误恢复）。message.removed 路径仍在 useTokenStream 内即时清理。
 */
const liveHandover = computed(() => liveInList.value && token.liveDone.value)

/**
 * F1/F2：交接成立 → token 流 live 态即刻清理（clearLive 幂等）——否则
 * token.active 永真，MessageInput 停在 abort 形态、live 区块残留。watch
 * 合成值使 done 与 digest 的任意先后顺序都能触发一次交接。
 */
watch(liveHandover, (settled) => {
  if (settled) token.clearLive()
})

/**
 * F1/F2（rev-3）：流式形态 = token 在追踪 live 消息 **且** 交接未成立。
 * 仅 token.active 不够——权威+终态接管后必须回到发送形态。
 */
const tokenStreaming = computed(() => token.active.value && !liveHandover.value)

/** live 区块可见：token 流在流式中 且 交接（权威覆盖 + 终态）未成立。 */
const showLive = computed(() => token.active.value && !liveHandover.value)

/** 累积文本经 markdown 渲染（renderer 输出已 sanitize——R8/R10 评审）。 */
const liveHtml = computed(() => renderMarkdown(token.liveText.value))

</script>

<template>
  <section class="message-view">
    <header class="message-view__header">
      <button
        type="button"
        class="message-view__back"
        data-testid="message-back"
        @click="emit('back')"
      >
        ← 返回
      </button>
      <span class="message-view__sid" data-testid="message-sid" :title="sessionId">
        会话 {{ sessionId.slice(0, 12) }}
      </span>
    </header>

    <p v-if="initialLoading" class="message-view__state" data-testid="message-loading">加载中…</p>
    <div v-else-if="initialError && !recovering" class="message-view__state" data-testid="message-error">
      <span>{{ initialError }}</span>
      <button
        v-if="initialIsRecovery"
        type="button"
        data-testid="message-recovery-retry"
        @click="retryRecovery()"
      >
        重试（重新同步）
      </button>
      <button v-else type="button" data-testid="message-retry" @click="loadInitial()">重试</button>
    </div>
    <template v-else>
      <!-- F2（rev 第九轮）：恢复指示与列表并存（非空时过渡显示），空会话时
           「暂无消息」不得吞掉 recovering——横幅与强制重试出口始终可见；
           恢复挂起期间列表内容不可信，空态文案暂不展示。 -->
      <p v-if="recovering" class="message-view__recovering" data-testid="message-recovering">
        重连恢复中…（正在同步最新会话数据）
        <!-- F1（rev 第八轮）兜底：病态挂起的恢复无 recoveryError——常显强制重试，
             retryRecovery 经 bumpSeq 代次接管旧恢复（晚到响应被丢弃）。 -->
        <button
          type="button"
          data-testid="message-force-retry"
          @click="retryRecovery()"
        >
          强制重试
        </button>
      </p>
      <template v-if="rows.length > 0">
      <button
        v-if="hasMore"
        type="button"
        class="message-view__more"
        data-testid="message-load-more"
        :disabled="loadingMore || refreshing || recovering"
        @click="loadMore()"
      >
        {{ loadingMore ? '加载中…' : '加载更早消息' }}
      </button>
      <p v-if="bannerRecoveryError" class="message-view__banner" data-testid="message-recovery-error">
        {{ bannerRecoveryError }}
        <button type="button" data-testid="message-recovery-retry" @click="retryRecovery()">
          重试（重新同步）
        </button>
      </p>
      <p v-if="bannerError" class="message-view__banner" data-testid="message-banner-error">
        {{ bannerError }}
        <button type="button" data-testid="message-banner-retry" @click="refresh()">重试</button>
      </p>
      <ol class="message-view__list">
        <li
          v-for="row in rows"
          :key="row.key"
          class="message-view__item"
          :class="{ 'message-view__item--expanded': row.isExpanded }"
          data-testid="message-item"
        >
          <div class="message-view__meta">
            <span class="message-view__role" data-testid="message-role">{{ row.role }}</span>
            <span class="message-view__time" data-testid="message-time">{{ row.time }}</span>
          </div>
          <div class="message-view__parts">
            <template v-for="part in row.parts" :key="part.key">
              <p
                v-if="part.kind === 'placeholder' && !row.isExpanded"
                class="message-view__placeholder"
                data-testid="message-placeholder"
              >
                [未展开消息]
                <button
                  v-if="row.id"
                  type="button"
                  class="message-view__expand"
                  data-testid="message-expand"
                  :disabled="row.expanding || authorityBusy"
                  @click="row.id && expand(row.id)"
                >
                  {{ row.expanding ? '加载中…' : '加载全文' }}
                </button>
              </p>
              <!-- M2：assistant 展开态 markdown（sanitize 输出）；其余纯文本插值转义。 -->
              <!-- eslint-disable-next-line vue/no-v-html -->
              <div
                v-else-if="part.kind === 'text' && part.html !== undefined"
                class="message-view__md"
                data-testid="message-md"
                v-html="part.html"
              ></div>
              <p
                v-else-if="part.kind === 'text'"
                class="message-view__text"
                data-testid="message-text"
                >{{ part.text }}</p
              >
              <p v-else class="message-view__text message-view__text--muted" data-testid="message-part-tag"
                >{{ part.text }}</p
              >
            </template>
          </div>
          <p v-if="row.error" class="message-view__expand-error" data-testid="message-expand-error">
            {{ row.error }}
            <button
              v-if="row.id"
              type="button"
              data-testid="message-expand-retry"
              @click="row.id && expand(row.id)"
            >
              重试
            </button>
          </p>
        </li>
      </ol>
      </template>
      <p v-else-if="!recovering" class="message-view__state" data-testid="message-empty">
        暂无消息
      </p>
      <!-- M2：token 流式 live 区块（新消息在底部）——累积文本 markdown 渲染 +
           「生成中…」；权威列表覆盖该消息后消失（digest 驱动终态，无 end 帧）。 -->
      <div v-if="showLive" class="message-view__item message-view__live" data-testid="message-live">
        <div class="message-view__meta">
          <span class="message-view__role" data-testid="message-live-role">assistant</span>
          <span class="message-view__hint" data-testid="message-live-hint">生成中…</span>
        </div>
        <!-- v-html 安全性由 renderer 的 sanitize 保证（R8/R10 评审），非原始注入。 -->
        <!-- eslint-disable-next-line vue/no-v-html -->
        <div class="message-view__live-body" data-testid="message-live-body" v-html="liveHtml"></div>
      </div>
      <!-- M2：发送失败横幅（F6 rev-3：草稿由父级恢复——见 send() merge 策略）。 -->
      <p v-if="sendError" class="message-view__banner" data-testid="message-send-error">
        发送失败：{{ sendError }}
      </p>
      <MessageInput
        v-model="draft"
        :disabled="authorityBusy"
        :streaming="tokenStreaming"
        @send="send"
        @abort="abort"
      />
    </template>
  </section>
</template>

<style scoped>
.message-view {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-height: 0;
}

.message-view__header {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}

.message-view__back {
  padding: 0.25rem 0.6rem;
  font: inherit;
  color: var(--text-h);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  cursor: pointer;
}

.message-view__back:hover {
  background: var(--code-bg);
}

.message-view__sid {
  overflow: hidden;
  font-size: 0.85rem;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.message-view__state {
  margin: 0.5rem 0;
  font-size: 0.85rem;
  color: var(--text);
}

.message-view__state button,
.message-view__banner button,
.message-view__recovering button,
.message-view__expand-error button {
  margin-left: 0.5rem;
  padding: 0.1rem 0.55rem;
  font: inherit;
  font-size: 0.8rem;
  color: var(--text-h);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  cursor: pointer;
}

.message-view__banner,
.message-view__expand-error {
  margin: 0;
  padding: 0.35rem 0.5rem;
  font-size: 0.8rem;
  color: var(--fail);
  border: 1px solid var(--fail);
  border-radius: 6px;
}

.message-view__expand-error {
  margin-top: 0.35rem;
}

.message-view__recovering {
  margin: 0;
  padding: 0.35rem 0.5rem;
  font-size: 0.8rem;
  color: var(--warn);
  border: 1px solid var(--warn);
  border-radius: 6px;
}

.message-view__more {
  align-self: center;
  margin-bottom: 0.25rem;
  padding: 0.2rem 0.8rem;
  font: inherit;
  font-size: 0.8rem;
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  cursor: pointer;
}

.message-view__more:hover:not(:disabled) {
  background: var(--code-bg);
}

.message-view__more:disabled {
  cursor: default;
  opacity: 0.6;
}

.message-view__list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.message-view__item {
  padding: 0.45rem 0.55rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
}

.message-view__item--expanded {
  border-color: var(--warn);
}

.message-view__meta {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.25rem;
}

.message-view__role {
  padding: 0.05rem 0.45rem;
  border-radius: 4px;
  font-size: 0.7rem;
  font-weight: 600;
  color: var(--text-h);
  background: var(--code-bg);
}

.message-view__time {
  font-size: 0.72rem;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

.message-view__parts {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.message-view__text {
  margin: 0;
  color: var(--text-h);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.message-view__text--muted {
  color: var(--text);
}

.message-view__placeholder {
  margin: 0;
  font-size: 0.85rem;
  color: var(--text);
}

.message-view__expand {
  margin-left: 0.5rem;
  padding: 0.1rem 0.55rem;
  font: inherit;
  font-size: 0.8rem;
  color: var(--text-h);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  cursor: pointer;
}

.message-view__expand:hover:not(:disabled) {
  background: var(--code-bg);
}

.message-view__expand:disabled {
  cursor: default;
  opacity: 0.6;
}

/* M2：token 流式 live 区块。 */
.message-view__live {
  border-left: 2px solid var(--warn);
}

.message-view__hint {
  font-size: 0.8rem;
  color: var(--warn);
}

/* M2：assistant 展开态 markdown 与 live 区块共用排版。 */
.message-view__md,
.message-view__live-body {
  font-size: 0.9rem;
  line-height: 1.5;
  color: var(--text);
  word-break: break-word;
}

.message-view__md :deep(p),
.message-view__live-body :deep(p) {
  margin: 0 0 0.4rem;
}

.message-view__md :deep(p:last-child),
.message-view__live-body :deep(p:last-child) {
  margin-bottom: 0;
}

.message-view__md :deep(pre),
.message-view__live-body :deep(pre) {
  overflow-x: auto;
  padding: 0.5rem;
  border-radius: 6px;
  background: var(--code-bg);
}

</style>
