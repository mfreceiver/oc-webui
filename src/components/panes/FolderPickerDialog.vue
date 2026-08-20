<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ApiError } from '../../api/client'
import { listDir } from '../../api/endpoints'
import type { LegacyEntry } from '../../api/protocol'
import { useProjectFavorites } from '../../composables/useProjectFavorites'
import { IconArrowBack, IconChevronRight, IconClose, IconFolder, IconFolderOpen } from '../chat/icons'

const props = defineProps<{ open: boolean; linkedDirectories: string[] }>()
const emit = defineEmits<{ close: []; linked: [directory: string] }>()

const { addFavorite } = useProjectFavorites()
const current = ref('/home')
const manual = ref('/home')
const entries = ref<LegacyEntry[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
let generation = 0

function normalize(path: string): string {
  const trimmed = path.trim()
  if (trimmed === '' || trimmed === '/') return '/'
  return trimmed.replace(/\/+$/g, '')
}

function parent(path: string): string {
  const normalized = normalize(path)
  if (normalized === '/') return '/'
  const index = normalized.lastIndexOf('/')
  return index <= 0 ? '/' : normalized.slice(0, index)
}

function commonParent(paths: string[]): string {
  if (paths.length === 0) return '/home'
  const parents = paths.map((path) => parent(path).split('/').filter(Boolean))
  const common: string[] = []
  const max = Math.min(...parents.map((parts) => parts.length))
  for (let index = 0; index < max; index += 1) {
    const segment = parents[0][index]
    if (!parents.every((parts) => parts[index] === segment)) break
    common.push(segment)
  }
  return common.length === 0 ? '/' : `/${common.join('/')}`
}

const visibleDirectories = computed(() =>
  [...entries.value]
    .filter((entry) => entry.type === 'directory' && !entry.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name)),
)

function errorCopy(value: unknown): string {
  if (value instanceof ApiError && (value.httpStatus === 403 || value.code === 'forbidden')) {
    return '该路径不允许访问'
  }
  return value instanceof Error ? value.message : String(value)
}

async function load(path: string): Promise<void> {
  const target = normalize(path)
  const run = ++generation
  current.value = target
  manual.value = target
  loading.value = true
  error.value = null
  try {
    const result = await listDir(target, target)
    if (run !== generation) return
    entries.value = result
  } catch (cause) {
    if (run !== generation) return
    entries.value = []
    error.value = errorCopy(cause)
  } finally {
    if (run === generation) loading.value = false
  }
}

function confirm(): void {
  addFavorite(current.value)
  emit('linked', current.value)
  emit('close')
}

function onKeydown(event: KeyboardEvent): void {
  if (props.open && event.key === 'Escape') emit('close')
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    void load(commonParent(props.linkedDirectories))
  },
  { immediate: true },
)

document.addEventListener('keydown', onKeydown)
onBeforeUnmount(() => {
  generation += 1
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="folder-picker" @mousedown.self="emit('close')">
      <section class="folder-picker__panel" role="dialog" aria-modal="true" aria-labelledby="folder-picker-title">
        <header>
          <!-- Wave 3 F4：Material `folder_open` 标题图标。 -->
          <h2 id="folder-picker-title"><IconFolderOpen :size="18" />浏览文件夹</h2>
          <button type="button" aria-label="关闭" @click="emit('close')"><IconClose :size="16" /></button>
        </header>

        <form class="folder-picker__manual" @submit.prevent="load(manual)">
          <input v-model="manual" data-testid="folder-picker-manual" aria-label="手动路径" placeholder="输入目录路径" />
          <button type="submit" data-testid="folder-picker-go">前往</button>
        </form>

        <div class="folder-picker__location">
          <button
            type="button"
            data-testid="folder-picker-up"
            :disabled="current === '/' || loading"
            @click="load(parent(current))"
          >
            <!-- Wave 3 F4：Material `arrow_back`。 -->
            <IconArrowBack :size="14" />上级
          </button>
          <code>{{ current }}</code>
        </div>

        <p v-if="loading">正在读取…</p>
        <p v-else-if="error" data-testid="folder-picker-error">{{ error }}</p>
        <div v-else class="folder-picker__list">
          <button
            v-for="entry in visibleDirectories"
            :key="entry.absolute"
            type="button"
            data-testid="folder-picker-entry"
            @click="load(entry.absolute)"
          >
            <!-- Wave 3 F4：目录行 Material `folder` + 尾随 `chevron_right`。 -->
            <IconFolder :size="16" />
            <span class="folder-picker__entry-name">{{ entry.name }}</span>
            <IconChevronRight :size="16" />
          </button>
          <p v-if="visibleDirectories.length === 0">没有子目录</p>
        </div>

        <footer>
          <button type="button" @click="emit('close')">取消</button>
          <button type="button" data-testid="folder-picker-confirm" @click="confirm">连接此目录</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.folder-picker { position: fixed; inset: 0; z-index: var(--z-modal); display: grid; place-items: center; padding: 20px; background: var(--scrim); }
.folder-picker__panel { width: min(560px, 100%); max-height: min(620px, calc(100vh - 40px)); display: flex; flex-direction: column; gap: 12px; padding: 18px; border: 1px solid var(--outline-variant); border-radius: 12px; background: var(--surface); color: var(--on-surface); box-shadow: var(--shadow-modal); }
.folder-picker__panel header, .folder-picker__panel footer, .folder-picker__location, .folder-picker__manual { display: flex; align-items: center; gap: 8px; }
.folder-picker__panel header { justify-content: space-between; }
.folder-picker__panel h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: var(--fs-16); }
.folder-picker__manual input { min-width: 0; flex: 1; border: 1px solid var(--outline-variant); border-radius: 8px; padding: 8px 12px; background: transparent; color: var(--on-surface); font-size: var(--fs-body); }
.folder-picker__manual input::placeholder { color: var(--on-surface-variant); }
.folder-picker__manual input:focus { border-color: var(--primary); }
.folder-picker__manual input:disabled { opacity: 0.45; }
.folder-picker__location code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--on-surface-variant); font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
.folder-picker__list { min-height: 140px; overflow: auto; display: grid; align-content: start; gap: 4px; }
.folder-picker__list button { display: flex; align-items: center; gap: 8px; padding: 9px; border-radius: 8px; text-align: left; }
.folder-picker__list button:hover { background: var(--surface-c); }
.folder-picker__entry-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.folder-picker__panel footer { justify-content: flex-end; }

/* Button hierarchy: "连接此目录" primary, others secondary/text */
.folder-picker__panel footer button:last-child { background: var(--primary); color: var(--on-primary); border: none; border-radius: 8px; height: 36px; padding: 0 16px; font-size: var(--fs-body); font-weight: var(--fw-medium); cursor: pointer; }
.folder-picker__panel footer button:last-child:disabled { opacity: 0.45; cursor: not-allowed; }
.folder-picker__panel footer button:first-child { background: transparent; color: var(--on-surface); border: none; border-radius: 8px; height: 36px; padding: 0 12px; font-size: var(--fs-body); cursor: pointer; }
.folder-picker__panel footer button:first-child:hover { background: var(--surface-c); }
.folder-picker__manual button { background: transparent; color: var(--on-surface-variant); border: 1px solid var(--outline-variant); border-radius: 8px; height: 36px; padding: 0 12px; font-size: var(--fs-body); cursor: pointer; }
.folder-picker__manual button:hover { background: var(--surface-c); }
.folder-picker__location button { background: transparent; color: var(--on-surface-variant); border: 1px solid var(--outline-variant); border-radius: 8px; height: 36px; padding: 0 12px; font-size: var(--fs-body); cursor: pointer; }
.folder-picker__location button:hover { background: var(--surface-c); }
.folder-picker__location button:disabled { opacity: 0.45; cursor: not-allowed; }
</style>
