<script setup lang="ts">
/**
 * 子 agent 派发卡（需求 2，ocdroid SubAgentCard 模式）：
 *  - 数据源是 blocks.ts 的 SubAgentBlock（tool 名 === 'task' 的 part 独立块）；
 *  - 恒浅底卡片（与 FrameworkNoticeCard 的透明折叠态区分——这张始终有底色）；
 *  - AccountTree 图标 + agent 加粗 + 运行态 spinner（全局 .spinner）/完成态
 *    对勾 + description 副行 + ChevronRight 尾箭头；
 *  - 整行可点 = 导航到子会话（emit select；由 ChatView → MainShell 的
 *    onSelectSession({id, directory}) 链消费）。sessionId 缺失 → 卡仍显示
 *    但 disabled 不可点、无尾箭头。
 */
import { IconAccountTree, IconCheck, IconChevronRight } from './icons'

const props = withDefaults(defineProps<{
  agentName?: string | null
  description?: string | null
  sessionId?: string | null
  running?: boolean
}>(), { agentName: null, description: null, sessionId: null, running: false })

const emit = defineEmits<{ select: [] }>()

function onClick(): void {
  if (props.sessionId !== null) emit('select')
}
</script>

<template>
  <button
    type="button"
    class="sac"
    :class="{ 'sac--link': sessionId !== null }"
    data-testid="subagent-card"
    :disabled="sessionId === null"
    @click="onClick"
  >
    <IconAccountTree :size="16" class="sac__icon" />
    <span class="sac__main">
      <span class="sac__head">
        <span class="sac__agent" data-testid="subagent-agent">{{ agentName ?? '子 agent' }}</span>
        <span v-if="running" class="sac__running" data-testid="subagent-running">
          <span class="spinner" aria-hidden="true"></span>运行中
        </span>
        <IconCheck v-else :size="14" class="sac__done" />
      </span>
      <span v-if="description" class="sac__desc" data-testid="subagent-desc">{{ description }}</span>
    </span>
    <IconChevronRight v-if="sessionId !== null" :size="16" class="sac__go" />
  </button>
</template>

<style scoped>
/* 恒浅底卡片（RunningPill 同源底色 token）。 */
.sac {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
  width: fit-content;
  max-width: 100%;
  padding: var(--sp-2) var(--sp-3);
  background: var(--surface-c);
  color: var(--on-surface);
  border: 1px solid transparent;
  border-radius: var(--r-md);
  text-align: left;
  font-size: var(--fs-small);
}

.sac--link {
  cursor: pointer;
}

.sac--link:hover,
.sac--link:focus-visible,
.sac--link:active {
  background: var(--surface-c-high);
  border-color: var(--outline-variant);
}

.sac:disabled {
  cursor: default;
}

.sac__icon {
  flex: none;
  color: var(--primary);
}

.sac__main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sac__head {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
}

.sac__agent {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sac__running {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  flex: none;
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
}

.sac__done {
  flex: none;
  color: var(--state-success-fg);
}

.sac__desc {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--on-surface-variant);
  font-size: var(--fs-caption);
}

.sac__go {
  flex: none;
  color: var(--on-surface-variant);
}

.sac--link:hover .sac__go,
.sac--link:focus-visible .sac__go,
.sac--link:active .sac__go {
  color: var(--on-surface);
}
</style>
