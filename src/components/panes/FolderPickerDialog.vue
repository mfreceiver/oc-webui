<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { FileEntry } from '../../api/contracts'
import { apiErrorCode, apiErrorStatus } from '../../api/errorCopy'
import { listFiles } from '../../api/resources'
import { ApiError } from '../../api/transport'
import { useProjectFavorites } from '../../composables/useProjectFavorites'
import DialogShell from '../DialogShell.vue'
import { IconArrowBack, IconChevronRight, IconClose, IconFolder, IconFolderOpen } from '../chat/icons'

const props = defineProps<{ open: boolean; linkedDirectories: string[] }>()
const emit = defineEmits<{ close: []; linked: [directory: string] }>()

const { addFavorite } = useProjectFavorites()
const current = ref('/home')
const manual = ref('/home')
const entries = ref<FileEntry[]>([])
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
  const first = parents[0]
  if (first === undefined) return '/home'
  const common: string[] = []
  const max = Math.min(...parents.map((parts) => parts.length))
  for (let index = 0; index < max; index += 1) {
    const segment = first[index]
    if (segment === undefined) break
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
  if (value instanceof ApiError && (
    apiErrorStatus(value) === 403 ||
    apiErrorCode(value) === 'forbidden' ||
    apiErrorCode(value) === 'directory_not_allowed'
  )) {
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
    const result = await listFiles(target, { directory: target })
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
  <!-- F-027：遮罩/面板/圆角/焦点圈闭/z-index 迁入 DialogShell 共享壳；
       列表型面板（flex 列布局 + max-height 滚动）经 panelClass 覆盖。 -->
  <DialogShell
    :open="open"
    labelled-by="folder-picker-title"
    :max-width="560"
    panel-class="folder-picker__panel"
    @request-close="emit('close')"
  >
    <div class="folder-picker__body">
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
          <code class="truncate-single">{{ current }}</code>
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
            <span class="folder-picker__entry-name truncate-single">{{ entry.name }}</span>
            <IconChevronRight :size="16" />
          </button>
          <p v-if="visibleDirectories.length === 0">没有子目录</p>
        </div>

        <footer>
          <button type="button" @click="emit('close')">取消</button>
          <button type="button" data-testid="folder-picker-confirm" @click="confirm">连接此目录</button>
        </footer>
    </div>
  </DialogShell>
</template>

<style scoped>
/* min-height:0 允许在面板 max-height 内收缩（否则 min-height:auto 按内容撑开，
   列表永不触发滚动——面板外内容溢出但不可达）。 */
.folder-picker__body { display: flex; flex-direction: column; gap: var(--sp-3); min-height: 0; }
.folder-picker__body header, .folder-picker__body footer, .folder-picker__location, .folder-picker__manual { display: flex; align-items: center; gap: var(--sp-2); }
.folder-picker__body header { justify-content: space-between; }
.folder-picker__body h2 { display: flex; align-items: center; gap: var(--sp-2); margin: 0; font-size: var(--fs-title); }
.folder-picker__manual input { min-width: 0; flex: 1; border: 1px solid var(--outline-variant); border-radius: var(--r-md); padding: var(--sp-2) var(--sp-3); background: transparent; color: var(--on-surface); font-size: var(--fs-body); }
.folder-picker__manual input::placeholder { color: var(--on-surface-variant); }
.folder-picker__manual input:focus { border-color: var(--primary); }
.folder-picker__manual input:disabled { opacity: var(--opacity-disabled); }
.folder-picker__location code { color: var(--on-surface-variant); font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
/* flex:1 让列表在 body 收缩后的剩余空间内成为滚动区（flex:1 1 auto +
   min-height 基线共同约束滚动触发高度）。 */
.folder-picker__list { flex: 1; min-height: 140px; overflow: auto; display: grid; align-content: start; gap: var(--sp-1); }
.folder-picker__list button { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-3); border-radius: var(--r-md); text-align: left; }
.folder-picker__list button:hover { background: var(--surface-c); }
.folder-picker__entry-name { flex: 1; }
.folder-picker__body footer { justify-content: flex-end; }

/* Button hierarchy: "连接此目录" primary, others secondary/text */
.folder-picker__body footer button:last-child { background: var(--primary); color: var(--on-primary); border: none; border-radius: var(--r-md); height: var(--control-height); padding: 0 var(--sp-4); font-size: var(--fs-body); font-weight: var(--fw-medium); cursor: pointer; }
.folder-picker__body footer button:last-child:disabled { opacity: var(--opacity-disabled); cursor: not-allowed; }
.folder-picker__body footer button:first-child { background: transparent; color: var(--on-surface); border: none; border-radius: var(--r-md); height: var(--control-height); padding: 0 var(--sp-3); font-size: var(--fs-body); cursor: pointer; }
.folder-picker__body footer button:first-child:hover { background: var(--surface-c); }
.folder-picker__manual button { background: transparent; color: var(--on-surface-variant); border: 1px solid var(--outline-variant); border-radius: var(--r-md); height: var(--control-height); padding: 0 var(--sp-3); font-size: var(--fs-body); cursor: pointer; }
.folder-picker__manual button:hover { background: var(--surface-c); }
.folder-picker__location button { background: transparent; color: var(--on-surface-variant); border: 1px solid var(--outline-variant); border-radius: var(--r-md); height: var(--control-height); padding: 0 var(--sp-3); font-size: var(--fs-body); cursor: pointer; }
.folder-picker__location button:hover { background: var(--surface-c); }
.folder-picker__location button:disabled { opacity: var(--opacity-disabled); cursor: not-allowed; }
</style>

<style>
/* F-027：面板壳属 DialogShell（子组件作用域），列表型面板的滚动/布局覆盖
   经 panelClass 挂载——非 scoped 块（类名唯一，无全局碰撞面）。 */
.folder-picker__panel {
  max-height: min(620px, calc(100vh - 40px));
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  padding: var(--sp-4);
  background: var(--surface);
  color: var(--on-surface);
}
</style>
