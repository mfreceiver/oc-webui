import { beforeEach, describe, expect, it } from 'vitest'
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
