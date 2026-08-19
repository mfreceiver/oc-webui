import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import StatusSlot from './StatusSlot.vue'
import type { PermissionEntry, QuestionEntry } from '../../api/protocol'
import type { SessionStatusEntry } from '../../api/protocol'

// 用 stub 隔离子组件（PermissionCard/QuestionCard 自身测试覆盖其内部行为），
// 本套件只验证 §3.6 的 7 级（实现为 6 级，见偏差说明）优先级互斥链与事件转发。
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
const RunningPillStub = {
  name: 'RunningPill',
  props: ['active', 'label'],
  template: '<div data-testid="running-pill-stub" />',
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
        RunningPill: RunningPillStub,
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
    expect(w.find('[data-testid="running-pill-stub"]').exists()).toBe(false)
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
    expect(w.find('[data-testid="running-pill-stub"]').exists()).toBe(false)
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
    expect(w.find('[data-testid="status-retry"]').exists()).toBe(false)
    expect(w.find('[data-testid="running-pill-stub"]').exists()).toBe(false)
    await w.find('[data-testid="status-resend"]').trigger('click')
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
    expect(w.find('[data-testid="running-pill-stub"]').exists()).toBe(false)
    expect(w.find('[data-testid="status-connecting"]').exists()).toBe(false)
  })

  it('P5 Running：busy 或 streaming 显示 RunningPill，压过连接中', () => {
    const w = mountSlot({
      status: { type: 'busy' } as SessionStatusEntry,
      connecting: true,
    })
    expect(w.find('[data-testid="running-pill-stub"]').exists()).toBe(true)
    expect(w.find('[data-testid="status-connecting"]').exists()).toBe(false)
  })

  it('P6 Connecting：仅 connecting 时显示连接中', () => {
    const w = mountSlot({ connecting: true })
    expect(w.find('[data-testid="status-connecting"]').exists()).toBe(true)
    expect(w.find('[data-testid="running-pill-stub"]').exists()).toBe(false)
  })

  it('全空时不渲染任何状态位', () => {
    const w = mountSlot()
    expect(w.find('[data-testid="perm-stub"]').exists()).toBe(false)
    expect(w.find('[data-testid="question-stub"]').exists()).toBe(false)
    expect(w.find('[data-testid="status-last-error"]').exists()).toBe(false)
    expect(w.find('[data-testid="status-retry"]').exists()).toBe(false)
    expect(w.find('[data-testid="running-pill-stub"]').exists()).toBe(false)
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
