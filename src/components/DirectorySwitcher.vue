<script setup lang="ts">
// 目录切换器（M4A：目录项加收藏星标）。原生 <option> 无法内嵌交互按钮，
// 改为折叠式行列表：星标（toggleFavorite）+ 选择按钮（切换目录）并存。
// null = sidecar 默认目录；选项显示 title（缺省 basename）+ 路径缩略 + rootSessionCount。
import { computed, ref } from 'vue'
import type { DirectoryEntry } from '../api/protocol'
import { normalizeDirKey } from '../composables/useProjectFavorites'
import { dirBasename } from '../utils/path'

const props = defineProps<{
  directories: DirectoryEntry[]
  modelValue: string | null
  /** 已收藏目录的 normalize 键集合（useProjectFavorites.favoriteKeys）。 */
  favoriteKeys?: Set<string>
}>()

const emit = defineEmits<{
  'update:modelValue': [d: string | null]
  toggleFavorite: [d: string]
}>()

const open = ref(false)

const current = computed(
  () => props.directories.find((d) => d.directory === props.modelValue) ?? null,
)

const toggleLabel = computed(() => {
  if (props.modelValue === null) return '默认目录（sidecar）'
  return current.value?.title ?? dirBasename(props.modelValue)
})

function choose(d: string | null): void {
  emit('update:modelValue', d)
  open.value = false
}

function isFav(dir: string): boolean {
  return props.favoriteKeys?.has(normalizeDirKey(dir)) === true
}

function onStar(dir: string): void {
  emit('toggleFavorite', dir) // 不关闭菜单、不切换目录（纯收藏操作）
}

/** 长路径只留最后两段（`/home/mar/a/b` → `…/a/b`）。 */
function shortPath(p: string): string {
  const segs = p.split('/').filter(Boolean)
  return segs.length <= 2 ? p : `…/${segs.slice(-2).join('/')}`
}
</script>

<template>
  <div class="dir-switcher" data-testid="directory-switcher">
    <button
      type="button"
      class="dir-switcher__toggle"
      data-testid="dir-switcher-toggle"
      :disabled="directories.length === 0"
      :aria-expanded="open"
      @click="open = !open"
    >
      目录：{{ toggleLabel }} ▾
    </button>
    <ul v-if="open && directories.length > 0" class="dir-switcher__menu">
      <li class="dir-switcher__row">
        <span class="dir-switcher__star dir-switcher__star--none" aria-hidden="true">·</span>
        <button
          type="button"
          class="dir-switcher__option"
          :class="{ 'is-current': modelValue === null }"
          data-testid="dir-option"
          @click="choose(null)"
        >
          默认目录（sidecar）
        </button>
      </li>
      <li v-for="d in directories" :key="d.directory" class="dir-switcher__row">
        <button
          type="button"
          class="dir-switcher__star"
          :class="{ 'is-fav': isFav(d.directory) }"
          data-testid="dir-star"
          :aria-pressed="isFav(d.directory)"
          :aria-label="isFav(d.directory) ? `取消收藏 ${d.directory}` : `收藏 ${d.directory}`"
          @click="onStar(d.directory)"
        >
          {{ isFav(d.directory) ? '★' : '☆' }}
        </button>
        <button
          type="button"
          class="dir-switcher__option"
          :class="{ 'is-current': d.directory === modelValue }"
          data-testid="dir-option"
          @click="choose(d.directory)"
        >
          {{ d.title ?? dirBasename(d.directory) }} · {{ shortPath(d.directory) }} ·
          {{ d.rootSessionCount ?? 0 }} 会话
        </button>
      </li>
    </ul>
    <p v-if="current" class="dir-switcher__current" :title="current.directory">
      {{ current.directory }}（根会话 {{ current.rootSessionCount ?? 0 }}）
    </p>
    <p v-else-if="directories.length === 0" class="dir-switcher__empty">目录数据不可用</p>
  </div>
</template>

<style scoped>
.dir-switcher {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.dir-switcher__toggle {
  padding: 0.35rem 0.5rem;
  font: inherit;
  color: var(--text-h);
  text-align: left;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  cursor: pointer;
}

.dir-switcher__toggle:disabled {
  cursor: default;
  opacity: 0.6;
}

.dir-switcher__menu {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  margin: 0;
  padding: 0.25rem;
  list-style: none;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--code-bg);
  max-height: 16rem;
  overflow-y: auto;
}

.dir-switcher__row {
  display: flex;
  align-items: stretch;
  gap: 0.15rem;
}

.dir-switcher__star {
  flex-shrink: 0;
  width: 1.6rem;
  padding: 0;
  font-size: 0.9rem;
  line-height: 1;
  color: var(--text);
  background: none;
  border: none;
  cursor: pointer;
}

.dir-switcher__star.is-fav {
  color: var(--warn);
}

.dir-switcher__star--none {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--border);
}

.dir-switcher__option {
  flex: 1;
  min-width: 0;
  padding: 0.3rem 0.4rem;
  font: inherit;
  font-size: 0.8rem;
  text-align: left;
  color: var(--text-h);
  background: none;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dir-switcher__option:hover {
  background: var(--panel-bg);
}

.dir-switcher__option.is-current {
  font-weight: 600;
  text-decoration: underline;
}

.dir-switcher__current {
  margin: 0;
  font-size: 0.72rem;
  color: var(--text);
  word-break: break-all;
}

.dir-switcher__empty {
  margin: 0;
  font-size: 0.75rem;
  color: var(--text);
}
</style>
