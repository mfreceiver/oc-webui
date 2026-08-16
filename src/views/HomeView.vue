<script setup lang="ts">
// 双模启动编排（§6 步骤 0-2）+ ready 态工作区（侧栏 + 消息视图 + 状态条）。
//
//   mode-detect：detectApiMode()（裸 GET /slimapi/versions）
//     ├─ 失败（网络错/畸形）→ mode-failed：「无法判定服务模式」+ 重试，零下游请求
//     └─ v2 | v3 → checking（getHealth(mode) + checkVersionGate(h, wire 版本)；零下游）
//          ├─ 门闩 fail → gate-failed：原因展示，「重新检测」从 mode-detect 重来
//          └─ pass → probing（probeEndpoints(mode) 5 GET）
//               ├─ 含 fail（404+thin_route_not_found）→ probe-failed：不挂 SSE
//               └─ ok / 含 warn → ready：此刻才建 SSE 连接 + 会话列表
//
//   版本承载分叉（rev-sgpt F2）：v2 → X-Slimapi-Version 头；v3 → ?v=3 零版本头，
//   wire 版本 checkVersionGate 第二参：v3 传 V3_WIRE_VERSION(3)，v2 缺省(2)。
//   recheck 从 detectApiMode 重跑（成功态被 API 层模块级缓存；失败不缓存可重探）。
//
// M1/M2：ready 态 ReadyShell（内联 defineComponent + h()——useControlSse /
// useSessionList 须在组件 setup 生命周期内创建且受 ready v-if 门控，卸载即
// 断连清理）承载侧栏；主栏 = 选中会话 ? MessageView : HealthPanel。SSE digest
// 经 ReadyShell 上抛（@digest）双投递：useSessionList（侧栏徽标/status 重拉）
// + 选中会话的 MessageView.onDigest（消息节流刷新）。server.connected / resync
// 同样双投递（@resync → MessageView.onResync，断网重连恢复消息流）。
import { computed, defineComponent, h, onMounted, ref, watch, type PropType } from 'vue'
import { ApiError } from '../api/client'
import { checkVersionGate, getHealth, probeEndpoints, versionGateFromApiError } from '../api/health'
import type { HealthResponse, ProbeOutcome, VersionGateResult } from '../api/health'
import { detectApiMode } from '../api/endpoints'
import { SSE_EVENTS, V3_WIRE_VERSION, type ApiMode } from '../api/protocol'
import type { DigestPayload, SessionSkeleton } from '../api/protocol'
import { useSessionList } from '../composables/useSessionList'
import { useControlSse, type SseState } from '../sse/connect'
import HealthPanel from '../components/HealthPanel.vue'
import MessageView from '../components/MessageView.vue'
import Sidebar from '../components/Sidebar.vue'

type Phase = 'checking' | 'mode-failed' | 'gate-failed' | 'probing' | 'probe-failed' | 'ready'

const PHASE_LABELS: Record<Phase, string> = {
  checking: '启动自检：health / 版本门闩',
  'mode-failed': '无法判定服务模式（fail-closed，已停止一切下游请求）',
  'gate-failed': '版本门闩未通过（fail-closed，已停止一切下游请求）',
  probing: '能力探测：5 个加性端点',
  'probe-failed': '能力探测未通过（fail-closed，SSE 未启动）',
  ready: '就绪：门闩通过，SSE 已启动',
}

const STRIP_LABELS: Record<SseState['status'], string> = {
  connected: '已连接',
  connecting: '重连中',
  error: '连接错误',
}

/** 选中会话（主栏 MessageView 数据源）。
 *  directory 为非空 string（rev-sgpt F2 视图侧不变量）：骨架 directory 缺失/空
 *  时不允许选中——禁止 {id, directory:null} 形态把消息请求降级到 sidecar 默认
 *  目录（读错会话）；API 层 fail-closed 校验之外的第二道消费端防线。 */
interface SelectedSession {
  id: string
  directory: string
}

/** ready 态工作区：侧栏（目录/会话/busy 徽标）+ 控制面 SSE 状态条。 */
const ReadyShell = defineComponent({
  name: 'ReadyShell',
  props: {
    mode: { type: String as PropType<ApiMode>, required: true },
  },
  emits: {
    selectSession: (s: SessionSkeleton) => typeof s === 'object' && s !== null,
    digest: (p: DigestPayload) => typeof p === 'object' && p !== null,
    resync: () => true,
  },
  setup(props, { emit }) {
    // F3（rev-gpt）：列表先于 SSE 创建——冷启动请求先行，SSE 帧若早到由
    // useSessionList 的 pendingDigest 补偿路径兜住（onDigest/onResync 内部处理）。
    const list = useSessionList()
    // rev-sgpt F2：SSE 连接随模式分叉（v2 头 / v3 ?v=3 零版本头）。
    const sse = useControlSse(props.mode)

    // digest/控制事件接线：frames 摘要缓冲（≤50，替换式数组更新）→
    // WeakSet 按帧对象去重扫新帧 →
    //   session.digest → JSON.parse(f.data)（完整 data，绝非 80 字截断的
    //     preview）→ list.onDigest（侧栏路径）+ 上抛 @digest（消息视图路径）；
    //     解析失败静默忽略（截断/异常帧）；
    //   server.connected（建连/重连欢迎帧）/ resync → list.onResync（侧栏节流
    //     恢复）+ 上抛 @resync（消息视图路径，HomeView 投给 MessageView.onResync）；
    //   其余（server.heartbeat 等）不触发重拉。
    const seen = new WeakSet<object>()
    function scanFrames(): void {
      for (const f of sse.value.frames) {
        if (seen.has(f)) continue
        seen.add(f)
        if (f.event === SSE_EVENTS.digest) {
          try {
            const payload = JSON.parse(f.data) as DigestPayload
            list.onDigest(payload)
            emit('digest', payload)
          } catch {
            // data 非合法 JSON → 忽略该帧，等权威 status 刷新纠正。
          }
        } else if (f.event === SSE_EVENTS.connected || f.event === SSE_EVENTS.resync) {
          list.onResync()
          emit('resync')
        }
      }
    }
    // F2（rev-gpt）：watch 数组引用而非 frames.length——缓冲饱和在 50 后
    // length 恒定不再变化，connect.ts 每帧替换数组引用保证此处持续触发。
    watch(
      () => sse.value.frames,
      () => scanFrames(),
    )
    scanFrames() // watcher 建立前已到达的帧（防御性）

    function fmtTime(at: number | null): string {
      return at === null ? '—' : new Date(at).toLocaleTimeString()
    }

    return () =>
      h('div', { class: 'workspace' }, [
        h(Sidebar, {
          directories: list.directories.value,
          directory: list.directory.value,
          sessions: list.sessions.value,
          statuses: list.statuses.value,
          loading: list.loading.value,
          error: list.error.value,
          truncated: list.truncated.value,
          search: list.search.value,
          'onUpdate:directory': (d: string | null) => list.selectDirectory(d),
          'onUpdate:search': (v: string) => {
            list.search.value = v
          },
          onSelect: (s: SessionSkeleton) => emit('selectSession', s),
          onRefresh: () => {
            void list.loadDirectories()
            void list.load()
          },
        }),
        h('div', { class: 'sse-strip', 'data-testid': 'sse-strip' }, [
          h(
            'span',
            { class: ['sse-strip__badge', `sse-strip__badge--${sse.value.status}`] },
            STRIP_LABELS[sse.value.status],
          ),
          h('span', { class: 'sse-strip__meta' }, `心跳 ${sse.value.heartbeatCount}`),
          h('span', { class: 'sse-strip__meta' }, `最近帧 ${fmtTime(sse.value.lastEventAt)}`),
          h(
            'span',
            { class: 'sse-strip__meta' },
            `最近心跳 ${fmtTime(sse.value.lastHeartbeatAt)}`,
          ),
          sse.value.lastError === null
            ? null
            : h('span', { class: 'sse-strip__error' }, sse.value.lastError),
        ]),
      ])
  },
})

const phase = ref<Phase>('checking')
/** true while the startup chain is in flight (guards re-entry, disables button). */
const running = ref(false)
const mode = ref<ApiMode>('v2')
const health = ref<HealthResponse | null>(null)
const healthError = ref<string | null>(null)
const versionGate = ref<VersionGateResult | null>(null)
const probe = ref<ProbeOutcome | null>(null)

/** 选中会话 + 消息视图实例（digest 双投递的目标之一）。 */
const selected = ref<SelectedSession | null>(null)
const msgView = ref<InstanceType<typeof MessageView> | null>(null)

const isBusy = computed(() => running.value)

function onSelectSession(s: SessionSkeleton): void {
  // rev-sgpt F2：directory 非空字符串才允许选中；缺失/空 → 保持当前视图不动。
  if (typeof s.directory !== 'string' || s.directory === '') {
    console.warn('[HomeView] 会话骨架缺少非空 directory，不可选中：', s.id)
    return
  }
  selected.value = { id: s.id, directory: s.directory }
}

/** ReadyShell 上抛的 digest：选中会话时投递给消息视图（节流刷新在 useMessages 内）。 */
function onSseDigest(payload: DigestPayload): void {
  if (selected.value !== null) msgView.value?.onDigest(payload)
}

/** ReadyShell 上抛的 server.connected / resync（M1 出口「断网重连恢复」）：
 *  侧栏已由 ReadyShell 内 list.onResync 恢复；选中会话时消息视图同步恢复。
 *  节流合并在 useMessages 内——与 digest 共用 ≤1/5s trailing 窗口，
 *  重连抖动 / resync 风暴不逐帧恢复。 */
function onSseResync(): void {
  if (selected.value !== null) msgView.value?.onResync()
}

async function runStartup(): Promise<void> {
  if (running.value) return
  running.value = true
  phase.value = 'checking'
  health.value = null
  healthError.value = null
  versionGate.value = null
  probe.value = null
  let modeDetected = false
  try {
    // 步骤 0：模式判定（成功被 API 层缓存；失败不缓存，recheck 可重探）。
    const info = await detectApiMode()
    modeDetected = true
    mode.value = info.mode
    // 步骤 1：health + 版本门闩（wire 版本随模式：v3 → 3）。
    health.value = await getHealth(info.mode)
    const gate = checkVersionGate(
      health.value,
      info.mode === 'v3' ? V3_WIRE_VERSION : undefined,
    )
    versionGate.value = gate
    if (gate.status !== 'pass') {
      phase.value = 'gate-failed'
      return
    }
    // 步骤 2：能力探测（v3 路径 ?v=3 零版本头）。
    phase.value = 'probing'
    probe.value = await probeEndpoints(info.mode)
    phase.value = probe.value.ok ? 'ready' : 'probe-failed'
  } catch (error) {
    // 网络 / HTTP 错误一律 fail-closed：模式未定 → mode-failed；其后 → gate-failed。
    health.value = null
    const message =
      error instanceof ApiError
        ? error.httpStatus > 0
          ? `${error.message}（HTTP ${error.httpStatus}）`
          : error.message
        : error instanceof Error
          ? error.message
          : String(error)
    if (!modeDetected) {
      healthError.value = `无法判定服务模式：${message}`
      phase.value = 'mode-failed'
      return
    }
    healthError.value = message
    if (error instanceof ApiError) {
      versionGate.value = versionGateFromApiError(error) ?? null
    }
    phase.value = 'gate-failed'
  } finally {
    running.value = false
  }
}

onMounted(() => {
  void runStartup()
})
</script>

<template>
  <main class="home">
    <h1>oc-webui <span class="m0-tag">M2 工作区</span></h1>
    <p class="phase" :data-phase="phase">{{ PHASE_LABELS[phase] }}</p>
    <div class="panels" :class="{ 'panels--single': phase !== 'ready' }">
      <!-- SSE + 会话列表仅在 ready 挂载：门闩/探测 fail-closed 期间零连接零请求 -->
      <ReadyShell
        v-if="phase === 'ready'"
        :mode="mode"
        @select-session="onSelectSession"
        @digest="onSseDigest"
        @resync="onSseResync"
      />
      <!-- 主栏：选中会话 → 消息视图（选简：HealthPanel 隐藏）；未选 → 自检面板。
           directory 恒为非空 string（onSelectSession 不变量守卫，F2）。 -->
      <MessageView
        v-if="selected !== null"
        ref="msgView"
        :session-id="selected.id"
        :directory="selected.directory"
        @back="selected = null"
      />
      <HealthPanel
        v-else
        :health="health"
        :health-error="healthError"
        :version-gate="versionGate"
        :probe="probe"
        :busy="isBusy"
        @recheck="runStartup"
      />
    </div>
  </main>
</template>

<style scoped>
.home {
  max-width: 72rem;
  margin: 0 auto;
  padding: 1.5rem;
}

h1 {
  font-size: 1.25rem;
  margin: 0 0 0.5rem;
}

.m0-tag {
  font-size: 0.75rem;
  font-weight: 500;
  color: #888;
  border: 1px solid currentColor;
  border-radius: 4px;
  padding: 0.1rem 0.4rem;
  vertical-align: middle;
}

.phase {
  margin: 0 0 1rem;
  font-size: 0.85rem;
  color: #666;
}

.panels {
  display: grid;
  grid-template-columns: minmax(280px, 340px) minmax(0, 1fr);
  gap: 1rem;
  align-items: start;
}

.panels--single {
  grid-template-columns: minmax(0, 1fr);
}

@media (max-width: 60rem) {
  .panels {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* ReadyShell 经 h() 渲染（无本 SFC scopeId），样式经 :deep() 穿透。 */
:deep(.workspace) {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

:deep(.sse-strip) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
  padding: 0.5rem 0.75rem;
  font-size: 0.8rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-bg);
}

:deep(.sse-strip__badge) {
  padding: 0.05rem 0.55rem;
  border-radius: 999px;
  font-weight: 600;
  color: #fff;
  background: var(--warn);
}

:deep(.sse-strip__badge--connected) {
  background: var(--ok);
}

:deep(.sse-strip__badge--error) {
  background: var(--fail);
}

:deep(.sse-strip__meta) {
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

:deep(.sse-strip__error) {
  color: var(--fail);
}
</style>
