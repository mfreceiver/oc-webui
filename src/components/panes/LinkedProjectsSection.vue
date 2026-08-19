<script setup lang="ts">
import { computed } from 'vue'
import type { DirectoryEntry } from '../../api/protocol'
import { directoryColor } from '../../composables/useDirectoryColor'
import { normalizeDirKey } from '../../composables/useProjectFavorites'
import { dirBasename, disambiguateByParent } from '../../utils/path'

/**
 * linked 项目分区（redesign §2.3）：项目行 = 色点 + dirBasename 名（同名目录
 * disambiguateByParent 消歧）+ 完整路径 + 计数行（activeRootSessionCount 活跃 /
 * rootSessionCount 会话；不在 getDirectories 结果里省略计数行，降级显示「—」）；
 * 点击 = 选中该目录最近活跃会话（无会话由上层 toast）；[×] unlink 需确认。
 */
const props = defineProps<{
  favorites: string[]
  /** getDirectories 结果；null = 获取失败（降级）。 */
  directories: DirectoryEntry[] | null
}>()

const emit = defineEmits<{
  /** 点击项目行：上层负责选中该目录最近活跃会话（或 toast 空态）。 */
  projectClick: [directory: string]
  /** unlink（已确认）：上层 toggleFavorite。 */
  unlink: [directory: string]
  openLinkDialog: []
}>()

const names = computed(() => {
  const display = disambiguateByParent(props.favorites)
  return new Map(props.favorites.map((dir, i) => [dir, display[i]]))
})

const dirIndex = computed(() => {
  const map = new Map<string, DirectoryEntry>()
  for (const entry of props.directories ?? []) {
    map.set(normalizeDirKey(entry.directory), entry)
  }
  return map
})

function entryFor(directory: string): DirectoryEntry | undefined {
  return dirIndex.value.get(normalizeDirKey(directory))
}

function countLine(directory: string): string | null {
  if (props.directories === null) return '—'
  const entry = entryFor(directory)
  if (!entry) return null
  const active = entry.activeRootSessionCount ?? 0
  const total = entry.rootSessionCount ?? 0
  return `${active} 活跃 · ${total} 会话`
}

function onUnlink(directory: string): void {
  if (window.confirm(`取消 link 项目「${dirBasename(directory)}」？`)) {
    emit('unlink', directory)
  }
}
</script>

<template>
  <section class="linked" aria-label="linked 项目">
    <header class="linked__header">
      <h2 class="pane-title">linked 项目</h2>
      <button
        type="button"
        class="linked__add"
        title="link 项目"
        aria-label="link 项目"
        @click="emit('openLinkDialog')"
      >
        +
      </button>
    </header>

    <div class="linked__scroll">
      <p v-if="favorites.length === 0" class="linked__empty">
        还没有 linked 项目，点击右上角 +
      </p>
      <div
        v-for="dir in favorites"
        :key="dir"
        class="project-row"
        role="button"
        tabindex="0"
        @click="emit('projectClick', dir)"
        @keydown.enter="emit('projectClick', dir)"
      >
        <span class="project-row__dot" :style="{ backgroundColor: directoryColor(dir) }" aria-hidden="true" />
        <span class="project-row__text">
          <span class="project-row__name">{{ names.get(dir) ?? dirBasename(dir) }}</span>
          <span class="project-row__path">{{ dir }}</span>
          <span v-if="countLine(dir)" class="project-row__counts">{{ countLine(dir) }}</span>
        </span>
        <button
          type="button"
          class="project-row__unlink"
          title="取消 link"
          aria-label="取消 link"
          @click.stop="onUnlink(dir)"
        >
          ×
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.linked {
  display: flex;
  flex-direction: column;
  flex: 1 1 40%;
  max-height: 40%;
  min-height: 0;
  border-top: 1px solid var(--outline-variant);
}

.linked__header {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-4) var(--sp-1);
  background: var(--bg);
}

.pane-title {
  font-size: var(--fs-small);
  font-weight: 600;
  color: var(--on-surface-variant);
  letter-spacing: 0.02em;
}

.linked__add {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  font-size: var(--fs-title);
  line-height: 1;
  color: var(--on-surface-variant);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.linked__add:hover {
  background: var(--surface-c);
  color: var(--on-surface);
}

.linked__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 var(--sp-2) var(--sp-2);
}

.linked__empty {
  padding: var(--sp-3) var(--sp-2);
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  text-align: center;
}

.project-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-md);
  cursor: pointer;
}

.project-row:hover {
  background: var(--surface-c);
}

.project-row__dot {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

.project-row__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}

.project-row__name {
  font-size: var(--fs-body);
  font-weight: 500;
  color: var(--on-surface);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.project-row__path,
.project-row__counts {
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.project-row__unlink {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  font-size: var(--fs-small);
  line-height: 1;
  color: var(--on-surface-variant);
  opacity: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.project-row:hover .project-row__unlink,
.project-row__unlink:focus-visible {
  opacity: 1;
}

.project-row__unlink:hover {
  background: var(--surface-c-high);
  color: var(--error);
}
</style>
