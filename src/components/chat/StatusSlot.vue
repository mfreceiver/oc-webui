<script setup lang="ts">
/**
 * 状态槽（redesign §3.6 StatusSlot）：输入框上方的状态区——优先级互斥
 * v-if 链（Permission > Question > LastError > Retry > Running > Connecting；
 * 方案第 5 级 Compacting 因 SessionStatusEntry 无 compacting 字段暂不实现，
 * 见 P2 报告偏差说明）。Running 档的 RunningPill 已移至 ChatComposer 的
 * chip 行（处理中加载条与 agent/model 切换同行），本槽仅保留其对
 * Connecting 的压制语义。同类多卡垂直堆叠；stale 提示独立于优先级链置顶。
 *
 * q/p 卡片动作逻辑在 MainShell（per-key latch / 乐观移除 / isMissingCardError
 * stale），本组件只做优先级展示与事件上抛——disabled/error 按键
 * `${directory}\u0000${id}`（与 MainShell 同源）查询。
 */
import { computed } from 'vue'
import type {
  PermissionEntry,
  PermissionReplyValue,
  QuestionEntry,
  SessionStatusEntry,
} from '../../api/protocol'
import type { CompositeStatus } from '../../composables/useRecentSessions'
import PermissionCard from '../PermissionCard.vue'
import QuestionCard from '../QuestionCard.vue'

const props = withDefaults(defineProps<{
  /** 当前会话的 pending 卡片（MainShell 已按 sessionID 过滤）。 */
  questions?: QuestionEntry[]
  permissions?: PermissionEntry[]
  /** in-flight 动作键（`${directory}\u0000${id}`）。 */
  pendingKeys?: string[]
  /** 动作失败描述（同键）。 */
  actionErrors?: Record<string, string>
  /** 卡片在其他端被处理（stale）提示——独立于优先级链。 */
  staleNotice?: boolean
  /** 当前会话 status（busy/idle/retry）。 */
  status?: SessionStatusEntry | null
  /** 发送失败文案。 */
  sendError?: string | null
  /** 控制面 SSE 连接中（从未连上）。 */
  connecting?: boolean
  /** token 流式中。 */
  streaming?: boolean
  /** T8（ux-batch-d #6）：composite busy 状态（MainShell 经 ChatView 下发）。 */
  sessionComposite?: CompositeStatus | null
  /** T8（ux-batch-d #6）：子任务拓扑不完整（topologyComplete=false）。 */
  topologyIncomplete?: boolean
}>(), {
  questions: () => [],
  permissions: () => [],
  pendingKeys: () => [],
  actionErrors: () => ({}),
  staleNotice: false,
  status: null,
  sendError: null,
  connecting: false,
  streaming: false,
  sessionComposite: null,
  topologyIncomplete: false,
})

const emit = defineEmits<{
  questionReply: [card: QuestionEntry, answers: string[][]]
  questionReject: [card: QuestionEntry]
  permissionReply: [card: PermissionEntry, value: PermissionReplyValue, message?: string]
  dismissStaleNotice: []
  /** LastError [重发]：ChatView 重发上一份失败草稿。 */
  resend: []
}>()

function cardKey(directory: string, id: string): string {
  // 与 MainShell 同源：`${directory}\u0000${id}`（NUL 分隔）。
  return `${directory}\u0000${id}`
}

function isPending(card: { directory: string; id: string }): boolean {
  return props.pendingKeys.includes(cardKey(card.directory, card.id))
}

function cardError(card: { directory: string; id: string }): string | undefined {
  return props.actionErrors[cardKey(card.directory, card.id)]
}

/* ---- 优先级链（§3.6，互斥） ---- */
const showPermissions = computed(() => props.permissions.length > 0)
const showQuestions = computed(() => !showPermissions.value && props.questions.length > 0)
const showLastError = computed(() => !showQuestions.value && !showPermissions.value && props.sendError !== null && props.sendError !== '')
const showRetry = computed(() =>
  !showLastError.value && props.status?.type === 'retry',
)
/**
 * rev-sgpt B1：effective self busy——composite（T7 rollup 权威）在场时以 selfBusy
 * 为准；不可用（null/undefined）时回退 SSE status.type。两个状态源不叠加，
 * 避免 composite 已判 idle 而 SSE 残留 busy（或反之）时的矛盾显示。
 * streaming 是本地直证（token 流），独立于服务端状态源，不受 composite 压制。
 */
const effectiveSelfBusy = computed(() => {
  const composite = props.sessionComposite
  if (composite !== null && composite !== undefined) return composite.selfBusy
  return props.status?.type === 'busy'
})
const showRunning = computed(() =>
  !showRetry.value && (effectiveSelfBusy.value || props.streaming),
)
const showConnecting = computed(() => !showRunning.value && props.connecting)

/**
 * T8（ux-batch-d #6）：子代理次级行——非 selfBusy 且子树有 busy 后代时显示
 * 「子代理运行中 N」。独立于优先级链（次级行，不抢占卡片/错误提示）。
 * selfBusy 判定以 composite（T7 rollup 权威）为准。
 */
const showSubagents = computed(() => {
  const composite = props.sessionComposite
  if (composite === null || composite === undefined) return false
  if (composite.selfBusy) return false // 自身运行中 → RunningPill 已表达
  return composite.busyChildCount > 0
})

/**
 * T8：拓扑不完整且无子代理次级行 → 独立「?」次级行（子任务列表不完整）。
 * rev-sgpt B1：effective self busy 在场时排除（运行中语义已表达，不显示「?」）。
 */
const showTopologyUnknown = computed(() =>
  props.topologyIncomplete === true && !showSubagents.value && !effectiveSelfBusy.value,
)
</script>

<template>
  <div class="status-slot" data-testid="status-slot">
    <!-- stale 提示：独立于优先级链，卡片被其他端处理时置顶细提示。 -->
    <p v-if="staleNotice" class="status-slot__stale" data-testid="stale-notice" role="status">
      有卡片已在其他端处理，列表已刷新。
      <button type="button" data-testid="stale-dismiss" @click="emit('dismissStaleNotice')">知道了</button>
    </p>

    <!-- 1. Permission（最高优先级，可多张垂直堆叠） -->
    <template v-if="showPermissions">
      <PermissionCard
        v-for="card in permissions"
        :key="cardKey(card.directory, card.id)"
        :card="card"
        :disabled="isPending(card)"
        :error="cardError(card)"
        @reply="(value, message) => emit('permissionReply', card, value, message)"
      />
    </template>
    <!-- 2. Question -->
    <template v-else-if="showQuestions">
      <QuestionCard
        v-for="card in questions"
        :key="cardKey(card.directory, card.id)"
        :card="card"
        :disabled="isPending(card)"
        :error="cardError(card)"
        @reply="(answers) => emit('questionReply', card, answers)"
        @reject="emit('questionReject', card)"
      />
    </template>
    <!-- 3. LastError -->
    <p v-else-if="showLastError" class="status-slot__error" data-testid="status-last-error" role="alert">
      发送失败：{{ sendError }}
      <button type="button" class="status-slot__retry" data-testid="status-resend" @click="emit('resend')">
        重发
      </button>
    </p>
    <!-- 4. Retry（SessionStatusEntry 无 attempt/message 字段，静态文案 + turn） -->
    <p v-else-if="showRetry" class="status-slot__retrying" data-testid="status-retry" role="status">
      <span class="spinner" aria-hidden="true"></span>
      重试中{{ status?.turn !== undefined ? `（turn ${status.turn}）` : '' }}…
    </p>
    <!-- 5. Running（busy 或流式）：RunningPill 已移至 ChatComposer chip 行
         （处理中加载条与 agent/model 切换同行），本槽不再渲染，仅保留
         showRunning 对 Connecting 的压制语义（运行中不显示「连接中」）。 -->
    <!-- 7. Connecting -->
    <p v-else-if="showConnecting" class="status-slot__connecting" data-testid="status-connecting" role="status">
      <span class="spinner" aria-hidden="true"></span>
      连接中…
    </p>

    <!-- T8（ux-batch-d #6）：子代理次级行（独立于优先级链）。 -->
    <p v-if="showSubagents" class="status-slot__subagents" data-testid="status-subagents" role="status">
      子代理运行中 {{ sessionComposite?.busyChildCount }}
    </p>
    <!-- T8：拓扑不完整 → 独立「?」次级行（不显示确定性 idle 语义）。 -->
    <p
      v-else-if="showTopologyUnknown"
      class="status-slot__subagents"
      data-testid="status-topology-unknown"
      role="status"
      title="子任务列表不完整"
      aria-label="子任务列表不完整"
    >
      ?
    </p>
  </div>
</template>

<style scoped>
.status-slot {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  padding: 0 var(--sp-4);
}

.status-slot:empty {
  padding: 0;
}

.status-slot__stale {
  font-size: var(--fs-small);
  color: var(--state-warning-fg);
}

.status-slot__stale button {
  margin-left: var(--sp-2);
  text-decoration: underline;
}

.status-slot__error {
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--on-error-container);
  background: var(--error-container);
  border-radius: var(--r-md);
}

.status-slot__retry {
  margin-left: var(--sp-2);
  padding: 2px var(--sp-2);
  font-size: var(--fs-caption);
  color: var(--on-surface);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-sm);
  background: var(--surface);
}

.status-slot__retrying,
.status-slot__connecting {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}

.status-slot__retrying {
  color: var(--state-warning-fg);
}

/* T8（ux-batch-d #6）：子代理次级行/拓扑「?」——弱化色细行。 */
.status-slot__subagents {
  padding: 2px var(--sp-2);
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
}
</style>
