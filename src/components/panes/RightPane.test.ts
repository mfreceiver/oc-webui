import { beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h, type PropType } from 'vue'
import { mount } from '@vue/test-utils'
import RightPane from './RightPane.vue'
import { useRightPane } from '../../composables/useRightPane'
import { directoryColor } from '../../composables/useDirectoryColor'
import type { SessionSkeletonV4 } from '../../api/contracts'

const mockSession: SessionSkeletonV4 = {
  id: 'sess-1',
  directory: '/work',
  parentID: null,
  projectID: null,
  title: '测试会话',
  agent: null,
  model: null,
  time: { created: 1, updated: 1, archived: null },
  summary: null,
  tokens_input: null,
  tokens_output: null,
  tokens_reasoning: null,
  tokens_cache_read: null,
  tokens_cache_write: null,
  revert: null,
  partial: false,
  degraded: false,
}

function mountPane() {
  return mount(RightPane, {
    props: {
      sessionId: 'sess-1',
      directory: '/work',
      wireVersion: 3,
      session: mockSession,
      messages: [],
      contextMessages: [],
      providers: [],
      // 旧接口兼容到实现迁移前；新组件会忽略这些多余 props。
      sessionStatus: null,
      messageCount: 0,
      sse: { connected: false, status: 'connecting', lastHeartbeatAt: null, heartbeatCount: 0, lastError: null, frames: [] },
      tokenDiagnostics: null,
      favorites: [],
      directories: null,
      statuses: {},
      contextUsage: null,
    },
    global: {
      stubs: {
        FilesTab: true,
        DiffTab: true,
        ContextTab: true,
      },
    },
  })
}

beforeEach(() => {
  const pane = useRightPane()
  pane.tab.value = 'context'
  pane.fileRequest.value = null
})

describe('RightPane：tab 顺序', () => {
  it('按 [上下文][文件][Diff] 顺序渲染', () => {
    const wrapper = mountPane()
    expect(wrapper.findAll('[role="tab"]').map((tab) => tab.text())).toEqual(['会话信息', '文件', 'Diff'])
  })

  it('当前会话目录的 hash 色注入 tab 指示线，缺省时 CSS 回退 primary', () => {
    const wrapper = mountPane()
    expect(wrapper.get('[data-testid="right-pane"]').attributes('style')).toContain(
      `--right-pane-directory-color: ${directoryColor('/work')}`,
    )
    expect(wrapper.html()).toContain('right-pane__tab--active')
  })

  it('active tab 指示线消费注入色并保留 primary fallback（源码契约）', async () => {
    const source = await import('./RightPane.vue?raw')
    expect(source.default).toMatch(
      /border-bottom-color:\s*var\(--right-pane-directory-color, var\(--primary\)\);/,
    )
  })

  it('三个 tab 均分整个标题条宽度（flex:1 + 宽度自适应，源码契约）', async () => {
    const source = await import('./RightPane.vue?raw')
    expect(source.default).toMatch(/\.right-pane__tab\s*\{[^}]*flex:\s*1/)
    expect(source.default).toMatch(/\.right-pane__tabs\s*\{[^}]*gap:\s*0/)
  })
})

describe('RightPane：上下文投影透传', () => {
  it('把上下文用量、最近请求 token 与 todo 快照完整传给 ContextTab', () => {
    const contextUsage = { tokens: { total: 31_500 }, limit: 120_000, estimated: false }
    const lastRequestTokens = {
      tokens: { total: 31_500, input: 20_000 },
      model: 'gpt-5',
      providerID: 'openai',
      agent: 'build',
    }
    const todos = { items: [{ content: '接通右栏', status: 'in_progress' }], completed: 0 }
    const contextTab = defineComponent({
      props: ['contextUsage', 'lastRequestTokens', 'todos'],
      setup(props) {
        return () => h('div', {
          'data-testid': 'context-projection-probe',
          'data-usage': JSON.stringify(props.contextUsage),
          'data-request': JSON.stringify(props.lastRequestTokens),
          'data-todos': JSON.stringify(props.todos),
        })
      },
    })
    const wrapper = mount(RightPane, {
      props: {
        sessionId: 'sess-1',
        directory: '/work',
        session: mockSession,
        messages: [],
        contextUsage,
        lastRequestTokens,
        todos,
      },
      global: { stubs: { FilesTab: true, DiffTab: true, ContextTab: contextTab } },
    })
    const probe = wrapper.get('[data-testid="context-projection-probe"]')
    expect(JSON.parse(probe.attributes('data-usage') ?? '')).toEqual(contextUsage)
    expect(JSON.parse(probe.attributes('data-request') ?? '')).toEqual(lastRequestTokens)
    expect(JSON.parse(probe.attributes('data-todos') ?? '')).toEqual(todos)
  })
})

/* ------------------------------------------------------------------------- *
 * T2（ux-batch-d Task 2 / #12）：toast variant 贯通——ContextTab 双参
 * （message, variant）经 RightPane 转发不得丢第二参数。
 * ------------------------------------------------------------------------- */
describe('RightPane：ContextTab toast 双参转发（T2-C4）', () => {
  /** 点击后 emit('toast','x',variant) 的 ContextTab 替身。 */
  function toastStub(variant: 'success' | 'error') {
    return defineComponent({
      props: {
        session: { type: null as unknown as PropType<unknown>, required: false },
      },
      emits: ['toast'],
      setup(_, { emit }) {
        return () =>
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'stub-fire',
              onClick: () => emit('toast', 'x', variant),
            },
            'fire',
          )
      },
    })
  }

  function mountWithStub(variant: 'success' | 'error') {
    return mount(RightPane, {
      props: {
        sessionId: 'sess-1',
        directory: '/work',
        session: mockSession,
        messages: [],
        contextMessages: [],
        providers: [],
        contextUsage: null,
      },
      global: {
        stubs: {
          FilesTab: true,
          DiffTab: true,
          ContextTab: toastStub(variant),
        },
      },
    })
  }

  it.each([
    ['success', ['x', 'success']],
    ['error', ['x', 'error']],
  ] as const)('variant=%s：第二参数完整转发到上层 emit', async (variant, expected) => {
    const wrapper = mountWithStub(variant)
    await wrapper.get('[data-testid="stub-fire"]').trigger('click')
    expect(wrapper.emitted('toast')?.[0]).toEqual(expected)
  })
})

/* ------------------------------------------------------------------------- *
 * B2 几何批：右栏 pin（固定）按钮——浮窗态「固定」/dock 态「取消固定」。
 * ------------------------------------------------------------------------- */
describe('RightPane：pin 按钮（B2）', () => {
  function mountPin(props: { pin?: 'float' | 'dock' | null; pinned?: boolean }) {
    return mount(RightPane, {
      props: {
        sessionId: 'sess-1',
        directory: '/work',
        session: mockSession,
        messages: [],
        contextMessages: [],
        providers: [],
        contextUsage: null,
        ...props,
      },
      global: {
        stubs: { FilesTab: true, DiffTab: true, ContextTab: true },
      },
    })
  }

  it('pin=null（默认/one 档抽屉）：不渲染按钮', () => {
    const wrapper = mountPin({})
    expect(wrapper.find('[data-testid="rightpane-pin"]').exists()).toBe(false)
  })

  it('浮窗态（pin=float）：渲染「固定右栏」按钮，点击 emit togglePin', async () => {
    const wrapper = mountPin({ pin: 'float', pinned: false })
    const btn = wrapper.get('[data-testid="rightpane-pin"]')
    expect(btn.attributes('aria-label')).toBe('固定右栏')
    await btn.trigger('click')
    expect(wrapper.emitted('togglePin')).toHaveLength(1)
  })

  it('dock 态已固定（pin=dock, pinned）：aria-label「取消固定右栏」+ active 态样式钩子', async () => {
    const wrapper = mountPin({ pin: 'dock', pinned: true })
    const btn = wrapper.get('[data-testid="rightpane-pin"]')
    expect(btn.attributes('aria-label')).toBe('取消固定右栏')
    expect(btn.classes()).toContain('right-pane__pin--active')
    await btn.trigger('click')
    expect(wrapper.emitted('togglePin')).toHaveLength(1)
  })

  it('浮窗态已 pin（无处可 dock 时）：显示「取消固定右栏」', () => {
    const wrapper = mountPin({ pin: 'float', pinned: true })
    expect(wrapper.get('[data-testid="rightpane-pin"]').attributes('aria-label')).toBe('取消固定右栏')
  })

  it('按钮收束在 tabs 行尾（不与 tab 均分冲突，源码契约）', async () => {
    const source = await import('./RightPane.vue?raw')
    expect(source.default).toMatch(/\.right-pane__pin\s*\{[^}]*flex:\s*0 0 auto/)
    expect(source.default).toMatch(/\.right-pane__tab\s*\{[^}]*flex:\s*1/)
  })
})
