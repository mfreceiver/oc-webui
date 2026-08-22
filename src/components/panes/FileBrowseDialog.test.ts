import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ApiError } from '../../api/client'
import { getFileContent } from '../../api/endpoints'
import FileBrowseDialog from './FileBrowseDialog.vue'

vi.mock('../../api/endpoints', () => ({ getFileContent: vi.fn() }))

const getFileContentMock = vi.mocked(getFileContent)

const mountedWrappers: { unmount: () => void }[] = []

function mountDialog(props: {
  open?: boolean
  directory?: string
  path?: string
  filename?: string
} = {}) {
  const wrapper = mount(FileBrowseDialog, {
    props: {
      open: props.open ?? true,
      directory: props.directory ?? '/work',
      path: props.path ?? 'README.md',
      filename: props.filename ?? '',
    },
    global: { stubs: { Teleport: true } },
    attachTo: document.body,
  })
  mountedWrappers.push(wrapper)
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  mountedWrappers.splice(0).forEach((w) => w.unmount())
  document.body.innerHTML = ''
})

describe('FileBrowseDialog', () => {
  it('open=false 时不渲染', () => {
    const wrapper = mountDialog({ open: false })
    expect(wrapper.find('[data-testid="file-browse-overlay"]').exists()).toBe(false)
  })

  it('open=true 时渲染遮罩和面板', async () => {
    getFileContentMock.mockResolvedValue({ type: 'text', content: 'hello' })
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.find('[data-testid="file-browse-overlay"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="file-browse-panel"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="file-browse-title"]').text()).toBe('README.md')
  })

  it('加载中显示 loading 态', async () => {
    let resolveContent!: (value: Awaited<ReturnType<typeof getFileContent>>) => void
    getFileContentMock.mockReturnValue(new Promise<Awaited<ReturnType<typeof getFileContent>>>((resolve) => { resolveContent = resolve }))

    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-loading"]').text()).toBe('加载中…')

    resolveContent({ type: 'text' as const, content: 'done' })
    await flushPromises()
    expect(wrapper.find('[data-testid="file-browse-loading"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-browse-text"]').exists()).toBe(true)
  })

  it('文本内容渲染在 <pre> 中', async () => {
    getFileContentMock.mockResolvedValue({ type: 'text', content: 'line1\nline2' })
    const wrapper = mountDialog()
    await flushPromises()

    const text = wrapper.get('[data-testid="file-browse-text"]')
    expect(text.text()).toContain('line1')
    expect(text.text()).toContain('line2')
  })

  it('图片渲染 img 标签', async () => {
    getFileContentMock.mockResolvedValue({
      type: 'binary',
      content: 'iVBORw0KGgo=',
      encoding: 'base64',
      mimeType: 'image/png',
    })
    const wrapper = mountDialog()
    await flushPromises()

    const img = wrapper.get('[data-testid="file-browse-image"]')
    expect(img.attributes('src')).toContain('data:image/png;base64,')
  })

  it('白名单外 MIME 显示不支持提示', async () => {
    getFileContentMock.mockResolvedValue({
      type: 'binary',
      content: 'dGVzdA==',
      encoding: 'base64',
      mimeType: 'image/svg+xml',
    })
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-unsupported"]').text()).toContain('不在预览白名单')
  })

  it('加载失败显示错误和重试按钮', async () => {
    getFileContentMock.mockRejectedValue(new Error('network error'))
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-error"]').text()).toContain('network error')
    getFileContentMock.mockResolvedValue({ type: 'text', content: 'retried' })
    await wrapper.get('[data-testid="file-browse-retry"]').trigger('click')
    await flushPromises()
    expect(getFileContentMock).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="file-browse-text"]').text()).toContain('retried')
  })

  it('右上角 × 按钮关闭', async () => {
    getFileContentMock.mockResolvedValue({ type: 'text', content: 'test' })
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.emitted('close')).toBeUndefined()
    await wrapper.get('[data-testid="file-browse-close"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('Escape 键关闭', async () => {
    getFileContentMock.mockResolvedValue({ type: 'text', content: 'test' })
    const wrapper = mountDialog()
    await flushPromises()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('backdrop mousedown.self 关闭', async () => {
    getFileContentMock.mockResolvedValue({ type: 'text', content: 'test' })
    const wrapper = mountDialog()
    await flushPromises()

    await wrapper.get('[data-testid="file-browse-overlay"]').trigger('mousedown')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('内容区点击不关闭', async () => {
    getFileContentMock.mockResolvedValue({ type: 'text', content: 'selectable content' })
    const wrapper = mountDialog()
    await flushPromises()

    // 点击文本内容区不应关闭
    await wrapper.get('[data-testid="file-browse-text"]').trigger('mousedown')
    expect(wrapper.emitted('close')).toBeUndefined()

    // 点击 <pre> 内的文本也不关闭
    await wrapper.find('pre').trigger('mousedown')
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  it('filename prop 用于标题', async () => {
    getFileContentMock.mockResolvedValue({ type: 'text', content: 'test' })
    const wrapper = mountDialog({ filename: 'myfile.txt' })
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-title"]').text()).toBe('myfile.txt')
  })

  it('path 末段作为标题后备', async () => {
    getFileContentMock.mockResolvedValue({ type: 'text', content: 'test' })
    const wrapper = mountDialog({ path: 'deep/nested/file.ts' })
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-title"]').text()).toBe('file.ts')
  })

  it('413 错误显示专属文案', async () => {
    getFileContentMock.mockRejectedValue(
      new ApiError({ code: 'response_too_large', message: 'too large', httpStatus: 413 }),
    )
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-error"]').text()).toContain('文件超过服务端大小上限')
  })

  it('403 错误显示目录不可用', async () => {
    getFileContentMock.mockRejectedValue(
      new ApiError({ code: 'directory_not_allowed', message: 'forbidden', httpStatus: 403 }),
    )
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-error"]').text()).toContain('目录不可用')
  })

  describe('焦点管理', () => {
    it('打开后 document.activeElement 在弹窗内', async () => {
      getFileContentMock.mockResolvedValue({ type: 'text', content: 'test' })
      mountDialog()
      await flushPromises()

      const overlay = document.body.querySelector('[data-testid="file-browse-overlay"]')
      expect(overlay).not.toBeNull()
      // activeElement 应在弹窗面板内
      const active = document.activeElement
      expect(active).not.toBe(document.body)
      expect(overlay?.contains(active)).toBe(true)
    })

    it('Tab 循环不逃出弹窗', async () => {
      getFileContentMock.mockResolvedValue({ type: 'text', content: 'test' })
      mountDialog()
      await flushPromises()

      // 首元素（关闭按钮）按 Shift+Tab → 应回到末元素（关闭按钮本身，唯一可聚焦）
      const closeBtn = document.body.querySelector<HTMLElement>('[data-testid="file-browse-close"]')!
      closeBtn.focus()
      // Shift+Tab → 循环回末元素（唯一元素即自身）
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true }))
      expect(document.activeElement).toBe(closeBtn)

      // Tab → 循环回首元素（自身）
      closeBtn.focus()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false }))
      expect(document.activeElement).toBe(closeBtn)
    })

    it('Tab 循环在有重试按钮时正确跳转', async () => {
      getFileContentMock.mockRejectedValue(new Error('err'))
      mountDialog()
      await flushPromises()

      const closeBtn = document.body.querySelector<HTMLElement>('[data-testid="file-browse-close"]')!
      const retryBtn = document.body.querySelector<HTMLElement>('[data-testid="file-browse-retry"]')!
      expect(retryBtn).not.toBeNull()

      // 首元素（关闭）按 Shift+Tab → 末元素（重试）
      closeBtn.focus()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true }))
      expect(document.activeElement).toBe(retryBtn)

      // 末元素（重试）按 Tab → 首元素（关闭）
      retryBtn.focus()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false }))
      expect(document.activeElement).toBe(closeBtn)
    })

    it('关闭后还原进入前的焦点', async () => {
      getFileContentMock.mockResolvedValue({ type: 'text', content: 'test' })
      const trigger = document.createElement('button')
      trigger.tabIndex = 0
      trigger.textContent = 'trigger'
      document.body.appendChild(trigger)
      trigger.focus()
      expect(document.activeElement).toBe(trigger)

      const wrapper = mountDialog()
      await flushPromises()
      // 焦点被移到弹窗内
      expect(document.activeElement).not.toBe(trigger)

      // 关闭弹窗（模拟 backdrop/Esc 关闭 → open prop 变化）
      await wrapper.setProps({ open: false })
      await flushPromises()
      // focus 回到 trigger（restoreFocus 检测到 activeElement 在 body 上 → 恢复）
      expect(document.activeElement).toBe(trigger)
      document.body.removeChild(trigger)
    })
  })

  it('directory/path 变化时重新加载内容（旧 in-flight 不覆盖）', async () => {
    let resolveFirst!: (value: Awaited<ReturnType<typeof getFileContent>>) => void
    let resolveSecond!: (value: Awaited<ReturnType<typeof getFileContent>>) => void
    getFileContentMock
      .mockReturnValueOnce(new Promise((r) => { resolveFirst = r }))
      .mockReturnValueOnce(new Promise((r) => { resolveSecond = r }))

    const wrapper = mountDialog({ path: 'old.md' })
    await flushPromises()
    expect(wrapper.get('[data-testid="file-browse-loading"]').text()).toBe('加载中…')

    // 切目录后应发起新请求
    await wrapper.setProps({ path: 'new.md' })
    await flushPromises()

    // 旧请求 resolve 不应更新 UI
    resolveFirst({ type: 'text' as const, content: 'old content' })
    await flushPromises()
    expect(wrapper.find('[data-testid="file-browse-text"]').exists()).toBe(false)

    // 新请求 resolve 才更新
    resolveSecond({ type: 'text' as const, content: 'new content' })
    await flushPromises()
    expect(wrapper.get('[data-testid="file-browse-text"]').text()).toContain('new content')
  })
})
