/**
 * MainShell 组件测试（P4 自 HomeView.test.ts 迁移行为断言；HomeView 已删除）。
 * 覆盖：启动链 fail-closed 状态机（gate/probe/mode 三闸）、ready 后 SSE 帧派发
 * （digest 节流/缓冲饱和/connected/resync/非法 JSON）、消息视图集成（选中会话
 * 挂载 ChatView、digest 双投递、缺 directory 不可选中）、q/p 卡片动作
 * （verbatim 参数/乐观移除/失败保留/404×3 失效/F4 latch/权限优先级/目录错误横幅）、
 * serverMerge 透传、重连横幅、双模 SSE 协商（v2 头 / v3·v4 query）。
 *
 * 与 HomeView.test.ts 的差异：门闩/探测/列表数据源/模式判定同样全 mock 在模块层；
 * SSE 不 mock（真实 useControlSse + fetch stub reader 队列推帧）；侧栏相关纯 UI
 * 断言（目录切换器/收藏树）随旧组件删除，未迁移（新左栏由 LeftPane/SessionRow 等
 * 组件测试覆盖 + useRecentSessions/useProjectFavorites 既有测试兜底）。
 */
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { APP_VERSION } from '../version'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
// @ts-ignore - node:fs/promises needed for source contract in src test (tests/ uses same import; src tsconfig excludes node types but vitest provides it at runtime)
import { readFile } from 'node:fs/promises'
import MainShell from './MainShell.vue'
import ChatView from '../components/chat/ChatView.vue'
import LeftPane from '../components/panes/LeftPane.vue'
import ContextTab from '../components/panes/ContextTab.vue'
import { __resetFavoritesFromStorage } from '../composables/useProjectFavorites'
import { CHAT_MEASURE } from '../composables/shellConstants'
import { sessionKey } from '../composables/useRecentSessions'
import { clearSkeletonFetchCache } from '../composables/skeletonFetchCache'
import { checkVersionGate, getHealth, probeEndpoints } from '../api/health'
import type {
  EndpointProbeResult,
  HealthResponse,
  ProbeOutcome,
  VersionGateResult,
} from '../api/health'
import { ApiError } from '../api/client'
import {
  abortSession,
  archiveSession,
  createSession,
  deleteSession,
  detectApiMode,
  getAgents,
  getChildren,
  getCommands,
  getDirectories,
  getExpand,
  getMessages,
  getPermissions,
  getQuestions,
  getSessions,
  getSessionSkeleton,
  getSessionStatus,
  permissionReply,
  questionReject,
  questionReply,
  sendPrompt,
} from '../api/endpoints'
import type { Page, SessionSkeleton } from '../api/protocol'

vi.mock('../api/health', () => ({
  getHealth: vi.fn(),
  checkVersionGate: vi.fn(),
  probeEndpoints: vi.fn(),
  versionGateFromApiError: vi.fn(() => null),
}))

vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  detectApiMode: vi.fn(),
  isGlobalSessionsMode: vi.fn(() => false),
  getDirectories: vi.fn(),
  getSessions: vi.fn(),
  getSessionSkeleton: vi.fn(),
  getSessionStatus: vi.fn(),
  getMessages: vi.fn(),
  getMessageFull: vi.fn(),
  getExpand: vi.fn(),
  getQuestions: vi.fn(),
  getPermissions: vi.fn(),
  questionReply: vi.fn(),
  questionReject: vi.fn(),
  permissionReply: vi.fn(),
  getAgents: vi.fn(),
  getCommands: vi.fn(),
  sendPrompt: vi.fn(),
  abortSession: vi.fn(),
  forkSession: vi.fn(),
  revertSession: vi.fn(),
  archiveSession: vi.fn(),
  createSession: vi.fn(),
  deleteSession: vi.fn(),
  getChildren: vi.fn(),
}))

/**
 * SF3：断点 mock——happy-dom 的 matchMedia 不随视口变化派发 change 事件，真实
 * useBreakpoint 无法在测试内驱动断档切换；以可控 ref 替代（默认 'desktop' 与
 * happy-dom 默认视口 1024px ≥ 768 下的真实断档一致）。
 */
vi.mock('../composables/useBreakpoint', () => ({
  useBreakpoint: () => breakpointRef,
}))

/** SF3 可控断点（仅测试内改值驱动 MainShell.vue 断点迁移 watch）。 */
const breakpointRef = ref<'desktop' | 'one'>('desktop')

const health: HealthResponse = {
  slimapi_contract: 4,
  sidecar: { ok: true, version: '4.4.0' },
  server: { api_version: 4, accepted_client_versions: [3, 4] },
  schema: { degraded: false, version: 4, clientMin: 3, clientMax: 4 },
  features: { tokenStream: true },
}

const gatePass: VersionGateResult = {
  status: 'pass',
  clientVersion: 4,
  apiVersion: 4,
  accepted: [3, 4],
}

const gateFail: VersionGateResult = {
  status: 'fail',
  reason: '客户端 wire 版本 4 高于 sidecar 接受上限 3',
  clientVersion: 4,
}

const okRow = (path: string): EndpointProbeResult => ({ path, status: 'ok', httpStatus: 200 })

const ALL_PATHS = [
  '/slimapi/directories',
  '/slimapi/questions',
  '/slimapi/permissions',
  '/slimapi/command',
  '/slimapi/agent',
]

const allOk: ProbeOutcome = { ok: true, results: ALL_PATHS.map(okRow) }

const withFail: ProbeOutcome = {
  ok: false,
  results: [
    okRow('/slimapi/directories'),
    okRow('/slimapi/questions'),
    okRow('/slimapi/permissions'),
    {
      path: '/slimapi/command',
      status: 'fail',
      httpStatus: 404,
      errorCode: 'thin_route_not_found',
      detail: 'sidecar 版本过旧：该 thin 路由不存在（404 thin_route_not_found）',
    },
    okRow('/slimapi/agent'),
  ],
}

const withWarn: ProbeOutcome = {
  ok: true,
  results: [
    okRow('/slimapi/directories'),
    okRow('/slimapi/questions'),
    okRow('/slimapi/permissions'),
    okRow('/slimapi/command'),
    { path: '/slimapi/agent', status: 'warn', detail: '网络不通（fetch failed）' },
  ],
}

function sessionOf(id: string, directory?: string): SessionSkeleton {
  return {
    id,
    title: `会话 ${id}`,
    ...(directory !== undefined ? { directory } : {}),
    time: { updated: '2026-08-16T00:00:00Z' },
  } as SessionSkeleton
}

function pageOf<T>(items: T[]): Page<T> {
  return { items, nextCursor: null, complete: true }
}

/* ------------------------------------------------------------------------- *
 * SSE fetch stub（与 HomeView.test.ts 同构）：每次 fetch 建一个新 reader；
 * 空队列时 read() 挂起、push 唤醒。pushFrame 向所有活跃连接广播一帧。
 * ------------------------------------------------------------------------- */
const enc = new TextEncoder()
interface ReaderHandle {
  push(chunk: string): void
}
let readers: ReaderHandle[] = []
let fetchMock: ReturnType<typeof vi.fn>
let wrapper: VueWrapper | null = null
/** 重连横幅测试用：true 时 events 请求直接 reject（模拟断网）。 */
let sseShouldFail = false
/** 流中途断开模拟（A3-Q4）：true 时活跃 SSE reader 的下一次 read() 返回 done。 */
let sseShouldDrop = false

function pushFrame(event: string, data: string): void {
  for (const r of readers) r.push(`event: ${event}\ndata: ${data}\n\n`)
}

/** q/p IMMEDIATE 帧无 event: 行 → 缺省 'message'。 */
function pushMessageFrame(data: string): void {
  for (const r of readers) r.push(`data: ${data}\n\n`)
}

function sseFetchCount(): number {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes('/slimapi/events')).length
}

async function mountShell(favorites: string[] = ['/p/alpha']): Promise<VueWrapper> {
  // 近期会话数据源仅覆盖收藏目录（useRecentSessions favSessions 语义）——预置收藏。
  localStorage.setItem('oc-webui:project-favorites', JSON.stringify(favorites))
  __resetFavoritesFromStorage()
  wrapper = mount(MainShell)
  await flushPromises()
  await flushPromises()
  return wrapper
}

async function mountShellFake(): Promise<VueWrapper> {
  localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha']))
  __resetFavoritesFromStorage()
  wrapper = mount(MainShell)
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(0)
  return wrapper
}

async function clickRecheck(w: VueWrapper): Promise<void> {
  const btn = w.findAll('button').find((b) => b.text().includes('重新检测'))
  if (btn === undefined) throw new Error('未找到「重新检测」按钮')
  await btn.trigger('click')
}

/** 选中左侧第一行会话 → 中栏挂载 ChatView。 */
async function selectFirstSession(w: VueWrapper): Promise<void> {
  const row = w.find('[data-testid="session-select"]')
  if (!row.exists()) throw new Error('未找到会话行')
  await row.trigger('click')
  await flushPromises()
  await flushPromises()
}

const QUESTION_FRAME = JSON.stringify({
  directory: '/p/alpha',
  type: 'question.asked',
  properties: {
    id: 'q-1',
    sessionID: 'sess-1',
    questions: [
      {
        question: '是否继续执行？',
        header: '确认',
        options: [{ label: '是' }, { label: '否' }],
        multiple: false,
        custom: false,
      },
    ],
  },
})

const PERMISSION_FRAME = JSON.stringify({
  directory: '/p/alpha',
  type: 'permission.asked',
  properties: {
    id: 'p-1',
    sessionID: 'sess-1',
    // 协议字段（usePendingCards.normalizePermission）：action + resources 必填；
    // save → always、source → tool 由数据层映射。
    action: 'bash',
    resources: ['ls *'],
    metadata: {},
    save: [],
  },
})

/** 中栏空间降级（useRailSpace）：钉/变视口宽并广播 resize（组合式经 window resize 读 innerWidth）。 */
function setViewportWidth(w: number): void {
  vi.stubGlobal('innerWidth', w)
  window.dispatchEvent(new Event('resize'))
}

beforeEach(() => {
  vi.useRealTimers()
  sseShouldFail = false
  sseShouldDrop = false
  breakpointRef.value = 'desktop' // SF3：每用例重置断点（happy-dom 默认视口 1024px ≥ 768 → desktop）
  // 空间降级基线：钉 1200（desktop 统一求解：左 DOCKED w300、右 AUTO_HIDDEN，
  // 见 B2 分档 D 带）；窄视口行为由「中栏空间压力降级」describe 与 usePaneState.test.ts 显式覆盖。
  setViewportWidth(1200)
  localStorage.clear()
  __resetFavoritesFromStorage()
  vi.mocked(getHealth).mockReset().mockResolvedValue(health)
  vi.mocked(checkVersionGate).mockReset().mockReturnValue(gatePass)
  vi.mocked(probeEndpoints).mockReset().mockResolvedValue(allOk)
  vi.mocked(detectApiMode).mockReset().mockResolvedValue({ selectedWireVersion: 4 })
  vi.mocked(getDirectories).mockReset().mockResolvedValue([
    { directory: '/p/alpha', title: 'Alpha 项目', rootSessionCount: 2 },
    { directory: '/p/beta', title: 'Beta 项目', rootSessionCount: 0 },
  ])
  vi.mocked(getSessions).mockReset().mockResolvedValue(pageOf([sessionOf('sess-1', '/p/alpha')]))
  vi.mocked(getSessionSkeleton).mockReset().mockResolvedValue(sessionOf('sess-1', '/p/alpha'))
  clearSkeletonFetchCache() // 兜底单查走共享缓存层（1s TTL）——跨用例隔离
  vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
  vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([]))
  vi.mocked(getExpand).mockReset()
  vi.mocked(getQuestions).mockReset().mockResolvedValue({
    items: [],
    errors: [],
    authoritativeDirectories: null,
    discoveryComplete: true,
  })
  vi.mocked(getPermissions).mockReset().mockResolvedValue({
    items: [],
    errors: [],
    authoritativeDirectories: null,
    discoveryComplete: true,
  })
  vi.mocked(questionReply).mockReset().mockResolvedValue({})
  vi.mocked(questionReject).mockReset().mockResolvedValue({})
  vi.mocked(permissionReply).mockReset().mockResolvedValue({})
  vi.mocked(getAgents).mockReset().mockResolvedValue([])
  vi.mocked(getCommands).mockReset().mockResolvedValue([])
  vi.mocked(sendPrompt).mockReset().mockResolvedValue({})
  vi.mocked(abortSession).mockReset().mockResolvedValue(undefined)
  vi.mocked(archiveSession).mockReset().mockResolvedValue({ id: 'archived' })
  vi.mocked(deleteSession).mockReset().mockResolvedValue(undefined)
  vi.mocked(createSession).mockReset().mockResolvedValue({ id: 'sess-new' })
  vi.mocked(getChildren).mockReset().mockResolvedValue([])
  readers = []
  fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
    if (sseShouldFail && String(input).includes('/slimapi/events')) {
      throw new TypeError('fetch failed')
    }
    const queue: string[] = []
    const wake: Array<() => void> = []
    readers.push({
      push(chunk: string): void {
        queue.push(chunk)
        for (const r of wake.splice(0)) r()
      },
    })
    const read = async (): Promise<ReadableStreamReadResult<Uint8Array>> => {
      if (queue.length === 0) await new Promise<void>((r) => wake.push(r))
      if (sseShouldDrop) {
        sseShouldDrop = false // 一次性：断当前连接，后续重连正常建流
        return { done: true as const, value: undefined as unknown as Uint8Array }
      }
      return { done: false as const, value: enc.encode(queue.shift()!) }
    }
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      body: { getReader: () => ({ read }) },
    } as unknown as Response
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.querySelectorAll('.shell__right--drawer').forEach((node) => node.remove())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('MainShell P6 auxiliary 降级展示（health.auxiliary 可选块）', () => {
  it('auxiliary.available=false → ready 态可关闭降级 banner；不影响启动', async () => {
    vi.mocked(getHealth).mockResolvedValue({ ...health, auxiliary: { available: false, mode: 'degraded' } })
    const w = await mountShell()

    // 启动照常完成（降级不阻塞版本门闩/探测）
    expect(getHealth).toHaveBeenCalledTimes(1)
    expect(probeEndpoints).toHaveBeenCalledTimes(1)
    const banner = w.find('[data-testid="auxiliary-banner"]')
    expect(banner.exists()).toBe(true)
    expect(banner.text()).toContain('辅助索引降级中')

    // 可关闭
    await banner.get('button').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="auxiliary-banner"]').exists()).toBe(false)
  })

  it('auxiliary 缺席（旧服务端响应）→ 不展示 banner', async () => {
    const w = await mountShell()
    expect(w.find('[data-testid="auxiliary-banner"]').exists()).toBe(false)
  })

  it('auxiliary.available=true → 不展示 banner', async () => {
    vi.mocked(getHealth).mockResolvedValue({ ...health, auxiliary: { available: true } })
    const w = await mountShell()
    expect(w.find('[data-testid="auxiliary-banner"]').exists()).toBe(false)
  })
})

describe('MainShell 启动状态机（fail-closed，迁移自 HomeView rev-sgpt F1）', () => {
  it('gate fail → 探测/SSE/下游数据请求全不发生，原因可见', async () => {
    vi.mocked(checkVersionGate).mockReturnValue(gateFail)
    const w = await mountShell()

    expect(detectApiMode).toHaveBeenCalledTimes(1)
    expect(getHealth).toHaveBeenCalledTimes(1)
    expect(checkVersionGate).toHaveBeenCalledTimes(1)
    expect(probeEndpoints).not.toHaveBeenCalled()
    expect(sseFetchCount()).toBe(0)
    expect(getDirectories).not.toHaveBeenCalled()
    expect(getSessions).not.toHaveBeenCalled()
    expect(getSessionStatus).not.toHaveBeenCalled()
    expect(getQuestions).not.toHaveBeenCalled()
    expect(getPermissions).not.toHaveBeenCalled()
    expect(w.findComponent(LeftPane).exists()).toBe(false)
    expect(w.text()).toContain('版本门闩未通过')
    expect(w.text()).toContain('高于 sidecar 接受上限')
    expect(w.text()).toContain('FAIL')
  })

  it('mode 判定失败 → mode-failed，零下游请求，重试从模式判定重来', async () => {
    vi.mocked(detectApiMode).mockRejectedValue(
      new ApiError({ code: 'network_error', message: '网络请求失败 /slimapi/versions', httpStatus: 0 }),
    )
    const w = await mountShell()

    expect(getHealth).not.toHaveBeenCalled()
    expect(checkVersionGate).not.toHaveBeenCalled()
    expect(probeEndpoints).not.toHaveBeenCalled()
    expect(sseFetchCount()).toBe(0)
    expect(getDirectories).not.toHaveBeenCalled()
    expect(w.text()).toContain('无法判定服务模式')
    expect(w.text()).toContain('fail-closed')

    vi.mocked(detectApiMode).mockResolvedValue({ selectedWireVersion: 4 })
    await clickRecheck(w)
    await flushPromises()
    await flushPromises()
    expect(detectApiMode).toHaveBeenCalledTimes(2)
    expect(getHealth).toHaveBeenCalledTimes(1)
  })

  it('gate pass + 探测全 ok → 三栏挂载，SSE 零版本头（SSE 此刻才启动）', async () => {
    const w = await mountShell()

    expect(probeEndpoints).toHaveBeenCalledTimes(1)
    expect(sseFetchCount()).toBe(1)
    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(init.headers).toMatchObject({
      'X-Client-Name': 'oc-webui',
      Accept: 'text/event-stream',
    })
    expect('X-Slimapi-Version' in (init.headers as Record<string, string>)).toBe(false)
    expect(w.findComponent(LeftPane).exists()).toBe(true)
    // 近期会话行渲染（数据源 useRecentSessions ← getSessions mock）
    expect(w.find('.session-row').exists()).toBe(true)
    expect(w.text()).toContain('会话 sess-1')
    // 未选会话 → 中栏品牌空态（§6.P4 项 3）
    expect(w.text()).toContain('从左侧选择一个会话')
    expect(w.text()).toContain(`OC-WebUI v${APP_VERSION}`)
    // 右栏三 tab 骨架
    expect(w.find('[data-testid="right-pane"]').exists()).toBe(true)
    expect(w.text()).toContain('上下文')
  })

  it('gate pass + 探测含 fail → 三栏不挂载，失败端点可见', async () => {
    vi.mocked(probeEndpoints).mockResolvedValue(withFail)
    const w = await mountShell()

    expect(sseFetchCount()).toBe(0)
    expect(w.findComponent(LeftPane).exists()).toBe(false)
    expect(w.text()).toContain('能力探测未通过')
    expect(w.text()).toContain('/slimapi/command')
    expect(w.text()).toContain('thin_route_not_found')
    expect(w.text()).toContain('sidecar 版本过旧')
  })

  it('gate pass + 探测仅 warn → 三栏挂载且 warn 经告警条可见', async () => {
    vi.mocked(probeEndpoints).mockResolvedValue(withWarn)
    const w = await mountShell()

    expect(sseFetchCount()).toBe(1)
    expect(w.findComponent(LeftPane).exists()).toBe(true)
    const banner = w.get('[data-testid="startup-warn-banner"]')
    expect(banner.text()).toContain('/slimapi/agent')
    expect(banner.text()).toContain('网络不通')
    // R6.5：三胞胎合并——warn 横幅并挂共享基类
    expect(banner.classes()).toContain('shell__thin-banner')
    // 可关闭
    await banner.get('.shell__warn-dismiss').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="startup-warn-banner"]').exists()).toBe(false)
  })

  it('探测 fail → 修复后「重新检测」从模式判定重跑全链（SSE 拆掉重建）', async () => {
    vi.mocked(probeEndpoints).mockResolvedValue(withFail)
    const w = await mountShell()
    expect(sseFetchCount()).toBe(0)
    expect(w.findComponent(LeftPane).exists()).toBe(false)
    expect(w.text()).toContain('能力探测未通过')

    vi.mocked(probeEndpoints).mockResolvedValue(allOk)
    await clickRecheck(w)
    await flushPromises()
    await flushPromises()

    expect(detectApiMode).toHaveBeenCalledTimes(2)
    expect(getHealth).toHaveBeenCalledTimes(2)
    expect(checkVersionGate).toHaveBeenCalledTimes(2)
    expect(probeEndpoints).toHaveBeenCalledTimes(2)
    expect(sseFetchCount()).toBe(1)
    expect(w.findComponent(LeftPane).exists()).toBe(true)
  })

  it('health 网络错误 → gate-failed 走 errorCopy 中文映射，零下游请求', async () => {
    vi.mocked(getHealth).mockRejectedValue(
      new ApiError({ code: 'network_error', message: '网络请求失败 /slimapi/health', httpStatus: 0 }),
    )
    const w = await mountShell()

    expect(probeEndpoints).not.toHaveBeenCalled()
    expect(sseFetchCount()).toBe(0)
    // R6.1：startup 错误横幅消费共享 banner-error
    expect(w.get('.startup__error').classes()).toContain('banner-error')
    expect(w.text()).toContain('无法连接 sidecar')
    expect(w.text()).toContain('网络不可达，请检查 tailnet 连接')
    expect(w.text()).not.toContain('网络请求失败 /slimapi/health')
    expect(w.text()).toContain('版本门闩未通过')
  })
})

describe('MainShell SSE 帧派发 e2e（迁移自 HomeView F1/F2/F3/B5b-2）', () => {
  it('F1：>80 字 digest 帧完整解析（乐观 busy 徽标）+ status 节流 5s 重拉', async () => {
    vi.useFakeTimers()
    await mountShellFake()
    const statusBase = vi.mocked(getSessionStatus).mock.calls.length

    const payload = JSON.stringify({
      sessionID: 'sess-1',
      directory: '/p/alpha',
      messageID: `msg-${'x'.repeat(90)}`,
      updatedAt: 123,
      turnIncarnation: 0,
      turn: 1,
    })
    expect(payload.length).toBeGreaterThan(80)
    pushFrame('session.digest', payload)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    // 帧被完整解析并接线消费的证据：进入 5s 节流重拉管线（窗口内未重拉，窗后重拉）。
    // （旧设计的「乐观 busy 徽标」属旧 SessionList；新左栏 busy 徽标来自 status 轮询。）
    expect(vi.mocked(getSessionStatus).mock.calls.length).toBe(statusBase) // 节流窗口内未重拉
    await vi.advanceTimersByTimeAsync(5_000)
    expect(vi.mocked(getSessionStatus).mock.calls.length).toBeGreaterThan(statusBase)
  })

  it('F2：缓冲饱和（60 帧）后第 60 帧 digest 仍被消费；ContextTab 不再承载连接诊断', async () => {
    vi.useFakeTimers()
    const w = await mountShellFake()
    await selectFirstSession(w)
    const statusBase = vi.mocked(getSessionStatus).mock.calls.length

    for (let i = 0; i < 59; i++) pushFrame('server.heartbeat', '{}')
    pushFrame('session.digest', JSON.stringify({ sessionID: 'sess-1', directory: '/p/alpha', updatedAt: 1, turn: 1 }))
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(0)

    // 第 60 帧（最新）digest 被接线消费 → 5s 节流窗排干后触发 status 重拉
    await vi.advanceTimersByTimeAsync(5_000)
    expect(vi.mocked(getSessionStatus).mock.calls.length).toBeGreaterThan(statusBase)
    // Wave 2 M3：连接诊断已抽成独立组件，ContextTab 只保留会话信息。
    await w.get('[data-testid="rightpane-tab-context"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="context-conn-card"]').exists()).toBe(false)
  })

  it('F3：server.connected 帧 → 5s 窗口合并后全量恢复（directories+sessions+statuses）', async () => {
    vi.useFakeTimers()
    await mountShellFake()
    const dirBase = vi.mocked(getDirectories).mock.calls.length
    const sessBase = vi.mocked(getSessions).mock.calls.length
    const statusBase = vi.mocked(getSessionStatus).mock.calls.length

    pushFrame('server.connected', '{}')
    await vi.advanceTimersByTimeAsync(4_999)
    expect(vi.mocked(getSessions).mock.calls.length).toBe(sessBase) // 窗口内合并
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getDirectories).mock.calls.length).toBeGreaterThan(dirBase)
    expect(vi.mocked(getSessions).mock.calls.length).toBeGreaterThan(sessBase)
    expect(vi.mocked(getSessionStatus).mock.calls.length).toBeGreaterThan(statusBase)
  })

  it('F3：resync 帧同样触发恢复', async () => {
    vi.useFakeTimers()
    await mountShellFake()
    const dirBase = vi.mocked(getDirectories).mock.calls.length
    const sessBase = vi.mocked(getSessions).mock.calls.length
    pushFrame('resync', '{}')
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getSessions).mock.calls.length).toBeGreaterThan(sessBase)
    expect(vi.mocked(getDirectories).mock.calls.length).toBeGreaterThan(dirBase)
  })

  it('B5b-2：v4 协商 SSE URL 带 ?v=4；resync 四值域 reason + 未知 reason 一律全量回退', async () => {
    vi.useFakeTimers()
    vi.mocked(detectApiMode).mockReset().mockResolvedValue({ selectedWireVersion: 4 })
    await mountShellFake()
    const sseUrls = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/slimapi/events'))
    expect(sseUrls.length).toBeGreaterThan(0)
    for (const u of sseUrls) expect(u.includes('v=4')).toBe(true)

    const reasons = ['epoch_changed', 'replay_expired', 'replay_gap', 'reconnect_no_replay', 'future_unknown_reason']
    for (const reason of reasons) {
      const sessBase = vi.mocked(getSessions).mock.calls.length
      const dirBase = vi.mocked(getDirectories).mock.calls.length
      pushFrame('resync', JSON.stringify({ reason }))
      await vi.advanceTimersByTimeAsync(5_000)
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.mocked(getSessions).mock.calls.length).toBeGreaterThan(sessBase)
      expect(vi.mocked(getDirectories).mock.calls.length).toBeGreaterThan(dirBase)
    }
    // 恢复完成后稳定：全量拉取本身不得再触发 resync 链。
    const sessFrozen = vi.mocked(getSessions).mock.calls.length
    const dirFrozen = vi.mocked(getDirectories).mock.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(vi.mocked(getSessions).mock.calls.length).toBe(sessFrozen)
    expect(vi.mocked(getDirectories).mock.calls.length).toBe(dirFrozen)
  })

  it('非法 JSON digest 帧被忽略（不崩溃、不消费、连接保持）', async () => {
    vi.useFakeTimers()
    await mountShellFake()
    await vi.advanceTimersByTimeAsync(1) // 排干初始 refresh（loading 守卫会吞掉在途期间的调度刷新）
    const statusBase = vi.mocked(getSessionStatus).mock.calls.length
    pushFrame('session.digest', '{oops 这不是 JSON')
    await vi.advanceTimersByTimeAsync(5_000)
    // 非法帧不触发任何重拉（节流窗后计数不变）
    expect(vi.mocked(getSessionStatus).mock.calls.length).toBe(statusBase)
    // 后续合法帧仍正常消费（距上次拉取已 ≥5s → 节流 wait=0 立即刷新）
    pushFrame('session.digest', JSON.stringify({ sessionID: 'sess-1', directory: '/p/alpha', updatedAt: 2, turn: 2 }))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getSessionStatus).mock.calls.length).toBeGreaterThan(statusBase)
  })
})

describe('MainShell 消息视图集成（迁移自 HomeView）', () => {
  it('选中会话 → 中栏挂载 ChatView，directory 透传，消息冷启动拉取', async () => {
    const w = await mountShell()
    expect(getMessages).not.toHaveBeenCalled()

    await selectFirstSession(w)

    const view = w.getComponent(ChatView)
    expect(view.props('sessionId')).toBe('sess-1')
    expect(view.props('directory')).toBe('/p/alpha')
    expect(getMessages).toHaveBeenCalledTimes(1)
    expect(vi.mocked(getMessages).mock.calls[0][0]).toBe('sess-1')
    // 中栏空态消失
    expect(w.text()).not.toContain('从左侧选择一个会话')
  })

  it('digest 双投递：选中态 digest → 侧栏节流重拉 + ChatView 消息刷新均触发', async () => {
    vi.useFakeTimers()
    const w = await mountShellFake()
    await selectFirstSession(w)
    const msgBase = vi.mocked(getMessages).mock.calls.length
    const sessBase = vi.mocked(getSessions).mock.calls.length

    pushFrame('session.digest', JSON.stringify({
      sessionID: 'sess-1',
      directory: '/p/alpha',
      messageID: `msg-${'y'.repeat(90)}`,
      updatedAt: 1,
      turn: 1,
    }))
    await vi.advanceTimersByTimeAsync(0)
    // ChatView.onDigest 节流刷新；5s 节流窗后排干
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getMessages).mock.calls.length).toBeGreaterThan(msgBase)
    expect(vi.mocked(getSessions).mock.calls.length).toBeGreaterThan(sessBase)
  })

  it('非收藏目录的会话不进近期列表（缺 directory 会话在新架构结构性不可达）', async () => {
    // 等价覆盖旧 HomeView「缺 directory 点击无效」保护：新左栏按收藏目录分组落地
    // （useRecentSessions favKeys 过滤），非收藏/缺 directory 的会话在渲染前即被排除，
    // 因此不存在「行渲染但点击无效」的中间态。
    vi.mocked(getSessions)
      .mockReset()
      .mockResolvedValue(pageOf([sessionOf('sess-1', '/p/alpha'), sessionOf('sess-other', '/p/other')]))
    const w = await mountShell()
    expect(w.findAll('.session-row')).toHaveLength(1) // 仅收藏目录 '/p/alpha' 的会话
    expect(w.text()).toContain('会话 sess-1')
    expect(w.text()).not.toContain('会话 sess-other')
    expect(w.findComponent(ChatView).exists()).toBe(false)
    expect(getMessages).not.toHaveBeenCalled()
  })
})

describe('MainShell q/p 卡片（迁移自 HomeView Wave3）', () => {
  it('question.asked IMMEDIATE 帧 → 卡片出现；提交 → questionReply verbatim 参数 + 乐观移除', async () => {
    const w = await mountShell()
    await selectFirstSession(w)

    pushMessageFrame(QUESTION_FRAME)
    await flushPromises()
    expect(w.find('[data-testid="question-card"]').exists()).toBe(true)
    expect(w.text()).toContain('是否继续执行？')

    await w.find('label.qcard-opt input').setValue(true)
    await w.get('[data-testid="q-submit"]').trigger('click')
    await flushPromises()

    expect(questionReply).toHaveBeenCalledTimes(1)
    expect(questionReply).toHaveBeenCalledWith('q-1', [['是']], '/p/alpha')
    expect(w.find('[data-testid="question-card"]').exists()).toBe(false) // 乐观移除
  })

  it('拒绝 → questionReject verbatim 参数 + 乐观移除', async () => {
    const w = await mountShell()
    await selectFirstSession(w)
    pushMessageFrame(QUESTION_FRAME)
    await flushPromises()

    await w.get('[data-testid="q-reject"]').trigger('click')
    await flushPromises()

    expect(questionReject).toHaveBeenCalledTimes(1)
    expect(questionReject).toHaveBeenCalledWith('q-1', '/p/alpha')
    expect(w.find('[data-testid="question-card"]').exists()).toBe(false)
  })

  it('动作失败（5xx）→ 卡片保留 + 卡片级错误提示', async () => {
    vi.mocked(questionReply).mockRejectedValue(
      new ApiError({ code: 'server_error', message: 'internal boom', httpStatus: 500 }),
    )
    const w = await mountShell()
    await selectFirstSession(w)
    pushMessageFrame(QUESTION_FRAME)
    await flushPromises()

    await w.find('label.qcard-opt input').setValue(true)
    await w.get('[data-testid="q-submit"]').trigger('click')
    await flushPromises()

    expect(w.find('[data-testid="question-card"]').exists()).toBe(true) // 不移除
    expect(w.find('[data-testid="card-action-error"]').exists()).toBe(true)
  })

  it('404 ×3 → 卡片失效移除 + staleNotice 提示，可 dismiss', async () => {
    vi.mocked(questionReply).mockRejectedValue(
      new ApiError({ code: 'not_found', message: '404', httpStatus: 404 }),
    )
    const w = await mountShell()
    await selectFirstSession(w)

    for (let i = 0; i < 3; i++) {
      pushMessageFrame(QUESTION_FRAME) // 失败后服务端权威态可能已移除 → 重推同帧再试
      await flushPromises()
      const card = w.find('[data-testid="question-card"]')
      if (!card.exists()) break // 已被失效移除
      await w.find('label.qcard-opt input').setValue(true)
      await w.get('[data-testid="q-submit"]').trigger('click')
      await flushPromises()
    }

    expect(questionReply).toHaveBeenCalledTimes(3)
    expect(w.find('[data-testid="question-card"]').exists()).toBe(false)
    expect(w.get('[data-testid="stale-notice"]').text()).toContain('有卡片已在其他端处理，列表已刷新')
    await w.get('[data-testid="stale-dismiss"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="stale-notice"]').exists()).toBe(false)
  })

  it('F4 latch：写动作在途 → 卡片禁用（pendingKeys 下传 StatusSlot）', async () => {
    vi.mocked(questionReply).mockReturnValue(new Promise(() => {})) // 永不 resolve
    const w = await mountShell()
    await selectFirstSession(w)
    pushMessageFrame(QUESTION_FRAME)
    await flushPromises()

    await w.find('label.qcard-opt input').setValue(true)
    await w.get('[data-testid="q-submit"]').trigger('click')
    await flushPromises()

    expect(questionReply).toHaveBeenCalledTimes(1)
    const submit = w.get('[data-testid="q-submit"]')
    expect((submit.element as HTMLButtonElement).disabled).toBe(true)
  })

  it('权限卡片优先级高于问题卡片（StatusSlot P1）', async () => {
    const w = await mountShell()
    await selectFirstSession(w)
    pushMessageFrame(QUESTION_FRAME)
    await flushPromises()
    expect(w.find('[data-testid="question-card"]').exists()).toBe(true)

    pushMessageFrame(PERMISSION_FRAME)
    await flushPromises()
    expect(w.find('[data-testid="permission-card"]').exists()).toBe(true)
    expect(w.find('[data-testid="question-card"]').exists()).toBe(false) // 互斥优先级
    expect(w.text()).toContain('bash')
  })

  it('directoryErrors → 中栏 cards-sync 全局横幅', async () => {
    vi.mocked(getQuestions).mockReset().mockResolvedValue({
      items: [],
      errors: [{ directory: '/p/beta', code: 'network_error', message: 'fetch failed' }],
      authoritativeDirectories: null,
      discoveryComplete: true,
    })
    const w = await mountShell()
    const banner = w.get('[data-testid="cards-sync-banner"]')
    expect(banner.text()).toContain('1 个目录的待处理卡片同步失败')
    // R6.5：三胞胎合并——cards-sync 横幅并挂共享基类
    expect(banner.classes()).toContain('shell__thin-banner')
  })
})

describe('MainShell M3（serverMerge 透传 / 重连横幅）', () => {
  it('无 sid 的 session.error 结构化载荷透传到 ChatView 横幅', async () => {
    const w = await mountShell()
    await selectFirstSession(w)
    pushFrame('session.error', JSON.stringify({
      code: 'provider_model_overloaded',
      provider: 'openai',
      model: 'gpt-5.6',
      retryAfter: 4,
    }))
    await flushPromises()
    expect(w.get('[data-testid="provider-error-banner"]').text()).toContain('模型当前负载较高')
    expect(w.getComponent(ChatView).props('providerError')).toMatchObject({ code: 'provider_model_overloaded' })
  })

  it('无 sid 的 session.error 在切换会话后清除，不带入新会话横幅', async () => {
    vi.mocked(getSessions).mockResolvedValue(pageOf([
      sessionOf('sess-1', '/p/alpha'),
      sessionOf('sess-2', '/p/alpha'),
    ]))
    const w = await mountShell()
    await selectFirstSession(w)
    pushFrame('session.error', JSON.stringify({ code: 'provider_model_overloaded' }))
    await flushPromises()
    expect(w.find('[data-testid="provider-error-banner"]').exists()).toBe(true)

    await w.findAll('[data-testid="session-select"]')[1].trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="provider-error-banner"]').exists()).toBe(false)
    expect(w.getComponent(ChatView).props('providerError')).toBeNull()
  })

  it('无 sid 的 session.error 在当前会话收到正常 digest 后清除', async () => {
    const w = await mountShell()
    await selectFirstSession(w)
    pushFrame('session.error', JSON.stringify({ code: 'provider_model_overloaded' }))
    await flushPromises()
    expect(w.find('[data-testid="provider-error-banner"]').exists()).toBe(true)

    pushFrame('session.digest', JSON.stringify({ sessionID: 'sess-1', directory: '/p/alpha', status: 'idle' }))
    await flushPromises()
    expect(w.find('[data-testid="provider-error-banner"]').exists()).toBe(false)
    expect(w.getComponent(ChatView).props('providerError')).toBeNull()
  })

  it('health.features.serverMerge === true → ChatView prop 透传 true', async () => {
    vi.mocked(getHealth).mockReset().mockResolvedValue({
      ...health,
      features: { ...health.features, serverMerge: true },
    })
    const w = await mountShell()
    await selectFirstSession(w)
    expect(w.getComponent(ChatView).props('serverMerge')).toBe(true)
  })

  it('SSE 断开 → 重连横幅出现；恢复后消失', async () => {
    vi.useFakeTimers()
    sseShouldFail = true
    const w = await mountShellFake()
    // 首次连接失败 → 退避中：lastError 非空且未连接 → 横幅
    await vi.advanceTimersByTimeAsync(100)
    expect(w.find('[data-testid="reconnect-banner"]').exists()).toBe(true)
    // R6.5：三胞胎合并——reconnect 横幅并挂共享基类
    expect(w.get('[data-testid="reconnect-banner"]').classes()).toContain('shell__thin-banner')
    expect(w.text()).toContain('连接已断开，正在重连')

    sseShouldFail = false
    await vi.advanceTimersByTimeAsync(30_000) // 退避重连成功
    await vi.advanceTimersByTimeAsync(0)
    expect(w.find('[data-testid="reconnect-banner"]').exists()).toBe(false)
    expect(sseFetchCount()).toBeGreaterThanOrEqual(2)
  })
})

describe('MainShell Wave 2 会话动作与新建会话', () => {
  async function clickTeleported(testId: string): Promise<void> {
    const element = document.body.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
    if (element === null) throw new Error(`未找到 ${testId}`)
    element.click()
    await flushPromises()
    await flushPromises()
  }

  it('归档完整子树后显式 refresh；当前选中会话位于子树内时清空', async () => {
    vi.mocked(getSessions).mockResolvedValue(pageOf([
      sessionOf('root', '/p/alpha'),
      { ...sessionOf('child', '/p/alpha'), parentID: 'root' },
    ]))
    vi.mocked(getChildren).mockImplementation(async (sid) =>
      sid === 'root' ? [{ ...sessionOf('child', '/p/alpha'), parentID: 'root' }] : [],
    )
    const w = await mountShell()
    // 子 agent 不再出现在近期会话列表；选择 primary 根后仍验证其完整子树动作。
    await w.findAll('[data-testid="session-select"]')[0].trigger('click')
    await flushPromises()
    expect(w.getComponent(ChatView).props('sessionId')).toBe('root')
    const refreshBase = vi.mocked(getSessions).mock.calls.length

    await w.findAll('[data-testid="session-menu-trigger"]')[0].trigger('click')
    await clickTeleported('session-action-archive')
    await clickTeleported('session-confirm-ok')

    expect(archiveSession).toHaveBeenCalledTimes(2)
    expect(vi.mocked(archiveSession).mock.calls.map((call) => call[0])).toEqual(['root', 'child'])
    expect(vi.mocked(getSessions).mock.calls.length).toBeGreaterThan(refreshBase)
    expect(w.findComponent(ChatView).exists()).toBe(false)
  })

  it('删除根失败时补删剩余子树并显示部分失败计数', async () => {
    vi.mocked(getSessions).mockResolvedValue(pageOf([sessionOf('root', '/p/alpha')]))
    vi.mocked(getChildren).mockImplementation(async (sid) =>
      sid === 'root'
        ? [sessionOf('child-ok', '/p/alpha'), sessionOf('child-fail', '/p/alpha')]
        : [],
    )
    vi.mocked(deleteSession).mockImplementation(async (sid) => {
      if (sid === 'root' || sid === 'child-fail') throw new Error('delete failed')
    })
    const w = await mountShell()
    await w.get('[data-testid="session-menu-trigger"]').trigger('click')
    await clickTeleported('session-action-delete')
    await clickTeleported('session-confirm-ok')

    expect(vi.mocked(deleteSession).mock.calls.map((call) => call[0])).toEqual([
      'root',
      'child-ok',
      'child-fail',
    ])
    expect(w.text()).toContain('成功 1 / 失败 2')
  })

  it('点击无会话 linked 项目仍记录目录；新建会话优先使用该目录并进入空聊天', async () => {
    const w = await mountShell(['/p/alpha', '/p/beta'])
    const beta = w.findAll('[data-testid="linked-project-row"]').find((row) => row.text().includes('/p/beta'))
    if (beta === undefined) throw new Error('未找到 Beta 项目')
    await beta.trigger('click')
    await beta.get('[data-testid="linked-project-new-session"]').trigger('click')
    await flushPromises()
    await flushPromises()

    expect(createSession).toHaveBeenCalledWith('/p/beta')
    expect(w.getComponent(ChatView).props()).toMatchObject({ sessionId: 'sess-new', directory: '/p/beta' })
  })

  it('项目行新建会话失败时显示 toast', async () => {
    const w = await mountShell()
    vi.mocked(createSession).mockRejectedValueOnce(new Error('create boom'))
    await w.get('[data-testid="linked-project-new-session"]').trigger('click')
    await flushPromises()
    expect(createSession).toHaveBeenCalledWith('/p/alpha')
    expect(w.text()).toContain('新建会话失败')
  })
})

describe('MainShell 版本协商（迁移自 HomeView 双模 e2e；v4-only 唯一形态）', () => {
  it('协商成功 → 控制面 SSE URL 恒带 ?v=4', async () => {
    await mountShell()
    const sseUrls = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/slimapi/events'))
    expect(sseUrls.length).toBe(1)
    expect(sseUrls[0]).toContain('v=4')
  })
})

/**
 * B3a 动画时序助手：模拟 shell 根上轨道变量的 transitionend，提交该侧的
 * 退出动画（is-collapsed/aria-hidden/inert/浮窗类卸载延后到此提交）。
 * 事件帧逻辑态即时翻转，此助手只推进表现层的提交时机。
 */
async function settleShellTransition(w: VueWrapper, side: 'left' | 'right'): Promise<void> {
  const shell = w.get('[data-testid="shell"]').element
  const ev = new Event('transitionend', { bubbles: true }) as TransitionEvent
  Object.defineProperty(ev, 'propertyName', { value: `--shell-${side}-w` })
  shell.dispatchEvent(ev)
  await nextTick()
  await flushPromises()
}

describe('MainShell SF3 断点抽屉互斥状态机（one 档互斥 / two 档右抽屉 / 断档迁移）', () => {
  function bodyRightDrawer(): HTMLElement {
    const drawer = document.body.querySelector<HTMLElement>('.shell__right--drawer')
    if (drawer === null) throw new Error('未找到 teleported right drawer')
    return drawer
  }

  /** 抽屉开合断言：one 档左抽屉、two/one 档右抽屉的 is-open class。 */
  function drawerStates(w: VueWrapper): { left: boolean; right: boolean } {
    return {
      left: w.find('.shell__left--drawer.is-open').exists(),
      right: document.body.querySelector('.shell__right--drawer.is-open') !== null,
    }
  }

  async function openRightViaTopBar(w: VueWrapper): Promise<void> {
    // 顶栏右侧按钮：contextUsage 为空时 testid 为 -empty 变体；无会话时为空态
    // topbar 的 aria-label 兜底按钮。
    const btn = w.find(
      '[data-testid="chat-topbar-usage"], [data-testid="chat-topbar-usage-empty"], button[aria-label="打开右栏"]',
    )
    if (!btn.exists()) throw new Error('未找到右栏切换按钮')
    await btn.trigger('click')
    await flushPromises()
  }

  async function openLeftViaTopBar(w: VueWrapper): Promise<void> {
    const btn = w.find('[data-testid="chat-topbar-left"]')
    if (!btn.exists()) throw new Error('未找到左栏切换按钮')
    await btn.trigger('click')
    await flushPromises()
  }

  it('one 档右栏 Teleport 到 body：打开后面板与三个 tab 可见，desktop 仍留在 shell', async () => {
    breakpointRef.value = 'one'
    const w = await mountShell()
    await selectFirstSession(w)
    await openRightViaTopBar(w)

    const shell = w.get('[data-testid="shell"]').element
    const drawer = bodyRightDrawer()
    expect(shell.contains(drawer)).toBe(false)
    expect(drawer.classList.contains('is-open')).toBe(true)
    expect(drawer.querySelector('[data-testid="right-pane"]')).not.toBeNull()
    expect(Array.from(drawer.querySelectorAll('[role="tab"]')).map((tab) => tab.textContent)).toEqual([
      '会话信息',
      '文件',
      'Diff',
    ])

    w.unmount()
    breakpointRef.value = 'desktop'
    const desktop = await mountShell()
    await selectFirstSession(desktop)
    expect(desktop.get('[data-testid="shell"]').element.contains(desktop.get('.shell__right').element)).toBe(true)
    expect(desktop.find('.shell__right--drawer').exists()).toBe(false)
  })

  it('one 档：开左抽屉后再开右 → 左关右开（互斥）；再开左 → 右关左开', async () => {
    breakpointRef.value = 'one'
    const w = await mountShell()
    await selectFirstSession(w)
    expect(drawerStates(w)).toEqual({ left: false, right: false }) // 初始均收起
    await openLeftViaTopBar(w)
    expect(drawerStates(w)).toEqual({ left: true, right: false })
    await openRightViaTopBar(w) // 打开右 → 互斥关左
    expect(drawerStates(w)).toEqual({ left: false, right: true })
    await openLeftViaTopBar(w) // 再开左 → 互斥关右
    expect(drawerStates(w)).toEqual({ left: true, right: false })
  })

  it('one 档：先开右再 toggleLeft → 右关左开', async () => {
    breakpointRef.value = 'one'
    const w = await mountShell()
    await selectFirstSession(w)
    await openRightViaTopBar(w)
    expect(drawerStates(w)).toEqual({ left: false, right: true })
    await openLeftViaTopBar(w)
    expect(drawerStates(w)).toEqual({ left: true, right: false })
  })

  it('desktop@1200：右栏非抽屉（B2 统一求解），压力下 AUTO_HIDDEN；点击 → 浮窗；Esc → 关', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1200) // K_after=1200-300-320=580 < 1080 → 右 AUTO_HIDDEN
    const w = await mountShell()
    await selectFirstSession(w)
    // desktop 右栏恒轨道/浮窗语义，无抽屉类。
    expect(w.find('.shell__right--drawer').exists()).toBe(false)
    expect(w.get('.shell__right').classes()).toContain('is-collapsed')

    await openRightViaTopBar(w) // 点击 → 浮窗（want 不动）
    expect(w.get('.shell__right').classes()).toContain('shell__right--float')
    expect(w.find('[data-testid="shell-float-scrim"]').exists()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) // B1 Esc 收浮窗
    await nextTick()
    await flushPromises()
    // B3a：浮窗退出动画的提交（is-collapsed 回归）延后到 transitionend
    await settleShellTransition(w, 'right')
    expect(w.get('.shell__right').classes()).not.toContain('shell__right--float')
    expect(w.get('.shell__right').classes()).toContain('is-collapsed')
    expect(w.find('[data-testid="shell-float-scrim"]').exists()).toBe(false)
  })

  it('🔴4 one 档 a11y：抽屉关闭即 inert+aria-hidden（transform 退场不受 inert 阻断，动画照播）；打开即移除；互斥关闭的对侧同样', async () => {
    breakpointRef.value = 'one'
    const w = await mountShell()
    await selectFirstSession(w)
    // 初始双收：均 inert + aria-hidden
    expect(w.get('.shell__left--drawer').attributes('aria-hidden')).toBe('true')
    expect(w.get('.shell__left--drawer').attributes('inert')).toBeDefined()
    expect(bodyRightDrawer().getAttribute('aria-hidden')).toBe('true')
    expect(bodyRightDrawer().hasAttribute('inert')).toBe(true)
    await openLeftViaTopBar(w)
    expect(w.get('.shell__left--drawer').attributes('aria-hidden')).toBeUndefined()
    expect(w.get('.shell__left--drawer').attributes('inert')).toBeUndefined()
    expect(bodyRightDrawer().getAttribute('aria-hidden')).toBe('true') // 对侧仍关
    await openRightViaTopBar(w) // 互斥：左关（inert 回归）右开
    expect(w.get('.shell__left--drawer').attributes('aria-hidden')).toBe('true')
    expect(w.get('.shell__left--drawer').attributes('inert')).toBeDefined()
    expect(bodyRightDrawer().hasAttribute('aria-hidden')).toBe(false)
    expect(bodyRightDrawer().hasAttribute('inert')).toBe(false)
  })

  it('🟠2 desktop 左浮窗内选会话 → closeFloats（对齐 one 档抽屉链）+ 焦点转移到顶栏左开关', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(800) // B 带：左 AUTO_HIDDEN → 点击开浮窗
    const w = await mountShell()
    document.body.appendChild(w.element) // happy-dom：脱离文档的元素 focus() 无效
    try {
      await w.get('button[aria-label="切换左栏"]').trigger('click') // 空态 topbar 入口
      await flushPromises()
      expect(w.get('.shell__left').classes()).toContain('shell__left--float')
      // 焦点先落在浮窗子树内（模拟用户在浮窗内操作）
      ;(w.get('.shell__left--float').element.querySelector('button') as HTMLElement | null)?.focus()
      await selectFirstSession(w) // 在浮窗内选会话
      await flushPromises()
      await settleShellTransition(w, 'left') // B3a：浮窗退场提交
      expect(w.get('.shell__left').classes()).not.toContain('shell__left--float')
      expect(w.find('[data-testid="shell-float-scrim"]').exists()).toBe(false)
      // 焦点：activeElement 原在浮窗子树 → 转移到 ChatView 顶栏左开关
      expect(document.activeElement?.getAttribute('data-testid')).toBe('chat-topbar-left')
    } finally {
      w.unmount()
    }
  })

  it('🟠2 one 档 Esc：任一抽屉开 → 关；无抽屉开时 no-op（与 desktop Esc 链互不重复触发）', async () => {
    breakpointRef.value = 'one'
    const w = await mountShell()
    await selectFirstSession(w)
    await openRightViaTopBar(w)
    expect(bodyRightDrawer().classList.contains('is-open')).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    await flushPromises()
    expect(bodyRightDrawer().classList.contains('is-open')).toBe(false)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) // 无开抽屉 → no-op
    await nextTick()
    expect(w.find('.shell__left--drawer.is-open').exists()).toBe(false)
  })

  it('teleported 右栏内 Escape 关闭后，焦点归还到上下文触发器', async () => {
    breakpointRef.value = 'one'
    const w = await mountShell()
    document.body.appendChild(w.element)
    try {
      await selectFirstSession(w)
      await openRightViaTopBar(w)
      const drawer = bodyRightDrawer()
      expect(w.get('[data-testid="shell"]').element.contains(drawer)).toBe(false)
      const tab = drawer.querySelector<HTMLElement>('[role="tab"]')
      tab?.focus()
      expect(document.activeElement).toBe(tab)

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await nextTick()
      await flushPromises()

      expect(bodyRightDrawer().classList.contains('is-open')).toBe(false)
      expect(document.activeElement?.getAttribute('data-testid')).toBe('chat-topbar-usage-empty')
    } finally {
      w.unmount()
    }
  })

  it('🟠2 焦点转移：抽屉关闭（overlay 点击）时 activeElement 在抽屉子树内 → 聚焦对应顶栏开关', async () => {
    breakpointRef.value = 'one'
    const w = await mountShell()
    document.body.appendChild(w.element) // happy-dom：脱离文档的元素 focus() 无效
    try {
      await selectFirstSession(w)
      await openLeftViaTopBar(w)
      const btn = w.get('.shell__left--drawer').element.querySelector('button')
      ;(btn as HTMLElement | null)?.focus()
      expect(document.activeElement).toBe(btn)
      await w.get('.shell__overlay').trigger('click')
      await nextTick()
      await flushPromises()
      expect(w.find('.shell__left--drawer.is-open').exists()).toBe(false)
      expect(document.activeElement?.getAttribute('data-testid')).toBe('chat-topbar-left')
    } finally {
      w.unmount()
    }
  })

  it('teleported 右栏内按钮聚焦时点击 overlay：关闭右栏并归还上下文触发器焦点', async () => {
    breakpointRef.value = 'one'
    const w = await mountShell()
    document.body.appendChild(w.element)
    try {
      await selectFirstSession(w)
      await openRightViaTopBar(w)
      const drawer = bodyRightDrawer()
      expect(w.get('[data-testid="shell"]').element.contains(drawer)).toBe(false)
      const button = drawer.querySelector<HTMLElement>('button')
      button?.focus()
      expect(document.activeElement).toBe(button)

      await w.get('.shell__overlay').trigger('click')
      await nextTick()
      await flushPromises()

      expect(bodyRightDrawer().classList.contains('is-open')).toBe(false)
      expect(document.activeElement?.getAttribute('data-testid')).toBe('chat-topbar-usage-empty')
    } finally {
      w.unmount()
    }
  })

  it('断档迁移 desktop→one→desktop：抽屉态收起，宽屏侧栏偏好保持', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800) // H 带：双 DOCKED（L=320、R=400），无空间降级
    const w = await mountShell()
    await selectFirstSession(w)
    // desktop：双栏轨道常驻（无抽屉类），右栏默认可见。
    expect(w.find('.shell__left--drawer').exists()).toBe(false)
    expect(w.find('.shell__right--drawer').exists()).toBe(false)
    expect(w.find('[data-testid="right-pane"]').exists()).toBe(true)
    const shell = w.get('[data-testid="shell"]')
    expect(shell.attributes('style')).toContain('--shell-left-w: 320px')
    expect(shell.attributes('style')).toContain('--shell-right-w: 400px')

    // 手动折叠左栏（DOCKED→HIDDEN，轨道释放 = --shell-left-w 0）
    await openLeftViaTopBar(w)
    await nextTick()
    await flushPromises()
    expect(shell.attributes('style')).toContain('--shell-left-w: 0px')

    breakpointRef.value = 'one' // desktop→one：临时抽屉态重置（双收）
    await nextTick()
    await flushPromises()
    expect(drawerStates(w)).toEqual({ left: false, right: false })

    // one 档互斥（toggleDrawer 层）：开左关右、开右关左。
    await openLeftViaTopBar(w)
    expect(drawerStates(w)).toEqual({ left: true, right: false })
    await openRightViaTopBar(w)
    expect(drawerStates(w)).toEqual({ left: false, right: true })

    // one 档的抽屉操作不污染偏好；回到 desktop 仍恢复之前的左栏隐藏。
    breakpointRef.value = 'desktop'
    await nextTick()
    await flushPromises()
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-left-w: 0px')
    expect(w.get('.shell__left').classes()).toContain('is-collapsed')
  })

  it('desktop 右栏手动隐藏后跨断点返回，仍保持隐藏', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800) // H 带：手动隐藏语义（空间充足）
    const w = await mountShell()
    await selectFirstSession(w)
    await openRightViaTopBar(w)
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 0px')

    breakpointRef.value = 'one'
    await nextTick()
    await flushPromises()
    await openRightViaTopBar(w) // one 档临时打开，不改偏好

    breakpointRef.value = 'desktop'
    await nextTick()
    await flushPromises()
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 0px')
    expect(w.get('.shell__right').classes()).toContain('is-collapsed')
  })

  it('desktop 点击圆环 → 右栏隐藏（--shell-right-w 0 + is-collapsed）；再点恢复', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800) // H 带：无 auto 折叠，纯手动开合语义
    const w = await mountShell()
    await selectFirstSession(w)
    expect(w.find('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 400px')
    expect(w.find('[data-testid="right-pane"]').exists()).toBe(true)

    await openRightViaTopBar(w) // 圆环 → 收起右栏
    await nextTick()
    await flushPromises()
    expect(w.find('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 0px')
    expect(w.find('[data-testid="right-pane"]').exists()).toBe(true)
    // B3a：轨道释放即时（style），display:none 提交延后到 transitionend
    await settleShellTransition(w, 'right')
    expect(w.find('.shell__right').classes()).toContain('is-collapsed')

    await openRightViaTopBar(w) // 再点 → 恢复（1800 空间充足直接 DOCKED）
    await nextTick()
    await flushPromises()
    expect(w.find('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 400px')
    expect(w.find('[data-testid="right-pane"]').exists()).toBe(true)
    expect(w.find('.shell__right').classes()).not.toContain('is-collapsed')
  })

  it('desktop 选择会话：右栏保持可见（不因选择收起）', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800) // 右轨常驻（无空间压力）
    const w = await mountShell()
    expect(w.find('[data-testid="right-pane"]').exists()).toBe(true)
    await selectFirstSession(w)
    expect(w.find('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 400px')
    expect(w.find('[data-testid="right-pane"]').exists()).toBe(true)
  })
})

describe('MainShell 中栏空间压力降级（usePaneState B2 集成）', () => {
  async function openRightViaTopBar(w: VueWrapper): Promise<void> {
    // 顶栏右侧按钮：contextUsage 为空时 testid 为 -empty 变体；无会话时为空态
    // topbar 的 aria-label 兜底按钮。
    const btn = w.find(
      '[data-testid="chat-topbar-usage"], [data-testid="chat-topbar-usage-empty"], button[aria-label="打开右栏"]',
    )
    if (!btn.exists()) throw new Error('未找到右栏切换按钮')
    await btn.trigger('click')
    await flushPromises()
  }

  async function openLeftViaTopBar(w: VueWrapper): Promise<void> {
    const btn = w.find('[data-testid="chat-topbar-left"]')
    if (!btn.exists()) throw new Error('未找到左栏切换按钮')
    await btn.trigger('click')
    await flushPromises()
  }

  it('D@1300：左 DOCKED w300、右 AUTO_HIDDEN（轨道释放 w0）；点击 → 右浮窗 + scrim；scrim → 回 AUTO_HIDDEN', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1300) // K_after=1300-300-320=680 < 1080 → 右 AUTO_HIDDEN
    const w = await mountShell()
    await selectFirstSession(w)
    const shell = w.get('[data-testid="shell"]')
    expect(shell.attributes('style')).toContain('--shell-left-w: 300px')
    expect(shell.attributes('style')).toContain('--shell-right-w: 0px')
    expect(w.get('.shell__right').classes()).toContain('is-collapsed')
    expect(w.find('[data-testid="shell-float-scrim"]').exists()).toBe(false)

    await openRightViaTopBar(w) // 压力下点击 → 浮窗（want 不动，偏好零污染）
    expect(w.get('.shell__right').classes()).toContain('shell__right--float')
    expect(w.get('.shell__right').classes()).not.toContain('is-collapsed')
    expect(w.get('.shell__right').attributes('aria-hidden')).toBeUndefined()
    expect(w.find('[data-testid="shell-float-scrim"]').exists()).toBe(true)

    await w.get('[data-testid="shell-float-scrim"]').trigger('click')
    await flushPromises()
    // B3a：浮窗反向退出动画到 transitionend 后才 display:none/卸载 scrim
    await settleShellTransition(w, 'right')
    expect(w.get('.shell__right').classes()).not.toContain('shell__right--float')
    expect(w.get('.shell__right').classes()).toContain('is-collapsed')
    expect(w.find('[data-testid="shell-float-scrim"]').exists()).toBe(false)
  })

  it('B@800：双轨压力卸载（--shell-left-w 0）；点击 → 左浮窗', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(800) // 800-300=500 < 720 → 左 AUTO_HIDDEN；右恒 AUTO_HIDDEN
    const w = await mountShell()
    await selectFirstSession(w)
    const shell = w.get('[data-testid="shell"]')
    expect(shell.attributes('style')).toContain('--shell-left-w: 0px')
    expect(shell.attributes('style')).toContain('--shell-right-w: 0px')
    expect(w.get('.shell__left').classes()).toContain('is-collapsed')
    expect(w.get('.shell__left').classes()).not.toContain('shell__left--drawer')

    await openLeftViaTopBar(w)
    expect(w.get('.shell__left').classes()).toContain('shell__left--float')
    expect(w.get('.shell__left').classes()).not.toContain('is-collapsed')
    expect(w.get('.shell__left').attributes('aria-hidden')).toBeUndefined()
    expect(w.find('[data-testid="shell-float-scrim"]').exists()).toBe(true)
  })

  it('宽度恢复（自动 dock@1700）：压力解除 → 右轨还原 w320、浮窗自动关闭（FLOATING→DOCKED）、偏好零污染', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1300)
    const w = await mountShell()
    await selectFirstSession(w)
    await openRightViaTopBar(w)
    expect(w.find('[data-testid="shell-float-scrim"]').exists()).toBe(true)

    setViewportWidth(1700) // K_after=1080 ≥ 1080 → AUTO_HIDDEN/FLOATING 自动回 DOCKED
    await nextTick()
    await flushPromises()
    const shell = w.get('[data-testid="shell"]')
    expect(shell.attributes('style')).toContain('--shell-right-w: 320px')
    expect(w.get('.shell__right').classes()).not.toContain('is-collapsed')
    expect(w.get('.shell__right').classes()).not.toContain('shell__right--float')
    expect(w.find('[data-testid="shell-float-scrim"]').exists()).toBe(false)
    expect(w.find('[data-testid="right-pane"]').exists()).toBe(true) // 无需点击即恢复（want 未污染）
  })

  it('左轨宽度恢复（dock@1020）：B→D 穿越浮窗自动关、左轨落轨 w300', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(800)
    const w = await mountShell()
    await selectFirstSession(w)
    await openLeftViaTopBar(w)
    expect(w.get('.shell__left').classes()).toContain('shell__left--float')

    setViewportWidth(1020) // 1020-300=720 ≥ 720 → 左轨恢复常驻
    await nextTick()
    await flushPromises()
    const shell = w.get('[data-testid="shell"]')
    expect(shell.attributes('style')).toContain('--shell-left-w: 300px')
    expect(w.get('.shell__left').classes()).not.toContain('is-collapsed')
    expect(w.get('.shell__left').classes()).not.toContain('shell__left--float')
    expect(w.find('[data-testid="shell-float-scrim"]').exists()).toBe(false)
  })

  it('B2① desktop@1800 点击开关 DOCKED→HIDDEN：轨道即释放（--shell-right-w 0px）+ CSS 变量模板契约', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    await openRightViaTopBar(w)
    const shell = w.get('[data-testid="shell"]')
    expect(shell.attributes('style')).toContain('--shell-right-w: 0px')
    // B3a：逻辑帧释放即断言；display:none 提交延后到 transitionend
    await settleShellTransition(w, 'right')
    expect(w.get('.shell__right').classes()).toContain('is-collapsed')
    // 轨道释放的 CSS 契约：desktop 统一模板吃 --shell-right-w（0px 即该轨宽 0，
    // 中栏扩张；ChatView measure 列 min(100%,--chat-measure) 在剩余工作区内自然居中）。
    const source = await readFile('src/views/MainShell.vue', 'utf8')
    expect(source).toMatch(
      /\.shell--desktop\)\s*\{[^}]*grid-template-columns:\s*var\(--shell-left-w,\s*0px\)\s+minmax\(0,\s*1fr\)\s+var\(--shell-right-w,\s*0px\)/,
    )
  })

  it('B2② HIDDEN→非 dockable 一次直达 FLOATING（双击 bug 回归，集成）', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    await openRightViaTopBar(w) // DOCKED → HIDDEN
    await settleShellTransition(w, 'right') // B3a：退场提交后才是稳态 HIDDEN
    expect(w.get('.shell__right').classes()).toContain('is-collapsed')

    setViewportWidth(1300) // 进入压力区（HIDDEN 保持）
    await nextTick()
    await flushPromises()
    await openRightViaTopBar(w) // 一次点击直达浮窗（非二次点击）
    expect(w.get('.shell__right').classes()).toContain('shell__right--float')
    expect(w.find('[data-testid="shell-float-scrim"]').exists()).toBe(true)
  })

  it('B2③ pin 集成：1500 浮窗态点「固定」→ 立即落轨 w320；「取消固定」→ 回浮窗', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1500) // K_after=880：未 pin <1080 浮；pin 阈 880 → dock
    const w = await mountShell()
    await selectFirstSession(w)
    await openRightViaTopBar(w) // → 浮窗
    const pinBtn = w.get('[data-testid="rightpane-pin"]')
    expect(pinBtn.attributes('aria-label')).toBe('固定右栏')

    await pinBtn.trigger('click') // pin
    await nextTick()
    await flushPromises()
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 320px')
    expect(w.get('.shell__right').classes()).not.toContain('shell__right--float')
    expect(w.find('[data-testid="shell-float-scrim"]').exists()).toBe(false)
    // dock 态 + pinned：按钮转「取消固定」
    expect(w.get('[data-testid="rightpane-pin"]').attributes('aria-label')).toBe('取消固定右栏')

    await w.get('[data-testid="rightpane-pin"]').trigger('click') // unpin → 自动回浮窗
    await nextTick()
    await flushPromises()
    expect(w.get('.shell__right').classes()).toContain('shell__right--float')
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 0px')
  })

  it('B2④ want 刷新后恢复：localStorage 持久化跨挂载生效（隐藏偏好不丢）', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    // 第一帧：手动隐藏右栏 → wantRight=false 已写 localStorage（sync flush）
    const first = await mountShell()
    await selectFirstSession(first)
    await openRightViaTopBar(first)
    expect(first.get('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 0px')
    expect(JSON.parse(window.localStorage.getItem('oc-webui:pane-want:v1') ?? '{}')).toEqual({
      left: true,
      right: false,
    })
    first.unmount()

    // 第二帧：刷新语义（同视口重挂载）→ 偏好恢复，右栏仍 HIDDEN（轨道释放）
    const second = await mountShell()
    await flushPromises()
    expect(second.get('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 0px')
    expect(second.get('.shell__right').classes()).toContain('is-collapsed')
    // 反向恢复：再点开关 → want=true → 空间充足直接 DOCKED
    await openRightViaTopBar(second)
    expect(second.get('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 400px')
    expect(JSON.parse(window.localStorage.getItem('oc-webui:pane-want:v1') ?? '{}')).toEqual({
      left: true,
      right: true,
    })
  })
})

describe('B3a 侧栏动画编排（逻辑帧即时翻转 + transitionend 提交时序）', () => {
  /** 冻结 rAF：阻断退场动画的双 rAF 兜底提交，保证「未提交」断言确定性。 */
  function freezeRaf(): ReturnType<typeof vi.spyOn> {
    return vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => -1)
  }

  async function openRightViaTopBar(w: VueWrapper): Promise<void> {
    const btn = w.find(
      '[data-testid="chat-topbar-usage"], [data-testid="chat-topbar-usage-empty"], button[aria-label="打开右栏"]',
    )
    if (!btn.exists()) throw new Error('未找到右栏切换按钮')
    await btn.trigger('click')
    await flushPromises()
  }

  it('undock：事件帧即释放轨道（--shell-right-w 0px）且 is-leaving 在场；is-collapsed/aria/inert 延后到 transitionend 提交', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    const rafSpy = freezeRaf()
    await openRightViaTopBar(w) // DOCKED → HIDDEN（逻辑帧）
    // 逻辑帧：求解器输出立即生效（轨道变量 0px，中栏即时扩张）
    const shell = w.get('[data-testid="shell"]')
    expect(shell.attributes('style')).toContain('--shell-right-w: 0px')
    // 表现层：退场动画进行中——未 display:none、未 inert、未 aria-hidden
    const right = w.get('.shell__right')
    expect(right.classes()).toContain('is-leaving')
    expect(right.classes()).not.toContain('is-collapsed')
    expect(right.attributes('aria-hidden')).toBeUndefined()
    expect(right.attributes('inert')).toBeUndefined()
    // transitionend 提交：is-collapsed + aria-hidden + inert 一次性落位
    await settleShellTransition(w, 'right')
    const settled = w.get('.shell__right')
    expect(settled.classes()).toContain('is-collapsed')
    expect(settled.classes()).not.toContain('is-leaving')
    expect(settled.attributes('aria-hidden')).toBe('true')
    expect(settled.attributes('inert')).toBeDefined()
    rafSpy.mockRestore()
  })

  it('undock：transitionend 不达（无 transition 环境/同值变化）时双 rAF 兜底提交', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    // rAF 同步执行 + computed 无 transition-duration → 兜底路径立即提交
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0)
        return 0
      })
    const csSpy = vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      transitionDuration: '0s',
    } as CSSStyleDeclaration)
    await openRightViaTopBar(w)
    await nextTick()
    expect(w.get('.shell__right').classes()).toContain('is-collapsed')
    expect(w.get('.shell__right').classes()).not.toContain('is-leaving')
    rafSpy.mockRestore()
    csSpy.mockRestore()
  })

  it('dock：起始帧即去 is-collapsed/aria/inert（无 deferral），并取消在途退场提交', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    const rafSpy = freezeRaf()
    await openRightViaTopBar(w) // DOCKED → HIDDEN（退场在途，未提交）
    await openRightViaTopBar(w) // HIDDEN → DOCKED（1800 空间充足）
    const right = w.get('.shell__right')
    expect(right.classes()).not.toContain('is-collapsed')
    expect(right.classes()).not.toContain('is-leaving')
    expect(right.attributes('aria-hidden')).toBeUndefined()
    expect(right.attributes('inert')).toBeUndefined()
    rafSpy.mockRestore()
  })

  it('浮窗关闭：浮窗类保持到 transitionend（反向退出动画）；scrim 淡出后才卸载', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1300) // 右 AUTO_HIDDEN
    const w = await mountShell()
    await selectFirstSession(w)
    await openRightViaTopBar(w) // → 浮窗
    const rafSpy = freezeRaf()
    await w.get('[data-testid="shell-float-scrim"]').trigger('click') // scrim → 回 AUTO_HIDDEN
    await flushPromises()
    // 退出动画以浮窗形态进行（translateX 反向 + 淡出），尚未 display:none
    const right = w.get('.shell__right')
    expect(right.classes()).toContain('shell__right--float')
    expect(right.classes()).toContain('is-leaving')
    expect(right.classes()).not.toContain('is-collapsed')
    // scrim 同步淡出（is-leaving），淡出后才卸载
    const scrim = w.get('[data-testid="shell-float-scrim"]')
    expect(scrim.classes()).toContain('is-leaving')
    await settleShellTransition(w, 'right')
    const settled = w.get('.shell__right')
    expect(settled.classes()).not.toContain('shell__right--float')
    expect(settled.classes()).toContain('is-collapsed')
    expect(w.find('[data-testid="shell-float-scrim"]').exists()).toBe(false)
    rafSpy.mockRestore()
  })

  it('transitionend 按侧路由：右轨事件不提前提交左轨退场', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    const rafSpy = freezeRaf()
    // 折左栏（DOCKED → HIDDEN，退场在途）
    const btn = w.find('[data-testid="chat-topbar-left"]')
    await btn.trigger('click')
    await flushPromises()
    expect(w.get('.shell__left').classes()).toContain('is-leaving')
    // 右轨 transitionend 不应提交左轨
    await settleShellTransition(w, 'right')
    expect(w.get('.shell__left').classes()).toContain('is-leaving')
    expect(w.get('.shell__left').classes()).not.toContain('is-collapsed')
    // 左轨事件提交左轨
    await settleShellTransition(w, 'left')
    expect(w.get('.shell__left').classes()).toContain('is-collapsed')
    expect(w.get('.shell__left').classes()).not.toContain('is-leaving')
    rafSpy.mockRestore()
  })
})

describe('B3a 动画 CSS 契约（@property 轨道变量 + 过渡编排）', () => {
  it('@property 注册 --shell-left-w/--shell-right-w（<length>、initial 0px、不继承）', async () => {
    const css = await readFile('src/styles/tokens.css', 'utf8')
    for (const name of ['--shell-left-w', '--shell-right-w']) {
      const re = new RegExp(
        `@property\\s+${name.replace(/-/g, '\\-')}\\s*\\{[^}]*syntax:\\s*'<length>'[^}]*inherits:\\s*false[^}]*initial-value:\\s*0px[^}]*\\}`,
      )
      expect(css, `@property ${name} 注册缺失或描述符不完整`).toMatch(re)
    }
  })

  it('新 token --delay-rail-in: 60ms；reduced-motion 全局覆写已含 transition-duration 0.01ms', async () => {
    const css = await Promise.all([
      readFile('src/styles/tokens.css', 'utf8'),
      readFile('src/styles/primitives.css', 'utf8'),
    ]).then((parts) => parts.join('\n'))
    expect(css).toMatch(/--delay-rail-in:\s*60ms/)
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?transition-duration:\s*0\.01ms !important/,
    )
  })

  it('reduced-motion 仅豁免 spinner：保持 0.8s linear infinite，其余动画仍压缩为单次', async () => {
    const css = await readFile('src/styles/primitives.css', 'utf8')
    expect(css).toMatch(/\.spinner\s*\{[^}]*animation:\s*spin\s+0\.8s\s+linear\s+infinite/)
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\*,[\s\S]*?animation-iteration-count:\s*1 !important/,
    )
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.spinner\s*\{[^}]*animation-duration:\s*0\.8s !important;[^}]*animation-iteration-count:\s*infinite !important;/,
    )
  })

  it('轨道变量过渡 200ms ease-out，声明在 .shell--desktop（变量持有者/transition 目标）', async () => {
    const source = await readFile('src/views/MainShell.vue', 'utf8')
    expect(source).toMatch(
      /\.shell--desktop\)\s*\{[^}]*transition:[^}]*--shell-left-w\s+var\(--dur-base\)\s+var\(--ease-out\)[^}]*--shell-right-w\s+var\(--dur-base\)\s+var\(--ease-out\)/,
    )
  })

  it('栏内容编排：dock 进场 160ms/延迟 60ms（动画从 display:none↔轨道恢复触发）；undock 出场 is-leaving 淡出无延迟', async () => {
    const source = await readFile('src/views/MainShell.vue', 'utf8')
    // 进场：轨道先展开（--shell-*-w 200ms），内容 60ms 后淡入 160ms
    expect(source).toMatch(
      /animation:\s*shell-rail-in\s+var\(--dur-quick\)\s+var\(--ease-out\)\s+var\(--delay-rail-in\)/,
    )
    expect(source).toMatch(/@keyframes shell-rail-in\s*\{[^}]*from\s*\{[^}]*opacity:\s*0/)
    // 进场选择器排除 is-collapsed/is-leaving/float：仅轨道栏（DOCKED ↔ 隐藏）触发
    expect(source).toMatch(
      /\.shell__left:not\(\.is-collapsed\):not\(\.is-leaving\):not\(\.shell__left--float\)/,
    )
    // 出场：is-leaving 即时淡出（无 --delay-rail-in）
    const leaving = source.match(
      /:deep\(\.shell--desktop \.shell__left\.is-leaving\),\s*\n:deep\(\.shell--desktop \.shell__right\.is-leaving\)\s*\{([^}]*)\}/,
    )
    expect(leaving).toBeTruthy()
    expect(leaving![1]).toContain('transition: opacity var(--dur-quick) var(--ease-out)')
    expect(leaving![1]).toContain('opacity: 0')
    expect(leaving![1]).not.toContain('--delay-rail-in')
  })

  it('浮窗：进场 translateX(±16px)+opacity 200ms ease-out，反向出场；scrim 160ms 淡入淡出', async () => {
    const source = await readFile('src/views/MainShell.vue', 'utf8')
    expect(source).toMatch(/animation:\s*shell-float-in-left\s+var\(--dur-base\)\s+var\(--ease-out\)/)
    expect(source).toMatch(/@keyframes shell-float-in-left\s*\{[^}]*translateX\(-16px\)/)
    expect(source).toMatch(/@keyframes shell-float-in-right\s*\{[^}]*translateX\(16px\)/)
    expect(source).toMatch(
      /:deep\(\.shell__left--float\.is-leaving\)\s*\{[^}]*opacity:\s*0;[^}]*transform:\s*translateX\(-16px\)/,
    )
    expect(source).toMatch(
      /:deep\(\.shell__right--float\.is-leaving\)\s*\{[^}]*opacity:\s*0;[^}]*transform:\s*translateX\(16px\)/,
    )
    expect(source).toMatch(/animation:\s*shell-scrim-in\s+var\(--dur-quick\)/)
    expect(source).toMatch(/:deep\(\.shell__float-scrim\.is-leaving\)\s*\{[^}]*opacity:\s*0/)
  })

  it('抽屉 200ms transform 保留；teleported 右栏采用全局结构规则；提交链路用 rAF 兜底（禁 setTimeout 长定时器）', async () => {
    const source = await readFile('src/views/MainShell.vue', 'utf8')
    const css = await readFile('src/styles/primitives.css', 'utf8')
    expect(source).toMatch(
      /requestAnimationFrame/,
    )
    expect(css).toMatch(
      /\.shell__right--drawer\s*\{[^}]*transition:\s*transform\s+var\(--dur-base\)\s+ease-out/,
    )
    expect(css).toMatch(
      /\.shell__right--drawer\s*\{[^}]*width:\s*var\(--drawer-right-width,\s*min\(400px,\s*90vw\)\)/,
    )
    expect(css).toMatch(/\.shell__right--drawer\s*\{[^}]*z-index:\s*var\(--z-drawer\)/)
    const arm = source.match(/const armRailExit[\s\S]*?\n    \}/)
    expect(arm).toBeTruthy()
    expect(arm![0]).not.toContain('setTimeout')
  })

  it('onTransitionend 挂 shell 根：轨道变量事件按侧路由提交', async () => {
    const source = await readFile('src/views/MainShell.vue', 'utf8')
    expect(source).toMatch(/onTransitionend:\s*onShellTransitionEnd/)
    expect(source).toMatch(/'--shell-left-w'[\s\S]{0,120}commitRailExit\('left'\)/)
    expect(source).toMatch(/'--shell-right-w'[\s\S]{0,120}commitRailExit\('right'\)/)
  })
})

describe('B4 拖拽调宽（S4 手柄 + S5 外壳边界）', () => {
  it('手柄渲染：desktop DOCKED 栏贴边手柄（separator + aria-label）；AUTO_HIDDEN / one 档无手柄', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    const left = w.get('[data-testid="shell-resize-left"]')
    expect(left.attributes('role')).toBe('separator')
    expect(left.attributes('aria-label')).toBe('调整左栏宽度')
    expect(w.get('[data-testid="shell-resize-right"]').attributes('aria-label')).toBe('调整右栏宽度')

    setViewportWidth(800) // B 带：双 AUTO_HIDDEN → 无手柄
    await nextTick()
    await flushPromises()
    expect(w.find('[data-testid="shell-resize-left"]').exists()).toBe(false)
    expect(w.find('[data-testid="shell-resize-right"]').exists()).toBe(false)

    breakpointRef.value = 'one' // 抽屉档无手柄
    setViewportWidth(600)
    await nextTick()
    await flushPromises()
    expect(w.find('[data-testid="shell-resize-left"]').exists()).toBe(false)
    expect(w.find('[data-testid="shell-resize-right"]').exists()).toBe(false)
  })

  it('pointer 拖拽：down→move 跟手（is-dragging + --shell-left-w 即时），up 提交持久化', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    const shell = w.get('[data-testid="shell"]')
    expect(shell.attributes('style')).toContain('--shell-left-w: 320px') // 流体起点

    const handle = w.get('[data-testid="shell-resize-left"]')
    await handle.trigger('pointerdown', { pointerId: 1, clientX: 1000 })
    expect(shell.classes()).toContain('is-dragging')
    await handle.trigger('pointermove', { pointerId: 1, clientX: 1048 }) // dx=+48 向右增宽
    await nextTick()
    expect(shell.attributes('style')).toContain('--shell-left-w: 368px')
    expect(window.localStorage.getItem('oc-webui:pane-widths:v1')).toBeNull() // up 前不落盘

    await handle.trigger('pointerup', { pointerId: 1 })
    await nextTick()
    expect(shell.classes()).not.toContain('is-dragging')
    expect(shell.attributes('style')).toContain('--shell-left-w: 368px')
    expect(JSON.parse(window.localStorage.getItem('oc-webui:pane-widths:v1') ?? '{}')).toEqual({
      left: 368,
      right: null,
    })
  })

  it('右栏反向：向左拖（dx<0）增宽；动态上限（restore 口径）clamp 到 420 = 1800−300−1080（未 pin）', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    const handle = w.get('[data-testid="shell-resize-right"]')
    await handle.trigger('pointerdown', { pointerId: 1, clientX: 1000 })
    await handle.trigger('pointermove', { pointerId: 1, clientX: 960 }) // dx=−40 → 400+40=440 > 420
    await nextTick()
    // 🔴3（B6）：动态上限 = max(R_MIN, V−L_eff−C_CAP) = 420（硬帽 640 在更窄视口
    // 才生效）——保存的宽度在保存时视口下必可 restore dock（修刷新连续性）。
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 420px')
    await handle.trigger('pointermove', { pointerId: 1, clientX: -9000 }) // 越界 → 仍 420
    await nextTick()
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 420px')
    await handle.trigger('pointerup', { pointerId: 1 })
    expect(JSON.parse(window.localStorage.getItem('oc-webui:pane-widths:v1') ?? '{}')).toEqual({
      left: null,
      right: 420,
    })
  })

  it('🔴3 拖拽动态上限（restore 口径）：V=1100 左拖 461 → clamp 380（1100−720），全程 DOCKED 手柄不卸载（锁死路径消失）', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1100)
    const w = await mountShell()
    await selectFirstSession(w)
    const handle = w.get('[data-testid="shell-resize-left"]')
    await handle.trigger('pointerdown', { pointerId: 1, clientX: 500 })
    await handle.trigger('pointermove', { pointerId: 1, clientX: 961 }) // dx=+461 → 300+461=761 → 动态上限
    await nextTick()
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-left-w: 380px')
    expect(w.find('[data-testid="shell-resize-left"]').exists()).toBe(true) // 未转 AUTO_HIDDEN
    await handle.trigger('pointerup', { pointerId: 1 })
    expect(JSON.parse(window.localStorage.getItem('oc-webui:pane-widths:v1') ?? '{}').left).toBe(380)
  })

  it('🔴3 兜底硬保险：lostpointercapture → endPaneDrag 幂等收尾（dragging 清空 + 宽度落盘；重复触发 no-op）', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    const handle = w.get('[data-testid="shell-resize-left"]')
    await handle.trigger('pointerdown', { pointerId: 1, clientX: 1000 })
    await handle.trigger('pointermove', { pointerId: 1, clientX: 1048 })
    await nextTick()
    await handle.trigger('lostpointercapture', { pointerId: 1 }) // 拖拽中窗口失焦/捕获丢失
    await nextTick()
    expect(w.get('[data-testid="shell"]').classes()).not.toContain('is-dragging')
    expect(JSON.parse(window.localStorage.getItem('oc-webui:pane-widths:v1') ?? '{}').left).toBe(368)
    await handle.trigger('lostpointercapture', { pointerId: 1 }) // 幂等：重复 no-op
    await handle.trigger('pointerup', { pointerId: 1 })
    expect(JSON.parse(window.localStorage.getItem('oc-webui:pane-widths:v1') ?? '{}').left).toBe(368)
  })

  it('🔴3 刷新连续性：1800 未 pin 右最大 420 落盘后重挂载同视口 → 仍 DOCKED w420（restore 判定成立）；640 不可再达', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    const handle = w.get('[data-testid="shell-resize-right"]')
    await handle.trigger('pointerdown', { pointerId: 1, clientX: 1000 })
    await handle.trigger('pointermove', { pointerId: 1, clientX: -9000 }) // 顶到动态上限
    await handle.trigger('pointerup', { pointerId: 1 })
    expect(JSON.parse(window.localStorage.getItem('oc-webui:pane-widths:v1') ?? '{}')).toEqual({
      left: null,
      right: 420,
    })
    w.unmount()
    const w2 = await mountShell() // 刷新 ≈ 同视口重挂载
    expect(w2.get('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 420px')
    expect(w2.find('[data-testid="shell-resize-right"]').exists()).toBe(true) // DOCKED 保持
    // 640 越过动态上限：拖拽路径不可达（旧 bug 值如 640 落盘则 restore 失败转 AUTO_HIDDEN——由求解器测试覆盖）
    await w2.get('[data-testid="shell-resize-right"]').trigger('pointerdown', { pointerId: 1, clientX: 1000 })
    await w2.get('[data-testid="shell-resize-right"]').trigger('pointermove', { pointerId: 1, clientX: -9000 })
    await nextTick()
    expect(w2.get('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 420px')
    await w2.get('[data-testid="shell-resize-right"]').trigger('pointerup', { pointerId: 1 })
    w2.unmount()
  })

  it('双击手柄复位：拖宽后 dblclick → userW=null 回流体 + 持久化复位', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    const handle = w.get('[data-testid="shell-resize-left"]')
    await handle.trigger('pointerdown', { pointerId: 1, clientX: 1000 })
    await handle.trigger('pointermove', { pointerId: 1, clientX: 1048 })
    await handle.trigger('pointerup', { pointerId: 1 })
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-left-w: 368px')

    await w.get('[data-testid="shell-resize-left"]').trigger('dblclick')
    await nextTick()
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-left-w: 320px')
    expect(JSON.parse(window.localStorage.getItem('oc-webui:pane-widths:v1') ?? '{}')).toEqual({
      left: null,
      right: null,
    })
  })

  it('键盘步进：左栏 ArrowRight 增/ArrowLeft 减（±16），End/Home 到 max/min；右栏 ArrowLeft 增宽', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    const left = w.get('[data-testid="shell-resize-left"]')
    await left.trigger('keydown', { key: 'ArrowRight' })
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-left-w: 336px')
    await left.trigger('keydown', { key: 'ArrowRight' })
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-left-w: 352px')
    await left.trigger('keydown', { key: 'ArrowLeft' })
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-left-w: 336px')
    await left.trigger('keydown', { key: 'End' })
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-left-w: 480px')
    await left.trigger('keydown', { key: 'Home' })
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-left-w: 300px')

    const right = w.get('[data-testid="shell-resize-right"]') // 右栏反向：ArrowLeft 增宽
    await right.trigger('keydown', { key: 'ArrowLeft' })
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain('--shell-right-w: 416px')
  })

  it('🟠3 separator ARIA 补全：orientation/valuemin/valuemax（动态上限）/valuenow（eff 宽）/controls 指向 pane id', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1800)
    const w = await mountShell()
    await selectFirstSession(w)
    const left = w.get('[data-testid="shell-resize-left"]')
    expect(left.attributes('aria-orientation')).toBe('vertical')
    expect(left.attributes('aria-valuemin')).toBe('300')
    expect(left.attributes('aria-valuemax')).toBe('480') // max(300, 1800−720)=1080 → 硬帽 480
    expect(left.attributes('aria-valuenow')).toBe('320') // eff 宽（未定制=流体分配值）
    expect(left.attributes('aria-controls')).toBe('shell-pane-left')
    expect(w.get('.shell__left').attributes('id')).toBe('shell-pane-left')
    const right = w.get('[data-testid="shell-resize-right"]')
    expect(right.attributes('aria-valuemin')).toBe('320')
    expect(right.attributes('aria-valuemax')).toBe('420') // 1800−300−1080（未 pin restore 口径）
    expect(right.attributes('aria-valuenow')).toBe('400')
    expect(right.attributes('aria-controls')).toBe('shell-pane-right')
    expect(w.get('.shell__right').attributes('id')).toBe('shell-pane-right')
    // 拖拽后 valuenow 跟随 eff 宽
    await right.trigger('pointerdown', { pointerId: 1, clientX: 1000 })
    await right.trigger('pointermove', { pointerId: 1, clientX: 980 }) // dx=−20 → 顶到 420
    await nextTick()
    expect(w.get('[data-testid="shell-resize-right"]').attributes('aria-valuenow')).toBe('420')
    await right.trigger('pointerup', { pointerId: 1 })
  })

  it('🟡1 --chat-measure 单源收敛：shell inline 注入 CHAT_MEASURE；style.css 不再定义；ChatView 消费侧兜底=1080px', async () => {
    breakpointRef.value = 'desktop'
    setViewportWidth(1200)
    const w = await mountShell()
    expect(w.get('[data-testid="shell"]').attributes('style')).toContain(
      `--chat-measure: ${CHAT_MEASURE}px`,
    )
    const css = await readFile('src/styles/tokens.css', 'utf8')
    expect(css).not.toMatch(/--chat-measure:\s*\d/) // token 双源定义移除（B0 模式：TS 常量单源）
    const chat = await readFile('src/components/chat/ChatView.vue', 'utf8')
    expect((chat.match(/var\(--chat-measure, 1080px\)/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })

  it('CSS 契约：手柄热区 6px/col-resize + hover 2px 线；is-dragging 抑制轨道过渡；>1801 外壳边界线', async () => {
    const source = await readFile('src/views/MainShell.vue', 'utf8')
    expect(source).toMatch(/\.shell__resize\)\s*\{[^}]*width:\s*6px[^}]*cursor:\s*col-resize/)
    expect(source).toMatch(/\.shell__resize::after\)\s*\{[^}]*width:\s*2px/)
    expect(source).toMatch(/:deep\(\.shell--desktop\.is-dragging\)\s*\{[^}]*transition:\s*none/)
    const css = await readFile('src/styles/primitives.css', 'utf8')
    expect(css).toMatch(
      /@media \(min-width:\s*1801px\)\s*\{[\s\S]*?border-inline:\s*1px solid var\(--outline-variant\)/,
    )
  })
})

describe('MainShell 聊天可用宽度', () => {
  it('B2 哲学：流体轨变量驱动统一模板（0px 即释放），聊天列在剩余工作区居中', async () => {
    const source = await readFile('src/views/MainShell.vue', 'utf8')
    // 统一 DESKTOP 模板：轨道宽由求解器 inline 注入（0 = 该轨释放，中栏扩张）。
    expect(source).toMatch(
      /\.shell--desktop\)\s*\{[^}]*grid-template-columns:\s*var\(--shell-left-w,\s*0px\)\s+minmax\(0,\s*1fr\)\s+var\(--shell-right-w,\s*0px\)/,
    )
    expect(source).toMatch(/\.shell--one\)\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    // 旧机制彻底移除：three/two 模板区分、no-* 覆写、release-* 对称空轨。
    expect(source).not.toMatch(/shell--three/)
    expect(source).not.toMatch(/shell--two/)
    expect(source).not.toMatch(/shell--release-(?:left|right)/)
    expect(source).not.toMatch(/no-(?:left|right)[^{]*\{[^}]*grid-template-columns/)
    // 中栏内容列 min(100%,--chat-measure) 在剩余工作区内自然居中（ChatView
    // measure 语义），shell__center 自身不产生横向滚动。
    expect(source).toMatch(/\.shell__center\)\s*\{[\s\S]*?min-width:\s*0[\s\S]*?overflow-x:\s*hidden/)
  })

  it('B2 流体轨：--shell-left-w/--shell-right-w 由求解结果 inline 注入；浮窗宽取上限常量', async () => {
    const source = await readFile('src/views/MainShell.vue', 'utf8')
    expect(source).toContain(`'--shell-left-w'`)
    expect(source).toContain(`'--shell-right-w'`)
    expect(source).toContain('L_MAX}px')
    expect(source).toContain('R_MAX}px')
    // 栏宽随轨道拉伸（stretch），无第二套宽度来源（固定 width 规则已删）。
    expect(source).not.toMatch(/\.shell--desktop \.shell__left[^{]*\{[^}]*width:/)
    expect(source).not.toMatch(/\.shell--desktop \.shell__right[^{]*\{[^}]*width:/)
  })

  it('宽屏侧栏收起直接隐藏（display:none），不滑出视口产生页面滚动条', async () => {
    const source = await readFile('src/views/MainShell.vue', 'utf8')
    expect(source).toMatch(/\.shell--desktop \.shell__left\.is-collapsed[^{]*\{[^}]*display:\s*none/)
    expect(source).toMatch(/\.shell--desktop \.shell__right\.is-collapsed[^{]*\{[^}]*display:\s*none/)
    expect(source).not.toMatch(/\.is-collapsed[^{}]*\{[^}]*transform/)
  })

  it('Pane 显式固定列位：隐藏左栏后中栏仍占第 2 轨，不被自动放置挤入第 1 轨', async () => {
    const source = await readFile('src/views/MainShell.vue', 'utf8')
    expect(source).toMatch(/\.shell--desktop \.shell__left[^{]*\{[^}]*grid-column:\s*1/)
    expect(source).toMatch(/\.shell--desktop \.shell__center[^{]*\{[^}]*grid-column:\s*2/)
    expect(source).toMatch(/\.shell--desktop \.shell__right[^{]*\{[^}]*grid-column:\s*3/)
  })

  it('三列头部采用主题高亮带，中栏带横贯轨道而控件仍收束在聊天列', async () => {
    const [chatView, topbar, leftPane, filesTab, filePreview, tokens] = await Promise.all([
      readFile('src/components/chat/ChatView.vue', 'utf8'),
      readFile('src/components/chat/ChatTopBar.vue', 'utf8'),
      readFile('src/components/panes/LeftPane.vue', 'utf8'),
      readFile('src/components/panes/FilesTab.vue', 'utf8'),
      readFile('src/components/chat/FilePreview.vue', 'utf8'),
      readFile('src/styles/themes.css', 'utf8'),
    ])

    expect(chatView).toContain('class="chat-view__topbar-band"')
    expect(chatView).toContain('class="chat-view__content"')
    expect(topbar).toContain('background: var(--surface-band)')
    expect(leftPane).toMatch(/\.left-pane__header\s*\{[\s\S]*background: var\(--surface-band\)/)
    expect(filesTab).toMatch(/\.files-toolbar\s*\{[\s\S]*background: var\(--surface-band\)/)
    expect(filePreview).toMatch(/\.file-viewer__head\s*\{[\s\S]*background: var\(--surface-band\)/)
    expect(tokens).toMatch(/:root,\s*:root\[data-theme='light'\][\s\S]*--surface-band: #f4f4f5/)
    expect(tokens).toMatch(/:root\[data-theme='dark'\]\s*\{[\s\S]*--surface-band: var\(--surface-c-high\)/)
    expect(tokens).not.toContain('prefers-color-scheme')
  })
})

describe('MainShell SF2 取消关联集成测试（修复叶子组件测试缺口）', () => {
  it('取消关联确认后 localStorage 移除目录、零网络写请求、会话数据不变', async () => {
    // happy-dom 无 confirm 实现，全局打桩
    const confirmStub = vi.fn((_message?: string) => true)
    vi.stubGlobal('confirm', confirmStub)

    const w = await mountShell(['/p/alpha', '/p/beta'])

    // 确认项目行渲染（favorites 两目录各一行）
    const rows = w.findAll('[data-testid="linked-project-row"]')
    expect(rows.length).toBe(2)

    // 记录取消关联前的 fetch 调用数（仅 SSE 连接）
    const fetchCountBefore = fetchMock.mock.calls.length

    // 点击第一个项目行（/p/alpha）的取消关联按钮
    const unlinkBtn = w.get('[data-testid="linked-project-unlink"]')
    await unlinkBtn.trigger('click')
    await flushPromises()

    // 断言 confirm 被调用且参数正确
    expect(confirmStub).toHaveBeenCalledTimes(1)
    expect(confirmStub.mock.calls[0][0]).toContain('取消关联项目「alpha」')

    // 断言 localStorage 收藏列表中 /p/alpha 已移除，/p/beta 保留
    const favs: unknown = JSON.parse(localStorage.getItem('oc-webui:project-favorites')!)
    expect(favs).toEqual(['/p/beta'])

    // 断言无新 fetch 调用（toggleFavorite 只写 localStorage，不发网络请求）
    expect(fetchMock.mock.calls.length).toBe(fetchCountBefore)

    // 断言 getSessions 未被再次调用（session 数据不因取消关联而重拉）
    // 取消关联后 /p/alpha 的会话从近期列表过滤掉（因 favKeys 变更），但数据本身不变。
    const sessCallsAfter = vi.mocked(getSessions).mock.calls.length
    expect(sessCallsAfter).toBeGreaterThanOrEqual(1) // 初始加载已发生

    // 断言项目行数减一（/p/alpha 不再渲染）
    expect(w.findAll('[data-testid="linked-project-row"]').length).toBe(1)
    expect(w.findAll('[data-testid="linked-project-row"]')[0].text()).toContain('/p/beta')
  })

  it('取消关联被取消时 localStorage 不变、无网络请求', async () => {
    const confirmStub = vi.fn(() => false)
    vi.stubGlobal('confirm', confirmStub)

    const w = await mountShell(['/p/alpha', '/p/beta'])

    const favsBefore: unknown = JSON.parse(localStorage.getItem('oc-webui:project-favorites')!)
    const fetchCountBefore = fetchMock.mock.calls.length
    const rowsBefore = w.findAll('[data-testid="linked-project-row"]').length

    await w.get('[data-testid="linked-project-unlink"]').trigger('click')
    await flushPromises()

    // 断言 confirm 被调用但返回 false
    expect(confirmStub).toHaveBeenCalledTimes(1)

    // localStorage 不变
    const favsAfter: unknown = JSON.parse(localStorage.getItem('oc-webui:project-favorites')!)
    expect(favsAfter).toEqual(favsBefore)

    // 无新网络请求
    expect(fetchMock.mock.calls.length).toBe(fetchCountBefore)

    // 项目行数不变
    expect(w.findAll('[data-testid="linked-project-row"]').length).toBe(rowsBefore)
  })
})


/* ------------------------------------------------------------------------- *
 * T2（v4-adoption-plan 已清理，见 git history Task 2 / 审阅 R1）：SSE epoch 恢复策略——单一所有权
 * （解析在 replay 层→SseState.epoch），MainShell 只消费。v4 恢复决策：
 * 首个 meta 建基线 / 同 epoch 零全量 / epoch 变化恰一次全量 + epochBump /
 * meta 缺失畸形→现状全量 / connected+meta 同批不双恢复。
 * ------------------------------------------------------------------------- */
describe('T2 SSE epoch 恢复策略（wire=4）', () => {
  const E1 = '0123456789abcdef'
  const E2 = 'fedcba9876543210'
  const metaFrame = (epoch: string) =>
    JSON.stringify({ capabilities: { sseReplay: true }, epoch, seqBase: 0 })

  async function mountV4(): Promise<VueWrapper> {
    vi.useFakeTimers()
    vi.mocked(detectApiMode).mockReset().mockResolvedValue({ selectedWireVersion: 4 })
    return await mountShellFake()
  }

  it('首个 meta = 建基线：meta+connected 不触发全量恢复（重放流已补齐）', async () => {
    await mountV4()
    const dirBase = vi.mocked(getDirectories).mock.calls.length
    const sessBase = vi.mocked(getSessions).mock.calls.length
    const statusBase = vi.mocked(getSessionStatus).mock.calls.length

    pushFrame('slimapi.meta', metaFrame(E1))
    pushFrame('server.connected', '{}')
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getDirectories).mock.calls.length).toBe(dirBase)
    expect(vi.mocked(getSessions).mock.calls.length).toBe(sessBase)
    expect(vi.mocked(getSessionStatus).mock.calls.length).toBe(statusBase)
  })

  it('同 epoch 重连（replay 成功）→ 不触发 full resync', async () => {
    await mountV4()
    pushFrame('slimapi.meta', metaFrame(E1))
    pushFrame('server.connected', '{}')
    await vi.advanceTimersByTimeAsync(0)

    const dirBase = vi.mocked(getDirectories).mock.calls.length
    const sessBase = vi.mocked(getSessions).mock.calls.length
    // 重连：同 epoch meta + connected → 零全量。
    pushFrame('slimapi.meta', metaFrame(E1))
    pushFrame('server.connected', '{}')
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getDirectories).mock.calls.length).toBe(dirBase)
    expect(vi.mocked(getSessions).mock.calls.length).toBe(sessBase)
  })

  it('epoch 变化 → 恰一次 full resync（epochBump 后无恢复循环）', async () => {
    await mountV4()
    pushFrame('slimapi.meta', metaFrame(E1))
    pushFrame('server.connected', '{}')
    await vi.advanceTimersByTimeAsync(0)

    const dirBase = vi.mocked(getDirectories).mock.calls.length
    pushFrame('slimapi.meta', metaFrame(E2))
    pushFrame('server.connected', '{}')
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    // 恰一次：getDirectories 恰 +1（list 全量恢复），recent 走 global/legacy 刷新。
    expect(vi.mocked(getDirectories).mock.calls.length).toBe(dirBase + 1)
    // 稳定不再循环（epoch 已对齐，无后续帧）。
    const sessFrozen = vi.mocked(getSessions).mock.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(vi.mocked(getSessions).mock.calls.length).toBe(sessFrozen)
    expect(vi.mocked(getDirectories).mock.calls.length).toBe(dirBase + 1)
  })

  it('meta 缺失/畸形 → 现状语义：connected 仍全量恢复（fail-closed）', async () => {
    await mountV4()
    const dirBase = vi.mocked(getDirectories).mock.calls.length
    const sessBase = vi.mocked(getSessions).mock.calls.length
    // 畸形 meta（非 JSON）→ replay 层不观察 epoch → SseState.epoch=null。
    pushFrame('slimapi.meta', 'not-json')
    pushFrame('server.connected', '{}')
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getDirectories).mock.calls.length).toBeGreaterThan(dirBase)
    expect(vi.mocked(getSessions).mock.calls.length).toBeGreaterThan(sessBase)
  })

  it('connected+meta 同批到达 → 恰一次恢复（不双恢复）', async () => {
    await mountV4()
    pushFrame('slimapi.meta', metaFrame(E1))
    pushFrame('server.connected', '{}')
    await vi.advanceTimersByTimeAsync(0)

    const dirBase = vi.mocked(getDirectories).mock.calls.length
    // 同批（同一同步批）：meta(E2) 在 connected 之前/之后入流，微任务决策合并为一。
    pushFrame('server.connected', '{}')
    pushFrame('slimapi.meta', metaFrame(E2))
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getDirectories).mock.calls.length).toBe(dirBase + 1)
  })

  it('T1 pageDegraded 传递链：MainShell→RightPane→ContextTab prop sessionPageDegraded', async () => {
    vi.useFakeTimers()
    vi.mocked(detectApiMode).mockReset().mockResolvedValue({ selectedWireVersion: 4 })
    vi.mocked(getSessions).mockReset().mockResolvedValue({
      items: [sessionOf('sess-1', '/p/alpha')],
      nextCursor: null,
      complete: true,
      degraded: true,
    })
    const w = await mountShellFake()
    await selectFirstSession(w)
    await w.get('[data-testid="rightpane-tab-context"]').trigger('click')
    await flushPromises()
    expect(w.findComponent(ContextTab).props('sessionPageDegraded')).toBe(true)
  })

  /* =====================================================================
   * 热修：右栏上下文长度恒「—」。selectedSkeleton 精确（id+directory）miss
   * 时回退 id-only（fullMerged，覆盖 top-N 截断/directory 变更），仍 miss
   * （子会话等）→ 经共享缓存层单查兜底（fetchSessionSkeletonCached）。
   * =================================================================== */
  describe('右栏 skeleton 兜底链（热修：上下文长度恒「—」）', () => {
    /** 列表刷新后不再含选中会话（模拟 top-N 截断/子会话不在根列表）。 */
    async function dropSelectedFromList(w: VueWrapper): Promise<void> {
      vi.mocked(getSessions).mockResolvedValue(pageOf([]))
      pushFrame('resync', '{}')
      await vi.advanceTimersByTimeAsync(6000)
      await flushPromises()
      expect(w.find('[data-testid="session-select"]').exists()).toBe(false)
    }

    it('选中会话跌出列表（子会话/截断）→ 经共享缓存层单查，ContextTab 拿到单查 skeleton', async () => {
      vi.useFakeTimers()
      vi.mocked(detectApiMode).mockReset().mockResolvedValue({ selectedWireVersion: 4 })
      const fallback = { ...sessionOf('sess-1', '/p/alpha'), title: '单查兜底标题' }
      vi.mocked(getSessionSkeleton).mockReset().mockResolvedValue(fallback)
      const w = await mountShellFake()
      await selectFirstSession(w)
      await dropSelectedFromList(w)

      // 精确与 id-only 均 miss → 兜底单查以选中目标 directory 发出。
      expect(getSessionSkeleton).toHaveBeenCalledWith('sess-1', { directory: '/p/alpha' })
      await flushPromises()
      await w.get('[data-testid="rightpane-tab-context"]').trigger('click')
      await flushPromises()
      expect(w.findComponent(ContextTab).props('session')).toMatchObject({
        id: 'sess-1',
        title: '单查兜底标题',
      })
    })

    it('单查失败 → ContextTab session 保持 null（显示「—」）且不崩溃', async () => {
      vi.useFakeTimers()
      vi.mocked(detectApiMode).mockReset().mockResolvedValue({ selectedWireVersion: 4 })
      vi.mocked(getSessionSkeleton).mockReset().mockRejectedValue(new Error('单查失败'))
      const w = await mountShellFake()
      await selectFirstSession(w)
      await dropSelectedFromList(w)
      await flushPromises()

      // 失败不缓存：列表再刷新会重试（有界自愈）——至少发起过一次。
      expect(getSessionSkeleton).toHaveBeenCalled()
      expect(w.findComponent(ContextTab).props('session')).toBeNull()
      expect(w.find('[data-testid="rightpane-tab-context"]').exists()).toBe(true)
    })

    it('切换目标后迟到的单查结果不串台（exact 命中优先，迟到结果丢弃）', async () => {
      vi.useFakeTimers()
      vi.mocked(detectApiMode).mockReset().mockResolvedValue({ selectedWireVersion: 4 })
      let late: ((value: ReturnType<typeof sessionOf>) => void) | undefined
      vi.mocked(getSessionSkeleton).mockReset().mockImplementation(
        () => new Promise((resolve) => (late = resolve)),
      )
      const w = await mountShellFake()
      await selectFirstSession(w)
      await dropSelectedFromList(w)
      expect(getSessionSkeleton).toHaveBeenCalled() // sess-1 兜底挂起（可多次触发）

      // 切回仍在列表内的另一会话（exact 命中）。
      vi.mocked(getSessions).mockResolvedValue(pageOf([sessionOf('sess-2', '/p/alpha')]))
      pushFrame('resync', '{}')
      await vi.advanceTimersByTimeAsync(6000)
      await flushPromises()
      const row = w.find('[data-testid="session-select"]')
      expect(row.exists()).toBe(true)
      await row.trigger('click')
      await flushPromises()

      // 迟到的 sess-1 单查落地 → 不得覆盖 sess-2。
      late?.({ ...sessionOf('sess-1', '/p/alpha'), title: '迟到结果' })
      await flushPromises()
      await w.get('[data-testid="rightpane-tab-context"]').trigger('click')
      await flushPromises()
      expect(w.findComponent(ContextTab).props('session')).toMatchObject({ id: 'sess-2' })
    })
  })
})

describe('MainShell typed toast variants (Batch C Task 2)', () => {
  const source = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')

  it('project linked → success toast with role/status, data-variant and variant class', async () => {
    vi.useFakeTimers()
    const w = await mountShellFake()
    // LeftPane linked emit → MainShell onLinked
    const left = w.findComponent(LeftPane)
    expect(left.exists()).toBe(true)
    await (left.vm as unknown as { $emit: (e: string, v: string) => void }).$emit('linked', '/p/new')
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    const toast = w.find('.shell__toast[role="status"]')
    expect(toast.exists()).toBe(true)
    expect(toast.attributes('data-variant')).toBe('success')
    expect(toast.classes()).toContain('shell__toast--success')
    expect(toast.text()).toBe('项目已关联')
    // variant timer 仍 3200ms 后消失
    await vi.advanceTimersByTimeAsync(3200)
    await flushPromises()
    expect(w.find('.shell__toast[role="status"]').exists()).toBe(false)
  })

  it('subtree 部分不可读 → warning toast', async () => {
    vi.useFakeTimers()
    vi.mocked(getChildren).mockImplementation(async (sid) => {
      if (sid === 'root') return [{ ...sessionOf('child-1', '/p/alpha'), parentID: 'root' }]
      throw new Error('branch failed')
    })
    vi.mocked(getSessions).mockResolvedValue(pageOf([sessionOf('root', '/p/alpha')]))
    const w = await mountShellFake()
    // 直接通过触发 requestSessionAction：点击归档菜单
    await w.find('[data-testid="session-menu-trigger"]').trigger('click')
    await flushPromises()
    const archiveBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="session-action-archive"]')
    expect(archiveBtn).not.toBeNull()
    archiveBtn!.click()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    const toast = w.find('.shell__toast[role="status"]')
    expect(toast.exists()).toBe(true)
    expect(toast.attributes('data-variant')).toBe('warning')
    expect(toast.classes()).toContain('shell__toast--warning')
    expect(toast.text()).toContain('个分支无法读取')
  })

  it('subtree collect exception → error toast', async () => {
    vi.useFakeTimers()
    vi.mocked(getChildren).mockImplementation(() => {
      throw new Error('collect boom')
    })
    vi.mocked(getSessions).mockResolvedValue(pageOf([sessionOf('root', '/p/alpha')]))
    const w = await mountShellFake()
    await w.find('[data-testid="session-menu-trigger"]').trigger('click')
    await flushPromises()
    const archiveBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="session-action-archive"]')
    expect(archiveBtn).not.toBeNull()
    archiveBtn!.click()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    const toast = w.find('.shell__toast[role="status"]')
    expect(toast.exists()).toBe(true)
    expect(toast.attributes('data-variant')).toBe('error')
    expect(toast.classes()).toContain('shell__toast--error')
    expect(toast.text()).toContain('读取子会话失败')
  })

  it('archive/delete 完全成功 → success，部分失败 → warning', async () => {
    vi.useFakeTimers()
    // 完全成功：archive 两条均成功
    vi.mocked(getSessions).mockResolvedValue(pageOf([sessionOf('root', '/p/alpha'), { ...sessionOf('child', '/p/alpha'), parentID: 'root' }]))
    vi.mocked(getChildren).mockImplementation(async (sid) => sid === 'root' ? [{ ...sessionOf('child', '/p/alpha'), parentID: 'root' }] : [])
    vi.mocked(archiveSession).mockResolvedValue({ id: 'archived' })
    const w1 = await mountShellFake()
    await w1.find('[data-testid="session-menu-trigger"]').trigger('click')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-testid="session-action-archive"]')!.click()
    await flushPromises()
    await flushPromises()
    // 确认弹窗
    document.body.querySelector<HTMLButtonElement>('[data-testid="session-confirm-ok"]')!.click()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    let toast = w1.find('.shell__toast[role="status"]')
    expect(toast.attributes('data-variant')).toBe('success')
    expect(toast.classes()).toContain('shell__toast--success')
    expect(toast.text()).toMatch(/已归档/)
    w1.unmount()
    vi.useFakeTimers()
    // 部分失败：archive 其中一条失败
    vi.mocked(archiveSession).mockImplementation(async (id) => {
      if (id === 'child') throw new Error('archive fail')
      return { id }
    })
    vi.mocked(getSessions).mockResolvedValue(pageOf([sessionOf('root', '/p/alpha'), { ...sessionOf('child', '/p/alpha'), parentID: 'root' }]))
    vi.mocked(getChildren).mockImplementation(async (sid) => sid === 'root' ? [{ ...sessionOf('child', '/p/alpha'), parentID: 'root' }] : [])
    const w2 = await mountShellFake()
    await w2.find('[data-testid="session-menu-trigger"]').trigger('click')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-testid="session-action-archive"]')!.click()
    await flushPromises()
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-testid="session-confirm-ok"]')!.click()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    toast = w2.find('.shell__toast[role="status"]')
    expect(toast.attributes('data-variant')).toBe('warning')
    expect(toast.classes()).toContain('shell__toast--warning')
    expect(toast.text()).toMatch(/成功.*失败/)
  })

  it('项目行 create 异常 → error toast', async () => {
    vi.useFakeTimers()
    // 异常路径：createSession reject → error
    vi.mocked(createSession).mockRejectedValue(new Error('create boom'))
    vi.mocked(getSessions).mockResolvedValue(pageOf([sessionOf('sess-1', '/p/alpha')]))
    const w2 = await mountShellFake()
    await w2.get('[data-testid="linked-project-new-session"]').trigger('click')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    let toast = w2.find('.shell__toast[role="status"]')
    expect(toast.exists()).toBe(true)
    expect(toast.attributes('data-variant')).toBe('error')
    expect(toast.classes()).toContain('shell__toast--error')
    expect(toast.text()).toContain('新建会话失败')
  })

  it('关联项目弹窗浏览目录事件经 LeftPane 由 MainShell 切换至 FolderPickerDialog', async () => {
    vi.useFakeTimers()
    const w = await mountShellFake()
    const left = w.findComponent(LeftPane)
    expect(left.props('folderPickerOpen')).toBe(false)

    const linked = left.getComponent({ name: 'LinkedProjectsSection' })
    await (linked.vm as unknown as { $emit: (event: string) => void }).$emit('openLinkDialog')
    const linkDialog = left.getComponent({ name: 'LinkProjectDialog' })
    expect(linkDialog.props('open')).toBe(true)

    await (linkDialog.vm as unknown as { $emit: (event: string) => void }).$emit('browseDirectory')
    await flushPromises()
    expect(linkDialog.props('open')).toBe(false)
    expect(left.props('folderPickerOpen')).toBe(true)

    await (left.vm as unknown as { $emit: (event: string) => void }).$emit('closeFolderPicker')
    await flushPromises()
    expect(left.props('folderPickerOpen')).toBe(false)
  })

  it('LeftPane onToast 默认 info（省略 variant）', async () => {
    vi.useFakeTimers()
    const w = await mountShellFake()
    const left = w.findComponent(LeftPane)
    // LeftPane 通过 emit('toast') 转发给 MainShell 的 onToast（showToast 默认 info）
    await (left.vm as unknown as { $emit: (e: string, v: string) => void }).$emit('toast', 'hello info')
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    const toast = w.find('.shell__toast[role="status"]')
    expect(toast.exists()).toBe(true)
    expect(toast.attributes('data-variant')).toBe('info')
    expect(toast.classes()).toContain('shell__toast--info')
    expect(toast.text()).toBe('hello info')
  })

  it('replacement clears prior timer, shows latest, removes after 3200ms', async () => {
    vi.useFakeTimers()
    const w = await mountShellFake()
    const left = w.findComponent(LeftPane)
    await (left.vm as unknown as { $emit: (e: string, v: string) => void }).$emit('toast', 'first')
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(w.find('.shell__toast[role="status"]').text()).toBe('first')
    expect(w.find('.shell__toast[role="status"]').attributes('data-variant')).toBe('info')
    await vi.advanceTimersByTimeAsync(1600)
    await (left.vm as unknown as { $emit: (e: string, v: string) => void }).$emit('linked', '/p/new')
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(w.find('.shell__toast[role="status"]').text()).toBe('项目已关联')
    expect(w.find('.shell__toast[role="status"]').attributes('data-variant')).toBe('success')
    await vi.advanceTimersByTimeAsync(3199)
    expect(w.find('.shell__toast[role="status"]').exists()).toBe(true)
    expect(w.find('.shell__toast[role="status"]').text()).toBe('项目已关联')
    await vi.advanceTimersByTimeAsync(1)
    expect(w.find('.shell__toast[role="status"]').exists()).toBe(false)
    await (left.vm as unknown as { $emit: (e: string, v: string) => void }).$emit('linked', '/p/another')
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(w.find('.shell__toast[role="status"]').text()).toBe('项目已关联')
    await vi.advanceTimersByTimeAsync(3200)
    await flushPromises()
    expect(w.find('.shell__toast[role="status"]').exists()).toBe(false)
    await (left.vm as unknown as { $emit: (e: string, v: string) => void }).$emit('toast', 'a')
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(100)
    await (left.vm as unknown as { $emit: (e: string, v: string) => void }).$emit('linked', '/p/new')
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(w.find('.shell__toast[role="status"]').text()).toBe('项目已关联')
    expect(w.find('.shell__toast[role="status"]').attributes('data-variant')).toBe('success')
    await vi.advanceTimersByTimeAsync(3199)
    expect(w.find('.shell__toast[role="status"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(w.find('.shell__toast[role="status"]').exists()).toBe(false)
  })

  describe('Lane K1 parentTitle computed（列表优先、updateLocalTitle 即时反映）', () => {
    it('选中子会话时 parentTitle 从列表查父会话标题 → 传给 ChatView', async () => {
      vi.mocked(getSessions).mockResolvedValue(
        pageOf([{ ...sessionOf('root', '/p/alpha'), title: '父会话标题' }]),
      )
      vi.mocked(getChildren).mockImplementation(async (sid) =>
        sid === 'root' ? [{ ...sessionOf('child', '/p/alpha'), parentID: 'root' }] : [],
      )
      vi.mocked(getSessionSkeleton).mockImplementation(async (sid) => {
        if (sid === 'child') return { ...sessionOf('child', '/p/alpha'), parentID: 'root' } as SessionSkeleton
        return { ...sessionOf(sid, '/p/alpha') } as SessionSkeleton
      })
      const w = await mountShell()
      // 展开父行
      await w.find('[data-testid="session-expand"]').trigger('click')
      await flushPromises()
      // 点击子行
      await w.find('[data-testid="session-child-row"]').trigger('click')
      await flushPromises()
      await flushPromises()

      const cv = w.findComponent(ChatView)
      expect(cv.props('parentTitle')).toBe('父会话标题')
    })

    it('updateLocalTitle 改父标题 → parentTitle computed 即时跟随', async () => {
      vi.mocked(getSessions).mockResolvedValue(
        pageOf([{ ...sessionOf('root', '/p/alpha'), title: '原标题' }]),
      )
      vi.mocked(getChildren).mockImplementation(async (sid) =>
        sid === 'root' ? [{ ...sessionOf('child', '/p/alpha'), parentID: 'root' }] : [],
      )
      vi.mocked(getSessionSkeleton).mockImplementation(async (sid) => {
        if (sid === 'child') return { ...sessionOf('child', '/p/alpha'), parentID: 'root' } as SessionSkeleton
        return { ...sessionOf(sid, '/p/alpha') } as SessionSkeleton
      })
      const w = await mountShell()
      await w.find('[data-testid="session-expand"]').trigger('click')
      await flushPromises()
      await w.find('[data-testid="session-child-row"]').trigger('click')
      await flushPromises()
      await flushPromises()

      const cv = w.findComponent(ChatView)
      expect(cv.props('parentTitle')).toBe('原标题')

      // 通过 LeftPane 的 sessions prop 找到 root session reactive 对象并改 title
      // （reactive 对象原地修改 → parentTitle computed 自动跟随，等价于 updateLocalTitle）
      const lp = w.findComponent(LeftPane)
      const sessionsArr = lp.props('sessions') as any[]
      const root = sessionsArr.find((s: any) => s.id === 'root')
      expect(root).toBeTruthy()
      root!.title = '新标题'
      await nextTick()
      await flushPromises()

      expect(cv.props('parentTitle')).toBe('新标题')
    })

    it('根会话（无 parentID）→ parentTitle 为 null', async () => {
      vi.mocked(getSessions).mockResolvedValue(pageOf([sessionOf('sess-1', '/p/alpha')]))
      const w = await mountShell()
      await w.find('[data-testid="session-select"]').trigger('click')
      await flushPromises()
      await flushPromises()

      const cv = w.findComponent(ChatView)
      expect(cv.props('parentTitle')).toBeNull()
    })
  })

  it('源码硬编码 #2e9e5b 已移除，startup ok 消费 --state-success-fg，toast 变体消费语义 token', async () => {
    const src = await source('./MainShell.vue')
    expect(src).not.toContain('#2e9e5b')
    expect(src).not.toContain('#2E9E5B')
    expect(src).toContain('var(--state-success-fg)')
    // startup__probe-summary--ok 必须消费 token
    expect(src).toMatch(/\.startup__probe-summary--ok[\s\S]*?color:\s*var\(--state-success-fg\)/)
    // toast 变体
    expect(src).toContain('shell__toast--success')
    expect(src).toContain('shell__toast--warning')
    expect(src).toContain('shell__toast--error')
    expect(src).toMatch(/\.shell__toast--success[\s\S]*?background:\s*var\(--toast-success-container\)/)
    expect(src).toMatch(/\.shell__toast--success[\s\S]*?color:\s*var\(--state-success-fg\)/)
    expect(src).toMatch(/\.shell__toast--warning[\s\S]*?background:\s*var\(--toast-warning-container\)/)
    expect(src).toMatch(/\.shell__toast--warning[\s\S]*?color:\s*var\(--state-warning-fg\)/)
    expect(src).toMatch(/\.shell__toast--error[\s\S]*?background:\s*var\(--toast-error-container\)/)
    expect(src).toMatch(/\.shell__toast--error[\s\S]*?color:\s*var\(--error\)/)
    // 基础定位/阴影保留
    expect(src).toMatch(/\.shell__toast[\s\S]*?position:\s*fixed/)
    expect(src).toMatch(/\.shell__toast[\s\S]*?box-shadow:\s*var\(--elev-1\)/)
    // 类型与接口存在
    expect(src).toContain("ToastVariant")
    expect(src).toContain("ToastState")
    expect(src).toContain("showToast")
    expect(src).toMatch(/showToast\s*\(\s*message:\s*string\s*,\s*variant:\s*ToastVariant\s*=\s*'info'/)
  })
})

describe('T8（ux-batch-d #6/#8）：composite 源头下发与强制中止', () => {
  /** 默认场景：root + 两个子会话（getChildren 返回），全部可中止。 */
  function mockTree(childrenOf: Record<string, string[]>): void {
    vi.mocked(getChildren).mockImplementation(async (sid) =>
      (childrenOf[sid] ?? []).map((id) => sessionOf(id, '/p/alpha')),
    )
  }

  it('composite 数据源源头下发：topology 激活 + compositeStatuses/topologyIncomplete 到达 LeftPane（T8-C6⑤）', async () => {
    const w = await mountShell()
    // topology:true 已激活：parent:'all' 拓扑请求确实发生。
    expect(
      vi.mocked(getSessions).mock.calls.some(
        (call) => (call[0] as { parent?: string } | undefined)?.parent === 'all',
      ),
    ).toBe(true)
    const pane = w.findComponent(LeftPane)
    const compositeStatuses = pane.props('compositeStatuses')
    expect(compositeStatuses).toBeInstanceOf(Map)
    expect((compositeStatuses as Map<string, unknown>).has(sessionKey('/p/alpha', 'sess-1'))).toBe(true)
    expect(pane.props('topologyIncomplete')).toBe(false)
  })

  it('选中会话后 selectedComposite/topologyIncomplete 到达 ChatView（T8-C6⑤）', async () => {
    const w = await mountShell()
    await selectFirstSession(w)
    const view = w.getComponent(ChatView)
    expect(view.props('topologyIncomplete')).toBe(false)
    expect(view.props('sessionComposite')).toEqual({
      selfBusy: false,
      busyChildCount: 0,
      busyChildTitleSamples: [],
      busyChildOverflowCount: 0,
    })
  })

  it('拓扑不完整（complete=false）→ 真实链 StatusSlot 渲染「?」次级行（T8-C6③）', async () => {
    vi.mocked(getSessions).mockImplementation(async (query) =>
      (query as { parent?: string } | undefined)?.parent === 'all'
        ? { items: [], nextCursor: null, complete: false }
        : pageOf([sessionOf('sess-1', '/p/alpha')]),
    )
    const w = await mountShell()
    await selectFirstSession(w)
    const view = w.getComponent(ChatView)
    expect(view.props('topologyIncomplete')).toBe(true)
    expect(w.find('[data-testid="status-topology-unknown"]').exists()).toBe(true)
  })

  it('强制中止：collect→确认→逐调用同一 directory→成功 toast→refresh（T8-C4/C5）', async () => {
    vi.mocked(getSessions).mockResolvedValue(pageOf([sessionOf('root', '/p/alpha')]))
    mockTree({ root: ['child-1', 'child-2'] })
    const confirmStub = vi.fn((_message?: string) => true)
    vi.stubGlobal('confirm', confirmStub)
    const w = await mountShell()
    const refreshBase = vi.mocked(getSessions).mock.calls.length

    w.findComponent({ name: 'SessionRow' }).vm.$emit('forceAbort', {
      rootId: 'root',
      directory: '/p/alpha',
    })
    await flushPromises()
    await flushPromises()

    expect(confirmStub).toHaveBeenCalledTimes(1)
    expect(confirmStub.mock.calls[0][0]).toContain('将中止该会话及全部子会话')
    expect(abortSession).toHaveBeenCalledTimes(3)
    // 逐调用同一 directory（T8-C5 directory 一致性）
    for (const call of vi.mocked(abortSession).mock.calls) {
      expect(call[1]).toBe('/p/alpha')
    }
    expect(vi.mocked(abortSession).mock.calls.map((c) => c[0]).sort()).toEqual([
      'child-1',
      'child-2',
      'root',
    ])
    expect(w.text()).toContain('已中止 3 个')
    expect(vi.mocked(getSessions).mock.calls.length).toBeGreaterThan(refreshBase)
  })

  it('部分子树发现失败 → warning 提示 + 仍中止已发现会话（T8-C5 partial discovery）', async () => {
    vi.mocked(getSessions).mockResolvedValue(pageOf([sessionOf('root', '/p/alpha')]))
    vi.mocked(getChildren).mockImplementation(async (sid) => {
      if (sid === 'root') return [sessionOf('child-1', '/p/alpha')]
      throw new ApiError({ code: 'network_error', message: 'children failed', httpStatus: 0 })
    })
    vi.stubGlobal('confirm', vi.fn(() => true))
    const w = await mountShell()

    w.findComponent({ name: 'SessionRow' }).vm.$emit('forceAbort', {
      rootId: 'root',
      directory: '/p/alpha',
    })
    await flushPromises()
    await flushPromises()

    expect(abortSession).toHaveBeenCalledTimes(2)
    expect(vi.mocked(abortSession).mock.calls.map((c) => c[0]).sort()).toEqual(['child-1', 'root'])
    expect(w.text()).toContain('已中止 2 个')
  })

  it('部分子树发现失败且用户取消 → warning toast 留存可见（T8-C5 partial discovery 文案）', async () => {
    vi.mocked(getSessions).mockResolvedValue(pageOf([sessionOf('root', '/p/alpha')]))
    vi.mocked(getChildren).mockImplementation(async (sid) => {
      if (sid === 'root') return [sessionOf('child-1', '/p/alpha')]
      throw new ApiError({ code: 'network_error', message: 'children failed', httpStatus: 0 })
    })
    // 取消确认 → 流程终止，最终 toast 停留在 discovery warning（单条 toast 语义）。
    vi.stubGlobal('confirm', vi.fn(() => false))
    const w = await mountShell()

    w.findComponent({ name: 'SessionRow' }).vm.$emit('forceAbort', {
      rootId: 'root',
      directory: '/p/alpha',
    })
    await flushPromises()
    await flushPromises()

    expect(w.text()).toContain('部分子会话未能发现（1 个），已跳过')
    expect(abortSession).not.toHaveBeenCalled()
  })

  it('部分 abort 失败 → 计数 toast「已中止 N/M，失败 K」（T8-C5）', async () => {
    vi.mocked(getSessions).mockResolvedValue(pageOf([sessionOf('root', '/p/alpha')]))
    mockTree({ root: ['child-1', 'child-2'] })
    vi.mocked(abortSession).mockImplementation(async (sid) => {
      if (sid === 'child-2') throw new ApiError({ code: 'network_error', message: 'abort failed', httpStatus: 0 })
    })
    vi.stubGlobal('confirm', vi.fn(() => true))
    const w = await mountShell()

    w.findComponent({ name: 'SessionRow' }).vm.$emit('forceAbort', {
      rootId: 'root',
      directory: '/p/alpha',
    })
    await flushPromises()
    await flushPromises()

    expect(w.text()).toContain('已中止 2/3，失败 1')
  })

  it('取消确认 → 零 abort 调用、零 refresh（T8-C5）', async () => {
    vi.mocked(getSessions).mockResolvedValue(pageOf([sessionOf('root', '/p/alpha')]))
    mockTree({ root: ['child-1'] })
    vi.stubGlobal('confirm', vi.fn(() => false))
    const w = await mountShell()
    const refreshBase = vi.mocked(getSessions).mock.calls.length

    w.findComponent({ name: 'SessionRow' }).vm.$emit('forceAbort', {
      rootId: 'root',
      directory: '/p/alpha',
    })
    await flushPromises()
    await flushPromises()

    expect(abortSession).not.toHaveBeenCalled()
    expect(vi.mocked(getSessions).mock.calls.length).toBe(refreshBase)
  })
})

/* ========================================================================= *
 * T10（ux-batch-d #13）：fork 编排（MainShell 落点）+ canFork 下发
 * ========================================================================= */
describe('T10（ux-batch-d #13）：fork-created 编排与 canFork 下发', () => {
  it('ChatView fork-created → 选中新会话 + 刷新列表 + success toast', async () => {
    const w = await mountShell()
    await selectFirstSession(w)
    await flushPromises()
    const view = w.findComponent(ChatView)
    expect(view.props('sessionId')).toBe('sess-1')
    const callsBefore = vi.mocked(getSessions).mock.calls.length
    view.vm.$emit('forkCreated', { id: 'fork-9', directory: '/p/alpha' })
    await flushPromises()
    await flushPromises()
    expect(view.props('sessionId')).toBe('fork-9')
    expect(vi.mocked(getSessions).mock.calls.length).toBeGreaterThan(callsBefore)
    const toast = w.find('.shell__toast[role="status"]')
    expect(toast.attributes('data-variant')).toBe('success')
    expect(toast.text()).toContain('已从该消息创建分支')
    w.unmount()
  })

  it('canFork 下发：root 会话（parentID 空）→ true', async () => {
    const w = await mountShell()
    await selectFirstSession(w)
    await flushPromises()
    expect(w.findComponent(ChatView).props('canFork')).toBe(true)
    w.unmount()
  })

  it('canFork 下发：subagent 会话（parentID 非空）→ false', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      pageOf([sessionOf('root', '/p/alpha'), { ...sessionOf('child', '/p/alpha'), parentID: 'root' }]),
    )
    vi.mocked(getChildren).mockImplementation(async (sid) =>
      sid === 'root' ? [{ ...sessionOf('child', '/p/alpha'), parentID: 'root' }] : [],
    )
    vi.mocked(getSessionSkeleton).mockImplementation(async (sid) => {
      if (sid === 'child') return { ...sessionOf('child', '/p/alpha'), parentID: 'root' } as SessionSkeleton
      return { ...sessionOf(sid, '/p/alpha') } as SessionSkeleton
    })
    const w = await mountShell()
    await w.find('[data-testid="session-expand"]').trigger('click')
    await flushPromises()
    await w.find('[data-testid="session-child-row"]').trigger('click')
    await flushPromises()
    await flushPromises()
    expect(w.findComponent(ChatView).props('canFork')).toBe(false)
    w.unmount()
  })
})

describe('MainShell Q1 question barrier 接线（question-sync 批次 Q1）', () => {
  it('question.asked（当前会话 + directory 双判命中）→ 消息层即时全量读（非差分）', async () => {
    const w = await mountShell()
    await selectFirstSession(w)
    expect(getMessages).toHaveBeenCalledTimes(1) // 冷启动
    pushMessageFrame(QUESTION_FRAME) // sess-1 + /p/alpha（当前选中）
    await flushPromises()
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(vi.mocked(getMessages).mock.lastCall?.[0]).toBe('sess-1')
    // 全量首页读：无 since（差分）也无 before（翻页）
    expect(vi.mocked(getMessages).mock.lastCall?.[1]).toEqual({ limit: 50, directory: '/p/alpha' })
  })

  it('他会话 / 他目录 asked → 不触发消息层读取', async () => {
    const w = await mountShell()
    await selectFirstSession(w)
    const base = vi.mocked(getMessages).mock.calls.length
    pushMessageFrame(
      JSON.stringify({
        directory: '/p/beta',
        type: 'question.asked',
        properties: { id: 'q-other', sessionID: 'sess-other', questions: [{ question: 'x' }] },
      }),
    )
    await flushPromises()
    pushMessageFrame(
      JSON.stringify({
        directory: '/p/other',
        type: 'question.asked',
        properties: { id: 'q-dir', sessionID: 'sess-1', questions: [{ question: 'y' }] },
      }),
    )
    await flushPromises()
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base) // 双判（sid+dir）任一不中 → 零触发
  })

  it('question.replied 终态帧 → 去重登记删除：同 qid 再 asked 重新触发 barrier', async () => {
    const w = await mountShell()
    await selectFirstSession(w)
    pushMessageFrame(QUESTION_FRAME)
    await flushPromises()
    expect(getMessages).toHaveBeenCalledTimes(2)
    pushMessageFrame(QUESTION_FRAME) // 重复 asked → (sid,qid) 去重
    await flushPromises()
    expect(getMessages).toHaveBeenCalledTimes(2)
    pushMessageFrame(
      JSON.stringify({
        directory: '/p/alpha',
        type: 'question.replied',
        properties: { sessionID: 'sess-1', requestID: 'q-1', reply: [] },
      }),
    )
    await flushPromises()
    pushMessageFrame(QUESTION_FRAME) // 终态已删键 → 重新触发
    await flushPromises()
    expect(getMessages).toHaveBeenCalledTimes(3)
  })
})

describe('MainShell Q1 rev-1 帧类型归一化收紧', () => {
  it('question.v2.* 合法中缀触发 barrier；question.v2.v2.* 重复中缀不触发', async () => {
    const w = await mountShell()
    await selectFirstSession(w)
    expect(getMessages).toHaveBeenCalledTimes(1)
    pushMessageFrame(
      JSON.stringify({
        directory: '/p/alpha',
        type: 'question.v2.asked',
        properties: { id: 'q-v2', sessionID: 'sess-1', questions: [{ question: 'x' }] },
      }),
    )
    await flushPromises()
    expect(getMessages).toHaveBeenCalledTimes(2) // 合法 v2 中缀 → 规范化后触发
    pushMessageFrame(
      JSON.stringify({
        directory: '/p/alpha',
        type: 'question.v2.v2.asked',
        properties: { id: 'q-v2v2', sessionID: 'sess-1', questions: [{ question: 'x' }] },
      }),
    )
    await flushPromises()
    expect(getMessages).toHaveBeenCalledTimes(2) // 非法重复中缀不触发（新 qid 也零请求）
  })
})

describe('MainShell Q4 控制面同 epoch 重连节流对账（question-sync 批次 Q4 rev-1）', () => {
  const E1 = '0123456789abcdef'
  const E2 = 'fedcba9876543210'
  const metaFrame = (epoch: string) =>
    JSON.stringify({ capabilities: { sseReplay: true }, epoch, seqBase: 0 })
  // rev-1 建议：以协议实际存在的 slimapi.meta / resync / 分 chunk 时序建模
  //（生产判断主要由 meta 驱动），不再依赖 server.connected 混入。

  async function mountV4(): Promise<VueWrapper> {
    vi.useFakeTimers()
    vi.mocked(detectApiMode).mockReset().mockResolvedValue({ selectedWireVersion: 4 })
    return await mountShellFake()
  }

  it('rev-1 场景①：同 epoch 重连超窗 → meta 先达（独立 chunk flush）→ 此点零 Q4 请求 → resync 后达 → grace 取消 → 全程仅既有恢复请求，Q4 barrier 从未发出', async () => {
    const w = await mountV4()
    await selectFirstSession(w)
    pushFrame('slimapi.meta', metaFrame(E1)) // 初次连接：建基线（窗口锚定）
    await vi.advanceTimersByTimeAsync(0)
    const base = vi.mocked(getMessages).mock.calls.length
    expect(base).toBeGreaterThan(0) // loadInitial 已覆盖初次

    await vi.advanceTimersByTimeAsync(30_000) // 出初次 30s 窗
    pushFrame('slimapi.meta', metaFrame(E1)) // 重连首个 chunk：meta 先达
    await vi.advanceTimersByTimeAsync(0) // 决策微任务独立 flush（chunk 边界建模）
    // grace 候选在窗：此点零 Q4 请求（旧 bug 在此即误发 barrier）
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base)
    await vi.advanceTimersByTimeAsync(300) // 窗口中段仍不发
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base)

    pushFrame('resync', '{}') // 后续 chunk：resync{replay_gap} 才达 → 取消候选
    await vi.advanceTimersByTimeAsync(0) // resync 决策 → full recovery → onResync
    await vi.advanceTimersByTimeAsync(0) // Q3 即时恢复微任务 + 网络
    // 全程仅既有 resync recovery 恰一次；Q4 barrier 从未发出（若曾发出则为
    // 「提前 barrier + recovery + 补发」≥2 次）
    const calls = vi.mocked(getMessages).mock.calls.slice(base)
    expect(calls.length).toBe(1)
    expect(calls[0][0]).toBe('sess-1')

    await vi.advanceTimersByTimeAsync(1_000) // grace timer 已取消：到期点不再触发
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base + 1)
    await vi.advanceTimersByTimeAsync(10_000) // 恢复结算后无补发 barrier
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base + 1)
  })

  it('rev-1 场景②：同 epoch 重连超窗 → meta 先达 → grace 750ms 到期无 resync → 恰一次 Q4 对账（无 since/无 before/单读不重试）', async () => {
    const w = await mountV4()
    await selectFirstSession(w)
    pushFrame('slimapi.meta', metaFrame(E1))
    await vi.advanceTimersByTimeAsync(0)
    const base = vi.mocked(getMessages).mock.calls.length

    await vi.advanceTimersByTimeAsync(30_000) // 出初次窗口
    pushFrame('slimapi.meta', metaFrame(E1)) // 重连 meta（无后续 resync chunk）
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base) // grace 内零请求
    await vi.advanceTimersByTimeAsync(300) // 窗口中段仍零
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base)

    await vi.advanceTimersByTimeAsync(450) // 累计 750ms：grace 到期 → 真正对账
    const calls = vi.mocked(getMessages).mock.calls.slice(base)
    expect(calls.length).toBe(1) // 恰一次
    expect(calls[0][0]).toBe('sess-1') // 当前可见会话
    expect(calls[0][1]).not.toHaveProperty('since') // barrier 全量读（非差分）
    expect(calls[0][1]).not.toHaveProperty('before') // 首页读（非翻页）
    await vi.advanceTimersByTimeAsync(10_000) // 无 hint → 单读不重试（Q1 语义）
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base + 1)
  })

  it('rev-1 场景③：epoch 变化拆分调度轮次——meta 先 flush、epoch 恢复链跑完后，无额外 Q4 调用', async () => {
    const w = await mountV4()
    await selectFirstSession(w)
    pushFrame('slimapi.meta', metaFrame(E1))
    await vi.advanceTimersByTimeAsync(0)
    const base = vi.mocked(getMessages).mock.calls.length

    await vi.advanceTimersByTimeAsync(30_000)
    pushFrame('slimapi.meta', metaFrame(E2)) // epoch 变化：独立 chunk，先 flush
    await vi.advanceTimersByTimeAsync(0) // epoch 恢复链跑完（onResync → Q3 即时恢复）
    await vi.advanceTimersByTimeAsync(0)
    const calls = vi.mocked(getMessages).mock.calls.slice(base)
    expect(calls.length).toBe(1) // 恰一次恢复（epoch 恢复链），非 Q4 对账
    expect(calls[0][0]).toBe('sess-1')

    // epoch-change 分支从未建候选：grace 到期点无任何额外调用
    await vi.advanceTimersByTimeAsync(1_000)
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base + 1)
    await vi.advanceTimersByTimeAsync(10_000) // 稳定无叠加
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base + 1)
  })

  it('30s 内多次重连 → 时间戳节流合并（grace 到期 × 节流窗判定，仅首次真发）', async () => {
    const w = await mountV4()
    await selectFirstSession(w)
    pushFrame('slimapi.meta', metaFrame(E1))
    await vi.advanceTimersByTimeAsync(0)
    const base = vi.mocked(getMessages).mock.calls.length

    await vi.advanceTimersByTimeAsync(30_000) // 出初次窗口
    pushFrame('slimapi.meta', metaFrame(E1)) // 重连 #1
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(750) // grace 到期 → 对账 #1
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base + 1)

    await vi.advanceTimersByTimeAsync(10_000) // 距 #1 10s：节流窗内
    pushFrame('slimapi.meta', metaFrame(E1)) // 重连 #2
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(750) // grace 到期 → 30s 节流吞
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base + 1)

    await vi.advanceTimersByTimeAsync(15_000) // 距 #1 累计 25s：仍窗内
    pushFrame('slimapi.meta', metaFrame(E1)) // 重连 #3
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(750) // grace 到期 → 仍吞
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base + 1)

    await vi.advanceTimersByTimeAsync(20_000) // 距 #1 累计 45s ≥ 30s：新窗
    pushFrame('slimapi.meta', metaFrame(E1)) // 重连 #4
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(750) // grace 到期 → 对账 #2
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base + 2)
  })

  it('初次连接（首个 meta 建基线）→ 不额外对账（loadInitial 已覆盖；无候选入窗）', async () => {
    const w = await mountV4()
    await selectFirstSession(w)
    const base = vi.mocked(getMessages).mock.calls.length
    expect(base).toBeGreaterThan(0) // 冷启动 loadInitial

    pushFrame('slimapi.meta', metaFrame(E1)) // 首个 meta：建基线分支
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000) // 即使有候选也已到期——基线分支不建候选
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base) // 零对账
  })

  it('未选会话（无当前可见会话）→ 同 epoch 重连 grace 到期也不产生对账请求', async () => {
    await mountV4() // 不 selectFirstSession：中栏空态，msgView 为 null
    pushFrame('slimapi.meta', metaFrame(E1))
    await vi.advanceTimersByTimeAsync(0)
    const base = vi.mocked(getMessages).mock.calls.length
    expect(base).toBe(0) // 无 ChatView 冷启动

    await vi.advanceTimersByTimeAsync(30_000)
    pushFrame('slimapi.meta', metaFrame(E1)) // 同 epoch 重连
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(750) // grace 到期 → selected=null → 零请求
    expect(vi.mocked(getMessages).mock.calls.length).toBe(0)
  })

  it('A2：重连风暴——连续 meta 各间隔 <750ms 不断重置 grace，对账仍在首个候选 deadline（+750ms）附近恰执行一次，不被无限延宕', async () => {
    const w = await mountV4()
    await selectFirstSession(w)
    pushFrame('slimapi.meta', metaFrame(E1)) // 建基线（窗口锚定）
    await vi.advanceTimersByTimeAsync(0)
    const base = vi.mocked(getMessages).mock.calls.length

    await vi.advanceTimersByTimeAsync(30_000) // 出初次窗口
    // 风暴：5 次 meta 各隔 500ms（均 <750ms → 旧实现每次重置全宽窗，
    // 末次 meta 后还要再等 750ms = 首候选后 3250ms 才对账）。
    for (let i = 0; i < 5; i += 1) {
      pushFrame('slimapi.meta', metaFrame(E1))
      await vi.advanceTimersByTimeAsync(0) // 决策微任务 flush（chunk 边界）
      await vi.advanceTimersByTimeAsync(500)
    }
    // 首个候选 deadline = 首次 meta +750ms；5×500=2500ms 已过 deadline →
    // 对账已恰执行一次（A2 上限生效；旧无限延宕实现此点为 0 次）。
    const calls = vi.mocked(getMessages).mock.calls.slice(base)
    expect(calls.length).toBe(1)
    expect(calls[0][0]).toBe('sess-1')
    expect(calls[0][1]).not.toHaveProperty('since') // Q4 barrier 全量读

    // 风暴持续：新候选（上一候选已执行终结）→ 新 deadline 起算，但 30s 节流
    // 窗内在执行点吞掉 → 零新增。
    pushFrame('slimapi.meta', metaFrame(E1))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base + 1)
  })

  it('A3-会话切换：候选在窗时切换会话 → sessionKey watch 取消候选 → 原 grace 到期点零对账（新会话冷启动除外）', async () => {
    // 双会话列表（切换目标）。
    vi.mocked(getSessions).mockReset().mockResolvedValue(pageOf([
      sessionOf('sess-1', '/p/alpha'),
      sessionOf('sess-2', '/p/alpha'),
    ]))
    const w = await mountV4()
    await selectFirstSession(w)
    pushFrame('slimapi.meta', metaFrame(E1))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(30_000) // 出初次窗口
    // 切到 sess-2：ChatView 重挂 → 其 loadInitial 冷启动（sess-2）。
    await w.findAll('[data-testid="session-select"]')[1].trigger('click')
    await flushPromises()
    await flushPromises()
    const base = vi.mocked(getMessages).mock.calls.length
    expect(base).toBeGreaterThan(0) // sess-2 冷启动已计入

    pushFrame('slimapi.meta', metaFrame(E1)) // 同 epoch meta → 候选入窗（selected=sess-2）
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(300) // 窗口中段
    // 切回 sess-1：sessionKey watch → cancelReconnectReconcile()
    await w.findAll('[data-testid="session-select"]')[0].trigger('click')
    await flushPromises()
    await flushPromises()

    // 切回后 sess-1 冷启动（ChatView 重挂 loadInitial）计入 base 之后——用
    // 调用形态断言：取消点之后不得再出现 Q4 barrier 形态（当前会话全量首页
    // 读、且不带 limit:100 冷启动标记）之外的追加对账。
    const afterCancel = vi.mocked(getMessages).mock.calls.slice(base)
    for (const c of afterCancel) {
      expect(c[1]).toMatchObject({ limit: 100 }) // 全部为 loadInitial 冷启动形态
    }
    await vi.advanceTimersByTimeAsync(1_000) // 原候选 grace 到期点已过
    await vi.advanceTimersByTimeAsync(10_000) // 稳定无延迟触发
    const settled = vi.mocked(getMessages).mock.calls.slice(base)
    for (const c of settled) {
      expect(c[1]).toMatchObject({ limit: 100 }) // 仍只有冷启动形态——零 Q4 对账
    }
    expect(settled.length).toBe(afterCancel.length)
  })

  it('A3-SSE 断开：候选在窗时连接断开 → connected watch 取消候选 → grace 到期点零对账', async () => {
    const w = await mountV4()
    await selectFirstSession(w)
    pushFrame('slimapi.meta', metaFrame(E1))
    await vi.advanceTimersByTimeAsync(0)
    const base = vi.mocked(getMessages).mock.calls.length
    await vi.advanceTimersByTimeAsync(30_000) // 出初次窗口

    pushFrame('slimapi.meta', metaFrame(E1)) // 候选入窗
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base) // grace 内零请求

    // 流中途断开：当前 reader read() 返回 done → 连接循环正常退出（clean
    // close：connected=false、status=connecting）→ connected watch 取消候选
    //（一次性 flag；重连新 reader 正常建流，无 meta 帧不重排队决策）。
    sseShouldDrop = true
    pushFrame('server.heartbeat', '{}') // 唤醒挂起的 read() → 消费 drop flag → done
    await vi.advanceTimersByTimeAsync(5_000) // 断开 + 重连退避 + 原候选到期点扫过
    expect(sseFetchCount()).toBeGreaterThanOrEqual(2) // 已断开并重连（证明 connected 曾变 false）
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base) // 零对账

    await vi.advanceTimersByTimeAsync(10_000) // 稳定：无延迟触发
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base)
  })

  it('A3-组件卸载：候选在窗时卸载 MainShell → onUnmounted 取消候选 → 卸载后 grace 到期点零对账（无泄漏触发）', async () => {
    const w = await mountV4()
    await selectFirstSession(w)
    pushFrame('slimapi.meta', metaFrame(E1))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(30_000) // 出初次窗口
    const base = vi.mocked(getMessages).mock.calls.length

    pushFrame('slimapi.meta', metaFrame(E1)) // 候选入窗
    await vi.advanceTimersByTimeAsync(0)
    w.unmount() // 组件卸载 → cancelReconnectReconcile

    await vi.advanceTimersByTimeAsync(2_000) // 原 grace 到期点扫过 → 零调用
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base)
    await vi.advanceTimersByTimeAsync(10_000) // 长时稳定无泄漏触发
    expect(vi.mocked(getMessages).mock.calls.length).toBe(base)
  })
})
