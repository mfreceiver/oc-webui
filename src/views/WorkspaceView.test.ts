import { flushPromises, mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { computed, defineComponent, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ControlEvent, SseAdapter, SseAdapterOptions } from '../sse'
import { createDomainEventNormalizer, WorkflowStore } from '../state'

interface FakeAdapter extends SseAdapter {
  options: SseAdapterOptions
  connect: Mock<() => void>
  dispose: Mock<() => void>
  /** 可变 state 覆写：mock 需要就地改写连接相位（可变可赋给 DeepReadonly 基类型）。 */
  state: {
    phase: SseAdapter['state']['phase']
    connected: boolean
    attempt: number
    retryInMs: number | null
    lastError: SseAdapter['state']['lastError']
    lastEventAt: number | null
    epoch: string | null
  }
}

const EmptyRoute = defineComponent({ template: '<div />' })

describe('WorkspaceView SSE lifecycle', () => {
  afterEach(() => {
    vi.doUnmock('../sse')
    vi.doUnmock('../composables/useProjectFavorites')
    vi.doUnmock('../composables/useResourceQueries')
    vi.doUnmock('../features/sessions/useSessionCommands')
    vi.doUnmock('../features/sessions/useSessionIndex')
    vi.doUnmock('../features/workspace/useWorkspaceControllers')
    vi.doUnmock('../features/workspace/useWorkspaceEventBridge')
    vi.doUnmock('../features/workspace/useWorkspacePanes')
    vi.doUnmock('../features/workspace/useWorkspacePresentation')
    vi.doUnmock('../features/workspace/useWorkspaceRightPaneRoute')
    vi.resetModules()
  })

  it('mount 时启动 global/token 流，session 切换时关闭旧 token 流并启动新流', async () => {
    const adapters: FakeAdapter[] = []
    const delivered: ControlEvent[] = []
    const dispatcher = Object.assign(vi.fn((event: ControlEvent) => delivered.push(event)), {
      dispose: vi.fn(),
    })
    const contextUsage = ref({ tokens: { total: 31_500 }, limit: 120_000 })
    const lastRequestTokens = ref({
      tokens: { total: 31_500, input: 20_000, output: 8_000 },
      model: 'gpt-5', providerID: 'openai', agent: 'build',
    })
    const todos = ref({ items: [{ content: 'next', status: 'pending' }], completed: 0 })
    const chatController = {
      authorityMessages: ref([]), eventTarget: {}, contextUsage, lastRequestTokens, todos,
      setSessionTitle: vi.fn(),
    }
    const childActivityOf = vi.fn(() => 123)
    const rootSessionIDOf = vi.fn((_directory: string, sessionID: string) => `root-${sessionID}`)

    vi.doMock('../sse', async () => {
      const actual = await vi.importActual<typeof import('../sse')>('../sse')
      return {
        ...actual,
        useSseAdapter(options: SseAdapterOptions): SseAdapter {
          const adapter: FakeAdapter = {
            options,
            state: {
              phase: 'idle', connected: false, attempt: 0, retryInMs: null,
              lastError: null, lastEventAt: null, epoch: null,
            },
            connect: vi.fn(),
            dispose: vi.fn(),
            subscribe: vi.fn(() => vi.fn()),
          }
          adapter.connect.mockImplementation(() => {
            adapter.state.phase = 'connected'
            adapter.state.connected = true
            adapter.state.lastEventAt = 42
            options.onEvent?.({ type: 'heartbeat' })
          })
          adapters.push(adapter)
          if (options.autoConnect === true) adapter.connect()
          return adapter
        },
      }
    })
    vi.doMock('../composables/useProjectFavorites', () => ({
      useProjectFavorites: () => ({ favorites: ref<string[]>([]), addFavorite: vi.fn() }),
    }))
    vi.doMock('../composables/useResourceQueries', () => ({
      useDirectories: () => ({ directories: ref([]), onResync: vi.fn() }),
    }))
    vi.doMock('../features/sessions/useSessionCommands', () => ({
      createSessionCommands: () => ({
        confirmation: ref(null), requestSubtree: vi.fn(), confirm: vi.fn(), cancel: vi.fn(),
        requestAbortSubtree: vi.fn(), rename: vi.fn(), create: vi.fn(),
      }),
    }))
    vi.doMock('../features/sessions/useSessionIndex', () => ({
      useSessionIndex: () => ({
        sessions: ref([]), projectGroups: ref([]), statuses: ref({}), activityByKey: ref({}),
        degraded: ref(false), partial: ref(false), hasMore: ref(false), loading: ref(false),
        error: ref(null), fullMerged: ref([]), compositeStatuses: ref(new Map()),
        topologyComplete: ref(true), refresh: vi.fn(), loadMore: vi.fn(), onDigest: vi.fn(),
        onResync: vi.fn(), updateLocalTitle: vi.fn(), childActivityOf, rootSessionIDOf,
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceControllers', () => ({
      WORKSPACE_CONTROLLERS: Symbol('workspace-controllers'),
      createWorkspaceControllers: () => ({
        errors: {}, workflow: { snapshot: ref({ visibleKeys: [], requests: {} }), refresh: vi.fn(async () => undefined) },
        chat: vi.fn(() => chatController),
        find: vi.fn(() => null), dispose: vi.fn(),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceEventBridge', () => ({
      createWorkspaceEventDispatcher: () => dispatcher,
    }))
    vi.doMock('../features/workspace/useWorkspacePanes', () => ({
      useWorkspacePanes: () => ({
        compact: ref(false), leftVisible: ref(true), rightVisible: ref(true), leftOpen: ref(false),
        rightOpen: ref(false), leftFloating: ref(false), rightFloating: ref(false),
        leftWidth: ref(280), rightWidth: ref(360), leftMin: 200, leftMax: 500,
        rightMin: 260, rightMax: 600, pinnedRight: ref(false), toggleLeft: vi.fn(),
        toggleRight: vi.fn(), togglePin: vi.fn(), closeFloats: vi.fn(), closeLeft: vi.fn(),
        closeRight: vi.fn(), resizeLeft: vi.fn(), resizeRight: vi.fn(), commitLeft: vi.fn(),
        commitRight: vi.fn(), resetLeft: vi.fn(), resetRight: vi.fn(),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceRightPaneRoute', () => ({
      useWorkspaceRightPaneRoute: () => ({ dispose: vi.fn() }),
    }))

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'workspace-empty', component: EmptyRoute },
        { path: '/s/:sessionId', name: 'session-chat', component: EmptyRoute },
      ],
    })
    await router.push('/s/one?directory=/repo')
    await router.isReady()
    const WorkspaceView = (await import('./WorkspaceView.vue')).default
    const RightPaneProbe = defineComponent({
      name: 'RightPaneProbe',
      props: {
        contextUsage: { type: Object, default: null },
        lastRequestTokens: { type: Object, default: null },
        todos: { type: Object, default: null },
      },
      template: '<div data-testid="right-pane-probe" />',
    })
    const LeftPaneProbe = defineComponent({
      name: 'LeftPaneProbe',
      props: {
        selectedParentId: { type: String, default: null },
        childActivityOf: { type: Function, default: null },
        tokenDiagnostics: { type: Object, default: null },
      },
      template: '<div data-testid="left-pane-probe" />',
    })
    const wrapper = mount(WorkspaceView, {
      global: {
        plugins: [router],
        stubs: {
          LeftPane: LeftPaneProbe, RightPane: RightPaneProbe,
          WorkspaceLayout: { template: '<div><slot /><slot name="left" /><slot name="right" /></div>' },
          WorkspaceRouteOutlet: true, ConfirmDialog: true, DialogRoot: true, ToastHost: true,
        },
      },
    })
    await flushPromises()

    expect(adapters.map((adapter) => adapter.options.target)).toEqual([
      { scope: 'global' },
      { scope: 'token', sessionID: 'one' },
    ])
    expect(adapters.map((adapter) => adapter.connect.mock.calls.length)).toEqual([1, 1])
    expect(delivered).toEqual([{ type: 'heartbeat' }, { type: 'heartbeat' }])
    const rightPane = wrapper.findComponent(RightPaneProbe)
    expect(rightPane.props('contextUsage')).toEqual(contextUsage.value)
    expect(rightPane.props('lastRequestTokens')).toEqual(lastRequestTokens.value)
    expect(rightPane.props('todos')).toEqual(todos.value)
    const leftPane = wrapper.findComponent(LeftPaneProbe)
    expect(rootSessionIDOf).toHaveBeenCalledWith('/repo', 'one')
    expect(leftPane.props('selectedParentId')).toBe('root-one')
    expect(leftPane.props('childActivityOf')).toBe(childActivityOf)
    expect(leftPane.props('tokenDiagnostics')).toEqual({ status: 'connected', heartbeatCount: 0, lastEventAt: 42 })

    await router.push('/s/two?directory=/repo')
    await flushPromises()

    expect(adapters[1]?.dispose).toHaveBeenCalledTimes(1)
    expect(adapters[2]?.options.target).toEqual({ scope: 'token', sessionID: 'two' })
    expect(adapters[2]?.connect).toHaveBeenCalledTimes(1)
    expect(delivered).toHaveLength(3)
    expect(rootSessionIDOf).toHaveBeenCalledWith('/repo', 'two')
    expect(leftPane.props('selectedParentId')).toBe('root-two')

    wrapper.unmount()
    expect(adapters[0]?.dispose).toHaveBeenCalledTimes(1)
    expect(adapters[2]?.dispose).toHaveBeenCalledTimes(1)
  })

  it('reconciles asked-only replay badges while preserving authoritative pending sessions', async () => {
    const adapters: FakeAdapter[] = []
    const currentQuestion = {
      id: 'current',
      sessionID: 'current-session',
      directory: '/work',
      questions: [{ question: 'Continue?', options: [] }],
    }
    const getQuestions = vi.fn(async () => ({
      items: [currentQuestion],
      errors: [],
      authoritativeDirectories: null,
      discoveryComplete: true,
    }))
    const workflow = new WorkflowStore({
      getQuestions,
      getPermissions: async () => ({
        items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true,
      }),
      replyQuestion: async () => undefined,
      rejectQuestion: async () => undefined,
      replyPermission: async () => undefined,
    })
    await workflow.refresh()
    getQuestions.mockClear()
    const normalizer = createDomainEventNormalizer()
    const dispatcher = Object.assign(vi.fn((event: ControlEvent) => {
      const domainEvent = normalizer.normalizeSse(event, '/work')
      if (domainEvent !== null) workflow.applyEvent(domainEvent)
    }), { dispose: vi.fn() })

    vi.doMock('../sse', async () => {
      const actual = await vi.importActual<typeof import('../sse')>('../sse')
      return {
        ...actual,
        useSseAdapter(options: SseAdapterOptions): SseAdapter {
          const adapter: FakeAdapter = {
            options,
            state: {
              phase: 'idle', connected: false, attempt: 0, retryInMs: null,
              lastError: null, lastEventAt: null, epoch: null,
            },
            connect: vi.fn(),
            dispose: vi.fn(),
            subscribe: vi.fn(() => vi.fn()),
          }
          adapters.push(adapter)
          if (options.autoConnect === true) adapter.connect()
          return adapter
        },
      }
    })
    vi.doMock('../composables/useProjectFavorites', () => ({
      useProjectFavorites: () => ({ favorites: ref<string[]>([]), addFavorite: vi.fn() }),
    }))
    vi.doMock('../composables/useResourceQueries', () => ({
      useDirectories: () => ({ directories: ref([]), onResync: vi.fn() }),
    }))
    vi.doMock('../features/sessions/useSessionCommands', () => ({
      createSessionCommands: () => ({
        confirmation: ref(null), requestSubtree: vi.fn(), confirm: vi.fn(), cancel: vi.fn(),
        requestAbortSubtree: vi.fn(), rename: vi.fn(), create: vi.fn(),
      }),
    }))
    vi.doMock('../features/sessions/useSessionIndex', () => ({
      useSessionIndex: () => ({
        sessions: ref([]), projectGroups: ref([]), statuses: ref({}), activityByKey: ref({}),
        degraded: ref(false), partial: ref(false), hasMore: ref(false), loading: ref(false),
        error: ref(null), fullMerged: ref([]), compositeStatuses: ref(new Map()),
        topologyComplete: ref(true), refresh: vi.fn(), loadMore: vi.fn(), onDigest: vi.fn(),
        onResync: vi.fn(), updateLocalTitle: vi.fn(), childActivityOf: vi.fn(), rootSessionIDOf: vi.fn(() => null),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceControllers', () => ({
      WORKSPACE_CONTROLLERS: Symbol('workspace-controllers'),
      createWorkspaceControllers: () => ({
        errors: {}, workflow,
        chat: vi.fn(() => ({ authorityMessages: ref([]), eventTarget: {} })),
        find: vi.fn(() => null), dispose: vi.fn(),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceEventBridge', () => ({
      createWorkspaceEventDispatcher: () => dispatcher,
    }))
    vi.doMock('../features/workspace/useWorkspacePanes', () => ({
      useWorkspacePanes: () => ({
        compact: ref(false), leftVisible: ref(true), rightVisible: ref(true), leftOpen: ref(false),
        rightOpen: ref(false), leftFloating: ref(false), rightFloating: ref(false),
        leftWidth: ref(280), rightWidth: ref(360), leftMin: 200, leftMax: 500,
        rightMin: 260, rightMax: 600, pinnedRight: ref(false), toggleLeft: vi.fn(),
        toggleRight: vi.fn(), togglePin: vi.fn(), closeFloats: vi.fn(), closeLeft: vi.fn(),
        closeRight: vi.fn(), resizeLeft: vi.fn(), resizeRight: vi.fn(), commitLeft: vi.fn(),
        commitRight: vi.fn(), resetLeft: vi.fn(), resetRight: vi.fn(),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspacePresentation', () => ({
      useWorkspacePresentation: () => ({
        sse: ref({ connected: false, status: 'connecting' }),
        tokenDiagnostics: ref(null),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceRightPaneRoute', () => ({
      useWorkspaceRightPaneRoute: () => ({ dispose: vi.fn() }),
    }))

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', name: 'workspace-empty', component: EmptyRoute }],
    })
    await router.push('/')
    await router.isReady()
    const PendingLeftPane = defineComponent({
      name: 'LeftPane',
      props: ['pendingSids'],
      setup(props) {
        const pending = computed(() => [...(props.pendingSids as Set<string>)].sort().join(','))
        return { pending }
      },
      template: '<div data-testid="pending-sids">{{ pending }}</div>',
    })
    const WorkspaceView = (await import('./WorkspaceView.vue')).default
    const wrapper = mount(WorkspaceView, {
      global: {
        plugins: [router],
        stubs: {
          LeftPane: PendingLeftPane, RightPane: true,
          WorkspaceLayout: { template: '<div><slot name="left" /><slot /></div>' },
          WorkspaceRouteOutlet: true, ConfirmDialog: true, DialogRoot: true, ToastHost: true,
        },
      },
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="pending-sids"]').text()).toBe('current-session')

    adapters[0]?.options.onEvent?.({
      type: 'qp',
      kind: 'question.asked',
      eventType: 'question.asked',
      directory: '/work',
      properties: {
        id: 'stale',
        sessionID: 'stale-session',
        questions: [{ question: 'Old?', options: [] }],
      },
    })
    await flushPromises()

    expect(dispatcher).toHaveBeenCalledTimes(1)
    expect(getQuestions).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="pending-sids"]').text()).toBe('current-session')
    wrapper.unmount()
    workflow.dispose()
  })


  it('右栏 tab 导航不收回浮窗（缺陷1）：同会话 session-* tab 切换不触发 closeFloats；真实导航仍触发', async () => {
    const closeFloats = vi.fn()

    vi.doMock('../sse', async () => {
      const actual = await vi.importActual<typeof import('../sse')>('../sse')
      return {
        ...actual,
        useSseAdapter(options: SseAdapterOptions): SseAdapter {
          const adapter: FakeAdapter = {
            options,
            state: {
              phase: 'idle', connected: false, attempt: 0, retryInMs: null,
              lastError: null, lastEventAt: null, epoch: null,
            },
            connect: vi.fn(),
            dispose: vi.fn(),
            subscribe: vi.fn(() => vi.fn()),
          }
          if (options.autoConnect === true) adapter.connect()
          return adapter
        },
      }
    })
    vi.doMock('../composables/useProjectFavorites', () => ({
      useProjectFavorites: () => ({ favorites: ref<string[]>([]), addFavorite: vi.fn() }),
    }))
    vi.doMock('../composables/useResourceQueries', () => ({
      useDirectories: () => ({ directories: ref([]), onResync: vi.fn() }),
    }))
    vi.doMock('../features/sessions/useSessionCommands', () => ({
      createSessionCommands: () => ({
        confirmation: ref(null), requestSubtree: vi.fn(), confirm: vi.fn(), cancel: vi.fn(),
        requestAbortSubtree: vi.fn(), rename: vi.fn(), create: vi.fn(),
      }),
    }))
    vi.doMock('../features/sessions/useSessionIndex', () => ({
      useSessionIndex: () => ({
        sessions: ref([]), projectGroups: ref([]), statuses: ref({}), activityByKey: ref({}),
        degraded: ref(false), partial: ref(false), hasMore: ref(false), loading: ref(false),
        error: ref(null), fullMerged: ref([]), compositeStatuses: ref(new Map()),
        topologyComplete: ref(true), refresh: vi.fn(), loadMore: vi.fn(), onDigest: vi.fn(),
        onResync: vi.fn(), updateLocalTitle: vi.fn(), childActivityOf: vi.fn(), rootSessionIDOf: vi.fn(() => null),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceControllers', () => ({
      WORKSPACE_CONTROLLERS: Symbol('workspace-controllers'),
      createWorkspaceControllers: () => ({
        errors: {}, workflow: { snapshot: ref({ visibleKeys: [], requests: {} }), refresh: vi.fn(async () => undefined) },
        chat: vi.fn(() => ({
          authorityMessages: ref([]), eventTarget: {}, setSessionTitle: vi.fn(),
          contextUsage: ref(null), lastRequestTokens: ref(null), todos: ref(null),
        })),
        find: vi.fn(() => null), dispose: vi.fn(),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceEventBridge', () => ({
      createWorkspaceEventDispatcher: () => Object.assign(vi.fn(), { dispose: vi.fn() }),
    }))
    vi.doMock('../features/workspace/useWorkspacePanes', () => ({
      useWorkspacePanes: () => ({
        compact: ref(false), leftVisible: ref(true), rightVisible: ref(false), leftOpen: ref(false),
        rightOpen: ref(false), leftFloating: ref(false), rightFloating: ref(true), // 右栏浮窗态（缺陷1复现）
        leftWidth: ref(280), rightWidth: ref(360), leftMin: 200, leftMax: 500,
        rightMin: 260, rightMax: 600, pinnedRight: ref(false), toggleLeft: vi.fn(),
        toggleRight: vi.fn(), togglePin: vi.fn(), closeFloats, closeLeft: vi.fn(),
        closeRight: vi.fn(), resizeLeft: vi.fn(), resizeRight: vi.fn(), commitLeft: vi.fn(),
        commitRight: vi.fn(), resetLeft: vi.fn(), resetRight: vi.fn(),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspacePresentation', () => ({
      useWorkspacePresentation: () => ({
        sse: ref({ connected: false, status: 'connecting' }),
        tokenDiagnostics: ref(null),
      }),
    }))
    // 注意：不 mock useWorkspaceRightPaneRoute——走真实右栏 tab 桥（缺陷1 触发链
    // setTab → watch(pane.tab) → router.replace(session-*)）。

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'workspace-empty', component: EmptyRoute },
        { path: '/s/:sessionId', name: 'session-chat', component: EmptyRoute },
        { path: '/s/:sessionId/context', name: 'session-context', component: EmptyRoute },
        { path: '/s/:sessionId/files', name: 'session-files', component: EmptyRoute },
        { path: '/s/:sessionId/diff', name: 'session-diff', component: EmptyRoute },
      ],
    })
    await router.push('/s/one?directory=/repo')
    await router.isReady()
    const WorkspaceView = (await import('./WorkspaceView.vue')).default
    // 与 WorkspaceView 同一模块注册表取右栏单例（等价真实 RightPane tab 按钮的 setTab）
    const { useRightPane } = await import('../composables/useRightPane')
    const pane = useRightPane()
    const RightPaneProbe = defineComponent({
      name: 'RightPaneProbe',
      setup() {
        return { openDiff: () => pane.setTab('diff') }
      },
      template: '<button type="button" data-testid="probe-set-tab-diff" @click="openDiff">diff</button>',
    })
    const wrapper = mount(WorkspaceView, {
      global: {
        plugins: [router],
        stubs: {
          LeftPane: true, RightPane: RightPaneProbe,
          WorkspaceLayout: { template: '<div><slot /><slot name="left" /><slot name="right" /></div>' },
          WorkspaceRouteOutlet: true, ConfirmDialog: true, DialogRoot: true, ToastHost: true,
        },
      },
    })
    await flushPromises()
    expect(closeFloats).not.toHaveBeenCalled()

    // 缺陷1复现：点击右栏 diff tab → 桥接 router.replace → route.fullPath 变化
    await wrapper.get('[data-testid="probe-set-tab-diff"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('session-diff') // 桥确实驱动了路由（触发链成立）
    expect(closeFloats).not.toHaveBeenCalled() // 修复后：会话内 tab 导航不收浮窗

    // 真实导航（换会话）仍收回浮窗
    await router.push('/s/two?directory=/repo')
    await flushPromises()
    expect(closeFloats).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  it('缺陷A：browse-directory 打开 FolderPickerDialog；close-folder-picker 关闭；linked/unlink 走收藏控制器', async () => {
    const addFavorite = vi.fn()
    const toggleFavorite = vi.fn()

    vi.doMock('../sse', async () => {
      const actual = await vi.importActual<typeof import('../sse')>('../sse')
      return {
        ...actual,
        useSseAdapter(options: SseAdapterOptions): SseAdapter {
          const adapter: FakeAdapter = {
            options,
            state: {
              phase: 'idle', connected: false, attempt: 0, retryInMs: null,
              lastError: null, lastEventAt: null, epoch: null,
            },
            connect: vi.fn(),
            dispose: vi.fn(),
            subscribe: vi.fn(() => vi.fn()),
          }
          if (options.autoConnect === true) adapter.connect()
          return adapter
        },
      }
    })
    vi.doMock('../composables/useProjectFavorites', () => ({
      useProjectFavorites: () => ({ favorites: ref<string[]>([]), addFavorite, toggleFavorite }),
    }))
    vi.doMock('../composables/useResourceQueries', () => ({
      useDirectories: () => ({ directories: ref([]), onResync: vi.fn() }),
    }))
    vi.doMock('../features/sessions/useSessionCommands', () => ({
      createSessionCommands: () => ({
        confirmation: ref(null), requestSubtree: vi.fn(), confirm: vi.fn(), cancel: vi.fn(),
        requestAbortSubtree: vi.fn(), rename: vi.fn(), create: vi.fn(),
      }),
    }))
    vi.doMock('../features/sessions/useSessionIndex', () => ({
      useSessionIndex: () => ({
        sessions: ref([]), projectGroups: ref([]), statuses: ref({}), activityByKey: ref({}),
        degraded: ref(false), partial: ref(false), hasMore: ref(false), loading: ref(false),
        error: ref(null), fullMerged: ref([]), compositeStatuses: ref(new Map()),
        topologyComplete: ref(true), refresh: vi.fn(), loadMore: vi.fn(), onDigest: vi.fn(),
        onResync: vi.fn(), updateLocalTitle: vi.fn(), childActivityOf: vi.fn(), rootSessionIDOf: vi.fn(() => null),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceControllers', () => ({
      WORKSPACE_CONTROLLERS: Symbol('workspace-controllers'),
      createWorkspaceControllers: () => ({
        errors: {}, workflow: { snapshot: ref({ visibleKeys: [], requests: {} }), refresh: vi.fn(async () => undefined) },
        chat: vi.fn(() => ({
          authorityMessages: ref([]), eventTarget: {}, setSessionTitle: vi.fn(),
          contextUsage: ref(null), lastRequestTokens: ref(null), todos: ref(null),
        })),
        find: vi.fn(() => null), dispose: vi.fn(),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceEventBridge', () => ({
      createWorkspaceEventDispatcher: () => Object.assign(vi.fn(), { dispose: vi.fn() }),
    }))
    vi.doMock('../features/workspace/useWorkspacePanes', () => ({
      useWorkspacePanes: () => ({
        compact: ref(false), leftVisible: ref(true), rightVisible: ref(true), leftOpen: ref(false),
        rightOpen: ref(false), leftFloating: ref(false), rightFloating: ref(false),
        leftWidth: ref(280), rightWidth: ref(360), leftMin: 200, leftMax: 500,
        rightMin: 260, rightMax: 600, pinnedRight: ref(false), toggleLeft: vi.fn(),
        toggleRight: vi.fn(), togglePin: vi.fn(), closeFloats: vi.fn(), closeLeft: vi.fn(),
        closeRight: vi.fn(), resizeLeft: vi.fn(), resizeRight: vi.fn(), commitLeft: vi.fn(),
        commitRight: vi.fn(), resetLeft: vi.fn(), resetRight: vi.fn(),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspacePresentation', () => ({
      useWorkspacePresentation: () => ({
        sse: ref({ connected: false, status: 'connecting' }),
        tokenDiagnostics: ref(null),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceRightPaneRoute', () => ({
      useWorkspaceRightPaneRoute: () => ({ dispose: vi.fn() }),
    }))

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'workspace-empty', component: EmptyRoute },
        { path: '/s/:sessionId', name: 'session-chat', component: EmptyRoute },
      ],
    })
    await router.push('/')
    await router.isReady()
    const WorkspaceView = (await import('./WorkspaceView.vue')).default
    // LeftPane 探针：回显 folderPickerOpen prop + 触发四个待接线事件
    const LeftPaneProbe = defineComponent({
      name: 'LeftPaneProbe',
      props: { folderPickerOpen: { type: Boolean, default: false } },
      template: `
        <div>
          <span data-testid="probe-folder-picker-open">{{ folderPickerOpen }}</span>
          <button type="button" data-testid="probe-browse" @click="$emit('browseDirectory')">browse</button>
          <button type="button" data-testid="probe-close-picker" @click="$emit('closeFolderPicker')">close-picker</button>
          <button type="button" data-testid="probe-linked" @click="$emit('linked', '/work/alpha')">linked</button>
          <button type="button" data-testid="probe-unlink" @click="$emit('unlink', '/work/beta')">unlink</button>
        </div>
      `,
    })
    const wrapper = mount(WorkspaceView, {
      global: {
        plugins: [router],
        stubs: {
          LeftPane: LeftPaneProbe, RightPane: true,
          WorkspaceLayout: { template: '<div><slot /><slot name="left" /><slot name="right" /></div>' },
          WorkspaceRouteOutlet: true, ConfirmDialog: true, DialogRoot: true, ToastHost: true,
        },
      },
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="probe-folder-picker-open"]').text()).toBe('false')

    // 「关联项目弹窗 → 按目录浏览」：browseDirectory → folderPickerOpen=true（弹窗打开）
    await wrapper.get('[data-testid="probe-browse"]').trigger('click')
    expect(wrapper.get('[data-testid="probe-folder-picker-open"]').text()).toBe('true')

    // FolderPickerDialog 连接目录（linked，幂等 addFavorite——弹窗内部已自加）
    await wrapper.get('[data-testid="probe-linked"]').trigger('click')
    expect(addFavorite).toHaveBeenCalledWith('/work/alpha')

    // 关闭（close → closeFolderPicker → folderPickerOpen=false）
    await wrapper.get('[data-testid="probe-close-picker"]').trigger('click')
    expect(wrapper.get('[data-testid="probe-folder-picker-open"]').text()).toBe('false')

    // 取消关联：unlink → toggleFavorite（收藏在位时即移除）
    await wrapper.get('[data-testid="probe-unlink"]').trigger('click')
    expect(toggleFavorite).toHaveBeenCalledWith('/work/beta')

    wrapper.unmount()
  })

  it('缺陷B：compact 模式选会话（select / select-project-session）后关闭左抽屉；desktop 不关', async () => {
    const closeLeft = vi.fn()
    const compact = ref(true)

    vi.doMock('../sse', async () => {
      const actual = await vi.importActual<typeof import('../sse')>('../sse')
      return {
        ...actual,
        useSseAdapter(options: SseAdapterOptions): SseAdapter {
          const adapter: FakeAdapter = {
            options,
            state: {
              phase: 'idle', connected: false, attempt: 0, retryInMs: null,
              lastError: null, lastEventAt: null, epoch: null,
            },
            connect: vi.fn(),
            dispose: vi.fn(),
            subscribe: vi.fn(() => vi.fn()),
          }
          if (options.autoConnect === true) adapter.connect()
          return adapter
        },
      }
    })
    vi.doMock('../composables/useProjectFavorites', () => ({
      useProjectFavorites: () => ({ favorites: ref<string[]>([]), addFavorite: vi.fn() }),
    }))
    vi.doMock('../composables/useResourceQueries', () => ({
      useDirectories: () => ({ directories: ref([]), onResync: vi.fn() }),
    }))
    vi.doMock('../features/sessions/useSessionCommands', () => ({
      createSessionCommands: () => ({
        confirmation: ref(null), requestSubtree: vi.fn(), confirm: vi.fn(), cancel: vi.fn(),
        requestAbortSubtree: vi.fn(), rename: vi.fn(), create: vi.fn(),
      }),
    }))
    vi.doMock('../features/sessions/useSessionIndex', () => ({
      useSessionIndex: () => ({
        sessions: ref([]), projectGroups: ref([]), statuses: ref({}), activityByKey: ref({}),
        degraded: ref(false), partial: ref(false), hasMore: ref(false), loading: ref(false),
        error: ref(null), fullMerged: ref([]), compositeStatuses: ref(new Map()),
        topologyComplete: ref(true), refresh: vi.fn(), loadMore: vi.fn(), onDigest: vi.fn(),
        onResync: vi.fn(), updateLocalTitle: vi.fn(), childActivityOf: vi.fn(), rootSessionIDOf: vi.fn(() => null),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceControllers', () => ({
      WORKSPACE_CONTROLLERS: Symbol('workspace-controllers'),
      createWorkspaceControllers: () => ({
        errors: {}, workflow: { snapshot: ref({ visibleKeys: [], requests: {} }), refresh: vi.fn(async () => undefined) },
        chat: vi.fn(() => ({
          authorityMessages: ref([]), eventTarget: {}, setSessionTitle: vi.fn(),
          contextUsage: ref(null), lastRequestTokens: ref(null), todos: ref(null),
        })),
        find: vi.fn(() => null), dispose: vi.fn(),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceEventBridge', () => ({
      createWorkspaceEventDispatcher: () => Object.assign(vi.fn(), { dispose: vi.fn() }),
    }))
    vi.doMock('../features/workspace/useWorkspacePanes', () => ({
      useWorkspacePanes: () => ({
        compact, leftVisible: ref(true), rightVisible: ref(true), leftOpen: ref(true),
        rightOpen: ref(false), leftFloating: ref(false), rightFloating: ref(false),
        leftWidth: ref(280), rightWidth: ref(360), leftMin: 200, leftMax: 500,
        rightMin: 260, rightMax: 600, pinnedRight: ref(false), toggleLeft: vi.fn(),
        toggleRight: vi.fn(), togglePin: vi.fn(), closeFloats: vi.fn(), closeLeft,
        closeRight: vi.fn(), resizeLeft: vi.fn(), resizeRight: vi.fn(), commitLeft: vi.fn(),
        commitRight: vi.fn(), resetLeft: vi.fn(), resetRight: vi.fn(),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspacePresentation', () => ({
      useWorkspacePresentation: () => ({
        sse: ref({ connected: false, status: 'connecting' }),
        tokenDiagnostics: ref(null),
      }),
    }))
    vi.doMock('../features/workspace/useWorkspaceRightPaneRoute', () => ({
      useWorkspaceRightPaneRoute: () => ({ dispose: vi.fn() }),
    }))

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'workspace-empty', component: EmptyRoute },
        { path: '/s/:sessionId', name: 'session-chat', component: EmptyRoute },
      ],
    })
    await router.push('/')
    await router.isReady()
    const WorkspaceView = (await import('./WorkspaceView.vue')).default
    const LeftPaneProbe = defineComponent({
      name: 'LeftPaneProbe',
      template: `
        <div>
          <button type="button" data-testid="probe-select" @click="$emit('select', { id: 'one', directory: '/repo' })">select</button>
          <button type="button" data-testid="probe-select-project" @click="$emit('selectProjectSession', { id: 'two', directory: '/repo' })">select-project</button>
        </div>
      `,
    })
    const wrapper = mount(WorkspaceView, {
      global: {
        plugins: [router],
        stubs: {
          LeftPane: LeftPaneProbe, RightPane: true,
          WorkspaceLayout: { template: '<div><slot /><slot name="left" /><slot name="right" /></div>' },
          WorkspaceRouteOutlet: true, ConfirmDialog: true, DialogRoot: true, ToastHost: true,
        },
      },
    })
    await flushPromises()

    // compact（<768 抽屉态）：最近会话选择成功导航 + 关闭左抽屉（scrim 随之卸载）
    await wrapper.get('[data-testid="probe-select"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.params.sessionId).toBe('one')
    expect(closeLeft).toHaveBeenCalledTimes(1)

    // 项目分组里的会话行同路径（selectProjectSession）
    await wrapper.get('[data-testid="probe-select-project"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.params.sessionId).toBe('two')
    expect(closeLeft).toHaveBeenCalledTimes(2)

    // desktop（左栏常驻）：选择不触发抽屉关闭
    compact.value = false
    await flushPromises()
    await wrapper.get('[data-testid="probe-select"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.params.sessionId).toBe('one')
    expect(closeLeft).toHaveBeenCalledTimes(2)

    wrapper.unmount()
  })

  it('WorkspaceView scoped style 只使用现有设计 token', () => {
    const source = readFileSync('src/views/WorkspaceView.vue', 'utf8')

    expect(source).not.toMatch(/var\(--(?:text-muted|control-md|border|text)\)/)
    expect(source).toContain('var(--on-surface-variant)')
    expect(source).toContain('var(--control-height)')
    expect(source).toContain('var(--outline-variant)')
    expect(source).toContain('var(--on-surface)')
  })
})
