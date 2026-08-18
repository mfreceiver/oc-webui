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
//   版本承载由 detectApiMode 统一协商：v2 → X-Slimapi-Version 头；v3 → ?v= query，
//   checkVersionGate 与所有 v3 HTTP/SSE 请求跟随 selectedWireVersion（B5a 恒 3）。
//   recheck 从 detectApiMode 重跑（成功态被 API 层模块级缓存；失败不缓存可重探）。
//
// M1/M2：ready 态 ReadyShell（内联 defineComponent + h()——useControlSse /
// useSessionList 须在组件 setup 生命周期内创建且受 ready v-if 门控，卸载即
// 断连清理）承载侧栏；主栏 = 选中会话 ? MessageView : HealthPanel。SSE digest
// 经 ReadyShell 上抛（@digest）双投递：useSessionList（侧栏徽标/status 重拉）
// + 选中会话的 MessageView.onDigest（消息节流刷新）。server.connected / resync
// 同样双投递（@resync → MessageView.onResync，断网重连恢复消息流）。
import { computed, defineComponent, h, onMounted, reactive, ref, toRef, watch, type PropType } from 'vue'
import { ApiError } from '../api/client'
import { errorCopy } from '../api/errorCopy'
import { checkVersionGate, getHealth, probeEndpoints, versionGateFromApiError } from '../api/health'
import type { HealthResponse, ProbeOutcome, VersionGateResult } from '../api/health'
import {
  detectApiMode,
  permissionReply,
  questionReject,
  questionReply,
} from '../api/endpoints'
import { SSE_EVENTS, type ApiMode } from '../api/protocol'
import type {
  DigestPayload,
  PermissionEntry,
  PermissionReplyValue,
  QpControlFrame,
  QuestionEntry,
  SessionSkeleton,
} from '../api/protocol'
import { usePendingCards } from '../composables/usePendingCards'
import { useProjectFavorites } from '../composables/useProjectFavorites'
import { useRecentSessions } from '../composables/useRecentSessions'
import { useSessionList } from '../composables/useSessionList'
import { recordSidDirectory } from '../composables/sidDirectoryCache'
import { useControlSse, type SseState } from '../sse/connect'
import type { SseFrame } from '../sse/parse'
import HealthPanel from '../components/HealthPanel.vue'
import MessageView from '../components/MessageView.vue'
import PendingCards from '../components/PendingCards.vue'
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
    selectedWireVersion: { type: Number, required: true },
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
    // M4A：project 收藏（模块级单例状态）+ 近期任务聚合（收藏集并行拉取，
    // digest/resync 节流刷新；随 ready 门控创建/销毁，onScopeDispose 清理节流器）。
    const favs = useProjectFavorites()
    const recent = useRecentSessions({ favorites: favs.favorites })
    // Wave3：q/p 待办卡片数据层（随 ready 门控创建/销毁；mode 注入每次读取）。
    const cards = usePendingCards(toRef(props, 'mode'))
    /**
     * N2（rev-sgpt M2 复审）：动作失败描述按 action owner 归属——键与
     * pendingActions 同源（`${directory}\u0000${id}`）。成功只清自己的键，
     * 失败只写自己的键——并发卡片操作互不覆盖/互不清除。pendingActions
     * 释放时错误保留（失败后持续可见，直到该卡下次动作或卡片消失——
     * watch 列表清理已消失卡片的残留键）。
     */
    const actionErrors = reactive(new Map<string, string>())
    const staleNotice = ref(false)
    /** 下发 PendingCards 的普通对象形态（Vue props 传 Map 不惯用）。 */
    const cardErrors = computed(() => Object.fromEntries(actionErrors))

    /**
     * F4（rev-sgpt M2 终审）：per-card 写动作 in-flight 门闩。键 =
     * `${directory}\u0000${id}`（directory 一律取 card.directory，§6.1 红线）。
     * 动作入口键已存在 → 直接丢弃（双击/并发点击）；请求期间命中键的卡片
     * 禁用（pendingKeys 下发 PendingCards → 卡片 disabled prop）；迟到响应
     * 只许操作自己持有的键（结算写 actionErrors/移除卡片前校验键仍在集合）；
     * finally 释放键 → 失败后可重试。
     */
    const pendingActions = reactive(new Set<string>())
    const pendingKeys = computed(() => [...pendingActions])

    function cardKey(directory: string, id: string): string {
      return `${directory}\u0000${id}`
    }

    function actionErrMsg(error: unknown, what: string): string {
      // M3 Wave2 Lane B：错误文案走 errorCopy（zh-CN 映射；Error 实例仍为 message）。
      return `${what}：${errorCopy(error)}`
    }

    function cardIsAlive(key: string): boolean {
      return (
        cards.questions.value.some((c) => cardKey(c.directory, c.id) === key) ||
        cards.permissions.value.some((c) => cardKey(c.directory, c.id) === key)
      )
    }

    function isMissingCardError(error: unknown): boolean {
      if (!(error instanceof ApiError) || error.httpStatus < 400 || error.httpStatus >= 500) {
        return false
      }
      return /not[_-]?found/i.test(error.code)
    }

    /**
     * §6.1 资源目录绑定红线：directory 一律取 card.directory（卡片自带的
     * 资源目录），绝不读 UI 当前选中目录——跨目录卡片对错目录发请求会写错会话。
     */
    async function actQuestionReply(card: QuestionEntry, answers: string[][]): Promise<void> {
      const key = cardKey(card.directory, card.id)
      if (pendingActions.has(key)) return // F4：该卡已有在途写 → 丢弃重复提交
      pendingActions.add(key)
      try {
        await questionReply(card.id, answers, card.directory, props.mode)
        if (!pendingActions.has(key)) return // F4：迟到响应守卫——键已不属于本次动作
        actionErrors.delete(key) // N2：只清自己的键，不动其它卡片的错误
        // question 无 resolved IMMEDIATE 帧 → 本地乐观移除 + refresh 兜底。
        cards.questions.value = cards.questions.value.filter(
          (c) => !(c.directory === card.directory && c.id === card.id),
        )
        void cards.refresh()
      } catch (error) {
        if (!pendingActions.has(key) || !cardIsAlive(key)) return
        if (isMissingCardError(error)) {
          actionErrors.delete(key)
          staleNotice.value = true
          cards.questions.value = cards.questions.value.filter(
            (c) => !(c.directory === card.directory && c.id === card.id),
          )
          return
        }
        actionErrors.set(key, actionErrMsg(error, '提交回答失败'))
      } finally {
        pendingActions.delete(key)
      }
    }

    async function actQuestionReject(card: QuestionEntry): Promise<void> {
      const key = cardKey(card.directory, card.id)
      if (pendingActions.has(key)) return
      pendingActions.add(key)
      try {
        await questionReject(card.id, card.directory, props.mode)
        if (!pendingActions.has(key)) return
        actionErrors.delete(key) // N2：只清自己的键
        cards.questions.value = cards.questions.value.filter(
          (c) => !(c.directory === card.directory && c.id === card.id),
        )
        void cards.refresh()
      } catch (error) {
        if (!pendingActions.has(key) || !cardIsAlive(key)) return
        if (isMissingCardError(error)) {
          actionErrors.delete(key)
          staleNotice.value = true
          cards.questions.value = cards.questions.value.filter(
            (c) => !(c.directory === card.directory && c.id === card.id),
          )
          return
        }
        actionErrors.set(key, actionErrMsg(error, '拒绝提问失败'))
      } finally {
        pendingActions.delete(key)
      }
    }

    async function actPermissionReply(
      card: PermissionEntry,
      value: PermissionReplyValue,
      message?: string,
    ): Promise<void> {
      const key = cardKey(card.directory, card.id)
      if (pendingActions.has(key)) return
      pendingActions.add(key)
      try {
        await permissionReply(card.sessionID, card.id, value, card.directory, message, props.mode)
        if (!pendingActions.has(key)) return
        actionErrors.delete(key) // N2：只清自己的键
        // resolved SSE 帧也会乐观移除；本地立即移除更稳（帧丢失不悬挂）。
        cards.permissions.value = cards.permissions.value.filter(
          (c) => !(c.directory === card.directory && c.id === card.id),
        )
        void cards.refresh()
      } catch (error) {
        if (!pendingActions.has(key) || !cardIsAlive(key)) return
        if (isMissingCardError(error)) {
          actionErrors.delete(key)
          staleNotice.value = true
          cards.permissions.value = cards.permissions.value.filter(
            (c) => !(c.directory === card.directory && c.id === card.id),
          )
          return
        }
        actionErrors.set(key, actionErrMsg(error, '权限应答失败'))
      } finally {
        pendingActions.delete(key)
      }
    }

    // N2：卡片消失（乐观移除/SSE resolved/重拉替换）→ 清掉其残留错误键，
    // Map 不随会话时长无界增长。usePendingCards 每次落地都替换数组引用，
    // 浅 watch 两个数组引用即够。
    watch([() => cards.questions.value, () => cards.permissions.value], ([qs, ps]) => {
      const alive = new Set<string>()
      for (const c of qs) alive.add(cardKey(c.directory, c.id))
      for (const c of ps) alive.add(cardKey(c.directory, c.id))
      for (const k of actionErrors.keys()) {
        if (!alive.has(k)) actionErrors.delete(k)
      }
    })

    // F1（rev-sgpt M2 终审）：业务事件直递——useControlSse 的 onFrame 在解析器
    // 派发处同步逐帧回调，每帧恰一次、不受 frames 50 帧诊断缓冲淘汰影响
    // （单 chunk 解析 >50 帧时前部业务帧也不丢）；frames 缓冲仅作状态条诊断。
    // WeakSet 扫描去重机制随之移除（回调天然恰一次）。分发：
    //   session.digest → JSON.parse(f.data)（完整 data，绝非 80 字截断的
    //     preview）→ list.onDigest（侧栏路径）+ 上抛 @digest（消息视图路径）；
    //     解析失败静默忽略（截断/异常帧）；
    //   server.connected（建连/重连欢迎帧）/ resync → list.onResync（侧栏节流
    //     恢复）+ 上抛 @resync（消息视图路径，HomeView 投给 MessageView.onResync）；
    //     B5b-2（v4）：reason 无关——resync 四值域 {epoch_changed,replay_expired,
    //     replay_gap,reconnect_no_replay} 与未知 reason 一律走本全量回退（不得
    //     依赖 replay 补缺口）。v4 健康重连不触发 resync（重放帧经 sse/replay.ts
    //     去重后只有缺口帧作为 digest/message 到达——O(缺口)，不重拉全量）；
    //     server.connected 仅 v3/v2 存在（v4 首帧恒 slimapi.meta，连接状态由
    //     connect 层任意帧驱动，不受影响）；
    //   message（缺省 event 名——q/p 六 IMMEDIATE 帧无 event: 字段，
    //     hub_types.py:71-76 直推 {directory,type,properties}）→
    //     cards.onEvent（question/permission 前缀过滤；.v2 归一与节流重拉在
    //     usePendingCards 内）；其余（server.heartbeat 等）不触发重拉。
    /**
     * F2（rev stage）：project 树新鲜度信号。digest / 手动刷新 → 递增
     * refreshSignal（Sidebar 对展开收藏行 5s trailing 重拉）；resync/重连 →
     * 递增 resyncSignal（立即全量重拉）。展开态在 Sidebar 内部，信号解耦。
     */
    const lightRefreshSignal = ref(0)
    const lightResyncSignal = ref(0)

    function handleSseFrame(frame: SseFrame): void {
      if (frame.event === SSE_EVENTS.digest) {
        try {
          const payload = JSON.parse(frame.data) as DigestPayload
          if (typeof payload.sessionID === 'string' && typeof payload.directory === 'string' && payload.directory !== '') recordSidDirectory(payload.sessionID, payload.directory)
          list.onDigest(payload)
          recent.onDigest() // M4A：近期任务 5s trailing 节流刷新
          lightRefreshSignal.value++ // F2：展开收藏行同窗刷新
          emit('digest', payload)
        } catch {
          // data 非法 JSON → 忽略该帧，等权威 status 刷新纠正。
        }
      } else if (frame.event === SSE_EVENTS.connected || frame.event === SSE_EVENTS.resync) {
        list.onResync()
        recent.onResync() // M4A：重连恢复与侧栏共用节流窗口
        lightResyncSignal.value++ // F2：重连恢复 → 展开行立即全量重拉
        emit('resync')
      } else if (frame.event === 'message') {
        try {
          const qp = JSON.parse(frame.data) as QpControlFrame
          if (
            typeof qp?.type === 'string' &&
            (qp.type.startsWith('question.') || qp.type.startsWith('permission.'))
          ) {
            cards.onEvent(qp)
          }
        } catch {
          // 非法 JSON / 非对象 data → 忽略（未知事件类型由 onEvent 安全过滤）。
        }
      }
    }
    // SSE 连接跟随统一 selectedWireVersion（v2 头 / v3 ?v= query）。
    const sse = useControlSse(
      props.mode,
      undefined,
      handleSseFrame,
      props.selectedWireVersion,
    )

    /**
     * M3 Wave2 Lane B（重连 UX）：控制面断开可见性——lastError 非空（至少失败
     * 过一次）且当前未连接 → 顶部细横幅「连接已断开，正在重连…」；重连成功
     * （connected 恢复、lastError 清空）即消失。重连策略不新增（useControlSse
     * 既有指数退避）；退避秒数暂不展示（SseState 未暴露 retryMs/nextRetryAt）。
     */
    const sseDisconnected = computed(
      () => sse.value.lastError !== null && !sse.value.connected,
    )

    function fmtTime(at: number | null): string {
      return at === null ? '—' : new Date(at).toLocaleTimeString()
    }

    return () =>
      h('div', { class: 'workspace' }, [
        sseDisconnected.value
          ? h(
              'div',
              { class: 'reconnect-banner', 'data-testid': 'reconnect-banner', role: 'status' },
              '连接已断开，正在重连…',
            )
          : null,
        h(Sidebar, {
          directories: list.directories.value,
          // R1 F4：/directories 权威状态显式下传（pending/failed → unknown，不误判空组）
          directoriesState: list.directoriesState.value,
          directory: list.directory.value,
          sessions: list.sessions.value,
          statuses: list.statuses.value,
          loading: list.loading.value,
          error: list.error.value,
          truncated: list.truncated.value,
          search: list.search.value,
          recentSessions: recent.sessions.value,
          recentActivityByKey: recent.activityByKey.value, // N2：活动排序全量数据源（截断前 merged）
          recentStatuses: recent.statuses.value, // M4A-003：跨目录 statusMap
          recentPartial: recent.partial.value, // M4A-004：部分失败目录
          recentLoading: recent.loading.value,
          recentError: recent.error.value,
          // B5b-1 v4 全局模式：收藏行数据源切换（零独立请求，§5.1）。
          recentGlobalMode: recent.globalMode.value,
          recentDegraded: recent.degraded.value, // ④ 数据源降级披露
          recentPrecise: recent.precise.value, // ① 精确终点（真空组判据）
          recentHasMore: recent.hasMore.value, // ② 5 页截断 → 手动续拉
          recentGroupsByKey: recent.groupsByKey.value,
          favorites: favs.favorites.value,
          favoriteKeys: favs.favoriteKeys.value,
          refreshSignal: lightRefreshSignal.value, // F2：digest/手动刷新 → 5s trailing
          resyncSignal: lightResyncSignal.value, // F2：resync → 立即全量
          'onUpdate:directory': (d: string | null) => list.selectDirectory(d),
          'onUpdate:search': (v: string) => {
            list.search.value = v
          },
          onSelect: (s: SessionSkeleton) => emit('selectSession', s),
          onToggleFavorite: (d: string) => favs.toggleFavorite(d),
          onLoadMoreRecent: () => {
            void recent.loadMore() // B5b-1 ②：手动续拉（「加载更多」）
          },
          onRefresh: () => {
            void list.loadDirectories()
            void list.load()
            void recent.refresh()
            lightRefreshSignal.value++ // F2：手动刷新含展开收藏行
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
        h(PendingCards, {
          questions: cards.questions.value,
          permissions: cards.permissions.value,
          loading: cards.loading.value,
          error: cards.error.value,
          directoryErrors: cards.directoryErrors.value,
          actionErrors: cardErrors.value,
          pendingKeys: pendingKeys.value,
          staleNotice: staleNotice.value,
          onDismissStaleNotice: () => {
            staleNotice.value = false
          },
          onQuestionReply: (card: QuestionEntry, answers: string[][]) => {
            void actQuestionReply(card, answers)
          },
          onQuestionReject: (card: QuestionEntry) => {
            void actQuestionReject(card)
          },
          onPermissionReply: (
            card: PermissionEntry,
            value: PermissionReplyValue,
            message?: string,
          ) => {
            void actPermissionReply(card, value, message)
          },
        }),
      ])
  },
})

const phase = ref<Phase>('checking')
/** true while the startup chain is in flight (guards re-entry, disables button). */
const running = ref(false)
const mode = ref<ApiMode>('v2')
const selectedWireVersion = ref(2)
const health = ref<HealthResponse | null>(null)
const healthError = ref<string | null>(null)
const versionGate = ref<VersionGateResult | null>(null)
const probe = ref<ProbeOutcome | null>(null)
/** M3 Wave2 Lane B：serverMerge 能力探测结果（health.features.serverMerge === true）。
 *  启动链重跑先复位；health 成功落地后按 features 判定，经 prop 下传 MessageView
 *  （Lane A useMessages opts.serverMerge 的数据源；缺省 false 等价现状）。 */
const serverMerge = ref(false)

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
  serverMerge.value = false
  let modeDetected = false
  try {
    // 步骤 0：模式判定（成功被 API 层缓存；失败不缓存，recheck 可重探）。
    const info = await detectApiMode()
    modeDetected = true
    mode.value = info.mode
    selectedWireVersion.value = info.selectedWireVersion
    // 步骤 1：health + 版本门闩（比较统一协商出的 selectedWireVersion）。
    health.value = await getHealth(info.mode, '', info.selectedWireVersion)
    // M3 Wave2 Lane B：能力探测结果存档（Lane A useMessages 参数数据源）。
    serverMerge.value = health.value.features.serverMerge === true
    const gate = checkVersionGate(
      health.value,
      info.selectedWireVersion,
    )
    versionGate.value = gate
    if (gate.status !== 'pass') {
      phase.value = 'gate-failed'
      return
    }
    // 步骤 2：能力探测（v3 路径跟随 selectedWireVersion）。
    phase.value = 'probing'
    probe.value = await probeEndpoints(info.mode, '', info.selectedWireVersion)
    phase.value = probe.value.ok ? 'ready' : 'probe-failed'
  } catch (error) {
    // 网络 / HTTP 错误一律 fail-closed：模式未定 → mode-failed；其后 → gate-failed。
    // M3 Wave2 Lane B：文案走 errorCopy（zh-CN 映射；Error 实例仍为 message）；
    // HTTP 状态后缀保留为诊断信息。
    health.value = null
    const message =
      error instanceof ApiError && error.httpStatus > 0
        ? `${errorCopy(error)}（HTTP ${error.httpStatus}）`
        : errorCopy(error)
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
  <main
    class="home"
    :class="{ 'home--selected': selected !== null, 'home--ready': phase === 'ready' }"
  >
    <!-- F3：产品名标题，不绑阶段号（原「M2 工作区」标签移除） -->
    <h1>oc-webui</h1>
    <p class="phase" :data-phase="phase">{{ PHASE_LABELS[phase] }}</p>
    <div class="panels" :class="{ 'panels--single': phase !== 'ready' }">
      <!-- SSE + 会话列表仅在 ready 挂载：门闩/探测 fail-closed 期间零连接零请求 -->
      <ReadyShell
        v-if="phase === 'ready'"
        :mode="mode"
        :selected-wire-version="selectedWireVersion"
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
        :mode="mode"
        :selected-wire-version="selectedWireVersion"
        :server-merge="serverMerge"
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

.phase {
  margin: 0 0 1rem;
  font-size: 0.85rem;
  color: #666;
}

.panels {
  display: grid;
  grid-template-columns: minmax(280px, 340px) minmax(0, 1fr);
  /* #2（限高内滚）：ready 态两列行高 = 可用视口剩余（flex:1 见 style.css
     app-shell 段）——grid 行用 minmax(0,1fr) 之后才允许列内滚动区收缩；
     stretch 让 .workspace / .message-view 撑满行高。 */
  grid-template-rows: minmax(0, 1fr);
  gap: 1rem;
  align-items: stretch;
}

.panels--single {
  /* 非 ready（gate/probe 检查页）：恢复内容高度行 + 顶端对齐，居中布局不变。 */
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto;
  align-items: start;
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

/* M3 Wave2 Lane B（重连 UX）：控制面 SSE 断开细横幅（warn 虚线，恢复即消失）。 */
:deep(.reconnect-banner) {
  padding: 0.3rem 0.75rem;
  font-size: 0.8rem;
  color: var(--warn);
  border: 1px dashed var(--warn);
  border-radius: 8px;
  background: var(--panel-bg);
}
</style>
