import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import { getActions, invokeAction } from '../../api/endpoints'
import type { ActionCatalog } from '../../api/protocol'
import ActionsMenu from './ActionsMenu.vue'

vi.mock('../../api/endpoints', () => ({ getActions: vi.fn(), invokeAction: vi.fn() }))

const getActionsMock = vi.mocked(getActions)
const invokeActionMock = vi.mocked(invokeAction)
const mountedMenus: { unmount: () => void }[] = []

function catalogFixture(): ActionCatalog {
  return {
    enabled: true,
    actions: [
      { name: 'status', kind: 'query', description: '查询服务器状态', requireConfirm: false },
      { name: 'restart', kind: 'exec', description: '重启服务', requireConfirm: true },
      { name: 'cleanup', kind: 'exec', description: '清理临时文件', requireConfirm: false },
    ],
  }
}

function clickAction(name: string): void {
  document.querySelector<HTMLButtonElement>(`[data-testid="action-item-${name}"]`)?.click()
}

async function openMenu() {
  getActionsMock.mockResolvedValue(catalogFixture())
  const wrapper = mountMenu({ open: true })
  await flushPromises()
  return wrapper
}

function mountMenu(props: { open: boolean }) {
  const wrapper = mount(ActionsMenu, { attachTo: document.body, props })
  mountedMenus.push(wrapper)
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.useRealTimers()
  mountedMenus.splice(0).forEach((wrapper) => wrapper.unmount())
  document.body.innerHTML = ''
})

describe('ActionsMenu：catalog 状态机（T9-C1）', () => {
  it('打开即拉取 catalog；in-flight 显示 loading，不渲染列表', async () => {
    let resolveCatalog!: (value: ActionCatalog) => void
    getActionsMock.mockReturnValue(
      new Promise<ActionCatalog>((resolve) => {
        resolveCatalog = resolve
      }),
    )
    mountMenu({ open: true })
    await flushPromises()
    expect(getActionsMock).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-testid="actions-menu-loading"]')).not.toBeNull()
    expect(document.querySelector('[data-testid^="action-item-"]')).toBeNull()
    resolveCatalog(catalogFixture())
    await flushPromises()
    expect(document.querySelector('[data-testid="actions-menu-loading"]')).toBeNull()
    expect(document.querySelectorAll('[data-testid^="action-item-"]')).toHaveLength(3)
  })

  it('拉取失败 → 错误态文案 + 重试按钮再次调用 getActions', async () => {
    getActionsMock.mockRejectedValueOnce(new Error('network down'))
    getActionsMock.mockResolvedValueOnce(catalogFixture())
    mountMenu({ open: true })
    await flushPromises()
    const error = document.body.querySelector('[data-testid="actions-menu-error"]')
    expect(error).not.toBeNull()
    expect(error?.textContent).toContain('network down')
    document.body.querySelector<HTMLButtonElement>('[data-testid="actions-menu-retry"]')?.click()
    await flushPromises()
    expect(getActionsMock).toHaveBeenCalledTimes(2)
    expect(document.body.querySelectorAll('[data-testid^="action-item-"]')).toHaveLength(3)
  })

  it('成功渲染列表：kind 标注（query/exec）+ name/description', async () => {
    await openMenu()
    expect(document.body.querySelector('[data-testid="action-item-status"]')?.getAttribute('data-kind')).toBe('query')
    expect(document.body.querySelector('[data-testid="action-item-restart"]')?.getAttribute('data-kind')).toBe('exec')
    expect(document.body.querySelector('[data-testid="action-item-cleanup"]')?.getAttribute('data-kind')).toBe('exec')
    expect(document.body.textContent).toContain('查询服务器状态')
    expect(document.body.textContent).toContain('清理临时文件')
  })

  it('enabled=false → 单项灰字「操作未启用」，不渲染列表', async () => {
    getActionsMock.mockResolvedValue({ enabled: false, actions: catalogFixture().actions })
    mountMenu({ open: true })
    await flushPromises()
    const disabled = document.body.querySelector('[data-testid="actions-disabled"]')
    expect(disabled).not.toBeNull()
    expect(disabled?.textContent).toContain('操作未启用')
    expect(document.body.querySelector('[data-testid^="action-item-"]')).toBeNull()
  })
})

describe('ActionsMenu：exec invoke（T9-C2）', () => {
  it('requireConfirm 项：确认前零 invoke；确认后 invokeAction(name, true)', async () => {
    const wrapper = await openMenu()
    invokeActionMock.mockResolvedValue({ kind: 'exec', ok: true, exitCode: 0 })
    clickAction('restart')
    await flushPromises()
    const confirm = document.body.querySelector('[data-testid="action-confirm"]')
    expect(confirm).not.toBeNull()
    expect(confirm?.classList.contains('dialog-shell')).toBe(true)
    expect(confirm?.querySelector('#action-confirm-title')?.textContent).toBe('restart')
    expect(confirm?.textContent).toContain('重启服务')
    expect(invokeActionMock).not.toHaveBeenCalled()
    document.body.querySelector<HTMLButtonElement>('[data-testid="action-confirm-ok"]')?.click()
    await flushPromises()
    expect(invokeActionMock).toHaveBeenCalledTimes(1)
    expect(invokeActionMock).toHaveBeenCalledWith('restart', true)
    expect(document.body.querySelector('[data-testid="action-confirm"]')).toBeNull()
    expect(wrapper.emitted('toast')?.[0]).toEqual(['操作完成：exit 0', 'success'])
  })

  it('requireConfirm 项：取消确认不 invoke', async () => {
    await openMenu()
    clickAction('restart')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-testid="action-confirm-cancel"]')?.click()
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-confirm"]')).toBeNull()
    expect(invokeActionMock).not.toHaveBeenCalled()
  })

  it('无 requireConfirm 的 exec 项也需确认：取消不 invoke，执行才以 confirmed=true 调用', async () => {
    await openMenu()
    invokeActionMock.mockResolvedValue({ kind: 'exec', ok: true, exitCode: 0 })
    clickAction('cleanup')
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-confirm"]')).not.toBeNull()
    expect(invokeActionMock).not.toHaveBeenCalled()
    document.body.querySelector<HTMLButtonElement>('[data-testid="action-confirm-cancel"]')?.click()
    await flushPromises()
    expect(invokeActionMock).not.toHaveBeenCalled()
    clickAction('cleanup')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-testid="action-confirm-ok"]')?.click()
    await flushPromises()
    expect(invokeActionMock).toHaveBeenCalledWith('cleanup', true)
  })

  it('exec 成功 toast 完整 payload（exit 0 · 12ms）', async () => {
    const wrapper = await openMenu()
    invokeActionMock.mockResolvedValue({ kind: 'exec', ok: true, exitCode: 0, durationMs: 12 })
    clickAction('cleanup')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-testid="action-confirm-ok"]')?.click()
    await flushPromises()
    expect(wrapper.emitted('toast')?.[0]).toEqual(['操作完成：exit 0 · 12ms', 'success'])
  })

  it('exitCode/durationMs 缺省时省略对应段', async () => {
    const wrapper = await openMenu()
    invokeActionMock.mockResolvedValue({ kind: 'exec', ok: true })
    clickAction('cleanup')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-testid="action-confirm-ok"]')?.click()
    await flushPromises()
    expect(wrapper.emitted('toast')?.[0]).toEqual(['操作完成', 'success'])
  })

  it('exec ok=false → error toast 含退出码', async () => {
    const wrapper = await openMenu()
    invokeActionMock.mockResolvedValue({ kind: 'exec', ok: false, exitCode: 1 })
    clickAction('cleanup')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-testid="action-confirm-ok"]')?.click()
    await flushPromises()
    expect(wrapper.emitted('toast')?.[0]).toEqual(['操作失败：exit 1', 'error'])
  })
})

describe('ActionsMenu：query 结果弹层（T9-C3）', () => {
  async function openWithQueryResult(result: Record<string, unknown>) {
    const wrapper = await openMenu()
    invokeActionMock.mockResolvedValue(result as Awaited<ReturnType<typeof invokeAction>>)
    clickAction('status')
    await flushPromises()
    return wrapper
  }

  it('markdown 用既有 renderer 渲染弹层', async () => {
    await openWithQueryResult({ kind: 'query', markdown: '# 状态报告\n\n运行正常' })
    const layer = document.body.querySelector('[data-testid="action-result"]')
    expect(layer).not.toBeNull()
    expect(layer?.classList.contains('dialog-shell')).toBe(true)
    expect(layer?.querySelector('#action-result-title')?.textContent).toBe('status')
    expect(layer?.innerHTML).toContain('<h1>状态报告</h1>')
    expect(layer?.textContent).toContain('运行正常')
  })

  it('点击 query 即开带 spinner 和递增计时的查询中模态；完成后替换 markdown，Escape 关闭', async () => {
    const wrapper = await openMenu()
    vi.useFakeTimers()
    let resolveQuery!: (value: Awaited<ReturnType<typeof invokeAction>>) => void
    invokeActionMock.mockReturnValue(
      new Promise<Awaited<ReturnType<typeof invokeAction>>>((resolve) => {
        resolveQuery = resolve
      }),
    )
    clickAction('status')
    await flushPromises()
    const layer = document.body.querySelector('[data-testid="action-result"]')
    expect(layer?.querySelector('#action-result-title')?.textContent).toBe('status')
    expect(layer?.textContent).toContain('查询中…')
    const spinnerEl = layer?.querySelector('[data-testid="action-loading-spinner"]')
    expect(spinnerEl).not.toBeNull()
    // R6.4：私有 spinner 并入全局 .spinner，仅尺寸覆盖留存
    expect(spinnerEl?.classList.contains('spinner')).toBe(true)
    expect(spinnerEl?.classList.contains('actions-menu__spinner')).toBe(true)
    expect(layer?.querySelector('[data-testid="action-invoke-elapsed"]')?.textContent).toBe('00:00')
    await vi.advanceTimersByTimeAsync(1000)
    expect(layer?.querySelector('[data-testid="action-invoke-elapsed"]')?.textContent).toBe('00:01')
    resolveQuery({ kind: 'query', markdown: '# 状态报告' })
    await flushPromises()
    expect(layer?.innerHTML).toContain('<h1>状态报告</h1>')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-result"]')).toBeNull()
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  it('查询 loading 中关闭结果后，迟到响应不会重新打开弹层', async () => {
    await openMenu()
    let resolveQuery!: (value: Awaited<ReturnType<typeof invokeAction>>) => void
    invokeActionMock.mockReturnValue(new Promise((resolve) => { resolveQuery = resolve }))

    clickAction('status')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-testid="action-result-close"]')?.click()
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-result"]')).toBeNull()

    resolveQuery({ kind: 'query', markdown: '# 已关闭的旧结果' })
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-result"]')).toBeNull()
  })

  it('查询 loading 中关闭结果后，菜单操作项立即恢复可用', async () => {
    await openMenu()
    invokeActionMock.mockReturnValue(new Promise(() => {}) as Promise<Awaited<ReturnType<typeof invokeAction>>>)

    clickAction('status')
    await flushPromises()
    const item = document.body.querySelector<HTMLButtonElement>('[data-testid="action-item-cleanup"]')
    expect(item?.disabled).toBe(true)

    document.body.querySelector<HTMLButtonElement>('[data-testid="action-result-close"]')?.click()
    await flushPromises()
    expect(item?.disabled).toBe(false)
  })

  it('truncated:true → 弹层底部「结果已截断」', async () => {
    await openWithQueryResult({ kind: 'query', markdown: '内容', truncated: true })
    const notice = document.body.querySelector('[data-testid="action-result-truncated"]')
    expect(notice).not.toBeNull()
    expect(notice?.textContent).toContain('结果已截断')
  })

  it('truncated:false/undefined → 不显示截断提示', async () => {
    await openWithQueryResult({ kind: 'query', markdown: '内容', truncated: false })
    expect(document.body.querySelector('[data-testid="action-result-truncated"]')).toBeNull()
    document.body.innerHTML = ''
    await openWithQueryResult({ kind: 'query', markdown: '内容' })
    expect(document.body.querySelector('[data-testid="action-result-truncated"]')).toBeNull()
  })

  it('空/缺失 markdown → 错误态（errorCopy 兜底文案），不渲染空弹层', async () => {
    await openWithQueryResult({ kind: 'query', markdown: '' })
    expect(document.body.querySelector('[data-testid="action-result"]')).toBeNull()
    const error = document.body.querySelector('[data-testid="actions-menu-error"]')
    expect(error).not.toBeNull()
    expect(error?.textContent).toContain('服务响应异常')
    document.body.innerHTML = ''
    await openWithQueryResult({ kind: 'query' })
    expect(document.body.querySelector('[data-testid="action-result"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="actions-menu-error"]')?.textContent).toContain('服务响应异常')
  })

  it('query 收到 exec 形状时关闭 loading 模态并进入错误态', async () => {
    const wrapper = await openWithQueryResult({ kind: 'exec', ok: true, exitCode: 0 })
    expect(document.body.querySelector('[data-testid="action-result"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="actions-menu-error"]')?.textContent).toContain('服务响应异常')
    expect(wrapper.emitted('toast')).toBeUndefined()
  })
})

describe('ActionsMenu：invoke 错误与防重（T9-C4/C5）', () => {
  it('invoke 失败（429 action_throttled）→ toast error 映射文案', async () => {
    const wrapper = await openMenu()
    invokeActionMock.mockRejectedValue(
      new ApiError({ code: 'action_throttled', message: 'action_throttled (HTTP 429)', httpStatus: 429 }),
    )
    clickAction('cleanup')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-testid="action-confirm-ok"]')?.click()
    await flushPromises()
    expect(wrapper.emitted('toast')?.[0]).toEqual(['操作过于频繁，请稍后再试', 'error'])
  })

  it('in-flight 门：invoke 进行中列表项禁用，二次点击不触发新调用', async () => {
    await openMenu()
    invokeActionMock.mockReturnValue(new Promise(() => {}) as Promise<Awaited<ReturnType<typeof invokeAction>>>)
    clickAction('cleanup')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-testid="action-confirm-ok"]')?.click()
    await flushPromises()
    expect(invokeActionMock).toHaveBeenCalledTimes(1)
    const restartBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="action-item-restart"]')
    expect(restartBtn?.disabled).toBe(true)
    restartBtn?.click()
    await flushPromises()
    expect(invokeActionMock).toHaveBeenCalledTimes(1)
  })

  it('关闭菜单后迟到的 query 结果不重开结果弹窗', async () => {
    const wrapper = await openMenu()
    let resolveQuery!: (value: Awaited<ReturnType<typeof invokeAction>>) => void
    invokeActionMock.mockReturnValue(new Promise((resolve) => { resolveQuery = resolve }))

    clickAction('status')
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-result"]')).not.toBeNull()

    await wrapper.setProps({ open: false })
    resolveQuery({ kind: 'query', markdown: '# 过期结果' })
    await flushPromises()
    expect(document.body.querySelector('[data-testid="action-result"]')).toBeNull()
  })

  it('重新打开后，旧 query 的迟到结果不污染新菜单状态', async () => {
    const wrapper = await openMenu()
    let resolveQuery!: (value: Awaited<ReturnType<typeof invokeAction>>) => void
    invokeActionMock.mockReturnValueOnce(new Promise((resolve) => { resolveQuery = resolve }))

    clickAction('status')
    await flushPromises()
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    await flushPromises()
    resolveQuery({ kind: 'query', markdown: '# 旧结果' })
    await flushPromises()

    expect(document.body.querySelector('[data-testid="action-result"]')).toBeNull()
    expect(document.body.textContent).not.toContain('旧结果')
    expect(document.body.querySelectorAll('[data-testid^="action-item-"]')).toHaveLength(3)
  })
})
