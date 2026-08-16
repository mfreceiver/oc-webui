<script setup lang="ts">
// M0 启动编排 + M1 ready 态工作区（侧栏 + 控制面状态条）。
//
//   checking（getHealth + checkVersionGate；零下游请求——不探测、不挂 SSE）
//     ├─ 门闩 fail（版本不符 / health 结构异常 / 网络错误 / sidecar.ok!==true）
//     │    → gate-failed：展示原因，零下游请求，「重新检测」从 checking 重来
//     └─ pass → probing（probeEndpoints 5 GET）
//          ├─ 含 fail（404+thin_route_not_found，D7）→ probe-failed：不挂 SSE，可重检
//          └─ 全 ok / 含 warn → ready：此刻才建 SSE 连接 + 会话列表，warn 持续展示
//
// M1：ready 态由内联 ReadyShell 组件承载（v-if 门控，卸载即断连清理——
// 与 M0 的 SseStatus 挂载语义一致）。之所以内联 defineComponent + h()：
// useControlSse / useSessionList 必须在组件 setup 生命周期内创建
// （onScopeDispose 自动清理），且受 ready v-if 门控保证 fail-closed 期间
// 零 SSE 连接、零列表请求。SseStatus 收窄为本文件内的状态条（sse-strip），
// 避免出现第二条 SSE 连接。
import { computed, defineComponent, h, onMounted, ref, watch } from 'vue'
import { ApiError } from '../api/client'
import { checkVersionGate, getHealth, probeEndpoints, versionGateFromApiError } from '../api/health'
import type { HealthResponse, ProbeOutcome, VersionGateResult } from '../api/health'
import { SSE_EVENTS } from '../api/protocol'
import type { DigestPayload, SessionSkeleton } from '../api/protocol'
import { useSessionList } from '../composables/useSessionList'
import { useControlSse, type SseState } from '../sse/connect'
import HealthPanel from '../components/HealthPanel.vue'
import Sidebar from '../components/Sidebar.vue'

type Phase = 'checking' | 'gate-failed' | 'probing' | 'probe-failed' | 'ready'

const PHASE_LABELS: Record<Phase, string> = {
  checking: '启动自检：health / 版本门闩',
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

/** ready 态工作区：侧栏（目录/会话/busy 徽标）+ 控制面 SSE 状态条。 */
const ReadyShell = defineComponent({
  name: 'ReadyShell',
  setup() {
    // F3（rev-gpt）：列表先于 SSE 创建——冷启动请求先行，SSE 帧若早到由
    // useSessionList 的 pendingDigest 补偿路径兜住（onDigest/onResync 内部处理）。
    const list = useSessionList()
    const sse = useControlSse()

    // digest/控制事件接线：frames 摘要缓冲（≤50，替换式数组更新）→
    // WeakSet 按帧对象去重扫新帧 →
    //   session.digest → JSON.parse(f.data)（F1：完整 data，绝非 80 字截断的
    //     preview）→ list.onDigest；解析失败静默忽略（截断/异常帧）；
    //   server.connected（建连/重连欢迎帧）/ resync → list.onResync（节流恢复）；
    //   其余（server.heartbeat 等）不触发重拉。
    const seen = new WeakSet<object>()
    function scanFrames(): void {
      for (const f of sse.value.frames) {
        if (seen.has(f)) continue
        seen.add(f)
        if (f.event === SSE_EVENTS.digest) {
          try {
            list.onDigest(JSON.parse(f.data) as DigestPayload)
          } catch {
            // data 非合法 JSON → 忽略该帧，等权威 status 刷新纠正。
          }
        } else if (f.event === SSE_EVENTS.connected || f.event === SSE_EVENTS.resync) {
          list.onResync()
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
          onSelect: (_s: SessionSkeleton) => {
            /* M2：会话主视图（消息流） */
          },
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
const health = ref<HealthResponse | null>(null)
const healthError = ref<string | null>(null)
const versionGate = ref<VersionGateResult | null>(null)
const probe = ref<ProbeOutcome | null>(null)

const isBusy = computed(() => running.value)

async function runStartup(): Promise<void> {
  if (running.value) return
  running.value = true
  phase.value = 'checking'
  health.value = null
  healthError.value = null
  versionGate.value = null
  probe.value = null
  try {
    health.value = await getHealth()
    const gate = checkVersionGate(health.value)
    versionGate.value = gate
    if (gate.status !== 'pass') {
      phase.value = 'gate-failed'
      return
    }
    phase.value = 'probing'
    probe.value = await probeEndpoints()
    phase.value = probe.value.ok ? 'ready' : 'probe-failed'
  } catch (error) {
    // 网络 / HTTP 错误一律视为门闩 fail（fail-closed）。
    health.value = null
    if (error instanceof ApiError) {
      healthError.value =
        error.httpStatus > 0 ? `${error.message}（HTTP ${error.httpStatus}）` : error.message
      versionGate.value = versionGateFromApiError(error) ?? null
    } else {
      healthError.value = error instanceof Error ? error.message : String(error)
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
    <h1>oc-webui <span class="m0-tag">M1 工作区</span></h1>
    <p class="phase" :data-phase="phase">{{ PHASE_LABELS[phase] }}</p>
    <div class="panels" :class="{ 'panels--single': phase !== 'ready' }">
      <!-- SSE + 会话列表仅在 ready 挂载：门闩/探测 fail-closed 期间零连接零请求 -->
      <ReadyShell v-if="phase === 'ready'" />
      <HealthPanel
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
