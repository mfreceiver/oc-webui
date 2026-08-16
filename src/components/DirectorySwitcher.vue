<script setup lang="ts">
// 目录切换器（mvp-plan §4 屏 1）：下拉选择当前 directory。
// null = sidecar 默认目录。选项显示 title + directory 缩略 + rootSessionCount。
import { computed } from 'vue'
import type { DirectoryEntry } from '../api/protocol'

const props = defineProps<{
  directories: DirectoryEntry[]
  modelValue: string | null
}>()

const emit = defineEmits<{ 'update:modelValue': [d: string | null] }>()

const selected = computed<string | null>({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v),
})

const current = computed(
  () => props.directories.find((d) => d.directory === props.modelValue) ?? null,
)

/** 长路径只留最后两段（`/home/mar/a/b` → `…/a/b`）。 */
function shortPath(p: string): string {
  const segs = p.split('/').filter(Boolean)
  return segs.length <= 2 ? p : `…/${segs.slice(-2).join('/')}`
}
</script>

<template>
  <div class="dir-switcher" data-testid="directory-switcher">
    <select v-model="selected" :disabled="directories.length === 0" aria-label="切换目录">
      <option :value="null">默认目录（sidecar）</option>
      <option v-for="d in directories" :key="d.directory" :value="d.directory">
        {{ d.title ?? '未命名' }} · {{ shortPath(d.directory) }} · {{ d.rootSessionCount ?? 0 }} 会话
      </option>
    </select>
    <p v-if="current" class="dir-switcher__current" :title="current.directory">
      {{ current.directory }}（根会话 {{ current.rootSessionCount ?? 0 }}）
    </p>
    <p v-else-if="directories.length === 0" class="dir-switcher__empty">目录数据不可用</p>
  </div>
</template>

<style scoped>
.dir-switcher select {
  width: 100%;
  padding: 0.35rem 0.5rem;
  font: inherit;
  color: var(--text-h);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
}

.dir-switcher__current {
  margin: 0.3rem 0 0;
  font-size: 0.72rem;
  color: var(--text);
  word-break: break-all;
}

.dir-switcher__empty {
  margin: 0.3rem 0 0;
  font-size: 0.75rem;
  color: var(--text);
}
</style>
