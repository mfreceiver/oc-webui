<script setup lang="ts">
// q/p 待办卡片壳（mvp-plan §8 M2 Wave3）：纯展示 + 事件转发。
// 不调 API、不持有业务状态——数据/动作全部经 props/emits 与父层
// （HomeView ReadyShell：usePendingCards + question*/permission* 端点）交互。
// §6.1 红线在父层执行：directory 一律取 card.directory，壳原样上抛整张卡片。
// F4（rev-sgpt M2 终审）：pendingKeys（`${directory}\u0000${id}` 列表）→ 命中
// 卡片 disabled 下传（写动作在途，禁用全部按钮防双击重复写）。
// N2（rev-sgpt M2 复审）：actionErrors（同键 → 错误文案）per-card 下传——
// 并发卡片操作互不清除/覆盖错误，展示紧贴各卡动作区。
import type {
  PermissionEntry,
  PermissionReplyValue,
  QpDirectoryError,
  QuestionEntry,
} from '../api/protocol'
import QuestionCard from './QuestionCard.vue'
import PermissionCard from './PermissionCard.vue'

const props = defineProps<{
  questions: QuestionEntry[]
  permissions: PermissionEntry[]
  loading?: boolean
  /** 聚合端点整体（非 isolated）失败描述。 */
  error?: string | null
  /** per-directory isolated 失败（envelope.errors），逐条可见。 */
  directoryErrors?: QpDirectoryError[]
  /** N2：per-card 动作错误（键 `${directory}\u0000${id}` → 文案）。 */
  actionErrors?: Record<string, string>
  /** F4：写动作在途的卡片键（`${directory}\u0000${id}`）——命中卡片禁用。 */
  pendingKeys?: string[]
  /** 应答失败后确认卡片已不存在时的容器级提示。 */
  staleNotice?: boolean
}>()

const emit = defineEmits<{
  questionReply: [card: QuestionEntry, answers: string[][]]
  questionReject: [card: QuestionEntry]
  permissionReply: [card: PermissionEntry, value: PermissionReplyValue, message?: string]
  dismissStaleNotice: []
}>()

function cardKey(directory: string, id: string): string {
  return `${directory}\u0000${id}`
}

function isPending(directory: string, id: string): boolean {
  return (props.pendingKeys ?? []).includes(cardKey(directory, id))
}

function cardError(directory: string, id: string): string | undefined {
  return props.actionErrors?.[cardKey(directory, id)]
}
</script>

<template>
  <section class="pending-cards" data-testid="pending-cards">
    <header class="pending-cards__head">
      <h2>待办</h2>
      <span v-if="loading" class="pending-cards__loading" data-testid="pending-loading">刷新中…</span>
    </header>

    <p v-if="staleNotice" class="pending-cards__stale" data-testid="pending-stale">
      <span class="pending-cards__stale-label">一条待办已失效</span>
      <button type="button" aria-label="关闭提示" @click="emit('dismissStaleNotice')">×</button>
    </p>

    <p v-if="error" class="pending-cards__error" data-testid="pending-error">{{ error }}</p>

    <ul v-if="directoryErrors && directoryErrors.length > 0" class="pending-cards__dirs" data-testid="pending-dir-errors">
      <li v-for="e in directoryErrors" :key="`${e.directory}:${e.code}`">
        目录 {{ e.directory }} 拉取失败（{{ e.code }}）
      </li>
    </ul>

    <p
      v-if="!loading && questions.length + permissions.length === 0"
      class="pending-cards__empty"
      data-testid="pending-empty"
    >
      暂无待办
    </p>

    <QuestionCard
      v-for="card in questions"
      :key="`q-${card.directory}-${card.id}`"
      :card="card"
      :disabled="isPending(card.directory, card.id)"
      :error="cardError(card.directory, card.id)"
      :data-pending="isPending(card.directory, card.id) ? 'true' : undefined"
      @reply="(answers) => emit('questionReply', card, answers)"
      @reject="emit('questionReject', card)"
    />
    <PermissionCard
      v-for="card in permissions"
      :key="`p-${card.directory}-${card.id}`"
      :card="card"
      :disabled="isPending(card.directory, card.id)"
      :error="cardError(card.directory, card.id)"
      :data-pending="isPending(card.directory, card.id) ? 'true' : undefined"
      @reply="(value, message) => emit('permissionReply', card, value, message)"
    />
  </section>
</template>

<style scoped>
.pending-cards {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.5rem 0.75rem;
  font-size: 0.85rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-bg);
}

.pending-cards__head {
  display: flex;
  align-items: baseline;
  gap: 0.6rem;
}

.pending-cards__head h2 {
  font-size: 0.9rem;
  margin: 0;
}

.pending-cards__loading {
  color: var(--text);
  opacity: 0.7;
}

.pending-cards__error {
  margin: 0;
  color: var(--fail);
}

.pending-cards__stale {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin: 0;
  padding: 0.35rem 0.5rem;
  border-left: 3px solid var(--warn);
  background: color-mix(in srgb, var(--warn) 10%, var(--panel-bg));
  color: var(--warn);
}

.pending-cards__stale-label {
  font-size: 0.8rem;
}

.pending-cards__stale button {
  border: 0;
  padding: 0 0.2rem;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 1rem;
  line-height: 1;
}

.pending-cards__dirs {
  margin: 0;
  padding-left: 1.2rem;
  color: var(--warn);
}

.pending-cards__empty {
  margin: 0;
  color: var(--text);
  opacity: 0.7;
}
</style>
