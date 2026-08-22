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

describe('ActionsMenu：query 委托上抛（T9-C3，结果弹窗移交 ActionResultDialog）', () => {
  it('点击 query 项 → emit("action", action) 上抛；不 invoke、不自持结果弹层', async () => {
    const wrapper = await openMenu()
    invokeActionMock.mockResolvedValue({ kind: 'query', markdown: '# 不应被菜单消费' })
    clickAction('status')
    await flushPromises()
    expect(wrapper.emitted('action')).toHaveLength(1)
    expect(wrapper.emitted('action')?.[0]).toEqual([
      { name: 'status', kind: 'query', description: '查询服务器状态', requireConfirm: false },
    ])
    expect(invokeActionMock).not.toHaveBeenCalled()
    expect(document.body.querySelector('[data-testid="action-result"]')).toBeNull()
    expect(wrapper.emitted('toast')).toBeUndefined()
  })

  it('query 点击后菜单项保持可用（浏览类不再进入 in-flight 门）', async () => {
    const wrapper = await openMenu()
    clickAction('status')
    await flushPromises()
    expect(document.body.querySelector<HTMLButtonElement>('[data-testid="action-item-cleanup"]')?.disabled).toBe(false)
    expect(wrapper.emitted('action')).toHaveLength(1)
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
})
