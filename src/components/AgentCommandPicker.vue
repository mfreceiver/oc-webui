<script setup lang="ts">
/**
 * agent 选择器（mvp-plan §4 屏 2，M3 Wave 1；M5 起 command 清单移除——仅 agent）：
 * 纯展示受控组件——不持有选中态（selectedAgent/draft 所有权在 MessageView，
 * F6 同源语义）。agent 下拉是「动作菜单」：选中即 emit，DOM 复位到「默认」
 * 项（选中态的权威展示在 MessageInput 的 agent 徽章 chip）。
 *
 * M5：command 过滤框/列表/select-command emit 已删除（用户 m00979：不再显示
 * /command 清单）；文件名与组件名保留（避免连锁改名），这里只承载 agent 下拉。
 *
 * F4（rev-sgpt）：loading（含跨目录切换在途——旧数据已清空）期间 agent 下拉
 * 禁用——不可操作非当前目录数据。
 */
import { computed } from 'vue'
import type { AgentEntry } from '../composables/useCatalogs'

const props = defineProps<{
  agents: AgentEntry[]
  loading: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{
  'select-agent': [name: string | null]
}>()

/** 「默认（不指定）」哨兵值——选中该项 = emit null（清除选择）。 */
const AGENT_NONE = ''

/** 选择器只展示非 hidden 的 agent（catalog 原样存储，过滤在视图层）。 */
const visibleAgents = computed(() => props.agents.filter((a) => a.hidden !== true))

function onAgentChange(e: Event): void {
  const el = e.target as HTMLSelectElement
  const value = el.value
  // 纯受控：选中即上抛并复位——不保留本地选中态。
  el.value = AGENT_NONE
  emit('select-agent', value === AGENT_NONE ? null : value)
}
</script>

<template>
  <div class="picker" data-testid="agent-command-picker">
    <label class="picker__field">
      <span class="picker__label">Agent</span>
      <select
        class="picker__agent-select"
        data-testid="picker-agent-select"
        :disabled="disabled || loading"
        @change="onAgentChange"
      >
        <option :value="AGENT_NONE">默认（不指定）</option>
        <option
          v-for="a in visibleAgents"
          :key="a.name"
          :value="a.name"
          :title="a.description"
        >
          {{ a.name }}{{ a.mode ? ` · ${a.mode}` : '' }}{{ a.native ? ' · 原生' : '' }}
        </option>
      </select>
      <span v-if="loading" class="picker__loading" data-testid="picker-loading">加载中…</span>
    </label>
  </div>
</template>

<style scoped>
.picker {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  padding: 0.35rem 0.1rem;
  font-size: 0.85rem;
}

.picker__field {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  min-width: 12rem;
}

.picker__label {
  color: var(--text);
  white-space: nowrap;
}

.picker__agent-select {
  padding: 0.25rem 0.4rem;
  font: inherit;
  font-size: 0.85rem;
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  max-width: 18rem;
}

.picker__loading {
  color: var(--warn);
  white-space: nowrap;
}
</style>