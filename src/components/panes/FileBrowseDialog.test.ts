import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ApiError } from '../../api/client'
import { getFileRaw } from '../../api/endpoints'
import FileBrowseDialog from './FileBrowseDialog.vue'

vi.mock('../../api/endpoints', () => ({ getFileRaw: vi.fn() }))

const getFileRawMock = vi.mocked(getFileRaw)

const mountedWrappers: { unmount: () => void }[] = []

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x0a])

function rawResponse(body: BodyInit, contentType: string | null): Response {
  const headers = new Headers()
  if (contentType !== null) headers.set('Content-Type', contentType)
  return new Response(body, { headers })
}

/**
 * 终轮评审建议项2 fixture：body 读取可挂起的 Response 形桩——真实 Headers +
 * 真实 Content-Type（分流仅读 headers），blob()/text() 替换为可控 Promise，
 * 用于构造「 getFileRaw 已返回、body 消费中 」的真竞态窗口（真实 Response 的
 * body 读取不可挂；fixture 纪律的定向例外，同 FilePreview.test.ts 的
 * hangingImageResponse）。
 */
function hangingImageBody(): { response: Response; resolveBody: (blob: Blob) => void } {
  let resolveBody!: (blob: Blob) => void
  const blobPromise = new Promise<Blob>((resolve) => {
    resolveBody = resolve
  })
  return {
    response: {
      headers: new Headers({ 'Content-Type': 'image/png' }),
      blob: () => blobPromise,
    } as unknown as Response,
    resolveBody,
  }
}

function hangingTextBody(): { response: Response; resolveText: (text: string) => void } {
  let resolveText!: (text: string) => void
  const textPromise = new Promise<string>((resolve) => {
    resolveText = resolve
  })
  return {
    response: {
      headers: new Headers({ 'Content-Type': 'text/plain' }),
      text: () => textPromise,
    } as unknown as Response,
    resolveText,
  }
}

const createObjectURLMock = vi.fn((_blob: Blob) => 'blob:file-browse-test')
const revokeObjectURLMock = vi.fn()
const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL

function mountDialog(props: {
  open?: boolean
  directory?: string
  path?: string
  filename?: string
  /** 焦点用例须用真 Teleport：VTU 的 Teleport stub 在加载态 re-render 时会整体
   *  重建子树，聚焦在旧节点上会被孤儿化（activeElement 回落 body）。 */
  realTeleport?: boolean
} = {}) {
  const wrapper = mount(FileBrowseDialog, {
    props: {
      open: props.open ?? true,
      directory: props.directory ?? '/work',
      path: props.path ?? 'README.md',
      filename: props.filename ?? '',
    },
    global: props.realTeleport === true ? {} : { stubs: { Teleport: true } },
    attachTo: document.body,
  })
  mountedWrappers.push(wrapper)
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  URL.createObjectURL = createObjectURLMock as unknown as typeof URL.createObjectURL
  URL.revokeObjectURL = revokeObjectURLMock as unknown as typeof URL.revokeObjectURL
})

afterEach(() => {
  mountedWrappers.splice(0).forEach((w) => w.unmount())
  document.body.innerHTML = ''
  URL.createObjectURL = originalCreateObjectURL
  URL.revokeObjectURL = originalRevokeObjectURL
})

describe('FileBrowseDialog', () => {
  it('open=false 时不渲染', () => {
    const wrapper = mountDialog({ open: false })
    expect(wrapper.find('[data-testid="file-browse-overlay"]').exists()).toBe(false)
  })

  it('open=true 时渲染遮罩和面板', async () => {
    getFileRawMock.mockImplementation(async () => rawResponse('hello', 'text/plain'))
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.find('[data-testid="file-browse-overlay"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="file-browse-panel"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="file-browse-title"]').text()).toBe('README.md')
  })

  it('加载中显示 loading 态', async () => {
    let resolveContent!: (value: Response) => void
    getFileRawMock.mockReturnValue(new Promise<Response>((resolve) => { resolveContent = resolve }))

    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-loading"]').text()).toBe('加载中…')

    resolveContent(rawResponse('done', 'text/plain'))
    await flushPromises()
    expect(wrapper.find('[data-testid="file-browse-loading"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-browse-text"]').exists()).toBe(true)
  })

  it('文本内容渲染在 <pre> 中（Content-Type text/plain 直读）', async () => {
    getFileRawMock.mockImplementation(async () => rawResponse('line1\nline2', 'text/plain; charset=utf-8'))
    const wrapper = mountDialog()
    await flushPromises()

    const text = wrapper.get('[data-testid="file-browse-text"]')
    expect(text.text()).toContain('line1')
    expect(text.text()).toContain('line2')
  })

  it('图片：image/png 白名单 → blob objectURL（非 base64 data:）', async () => {
    getFileRawMock.mockImplementation(async () => rawResponse(PNG_BYTES, 'image/png'))
    const wrapper = mountDialog()
    await flushPromises()

    const img = wrapper.get('[data-testid="file-browse-image"]')
    expect(img.attributes('src')).toBe('blob:file-browse-test')
    expect(img.attributes('src')).not.toContain('data:')
    expect(createObjectURLMock).toHaveBeenCalledTimes(1)
    const blob = createObjectURLMock.mock.calls[0]![0] as Blob
    expect(blob.type).toBe('image/png')
  })

  it('objectURL 生命周期：换图 revoke 旧 URL，unmount revoke 新 URL', async () => {
    let n = 0
    createObjectURLMock.mockImplementation(() => `blob:file-browse-${++n}`)
    getFileRawMock.mockImplementationOnce(async () => rawResponse(PNG_BYTES, 'image/png'))
    const wrapper = mountDialog({ path: 'a.png' })
    await flushPromises()
    expect(wrapper.get('[data-testid="file-browse-image"]').attributes('src')).toBe('blob:file-browse-1')
    expect(revokeObjectURLMock).not.toHaveBeenCalled()

    // 换图：新请求 → 旧 objectURL 先 revoke
    getFileRawMock.mockImplementationOnce(async () => rawResponse(PNG_BYTES, 'image/jpeg'))
    await wrapper.setProps({ path: 'b.jpg' })
    await flushPromises()
    expect(wrapper.get('[data-testid="file-browse-image"]').attributes('src')).toBe('blob:file-browse-2')
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:file-browse-1')

    // unmount：最后一个 objectURL 收尾 revoke
    wrapper.unmount()
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:file-browse-2')
  })

  it('白名单外 MIME（image/svg+xml）显示不支持提示', async () => {
    getFileRawMock.mockImplementation(async () => rawResponse('<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml'))
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-unsupported"]').text()).toContain('不在预览白名单')
  })

  it('application/octet-stream → 不支持提示', async () => {
    getFileRawMock.mockImplementation(async () => rawResponse(new Uint8Array([0x00, 0x01, 0x02]), 'application/octet-stream'))
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-unsupported"]').text()).toContain('不在预览白名单')
  })

  it('缺 Content-Type 且含 NUL 字节 → 二进制探测 → 不支持提示', async () => {
    // 字节体 Response 不带自动 Content-Type → text-probe；NUL 探测命中 → binary
    getFileRawMock.mockImplementation(async () => rawResponse(new Uint8Array([0x68, 0x00, 0x69]), null))
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-unsupported"]').text()).toContain('二进制字节')
  })

  it('缺 Content-Type 的纯文本 → 探测可读 → 文本渲染', async () => {
    getFileRawMock.mockImplementation(async () => rawResponse(new Uint8Array([0x70, 0x6c, 0x61, 0x69, 0x6e]), null))
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-text"]').text()).toContain('plain')
  })

  it('超渲染阈值文本 → 不支持提示（改走文件列表下载）', async () => {
    getFileRawMock.mockImplementation(async () => rawResponse('x'.repeat(200_001), 'text/plain'))
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-unsupported"]').text()).toContain('渲染阈值')
  })

  it('加载失败显示错误和重试按钮', async () => {
    getFileRawMock.mockImplementationOnce(() => Promise.reject(new Error('network error')))
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-error"]').text()).toContain('network error')
    getFileRawMock.mockImplementationOnce(async () => rawResponse('retried', 'text/plain'))
    await wrapper.get('[data-testid="file-browse-retry"]').trigger('click')
    await flushPromises()
    expect(getFileRawMock).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="file-browse-text"]').text()).toContain('retried')
  })

  it('右上角 × 按钮关闭', async () => {
    getFileRawMock.mockImplementation(async () => rawResponse('test', 'text/plain'))
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.emitted('close')).toBeUndefined()
    await wrapper.get('[data-testid="file-browse-close"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('Escape 键关闭', async () => {
    getFileRawMock.mockImplementation(async () => rawResponse('test', 'text/plain'))
    const wrapper = mountDialog()
    await flushPromises()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('backdrop mousedown.self 关闭', async () => {
    getFileRawMock.mockImplementation(async () => rawResponse('test', 'text/plain'))
    const wrapper = mountDialog()
    await flushPromises()

    await wrapper.get('[data-testid="file-browse-overlay"]').trigger('mousedown')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('内容区点击不关闭', async () => {
    getFileRawMock.mockImplementation(async () => rawResponse('selectable content', 'text/plain'))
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
    getFileRawMock.mockImplementation(async () => rawResponse('test', 'text/plain'))
    const wrapper = mountDialog({ filename: 'myfile.txt' })
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-title"]').text()).toBe('myfile.txt')
  })

  it('path 末段作为标题后备', async () => {
    getFileRawMock.mockImplementation(async () => rawResponse('test', 'text/plain'))
    const wrapper = mountDialog({ path: 'deep/nested/file.ts' })
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-title"]').text()).toBe('file.ts')
  })

  it('413 错误显示专属文案', async () => {
    getFileRawMock.mockImplementation(() =>
      Promise.reject(new ApiError({ code: 'response_too_large', message: 'too large', httpStatus: 413 })),
    )
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-error"]').text()).toContain('文件超过服务端大小上限')
  })

  it('403 错误显示目录不可用', async () => {
    getFileRawMock.mockImplementation(() =>
      Promise.reject(new ApiError({ code: 'directory_not_allowed', message: 'forbidden', httpStatus: 403 })),
    )
    const wrapper = mountDialog()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-browse-error"]').text()).toContain('目录不可用')
  })

  describe('焦点管理', () => {
    it('打开后 document.activeElement 在弹窗内', async () => {
      getFileRawMock.mockImplementation(async () => rawResponse('test', 'text/plain'))
      mountDialog({ realTeleport: true })
      await flushPromises()

      const overlay = document.body.querySelector('[data-testid="file-browse-overlay"]')
      expect(overlay).not.toBeNull()
      // activeElement 应在弹窗面板内
      const active = document.activeElement
      expect(active).not.toBe(document.body)
      expect(overlay?.contains(active)).toBe(true)
    })

    it('Tab 循环不逃出弹窗', async () => {
      getFileRawMock.mockImplementation(async () => rawResponse('test', 'text/plain'))
      mountDialog({ realTeleport: true })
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
      getFileRawMock.mockImplementation(() => Promise.reject(new Error('err')))
      mountDialog({ realTeleport: true })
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
      getFileRawMock.mockImplementation(async () => rawResponse('test', 'text/plain'))
      const trigger = document.createElement('button')
      trigger.tabIndex = 0
      trigger.textContent = 'trigger'
      document.body.appendChild(trigger)
      trigger.focus()
      expect(document.activeElement).toBe(trigger)

      const wrapper = mountDialog({ realTeleport: true })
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
    let resolveFirst!: (value: Response) => void
    let resolveSecond!: (value: Response) => void
    getFileRawMock
      .mockReturnValueOnce(new Promise<Response>((r) => { resolveFirst = r }))
      .mockReturnValueOnce(new Promise<Response>((r) => { resolveSecond = r }))

    const wrapper = mountDialog({ path: 'old.md' })
    await flushPromises()
    expect(wrapper.get('[data-testid="file-browse-loading"]').text()).toBe('加载中…')

    // 切目录后应发起新请求
    await wrapper.setProps({ path: 'new.md' })
    await flushPromises()

    // 旧请求 resolve 不应更新 UI
    resolveFirst(rawResponse('old content', 'text/plain'))
    await flushPromises()
    expect(wrapper.find('[data-testid="file-browse-text"]').exists()).toBe(false)

    // 新请求 resolve 才更新
    resolveSecond(rawResponse('new content', 'text/plain'))
    await flushPromises()
    expect(wrapper.get('[data-testid="file-browse-text"]').text()).toContain('new content')
  })

  it('终轮建议项1：image → text 切换，新加载开始即 revoke 旧图 objectURL（Blob 不滞留到关闭/卸载）', async () => {
    let n = 0
    createObjectURLMock.mockImplementation(() => `blob:file-browse-${++n}`)
    getFileRawMock
      .mockImplementationOnce(async () => rawResponse(PNG_BYTES, 'image/png'))
      .mockImplementationOnce(async () => rawResponse('switched text', 'text/plain'))
    const wrapper = mountDialog({ path: 'a.png' })
    await flushPromises()
    expect(wrapper.get('[data-testid="file-browse-image"]').attributes('src')).toBe('blob:file-browse-1')
    expect(revokeObjectURLMock).not.toHaveBeenCalled()

    await wrapper.setProps({ path: 'b.txt' })
    await flushPromises()
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:file-browse-1') // 切换即回收，不等关闭/卸载
    expect(wrapper.find('[data-testid="file-browse-image"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="file-browse-text"]').text()).toContain('switched text')
    expect(createObjectURLMock).toHaveBeenCalledTimes(1) // 文本分流不建新 URL
  })

  it('终轮建议项1：image → unsupported（白名单外 MIME）切换，同样在加载入口 revoke 旧图', async () => {
    let n = 0
    createObjectURLMock.mockImplementation(() => `blob:file-browse-${++n}`)
    getFileRawMock
      .mockImplementationOnce(async () => rawResponse(PNG_BYTES, 'image/png'))
      .mockImplementationOnce(async () => rawResponse(new Uint8Array([0x00, 0x01]), 'application/octet-stream'))
    const wrapper = mountDialog({ path: 'a.png' })
    await flushPromises()
    expect(wrapper.get('[data-testid="file-browse-image"]').attributes('src')).toBe('blob:file-browse-1')

    await wrapper.setProps({ path: 'b.bin' })
    await flushPromises()
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:file-browse-1')
    expect(wrapper.find('[data-testid="file-browse-image"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-browse-unsupported"]').exists()).toBe(true)
  })

  it('终轮建议项2：response.blob() 消费中关闭 dialog → resolve 后不创建 objectURL（零净泄漏）', async () => {
    const hanging = hangingImageBody()
    getFileRawMock.mockReturnValueOnce(Promise.resolve(hanging.response))
    const wrapper = mountDialog({ path: 'a.png' })
    await flushPromises() // 已推进至挂起的 await response.blob()
    expect(createObjectURLMock).not.toHaveBeenCalled()

    await wrapper.setProps({ open: false }) // 关闭 → requestGeneration++ 作废在途任务
    hanging.resolveBody(new Blob([PNG_BYTES], { type: 'image/png' }))
    await flushPromises()
    expect(createObjectURLMock).not.toHaveBeenCalled() // 未创建（亦无需 revoke——零净泄漏）
    expect(revokeObjectURLMock).not.toHaveBeenCalled()
  })

  it('终轮建议项2：response.blob() 消费中卸载 → resolve 后不创建 objectURL', async () => {
    const hanging = hangingImageBody()
    getFileRawMock.mockReturnValueOnce(Promise.resolve(hanging.response))
    const wrapper = mountDialog({ path: 'a.png' })
    await flushPromises()

    wrapper.unmount() // 卸载 → requestGeneration++ 作废在途任务
    hanging.resolveBody(new Blob([PNG_BYTES], { type: 'image/png' }))
    await flushPromises()
    expect(createObjectURLMock).not.toHaveBeenCalled()
  })

  it('终轮建议项2：response.text() 消费中切换 path → 旧文本不落地、不覆盖 B 态（真 body 消费竞态）', async () => {
    // 前序用例可能覆写过 createObjectURL 实现（vi.clearAllMocks 只清调用不还
    // 原实现）——此处显式还原默认值再断言。
    createObjectURLMock.mockImplementation(() => 'blob:file-browse-test')
    const hanging = hangingTextBody()
    getFileRawMock
      .mockReturnValueOnce(Promise.resolve(hanging.response)) // A：text body 挂起
      .mockImplementationOnce(async () => rawResponse(PNG_BYTES, 'image/png')) // B：图片
    const wrapper = mountDialog({ path: 'a.txt' })
    await flushPromises() // A 已推进至挂起的 await response.text()

    await wrapper.setProps({ path: 'b.png' })
    await flushPromises() // B 图片落地
    expect(wrapper.get('[data-testid="file-browse-image"]').attributes('src')).toBe('blob:file-browse-test')

    hanging.resolveText('stale A text')
    await flushPromises()
    expect(wrapper.get('[data-testid="file-browse-image"]').attributes('src')).toBe('blob:file-browse-test') // B 态未被覆盖
    expect(wrapper.find('[data-testid="file-browse-text"]').exists()).toBe(false) // A 文本未落地
  })
})
