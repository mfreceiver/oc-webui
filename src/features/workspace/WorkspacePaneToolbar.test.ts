import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import WorkspacePaneToolbar from './WorkspacePaneToolbar.vue'
import { WORKSPACE_PANE_CONTROLLER } from './useWorkspacePaneController'

describe('WorkspacePaneToolbar', () => {
  it('routes visible left and right controls through the workspace pane controller', async () => {
    const toggleLeft = vi.fn()
    const toggleRight = vi.fn()
    const wrapper = mount(WorkspacePaneToolbar, {
      props: { title: 'session-1' },
      global: { provide: { [WORKSPACE_PANE_CONTROLLER as symbol]: { toggleLeft, toggleRight } } },
    })

    await wrapper.get('[aria-label="切换左栏"]').trigger('click')
    await wrapper.get('[aria-label="上下文用量不可用，查看会话信息"]').trigger('click')

    expect(toggleLeft).toHaveBeenCalledOnce()
    expect(toggleRight).toHaveBeenCalledOnce()
  })
})
