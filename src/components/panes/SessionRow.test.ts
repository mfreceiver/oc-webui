import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { SessionSkeletonV4 } from '../../api/contracts'
import SessionRow from './SessionRow.vue'

const session: SessionSkeletonV4 = {
  id: 's1', directory: '/repo', parentID: null, projectID: null, title: '会话', agent: null,
  model: null, time: { created: 1, updated: 1, archived: null }, summary: null,
  tokens_input: null, tokens_output: null, tokens_reasoning: null, tokens_cache_read: null,
  tokens_cache_write: null, revert: null, partial: false, degraded: false,
}

describe('SessionRow', () => {
  it('busy 会话使用稳定状态点，操作中仍只有一个网络圆环', () => {
    const wrapper = mount(SessionRow, {
      props: { session, status: { type: 'busy' }, busy: true },
      global: { stubs: { SessionActionMenu: true } },
    })

    expect(wrapper.get('[data-testid="badge-busy"]').find('.session-row__busy-dot').exists()).toBe(true)
    expect(wrapper.get('[data-testid="badge-busy"]').find('.spinner').exists()).toBe(false)
    expect(wrapper.findAll('.spinner')).toHaveLength(1)
  })

  it('unknown 仅在上游明确传入 topology degraded 标志时出现', async () => {
    const wrapper = mount(SessionRow, {
      props: { session, topologyIncomplete: false },
      global: { stubs: { SessionActionMenu: true } },
    })
    expect(wrapper.find('[data-testid="badge-unknown"]').exists()).toBe(false)

    await wrapper.setProps({ topologyIncomplete: true })
    expect(wrapper.find('[data-testid="badge-unknown"]').exists()).toBe(true)
  })
})
