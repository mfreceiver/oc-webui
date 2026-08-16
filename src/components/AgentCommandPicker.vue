<script setup lang="ts">
/**
 * agent/command 选择器（mvp-plan §4 屏 2，M3 Wave 1）：纯展示受控组件——
 * 不持有选中态（selectedAgent/draft 所有权在 MessageView，F6 同源语义）。
 * agent 下拉是「动作菜单」：选中即 emit，DOM 复位到「默认」项（选中态的
 * 权威展示在 MessageInput 的 agent 徽章 chip）；command 列表点击即 emit。
 *
 * F4（rev-sgpt）：loading（含跨目录切换在途——旧数据已清空）期间 agent
 * 下拉 / command 过滤框 / command 项全部禁用——不可操作非当前目录数据。
 */
import { computed, ref } from 'vue'
import type { AgentEntry, CommandEntry } from '../composables/useCatalogs'

const props = defineProps<{
  agents: AgentEntry[]
  commands: CommandEntry[]
  loading: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{
  'select-agent': [name: string | null]
  'select-command': [entry: CommandEntry]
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

/** command 过滤（name/description 不区分大小写的包含匹配）。 */
const commandFilter = ref('')
const visibleCommands = computed(() => {
  const q = commandFilter.value.trim().toLowerCase()
  if (q === '') return props.commands
  return props.commands.filter(
    (c) =>
      c.name.toLowerCase().includes(q) ||
      (c.description?.toLowerCase().includes(q) ?? false),
  )
})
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
    <div class="picker__field">
      <input
        v-model="commandFilter"
        class="picker__command-filter"
        data-testid="picker-command-filter"
        type="text"
        placeholder="过滤命令（名称/说明）…"
        :disabled="disabled || loading"
      />
      <ul
        v-if="visibleCommands.length > 0"
        class="picker__commands"
        data-testid="picker-command-list"
      >
        <li v-for="c in visibleCommands" :key="c.name">
          <button
            type="button"
            class="picker__command"
            data-testid="picker-command-item"
            :disabled="disabled || loading"
            :title="c.description"
            @click="emit('select-command', c)"
          >
            <span class="picker__command-name">/{{ c.name }}</span>
            <span v-if="c.description" class="picker__command-desc">{{ c.description }}</span>
          </button>
        </li>
      </ul>
      <p v-else class="picker__empty" data-testid="picker-command-empty">
        {{ commands.length === 0 ? '暂无命令' : '无匹配命令' }}
      </p>
    </div>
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

.picker__field:last-child {
  flex: 1;
}

.picker__label {
  color: var(--text);
  white-space: nowrap;
}

.picker__agent-select,
.picker__command-filter {
  padding: 0.25rem 0.4rem;
  font: inherit;
  font-size: 0.85rem;
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
}

.picker__agent-select {
  max-width: 18rem;
}

.picker__command-filter {
  width: 100%;
  flex: 1;
}

.picker__loading {
  color: var(--warn);
  white-space: nowrap;
}

.picker__commands {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin: 0.35rem 0 0;
  padding: 0;
  list-style: none;
}

.picker__command {
  display: inline-flex;
  align-items: baseline;
  gap: 0.4rem;
  padding: 0.15rem 0.55rem;
  font: inherit;
  font-size: 0.8rem;
  color: var(--text-h);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  cursor: pointer;
}

.picker__command:not(:disabled):hover {
  background: var(--code-bg);
}

.picker__command:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.picker__command-name {
  font-weight: 600;
}

.picker__command-desc {
  color: var(--text);
  font-size: 0.75rem;
}

.picker__empty {
  margin: 0.35rem 0 0;
  font-size: 0.8rem;
  color: var(--text);
}
</style>
