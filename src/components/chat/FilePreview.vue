<script lang="ts">
// FilePreview（redesign §4.1）：/file 通路内容预览。P5 收官（批次⑤）：数据源为
// GET /slimapi/file/raw 裸字节通道（resources.getFileRaw 返回裸 Response；旧
// /file/content LegacyContent 信封通路已整体拆除，不复存在 base64/4-3 膨胀形态）。
// 分类不再依赖信封 metadata，改按响应 Content-Type 分流（服务端按文件真实
// MIME 保真下发；非法/未知回退 application/octet-stream，type=text 按
// text/plain）。四路（与旧四分类语义对应）：
//  1) Content-Type ∈ 显式白名单 {png,jpeg,webp,gif} → response.blob() →
//     objectURL <img> 预览（仅 blob: URL，不接受任何外链 src；objectURL
//     生命周期闭合：替换新图前 revoke 旧的、unmount/复位时兜底回收）；
//  2) text/*、application/json（含 +json 后缀）；缺 Content-Type 时字节可读
//     → response.text() 纯文本节点展示（插值即 textContent，无 v-html/无注入面）；
//  3) 白名单外/未知类型 binary（含缺类型且字节含 NUL——svg/html 一律不预览）→
//     不内联预览，下载按钮点击时经 getFileRaw 重拉裸字节 → Blob + a[download]
//     （文件名取 path 末段；不在展示期持有 body）；
//  4) 「过大」分流 a)：文本超过渲染阈值（已持有 text）→ 转 Blob 下载。
// 工程要求（工单 + prompt）：
//  - 413 response_too_large → 错误提示 + 指引（非下载——客户端未持有 content）；
//    403 directory_not_allowed → 「目录不可用」；其余 ApiError 走 errorCopy 文案；
//  - 下载用 Blob URL 点击后立即 revoke；图片 objectURL 见 1) 的闭合规则。
//
// 批次⑥：Content-Type 分流纯函数抽至 src/utils/fileContentType.ts（与
// FileBrowseDialog 共享单一事实源）；此处 re-export 维持既有测试导入面。
//
// 批次⑤评审修复（BLOCK①/②）： disposed 存活标志 + 请求快照双重 fencing——
// 每个 await 后同时检查两者（卸载不改 directory/path，请求快照单独拦不住
// 卸载竞态）：
//  ① 在途 response.blob() 完成时组件已卸载 → 不再创建 objectURL（零净泄漏，
//     原实现仅比 requestKey，卸载后仍 createObjectURL 且无钩子 revoke）；
//  ② 下载任务发起时捕获 directory/path/文件名/快照，A→B 切换或卸载后旧任务
//     的返回（成功/失败）一律丢弃：不触发「A 内容 B 文件名」下载、不把新文件
//     状态改 failed；triggerDownload 改收捕获的 filename，不读响应式 displayName。
export {
  IMAGE_PREVIEW_MIME_WHITELIST,
  TEXT_PREVIEW_MAX_CHARS,
  normalizeContentType,
  classifyRawContentType,
  looksBinaryText,
} from '../../utils/fileContentType'
export type { RawViewKind } from '../../utils/fileContentType'
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { apiErrorCode, apiErrorStatus, errorCopy } from '../../api/errorCopy'
import { getFileRaw } from '../../api/resources'
import { ApiError } from '../../api/transport'
import { triggerDownload } from '../../utils/fileDownload'
import {
  TEXT_PREVIEW_MAX_CHARS,
  classifyRawContentType,
  looksBinaryText,
  normalizeContentType,
} from '../../utils/fileContentType'
import { IconArrowBack, IconOpenInNew } from './icons'

const props = withDefaults(defineProps<{
  /** 工作目录（§6.1 红线：资源按目录绑定，必填非空）。 */
  directory: string
  /** 目录内相对路径（endpoints 层已拒绝 dot-segment/绝对路径/反斜杠形态）。 */
  path: string
  /** 下载文件名；缺省取 path 末段（工单：文件名取 path 末段）。 */
  filename?: string
  /** 挂载即拉取（默认）；false 时渲染「加载」按钮由用户触发。 */
  autoLoad?: boolean
}>(), { autoLoad: true })

const emit = defineEmits<{
  /** 内容拉取成功（payload=归一化 Content-Type，父层可据此缓存/替换展示）。 */
  loaded: [contentType: string]
  /** 返回文件列表（由 FilesTab 清除当前选中文件）。 */
  close: []
}>()

type State = 'idle' | 'loading' | 'text' | 'image' | 'download' | 'failed'
const state = ref<State>('idle')
const failure = ref('')
/** 分类 ③/超大分流 的降级说明文案。 */
const reason = ref('')
const textContent = ref('')
const imageSrc = ref('')
/** 「过大」分流 a)：超阈值文本全文（在手 content，供转 Blob 下载）。 */
const heldText = ref<string | null>(null)

/** 展示名：显式 filename prop 优先，否则 path 末段（末段空回退整段 path）。
 *  保留本地实现而非收敛 basenameFromPath：后者面向「下载文件名」（全空回退
 *  'download'、跳空段取末非空段），此处是展示语义（标题栏/alt），空 path 展示
 *  空串、不以 'download' 兜底——preview 专属，不共用。 */
const displayName = computed(
  () => props.filename ?? (props.path.split('/').pop() || props.path),
)

/** 在途图片 objectURL（blob: 预览；替换新图前/复位/卸载时 revoke——生命周期闭合）。 */
let imageObjectUrl: string | null = null

function revokeImageObjectUrl(): void {
  if (imageObjectUrl !== null) {
    URL.revokeObjectURL(imageObjectUrl)
    imageObjectUrl = null
  }
  imageSrc.value = ''
}

/** 组件已卸载（批次⑤评审 BLOCK①）：卸载不改 directory/path，请求快照拦不住
 *  卸载竞态——置位后所有在途任务（挂起的 blob()/text()/下载）一律失效，
 *  blob() 完成时已卸载则不创建 objectURL（零净泄漏）。 */
let disposed = false

function reset(): void {
  state.value = 'idle'
  failure.value = ''
  reason.value = ''
  textContent.value = ''
  imageSrc.value = ''
  heldText.value = null
  revokeImageObjectUrl()
}

function requestKey(): string {
  return `${props.directory}\u0000${props.path}`
}

/** 在途任务过期判定：请求快照被替换（A→B 切换）或组件已卸载。 */
function stale(snapshot: string): boolean {
  return disposed || snapshot !== requestKey()
}

async function load(): Promise<void> {
  if (state.value === 'loading') return
  state.value = 'loading'
  failure.value = ''
  reason.value = ''
  const snapshot = requestKey()
  try {
    const response = await getFileRaw(props.path, { directory: props.directory })
    if (stale(snapshot)) return // 参数已替换/已卸载：丢弃过期响应
    await apply(response, snapshot)
  } catch (error) {
    if (stale(snapshot)) return
    state.value = 'failed'
    failure.value = errorHint(error)
  }
}

async function apply(response: Response, snapshot: string): Promise<void> {
  heldText.value = null
  textContent.value = ''
  reason.value = ''
  const contentType = response.headers.get('Content-Type')
  const normalized = normalizeContentType(contentType)
  const kind = classifyRawContentType(contentType)
  switch (kind) {
    case 'image': {
      // 白名单 Content-Type → blob: objectURL 预览（仅 blob:，不接受外链）。
      const blob = await response.blob()
      if (stale(snapshot)) return // body 消费期间参数已替换/已卸载：不创建新 objectURL（零泄漏）
      revokeImageObjectUrl() // 替换新图前 revoke 旧的
      imageObjectUrl = URL.createObjectURL(blob)
      imageSrc.value = imageObjectUrl
      state.value = 'image'
      break
    }
    case 'text':
    case 'text-probe': {
      const text = await response.text()
      if (stale(snapshot)) return
      if (kind === 'text-probe' && looksBinaryText(text)) {
        // 缺类型且字节不可读 → 按二进制处理（下载时重拉原始字节）。
        reason.value = '文件内容含二进制字节，不提供预览，已转为下载'
        state.value = 'download'
        break
      }
      if (text.length > TEXT_PREVIEW_MAX_CHARS) {
        // 「过大」分流 a)：超阈值不注入 DOM，已持有 text → 转 Blob 下载。
        heldText.value = text
        reason.value = `文本超过渲染阈值（${TEXT_PREVIEW_MAX_CHARS} 字符），已转为下载`
        state.value = 'download'
        break
      }
      textContent.value = text
      state.value = 'text'
      break
    }
    default: {
      // 白名单外/未知类型（含 application/octet-stream）：不预览，转下载。
      reason.value = `MIME ${normalized || '未知'} 不在预览白名单，转为下载`
      state.value = 'download'
    }
  }
  if (stale(snapshot)) return
  emit('loaded', normalized)
}

/** 413/403 专属文案；其余走 errorCopy 风格（工单工程要求）。 */
function errorHint(error: unknown): string {
  if (error instanceof ApiError) {
    if (apiErrorStatus(error) === 413 || apiErrorCode(error) === 'response_too_large') {
      // 413：客户端未持有 content，不得提供下载——指引走运维/工作目录。
      return '文件超过服务端大小上限（response_too_large），本次未获取内容。'
        + '请联系运维调整 sidecar max_response_bytes 上限，或直接从工作目录获取该文件。'
    }
    if (apiErrorStatus(error) === 403 || apiErrorCode(error) === 'directory_not_allowed') {
      return '目录不可用：该文件所在目录未在 sidecar 目录白名单中（directory_not_allowed）。'
    }
  }
  return errorCopy(error)
}

/** 下载按钮：超阈值文本（已持有）直接转 Blob；其余 binary 经 getFileRaw 重拉
 *  裸字节（不在展示期持有 body；Blob type 由响应 Content-Type 保真派生）。
 *  下载导航收敛到共享 utils/fileDownload（hygiene 批次；与 FilesTab/ChatView
 *  同一实现，含 click 抛异常经 finally revoke）。批次⑤评审 BLOCK②：发起时
 *  捕获 directory/path/文件名/请求快照——A→B 切换或卸载后，旧任务在
 *  getFileRaw()/blob() 两个 await 后均检查有效性：过期返回不触发下载、失败
 *  不污染新文件状态；下载文件名用捕获的 filename，不读响应式 displayName。 */
function onDownload(): void {
  if (heldText.value !== null) {
    triggerDownload(new Blob([heldText.value], { type: 'text/plain;charset=utf-8' }), displayName.value)
    return
  }
  const directory = props.directory
  const path = props.path
  const snapshot = requestKey()
  const filename = displayName.value
  void (async () => {
    try {
      const response = await getFileRaw(path, { directory })
      if (stale(snapshot)) return
      const blob = await response.blob()
      if (stale(snapshot)) return
      triggerDownload(blob, filename)
    } catch (error) {
      if (stale(snapshot)) return // 旧任务失败不得写入新文件状态
      state.value = 'failed'
      failure.value = errorHint(error)
    }
  })()
}

onMounted(() => {
  if (props.autoLoad) void load()
})

// 参数替换：清空在途状态与 objectURL（过期响应按 snapshot 丢弃）。
watch(() => [props.directory, props.path] as const, () => {
  reset()
  if (props.autoLoad) void load()
})

onBeforeUnmount(() => {
  disposed = true // 作废所有在途任务（挂起的 blob()/text()/下载；BLOCK①/②）
  revokeImageObjectUrl()
})

defineExpose({ load })
</script>

<template>
  <section class="file-viewer" data-testid="file-viewer" :data-state="state">
    <header class="file-viewer__head">
      <button
        class="file-viewer__back"
        type="button"
        data-testid="file-preview-back"
        aria-label="返回文件列表"
        title="返回文件列表"
        @click="emit('close')"
      >
        <IconArrowBack :size="18" />
      </button>
      <span class="file-viewer__name" data-testid="file-name">{{ displayName }}</span>
      <span class="file-viewer__head-spacer" aria-hidden="true" />
    </header>
    <template v-if="state === 'loading'">
      <span data-testid="file-loading">加载中…</span>
    </template>
    <template v-else-if="state === 'text'">
      <!-- 纯文本节点：插值即 textContent，无 v-html 注入面。 -->
      <pre class="file-viewer__pre" data-testid="file-text">{{ textContent }}</pre>
    </template>
    <template v-else-if="state === 'image'">
      <!-- 仅 blob: objectURL + 白名单 Content-Type（classify 已保证）；不接受外链。 -->
      <img
        class="file-viewer__img"
        data-testid="file-image"
        :src="imageSrc"
        :alt="displayName"
      >
    </template>
    <template v-else-if="state === 'download'">
      <span class="file-viewer__hint" data-testid="file-download-hint">{{ reason }}</span>
      <button type="button" data-testid="file-download" @click="onDownload">
        <IconOpenInNew :size="14" />下载 {{ displayName }}
      </button>
    </template>
    <template v-else-if="state === 'failed'">
      <span class="file-viewer__hint" data-testid="file-error">{{ failure }}</span>
      <button type="button" data-testid="file-retry" @click="load">重试</button>
    </template>
    <template v-else>
      <button type="button" data-testid="file-load" @click="load">加载文件内容</button>
    </template>
  </section>
</template>

<style scoped>
/* redesign §5 token 化（FileViewer 旧变量 --border/--text 已随 token 表移除）。 */
.file-viewer {
  padding: var(--sp-2) var(--sp-3);
  border: 1px dashed var(--outline-variant);
  border-radius: var(--r-sm);
  color: var(--on-surface);
  font-size: var(--fs-body);
}
.file-viewer__head {
  --file-title-height: 48px;
  --file-title-control-size: 30px;
  --file-title-font-size: var(--fs-small);
  --file-title-font-family: inherit;

  display: grid;
  grid-template-columns: var(--file-title-control-size) minmax(0, 1fr) var(--file-title-control-size);
  align-items: center;
  min-height: var(--file-title-height);
  margin: calc(var(--sp-2) * -1) calc(var(--sp-3) * -1) var(--sp-2);
  padding: 0 var(--sp-2);
  border-bottom: 1px solid var(--outline-variant);
  background: var(--surface-band);
}
.file-viewer .file-viewer__back {
  display: grid;
  width: var(--file-title-control-size);
  height: var(--file-title-control-size);
  margin: 0;
  padding: 0;
  place-items: center;
  color: var(--on-surface-variant);
  background: transparent;
  border: 0;
  border-radius: var(--r-md);
  cursor: pointer;
}
.file-viewer__back:hover { background: var(--surface-c); }
.file-viewer__back:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--focus-ring-color);
}
.file-viewer__name {
  min-width: 0;
  font-family: var(--file-title-font-family);
  font-size: var(--file-title-font-size);
  font-weight: var(--fw-semibold);
  color: var(--on-surface);
  text-align: center;
  overflow-wrap: anywhere;
}
.file-viewer button {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  font: inherit;
  cursor: pointer;
  color: var(--primary);
  background: none;
  border: none;
  padding: var(--sp-1) 0;
}
.file-viewer__hint {
  display: block;
  margin: var(--sp-1) 0;
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
}
.file-viewer__pre {
  margin: 0;
  padding: var(--sp-2);
  background: var(--surface-variant);
  border-radius: var(--r-sm);
  font-family: var(--font-mono, monospace);
  font-size: var(--fs-code);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 60vh;
  overflow-y: auto;
}
.file-viewer__img {
  max-width: 100%;
  border-radius: var(--r-sm);
}
</style>
