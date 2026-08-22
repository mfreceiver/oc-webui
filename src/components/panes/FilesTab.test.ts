import { defineComponent, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ApiError } from '../../api/client'
import { getFileRaw, listDir } from '../../api/endpoints'
import { useRightPane } from '../../composables/useRightPane'
import FilesTab from './FilesTab.vue'
import FilesTabSource from './FilesTab.vue?raw'
import RightPane from './RightPane.vue'

vi.mock('../../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/endpoints')>()),
  listDir: vi.fn(),
  getFileRaw: vi.fn(),
}))

const FilePreviewStub = defineComponent({
  name: 'FilePreview',
  props: { directory: String, path: String },
  emits: ['close'],
  template: '<div><button data-testid="files-preview-back" @click="$emit(\'close\')" /><div data-testid="preview-stub" :data-directory="directory" :data-path="path" /></div>',
})

const FileBrowseDialogStub = defineComponent({
  name: 'FileBrowseDialog',
  props: { open: Boolean, directory: String, path: String, filename: String },
  emits: ['close'],
  template: '<div v-if="open" data-testid="file-browse-dialog-stub" :data-path="path">{{ filename }}</div>',
})

function mountFiles(directory = '/work') {
  return mount(FilesTab, {
    props: { directory },
    global: { stubs: { FilePreview: FilePreviewStub, FileBrowseDialog: FileBrowseDialogStub } },
  })
}

beforeEach(() => {
  vi.mocked(listDir).mockReset().mockResolvedValue([])
  vi.mocked(getFileRaw).mockReset()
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

  describe('FilesTab：行菜单（下载/浏览）', () => {
    it('文件条目显示更多按钮，目录不显示', async () => {
      vi.mocked(listDir).mockResolvedValue([
        { name: 'README.md', path: 'README.md', absolute: '/work/README.md', type: 'file', ignored: false },
        { name: 'src', path: 'src/', absolute: '/work/src', type: 'directory', ignored: false },
      ])
      const wrapper = mountFiles()
      await flushPromises()

      const entries = wrapper.findAll('[data-testid="files-entry"]')
      expect(entries).toHaveLength(2)

      const moreButtons = wrapper.findAll('[data-testid="files-entry-more"]')
      expect(moreButtons).toHaveLength(1) // 只有文件有
    })

    it('点击更多按钮弹出菜单（浏览/下载）', async () => {
      vi.mocked(listDir).mockResolvedValue([
        { name: 'README.md', path: 'README.md', absolute: '/work/README.md', type: 'file', ignored: false },
      ])
      const wrapper = mountFiles()
      await flushPromises()

      expect(wrapper.find('[data-testid="files-entry-menu"]').exists()).toBe(false)

      await wrapper.get('[data-testid="files-entry-more"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-testid="files-entry-menu"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="files-menu-browse"]').text()).toBe('浏览')
      expect(wrapper.get('[data-testid="files-menu-download"]').text()).toBe('下载')
    })

    it('再次点击更多按钮关闭菜单', async () => {
      vi.mocked(listDir).mockResolvedValue([
        { name: 'README.md', path: 'README.md', absolute: '/work/README.md', type: 'file', ignored: false },
      ])
      const wrapper = mountFiles()
      await flushPromises()

      await wrapper.get('[data-testid="files-entry-more"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-testid="files-entry-menu"]').exists()).toBe(true)

      await wrapper.get('[data-testid="files-entry-more"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-testid="files-entry-menu"]').exists()).toBe(false)
    })

    it('点击「浏览」打开 FileBrowseDialog 并关闭菜单', async () => {
      vi.mocked(listDir).mockResolvedValue([
        { name: 'README.md', path: 'README.md', absolute: '/work/README.md', type: 'file', ignored: false },
      ])
      const wrapper = mountFiles()
      await flushPromises()

      await wrapper.get('[data-testid="files-entry-more"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="files-menu-browse"]').trigger('click')
      await nextTick()

      expect(wrapper.find('[data-testid="files-entry-menu"]').exists()).toBe(false)
      const dialog = wrapper.get('[data-testid="file-browse-dialog-stub"]')
      expect(dialog.attributes('data-path')).toBe('README.md')
    })

    it('点击「下载」调用 getFileRaw 并以响应 Blob 触发下载（Content-Type 保真、无 atob）', async () => {
      vi.mocked(listDir).mockResolvedValue([
        { name: 'data.txt', path: 'data.txt', absolute: '/work/data.txt', type: 'file', ignored: false },
      ])
      vi.mocked(getFileRaw).mockResolvedValue(
        new Response('hello world', { status: 200, headers: { 'Content-Type': 'text/plain' } }),
      )

      const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock')
      const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
      const anchorClicks: HTMLAnchorElement[] = []
      const anchorClick = vi
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(function (this: HTMLAnchorElement) {
          anchorClicks.push(this)
        })

      const wrapper = mountFiles()
      await flushPromises()

      await wrapper.get('[data-testid="files-entry-more"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="files-menu-download"]').trigger('click')
      await flushPromises()

      expect(getFileRaw).toHaveBeenCalledWith('/work', 'data.txt')
      expect(createObjectURL).toHaveBeenCalledTimes(1)
      // Blob type 由响应 Content-Type 派生（response.blob()），不再手工指定
      const blob = createObjectURL.mock.calls[0]![0] as Blob
      expect(blob.type).toBe('text/plain')
      // base64 手工解码链路已拆除（匹配调用形态 atob(，注释提及不算）
      expect(FilesTabSource).not.toMatch(/atob\s*\(/)

      // 批次⑤ C.2（评审遗留）：下载导航形态 + Blob URL 生命周期
      const anchor = anchorClicks[0]!
      expect(anchor).toBeInstanceOf(HTMLAnchorElement)
      expect(anchor.download).toBe('data.txt') // a[download] = 条目名
      expect(anchor.href).toContain('blob:mock') // blob href（非 data:/外链）
      expect(createObjectURL.mock.calls[0]![0]).toBe(blob) // 创建 URL 的正是下载 Blob
      expect(revokeObjectURL).toHaveBeenCalledTimes(1)
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock') // revoke 的是创建出的同一 URL
      // 顺序：revoke 必须发生在 anchor.click() 之后（否则导航尚未发生 URL 即被回收）
      expect(anchorClick.mock.invocationCallOrder[0]!).toBeLessThan(
        revokeObjectURL.mock.invocationCallOrder[0]!,
      )

      anchorClick.mockRestore()
      createObjectURL.mockRestore()
      revokeObjectURL.mockRestore()
    })

    it('点击菜单外区域关闭菜单', async () => {
      vi.mocked(listDir).mockResolvedValue([
        { name: 'README.md', path: 'README.md', absolute: '/work/README.md', type: 'file', ignored: false },
      ])
      const wrapper = mountFiles()
      await flushPromises()

      await wrapper.get('[data-testid="files-entry-more"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-testid="files-entry-menu"]').exists()).toBe(true)

      // 模拟 document mousedown（点击 body——菜单外）
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      await nextTick()
      expect(wrapper.find('[data-testid="files-entry-menu"]').exists()).toBe(false)
    })

    it('下载失败显示错误行', async () => {
      vi.mocked(listDir).mockResolvedValue([
        { name: 'data.txt', path: 'data.txt', absolute: '/work/data.txt', type: 'file', ignored: false },
      ])
      vi.mocked(getFileRaw).mockRejectedValue(new Error('network error'))

      const wrapper = mountFiles()
      await flushPromises()

      await wrapper.get('[data-testid="files-entry-more"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="files-menu-download"]').trigger('click')
      await flushPromises()

      const errEl = wrapper.get('[data-testid="files-download-error"]')
      expect(errEl.text()).toContain('network error')
    })

    it('下载成功后清除错误', async () => {
      vi.mocked(listDir).mockResolvedValue([
        { name: 'data.txt', path: 'data.txt', absolute: '/work/data.txt', type: 'file', ignored: false },
      ])
      vi.mocked(getFileRaw).mockRejectedValueOnce(new Error('first fail'))
        .mockResolvedValueOnce(
          new Response('ok', { status: 200, headers: { 'Content-Type': 'text/plain' } }),
        )

      const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock')
      const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

      const wrapper = mountFiles()
      await flushPromises()

      // 第一次下载失败
      await wrapper.get('[data-testid="files-entry-more"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="files-menu-download"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="files-download-error"]').exists()).toBe(true)

      // 再次下载成功
      await wrapper.get('[data-testid="files-entry-more"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="files-menu-download"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="files-download-error"]').exists()).toBe(false)

      createObjectURL.mockRestore()
      revokeObjectURL.mockRestore()
    })

    it('下载错误可关闭', async () => {
      vi.mocked(listDir).mockResolvedValue([
        { name: 'data.txt', path: 'data.txt', absolute: '/work/data.txt', type: 'file', ignored: false },
      ])
      vi.mocked(getFileRaw).mockRejectedValue(new Error('network error'))

      const wrapper = mountFiles()
      await flushPromises()

      await wrapper.get('[data-testid="files-entry-more"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="files-menu-download"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="files-download-error"]').exists()).toBe(true)

      await wrapper.get('[data-testid="files-download-error-dismiss"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-testid="files-download-error"]').exists()).toBe(false)
    })

    it('底部行菜单带向上 modifier', async () => {
      vi.mocked(listDir).mockResolvedValue([
        { name: 'a.txt', path: 'a.txt', absolute: '/work/a.txt', type: 'file', ignored: false },
        { name: 'b.txt', path: 'b.txt', absolute: '/work/b.txt', type: 'file', ignored: false },
        { name: 'c.txt', path: 'c.txt', absolute: '/work/c.txt', type: 'file', ignored: false },
      ])
      const wrapper = mountFiles()
      await flushPromises()

      const moreButtons = wrapper.findAll('[data-testid="files-entry-more"]')
      // 第一行菜单无向上修饰
      await moreButtons[0].trigger('click')
      await nextTick()
      let menu = wrapper.get('[data-testid="files-entry-menu"]')
      expect(menu.classes()).not.toContain('files-entry-menu--up')
      await moreButtons[0].trigger('click')
      await nextTick()

      // 最后一行菜单有向上修饰
      await moreButtons[2].trigger('click')
      await nextTick()
      menu = wrapper.get('[data-testid="files-entry-menu"]')
      expect(menu.classes()).toContain('files-entry-menu--up')
    })

    it('目录变化关闭浏览弹窗', async () => {
      vi.mocked(listDir).mockResolvedValue([
        { name: 'a.txt', path: 'a.txt', absolute: '/work/a.txt', type: 'file', ignored: false },
      ])
      const wrapper = mountFiles()
      await flushPromises()

      // 打开浏览
      await wrapper.get('[data-testid="files-entry-more"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="files-menu-browse"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-testid="file-browse-dialog-stub"]').exists()).toBe(true)

      // 切换目录 → 弹窗关闭
      vi.mocked(listDir).mockResolvedValue([])
      await wrapper.setProps({ directory: '/other' })
      await flushPromises()
      expect(wrapper.find('[data-testid="file-browse-dialog-stub"]').exists()).toBe(false)
    })

    it('浏览关闭后焦点回到触发文件行按钮', async () => {
      vi.mocked(listDir).mockResolvedValue([
        { name: 'data.txt', path: 'data.txt', absolute: '/work/data.txt', type: 'file', ignored: false },
      ])
      // P5（批次⑥）：FileBrowseDialog 已迁 /file/raw——裸 Response + Content-Type 分流
      vi.mocked(getFileRaw).mockImplementation(
        async () => new Response('hello world', { headers: { 'Content-Type': 'text/plain' } }),
      )

      // 使用真实 FileBrowseDialog（无 stub），attach 到 body
      const wrapper = mount(FilesTab, {
        props: { directory: '/work' },
        global: {
          stubs: { FilePreview: FilePreviewStub, Teleport: true },
        },
        attachTo: document.body,
      })
      await flushPromises()

      const entryBtn = wrapper.get('[data-testid="files-entry"]')
      ;(entryBtn.element as HTMLElement).focus()
      await nextTick()
      expect(document.activeElement).toBe(entryBtn.element)

      // 打开浏览
      await wrapper.get('[data-testid="files-entry-more"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="files-menu-browse"]').trigger('click')
      await nextTick()
      await flushPromises()

      // 找到弹窗内 × 按钮并点击（触发 @close → closeBrowse → 焦点恢复）
      const closeBtn = document.querySelector<HTMLElement>('[data-testid="file-browse-close"]')
      if (closeBtn) {
        closeBtn.click()
      } else {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      }
      await flushPromises()
      await nextTick()
      await flushPromises()
      await nextTick()
      // 焦点回到文件行按钮
      expect(document.activeElement).toBe(entryBtn.element)
    })
  })
})
