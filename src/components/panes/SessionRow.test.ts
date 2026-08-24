import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
// @ts-ignore - source-contract checks run in Vitest's Node environment.
import { readFileSync } from 'node:fs'
import type { SessionSkeletonV4 } from '../../api/contracts'
import type { CompositeStatus, SessionListStatus } from '../../features/sessions/sessionIndexStore'
import SessionRow from './SessionRow.vue'

const sessionRowSource = readFileSync('src/components/panes/SessionRow.vue', 'utf8')

const session: SessionSkeletonV4 = {
  id: 's1', directory: '/repo', parentID: null, projectID: null, title: '会话', agent: null,
  model: null, time: { created: 1, updated: 1, archived: null }, summary: null,
  tokens_input: null, tokens_output: null, tokens_reasoning: null, tokens_cache_read: null,
  tokens_cache_write: null, revert: null, partial: false, degraded: false,
}

const idleComposite: CompositeStatus = {
  selfBusy: false,
  busyChildCount: 0,
  busyChildTitleSamples: [],
  busyChildOverflowCount: 0,
}

function mountRow(props: Partial<{
  status: SessionListStatus | null
  hasPending: boolean
  busy: boolean
  actionPending: boolean
  compact: boolean
  composite: CompositeStatus
  topologyIncomplete: boolean
}> = {}) {
  return mount(SessionRow, {
    props: { session, ...props },
    global: { stubs: { SessionActionMenu: true } },
  })
}

describe('SessionRow', () => {
  const badgeCases: Array<{
    name: string
    props: Parameters<typeof mountRow>[0]
    expected: 'pending' | 'retry' | 'busy'
  }> = [
    {
      name: '仅 pending 显示待处理徽标',
      props: { hasPending: true },
      expected: 'pending',
    },
    {
      name: '非 busy 时维持 pending 高于 retry',
      props: { hasPending: true, status: { type: 'retry' } },
      expected: 'pending',
    },
    {
      name: 'status busy 抑制 pending 并显示运行动画',
      props: { hasPending: true, status: { type: 'busy' } },
      expected: 'busy',
    },
    {
      name: 'composite selfBusy 抑制 pending 并显示运行动画',
      props: { hasPending: true, composite: { ...idleComposite, selfBusy: true } },
      expected: 'busy',
    },
    {
      name: 'composite 子树 busy 抑制 pending 并显示运行动画',
      props: {
        hasPending: true,
        composite: { ...idleComposite, busyChildCount: 1, busyChildTitleSamples: ['子任务'] },
      },
      expected: 'busy',
    },
    {
      name: 'retry 保持高于 composite busy',
      props: {
        hasPending: true,
        status: { type: 'retry' },
        composite: { ...idleComposite, selfBusy: true },
      },
      expected: 'retry',
    },
    {
      name: 'composite idle 仍是权威状态并保留 pending',
      props: { hasPending: true, status: { type: 'busy' }, composite: idleComposite },
      expected: 'pending',
    },
  ]

  for (const { name, props, expected } of badgeCases) {
    it(name, () => {
      const wrapper = mountRow(props)

      for (const badge of ['pending', 'retry', 'busy'] as const) {
        expect(wrapper.find(`[data-testid="badge-${badge}"]`).exists()).toBe(badge === expected)
      }
      expect(wrapper.find('[data-testid="badge-busy-spinner"]').exists()).toBe(expected === 'busy')
      if (expected === 'busy') {
        expect(wrapper.get('[data-testid="badge-busy-spinner"]').classes()).toContain('spinner')
      }
    })
  }

  it('运行状态即使收到旧 busy prop 也只显示一个状态 spinner', () => {
    const wrapper = mountRow({ status: { type: 'busy' }, busy: true })

    expect(wrapper.get('[data-testid="badge-busy-spinner"]').classes()).toContain('spinner')
    expect(wrapper.find('[data-testid="session-operation-spinner"]').exists()).toBe(false)
    expect(wrapper.findAll('.spinner')).toHaveLength(1)
  })

  it('仅 actionPending 显示行操作 spinner', () => {
    const wrapper = mountRow({ actionPending: true })

    expect(wrapper.find('[data-testid="badge-busy-spinner"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="session-operation-spinner"]').classes()).toContain('spinner')
    expect(wrapper.findAll('.spinner')).toHaveLength(1)
  })

  it('unknown 仅在上游明确传入 topology degraded 标志时出现', async () => {
    const wrapper = mountRow({ topologyIncomplete: false })
    expect(wrapper.find('[data-testid="badge-unknown"]').exists()).toBe(false)

    await wrapper.setProps({ topologyIncomplete: true })
    expect(wrapper.find('[data-testid="badge-unknown"]').exists()).toBe(true)
  })

  it('deleted the redundant status dot — source must not contain session-row__status-dot', () => {
    expect(sessionRowSource).not.toContain('session-row__status-dot')
  })
})
