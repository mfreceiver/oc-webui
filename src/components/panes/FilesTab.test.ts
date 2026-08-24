import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileEntry } from '../../api/contracts'
import { listFiles } from '../../api/resources'
import FilesTab from './FilesTab.vue'

vi.mock('../../api/resources', () => ({
  getFileRaw: vi.fn(),
  listFiles: vi.fn(),
}))

function directory(name: string, absolute: string): FileEntry {
  return { name, path: name, absolute, type: 'directory', ignored: false }
}

function mountFiles(): VueWrapper {
  return mount(FilesTab, {
    props: { directory: '/work' },
    global: {
      stubs: {
        FileBrowseDialog: true,
        FilePreview: true,
      },
    },
  })
}

beforeEach(() => {
  vi.mocked(listFiles).mockReset()
})

describe('FilesTab navigation transactions', () => {
  it('retries a failed child navigation without creating ghost history', async () => {
    vi.mocked(listFiles)
      .mockResolvedValueOnce([directory('child', '/work/child')])
      .mockRejectedValueOnce(new Error('child failed'))
      .mockResolvedValueOnce([])

    const wrapper = mountFiles()
    await flushPromises()

    await wrapper.get('[data-testid="files-entry"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="files-back"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="files-error"]').text()).toContain('child failed')

    await wrapper.get('[data-testid="files-retry"]').trigger('click')
    await flushPromises()

    expect(vi.mocked(listFiles).mock.calls.map(([path]) => path)).toEqual([
      '/work',
      '/work/child',
      '/work/child',
    ])
    expect(wrapper.get('[data-testid="files-breadcrumb"]').text()).toBe('child')
    expect(wrapper.find('[data-testid="files-back"]').exists()).toBe(true)
  })

  it('retries a failed Back target without consuming it', async () => {
    vi.mocked(listFiles)
      .mockResolvedValueOnce([directory('child', '/work/child')])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('back failed'))
      .mockResolvedValueOnce([directory('child', '/work/child')])

    const wrapper = mountFiles()
    await flushPromises()
    await wrapper.get('[data-testid="files-entry"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="files-back"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="files-back"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="files-error"]').text()).toContain('back failed')

    await wrapper.get('[data-testid="files-retry"]').trigger('click')
    await flushPromises()

    expect(vi.mocked(listFiles).mock.calls.map(([path]) => path)).toEqual([
      '/work',
      '/work/child',
      '/work',
      '/work',
    ])
    expect(wrapper.find('[data-testid="files-breadcrumb"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="files-back"]').exists()).toBe(false)
  })
})
