<script setup lang="ts">
// q/p 卡片之二：pending permission（MVP plan §8 M2）。
// 纯展示；应答经 emits 由父层调 permissionReply（§6.1：directory 取
// card.directory）。拒绝支持可选补充说明（第一次点击展开输入框，再次点击提交）。
// F4（rev-sgpt M2 终审）：disabled prop——该卡写动作在途（父层 pendingActions
// 门闩命中）时禁用全部按钮/输入，防双击重复写。
// N2（rev-sgpt M2 复审）：error prop——该卡动作失败文案，紧贴动作区展示
// （warn 色，复用全局 --warn 变量）；成功或卡片消失即清除。
import { computed, ref } from 'vue'
import type { PermissionEntry, PermissionReplyValue } from '../api/protocol'

const props = defineProps<{ card: PermissionEntry; disabled?: boolean; error?: string }>()

const emit = defineEmits<{
  reply: [value: PermissionReplyValue, message?: string]
}>()

/** 拒绝两段式：首次点击展开 message 输入，确认后 emit。 */
const rejectDrafting = ref(false)
const message = ref('')

/** metadata 摘要（值为纯标量才展示；对象/数组略——安全第一，不深渲染）。 */
const metaEntries = computed<Array<[string, string]>>(() => {
  const out: Array<[string, string]> = []
  for (const [k, v] of Object.entries(props.card.metadata ?? {})) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out.push([k, String(v)])
    }
    if (out.length >= 4) break
  }
  return out
})

function emitReply(value: PermissionReplyValue): void {
  if (props.disabled) return // F4：在途写动作——丢弃
  emit('reply', value)
}

function onRejectClick(): void {
  if (props.disabled) return // F4：同上
  if (!rejectDrafting.value) {
    rejectDrafting.value = true
    return
  }
  const trimmed = message.value.trim()
  emit('reply', 'reject', trimmed === '' ? undefined : trimmed)
}
</script>

<template>
  <article class="pcard" data-testid="permission-card">
    <header class="pcard-head">
      <span class="pcard-badge qa-badge">权限</span>
      <span class="pcard-type">{{ card.permission }}</span>
      <span class="pcard-dir qa-dir">{{ card.directory }}</span>
    </header>

    <ul v-if="card.patterns.length > 0" class="pcard-patterns" data-testid="p-patterns">
      <li v-for="p in card.patterns" :key="p">{{ p }}</li>
    </ul>

    <dl v-if="metaEntries.length > 0" class="pcard-meta qa-meta" data-testid="p-metadata">
      <template v-for="entry in metaEntries" :key="entry[0]">
        <dt>{{ entry[0] }}</dt>
        <dd>{{ entry[1] }}</dd>
      </template>
    </dl>

    <p v-if="card.always.length > 0" class="pcard-always">
      已总是允许：{{ card.always.join('、') }}
    </p>

    <p v-if="props.error" class="pcard-error qa-error" data-testid="card-action-error">{{ props.error }}</p>

    <footer class="pcard-actions qa-actions">
      <button
        type="button"
        class="qa-btn-primary"
        :disabled="props.disabled"
        data-testid="p-once"
        @click="emitReply('once')"
      >
        允许一次
      </button>
      <button
        type="button"
        class="qa-btn-primary"
        :disabled="props.disabled"
        data-testid="p-always"
        @click="emitReply('always')"
      >
        总是允许
      </button>
      <button
        type="button"
        class="qa-btn-danger"
        :disabled="props.disabled"
        data-testid="p-reject"
        @click="onRejectClick"
      >
        拒绝
      </button>
    </footer>

    <div v-if="rejectDrafting" class="pcard-reject" data-testid="p-reject-form">
      <textarea
        v-model="message"
        rows="2"
        placeholder="拒绝说明（可选）"
        data-testid="p-message"
        :disabled="props.disabled"
      />
      <button
        type="button"
        class="qa-btn-danger"
        :disabled="props.disabled"
        data-testid="p-reject-confirm"
        @click="onRejectClick"
      >
        确认拒绝
      </button>
    </div>
  </article>
</template>

<style scoped>
.pcard {
  border: 1px solid var(--outline-variant);
  border-left: 3px solid var(--primary);
  border-radius: var(--r-md);
  padding: var(--sp-3);
  margin: var(--sp-2) 0;
  background: inherit;
}
.pcard-head {
  display: flex;
  gap: var(--sp-2);
  align-items: center;
  flex-wrap: wrap;
}
.pcard-type {
  font-weight: var(--fw-semibold);
}
.pcard-patterns {
  margin: var(--sp-2) 0;
  padding-left: calc(var(--sp-4) + var(--sp-1));
  font-family: var(--font-mono);
  font-size: var(--fs-small);
}
.pcard-meta {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: var(--sp-0) var(--sp-3);
  margin: var(--sp-2) 0;
}
.pcard-meta dt {
  color: var(--on-surface-variant);
}
.pcard-always {
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}
.pcard-reject {
  margin-top: var(--sp-2);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}
.pcard-reject textarea {
  resize: vertical;
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  padding: var(--sp-2);
  background: inherit;
  color: inherit;
}
.pcard-reject textarea:disabled {
  opacity: var(--opacity-disabled);
  cursor: not-allowed;
}
</style>
