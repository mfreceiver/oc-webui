import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { PermissionEntry } from '../../../api/contracts'
import { WorkflowStore } from '../../../state/WorkflowStore'
import { workflowKey } from '../../../state/domain'
import { WORKSPACE_CONTROLLERS } from '../../workspace/useWorkspaceControllers'
import PermissionCardView from './PermissionCardView.vue'

const permission: PermissionEntry = {
  id: 'p1', sessionID: 's1', directory: '/repo', permission: 'bash',
  patterns: ['pnpm test'], metadata: { command: 'pnpm test' }, always: ['pnpm *'],
}

describe('PermissionCardView', () => {
  it.each([
    ['permission-once', 'once'],
    ['permission-always', 'always'],
    ['permission-deny', 'reject'],
  ] as const)('routes %s through replyPermission and disappears', async (testID, answer) => {
    const replyPermission = vi.fn().mockResolvedValue(undefined)
    const workflow = new WorkflowStore({ replyPermission })
    workflow.adoptPermissions({
      items: [permission], errors: [], authoritativeDirectories: ['/repo'], discoveryComplete: true,
    })
    const wrapper = mount(PermissionCardView, {
      props: { requestKey: workflowKey('permission', '/repo', 'p1') },
      global: { provide: { [WORKSPACE_CONTROLLERS as symbol]: { workflow } } },
    })

    await wrapper.get(`[data-testid="${testID}"]`).trigger('click')
    await flushPromises()
    expect(replyPermission).toHaveBeenCalledWith('s1', 'p1', answer, expect.objectContaining({ directory: '/repo' }))
    expect(wrapper.find('[data-testid="permission-card"]').exists()).toBe(false)
    workflow.dispose()
  })
})
