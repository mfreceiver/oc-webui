<script setup lang="ts">
// FilesTab（redesign §4.1）：slimapi 无目录列举 API——数据源 = useSessionFiles
// 对当前会话消息的聚合（tool input 白名单 / patch files / expandRef href / diff 路径，
// 与 DiffTab 经 useRightPane.diffFilePaths 共享）。顶部手动路径输入框兜底。
//
// 联动：useRightPane.openFile({directory, path})（markdown 正文 file 链接点击，flag
// 开启时）→ fileRequest 变化 → 若属于本会话目录则直接加载该文件预览。
// VITE_ENABLE_FILE_LINKS 与本面板无关（只控制 markdown 链接可点性，§4.1 显式处理）。
import { computed, ref, toRef, watch } from 'vue'
import type { MessageSkeleton } from '../../api/protocol'
import { useSessionFiles } from '../../composables/useSessionFiles'
import { useRightPane } from '../../composables/useRightPane'
import { normalizeDirKey } from '../../composables/useProjectFavorites'
import { dirBasename } from '../../utils/path'
import FilePreview from '../chat/FilePreview.vue'
import { IconFile } from '../chat/icons'

const props = defineProps<{
  /** 当前会话资源目录（§6.1 红线：一切请求绑定它）。 */
  directory: string
  /** 当前会话消息骨架（ChatView 透传的 useMessages.messages）。 */
  messages: MessageSkeleton[]
}>()

const { files } = useSessionFiles(toRef(props, 'messages'))
const { fileRequest } = useRightPane()

/** 当前打开的文件（null = 只看列表）。 */
const selectedPath = ref<string | null>(null)

// 会话目录切换 → 关闭预览（旧目录文件不得在新会话残留）。
watch(
  () => props.directory,
  () => {
    selectedPath.value = null
  },
)

// 跨组件联动（§4.1）：openFile 请求属于本会话目录 → 直接打开预览。
watch(fileRequest, (req) => {
  if (req !== null && normalizeDirKey(req.directory) === normalizeDirKey(props.directory)) {
    selectedPath.value = req.path
  }
})

/** 手动路径输入（兜底：消息未引用的文件）。 */
const manualPath = ref('')
function submitManual(): void {
  const path = manualPath.value.trim()
  if (path === '') return
  selectedPath.value = path
  manualPath.value = ''
}

function selectFile(path: string): void {
  selectedPath.value = path
}

function closePreview(): void {
  selectedPath.value = null
}

/** 目录部分显示：末段之前的部分，无则空。 */
function dirPart(path: string): string {
  const i = path.replace(/\/+$/, '').lastIndexOf('/')
  return i > 0 ? path.slice(0, i) : ''
}

const hasFiles = computed(() => files.value.length > 0)
</script>

<template>
  <div class="files-tab" data-testid="files-tab">
    <!-- 手动路径输入（兜底） -->
    <form class="files-tab__manual" data-testid="files-manual-form" @submit.prevent="submitManual">
      <input
        v-model="manualPath"
        class="files-tab__manual-input"
        data-testid="files-manual-input"
        type="text"
        placeholder="输入路径打开…"
        spellcheck="false"
      />
    </form>

    <!-- 上半：会话引用文件列表 -->
    <div class="files-tab__list" role="list">
      <p v-if="!hasFiles" class="files-tab__empty" data-testid="files-empty">
        本会话尚未引用文件——agent 读写文件后会出现在这里，也可在上方手动输入路径。
      </p>
      <button
        v-for="f in files"
        :key="f.path"
        type="button"
        role="listitem"
        class="files-tab__row"
        :class="{ 'files-tab__row--selected': f.path === selectedPath }"
        :data-testid="`files-row-${f.path}`"
        :title="f.path"
        @click="selectFile(f.path)"
      >
        <span class="files-tab__row-icon"><IconFile :size="16" /></span>
        <span class="files-tab__row-main">
          <span class="files-tab__row-name">{{ dirBasename(f.path) }}</span>
          <span v-if="dirPart(f.path) !== ''" class="files-tab__row-dir">{{ dirPart(f.path) }}</span>
        </span>
      </button>
    </div>

    <!-- 下半：预览（点击列表行 / 手动输入 / markdown 链接联动触发） -->
    <div v-if="selectedPath !== null" class="files-tab__preview" data-testid="files-preview-area">
      <div class="files-tab__preview-head">
        <span class="files-tab__preview-path" :title="selectedPath">{{ selectedPath }}</span>
        <button
          type="button"
          class="files-tab__preview-close"
          data-testid="files-preview-close"
          aria-label="关闭预览"
          @click="closePreview"
        >
          ×
        </button>
      </div>
      <div class="files-tab__preview-body">
        <FilePreview :key="`${directory}|${selectedPath}`" :directory="directory" :path="selectedPath" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.files-tab {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.files-tab__manual {
  flex-shrink: 0;
  padding: var(--sp-2) var(--sp-3);
  border-bottom: 1px solid var(--outline-variant);
}

.files-tab__manual-input {
  width: 100%;
  padding: 6px 10px;
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-lg);
  background: var(--surface-variant);
  color: var(--on-surface);
  font-size: var(--fs-body);
  font-family: var(--font-mono);
}
.files-tab__manual-input:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: -1px;
}
.files-tab__manual-input::placeholder {
  color: var(--on-surface-variant);
  font-family: var(--font-sans);
}

.files-tab__list {
  flex: 0 1 auto;
  overflow-y: auto;
  padding: var(--sp-1) var(--sp-2);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.files-tab__empty {
  margin: var(--sp-4) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  line-height: 1.6;
}

.files-tab__row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-radius: var(--r-md);
  background: transparent;
  color: var(--on-surface);
  font-size: var(--fs-body);
  text-align: left;
  cursor: pointer;
}
.files-tab__row:hover {
  background: var(--surface-variant);
}
.files-tab__row--selected {
  background: var(--secondary-container);
  color: var(--on-secondary-container);
}

.files-tab__row-icon {
  flex-shrink: 0;
  display: inline-flex;
  color: var(--on-surface-variant);
}

.files-tab__row-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.files-tab__row-name {
  font-size: var(--fs-body);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.files-tab__row-dir {
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.files-tab__preview {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--outline-variant);
}

.files-tab__preview-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 6px var(--sp-3);
  border-bottom: 1px solid var(--outline-variant);
}
.files-tab__preview-path {
  flex: 1;
  min-width: 0;
  font-size: var(--fs-small);
  font-family: var(--font-mono);
  color: var(--on-surface-variant);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.files-tab__preview-close {
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--on-surface-variant);
  font-size: 15px;
  cursor: pointer;
}
.files-tab__preview-close:hover {
  background: var(--surface-variant);
  color: var(--on-surface);
}

.files-tab__preview-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--sp-2) var(--sp-3);
}
</style>
