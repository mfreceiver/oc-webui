<script setup lang="ts">
/**
 * 子 agent 派发卡（需求 2，ocdroid SubAgentCard 模式）：
 *  - 数据源是 blocks.ts 的 SubAgentBlock（tool 名 === 'task' 的 part 独立块）；
 *  - Lane F1：改用 ToolCardShell interactive 形态，统一卡片视觉体系；
 *  - AccountTree 图标（primary 色）+ agent 加粗 + 四态徽标 + description 副行
 *    + ChevronRight 尾箭头；
 *  - 整行可点 = 导航到子会话（emit select；由 ChatView → MainShell 的
 *    onSelectSession({id, directory}) 链消费）。sessionId 缺失 → disabled。
 */
import { computed } from 'vue'
import { IconAccountTree } from './icons'
import ToolCardShell from './ToolCardShell.vue'

const props = withDefaults(defineProps<{
  agentName?: string | null
  description?: string | null
  sessionId?: string | null
  running?: boolean
  /** part.state.status 原值透传。 */
  status?: string | null
}>(), { agentName: null, description: null, sessionId: null, running: false, status: null })

const emit = defineEmits<{ select: [] }>()

function clipSubtitle(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized.length <= 50 ? normalized : `${normalized.slice(0, 50)}…`
}

const subtitle = computed(() => clipSubtitle(props.description ?? ''))

/** PartCards.vue:72-76 同款四态归一：asString 后逐个比对字面量，不裸 as。 */
const normalizedStatus = computed<'success' | 'error' | 'running' | 'pending' | null>(() => {
  const s = props.status
  if (s === 'success' || s === 'error' || s === 'running' || s === 'pending') return s
  return null
})
</script>

<template>
  <ToolCardShell
    class="sac"
    interactive
    :icon="IconAccountTree"
    :title="agentName ?? '子 agent'"
    :subtitle="subtitle"
    :status="normalizedStatus"
    :chevron="sessionId !== null"
    :disabled="sessionId === null"
    data-testid="subagent-card"
    @select="emit('select')"
  />
</template>

<style scoped>
/* Lane F1：与工具卡完全同构，仅图标色 primary 区分。 */
.sac :deep(.tool-card__icon) {
  color: var(--primary);
}
</style>
