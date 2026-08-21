import { beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h, type PropType } from 'vue'
import { mount } from '@vue/test-utils'
import RightPane from './RightPane.vue'
import { useRightPane } from '../../composables/useRightPane'

function mountPane() {
  return mount(RightPane, {
    props: {
      sessionId: 'sess-1',
      directory: '/work',
      mode: 'v3',
      wireVersion: 3,
      session: { id: 'sess-1', directory: '/work' },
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
        session: { id: 'sess-1', directory: '/work' },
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
