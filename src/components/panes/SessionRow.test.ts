import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { SessionSkeleton, SessionStatusEntry } from '../../api/protocol'
import SessionRow from './SessionRow.vue'

function makeSession(overrides: Partial<SessionSkeleton> = {}): SessionSkeleton {
  return {
    id: 'sess-abcdef123456',
    directory: '/home/mar/projects/foo',
    title: '修复登录问题',
    time: { updated: String(Date.now() - 60_000) },
    ...overrides,
  }
}

describe('SessionRow 徽标优先级（question/permission > retry > busy > 无）', () => {
  it('hasPending + retry + busy 同时成立时只显示待处理徽标', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession(),
        hasPending: true,
        status: { type: 'retry' } satisfies SessionStatusEntry,
      },
    })
    expect(wrapper.find('[data-testid="badge-pending"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="badge-retry"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(false)
  })

  it('hasPending + busy 时只显示待处理徽标', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession(),
        hasPending: true,
        status: { type: 'busy' } satisfies SessionStatusEntry,
      },
    })
    expect(wrapper.find('[data-testid="badge-pending"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(false)
  })

  it('无待处理时 retry 优先于 busy 的语义：retry 状态显示重试徽标', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession(),
        status: { type: 'retry' } satisfies SessionStatusEntry,
      },
    })
    expect(wrapper.find('[data-testid="badge-retry"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('重试中')
  })

  it('busy 状态显示 spinner 徽标', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession(),
        status: { type: 'busy' } satisfies SessionStatusEntry,
      },
    })
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="badge-busy"] .spinner').exists()).toBe(true)
  })

  it('idle / 无状态且无待处理时不显示任何徽标', () => {
    const idle = mount(SessionRow, {
      props: { session: makeSession(), status: { type: 'idle' } satisfies SessionStatusEntry },
    })
    expect(idle.find('[data-testid="badge-pending"]').exists()).toBe(false)
    expect(idle.find('[data-testid="badge-retry"]').exists()).toBe(false)
    expect(idle.find('[data-testid="badge-busy"]').exists()).toBe(false)

    const bare = mount(SessionRow, { props: { session: makeSession() } })
    expect(bare.find('.session-row__badge').exists()).toBe(false)
  })
})

describe('SessionRow 行内容与事件', () => {
  it('标题缺省时回退 id 前 8 位', () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession({ title: undefined }) },
    })
    expect(wrapper.find('.session-row__title').text()).toBe('sess-abc')
  })

  it('点击 emit select 且携带 id 与 directory', async () => {
    const session = makeSession()
    const wrapper = mount(SessionRow, { props: { session } })
    await wrapper.get('[data-testid="session-select"]').trigger('click')
    const events = wrapper.emitted('select')
    expect(events).toHaveLength(1)
    expect(events![0]).toEqual([{ id: session.id, directory: session.directory }])
  })

  it('使用非交互 wrapper + 独立选择/菜单按钮，菜单点击不触发 select', async () => {
    const wrapper = mount(SessionRow, { props: { session: makeSession() } })
    expect(wrapper.element.tagName).toBe('DIV')
    expect(wrapper.findAll('button')).toHaveLength(2)
    await wrapper.get('[data-testid="session-menu-trigger"]').trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
    expect(document.body.querySelector('[data-testid="session-action-menu"]')).not.toBeNull()
    wrapper.unmount()
  })

  it('busy 时显示行内 spinner 并禁用菜单按钮', () => {
    const wrapper = mount(SessionRow, { props: { session: makeSession(), busy: true } })
    expect(wrapper.find('[data-testid="session-operation-spinner"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="session-menu-trigger"]').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('抽屉关闭时关闭已打开的动作菜单', async () => {
    const wrapper = mount(SessionRow, {
      attachTo: document.body,
      props: { session: makeSession(), drawerOpen: true },
    })
    await wrapper.get('[data-testid="session-menu-trigger"]').trigger('click')
    expect(document.body.querySelector('[data-testid="session-action-menu"]')).not.toBeNull()
    await wrapper.setProps({ drawerOpen: false })
    expect(document.body.querySelector('[data-testid="session-action-menu"]')).toBeNull()
    wrapper.unmount()
  })

  it('副标题包含目录 basename', () => {
    const wrapper = mount(SessionRow, { props: { session: makeSession() } })
    expect(wrapper.find('.session-row__subtitle').text()).toContain('foo')
  })
})
