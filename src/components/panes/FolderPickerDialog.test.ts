import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import { listDir } from '../../api/endpoints'
import { __resetFavoritesFromStorage, useProjectFavorites } from '../../composables/useProjectFavorites'
import FolderPickerDialog from './FolderPickerDialog.vue'

vi.mock('../../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/endpoints')>()),
  listDir: vi.fn(),
}))

beforeEach(() => {
  localStorage.clear()
  __resetFavoritesFromStorage()
  vi.mocked(listDir).mockReset().mockResolvedValue([])
})

afterEach(() => {
  document.body.innerHTML = ''
})

function mountPicker(linkedDirectories: string[] = ['/work/a', '/work/b']) {
  return mount(FolderPickerDialog, {
    attachTo: document.body,
    props: { open: true, linkedDirectories },
    global: { stubs: { Teleport: true } },
  })
}

describe('FolderPickerDialog', () => {
  it('从 linked 目录最长公共父目录起步，只显示非点目录并支持下钻/返回上级', async () => {
    vi.mocked(listDir).mockImplementation(async (path) => {
      if (path === '/work') return [
        { name: '.git', path: '.git', absolute: '/work/.git', type: 'directory', ignored: false },
        { name: 'zeta', path: 'zeta', absolute: '/work/zeta', type: 'directory', ignored: false },
        { name: 'alpha', path: 'alpha', absolute: '/work/alpha', type: 'directory', ignored: false },
        { name: 'README', path: 'README', absolute: '/work/README', type: 'file', ignored: false },
      ]
      return []
    })
    const wrapper = mountPicker()
    await flushPromises()
    expect(listDir).toHaveBeenCalledWith('/work', '/work')
    expect(wrapper.findAll('[data-testid="folder-picker-entry"]').map((e) => e.text())).toEqual(['alpha', 'zeta'])

    await wrapper.findAll('[data-testid="folder-picker-entry"]')[0].trigger('click')
    await flushPromises()
    expect(listDir).toHaveBeenLastCalledWith('/work/alpha', '/work/alpha')
    await wrapper.get('[data-testid="folder-picker-up"]').trigger('click')
    await flushPromises()
    expect(listDir).toHaveBeenLastCalledWith('/work', '/work')
  })

  it('无 linked 目录从 /home 起步', async () => {
    mountPicker([])
    await flushPromises()
    expect(listDir).toHaveBeenCalledWith('/home', '/home')
  })

  it('403 显示固定文案，并允许手动路径重新加载', async () => {
    vi.mocked(listDir)
      .mockRejectedValueOnce(new ApiError({ code: 'forbidden', message: 'raw', httpStatus: 403 }))
      .mockResolvedValueOnce([])
    const wrapper = mountPicker([])
    await flushPromises()
    expect(wrapper.get('[data-testid="folder-picker-error"]').text()).toBe('该路径不允许访问')
    await wrapper.get('[data-testid="folder-picker-manual"]').setValue('/allowed')
    await wrapper.get('[data-testid="folder-picker-go"]').trigger('click')
    await flushPromises()
    expect(listDir).toHaveBeenLastCalledWith('/allowed', '/allowed')
  })

  it('手输框具备输入规格：存在、可输入且有 placeholder', async () => {
    const wrapper = mountPicker()
    await flushPromises()
    const inputEl = wrapper.get<HTMLInputElement>('[data-testid="folder-picker-manual"]')
    expect(inputEl.element instanceof HTMLInputElement).toBe(true)
    expect(inputEl.element.placeholder).toBe('输入目录路径')
  })

  it('「连接此目录」为 primary 主按钮，「取消」为次级按钮', async () => {
    const wrapper = mountPicker()
    await flushPromises()
    const confirm = wrapper.get('[data-testid="folder-picker-confirm"]')
    const footerButtons = wrapper.findAll('footer button')
    expect(footerButtons.length).toBe(2)
    // 确认按钮是 footer 中最后一个 button，取消是第一个
    expect(footerButtons[1].element).toBe(confirm.element)
    expect(footerButtons[0].text()).toContain('取消')
  })

  it('确认连接通过 addFavorite 幂等添加，已收藏不反取消', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/work']))
    __resetFavoritesFromStorage()
    const wrapper = mountPicker(['/work/a', '/work/b'])
    await flushPromises()
    await wrapper.get('[data-testid="folder-picker-confirm"]').trigger('click')
    expect(useProjectFavorites().favorites.value).toEqual(['/work'])
    expect(wrapper.emitted('linked')?.[0]).toEqual(['/work'])
  })
})
