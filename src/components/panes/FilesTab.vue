<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ApiError } from '../../api/client'
import { getFileContent, listDir } from '../../api/endpoints'
import { errorCopy } from '../../api/errorCopy'
import type { LegacyContent, LegacyEntry } from '../../api/protocol'
import { normalizeDirKey } from '../../composables/useProjectFavorites'
import { useRightPane } from '../../composables/useRightPane'
import FilePreview from '../chat/FilePreview.vue'
import { IconArrowBack, IconCloudOff, IconDescription, IconFolder, IconMoreVert, IconVisibility, IconVisibilityOff } from '../chat/icons'
import FileBrowseDialog from './FileBrowseDialog.vue'

const props = defineProps<{ directory: string }>()

const { fileRequest, openFile } = useRightPane()
const cwd = ref('')
const history = ref<string[]>([])
const entries = ref<LegacyEntry[]>([])
const loading = ref(false)
const error = ref<unknown>(null)
const selectedPath = ref<string | null>(null)
const showHidden = ref(false)
const menuOpenFor = ref<string | null>(null)
const browseTarget = ref<{ path: string; filename: string } | null>(null)
const lastBrowseEntryPath = ref<string | null>(null)
const downloadError = ref<string | null>(null)
/** 最后 n 个条目的菜单应向上弹出避免被右栏 overflow 裁剪。 */
const menuUpwardCount = 2
let loadGeneration = 0

function normalizePath(value: string): string {
  const trimmed = value.trim()
  if (trimmed === '' || trimmed === '/') return '/'
  return trimmed.replace(/\/+$/, '')
}

const rootPath = computed(() => normalizePath(props.directory))

function isWithinRoot(path: string): boolean {
  const root = rootPath.value
  return path === root || (root === '/' ? path.startsWith('/') : path.startsWith(`${root}/`))
}

const visibleEntries = computed(() =>
  [...entries.value]
    .filter((entry) => showHidden.value || !entry.name.startsWith('.'))
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
      return a.name.localeCompare(b.name)
    }),
)

const breadcrumbs = computed(() => {
  const root = rootPath.value
  const rootLabel = root === '/' ? '/' : (root.split('/').filter(Boolean).at(-1) ?? root)
  const crumbs = [{ label: rootLabel, path: root }]
  if (cwd.value === root || !isWithinRoot(cwd.value)) return crumbs
  const relative = cwd.value.slice(root === '/' ? 1 : root.length + 1)
  const parts = relative.split('/').filter(Boolean)
  let target = root
  for (const part of parts) {
    target = target === '/' ? `/${part}` : `${target}/${part}`
    crumbs.push({ label: part, path: target })
  }
  return crumbs
})

const errorMessage = computed(() => {
  if (error.value === null) return null
  if (
    (error.value instanceof ApiError && error.value.httpStatus === 403) ||
    (typeof error.value === 'object' && error.value !== null && 'httpStatus' in error.value &&
      (error.value as { httpStatus?: unknown }).httpStatus === 403)
  ) {
    return '该路径不允许访问'
  }
  return errorCopy(error.value)
})

async function loadDirectory(path: string = cwd.value): Promise<void> {
  const target = normalizePath(path)
  if (!isWithinRoot(target)) return
  const generation = ++loadGeneration
  loading.value = true
  error.value = null
  entries.value = []
  try {
    const result = await listDir(target, rootPath.value)
    if (generation !== loadGeneration) return
    cwd.value = target
    entries.value = result
  } catch (cause) {
    if (generation !== loadGeneration) return
    error.value = cause
  } finally {
    if (generation === loadGeneration) loading.value = false
  }
}

function openEntry(entry: LegacyEntry): void {
  if (entry.type === 'directory') {
    const target = normalizePath(entry.absolute)
    if (!isWithinRoot(target)) return
    history.value.push(cwd.value)
    void loadDirectory(target)
    return
  }
  selectedPath.value = entry.path
  openFile({ directory: props.directory, path: entry.path })
}

function goBack(): void {
  const target = history.value.pop()
  if (target !== undefined) void loadDirectory(target)
}

function jumpTo(path: string): void {
  if (path === cwd.value) return
  history.value.push(cwd.value)
  void loadDirectory(path)
}

/** 条件挂载时消费 openFile 已提前写入的请求，也支持列表外直接预览。 */
function consumeFileRequest(): void {
  const request = fileRequest.value
  if (request === null || normalizeDirKey(request.directory) !== normalizeDirKey(props.directory)) return
  selectedPath.value = request.path
}

function closePreview(): void {
  selectedPath.value = null
}

function toggleMenu(entry: LegacyEntry): void {
  if (menuOpenFor.value === entry.absolute) {
    menuOpenFor.value = null
  } else {
    menuOpenFor.value = entry.absolute
  }
}

function openBrowse(entry: LegacyEntry): void {
  browseTarget.value = {
    path: entry.path,
    filename: entry.name,
  }
  lastBrowseEntryPath.value = entry.absolute
  menuOpenFor.value = null
}

function closeBrowse(): void {
  browseTarget.value = null
  // 恢复焦点到触发文件行按钮
  if (lastBrowseEntryPath.value !== null) {
    const absPath = lastBrowseEntryPath.value
    lastBrowseEntryPath.value = null
    const btn = document.querySelector<HTMLElement>(
      `[data-testid="files-entry"][data-abs="${CSS.escape(absPath)}"]`,
    )
    if (btn && typeof btn.focus === 'function') btn.focus()
  }
}

async function downloadFile(entry: LegacyEntry): Promise<void> {
  menuOpenFor.value = null
  downloadError.value = null
  try {
    const body = await getFileContent(props.directory, entry.path)
    triggerDownload(body, entry.name)
  } catch (error) {
    downloadError.value = errorCopy(error)
  }
}

function triggerDownload(body: LegacyContent, filename: string): void {
  let blob: Blob
  if (body.type === 'text') {
    blob = new Blob([body.content], { type: 'text/plain;charset=utf-8' })
  } else {
    const binary = atob(body.content)
    const buffer = new ArrayBuffer(binary.length)
    const bytes = new Uint8Array(buffer)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const mime = typeof body.mimeType === 'string' && body.mimeType !== ''
      ? body.mimeType
      : 'application/octet-stream'
    blob = new Blob([bytes], { type: mime })
  }
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

function onDocumentMousedown(event: MouseEvent): void {
  if (menuOpenFor.value !== null) {
    const target = event.target
    if (!(target instanceof HTMLElement)) {
      menuOpenFor.value = null
      return
    }
    if (!target.closest('.files-entry-menu') && !target.closest('.files-entry-more')) {
      menuOpenFor.value = null
    }
  }
}

onMounted(() => {
  document.addEventListener('mousedown', onDocumentMousedown)
  cwd.value = rootPath.value
  consumeFileRequest()
  void loadDirectory(rootPath.value)
})

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocumentMousedown)
})

watch(fileRequest, consumeFileRequest)
watch(
  () => props.directory,
  () => {
    loadGeneration += 1
    cwd.value = rootPath.value
    history.value = []
    entries.value = []
    error.value = null
    selectedPath.value = null
    browseTarget.value = null
    menuOpenFor.value = null
    downloadError.value = null
    consumeFileRequest()
    void loadDirectory(rootPath.value)
  },
)

/* onMounted 已在上方定义（含 document mousedown 监听） */
</script>

<template>
  <section v-if="selectedPath !== null" class="files-tab files-tab--preview">
    <FilePreview
      :directory="directory"
      :path="selectedPath"
      :filename="selectedPath.split('/').pop() || selectedPath"
      @close="closePreview"
    />
  </section>

  <section v-else class="files-tab" aria-label="文件浏览器">
    <header class="files-toolbar">
      <button
        v-if="history.length > 0"
        data-testid="files-back"
        class="files-back"
        type="button"
        aria-label="返回上一目录"
        @click="goBack"
      >
        <!-- Wave 3 F4：Material `arrow_back`（Outlined，顶栏组）。 -->
        <IconArrowBack :size="18" />
      </button>
      <nav class="files-breadcrumbs" aria-label="路径面包屑">
        <template v-for="(crumb, index) in breadcrumbs" :key="crumb.path">
          <span v-if="index > 0" aria-hidden="true">/</span>
          <button
            :data-testid="index === 0
              ? 'files-breadcrumb-0'
              : index === breadcrumbs.length - 1
                ? 'files-breadcrumb'
                : undefined"
            class="files-breadcrumb"
            type="button"
            :aria-current="index === breadcrumbs.length - 1 ? 'page' : undefined"
            @click="jumpTo(crumb.path)"
          >
            {{ crumb.label }}
          </button>
        </template>
      </nav>
      <button
        data-testid="files-hidden-toggle"
        class="files-hidden-toggle"
        type="button"
        :aria-label="showHidden ? '隐藏隐藏文件' : '显示隐藏文件'"
        :aria-pressed="showHidden"
        @click="showHidden = !showHidden"
      >
        <IconVisibility v-if="showHidden" :size="18" />
        <IconVisibilityOff v-else :size="18" />
      </button>
    </header>

    <div v-if="loading" class="files-skeleton" aria-label="正在加载目录">
      <span v-for="index in 5" :key="index" data-testid="files-loading-row" />
    </div>

    <div v-else-if="errorMessage" class="files-state files-error" role="alert">
      <p data-testid="files-error">{{ errorMessage }}</p>
      <button data-testid="files-retry" type="button" @click="loadDirectory()">重试</button>
    </div>

    <p v-else-if="visibleEntries.length === 0" data-testid="files-empty" class="files-state">空目录</p>

    <div v-if="downloadError" class="files-download-error" data-testid="files-download-error" role="alert">
      <span>{{ downloadError }}</span>
      <button
        type="button"
        class="files-download-error__dismiss"
        aria-label="关闭"
        data-testid="files-download-error-dismiss"
        @click="downloadError = null"
      >
        ×
      </button>
    </div>

    <ul v-if="visibleEntries.length > 0" class="files-list">
      <li
        v-for="(entry, index) in visibleEntries"
        :key="`${entry.type}:${entry.absolute}`"
        class="files-list-item"
        :class="{ 'files-list-item--last-rows': index >= visibleEntries.length - menuUpwardCount }"
      >
        <button
          data-testid="files-entry"
          :data-abs="entry.absolute"
          class="files-entry"
          :class="{ 'files-entry--directory': entry.type === 'directory' }"
          type="button"
          @click="openEntry(entry)"
        >
          <span class="files-entry__icon" aria-hidden="true">
            <!-- Wave 3 F4：目录 Material `folder`、文件 `description`。 -->
            <IconFolder v-if="entry.type === 'directory'" :size="16" />
            <IconDescription v-else :size="16" />
          </span>
          <span class="files-entry__name truncate-single">{{ entry.name }}</span>
          <span
            v-if="entry.ignored === true"
            data-testid="files-entry-ignored"
            class="files-entry__ignored"
            role="img"
            aria-label="不同步（Git 已忽略）"
            title="不同步（Git 已忽略）"
          >
            <IconCloudOff :size="14" />
          </span>
        </button>
        <button
          v-if="entry.type === 'file'"
          type="button"
          class="files-entry-more"
          data-testid="files-entry-more"
          aria-label="文件操作"
          @click.stop="toggleMenu(entry)"
        >
          <IconMoreVert :size="16" />
        </button>
        <div
          v-if="menuOpenFor === entry.absolute"
          class="files-entry-menu"
          :class="{ 'files-entry-menu--up': index >= visibleEntries.length - menuUpwardCount }"
          data-testid="files-entry-menu"
        >
          <button
            type="button"
            data-testid="files-menu-browse"
            @click="openBrowse(entry)"
          >
            浏览
          </button>
          <button
            type="button"
            data-testid="files-menu-download"
            @click="downloadFile(entry)"
          >
            下载
          </button>
        </div>
      </li>
    </ul>

    <FileBrowseDialog
      :open="browseTarget !== null"
      :directory="directory"
      :path="browseTarget?.path ?? ''"
      :filename="browseTarget?.filename ?? ''"
      @close="closeBrowse"
    />
  </section>
</template>

<style scoped>
.files-tab {
  min-height: 0;
  padding: var(--sp-3);
}

.files-tab--preview {
  padding: 0;
}

.files-toolbar {
  --file-title-height: 48px;
  --file-title-control-size: 30px;
  --file-title-font-size: var(--fs-small);
  --file-title-font-family: inherit;

  display: grid;
  grid-template-columns: var(--file-title-control-size) minmax(0, 1fr) var(--file-title-control-size);
  align-items: center;
  min-width: 0;
  min-height: var(--file-title-height);
  margin: calc(var(--sp-3) * -1) calc(var(--sp-3) * -1) var(--sp-2);
  padding: 0 var(--sp-3);
  border-bottom: 1px solid var(--outline-variant);
  background: var(--surface-band);
}

.files-back,
.files-hidden-toggle,
.files-breadcrumb {
  min-height: var(--file-title-control-size);
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--on-surface-variant);
  cursor: pointer;
}

.files-back {
  display: grid;
  width: var(--file-title-control-size);
  height: var(--file-title-control-size);
  place-items: center;
}

.files-hidden-toggle {
  display: grid;
  grid-column: 3;
  width: var(--file-title-control-size);
  height: var(--file-title-control-size);
  place-items: center;
}

.files-back:hover,
.files-hidden-toggle:hover,
.files-breadcrumb:hover {
  background: var(--surface-c);
  color: var(--on-surface);
}

.files-breadcrumbs {
  /* 三列 grid（返回键|标题|控制槽）中恒占第 2 列——顶级目录返回键 v-if 不渲染时，
     自动放置不会把面包屑塞进第 1 列的 30px 控制槽。 */
  grid-column: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  overflow-x: auto;
  white-space: nowrap;
  color: var(--on-surface-variant);
  scrollbar-width: thin;
}

.files-breadcrumb {
  padding: var(--sp-1) var(--sp-2);
  font-family: var(--file-title-font-family);
  font-size: var(--file-title-font-size);
}

.files-breadcrumb[aria-current='page'] {
  color: var(--on-surface);
  font-weight: var(--fw-semibold);
}

.files-list {
  display: grid;
  gap: var(--sp-0);
  margin: 0;
  padding: 0;
  list-style: none;
}

.files-entry {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  width: 100%;
  min-height: 34px;
  padding: var(--sp-2) var(--sp-2);
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--on-surface);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.files-entry:hover {
  background: var(--surface-c);
}

.files-entry__icon {
  display: grid;
  place-items: center;
  width: 18px;
  color: var(--on-surface-variant);
}

.files-entry__icon :deep(svg) {
  width: 16px;
  height: 16px;
}

.files-entry--directory .files-entry__icon {
  color: var(--primary);
}

.files-entry__ignored {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  color: var(--on-surface-variant);
}

.files-list-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0;
}

.files-entry {
  flex: 1;
  min-width: 0;
}

.files-entry__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.files-entry-more {
  flex: none;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--on-surface-variant);
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-out);
}

.files-list-item:hover .files-entry-more,
.files-entry-more:focus-visible {
  opacity: 1;
}

.files-entry-more:hover {
  background: var(--surface-c);
  color: var(--on-surface);
}

.files-entry-menu {
  position: absolute;
  right: 0;
  top: 100%;
  z-index: var(--z-popover, 100);
  display: flex;
  flex-direction: column;
  min-width: 100px;
  padding: var(--sp-1);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface-raised);
  box-shadow: var(--shadow-modal);
}

.files-entry-menu button {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  width: 100%;
  padding: var(--sp-2) var(--sp-3);
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--on-surface);
  font: inherit;
  font-size: var(--fs-small);
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
}

.files-entry-menu button:hover {
  background: var(--surface-hover);
}

.files-download-error {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin: 0 0 var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-sm);
  background: var(--error-container, rgba(186, 26, 26, 0.08));
  color: var(--error);
  font-size: var(--fs-small);
  line-height: var(--lh-body);
}

.files-download-error__dismiss {
  flex: none;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  margin-left: auto;
  padding: 0;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--error);
  cursor: pointer;
  font-size: var(--fs-body);
  line-height: 1;
}

.files-download-error__dismiss:hover {
  background: rgba(186, 26, 26, 0.12);
}

/* 底部行的菜单向上弹出避免被右栏 overflow-y 裁剪。 */
.files-entry-menu--up {
  top: auto;
  bottom: 100%;
}

.files-state {
  margin: var(--sp-5) var(--sp-2);
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
  text-align: center;
}

.files-error button {
  min-height: 30px;
  padding: var(--sp-1) var(--sp-3);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-sm);
  background: var(--surface);
  color: var(--on-surface);
  cursor: pointer;
}

.files-skeleton {
  display: grid;
  gap: var(--sp-2);
}

.files-skeleton span {
  height: 34px;
  border-radius: var(--r-sm);
  background: linear-gradient(90deg, var(--surface-c) 25%, var(--surface-c-high) 50%, var(--surface-c) 75%);
  background-size: 200% 100%;
  animation: files-shimmer 1.2s linear infinite;
}

@keyframes files-shimmer {
  to {
    background-position: -200% 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .files-skeleton span {
    animation: none;
  }
}
</style>
