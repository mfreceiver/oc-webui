<script setup lang="ts">
// DiffTab（redesign §4.2）：双层数据源——
//  ① 会话级汇总：SessionSkeleton.summary {additions,deletions,files}（统计条）；
//  ② 逐文件 diff：ExpandCategory 'info_summary_diffs'（message 级展开，data.diffs
//     数组）——扫描消息 info.expandRefs 定位，选中会话后自动展开一次。
// 三种降级态（§4.2，必然出现）：
//  - 无 diff expandRef 但有 summary 计数 → 统计条 + 灰字提示；
//  - 两者皆无 → 空态文案；
//  - v2 模式无 expand API → 逐文件区整体隐藏，只留统计条。
// FileDiff 为松散索引签名对象（protocol.ts:629-636 未定义字段）——path/status/
// diff 文本全部防御性提取，畸形条目跳过而不是崩溃（R3 同款纪律）。
import { computed, ref, watch } from 'vue'
import { getExpand, snapshotMode } from '../../api/endpoints'
import { expandCapabilityGate, isThinRouteNotFound } from '../../api/readiness'
import type { InfoSummaryDiffsFragmentData, MessageSkeleton, SessionSkeleton } from '../../api/protocol'

const props = defineProps<{
  sessionId: string
  directory: string
  /** 会话骨架（统计条数据源；null = 尚未在列表中拿到）。 */
  session: SessionSkeleton | null
  /** 当前会话消息（expandRef 扫描源）。 */
  messages: MessageSkeleton[]
}>()

/* ------------------------------ ① 统计条 ------------------------------ */

const summary = computed(() => props.session?.summary ?? null)
const hasSummary = computed(() => {
  const s = summary.value
  if (s === null) return false
  return (
    (typeof s.additions === 'number' && s.additions > 0) ||
    (typeof s.deletions === 'number' && s.deletions > 0) ||
    (typeof s.files === 'number' && s.files > 0)
  )
})

/* --------------------------- ② 逐文件 diff --------------------------- */

/** 扫描消息 info.expandRefs：第一个 info_summary_diffs 所在的 messageID。 */
const diffMessageId = computed<string | null>(() => {
  for (const m of props.messages) {
    const refs = m.info?.expandRefs
    if (!Array.isArray(refs)) continue
    for (const r of refs) {
      if (r && r.category === 'info_summary_diffs' && typeof r.messageID === 'string') {
        return r.messageID
      }
    }
  }
  return null
})

/** 防御性提取后的单文件 diff 行。 */
interface DiffFileEntry {
  key: string
  path: string
  status: 'modified' | 'added' | 'deleted'
  diffText: string | null
}

type ExpandState = 'idle' | 'loading' | 'loaded' | 'failed' | 'unavailable'
const expandState = ref<ExpandState>('idle')
const expandError = ref<string | null>(null)
const diffFiles = ref<DiffFileEntry[]>([])
/** 手风琴展开集合（path key）。 */
const expandedPaths = ref<ReadonlySet<string>>(new Set())

function str(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null
}

function normalizeStatus(v: unknown): DiffFileEntry['status'] {
  const s = (typeof v === 'string' ? v : '').toLowerCase()
  if (/(add|creat|new)/.test(s)) return 'added'
  if (/(delet|remov)/.test(s)) return 'deleted'
  return 'modified'
}

/** FileDiff 松散对象 → DiffFileEntry（字段名多候选；无可识别路径 → null 跳过）。 */
function toDiffFileEntry(raw: unknown, index: number): DiffFileEntry | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  const path = str(o['path']) ?? str(o['file']) ?? str(o['filePath']) ?? str(o['filename'])
  if (path === null) return null
  const diffText =
    str(o['diff']) ?? str(o['patch']) ?? str(o['content']) ?? str(o['text'])
  return {
    key: `${index}:${path}`,
    path,
    status: normalizeStatus(o['status'] ?? o['kind'] ?? o['type'] ?? o['changeType']),
    diffText,
  }
}

/**
 * 自动展开（选中会话变化时一次；点击重试可再来）。代次守卫：会话切换后
 * 迟到的响应丢弃（send() 同款竞态纪律）。
 */
let expandSeq = 0
async function expandDiffs(): Promise<void> {
  const mid = diffMessageId.value
  if (mid === null) return
  // F-008 expand 能力门：不可用/矛盾 → 不发送 expand 请求；确定性降级
  // （灰字提示，无重试——能力缺失非瞬态）。
  if (!expandCapabilityGate(snapshotMode()).enabled) {
    expandSeq += 1
    diffFiles.value = []
    expandError.value = null
    expandState.value = 'unavailable'
    return
  }
  const seq = ++expandSeq
  const sid = props.sessionId
  expandState.value = 'loading'
  expandError.value = null
  try {
    const resp = await getExpand(sid, 'info_summary_diffs', mid, undefined, {
      directory: props.directory,
    })
    if (seq !== expandSeq || props.sessionId !== sid) return
    const data = resp.data as InfoSummaryDiffsFragmentData | undefined
    const rawList = Array.isArray(data?.diffs) ? data.diffs : []
    const entries = rawList
      .map((d, i) => toDiffFileEntry(d, i))
      .filter((e): e is DiffFileEntry => e !== null)
    diffFiles.value = entries
    expandState.value = 'loaded'
  } catch (error) {
    if (seq !== expandSeq || props.sessionId !== sid) return
    diffFiles.value = []
    // F-008 防御分支：404 thin_route_not_found（旧 sidecar 未挂 expand 路由）
    // → 确定性降级（不重试）。
    if (isThinRouteNotFound(error)) {
      expandError.value = null
      expandState.value = 'unavailable'
      return
    }
    expandState.value = 'failed'
    expandError.value = error instanceof Error ? error.message : String(error)
  }
}

// 会话切换 → 重置并重新自动展开；无 expandRef → 回 idle（由降级态接管）。
watch(
  () => [props.sessionId, diffMessageId.value] as const,
  () => {
    expandSeq += 1
    diffFiles.value = []
    expandedPaths.value = new Set()
    expandError.value = null
    if (diffMessageId.value !== null) {
      void expandDiffs()
    } else {
      expandState.value = 'idle'
    }
  },
  { immediate: true },
)

function toggleFile(key: string): void {
  const next = new Set(expandedPaths.value)
  if (next.has(key)) {
    next.delete(key)
  } else {
    next.add(key)
  }
  expandedPaths.value = next
}

/** unified diff 逐行分类（§4.2：+ 行 addedFg 8% 背景 / - 行同理 / @@ 行 stateInfoFg）。 */
type DiffLineKind = 'add' | 'del' | 'hunk' | 'plain'
function classifyLine(line: string): DiffLineKind {
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+') && !line.startsWith('+++')) return 'add'
  if (line.startsWith('-') && !line.startsWith('---')) return 'del'
  return 'plain'
}
function diffLines(text: string): { kind: DiffLineKind; text: string }[] {
  return text.split('\n').map((line) => ({ kind: classifyLine(line), text: line }))
}

const STATUS_LABEL: Record<DiffFileEntry['status'], string> = {
  modified: '已修改',
  added: '新增',
  deleted: '已删除',
}
</script>

<template>
  <div class="diff-tab" data-testid="diff-tab">
    <!-- ① 会话级统计条 -->
    <div v-if="hasSummary" class="diff-tab__summary" data-testid="diff-summary">
      <span class="diff-tab__stat diff-tab__stat--add">+{{ summary?.additions ?? 0 }}</span>
      <span class="diff-tab__stat diff-tab__stat--del">−{{ summary?.deletions ?? 0 }}</span>
      <span class="diff-tab__stat diff-tab__stat--files">{{ summary?.files ?? 0 }} 个文件</span>
    </div>

    <!-- 空态：统计与逐文件皆无 -->
    <p
      v-if="!hasSummary && diffFiles.length === 0 && expandState !== 'loading'"
      class="diff-tab__empty"
      data-testid="diff-empty"
    >
      尚无 diff——会话产生文件修改后会出现在这里
    </p>

    <!-- 降级：有统计但无逐文件 expandRef -->
    <p
      v-if="hasSummary && diffMessageId === null"
      class="diff-tab__degraded"
      data-testid="diff-degraded"
    >
      该会话暂无可展开的逐文件 diff
    </p>

    <!-- ② 逐文件手风琴（v2 隐藏整个区域） -->
    <template v-if="diffMessageId !== null">
      <p v-if="expandState === 'loading'" class="diff-tab__degraded" data-testid="diff-loading">
        逐文件 diff 加载中…
      </p>
      <p v-else-if="expandState === 'unavailable'" class="diff-tab__degraded" data-testid="diff-unavailable">
        当前服务未开放逐文件 diff 展开（能力不可用或服务端能力声明异常）
      </p>
      <p v-else-if="expandState === 'failed'" class="diff-tab__error" data-testid="diff-error">
        逐文件 diff 加载失败：{{ expandError }}
        <button type="button" class="diff-tab__retry" data-testid="diff-retry" @click="expandDiffs">
          重试
        </button>
      </p>
      <div v-else-if="expandState === 'loaded'" class="diff-tab__files" data-testid="diff-files">
        <p v-if="diffFiles.length === 0" class="diff-tab__degraded" data-testid="diff-no-files">
          展开成功但未包含可识别的文件 diff
        </p>
        <div v-for="f in diffFiles" :key="f.key" class="diff-tab__file" :data-testid="`diff-file-${f.path}`">
          <button
            type="button"
            class="diff-tab__file-head"
            :aria-expanded="expandedPaths.has(f.key)"
            :data-testid="`diff-file-head-${f.path}`"
            @click="toggleFile(f.key)"
          >
            <span class="diff-tab__dot" :class="`diff-tab__dot--${f.status}`" aria-hidden="true" />
            <span class="diff-tab__file-name">{{ f.path }}</span>
            <span class="diff-tab__file-status">{{ STATUS_LABEL[f.status] }}</span>
            <span
              class="diff-tab__chevron"
              :class="{ 'diff-tab__chevron--open': expandedPaths.has(f.key) }"
              aria-hidden="true"
            >▸</span>
          </button>
          <div v-if="expandedPaths.has(f.key)" class="diff-tab__file-body">
            <pre v-if="f.diffText !== null" class="diff-tab__diff" data-testid="diff-text"><span
              v-for="(l, i) in diffLines(f.diffText)"
              :key="i"
              class="diff-tab__line"
              :class="`diff-tab__line--${l.kind}`"
            >{{ l.text + '\n' }}</span></pre>
            <p v-else class="diff-tab__degraded" data-testid="diff-no-text">该文件无内联 diff 文本</p>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.diff-tab {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  padding: var(--sp-3);
  font-size: var(--fs-body);
  color: var(--on-surface);
}

.diff-tab__summary {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-md);
  background: var(--surface-variant);
  font-family: var(--font-mono);
  font-size: var(--fs-small);
}
.diff-tab__stat--add {
  color: var(--diff-added-fg);
}
.diff-tab__stat--del {
  color: var(--diff-deleted-fg);
}
.diff-tab__stat--files {
  color: var(--on-surface-variant);
}

.diff-tab__empty,
.diff-tab__degraded {
  margin: 0;
  padding: var(--sp-2) var(--sp-1);
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  line-height: var(--lh-prose);
}

.diff-tab__error {
  margin: 0;
  font-size: var(--fs-small);
  color: var(--error);
}
.diff-tab__retry {
  margin-left: var(--sp-2);
  padding: var(--sp-0) var(--sp-3);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-pill);
  background: transparent;
  color: var(--on-surface);
  font-size: var(--fs-small);
  cursor: pointer;
}

.diff-tab__files {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
}

.diff-tab__file {
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--surface-variant) 50%, transparent);
  overflow: hidden;
}

.diff-tab__file-head {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  width: 100%;
  padding: var(--sp-2) var(--sp-3);
  border: none;
  background: transparent;
  color: var(--on-surface);
  font-size: var(--fs-code);
  text-align: left;
  cursor: pointer;
}
.diff-tab__file-head:hover {
  background: var(--surface-variant);
}

.diff-tab__dot {
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
/* §4.2 固定色（主题无关，token 即 §5.1 指定值）。 */
.diff-tab__dot--modified {
  background: var(--diff-modified-fg);
}
.diff-tab__dot--added {
  background: var(--diff-added-fg);
}
.diff-tab__dot--deleted {
  background: var(--diff-deleted-fg);
}

.diff-tab__file-name {
  flex: 1;
  min-width: 0;
  font-family: var(--font-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.diff-tab__file-status {
  flex-shrink: 0;
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
}
.diff-tab__chevron {
  flex-shrink: 0;
  color: var(--on-surface-variant);
  transition: transform 200ms ease-out;
}
.diff-tab__chevron--open {
  transform: rotate(90deg);
}

.diff-tab__diff {
  margin: 0;
  padding: var(--sp-2) var(--sp-3);
  font-family: var(--font-mono);
  font-size: var(--fs-small);
  line-height: var(--lh-body);
  overflow-x: auto;
}
.diff-tab__line {
  display: block;
  white-space: pre;
}
.diff-tab__line--add {
  color: var(--diff-added-fg);
  background: color-mix(in srgb, var(--diff-added-fg) 8%, transparent);
}
.diff-tab__line--del {
  color: var(--diff-deleted-fg);
  background: color-mix(in srgb, var(--diff-deleted-fg) 8%, transparent);
}
.diff-tab__line--hunk {
  color: var(--state-info-fg);
}
</style>
