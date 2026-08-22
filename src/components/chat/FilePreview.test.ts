// FilePreview.test.ts —— B5b-3（PHASE-5 L7）+ P5 收官（批次⑤）：/file/raw 裸字节查看器。
//
// fixture 纪律（工单测试行，P5 迁移后）：全部使用真实 HTTP 形态的裸 Response——
// 字节体（Uint8Array）+ 真实 Content-Type 头（服务端按文件真实 MIME 保真下发）；
// 字符串体由 undici 自动携带 text/plain;charset=UTF-8（与真实 wire 一致）。
// 载荷恒为 /file/raw 裸字节通道的裸 Response——服务端不产信封 JSON（旧
// LegacyContent 信封链路已随批次⑤整体拆除，严禁以信封 JSON 充当 /file/raw 载
// 荷）。缺 Content-Type 用例使用字节体（undici 语义：字节体不自动带 Content-Type），走 text-probe 字节探测真实可达路径。
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FilePreview, {
  TEXT_PREVIEW_MAX_CHARS,
  classifyRawContentType,
  looksBinaryText,
  normalizeContentType,
} from './FilePreview.vue'
import FilePreviewSource from './FilePreview.vue?raw'
import { ApiError } from '../../api/client'

const { getFileRaw } = vi.hoisted(() => ({ getFileRaw: vi.fn() }))
vi.mock('../../api/endpoints', () => ({ getFileRaw }))

/* --------------------------- Blob URL / a[click] mock --------------------------- */

const createObjectURLMock = vi.fn((_blob: Blob) => 'blob:file-viewer-test')
const revokeObjectURLMock = vi.fn()
const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL

let clickedAnchor: HTMLAnchorElement | undefined
let clickSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  getFileRaw.mockReset()
  createObjectURLMock.mockClear()
  revokeObjectURLMock.mockClear()
  URL.createObjectURL = createObjectURLMock as unknown as typeof URL.createObjectURL
  URL.revokeObjectURL = revokeObjectURLMock as unknown as typeof URL.revokeObjectURL
  clickedAnchor = undefined
  clickSpy = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(function (this: HTMLAnchorElement) {
      clickedAnchor = this
    })
})

afterEach(() => {
  URL.createObjectURL = originalCreateObjectURL
  URL.revokeObjectURL = originalRevokeObjectURL
  clickSpy.mockRestore()
  vi.clearAllMocks()
})

/** 真实 1×1 PNG 字节（P5：裸字节直读，无 base64 膨胀）。 */
const PNG_BYTES = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
  (ch) => ch.charCodeAt(0),
)

/** 构造 /file/raw 形态裸 Response；contentType=null 表示缺失（字节体不自动携带）。 */
function rawResponse(body: BodyInit, contentType: string | null): Response {
  const headers: Record<string, string> = {}
  if (contentType !== null) headers['Content-Type'] = contentType
  return new Response(body, { status: 200, headers })
}

/** mock：每次调用返回全新 Response（下载分流会重拉——body 只能消费一次）。 */
function mockRaw(body: BodyInit, contentType: string | null): void {
  getFileRaw.mockImplementation(() => rawResponse(body, contentType))
}

function viewer(props: Partial<{ directory: string; path: string; autoLoad: boolean }> = {}) {
  return mount(FilePreview, {
    props: { directory: '/work', path: 'docs/README.md', ...props },
  })
}

function apiError(init: { code: string; message?: string; httpStatus: number }): ApiError {
  return new ApiError({
    code: init.code,
    message: init.message ?? `${init.code} (HTTP ${init.httpStatus})`,
    httpStatus: init.httpStatus,
  })
}

describe('FilePreview：标题栏视觉规格', () => {
  it('标题栏去除文件类型图标，并与目录标题共用视觉规格和居中网格', () => {
    expect(FilePreviewSource).not.toMatch(/IconArticle/)
    expect(FilePreviewSource).toMatch(/class="file-viewer__head-spacer" aria-hidden="true"/)
    expect(FilePreviewSource).toMatch(/grid-template-columns:\s*var\(--file-title-control-size\) minmax\(0, 1fr\) var\(--file-title-control-size\)/)
    expect(FilePreviewSource).toMatch(/--file-title-height:\s*48px/)
    expect(FilePreviewSource).toMatch(/--file-title-control-size:\s*30px/)
    expect(FilePreviewSource).toMatch(/--file-title-font-size:\s*var\(--fs-small\)/)
    expect(FilePreviewSource).toMatch(/--file-title-font-family:\s*inherit/)
  })

  it('raw 通道纯度：仅 getFileRaw 裸字节直读，无信封/base64（atob）/protocol 导入遗产', () => {
    expect(FilePreviewSource).not.toMatch(/atob\s*\(/)
    expect(FilePreviewSource).not.toMatch(/getFileContent/)
    expect(FilePreviewSource).not.toMatch(/from '\.\.\/\.\.\/api\/protocol'/)
    // hygiene 收敛：下载导航走共享 utils/fileDownload，本地 triggerDownload 副本已拆
    expect(FilePreviewSource).not.toMatch(/function triggerDownload/)
    expect(FilePreviewSource).toMatch(/from '\.\.\/\.\.\/utils\/fileDownload'/)
  })

  it('标题左侧的返回按钮发出 close 事件', async () => {
    const wrapper = viewer({ autoLoad: false })

    const back = wrapper.get('[data-testid="file-preview-back"]')
    expect(back.attributes('aria-label')).toBe('返回文件列表')
    expect(back.attributes('title')).toBe('返回文件列表')
    await back.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})

describe('FilePreview：分类① text（Content-Type 分流）', () => {
  it('text/plain → 纯文本节点展示裸字节解码文本，文件名取 path 末段，emit loaded(contentType)', async () => {
    mockRaw('hello\n文件内容', 'text/plain; charset=utf-8')
    const wrapper = viewer()
    await flushPromises()
    expect(getFileRaw).toHaveBeenCalledWith('/work', 'docs/README.md')
    expect(wrapper.get('[data-testid="file-name"]').text()).toBe('README.md')
    const text = wrapper.get('[data-testid="file-text"]').text()
    expect(text).toBe('hello\n文件内容') // 原文，不是 JSON 包装
    expect(wrapper.find('[data-testid="file-image"]').exists()).toBe(false)
    expect(wrapper.emitted('loaded')?.[0]).toEqual(['text/plain'])
  })

  it('application/json（含 +json 后缀）→ 文本预览', async () => {
    mockRaw('{"a":1}', 'application/json')
    const wrapper = viewer({ path: 'conf/app.json' })
    await flushPromises()
    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('text')
    expect(wrapper.get('[data-testid="file-text"]').text()).toBe('{"a":1}')

    mockRaw('{"b":2}', 'application/vnd.api+json')
    const wrapper2 = viewer({ path: 'conf/api.json' })
    await flushPromises()
    expect(wrapper2.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('text')
  })

  it('缺失 Content-Type（退化链路）：字节可读 → text-probe 按文本成功预览', async () => {
    mockRaw(new Uint8Array([104, 105]), null) // "hi"，无 NUL
    const wrapper = viewer({ path: 'noct.log' })
    await flushPromises()
    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('text')
    expect(wrapper.get('[data-testid="file-text"]').text()).toBe('hi')
  })
})

describe('FilePreview：分类② 白名单 MIME blob: objectURL 预览', () => {
  it('真 PNG 字节 + image/png → blob: URL <img>，无外链，无下载按钮', async () => {
    mockRaw(PNG_BYTES, 'image/png')
    const wrapper = viewer({ path: 'assets/dot.png' })
    await flushPromises()
    const img = wrapper.get('[data-testid="file-image"]')
    expect(img.attributes('src')).toBe('blob:file-viewer-test') // 仅 blob: objectURL
    expect(img.attributes('alt')).toBe('dot.png')
    expect(wrapper.find('[data-testid="file-download"]').exists()).toBe(false)
    // 创建 objectURL 的正是响应 Blob（type 由 Content-Type 保真派生）
    const blob = createObjectURLMock.mock.calls[0]?.[0]
    expect(blob).toBeInstanceOf(Blob)
    expect(blob?.type.toLowerCase()).toBe('image/png')
    expect(revokeObjectURLMock).not.toHaveBeenCalled() // 预览期间 objectURL 存活
  })

  it('大写 MIME + 参数段（Image/PNG; charset=x）→ 归一后白名单命中 → 预览', async () => {
    mockRaw(PNG_BYTES, 'Image/PNG; charset=x')
    const wrapper = viewer({ path: 'a.png' })
    await flushPromises()
    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('image')
    expect(wrapper.get('[data-testid="file-image"]').attributes('src')).toBe('blob:file-viewer-test')
  })
})

describe('FilePreview：分类③ 白名单外/未知 binary → Blob 下载', () => {
  it('SVG（白名单外，绝不预览）→ a[download]，文件名取 path 末段，Blob URL 用后 revoke；下载经 getFileRaw 重拉', async () => {
    mockRaw('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>', 'image/svg+xml')
    const wrapper = viewer({ path: 'assets/logo.svg' })
    await flushPromises()
    // fail-safe：不预览 SVG/HTML
    expect(wrapper.find('[data-testid="file-image"]').exists()).toBe(false)
    const button = wrapper.get('[data-testid="file-download"]')
    expect(button.text()).toContain('logo.svg')
    expect(wrapper.get('[data-testid="file-download-hint"]').text()).toContain('image/svg+xml')
    await button.trigger('click')
    await flushPromises()
    expect(getFileRaw).toHaveBeenCalledTimes(2) // 预览分类 1 次 + 下载重拉 1 次（不持有 body）
    expect(createObjectURLMock).toHaveBeenCalledTimes(1)
    const blob = createObjectURLMock.mock.calls[0]?.[0]
    expect(blob).toBeInstanceOf(Blob)
    expect(blob.type.toLowerCase()).toBe('image/svg+xml')
    // 用后 revoke：下载点击后立即回收同一 Blob URL
    expect(revokeObjectURLMock).toHaveBeenCalledTimes(1)
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:file-viewer-test')
    // 下载形态：a[download] + blob href + path 末段文件名
    expect(clickedAnchor?.download).toBe('logo.svg')
    expect(clickedAnchor?.href).toContain('blob:file-viewer-test')
    // 卸载后无二次 revoke（下载 URL 已回收，图片 objectURL 不存在）
    wrapper.unmount()
    expect(revokeObjectURLMock).toHaveBeenCalledTimes(1)
  })

  it('application/octet-stream（服务端未知类型回退）→ 下载态', async () => {
    mockRaw(new Uint8Array([0x00, 0xff, 0xfe]), 'application/octet-stream')
    const wrapper = viewer({ path: 'blob.bin' })
    await flushPromises()
    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('download')
    expect(wrapper.get('[data-testid="file-download-hint"]').text()).toContain('octet-stream')
    expect(wrapper.find('[data-testid="file-image"]').exists()).toBe(false)
  })

  it('缺失 Content-Type 且字节含 NUL → text-probe 探测失败 → 转下载（fail-safe）', async () => {
    mockRaw(new Uint8Array([0x00, 0x01, 0x02]), null)
    const wrapper = viewer({ path: 'x.dat' })
    await flushPromises()
    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('download')
    expect(wrapper.get('[data-testid="file-download-hint"]').text()).toContain('二进制')
    expect(wrapper.find('[data-testid="file-image"]').exists()).toBe(false)
  })
})

describe('FilePreview：错误语义（413/403/其它）', () => {
  it('413 response_too_large → 错误提示 + 指引，绝不提供下载（未持有 content）', async () => {
    getFileRaw.mockRejectedValue(apiError({ code: 'response_too_large', httpStatus: 413 }))
    const wrapper = viewer()
    await flushPromises()
    const error = wrapper.get('[data-testid="file-error"]').text()
    expect(error).toContain('response_too_large')
    expect(error).toContain('大小上限')
    expect(wrapper.find('[data-testid="file-download"]').exists()).toBe(false)
    expect(createObjectURLMock).not.toHaveBeenCalled()
  })

  it('502 raw_decode_failed → errorCopy 文案（上游文件解码失败）', async () => {
    getFileRaw.mockRejectedValue(apiError({ code: 'raw_decode_failed', httpStatus: 502 }))
    const wrapper = viewer()
    await flushPromises()
    expect(wrapper.get('[data-testid="file-error"]').text()).toContain('上游文件解码失败')
  })

  it('403 directory_not_allowed → 「目录不可用」提示', async () => {
    getFileRaw.mockRejectedValue(apiError({ code: 'directory_not_allowed', httpStatus: 403 }))
    const wrapper = viewer()
    await flushPromises()
    expect(wrapper.get('[data-testid="file-error"]').text()).toContain('目录不可用')
  })

  it('其它 ApiError → errorCopy 风格文案 + 重试成功', async () => {
    getFileRaw
      .mockRejectedValueOnce(apiError({ code: 'network_error', httpStatus: 0 }))
      .mockImplementationOnce(() => rawResponse('retry ok', 'text/plain'))
    const wrapper = viewer()
    await flushPromises()
    expect(wrapper.get('[data-testid="file-error"]').text()).toContain('网络不可达')
    await wrapper.get('[data-testid="file-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="file-text"]').text()).toBe('retry ok')
  })
})

describe('FilePreview：「过大」分流 a)——渲染阈值超限但已持有 text', () => {
  it('超限文本不注入 DOM，转 Blob 下载（阈值注释工单依据）', async () => {
    const oversized = 'x'.repeat(TEXT_PREVIEW_MAX_CHARS + 1)
    mockRaw(oversized, 'text/plain; charset=utf-8')
    const wrapper = viewer({ path: 'huge.log' })
    await flushPromises()
    expect(wrapper.find('[data-testid="file-text"]').exists()).toBe(false)
    const hint = wrapper.get('[data-testid="file-download-hint"]').text()
    expect(hint).toContain('渲染阈值')
    await wrapper.get('[data-testid="file-download"]').trigger('click')
    expect(createObjectURLMock).toHaveBeenCalledTimes(1)
    const blob = createObjectURLMock.mock.calls[0]?.[0]
    expect(blob.type).toContain('text/plain')
    expect(clickedAnchor?.download).toBe('huge.log')
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:file-viewer-test')
  })
})

describe('FilePreview：生命周期与 objectURL 闭合', () => {
  it('autoLoad=false：用户触发加载', async () => {
    mockRaw('later', 'text/plain')
    const wrapper = viewer({ autoLoad: false })
    expect(getFileRaw).not.toHaveBeenCalled()
    await wrapper.get('[data-testid="file-load"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="file-text"]').text()).toBe('later')
  })

  it('path 替换：重拉且过期响应不落地（Snapshot 丢弃）', async () => {
    let release: (r: Response) => void = () => {}
    getFileRaw.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        release = resolve
      }),
    )
    getFileRaw.mockImplementationOnce(() => rawResponse('second', 'text/plain'))
    const wrapper = viewer({ path: 'a.txt' })
    await flushPromises()
    await wrapper.setProps({ path: 'b.txt' })
    release(rawResponse('stale-first', 'text/plain')) // 第一请求的过期响应
    await flushPromises()
    expect(wrapper.get('[data-testid="file-text"]').text()).toBe('second')
    expect(getFileRaw).toHaveBeenCalledTimes(2)
  })

  it('objectURL 生命周期：换图前 revoke 旧的；unmount 兜底回收新图', async () => {
    createObjectURLMock.mockReturnValueOnce('blob:url-1').mockReturnValueOnce('blob:url-2')
    getFileRaw.mockImplementationOnce(() => rawResponse(PNG_BYTES, 'image/png'))
    getFileRaw.mockImplementationOnce(() => rawResponse(new Uint8Array([71, 73, 70]), 'image/gif'))
    const wrapper = viewer({ path: 'a.png' })
    await flushPromises()
    expect(createObjectURLMock).toHaveBeenCalledTimes(1)
    expect(revokeObjectURLMock).not.toHaveBeenCalled() // 预览期间存活

    await wrapper.setProps({ path: 'b.gif' })
    await flushPromises()
    expect(createObjectURLMock).toHaveBeenCalledTimes(2)
    expect(revokeObjectURLMock).toHaveBeenCalledTimes(1)
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:url-1') // 替换新图前回收旧 URL
    expect(wrapper.get('[data-testid="file-image"]').attributes('src')).toBe('blob:url-2')

    wrapper.unmount()
    expect(revokeObjectURLMock).toHaveBeenCalledTimes(2)
    expect(revokeObjectURLMock).toHaveBeenLastCalledWith('blob:url-2') // 卸载兜底回收
  })

  it('unmount：回收在途图片 objectURL（不悬挂）', async () => {
    mockRaw(PNG_BYTES, 'image/png')
    const wrapper = viewer({ path: 'a.png' })
    await flushPromises()
    expect(revokeObjectURLMock).not.toHaveBeenCalled()
    wrapper.unmount()
    expect(revokeObjectURLMock).toHaveBeenCalledTimes(1)
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:file-viewer-test')
  })

  it('卸载钩子存在：未加载即卸载不抛错', () => {
    const wrapper = viewer({ autoLoad: false })
    expect(() => wrapper.unmount()).not.toThrow()
  })
})

describe('FilePreview：批次⑤评审竞态修复（BLOCK①/②）', () => {
  // BLOCK① 用例需要 body 读取可挂起——真实 Response 的 blob() 不可挂起，故用
  // Response 形桩：真实 Headers + 真实 Content-Type（分流事实不变），仅 body
  // 读取替换为可控 Promise（fixture 纪律的唯一定向例外）。
  function hangingImageResponse(): { response: Response; resolveBlob: (blob: Blob) => void } {
    let resolveBlob!: (blob: Blob) => void
    const blobPromise = new Promise<Blob>((resolve) => {
      resolveBlob = resolve
    })
    const response = {
      headers: new Headers({ 'Content-Type': 'image/png' }),
      blob: () => blobPromise,
    } as unknown as Response
    return { response, resolveBlob }
  }

  it('BLOCK①：response.blob() 挂起期间卸载 → resolve 后不创建 objectURL（零净泄漏）', async () => {
    const { response, resolveBlob } = hangingImageResponse()
    getFileRaw.mockReturnValueOnce(Promise.resolve(response))
    const wrapper = viewer({ path: 'a.png' })
    await flushPromises() // 已推进至挂起的 await response.blob()
    // 卸载不改 directory/path——旧实现仅比 requestKey 检查仍通过 → 泄漏；现靠 disposed 拦截
    wrapper.unmount()
    resolveBlob(new Blob([PNG_BYTES], { type: 'image/png' }))
    await flushPromises()
    expect(createObjectURLMock).not.toHaveBeenCalled() // 未创建（无需 revoke，零净泄漏）
    expect(revokeObjectURLMock).not.toHaveBeenCalled()
  })

  it('BLOCK① 对照：blob() 挂起期间 path 替换 → resolve 后旧图不落地、不覆盖 B 态', async () => {
    const { response, resolveBlob } = hangingImageResponse()
    getFileRaw.mockReturnValueOnce(Promise.resolve(response))
    getFileRaw.mockImplementationOnce(() => rawResponse('b text', 'text/plain'))
    const wrapper = viewer({ path: 'a.png' })
    await flushPromises()
    await wrapper.setProps({ path: 'b.txt' })
    await flushPromises()
    resolveBlob(new Blob([PNG_BYTES], { type: 'image/png' }))
    await flushPromises()
    expect(createObjectURLMock).not.toHaveBeenCalled() // 过期任务（快照失效）不创建
    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('text')
    expect(wrapper.get('[data-testid="file-text"]').text()).toBe('b text')
  })

  it('BLOCK②：A 下载挂起 → 切 B → A resolve 不触发下载（防「A 内容 B 文件名」）、不改 B 状态', async () => {
    getFileRaw.mockImplementationOnce(() => rawResponse('<svg xmlns="a"/>', 'image/svg+xml'))
    let releaseA!: (response: Response) => void
    getFileRaw.mockReturnValueOnce(new Promise<Response>((resolve) => { releaseA = resolve }))
    const wrapper = viewer({ path: 'a.svg' })
    await flushPromises()
    await wrapper.get('[data-testid="file-download"]').trigger('click')
    await flushPromises() // A 的下载重拉挂起中

    getFileRaw.mockImplementationOnce(() => rawResponse('b text', 'text/plain'))
    await wrapper.setProps({ path: 'b.txt' })
    await flushPromises()
    releaseA(rawResponse('<svg xmlns="a"/>', 'image/svg+xml'))
    await flushPromises()

    expect(createObjectURLMock).not.toHaveBeenCalled() // 过期任务不触发下载
    expect(clickedAnchor).toBeUndefined() // 无 a[download] 点击（含「A 内容 B 文件名」形态）
    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('text')
    expect(wrapper.get('[data-testid="file-text"]').text()).toBe('b text')
  })

  it('BLOCK②：A 下载挂起 → 切 B → A reject 不把 B 状态改 failed', async () => {
    getFileRaw.mockImplementationOnce(() => rawResponse('<svg xmlns="a"/>', 'image/svg+xml'))
    let rejectA!: (error: unknown) => void
    getFileRaw.mockReturnValueOnce(new Promise<Response>((_, reject) => { rejectA = reject }))
    const wrapper = viewer({ path: 'a.svg' })
    await flushPromises()
    await wrapper.get('[data-testid="file-download"]').trigger('click')
    await flushPromises()

    getFileRaw.mockImplementationOnce(() => rawResponse('b ok', 'text/plain'))
    await wrapper.setProps({ path: 'b.txt' })
    await flushPromises()
    rejectA(apiError({ code: 'network_error', httpStatus: 0 }))
    await flushPromises()

    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('text')
    expect(wrapper.get('[data-testid="file-text"]').text()).toBe('b ok')
    expect(wrapper.find('[data-testid="file-error"]').exists()).toBe(false)
  })

  it('BLOCK②：A 下载挂起 → 卸载 → resolve 仍不触发下载', async () => {
    getFileRaw.mockImplementationOnce(() => rawResponse('<svg xmlns="a"/>', 'image/svg+xml'))
    let releaseA!: (response: Response) => void
    getFileRaw.mockReturnValueOnce(new Promise<Response>((resolve) => { releaseA = resolve }))
    const wrapper = viewer({ path: 'a.svg' })
    await flushPromises()
    await wrapper.get('[data-testid="file-download"]').trigger('click')
    await flushPromises()
    wrapper.unmount()
    releaseA(rawResponse('<svg xmlns="a"/>', 'image/svg+xml'))
    await flushPromises()
    expect(createObjectURLMock).not.toHaveBeenCalled()
    expect(clickedAnchor).toBeUndefined()
  })
})

describe('classifyRawContentType / normalizeContentType / looksBinaryText：纯函数分流', () => {
  it('normalizeContentType：取 ; 前 type/subtype、trim、小写；null → 空串', () => {
    expect(normalizeContentType('text/plain; charset=utf-8')).toBe('text/plain')
    expect(normalizeContentType('  Image/PNG ')).toBe('image/png')
    expect(normalizeContentType('')).toBe('')
    expect(normalizeContentType(null)).toBe('')
  })

  it('classifyRawContentType：四路分流表', () => {
    expect(classifyRawContentType('image/png')).toBe('image')
    expect(classifyRawContentType('image/webp; charset=x')).toBe('image')
    expect(classifyRawContentType('IMAGE/JPEG')).toBe('image') // 大写归一
    expect(classifyRawContentType('text/markdown')).toBe('text')
    expect(classifyRawContentType('application/json')).toBe('text')
    expect(classifyRawContentType('application/vnd.api+json')).toBe('text')
    expect(classifyRawContentType('image/svg+xml')).toBe('binary') // SVG 绝不预览
    expect(classifyRawContentType('application/octet-stream')).toBe('binary')
    expect(classifyRawContentType('text/html')).toBe('text') // 按文本渲染（无 v-html，无注入面）
    expect(classifyRawContentType(null)).toBe('text-probe') // 缺类型 → 字节探测
    expect(classifyRawContentType('')).toBe('text-probe')
  })

  it('looksBinaryText：NUL 探测', () => {
    expect(looksBinaryText('plain text')).toBe(false)
    expect(looksBinaryText('a\u0000b')).toBe(true)
  })
})
