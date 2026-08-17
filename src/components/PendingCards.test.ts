// PendingCards 壳纯展示测试（Wave3）：props 渲染 + 子卡片事件原样转发。
// 不 mock 子组件——QuestionCard/PermissionCard 各有自己的测试，这里走真
// 转发链路（点子组件按钮 → 壳 emits 上抛整张 card + 参数）。
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import PendingCards from './PendingCards.vue'
import type { PermissionEntry, QuestionEntry } from '../api/protocol'

const QUESTION: QuestionEntry = {
  id: 'q-1',
  sessionID: 'sess-q',
  directory: '/p/alpha',
  questions: [
    {
      question: '继续执行吗？',
      header: '确认',
      options: [{ label: '继续' }, { label: '停止', description: '终止当前操作' }],
    },
  ],
}

const PERMISSION: PermissionEntry = {
  id: 'p-1',
  sessionID: 'sess-p',
  directory: '/p/beta',
  permission: 'bash',
  patterns: ['rm -rf *'],
  metadata: { command: 'rm -rf /tmp/x' },
  always: [],
}

function mountCards(overrides: Partial<InstanceType<typeof PendingCards>['$props']> = {}) {
  return mount(PendingCards, {
    props: {
      questions: [QUESTION],
      permissions: [PERMISSION],
      ...overrides,
    },
  })
}

describe('PendingCards 壳（纯展示 + 事件转发）', () => {
  it('渲染 question 与 permission 卡片', () => {
    const w = mountCards()
    const q = w.findAll('[data-testid="question-card"]')
    const p = w.findAll('[data-testid="permission-card"]')
    expect(q).toHaveLength(1)
    expect(p).toHaveLength(1)
    expect(q[0].text()).toContain('/p/alpha')
    expect(p[0].text()).toContain('/p/beta')
    expect(w.find('[data-testid="pending-empty"]').exists()).toBe(false)
  })

  it('空态：无卡片且不 loading → 「暂无待办」', () => {
    const w = mountCards({ questions: [], permissions: [] })
    expect(w.get('[data-testid="pending-empty"]').text()).toBe('暂无待办')
  })

  it('loading 态显示刷新中（且不显示空态）', () => {
    const w = mountCards({ questions: [], permissions: [], loading: true })
    expect(w.get('[data-testid="pending-loading"]').text()).toBe('刷新中…')
    expect(w.find('[data-testid="pending-empty"]').exists()).toBe(false)
  })

  it('失效待办提示行可见且可关闭', async () => {
    const w = mountCards({ staleNotice: true })
    expect(w.get('[data-testid="pending-stale"]').text()).toContain('一条待办已失效')
    await w.get('[data-testid="pending-stale"] button').trigger('click')
    expect(w.emitted('dismissStaleNotice')).toEqual([[]])
  })

  it('error / directoryErrors 逐项可见；actionErrors per-card 下传（N2）', () => {
    const w = mountCards({
      error: 'questions：拉取失败',
      directoryErrors: [{ directory: '/p/gamma', code: 'dir_unreachable' }],
      actionErrors: { '/p/alpha\u0000q-1': '提交回答失败：HTTP 500' },
    })
    expect(w.get('[data-testid="pending-error"]').text()).toBe('questions：拉取失败')
    expect(w.get('[data-testid="pending-dir-errors"]').text()).toContain('/p/gamma')
    expect(w.get('[data-testid="pending-dir-errors"]').text()).toContain('dir_unreachable')
    // 错误贴在对应卡片动作区（question 卡），未命中键的 permission 卡无错误
    expect(w.get('[data-testid="question-card"] [data-testid="card-action-error"]').text()).toBe(
      '提交回答失败：HTTP 500',
    )
    expect(w.find('[data-testid="permission-card"] [data-testid="card-action-error"]').exists()).toBe(false)
  })

  it('转发 questionReply：选「继续」提交 → 整张 card + answers 上抛', async () => {
    const w = mountCards()
    await w.get('input[type="radio"]').setValue(true)
    await w.get('[data-testid="q-submit"]').trigger('click')
    expect(w.emitted('questionReply')).toEqual([[QUESTION, [['继续']]]])
  })

  it('转发 questionReject', async () => {
    const w = mountCards()
    await w.get('[data-testid="q-reject"]').trigger('click')
    expect(w.emitted('questionReject')).toEqual([[QUESTION]])
  })

  it('转发 permissionReply：允许一次 → card + value，无 message', async () => {
    const w = mountCards()
    await w.get('[data-testid="p-once"]').trigger('click')
    expect(w.emitted('permissionReply')).toEqual([[PERMISSION, 'once', undefined]])
  })

  it('转发 permissionReply：两段式拒绝携带说明文本', async () => {
    const w = mountCards()
    await w.get('[data-testid="p-reject"]').trigger('click') // 第一次：展开表单
    await w.get('[data-testid="p-message"]').setValue('危险操作')
    await w.get('[data-testid="p-reject-confirm"]').trigger('click')
    expect(w.emitted('permissionReply')).toEqual([[PERMISSION, 'reject', '危险操作']])
  })

  it('F4 pendingKeys：命中键的卡片按钮/输入禁用，未命中卡片不受限；点击禁用按钮不 emit', async () => {
    // QUESTION 在 /p/alpha（键命中），PERMISSION 在 /p/beta（未命中）
    const w = mountCards({ pendingKeys: ['/p/alpha\u0000q-1'] })
    expect(w.get('[data-testid="q-submit"]').attributes('disabled')).toBeDefined()
    expect(w.get('[data-testid="q-reject"]').attributes('disabled')).toBeDefined()
    expect(w.get('[data-testid="q-custom-0"]').attributes('disabled')).toBeDefined()
    // 命中卡片标记 data-pending
    expect(w.get('[data-testid="question-card"]').attributes('data-pending')).toBe('true')
    // 未命中卡片的按钮保持可用且无标记
    expect(w.get('[data-testid="p-once"]').attributes('disabled')).toBeUndefined()
    expect(w.get('[data-testid="p-reject"]').attributes('disabled')).toBeUndefined()
    expect(w.get('[data-testid="permission-card"]').attributes('data-pending')).toBeUndefined()
    // 禁用按钮点击不触发转发（组件入口亦有 disabled 守卫双保险）
    await w.get('[data-testid="q-reject"]').trigger('click')
    expect(w.emitted('questionReject')).toBeUndefined()
    await w.get('[data-testid="p-once"]').trigger('click')
    expect(w.emitted('permissionReply')).toEqual([[PERMISSION, 'once', undefined]])
  })
})
