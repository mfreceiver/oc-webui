<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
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
  collapsed?: boolean
}>()

const emit = defineEmits<{
  /** 点击项目行：上层负责选中该目录最近活跃会话（或 toast 空态）。 */
  projectClick: [directory: string]
  /** unlink（已确认）：上层 toggleFavorite。 */
  unlink: [directory: string]
  openLinkDialog: []
  openFolderPicker: []
  toggleCollapse: []
}>()

const addButton = ref<HTMLButtonElement | null>(null)
const menuEl = ref<HTMLElement | null>(null)
const menuOpen = ref(false)
const menuStyle = ref<Record<string, string>>({})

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

function closeMenu(): void {
  if (!menuOpen.value) return
  menuOpen.value = false
  removeMenuListeners()
  void nextTick(() => addButton.value?.focus())
}

function onMenuPointer(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof Node)) return
  if (menuEl.value?.contains(target) || addButton.value?.contains(target)) return
  closeMenu()
}

function onMenuKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') closeMenu()
}

function addMenuListeners(): void {
  document.addEventListener('mousedown', onMenuPointer)
  document.addEventListener('keydown', onMenuKey)
  window.addEventListener('resize', closeMenu)
  window.addEventListener('scroll', closeMenu, true)
}

function removeMenuListeners(): void {
  document.removeEventListener('mousedown', onMenuPointer)
  document.removeEventListener('keydown', onMenuKey)
  window.removeEventListener('resize', closeMenu)
  window.removeEventListener('scroll', closeMenu, true)
}

async function toggleAddMenu(): Promise<void> {
  if (menuOpen.value) {
    closeMenu()
    return
  }
  menuOpen.value = true
  await nextTick()
  const rect = addButton.value?.getBoundingClientRect()
  if (rect !== undefined) {
    const width = 210
    const height = menuEl.value?.offsetHeight ?? 92
    const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8)
    const top = rect.bottom + height + 6 <= window.innerHeight
      ? rect.bottom + 6
      : Math.max(8, rect.top - height - 6)
    menuStyle.value = { left: `${left}px`, top: `${top}px`, width: `${width}px` }
  }
  addMenuListeners()
  menuEl.value?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
}

function chooseAdd(kind: 'sessions' | 'folder'): void {
  if (kind === 'sessions') emit('openLinkDialog')
  else emit('openFolderPicker')
  closeMenu()
}

onBeforeUnmount(removeMenuListeners)
</script>

<template>
  <section class="linked" :class="{ 'linked--collapsed': collapsed }" aria-label="linked 项目">
    <header class="linked__header">
      <h2 class="pane-title">
        linked 项目 <span class="pane-count" data-testid="projects-section-count">{{ favorites.length }}</span>
      </h2>
      <div class="linked__actions">
        <button
          ref="addButton"
          type="button"
          class="linked__add"
          data-testid="link-project-menu-trigger"
          title="link 项目"
          aria-label="link 项目"
          aria-haspopup="menu"
          :aria-expanded="menuOpen"
          @click="toggleAddMenu"
        >
          +
        </button>
        <button
          type="button"
          class="collapse-toggle"
          data-testid="projects-collapse-toggle"
          :aria-expanded="!collapsed"
          :aria-label="collapsed ? '展开 linked 项目' : '折叠 linked 项目'"
          @click="emit('toggleCollapse')"
        >
          {{ collapsed ? '›' : '⌄' }}
        </button>
      </div>
    </header>

    <div v-if="!collapsed" class="linked__scroll">
      <p v-if="favorites.length === 0" class="linked__empty">
        还没有 linked 项目，点击右上角 +
      </p>
      <div
        v-for="dir in favorites"
        :key="dir"
        class="project-row"
        data-testid="linked-project-row"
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
    <Teleport to="body">
      <div v-if="menuOpen" ref="menuEl" class="linked-add-menu" role="menu" :style="menuStyle">
        <button type="button" role="menuitem" data-testid="link-project-existing" @click="chooseAdd('sessions')">
          找有会话的目录
        </button>
        <button type="button" role="menuitem" data-testid="link-project-browse" @click="chooseAdd('folder')">
          浏览文件夹
        </button>
      </div>
    </Teleport>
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

.linked--collapsed {
  flex: none;
  max-height: none;
  min-height: auto;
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

.pane-count {
  color: var(--on-surface-variant);
  font-weight: 400;
}

.linked__actions {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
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

.linked-add-menu { position: fixed; z-index: 1200; display: grid; gap: 2px; padding: 6px; border: 1px solid var(--outline-variant); border-radius: 10px; background: var(--surface); box-shadow: 0 12px 32px rgb(0 0 0 / 22%); }
.linked-add-menu button { padding: 9px 10px; border-radius: 7px; color: var(--on-surface); text-align: left; }
.linked-add-menu button:hover, .linked-add-menu button:focus-visible { background: var(--surface-c); outline: none; }

.collapse-toggle {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--on-surface-variant);
  border-radius: var(--r-pill);
}

.collapse-toggle:hover {
  color: var(--on-surface);
  background: var(--surface-c);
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
