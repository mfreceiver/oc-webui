import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import StatusSlot from './StatusSlot.vue'
import type { PermissionEntry, QuestionEntry } from '../../api/protocol'
import type { SessionStatusEntry } from '../../api/protocol'

// 用 stub 隔离子组件（PermissionCard/QuestionCard 自身测试覆盖其内部行为），
// 本套件只验证 §3.6 的优先级互斥链与事件转发。Running 档的 RunningPill 已
// 移至 ChatComposer chip 行（见 ChatComposer.test.ts），本槽不渲染。
const PermissionCardStub = {
  name: 'PermissionCard',
  props: ['card', 'disabled', 'error'],
  emits: ['reply'],
  template: '<div data-testid="perm-stub" />',
}
const QuestionCardStub = {
  name: 'QuestionCard',
  props: ['card', 'disabled', 'error'],
  emits: ['reply', 'reject'],
  template: '<div data-testid="question-stub" />',
}

function makePermission(id = 'perm1'): PermissionEntry {
  return { id, sessionID: 's1', directory: '/d', permission: 'bash', patterns: [], always: [], metadata: {} }
}
function makeQuestion(id = 'q1'): QuestionEntry {
  return {
    id,
    sessionID: 's1',
    directory: '/d',
    questions: [{ question: '挑一个？', options: [{ label: 'A', description: '' }] }],
  }
}

function mountSlot(overrides: Record<string, unknown> = {}) {
  return mount(StatusSlot, {
    props: {
      questions: [],
      permissions: [],
      pendingKeys: [],
      actionErrors: {},
      staleNotice: false,
      status: null,
      sendError: '',
      connecting: false,
      streaming: false,
      ...overrides,
    },
    global: {
      stubs: {
        PermissionCard: PermissionCardStub,
        QuestionCard: QuestionCardStub,
      },
    },
  })
}

describe('StatusSlot 优先级互斥（§3.6）', () => {
  it('P1 Permission：permission 在时压过 question/错误/重试/运行', () => {
    const w = mountSlot({
      permissions: [makePermission()],
      questions: [makeQuestion()],
      sendError: 'boom',
      status: { type: 'retry', turn: 2 } as SessionStatusEntry,
      streaming: true,
      connecting: true,
    })
    expect(w.find('[data-testid="perm-stub"]').exists()).toBe(true)
    expect(w.find('[data-testid="question-stub"]').exists()).toBe(false)
    expect(w.find('[data-testid="status-last-error"]').exists()).toBe(false)
    expect(w.find('[data-testid="status-retry"]').exists()).toBe(false)
    expect(w.find('[data-testid="status-connecting"]').exists()).toBe(false)
  })

  it('P2 Question：无 permission 时压过错误/重试/运行', () => {
    const w = mountSlot({
      questions: [makeQuestion()],
      sendError: 'boom',
      status: { type: 'retry', turn: 1 } as SessionStatusEntry,
      streaming: true,
      connecting: true,
    })
    expect(w.find('[data-testid="question-stub"]').exists()).toBe(true)
    expect(w.find('[data-testid="status-last-error"]').exists()).toBe(false)
    expect(w.find('[data-testid="status-retry"]').exists()).toBe(false)
    expect(w.find('[data-testid="status-connecting"]').exists()).toBe(false)
  })

  it('P1 同类多卡垂直堆叠', () => {
    const w = mountSlot({
      permissions: [makePermission('p1'), makePermission('p2')],
    })
    expect(w.findAll('[data-testid="perm-stub"]')).toHaveLength(2)
  })

  it('P3 LastError：无卡时显示 sendError + 重发按钮，压过重试/运行', async () => {
    const w = mountSlot({
      sendError: '发送失败：网络断开',
      status: { type: 'busy' } as SessionStatusEntry,
      streaming: true,
      connecting: true,
    })
    const err = w.find('[data-testid="status-last-error"]')
    expect(err.exists()).toBe(true)
    expect(err.text()).toContain('发送失败：网络断开')
    // R6.1：字符串 LastError 横幅共享 banner-error / btn-mini
    expect(err.classes()).toContain('banner-error')
    expect(w.get('[data-testid="status-resend"]').classes()).toContain('btn-mini')
    expect(w.find('[data-testid="status-retry"]').exists()).toBe(false)
    await w.find('[data-testid="status-resend"]').trigger('click')
    expect(w.emitted('resend')).toHaveLength(1)
  })

  it('P3 兼容路径：status.lastError 为字符串时渲染实际错误内容（sendError 为空不得显示空文案）', async () => {
    const w = mountSlot({
      sendError: null,
      status: { type: 'idle', lastError: '上游失败' } as unknown as SessionStatusEntry,
    })
    const err = w.get('[data-testid="status-last-error"]')
    expect(err.text()).toContain('上游失败')
    expect(err.text()).not.toBe('发送失败：')
  })

  it('P3 digest 结构化 provider 错误显示文案、倒计时与详情，仍保留手动重发', async () => {
    const w = mountSlot({
      status: {
        type: 'busy',
        lastError: {
          code: 'provider_rate_limited',
          provider: 'openai',
          model: 'gpt-5.6',
          retryAfter: 2,
          quotaResetAt: '2026-08-21T12:00:00Z',
        },
      } as SessionStatusEntry,
    })
    const err = w.get('[data-testid="status-last-error"]')
    expect(err.text()).toContain('请求过于频繁，请稍后重试')
    expect(err.text()).toContain('2 秒后可重试')
    expect(w.find('[data-testid="provider-error-details"]').exists()).toBe(false)
    await w.get('[data-testid="provider-error-details-toggle"]').trigger('click')
    expect(w.get('[data-testid="provider-error-details"]').text()).toContain('openai')
    expect(w.get('[data-testid="provider-error-details"]').text()).toContain('gpt-5.6')
    await w.get('[data-testid="status-resend"]').trigger('click')
    expect(w.emitted('resend')).toHaveLength(1)
  })

  it('P4 Retry：status.type=retry 显示重试行（含 turn），压过运行/连接', () => {
    const w = mountSlot({
      status: { type: 'retry', turn: 3 } as SessionStatusEntry,
      streaming: true,
      connecting: true,
    })
    const retry = w.find('[data-testid="status-retry"]')
    expect(retry.exists()).toBe(true)
    expect(retry.text()).toContain('3')
    expect(w.find('[data-testid="status-connecting"]').exists()).toBe(false)
  })

  it('P5 Running：busy/streaming 不在本槽渲染（RunningPill 已移至 ChatComposer chip 行），仍压过连接中', () => {
    const w = mountSlot({
      status: { type: 'busy' } as SessionStatusEntry,
      connecting: true,
    })
    expect(w.find('[data-testid="status-connecting"]').exists()).toBe(false)
    expect(w.element.children).toHaveLength(0)
  })

  it('P6 Connecting：仅 connecting 时显示连接中', () => {
    const w = mountSlot({ connecting: true })
    expect(w.find('[data-testid="status-connecting"]').exists()).toBe(true)
  })

  it('全空时不渲染任何状态位', () => {
    const w = mountSlot()
    expect(w.find('[data-testid="perm-stub"]').exists()).toBe(false)
    expect(w.find('[data-testid="question-stub"]').exists()).toBe(false)
    expect(w.find('[data-testid="status-last-error"]').exists()).toBe(false)
    expect(w.find('[data-testid="status-retry"]').exists()).toBe(false)
    expect(w.find('[data-testid="status-connecting"]').exists()).toBe(false)
  })

  it('staleNotice 独立置顶细条（不占优先级位），可关闭', async () => {
    const w = mountSlot({
      staleNotice: true,
      permissions: [makePermission()],
    })
    const notice = w.find('[data-testid="stale-notice"]')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('已在其他端处理')
    // 卡片仍在（互斥链不受 staleNotice 影响）
    expect(w.find('[data-testid="perm-stub"]').exists()).toBe(true)
    // R6.1：stale 下划线按钮不挂 btn-mini（语义不同，保持原样）
    expect(w.get('[data-testid="stale-dismiss"]').classes()).not.toContain('btn-mini')
    await w.find('[data-testid="stale-dismiss"]').trigger('click')
    expect(w.emitted('dismissStaleNotice')).toHaveLength(1)
  })

  it('卡片事件透传：questionReply / questionReject / permissionReply', async () => {
    const w = mountSlot({
      questions: [makeQuestion()],
    })
    const q = w.findComponent(QuestionCardStub)
    await q.vm.$emit('reply', q.props('card'), [['A']])
    await q.vm.$emit('reject', q.props('card'))
    expect(w.emitted('questionReply')).toHaveLength(1)
    expect(w.emitted('questionReject')).toHaveLength(1)

    const w2 = mountSlot({ permissions: [makePermission()] })
    const p = w2.findComponent(PermissionCardStub)
    await p.vm.$emit('reply', p.props('card'), 'once')
    expect(w2.emitted('permissionReply')).toHaveLength(1)
  })
})

describe('StatusSlot：pendingKeys 禁用（PendingCards F4 迁移）', () => {
  const NUL = String.fromCharCode(0)

  it('pendingKeys 命中 cardKey 的卡片禁用，未命中不受影响', () => {
    const busy = makeQuestion('q-busy')
    const idle = makeQuestion('q-idle')
    const wrapper = mountSlot({
      questions: [busy, idle],
      pendingKeys: [`${busy.directory}${NUL}${busy.id}`],
    })
    const cards = wrapper.findAllComponents(QuestionCardStub)
    expect(cards).toHaveLength(2)
    expect(cards[0].props('disabled')).toBe(true)
    expect(cards[1].props('disabled')).toBe(false)
    wrapper.unmount()
  })

  it('permission 卡片同样按 pendingKeys 禁用', () => {
    const p = makePermission('p-busy')
    const wrapper = mountSlot({
      permissions: [p],
      pendingKeys: [`${p.directory}${NUL}${p.id}`],
    })
    expect(wrapper.findComponent(PermissionCardStub).props('disabled')).toBe(true)
    wrapper.unmount()
  })

  it('actionErrors 按键命中时透传卡片级错误', () => {
    const q = makeQuestion('q-err')
    const wrapper = mountSlot({
      questions: [q],
      actionErrors: { [`${q.directory}${NUL}${q.id}`]: '提交失败：409' },
    })
    expect(wrapper.findComponent(QuestionCardStub).props('error')).toBe('提交失败：409')
    wrapper.unmount()
  })
})

describe('T8（ux-batch-d #6）：子代理状态移至 composer 与拓扑不完整「?」', () => {
  it('busyChildCount>0 不再由本槽渲染；拓扑不完整仍显示「?」', () => {
    const wrapper = mountSlot({
      topologyIncomplete: true,
      sessionComposite: { selfBusy: false, busyChildCount: 3, busyChildTitleSamples: ['a'], busyChildOverflowCount: 0 },
    })
    expect(wrapper.find('[data-testid="status-subagents"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="status-topology-unknown"]').exists()).toBe(true)
  })

  it('selfBusy 时不显示拓扑「?」', () => {
    const wrapper = mountSlot({
      topologyIncomplete: true,
      sessionComposite: { selfBusy: true, busyChildCount: 2, busyChildTitleSamples: [], busyChildOverflowCount: 0 },
    })
    expect(wrapper.find('[data-testid="status-subagents"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="status-topology-unknown"]').exists()).toBe(false)
  })

  it('topologyIncomplete 且无次级行 → 独立「?」行（title 子任务列表不完整）', () => {
    const wrapper = mountSlot({ topologyIncomplete: true })
    const unknown = wrapper.find('[data-testid="status-topology-unknown"]')
    expect(unknown.exists()).toBe(true)
    expect(unknown.text()).toBe('?')
    expect(unknown.attributes('title')).toBe('子任务列表不完整')
    expect(wrapper.find('[data-testid="status-subagents"]').exists()).toBe(false)
  })

  it('topologyIncomplete + 子代理忙碌 → 仍渲染「?」（子代理 pill 已迁出）', () => {
    const wrapper = mountSlot({
      topologyIncomplete: true,
      sessionComposite: { selfBusy: false, busyChildCount: 1, busyChildTitleSamples: [], busyChildOverflowCount: 0 },
    })
    expect(wrapper.find('[data-testid="status-subagents"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="status-topology-unknown"]').exists()).toBe(true)
  })

  it('topologyComplete + 无 composite → 两者皆不渲染（已确认无子任务，无确定性 idle 语义泄漏）', () => {
    const wrapper = mountSlot({ topologyIncomplete: false })
    expect(wrapper.find('[data-testid="status-subagents"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="status-topology-unknown"]').exists()).toBe(false)
  })
})

describe('rev-sgpt B1 修复：composite selfBusy 驱动 Running（Connecting 压制）与「?」排除', () => {
  // RunningPill 不在本槽渲染（P5 契约）——showRunning 的可观测行为是压制「连接中」。
  const selfBusyComposite = {
    selfBusy: true,
    busyChildCount: 0,
    busyChildTitleSamples: [],
    busyChildOverflowCount: 0,
  }

  it('status=null + sessionComposite.selfBusy=true + connecting → Running 压制「连接中」；无子代理行、无「?」', () => {
    const wrapper = mountSlot({
      sessionComposite: selfBusyComposite,
      connecting: true,
      topologyIncomplete: true,
    })
    expect(wrapper.find('[data-testid="status-connecting"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="status-subagents"]').exists()).toBe(false)
    // effective self busy 在场时拓扑不完整也不得显示「?」（终审 B1 第 3 条）。
    expect(wrapper.find('[data-testid="status-topology-unknown"]').exists()).toBe(false)
  })

  it('status.type=idle + sessionComposite.selfBusy=true + connecting → 同断言（composite 权威源压过陈旧 idle）', () => {
    const wrapper = mountSlot({
      status: { type: 'idle' } as SessionStatusEntry,
      sessionComposite: selfBusyComposite,
      connecting: true,
      topologyIncomplete: true,
    })
    expect(wrapper.find('[data-testid="status-connecting"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="status-subagents"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="status-topology-unknown"]').exists()).toBe(false)
  })

  it('composite 在场且 selfBusy=false → composite 为准：陈旧 status.type=busy 不再压制「连接中」', () => {
    const wrapper = mountSlot({
      status: { type: 'busy' } as SessionStatusEntry,
      sessionComposite: {
        selfBusy: false,
        busyChildCount: 0,
        busyChildTitleSamples: [],
        busyChildOverflowCount: 0,
      },
      connecting: true,
    })
    expect(wrapper.find('[data-testid="status-connecting"]').exists()).toBe(true)
  })
})
