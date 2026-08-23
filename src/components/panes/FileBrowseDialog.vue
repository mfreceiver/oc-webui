<script setup lang="ts">
/**
 * FileBrowseDialog：画面正中的大而宽文件内容浏览模态窗。
 * 参考 LinkProjectDialog.vue 的 dialog-overlay 模式。
 * 尺寸：min(1100px, 86vw) × min(720px, 80vh)。
 * 关闭：右上角 ×、Escape、backdrop mousedown.self。
 * 内容区不禁用 user-select，允许圈选复制。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { apiErrorCode, apiErrorStatus, errorCopy } from '../../api/errorCopy'
import { getFileRaw } from '../../api/resources'
import { ApiError } from '../../api/transport'
import {
  TEXT_PREVIEW_MAX_CHARS,
  classifyRawContentType,
  looksBinaryText,
  normalizeContentType,
} from '../../utils/fileContentType'
import { IconClose } from '../chat/icons'

const props = withDefaults(defineProps<{
  open: boolean
  directory: string
  path: string
  filename?: string
}>(), {
  filename: '',
})

const emit = defineEmits<{ close: [] }>()

type State = 'idle' | 'loading' | 'text' | 'image' | 'download' | 'unsupported' | 'failed'

const state = ref<State>('idle')
const textContent = ref('')
const imageSrc = ref('')
const failure = ref('')
const reason = ref('')
const panelEl = ref<HTMLElement | null>(null)

let priorFocus: HTMLElement | null = null
let requestGeneration = 0

const displayName = computed(() => props.filename || props.path.split('/').pop() || props.path)

/** 在途图片 objectURL（blob: 预览；替换新图前/关闭/卸载时 revoke——生命周期闭合）。 */
let imageObjectUrl: string | null = null

function revokeImageObjectUrl(): void {
  if (imageObjectUrl !== null) {
    URL.revokeObjectURL(imageObjectUrl)
    imageObjectUrl = null
  }
  imageSrc.value = ''
}

async function load(): Promise<void> {
  const gen = ++requestGeneration
  state.value = 'loading'
  failure.value = ''
  reason.value = ''
  textContent.value = ''
  // 终轮评审建议项：新加载开始即回收旧图——图片 → 文本/unsupported 切换时
  // 不再走 image 分支的「替换前 revoke」，旧 objectURL 会滞留到关闭/卸载才
  // 回收（Blob 白占内存）。统一在入口先收（revokeImageObjectUrl 兼清 imageSrc）。
  revokeImageObjectUrl()
  try {
    // P5（批次⑥）：裸字节直读（/file/raw），按响应 Content-Type 分流——
    // 与 FilePreview 共用 utils/fileContentType.ts 的同一分流事实源。
    const response = await getFileRaw(props.path, { directory: props.directory })
    if (gen !== requestGeneration) return
    await apply(response, gen)
  } catch (error) {
    if (gen !== requestGeneration) return
    state.value = 'failed'
    failure.value = errorHint(error)
  }
}

/** 聚焦弹窗内首个可聚焦元素（关闭按钮），无则聚焦面板自身。 */
async function focusDialog(): Promise<void> {
  await nextTick()
  const closeBtn = panelEl.value?.querySelector<HTMLElement>('[data-testid="file-browse-close"]')
  if (closeBtn) {
    closeBtn.focus()
  } else if (panelEl.value) {
    panelEl.value.setAttribute('tabindex', '-1')
    panelEl.value.focus()
  }
}

/** 还原进入前的焦点。不覆盖父组件已设置好的焦点。 */
function restoreFocus(): void {
  if (!priorFocus) return
  void nextTick(() => {
    // 若焦点已被父组件移至别处（如 FilesTab 的文件行），不覆盖
    if (document.activeElement !== document.body && !(document.activeElement instanceof HTMLBodyElement)) return
    if (typeof priorFocus?.focus === 'function') {
      priorFocus.focus()
    }
    priorFocus = null
  })
}

/** 收集 panel 内可见可聚焦元素。 */
function focusableElements(): HTMLElement[] {
  if (!panelEl.value) return []
  return Array.from(
    panelEl.value.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetParent !== null)
}

/** Content-Type 分流落地（dialog 语义：无下载按钮，binary/超限走 unsupported 提示）：
 *  image 白名单 → blob objectURL；text 族 → 文本；缺类型探测失败/白名单外/
 *  超渲染阈值 → unsupported（提示改走文件列表下载）。 */
async function apply(response: Response, gen: number): Promise<void> {
  const contentType = response.headers.get('Content-Type')
  const normalized = normalizeContentType(contentType)
  const kind = classifyRawContentType(contentType)
  if (kind === 'image') {
    const blob = await response.blob()
    if (gen !== requestGeneration) return // body 消费期间参数已替换
    revokeImageObjectUrl() // 替换新图前 revoke 旧的
    imageObjectUrl = URL.createObjectURL(blob)
    imageSrc.value = imageObjectUrl
    state.value = 'image'
    return
  }
  if (kind === 'text' || kind === 'text-probe') {
    const text = await response.text()
    if (gen !== requestGeneration) return
    if (kind === 'text-probe' && looksBinaryText(text)) {
      reason.value = '文件内容含二进制字节，不提供预览；请在文件列表中下载查看'
      state.value = 'unsupported'
      return
    }
    if (text.length > TEXT_PREVIEW_MAX_CHARS) {
      reason.value = `文本超过渲染阈值（${TEXT_PREVIEW_MAX_CHARS} 字符）；请在文件列表中下载查看`
      state.value = 'unsupported'
      return
    }
    textContent.value = text
    state.value = 'text'
    return
  }
  reason.value = `MIME ${normalized || '未知'} 不在预览白名单`
  state.value = 'unsupported'
}

function errorHint(error: unknown): string {
  if (error instanceof ApiError) {
    if (apiErrorStatus(error) === 413 || apiErrorCode(error) === 'response_too_large') {
      return '文件超过服务端大小上限（response_too_large），本次未获取内容。'
    }
    if (apiErrorStatus(error) === 403 || apiErrorCode(error) === 'directory_not_allowed') {
      return '目录不可用：该文件所在目录未在 sidecar 目录白名单中。'
    }
  }
  return errorCopy(error)
}

function onKeydown(event: KeyboardEvent): void {
  if (!props.open) return
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
    return
  }
  if (event.key === 'Tab') {
    const items = focusableElements()
    if (items.length === 0) {
      event.preventDefault()
      return
    }
    event.preventDefault()
    const current = items.indexOf(document.activeElement as HTMLElement)
    if (event.shiftKey) {
      if (current <= 0) {
        items[items.length - 1]?.focus()
      } else {
        items[current - 1]?.focus()
      }
    } else {
      if (current === -1 || current >= items.length - 1) {
        items[0]?.focus()
      } else {
        items[current + 1]?.focus()
      }
    }
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      priorFocus = document.activeElement as HTMLElement | null
      state.value = 'idle'
      void load()
      void focusDialog()
    } else {
      // 批次⑤评审同型竞态修复：关闭即作废在途任务——挂起 blob()/text() 期间
      // 关闭 dialog，gen 不再匹配 → 不落地 objectURL、不写状态（原实现仅靠
      // 卸载兜底，关闭后完成的图片会创建无人回收的 blob: URL）。
      requestGeneration++
      revokeImageObjectUrl() // 关闭即回收（内容已不可见，不留悬挂 blob: URL）
      restoreFocus()
    }
  },
  { immediate: true },
)

/** directory/path 变化时若弹窗已打开则重新加载（generation fencing 作废旧 in-flight）。 */
watch(
  [() => props.directory, () => props.path],
  ([newDir, newPath], [oldDir, oldPath]) => {
    if (!props.open) return
    if (newDir === oldDir && newPath === oldPath) return
    state.value = 'idle'
    void load()
  },
  { immediate: false },
)

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  if (props.open) void focusDialog()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  requestGeneration++ // 卸载作废在途任务（挂起 blob()/text() 期间卸载 → 不落地 objectURL/不写状态）
  revokeImageObjectUrl() // 卸载兜底回收
  restoreFocus()
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="file-browse-overlay"
      data-testid="file-browse-overlay"
      @mousedown.self="emit('close')"
    >
      <div
        ref="panelEl"
        class="file-browse-panel"
        role="dialog"
        aria-modal="true"
        aria-label="浏览文件"
        data-testid="file-browse-panel"
      >
        <header class="file-browse-header">
          <h3 class="file-browse-title truncate-single" data-testid="file-browse-title">{{ displayName }}</h3>
          <button
            type="button"
            class="file-browse-close"
            data-testid="file-browse-close"
            aria-label="关闭"
            @click="emit('close')"
          >
            <IconClose :size="20" />
          </button>
        </header>

        <div class="file-browse-body" data-testid="file-browse-body">
          <div v-if="state === 'loading'" class="file-browse-state" data-testid="file-browse-loading">
            加载中…
          </div>

          <div v-else-if="state === 'text'" class="file-browse-text" data-testid="file-browse-text">
            <pre>{{ textContent }}</pre>
          </div>

          <div v-else-if="state === 'image'" class="file-browse-image-wrap">
            <img
              class="file-browse-image"
              data-testid="file-browse-image"
              :src="imageSrc"
              :alt="displayName"
            >
          </div>

          <div v-else-if="state === 'unsupported'" class="file-browse-state" data-testid="file-browse-unsupported">
            {{ reason }}
          </div>

          <div v-else-if="state === 'failed'" class="file-browse-state file-browse-state--error" data-testid="file-browse-error">
            <p>{{ failure }}</p>
            <button type="button" data-testid="file-browse-retry" @click="load">重试</button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.file-browse-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: grid;
  place-items: center;
  padding: var(--sp-5);
  background: var(--scrim);
  animation: fbo-scrim-in var(--dur-base) var(--ease-out);
}

.file-browse-panel {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: min(1100px, 86vw);
  height: 100%;
  max-height: min(720px, 80vh);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-xl);
  background: var(--surface-raised);
  color: var(--on-surface);
  box-shadow: var(--shadow-modal);
  animation: fbo-panel-in var(--dur-base) var(--ease-out);
}

.file-browse-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  flex-shrink: 0;
  padding: var(--sp-4) var(--sp-5);
  border-bottom: 1px solid var(--outline-variant);
}

.file-browse-title {
  margin: 0;
  min-width: 0;
  font-size: var(--fs-title);
  font-weight: var(--fw-semibold);
  line-height: var(--lh-body);
}

.file-browse-close {
  flex: none;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--on-surface-variant);
  cursor: pointer;
}

.file-browse-close:hover {
  background: var(--surface-hover);
  color: var(--on-surface);
}

.file-browse-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--sp-4) var(--sp-5);
  /* 不禁用 user-select，允许圈选复制 */
}

.file-browse-text {
  min-height: 0;
}

.file-browse-text pre {
  margin: 0;
  padding: var(--sp-3);
  background: var(--surface-variant);
  border-radius: var(--r-sm);
  font-family: var(--font-mono, monospace);
  font-size: var(--fs-code);
  line-height: var(--lh-prose);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

.file-browse-image-wrap {
  display: grid;
  place-items: center;
  min-height: 0;
}

.file-browse-image {
  max-width: 100%;
  max-height: 100%;
  border-radius: var(--r-sm);
  object-fit: contain;
}

.file-browse-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-3);
  min-height: 120px;
  color: var(--on-surface-variant);
  font-size: var(--fs-body);
  text-align: center;
}

.file-browse-state--error p {
  margin: 0;
  color: var(--error);
}

.file-browse-state button {
  padding: var(--sp-2) var(--sp-4);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface);
  color: var(--on-surface);
  cursor: pointer;
  font: inherit;
}

.file-browse-state button:hover {
  background: var(--surface-hover);
}

@keyframes fbo-scrim-in {
  from { opacity: 0; }
}

@keyframes fbo-panel-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.98);
  }
}
</style>
