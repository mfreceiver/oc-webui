import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import { invokeAction } from '../../api/endpoints'
import type { ActionInfo, ActionInvokeResult } from '../../api/protocol'
import ActionResultDialog from './ActionResultDialog.vue'

vi.mock('../../api/endpoints', () => ({ invokeAction: vi.fn() }))

const invokeActionMock = vi.mocked(invokeAction)
const mountedDialogs: { unmount: () => void }[] = []

function queryAction(name = 'status'): ActionInfo {
  return { name, kind: 'query', description: '查询服务器状态', requireConfirm: false }
}

function mountDialog(props: { open?: boolean; action: ActionInfo | null }) {
  const wrapper = mount(ActionResultDialog, {
    attachTo: document.body,
    props: { open: true, ...props },
  })
  mountedDialogs.push(wrapper)
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.useRealTimers()
  mountedDialogs.splice(0).forEach((wrapper) => wrapper.unmount())
  document.body.innerHTML = ''
})

describe('ActionResultDialog：query 查询状态机', () => {
  it('打开即 invokeAction(name, false)；loading（spinner+查询中…+计时）→ 结果替换为 markdown html', async () => {
    vi.useFakeTimers()
    let resolveQuery!: (value: ActionInvokeResult) => void
    invokeActionMock.mockReturnValue(new Promise<ActionInvokeResult>((resolve) => { resolveQuery = resolve }))
    mountDialog({ action: queryAction() })
    await flushPromises()
    expect(invokeActionMock).toHaveBeenCalledWith('status', false)
    const layer = document.body.querySelector('[data-testid="action-result"]')
    expect(layer?.classList.contains('dialog-shell')).toBe(true)
    expect(layer?.querySelector('#action-result-title')?.textContent).toBe('status')
    expect(layer?.textContent).toContain('查询中…')
    const spinnerEl = layer?.querySelector('[data-testid="action-loading-spinner"]')
    expect(spinnerEl).not.toBeNull()
    // R6.4：私有 spinner 并入全局 .spinner，仅尺寸覆盖留存
    expect(spinnerEl?.classList.contains('spinner')).toBe(true)
    expect(spinnerEl?.classList.contains('action-result-dialog__spinner')).toBe(true)
    expect(layer?.querySelector('[data-testid="action-invoke-elapsed"]')?.textContent).toBe('00:00')
    await vi.advanceTimersByTimeAsync(1000)
    expect(layer?.querySelector('[data-testid="action-invoke-elapsed"]')?.textContent).toBe('00:01')
    resolveQuery({ kind: 'query', markdown: '# 状态报告\n\n运行正常' })
    await flushPromises()
    expect(layer?.querySelector('[data-testid="action-result-body"]')?.innerHTML).toContain('<h1>状态报告</h1>')
    expect(layer?.textContent).toContain('运行正常')
    expect(layer?.querySelector('[data-testid="action-result-loading"]')).toBeNull()
  })

  it('空/缺失 markdown → 内联错误态（errorCopy 兜底文案），不渲染结果体', async () => {
    invokeActionMock.mockResolvedValue({ kind: 'query', markdown: '' })
    mountDialog({ action: queryAction() })
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-result-body"]')).toBeNull()
    const error = document.body.querySelector('[data-testid="action-result-error"]')
    expect(error).not.toBeNull()
    expect(error?.textContent).toContain('服务响应异常')
    document.body.innerHTML = ''
    invokeActionMock.mockResolvedValue({ kind: 'query' })
    mountDialog({ action: queryAction() })
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-result-body"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="action-result-error"]')?.textContent).toContain('服务响应异常')
  })

  it('query 收到 exec 形状 → 内联错误态（服务响应异常）', async () => {
    invokeActionMock.mockResolvedValue({ kind: 'exec', ok: true, exitCode: 0 })
    mountDialog({ action: queryAction() })
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-result-body"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="action-result-error"]')?.textContent).toContain('服务响应异常')
  })

  it('invoke 失败 → 内联错误态（errorCopy action 契约文案）', async () => {
    invokeActionMock.mockRejectedValue(
      new ApiError({ code: 'action_throttled', message: 'action_throttled (HTTP 429)', httpStatus: 429 }),
    )
    mountDialog({ action: queryAction() })
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-result-error"]')?.textContent).toContain('操作过于频繁，请稍后再试')
  })

  it('truncated:true → 底部「结果已截断」；false/缺省不显示', async () => {
    invokeActionMock.mockResolvedValue({ kind: 'query', markdown: '内容', truncated: true })
    mountDialog({ action: queryAction() })
    await flushPromises()
    const notice = document.body.querySelector('[data-testid="action-result-truncated"]')
    expect(notice).not.toBeNull()
    expect(notice?.textContent).toContain('结果已截断')
    document.body.innerHTML = ''
    invokeActionMock.mockResolvedValue({ kind: 'query', markdown: '内容', truncated: false })
    mountDialog({ action: queryAction() })
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-result-truncated"]')).toBeNull()
    document.body.innerHTML = ''
    invokeActionMock.mockResolvedValue({ kind: 'query', markdown: '内容' })
    mountDialog({ action: queryAction() })
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-result-truncated"]')).toBeNull()
  })
})

describe('ActionResultDialog：epoch 代次竞态', () => {
  it('切换 action 后，旧查询的晚到响应不回写（不污染新查询的 loading/结果）', async () => {
    const resolvers: Array<(value: ActionInvokeResult) => void> = []
    invokeActionMock.mockImplementation(
      () => new Promise<ActionInvokeResult>((resolve) => { resolvers.push(resolve) }),
    )
    const wrapper = mountDialog({ action: queryAction('status') })
    await flushPromises()
    await wrapper.setProps({ action: queryAction('logs') })
    await flushPromises()
    expect(invokeActionMock).toHaveBeenCalledTimes(2)
    expect(invokeActionMock).toHaveBeenNthCalledWith(2, 'logs', false)
    resolvers[0]({ kind: 'query', markdown: '# 旧结果' })
    await flushPromises()
    const layer = document.body.querySelector('[data-testid="action-result"]')
    expect(layer?.innerHTML).not.toContain('旧结果')
    expect(layer?.textContent).toContain('查询中…')
    resolvers[1]({ kind: 'query', markdown: '# 新结果' })
    await flushPromises()
    expect(layer?.querySelector('[data-testid="action-result-body"]')?.innerHTML).toContain('<h1>新结果</h1>')
  })

  it('loading 中关闭（open=false）→ 迟到响应不回写；重新打开同一 action 重新查询', async () => {
    let resolveQuery!: (value: ActionInvokeResult) => void
    // 首次调用：挂起待晚到 resolve；重开后的调用：永久挂起（只验证 loading 态）。
    invokeActionMock.mockImplementationOnce(
      () => new Promise<ActionInvokeResult>((resolve) => { resolveQuery = resolve }),
    )
    invokeActionMock.mockImplementation(() => new Promise<ActionInvokeResult>(() => {}))
    const wrapper = mountDialog({ action: queryAction() })
    await flushPromises()
    await wrapper.setProps({ open: false })
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-result"]')).toBeNull()
    resolveQuery({ kind: 'query', markdown: '# 已关闭的旧结果' })
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-result"]')).toBeNull()
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(invokeActionMock).toHaveBeenCalledTimes(2)
    const layer = document.body.querySelector('[data-testid="action-result"]')
    expect(layer?.textContent).toContain('查询中…')
    expect(layer?.innerHTML).not.toContain('已关闭的旧结果')
  })
})

describe('ActionResultDialog：关闭途径与体内点击豁免', () => {
  it('标题 X 关闭 → request-close', async () => {
    invokeActionMock.mockResolvedValue({ kind: 'query', markdown: '# ok' })
    const wrapper = mountDialog({ action: queryAction() })
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-testid="action-result-close"]')?.click()
    expect(wrapper.emitted('request-close')).toHaveLength(1)
  })

  it('Escape 关闭（组件自身 keydown，浮窗已关无共存冲突）', async () => {
    invokeActionMock.mockResolvedValue({ kind: 'query', markdown: '# ok' })
    const wrapper = mountDialog({ action: queryAction() })
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('request-close')).toHaveLength(1)
  })

  it('scrim 外点关闭（DialogShell mousedown.self → request-close）', async () => {
    invokeActionMock.mockResolvedValue({ kind: 'query', markdown: '# ok' })
    const wrapper = mountDialog({ action: queryAction() })
    await flushPromises()
    document.body
      .querySelector('[data-testid="action-result"]')
      ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: false }))
    expect(wrapper.emitted('request-close')).toHaveLength(1)
  })

  it('弹窗体内点击/选中文本不产生任何关闭（核心回归）', async () => {
    invokeActionMock.mockResolvedValue({ kind: 'query', markdown: '# 状态报告\n\n可复制文本' })
    const wrapper = mountDialog({ action: queryAction() })
    await flushPromises()
    const body = document.body.querySelector('[data-testid="action-result-body"]')
    expect(body).not.toBeNull()
    body?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    body?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    body?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    body?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c' }))
    expect(wrapper.emitted('request-close')).toBeUndefined()
    expect(document.body.querySelector('[data-testid="action-result"]')).not.toBeNull()
  })
})

describe('ActionResultDialog：elapsed 计时器生命周期', () => {
  it('loading 期间 interval 存活；结果到达即停止（fake timer 计数归零）', async () => {
    vi.useFakeTimers()
    let resolveQuery!: (value: ActionInvokeResult) => void
    invokeActionMock.mockReturnValue(new Promise<ActionInvokeResult>((resolve) => { resolveQuery = resolve }))
    mountDialog({ action: queryAction() })
    await flushPromises()
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1)
    resolveQuery({ kind: 'query', markdown: '# ok' })
    await flushPromises()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('loading 中卸载组件 → interval 随 scope 清理', async () => {
    vi.useFakeTimers()
    invokeActionMock.mockReturnValue(new Promise<ActionInvokeResult>(() => {}))
    const wrapper = mountDialog({ action: queryAction() })
    await flushPromises()
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1)
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
