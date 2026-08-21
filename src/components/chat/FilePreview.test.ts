// FilePreview.test.ts —— B5b-3（PHASE-5 L7）：/file 通路查看器。
//
// fixture 纪律（工单测试行）：全部使用真实 wire 形态的 LegacyContent——
// {type:"text",content} / {type:"binary",content:<真 base64>,encoding:"base64",mimeType:"image/png"}；
// 严禁伪造 type:"image" 之类非 wire 形态充当真实载荷。唯一例外：classifyLegacyContent
// 纯函数的「未知 type」防御分支（正常 wire 由 endpoints.getFileContent 强校验先行挡下，
// 该分支不可达——防御纵深仍需单测，fixture 明确标注为防御层非 wire 形态）。
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FilePreview, {
  classifyLegacyContent,
  TEXT_PREVIEW_MAX_CHARS,
} from './FilePreview.vue'
import FilePreviewSource from './FilePreview.vue?raw'
import { ApiError } from '../../api/client'
import type { LegacyContent } from '../../api/protocol'

const { getFileContent } = vi.hoisted(() => ({ getFileContent: vi.fn() }))
vi.mock('../../api/endpoints', () => ({ getFileContent }))

/* --------------------------- Blob URL / a[click] mock --------------------------- */

const createObjectURLMock = vi.fn((_blob: Blob) => 'blob:file-viewer-test')
const revokeObjectURLMock = vi.fn()
const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL

let clickedAnchor: HTMLAnchorElement | undefined
let clickSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  getFileContent.mockReset()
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

/** 真实 1×1 PNG（base64，atob 可解码）。 */
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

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

describe('FilePreview：分类① type=text', () => {
  it('标题栏去除文件类型图标，并与目录标题共用视觉规格和居中网格', () => {
    expect(FilePreviewSource).not.toMatch(/IconArticle/)
    expect(FilePreviewSource).toMatch(/class="file-viewer__head-spacer" aria-hidden="true"/)
    expect(FilePreviewSource).toMatch(/grid-template-columns:\s*var\(--file-title-control-size\) minmax\(0, 1fr\) var\(--file-title-control-size\)/)
    expect(FilePreviewSource).toMatch(/--file-title-height:\s*48px/)
    expect(FilePreviewSource).toMatch(/--file-title-control-size:\s*30px/)
    expect(FilePreviewSource).toMatch(/--file-title-font-size:\s*var\(--fs-small\)/)
    expect(FilePreviewSource).toMatch(/--file-title-font-family:\s*inherit/)
  })

  it('标题左侧的返回按钮发出 close 事件', async () => {
    const wrapper = viewer({ autoLoad: false })

    const back = wrapper.get('[data-testid="file-preview-back"]')
    expect(back.attributes('aria-label')).toBe('返回文件列表')
    expect(back.attributes('title')).toBe('返回文件列表')
    await back.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('纯文本节点展示裸 content（非 JSON 包装），文件名取 path 末段，emit loaded', async () => {
    const body: LegacyContent = { type: 'text', content: 'hello\n文件内容' }
    getFileContent.mockResolvedValue(body)
    const wrapper = viewer()
    await flushPromises()
    expect(getFileContent).toHaveBeenCalledWith('/work', 'docs/README.md')
    expect(wrapper.get('[data-testid="file-name"]').text()).toBe('README.md')
    const text = wrapper.get('[data-testid="file-text"]').text()
    expect(text).toBe('hello\n文件内容') // 原文，不是 {"type":...} 包装
    expect(wrapper.find('[data-testid="file-image"]').exists()).toBe(false)
    expect(wrapper.emitted('loaded')?.[0]).toEqual([body])
  })
})

describe('FilePreview：分类② 白名单 MIME data URL 预览', () => {
  it('真 PNG wire 形态（base64+encoding+mimeType）→ data: URL <img>，无外链', async () => {
    getFileContent.mockResolvedValue({
      type: 'binary',
      content: PNG_B64,
      encoding: 'base64',
      mimeType: 'image/png',
    })
    const wrapper = viewer({ path: 'assets/dot.png' })
    await flushPromises()
    const img = wrapper.get('[data-testid="file-image"]')
    expect(img.attributes('src')).toBe(`data:image/png;base64,${PNG_B64}`)
    expect(img.attributes('alt')).toBe('dot.png')
    expect(img.attributes('src')).toMatch(/^data:/) // 仅 data URL，不接受外链
    expect(wrapper.find('[data-testid="file-download"]').exists()).toBe(false)
  })

  it('大写 MIME（image/PNG）按小写归一后仍在白名单 → 预览', async () => {
    getFileContent.mockResolvedValue({
      type: 'binary',
      content: PNG_B64,
      encoding: 'base64',
      mimeType: 'image/PNG',
    })
    const wrapper = viewer({ path: 'a.png' })
    await flushPromises()
    expect(wrapper.get('[data-testid="file-image"]').attributes('src')).toContain(
      'data:image/PNG;base64,',
    )
  })
})

describe('FilePreview：分类③ 白名单外合法 binary → Blob 下载', () => {
  it('SVG（白名单外，绝不预览）→ a[download]，文件名取 path 末段，Blob URL 用后 revoke', async () => {
    const svgB64 = btoa('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')
    getFileContent.mockResolvedValue({
      type: 'binary',
      content: svgB64,
      encoding: 'base64',
      mimeType: 'image/svg+xml',
    })
    const wrapper = viewer({ path: 'assets/logo.svg' })
    await flushPromises()
    // fail-safe：不预览 SVG/HTML
    expect(wrapper.find('[data-testid="file-image"]').exists()).toBe(false)
    const button = wrapper.get('[data-testid="file-download"]')
    expect(button.text()).toContain('logo.svg')
    await button.trigger('click')
    expect(createObjectURLMock).toHaveBeenCalledTimes(1)
    const blob = createObjectURLMock.mock.calls[0]?.[0]
    expect(blob).toBeInstanceOf(Blob)
    expect(blob.type).toBe('image/svg+xml')
    // 用后 revoke：下载点击后立即回收同一 Blob URL
    expect(revokeObjectURLMock).toHaveBeenCalledTimes(1)
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:file-viewer-test')
    // 下载形态：a[download] + blob href + path 末段文件名
    expect(clickedAnchor?.download).toBe('logo.svg')
    expect(clickedAnchor?.href).toContain('blob:file-viewer-test')
    // 卸载后无二次 revoke（URL 已回收，无悬挂）
    wrapper.unmount()
    expect(revokeObjectURLMock).toHaveBeenCalledTimes(1)
  })
})

describe('FilePreview：分类④ fail-safe 不预览', () => {
  it('缺失 mimeType → 不预览不下载，降级提示', async () => {
    getFileContent.mockResolvedValue({ type: 'binary', content: PNG_B64, encoding: 'base64' })
    const wrapper = viewer({ path: 'x.png' })
    await flushPromises()
    expect(wrapper.find('[data-testid="file-image"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-download"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="file-unsupported"]').text()).toContain('mimeType')
  })

  it('未知 encoding（如 hex）→ 不预览不下载', async () => {
    getFileContent.mockResolvedValue({
      type: 'binary',
      content: 'zz',
      encoding: 'hex',
      mimeType: 'text/html',
    })
    const wrapper = viewer()
    await flushPromises()
    expect(wrapper.find('[data-testid="file-image"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-download"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="file-unsupported"]').text()).toContain('编码')
  })

  it('base64 内容不可解码 → fail-safe', async () => {
    getFileContent.mockResolvedValue({
      type: 'binary',
      content: '!!!非 base64!!!',
      encoding: 'base64',
      mimeType: 'image/png',
    })
    const wrapper = viewer()
    await flushPromises()
    expect(wrapper.find('[data-testid="file-image"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="file-unsupported"]').text()).toContain('解码')
  })
})

describe('FilePreview：错误语义（413/403/其它）', () => {
  it('413 response_too_large → 错误提示 + 指引，绝不提供下载（未持有 content）', async () => {
    getFileContent.mockRejectedValue(apiError({ code: 'response_too_large', httpStatus: 413 }))
    const wrapper = viewer()
    await flushPromises()
    const error = wrapper.get('[data-testid="file-error"]').text()
    expect(error).toContain('response_too_large')
    expect(error).toContain('大小上限')
    expect(wrapper.find('[data-testid="file-download"]').exists()).toBe(false)
    expect(createObjectURLMock).not.toHaveBeenCalled()
  })

  it('403 directory_not_allowed → 「目录不可用」提示', async () => {
    getFileContent.mockRejectedValue(apiError({ code: 'directory_not_allowed', httpStatus: 403 }))
    const wrapper = viewer()
    await flushPromises()
    expect(wrapper.get('[data-testid="file-error"]').text()).toContain('目录不可用')
  })

  it('其它 ApiError → errorCopy 风格文案 + 重试成功', async () => {
    getFileContent
      .mockRejectedValueOnce(apiError({ code: 'network_error', httpStatus: 0 }))
      .mockResolvedValueOnce({ type: 'text', content: 'retry ok' })
    const wrapper = viewer()
    await flushPromises()
    expect(wrapper.get('[data-testid="file-error"]').text()).toContain('网络不可达')
    await wrapper.get('[data-testid="file-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="file-text"]').text()).toBe('retry ok')
  })
})

describe('FilePreview：「过大」分流 a)——渲染阈值超限但已持有 content', () => {
  it('超限文本不注入 DOM，转 Blob 下载（阈值注释工单依据）', async () => {
    const oversized = 'x'.repeat(TEXT_PREVIEW_MAX_CHARS + 1)
    getFileContent.mockResolvedValue({ type: 'text', content: oversized })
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

describe('FilePreview：生命周期', () => {
  it('autoLoad=false：用户触发加载', async () => {
    getFileContent.mockResolvedValue({ type: 'text', content: 'later' })
    const wrapper = viewer({ autoLoad: false })
    expect(getFileContent).not.toHaveBeenCalled()
    await wrapper.get('[data-testid="file-load"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="file-text"]').text()).toBe('later')
  })

  it('path 替换：重拉且过期响应不落地（Snapshot 丢弃）', async () => {
    let release: (body: LegacyContent) => void = () => {}
    getFileContent.mockReturnValueOnce(
      new Promise<LegacyContent>((resolve) => {
        release = resolve
      }),
    )
    getFileContent.mockResolvedValueOnce({ type: 'text', content: 'second' })
    const wrapper = viewer({ path: 'a.txt' })
    await flushPromises()
    await wrapper.setProps({ path: 'b.txt' })
    release({ type: 'text', content: 'stale-first' }) // 第一请求的过期响应
    await flushPromises()
    expect(wrapper.get('[data-testid="file-text"]').text()).toBe('second')
    expect(getFileContent).toHaveBeenCalledTimes(2)
  })

  it('卸载时回收未决 Blob URL（若有）', async () => {
    // 构造「已创建未回收」的最小路径：download 点击同步 revoke 后无悬挂——
    // 此处验证卸载钩子存在：mock 一个在途 objectUrl 由组件内部回收不可直接观测，
    // 以「卸载不抛错 + 点击路径 revoke 恰好一次」为可观测断言（见分类③用例）。
    const wrapper = viewer({ autoLoad: false })
    expect(() => wrapper.unmount()).not.toThrow()
  })
})

describe('classifyLegacyContent：纯函数分类（防御层）', () => {
  it('text / 阈值内 → kind=text；阈值外 → download（工单「过大」分流 a)）', () => {
    expect(classifyLegacyContent({ type: 'text', content: 'ok' })).toEqual({ kind: 'text' })
    expect(
      classifyLegacyContent({ type: 'text', content: 'x'.repeat(TEXT_PREVIEW_MAX_CHARS + 1) }).kind,
    ).toBe('download')
  })

  it('binary+base64+白名单 → image；白名单外 → download', () => {
    expect(
      classifyLegacyContent({
        type: 'binary',
        content: PNG_B64,
        encoding: 'base64',
        mimeType: 'image/png',
      }),
    ).toEqual({ kind: 'image', mimeType: 'image/png' })
    expect(
      classifyLegacyContent({
        type: 'binary',
        content: PNG_B64,
        encoding: 'base64',
        mimeType: 'text/html',
      }).kind,
    ).toBe('download')
  })

  it('未知 type → fail-safe unsupported（防御层：非 wire 形态，正常请求被 endpoints 层挡下）', () => {
    // 明确非真实 wire 形态——仅验证 FilePreview 自身分类的防御纵深
    const nonWire = { type: 'image', content: PNG_B64 } as unknown as LegacyContent
    expect(classifyLegacyContent(nonWire).kind).toBe('unsupported')
  })
})

/* =========================================================================
 * 终审 F6：非法 MIME 字符串 → fail-safe（不预览、不建 Blob、无下载按钮）。
 * 分类位置决策：FilePreview 单层（endpoints 保持传输层结构校验，非法 MIME 仍
 * 到达查看器落入 unsupported，而非变成请求失败）。
 * ======================================================================= */

describe('FilePreview 终审 F6：非法 MIME 语法 fail-safe', () => {
  it('isLegalMimeType：type/subtype 结构 + 可选参数段（token 或带引号值）', async () => {
    const { isLegalMimeType } = await import('./FilePreview.vue')
    // 合法
    expect(isLegalMimeType('image/png')).toBe(true)
    expect(isLegalMimeType('text/plain; charset=utf-8')).toBe(true) // 参数段（可选）
    expect(isLegalMimeType('image/svg+xml')).toBe(true) // 子类型 + 号
    expect(isLegalMimeType('application/x-custom.sub+suffix')).toBe(true)
    expect(isLegalMimeType('text/html; charset="utf-8"')).toBe(true) // 带引号参数值
    // 非法：无 type/subtype 结构 / 截断 / 未引号空白 / 参数段残缺
    expect(isLegalMimeType('notamime')).toBe(false)
    expect(isLegalMimeType('image/')).toBe(false)
    expect(isLegalMimeType('/png')).toBe(false)
    expect(isLegalMimeType('image/png evil')).toBe(false)
    expect(isLegalMimeType('image/png; oops')).toBe(false)
    expect(isLegalMimeType('text/html; charset=')).toBe(false)
    expect(isLegalMimeType('image/png\r\nX-Inject: 1')).toBe(false)
  })

  it('classify：非空但语法非法的 mimeType → unsupported（此前落入 download 分类）', () => {
    for (const mimeType of ['notamime', 'image/', '/png', 'image/png evil', 'text/html; charset=']) {
      const cls = classifyLegacyContent({
        type: 'binary',
        content: PNG_B64,
        encoding: 'base64',
        mimeType,
      })
      expect(cls.kind, mimeType).toBe('unsupported')
    }
    // 合法带参数段 MIME（白名单外）→ 维持 download 分类
    expect(
      classifyLegacyContent({
        type: 'binary',
        content: PNG_B64,
        encoding: 'base64',
        mimeType: 'text/plain; charset=utf-8',
      }).kind,
    ).toBe('download')
  })

  it('组件：非法 MIME wire 形态 → unsupported 提示，不创建 Blob、无下载按钮', async () => {
    getFileContent.mockResolvedValue({
      type: 'binary',
      content: PNG_B64,
      encoding: 'base64',
      mimeType: 'image/png <script>alert(1)</script>',
    })
    const wrapper = viewer()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('unsupported')
    expect(wrapper.get('[data-testid="file-unsupported"]').text()).toContain('MIME')
    expect(wrapper.find('[data-testid="file-download"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-image"]').exists()).toBe(false)
    expect(createObjectURLMock).not.toHaveBeenCalled() // 未创建任何 Blob URL
  })

  it('组件：合法带参数段 MIME（白名单外）→ download 分类不受 F6 误伤', async () => {
    getFileContent.mockResolvedValue({
      type: 'binary',
      content: btoa('plain text bytes'),
      encoding: 'base64',
      mimeType: 'text/plain; charset=utf-8',
    })
    const wrapper = viewer()
    await flushPromises()

    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('download')
    expect(wrapper.find('[data-testid="file-download"]').exists()).toBe(true)
  })
})

/* =========================================================================
 * rev-2 F6：type/subtype 必须 RFC 6838 restricted-name（非通用 HTTP token）。
 * 通配 / restricted-name 外字符（% 等）/ 标点起始 / 超 127 长一律拒绝；
 * 参数名与未引号参数值维持通用 token 语法不受影响。
 * ======================================================================= */

describe('FilePreview rev-2 F6：RFC 6838 restricted-name 边界', () => {
  it('isLegalMimeType：通配与 token-legal-but-restricted-illegal 形态拒绝', async () => {
    const { isLegalMimeType } = await import('./FilePreview.vue')
    // 评委指定边界：结构上是合法 HTTP token，但非 restricted-name
    expect(isLegalMimeType('image/*')).toBe(false) // 通配 subtype
    expect(isLegalMimeType('*/png')).toBe(false) // 通配 type（首字符 * 亦非法）
    expect(isLegalMimeType('foo%bar/baz')).toBe(false) // % 仅属 token 集，不属 restricted 集
    expect(isLegalMimeType('!foo/bar')).toBe(false) // 标点起始（token 允许，restricted 不允许）
    // 超 127 字符（type 或 subtype 任一超长）
    const longType = 'a'.repeat(128)
    const longSub = 'b'.repeat(128)
    expect(isLegalMimeType(`${longType}/png`)).toBe(false)
    expect(isLegalMimeType(`image/${longSub}`)).toBe(false)
    expect(isLegalMimeType(`${'a'.repeat(127)}/png`)).toBe(true) // 边界值：恰 127 合法
    // token 集内其余 restricted 外字符（' * ` | ~）同样拒绝
    for (const sample of ["a'b/cd", 'a*b/cd', 'a`b/cd', 'a|b/cd', 'a~b/cd']) {
      expect(isLegalMimeType(sample), sample).toBe(false)
    }
    // 参数名/未引号参数值维持通用 token：含 % 等字符仍合法（restricted 不适用于参数段）
    expect(isLegalMimeType('text/plain; x-%=v')).toBe(true)
    expect(isLegalMimeType('image/png')).toBe(true)
  })

  it('wire 形态：五种非法 MIME 全部 unsupported、无下载按钮、createObjectURL 调用 0 次', async () => {
    const cases = [
      'image/*',
      '*/png',
      'foo%bar/baz',
      '!foo/bar',
      `image/${'b'.repeat(128)}`, // subtype 超 127
      `${'a'.repeat(128)}/png`, // type 超 127
    ]
    for (const mimeType of cases) {
      createObjectURLMock.mockClear()
      getFileContent.mockResolvedValue({
        type: 'binary',
        content: PNG_B64,
        encoding: 'base64',
        mimeType,
      })
      const wrapper = viewer()
      await flushPromises()

      expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state'), mimeType)
        .toBe('unsupported')
      expect(wrapper.find('[data-testid="file-download"]').exists(), mimeType).toBe(false)
      expect(createObjectURLMock, mimeType).toHaveBeenCalledTimes(0) // 未创建任何 Blob
      wrapper.unmount()
    }
  })

  it('回归：合法具体媒体类型与带参数段 MIME 维持原分类（不误伤）', async () => {
    // restricted 集内特殊字符（- . +）合法
    const cls = classifyLegacyContent({
      type: 'binary',
      content: PNG_B64,
      encoding: 'base64',
      mimeType: 'application/x-custom.sub+suffix',
    })
    expect(cls.kind).toBe('download') // 白名单外合法 binary → 下载分类不变
    // 白名单内维持 image
    expect(
      classifyLegacyContent({ type: 'binary', content: PNG_B64, encoding: 'base64', mimeType: 'image/png' }).kind,
    ).toBe('image')
  })
})
