<script lang="ts">
// FilePreview（redesign §4.1）：/file 通路内容预览，由 FileViewer.vue 逐字迁入
// （右栏 FilesTab 下半区；FileViewer 本体 P4 删除）。分类与安全语义不变：
// 消费 GET /slimapi/file/content 的 LegacyContent {type, content}（JSON 载荷，
// 非原始字节；v3-contract §10.a file 组）。四分类（工单 §2.2 B5b-3）：
//  1) type "text" → 纯文本节点展示（插值即 textContent，无 v-html/无注入面）；
//  2) "binary" + encoding base64 + mimeType ∈ 显式白名单 {png,jpeg,webp,gif}
//     → data URL <img> 预览（仅 data: URL，不接受任何外链 src）；
//  3) 其它合法 binary（白名单外 MIME，如 svg/html——绝不默认预览）→ Blob + a[download]
//     下载（文件名取 path 末段）；
//  4) 未知 type / 非 base64 encoding / 缺失或非法 mimeType → fail-safe 不预览，
//     降级提示。
// 工程要求（工单 + prompt）：
//  - 413 response_too_large → 错误提示 + 指引（非下载——客户端未持有 content）；
//    403 directory_not_allowed → 「目录不可用」；其余 ApiError 走 errorCopy 文案；
//  - 「过大」分流 a)：渲染阈值超限但已持有 content → 转 Blob 下载（预览入口降级
//    为下载按钮）；
//  - Blob URL 用后 revoke（点击下载后立即；组件卸载/参数替换时兜底回收）。
import type { LegacyContent } from '../../api/protocol'

/** data URL 预览白名单（工单：显式四项；SVG/HTML 一律不预览——白名单外走下载）。 */
export const IMAGE_PREVIEW_MIME_WHITELIST: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
])

/**
 * 文本渲染阈值（工单 §2.2 B5b-3「过大」分流 a)：渲染阈值超限但已持有 content →
 * 转 Blob 下载）。工单未定具体数值——此处为客户端展示层保守阈值：超限文本不再
 * 注入 DOM（防超大字符串拖垮消息流渲染），content 已在手，降级为下载按钮。
 */
export const TEXT_PREVIEW_MAX_CHARS = 200_000

/** 分类结果（kind 集合与工单四分类一一对应；download = 分类 ③ 或文本超限分流）。 */
export type FileViewClass =
  | { kind: 'text' }
  | { kind: 'image'; mimeType: string }
  | { kind: 'download'; reason: string }
  | { kind: 'unsupported'; reason: string }

/** base64 可解码性探测（atob 严格拒绝非法字符；失败 → fail-safe 不预览不下载）。 */
function isDecodableBase64(content: string): boolean {
  if (content === '') return false
  try {
    atob(content)
    return true
  } catch {
    return false
  }
}

/**
 * 合法 MIME 语法（终审 F6 + rev-2 F6）：`type/subtype` 结构 + 可选参数段
 * （`; key=value`，value 允许 token 或带引号形式）。
 * rev-2 修正：type/subtype 用 **RFC 6838 §4.2 restricted-name** 独立校验——
 * 首字符必须字母/数字，后续仅 alnum + `!#$&^_.+-`，单个 name 总长 ≤127；
 * 通用 HTTP token（含 `%`、`'`、`*`、反引号、`|`、`~`、标点首字符）仅用于
 * **参数名/未引号参数值**。因此通配 subtype、通配 type（`*` 首字符亦非法）、
 * `foo%bar/baz`（% 仅属 token 集）、`!foo/bar`（标点起始）、超长 name 不再
 * 被接受，一律按分类 ④ fail-safe：不预览、不建 Blob、无下载按钮。
 * 分类位置决策：仅 FileViewer 单层（endpoints 保持传输层结构校验——非法 MIME
 * 仍须到达查看器才能落入 unsupported 分类，而非变成请求失败）。
 */
/** RFC 7230 通用 token（仅参数名 / 未引号参数值使用）。 */
const MIME_TOKEN = "[A-Za-z0-9!#$%&'*+.^_`|~-]+"
/** RFC 6838 §4.2 restricted-name：首字符 alnum；后续 alnum+`!#$&^_.+-`；总长 ≤127。 */
const RESTRICTED_NAME = '[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}'
const MIME_TYPE_RE = new RegExp(
  `^${RESTRICTED_NAME}\\/${RESTRICTED_NAME}(?:\\s*;\\s*${MIME_TOKEN}=(?:${MIME_TOKEN}|"[^"\\\\]*"))*$`,
)

/** MIME 语法校验（F6）：缺失/空在调用方先行拦截，此处只做结构合法性。 */
export function isLegalMimeType(value: string): boolean {
  return MIME_TYPE_RE.test(value.trim())
}

/**
 * LegacyContent → 展示分类（纯函数，导出供测试）。
 * 防御纵深：type 已由 endpoints.getFileContent 收敛为 "text"|"binary"，此处对
 * 未知 type 仍 fail-safe（分类 ④ 兜底，正常 wire 不可达）。
 */
export function classifyLegacyContent(body: LegacyContent): FileViewClass {
  if (body.type === 'text') {
    if (body.content.length > TEXT_PREVIEW_MAX_CHARS) {
      return {
        kind: 'download',
        reason: `文本超过渲染阈值（${TEXT_PREVIEW_MAX_CHARS} 字符），已转为下载`,
      }
    }
    return { kind: 'text' }
  }
  if (body.type !== 'binary') {
    // 正常 wire 不可达（endpoints 层已强校验）；防御层 fail-safe。
    return { kind: 'unsupported', reason: `未知内容类型：${String(body.type)}` }
  }
  if (body.encoding !== 'base64') {
    return {
      kind: 'unsupported',
      reason: `不支持的内嵌编码（${body.encoding ?? '缺失'}），已拒绝预览与下载`,
    }
  }
  const mimeType = body.mimeType
  if (typeof mimeType !== 'string' || mimeType === '') {
    return { kind: 'unsupported', reason: '响应缺失或非法 mimeType，已拒绝预览' }
  }
  if (!isLegalMimeType(mimeType)) {
    // 终审 F6 + rev-2：非法 MIME（无 type/subtype 结构 / 通配 / restricted-name
    // 外字符或标点起始 / 超 127 长 / 未引号空白 / 截断参数段）→ 分类 ④
    // fail-safe，绝不落入「其它 binary」启用 Blob 下载。
    return {
      kind: 'unsupported',
      reason: `MIME 语法非法（${mimeType}），已拒绝预览与下载`,
    }
  }
  if (!isDecodableBase64(body.content)) {
    return { kind: 'unsupported', reason: 'base64 内容无法解码，已拒绝预览与下载' }
  }
  if (IMAGE_PREVIEW_MIME_WHITELIST.has(mimeType.toLowerCase())) {
    return { kind: 'image', mimeType }
  }
  // 白名单外合法 binary（svg/html/pdf/…）：不预览，转 Blob 下载。
  return { kind: 'download', reason: `MIME ${mimeType} 不在预览白名单，转为下载` }
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ApiError } from '../../api/client'
import { errorCopy } from '../../api/errorCopy'
import { getFileContent } from '../../api/endpoints'
import { IconArrowBack, IconOpenInNew } from './icons'
// LegacyContent 类型复用上方 <script> 模块作用域导入（两 script 块合并为同一模块，
// 重复 import 同名绑定会造成 TS 重复标识符）。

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
  /** 内容拉取成功（父层可据此缓存/替换展示）。 */
  loaded: [body: LegacyContent]
  /** 返回文件列表（由 FilesTab 清除当前选中文件）。 */
  close: []
}>()

type State = 'idle' | 'loading' | 'text' | 'image' | 'download' | 'unsupported' | 'failed'
const state = ref<State>('idle')
const failure = ref('')
/** 分类 ③/超大分流 的降级说明文案。 */
const reason = ref('')
const textContent = ref('')
const imageSrc = ref('')
const held = ref<LegacyContent | null>(null)

const displayName = computed(
  () => props.filename ?? (props.path.split('/').pop() || props.path),
)

/** 在途 Blob URL（点击下载路径创建；用后/卸载/替换时 revoke）。 */
let objectUrl: string | null = null

function revokeObjectUrl(): void {
  if (objectUrl !== null) {
    URL.revokeObjectURL(objectUrl)
    objectUrl = null
  }
}

function reset(): void {
  state.value = 'idle'
  failure.value = ''
  reason.value = ''
  textContent.value = ''
  imageSrc.value = ''
  held.value = null
  revokeObjectUrl()
}

function requestKey(): string {
  return `${props.directory}\u0000${props.path}`
}

async function load(): Promise<void> {
  if (state.value === 'loading') return
  state.value = 'loading'
  failure.value = ''
  reason.value = ''
  const snapshot = requestKey()
  try {
    const body = await getFileContent(props.directory, props.path)
    if (snapshot !== requestKey()) return // 参数已替换：丢弃过期响应
    apply(body)
    emit('loaded', body)
  } catch (error) {
    if (snapshot !== requestKey()) return
    state.value = 'failed'
    failure.value = errorHint(error)
  }
}

function apply(body: LegacyContent): void {
  const cls = classifyLegacyContent(body)
  held.value = null
  textContent.value = ''
  imageSrc.value = ''
  reason.value = ''
  switch (cls.kind) {
    case 'text':
      held.value = null
      textContent.value = body.content
      state.value = 'text'
      break
    case 'image':
      // 仅 data: URL + 白名单 MIME（classify 已保证）；不接受外链。
      imageSrc.value = `data:${cls.mimeType};base64,${body.content}`
      state.value = 'image'
      break
    case 'download':
      held.value = body
      reason.value = cls.reason
      state.value = 'download'
      break
    case 'unsupported':
      reason.value = cls.reason
      state.value = 'unsupported'
      break
  }
}

/** 413/403 专属文案；其余走 errorCopy 风格（工单工程要求）。 */
function errorHint(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.httpStatus === 413 || error.code === 'response_too_large') {
      // 413：客户端未持有 content，不得提供下载——指引走运维/工作目录。
      return '文件超过服务端大小上限（response_too_large），本次未获取内容。'
        + '请联系运维调整 sidecar max_response_bytes 上限，或直接从工作目录获取该文件。'
    }
    if (error.httpStatus === 403 || error.code === 'directory_not_allowed') {
      return '目录不可用：该文件所在目录未在 sidecar 目录白名单中（directory_not_allowed）。'
    }
  }
  return errorCopy(error)
}

function decodeBase64ToBytes(content: string): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(content)
    // 显式 ArrayBuffer 背书（TS 6 BlobPart 要求 ArrayBufferView<ArrayBuffer>）。
    const buffer = new ArrayBuffer(binary.length)
    const bytes = new Uint8Array(buffer)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

/** 分类 ③ / 超大文本分流：已持有 content → 构造 Blob 下载（用后 revoke）。 */
function download(): void {
  const body = held.value
  if (body === null) return
  let blob: Blob
  if (body.type === 'text') {
    blob = new Blob([body.content], { type: 'text/plain;charset=utf-8' })
  } else {
    const bytes = decodeBase64ToBytes(body.content)
    if (bytes === null) {
      state.value = 'unsupported'
      reason.value = 'base64 内容无法解码，已拒绝下载'
      return
    }
    const mime =
      typeof body.mimeType === 'string' && body.mimeType !== ''
        ? body.mimeType
        : 'application/octet-stream'
    blob = new Blob([bytes], { type: mime })
  }
  const url = URL.createObjectURL(blob)
  objectUrl = url
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = displayName.value
  anchor.click()
  // 用后 revoke：下载导航已同步发起，立即回收 Blob URL。
  URL.revokeObjectURL(url)
  objectUrl = null
}

onMounted(() => {
  if (props.autoLoad) void load()
})

// 参数替换：清空在途状态与 Blob URL（过期响应按 snapshot 丢弃）。
watch(() => [props.directory, props.path] as const, () => {
  reset()
  if (props.autoLoad) void load()
})

onBeforeUnmount(revokeObjectUrl)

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
      <img
        class="file-viewer__img"
        data-testid="file-image"
        :src="imageSrc"
        :alt="displayName"
      >
    </template>
    <template v-else-if="state === 'download'">
      <span class="file-viewer__hint" data-testid="file-download-hint">{{ reason }}</span>
      <button type="button" data-testid="file-download" @click="download">
        <IconOpenInNew :size="14" />下载 {{ displayName }}
      </button>
    </template>
    <template v-else-if="state === 'unsupported'">
      <span class="file-viewer__hint" data-testid="file-unsupported">{{ reason }}</span>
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
