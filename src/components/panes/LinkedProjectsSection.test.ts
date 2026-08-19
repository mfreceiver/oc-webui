import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import LinkedProjectsSection from './LinkedProjectsSection.vue'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('LinkedProjectsSection：Link 双入口', () => {
  it('加号打开双入口菜单并分别发出会话目录/文件夹浏览事件', async () => {
    const wrapper = mount(LinkedProjectsSection, {
      attachTo: document.body,
      props: {
        collapsed: false,
        favorites: [],
        directories: [],
      },
      global: { stubs: { Teleport: true } },
    })
    await wrapper.get('[data-testid="link-project-menu-trigger"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[role="menuitem"]')).toHaveLength(2)
    await wrapper.get('[data-testid="link-project-existing"]').trigger('click')
    expect(wrapper.emitted('openLinkDialog')).toHaveLength(1)
    await wrapper.get('[data-testid="link-project-menu-trigger"]').trigger('click')
    await wrapper.get('[data-testid="link-project-browse"]').trigger('click')
    expect(wrapper.emitted('openFolderPicker')).toHaveLength(1)
  })
})
