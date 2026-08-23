// LinkProjectDialog 单测（redesign §2.4）：打开时 getDirectories() 过滤已收藏，
// 行 = 色点 + basename + 完整路径 + rootSessionCount；点击 = 幂等收藏并关闭；
// 空态「没有更多可关联的项目」；错误态带重试。
// 与 LeftPane 实际用法一致：组件常驻挂载（open=false），靠 open 切换触发加载。
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DirectoryEntry } from '../../api/contracts'
import { listDirectories } from '../../api/resources/files'
import { __resetFavoritesFromStorage, useProjectFavorites } from '../../composables/useProjectFavorites'
import LinkProjectDialog from './LinkProjectDialog.vue'

vi.mock('../../api/resources/files', () => ({ listDirectories: vi.fn() }))

beforeEach(() => {
  localStorage.clear()
  __resetFavoritesFromStorage()
  vi.mocked(listDirectories).mockReset().mockResolvedValue({ items: [], discoveryComplete: true })
})

afterEach(() => {
  document.body.innerHTML = ''
})

function mountDialog(): VueWrapper {
  return mount(LinkProjectDialog, {
    attachTo: document.body,
    props: { open: false },
    global: { stubs: { Teleport: true } },
  })
}

describe('LinkProjectDialog', () => {
  it('open=false 不渲染弹层、不拉取目录', () => {
    const wrapper = mountDialog()
    expect(wrapper.find('.dialog').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
    expect(listDirectories).not.toHaveBeenCalled()
  })

  it('标题栏右端先提供浏览目录选取，再提供关闭；浏览只发出切换事件', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })

    expect(wrapper.get('.dialog__title').text()).toBe('关联项目')
    expect(wrapper.get('[data-testid="link-project-browse"]').attributes('aria-label')).toBe('浏览目录选取')
    expect(wrapper.get('[data-testid="link-project-close"]').attributes('aria-label')).toBe('关闭')

    await wrapper.get('[data-testid="link-project-browse"]').trigger('click')
    expect(wrapper.emitted('browseDirectory')).toHaveLength(1)
    expect(wrapper.emitted('close')).toBeUndefined()

    await wrapper.get('[data-testid="link-project-close"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('切 open=true 拉取目录：加载中 spinner 文案，成功后渲染 basename/完整路径/会话数', async () => {
    let resolveDirs!: (v: DirectoryEntry[]) => void
    vi.mocked(listDirectories).mockReturnValue(
      new Promise((resolve) => {
        resolveDirs = (items) => resolve({ items, discoveryComplete: true })
      }),
    )
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    expect(listDirectories).toHaveBeenCalledTimes(1)
    expect(wrapper.get('.dialog__state').text()).toContain('加载目录')

    resolveDirs([
      { directory: '/work/alpha', rootSessionCount: 3 },
      { directory: '/work/beta' },
    ])
    await flushPromises()
    const rows = wrapper.findAll('.dialog__row')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.text()).toContain('alpha')
    expect(rows[0]!.text()).toContain('/work/alpha')
    expect(rows[0]!.text()).toContain('3 会话')
    expect(rows[0]!.find('.dialog__dot').exists()).toBe(true)
    expect(rows[1]!.text()).toContain('beta')
    expect(rows[1]!.text()).not.toContain('会话') // rootSessionCount 缺省不渲染计数
  })

  it('计数口径与关联后展示对齐：优先活跃数；全归档目录标注「N 会话已归档」', async () => {
    vi.mocked(listDirectories).mockResolvedValue({ items: [
      { directory: '/work/mixed', rootSessionCount: 5, activeRootSessionCount: 2 },
      { directory: '/home/mar/personal_projects/apapi', rootSessionCount: 3, activeRootSessionCount: 0, archivedOnly: true },
      { directory: '/work/active-only', rootSessionCount: 4, activeRootSessionCount: 4 },
      { directory: '/work/zero', rootSessionCount: 0, activeRootSessionCount: 0 },
    ], discoveryComplete: true })
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    await flushPromises()
    const rows = wrapper.findAll('.dialog__row')
    expect(rows[0]!.text()).toContain('2 会话')
    expect(rows[0]!.text()).not.toContain('已归档')
    expect(rows[1]!.text()).toContain('3 会话已归档')
    expect(rows[2]!.text()).toContain('4 会话')
    expect(rows[3]!.text()).toContain('0 会话')
  })

  it('候选过滤已收藏目录（normalize 键比较，同键不同形态同样视为已收藏）', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/work/alpha']))
    __resetFavoritesFromStorage()
    vi.mocked(listDirectories).mockResolvedValue({ items: [
      { directory: '/work/alpha' },
      { directory: '/work/beta' },
      { directory: '/work/alpha/' },
    ], discoveryComplete: true })
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    await flushPromises()
    const rows = wrapper.findAll('.dialog__row')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.text()).toContain('/work/beta')
  })

  it('没有可关联目录时空态文案', async () => {
    vi.mocked(listDirectories).mockResolvedValue({ items: [], discoveryComplete: true })
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(wrapper.get('.dialog__state').text()).toBe('没有更多可关联的项目')
  })

  it('加载失败显示错误文案，重试成功后恢复列表', async () => {
    vi.mocked(listDirectories)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ items: [{ directory: '/work/beta' }], discoveryComplete: true })
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(wrapper.get('.dialog__state--error').text()).toContain('目录加载失败：network down')

    await wrapper.get('.dialog__retry').trigger('click')
    await flushPromises()
    expect(listDirectories).toHaveBeenCalledTimes(2)
    expect(wrapper.findAll('.dialog__row')).toHaveLength(1)
  })

  it('点击行：addFavorite 入收藏并 emit linked(directory) + close', async () => {
    vi.mocked(listDirectories).mockResolvedValue({ items: [{ directory: '/work/beta' }], discoveryComplete: true })
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    await flushPromises()
    await wrapper.get('.dialog__row').trigger('click')
    expect(useProjectFavorites().favorites.value).toEqual(['/work/beta'])
    expect(wrapper.emitted('linked')).toEqual([['/work/beta']])
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('open=true 直接挂载也立即拉取目录（watch immediate 兜底）', async () => {
    const wrapper = mount(LinkProjectDialog, {
      attachTo: document.body,
      props: { open: true },
      global: { stubs: { Teleport: true } },
    })
    expect(listDirectories).toHaveBeenCalledTimes(1)
    await flushPromises()
    expect(wrapper.find('.dialog__state--error').exists()).toBe(false)
  })

  it('点击遮罩空白处仅 emit close（不收藏、不 emit linked）', async () => {
    vi.mocked(listDirectories).mockResolvedValue({ items: [{ directory: '/work/beta' }], discoveryComplete: true })
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    await flushPromises()
    await wrapper.get('.dialog-overlay').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.emitted('linked')).toBeUndefined()
    expect(useProjectFavorites().favorites.value).toEqual([])
  })
})
