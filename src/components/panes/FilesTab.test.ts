import { defineComponent, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ApiError } from '../../api/client'
import { listDir } from '../../api/endpoints'
import { useRightPane } from '../../composables/useRightPane'
import FilesTab from './FilesTab.vue'
import FilesTabSource from './FilesTab.vue?raw'
import RightPane from './RightPane.vue'

vi.mock('../../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/endpoints')>()),
  listDir: vi.fn(),
}))

const FilePreviewStub = defineComponent({
  name: 'FilePreview',
  props: { directory: String, path: String },
  emits: ['close'],
  template: '<div><button data-testid="files-preview-back" @click="$emit(\'close\')" /><div data-testid="preview-stub" :data-directory="directory" :data-path="path" /></div>',
})

function mountFiles(directory = '/work') {
  return mount(FilesTab, {
    props: { directory },
    global: { stubs: { FilePreview: FilePreviewStub } },
  })
}

beforeEach(() => {
  vi.mocked(listDir).mockReset().mockResolvedValue([])
  const pane = useRightPane()
  pane.tab.value = 'context'
  pane.fileRequest.value = null
})

afterEach(() => {
  useRightPane().fileRequest.value = null
})

describe('FilesTab：目录浏览', () => {
  it('首页不渲染返回按钮，进入子目录后才渲染', async () => {
    vi.mocked(listDir).mockImplementation(async (path) => path === '/work'
      ? [{ name: 'src', path: 'src/', absolute: '/work/src', type: 'directory', ignored: false }]
      : [])
    const wrapper = mountFiles()
    await flushPromises()

    expect(wrapper.find('[data-testid="files-back"]').exists()).toBe(false)
    await wrapper.get('[data-testid="files-entry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="files-back"]').exists()).toBe(true)
  })

  it('标题栏用等宽三列网格，让目录标题始终视觉居中', () => {
    expect(FilesTabSource).toMatch(/data-testid="files-hidden-toggle"/)
    expect(FilesTabSource).toMatch(/grid-template-columns:\s*var\(--file-title-control-size\) minmax\(0, 1fr\) var\(--file-title-control-size\)/)
    expect(FilesTabSource).toMatch(/--file-title-height:\s*48px/)
    expect(FilesTabSource).toMatch(/--file-title-control-size:\s*30px/)
    expect(FilesTabSource).toMatch(/--file-title-font-size:\s*var\(--fs-small\)/)
    expect(FilesTabSource).toMatch(/--file-title-font-family:\s*inherit/)
  })

  it('顶级目录（无返回按钮）时面包屑仍占据中列，不被自动放置到返回键槽位', () => {
    // 返回按钮 v-if 不渲染时，grid 自动放置会把面包屑塞进第 1 列（30px 控制槽）——
    // 契约：面包屑 nav 显式声明 grid-column: 2，与返回按钮是否渲染无关。
    expect(FilesTabSource).toMatch(/\.files-breadcrumbs\s*\{[^}]*grid-column:\s*2/)
  })

  it('从 workdir 加载，隐藏点文件，目录优先且各自按名称排序', async () => {
    vi.mocked(listDir).mockResolvedValue([
      { name: 'z.txt', path: 'z.txt', absolute: '/work/z.txt', type: 'file', ignored: false },
      { name: '.secret', path: '.secret', absolute: '/work/.secret', type: 'file', ignored: false },
      { name: 'b-dir', path: 'b-dir/', absolute: '/work/b-dir', type: 'directory', ignored: false },
      { name: 'a.txt', path: 'a.txt', absolute: '/work/a.txt', type: 'file', ignored: false },
      { name: 'a-dir', path: 'a-dir/', absolute: '/work/a-dir', type: 'directory', ignored: false },
    ])
    const wrapper = mountFiles()
    await flushPromises()

    expect(listDir).toHaveBeenCalledWith('/work', '/work')
    expect(wrapper.findAll('[data-testid="files-entry"]').map((row) => row.text())).toEqual([
      'a-dir',
      'b-dir',
      'a.txt',
      'z.txt',
    ])
  })

  it('点击隐藏文件控制可显示再隐藏点文件，并更新按下状态', async () => {
    vi.mocked(listDir).mockResolvedValue([
      { name: '.secret', path: '.secret', absolute: '/work/.secret', type: 'file', ignored: false },
      { name: 'README.md', path: 'README.md', absolute: '/work/README.md', type: 'file', ignored: false },
    ])
    const wrapper = mountFiles()
    await flushPromises()

    const toggle = wrapper.get('[data-testid="files-hidden-toggle"]')
    expect(toggle.attributes('aria-pressed')).toBe('false')
    expect(wrapper.text()).not.toContain('.secret')

    await toggle.trigger('click')
    expect(toggle.attributes('aria-pressed')).toBe('true')
    expect(wrapper.text()).toContain('.secret')

    await toggle.trigger('click')
    expect(toggle.attributes('aria-pressed')).toBe('false')
    expect(wrapper.text()).not.toContain('.secret')
  })

  it('为 gitignored 条目显示不同步标记，但不标记未忽略的条目', async () => {
    vi.mocked(listDir).mockResolvedValue([
      { name: 'build', path: 'build/', absolute: '/work/build', type: 'directory', ignored: true },
      { name: 'README.md', path: 'README.md', absolute: '/work/README.md', type: 'file', ignored: false },
    ])
    const wrapper = mountFiles()
    await flushPromises()

    const entries = wrapper.findAll('[data-testid="files-entry"]')
    expect(entries[0].get('[data-testid="files-entry-ignored"]').attributes('aria-label')).toBe('不同步（Git 已忽略）')
    expect(entries[1].find('[data-testid="files-entry-ignored"]').exists()).toBe(false)
  })

  it('目录点击下钻；返回按钮与面包屑可回到 workdir', async () => {
    vi.mocked(listDir).mockImplementation(async (path) => path === '/work'
      ? [{ name: 'src', path: 'src/', absolute: '/work/src', type: 'directory', ignored: false }]
      : [{ name: 'app.ts', path: 'src/app.ts', absolute: '/work/src/app.ts', type: 'file', ignored: false }])
    const wrapper = mountFiles()
    await flushPromises()

    await wrapper.get('[data-testid="files-entry"]').trigger('click')
    await flushPromises()
    expect(listDir).toHaveBeenLastCalledWith('/work/src', '/work')
    expect(wrapper.get('[data-testid="files-breadcrumb"]').text()).toContain('src')

    await wrapper.get('[data-testid="files-back"]').trigger('click')
    await flushPromises()
    expect(listDir).toHaveBeenLastCalledWith('/work', '/work')

    await wrapper.get('[data-testid="files-entry"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="files-breadcrumb-0"]').trigger('click')
    await flushPromises()
    expect(listDir).toHaveBeenLastCalledWith('/work', '/work')
  })

  it('展示加载 skeleton、空目录、错误重试与 403 专属文案', async () => {
    let resolve!: (value: []) => void
    vi.mocked(listDir).mockReturnValueOnce(new Promise((done) => { resolve = done }))
    const loading = mountFiles()
    await nextTick()
    expect(loading.findAll('[data-testid="files-loading-row"]').length).toBeGreaterThan(0)
    resolve([])
    await flushPromises()
    expect(loading.get('[data-testid="files-empty"]').text()).toContain('空目录')
    loading.unmount()

    vi.mocked(listDir).mockClear()
    vi.mocked(listDir)
      .mockRejectedValueOnce(new ApiError({
        code: 'directory_not_allowed',
        message: 'forbidden',
        httpStatus: 403,
      }))
      .mockResolvedValueOnce([])
    const failed = mountFiles()
    await flushPromises()
    expect(failed.get('[data-testid="files-error"]').text()).toContain('该路径不允许访问')
    await failed.get('[data-testid="files-retry"]').trigger('click')
    await flushPromises()
    expect(listDir).toHaveBeenCalledTimes(2)
    expect(failed.find('[data-testid="files-empty"]').exists()).toBe(true)
  })

  it('点击文件通过 useRightPane.openFile 投递并显示预览', async () => {
    vi.mocked(listDir).mockResolvedValue([
      { name: 'README.md', path: 'README.md', absolute: '/work/README.md', type: 'file', ignored: false },
    ])
    const wrapper = mountFiles()
    await flushPromises()
    await wrapper.get('[data-testid="files-entry"]').trigger('click')
    await flushPromises()

    expect(useRightPane().fileRequest.value).toEqual({ directory: '/work', path: 'README.md' })
    expect(wrapper.get('[data-testid="preview-stub"]').attributes('data-path')).toBe('README.md')
  })

  it('阅读文件时可返回文件列表', async () => {
    vi.mocked(listDir).mockResolvedValue([
      { name: 'README.md', path: 'README.md', absolute: '/work/README.md', type: 'file', ignored: false },
    ])
    const wrapper = mountFiles()
    await flushPromises()

    await wrapper.get('[data-testid="files-entry"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="preview-stub"]').attributes('data-path')).toBe('README.md')

    await wrapper.get('[data-testid="files-preview-back"]').trigger('click')
    expect(wrapper.find('[data-testid="preview-stub"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="files-entry"]').text()).toContain('README.md')
  })

  it('条件挂载时立即消费已存在的 fileRequest，路径无需出现在目录列表', async () => {
    const pane = useRightPane()
    pane.openFile({ directory: '/work', path: 'deep/not-listed.ts' })
    const wrapper = mount(RightPane, {
      props: {
        sessionId: 'sess-1',
        directory: '/work',
        mode: 'v3',
        wireVersion: 3,
        session: { id: 'sess-1', directory: '/work' },
        messages: [],
        contextMessages: [],
        providers: [],
        contextUsage: null,
      },
      global: {
        stubs: {
          FilePreview: FilePreviewStub,
          DiffTab: true,
          ContextTab: true,
        },
      },
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="preview-stub"]').attributes('data-path')).toBe('deep/not-listed.ts')
  })
})
