/**
 * Sidebar B5b-1 v4 全局模式测试（工单 §2.2 B5b-1「测试」行：Sidebar 收藏行 0 独立请求
 * + §5.1 扇出归零验收）：recentGlobalMode=true 时展开收藏行零 getSessions 调用
 * （数据源 = recentGroupsByKey 全局分组）；组内三分类渲染；degraded 横幅/加载更多。
 * legacy 路径（轻量拉取）行为由 HomeView.test 覆盖，此处只锚定互斥面。
 */
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Sidebar, { __resetSidebarMemory } from './Sidebar.vue'
import { getSessions } from '../api/endpoints'
import type { DirectoryEntry, SessionSkeleton } from '../api/protocol'

vi.mock('../api/endpoints', () => ({
  getSessions: vi.fn(),
  isGlobalSessionsMode: vi.fn(() => false),
}))

const dirs: DirectoryEntry[] = [
  { directory: '/p/a', activeRootSessionCount: 2 },
  { directory: '/p/b', activeRootSessionCount: 0 },
]

function sess(id: string, dir: string, updated?: string): SessionSkeleton {
  return { id, directory: dir, title: id, time: { updated } }
}

function mountSidebar(overrides: Record<string, unknown> = {}) {
  return mount(Sidebar, {
    props: {
      directories: dirs,
      directory: null,
      sessions: [],
      statuses: {},
      search: '',
      recentSessions: [sess('r1', '/p/a', new Date().toISOString())],
      favorites: ['/p/a', '/p/b'],
      favoriteKeys: new Set(['p/a', 'p/b']),
      recentGlobalMode: true,
      recentPrecise: true,
      recentGroupsByKey: {
        'p/a': [sess('a1', '/p/a', new Date().toISOString())],
      },
      ...overrides,
    },
  })
}

/** 收藏行（data-dir 定位）的展开 chevron。 */
function chevronOf(wrapper: ReturnType<typeof mountSidebar>, dir: string) {
  const row = wrapper.findAll('[data-testid="project-row"]').find((r) => r.attributes('data-dir') === dir)
  return row!.get('[data-testid="project-chevron"]')
}

beforeEach(() => {
  __resetSidebarMemory()
  vi.mocked(getSessions).mockReset()
})

afterEach(() => {
  __resetSidebarMemory()
})

describe('Sidebar v4 全局模式（B5b-1）', () => {
  it('§5.1 验收：展开收藏行零独立请求（数据源 = 全局分组；不 ensureLightSessions）', async () => {
    const wrapper = mountSidebar()
    await chevronOf(wrapper, '/p/a').trigger('click') // 展开收藏行
    await chevronOf(wrapper, '/p/b').trigger('click')
    expect(getSessions).not.toHaveBeenCalled() // 展开零拉取
    // 全局分组数据渲染（/p/a 组）
    const row = wrapper.findAll('[data-testid="project-row"]').find((r) => r.attributes('data-dir') === '/p/a')!
    expect(row.findAll('[data-testid="session-item"]')).toHaveLength(1)
    expect(row.text()).toContain('a1')
  })

  it('组内三分类：precise 后空组 =「无会话」；未 precise =「继续加载」；degraded =「不可用/未知」', async () => {
    // 真空组（precise && 组无条目）
    const precise = mountSidebar()
    await chevronOf(precise, '/p/b').trigger('click') // 展开记忆跨 mount 保留（后续无需再点）
    const rowB = precise.findAll('[data-testid="project-row"]').find((r) => r.attributes('data-dir') === '/p/b')!
    expect(rowB.get('[data-testid="group-state"]').text()).toBe('无会话')

    // 未加载（!precise && 组无条目）
    const loading = mountSidebar({ recentPrecise: false, recentHasMore: true })
    const rowB2 = loading.findAll('[data-testid="project-row"]').find((r) => r.attributes('data-dir') === '/p/b')!
    expect(rowB2.get('[data-testid="group-state"]').text()).toBe('继续加载…')
    expect(loading.get('[data-testid="recent-load-more"]').text()).toBe('加载更多')

    // degraded（首屏 200+degraded:true → 不判精确空组）
    const degraded = mountSidebar({ recentPrecise: false, recentDegraded: true })
    const rowB3 = degraded.findAll('[data-testid="project-row"]').find((r) => r.attributes('data-dir') === '/p/b')!
    expect(rowB3.get('[data-testid="group-state"]').text()).toBe('不可用/未知')
    expect(degraded.get('[data-testid="recent-degraded"]').text()).toContain('数据可能不完整')
  })

  it('directories 不含该收藏键（/directories 缺失该目录）→ 统一「不可用/未知」（§5.3 保守二义）', async () => {
    const wrapper = mountSidebar({
      directories: [{ directory: '/p/a' }], // /p/b 不在 directories
      recentPrecise: true,
    })
    await chevronOf(wrapper, '/p/b').trigger('click')
    const rowB = wrapper.findAll('[data-testid="project-row"]').find((r) => r.attributes('data-dir') === '/p/b')!
    expect(rowB.get('[data-testid="group-state"]').text()).toBe('不可用/未知')
  })

  it('加载更多按钮 emit loadMoreRecent；recent-partial v4 文案区分', async () => {
    const wrapper = mountSidebar({
      recentPrecise: false,
      recentHasMore: true,
      recentPartial: ['/p/b'],
    })
    expect(wrapper.get('[data-testid="recent-partial"]').text()).toContain('部分目录未完全加载')
    await wrapper.get('[data-testid="recent-load-more"]').trigger('click')
    expect(wrapper.emitted('loadMoreRecent')).toHaveLength(1)
  })

  it('legacy（recentGlobalMode=false）：展开收藏行走轻量拉取（互斥面锚定）', async () => {
    vi.mocked(getSessions).mockResolvedValue({ items: [], nextCursor: null, complete: true })
    const wrapper = mountSidebar({ recentGlobalMode: false })
    await chevronOf(wrapper, '/p/a').trigger('click')
    expect(getSessions).toHaveBeenCalledTimes(1) // legacy 展开仍拉取（现状行为）
    expect(vi.mocked(getSessions).mock.calls[0][0]).toMatchObject({ directory: '/p/a' })
  })
})

describe('Sidebar F4（rev-sgpt B5b 终审：/directories 权威状态——pending/failed 不得误判精确空组）', () => {
  /** /p/b 组无条目（mountSidebar 缺省 recentGroupsByKey 只含 p/a）。 */
  function rowBText(wrapper: ReturnType<typeof mountSidebar>): string {
    const rowB = wrapper.findAll('[data-testid="project-row"]').find((r) => r.attributes('data-dir') === '/p/b')!
    return rowB.get('[data-testid="group-state"]').text()
  }

  it('四分支① pending：目录在途 → 统一「不可用/未知」（即便全局列表已 precise）', async () => {
    // F4 核心场景：全局列表精确完成（recentPrecise=true）+ /directories 未加载
    // （directories 仍为初始/旧值）→ 不得判「无会话」。
    const wrapper = mountSidebar({ directoriesState: 'pending', recentPrecise: true })
    await chevronOf(wrapper, '/p/b').trigger('click')
    expect(rowBText(wrapper)).toBe('不可用/未知')
  })

  it('四分支② failed：/directories 请求失败 → 统一「不可用/未知」（不判精确空组）', async () => {
    const wrapper = mountSidebar({ directoriesState: 'failed', recentPrecise: true })
    await chevronOf(wrapper, '/p/b').trigger('click')
    expect(rowBText(wrapper)).toBe('不可用/未知')
  })

  it('四分支③ loaded 但缺该目录：/directories 不含收藏键 →「不可用/未知」', async () => {
    const wrapper = mountSidebar({
      directoriesState: 'loaded',
      directories: [{ directory: '/p/a' }], // /p/b 不在权威目录表内
      recentPrecise: true,
    })
    await chevronOf(wrapper, '/p/b').trigger('click')
    expect(rowBText(wrapper)).toBe('不可用/未知')
  })

  it('四分支④ loaded 且含该目录 + precise →「无会话」（唯一精确空组判据）', async () => {
    const wrapper = mountSidebar({ directoriesState: 'loaded', recentPrecise: true })
    await chevronOf(wrapper, '/p/b').trigger('click')
    expect(rowBText(wrapper)).toBe('无会话')
  })

  it('未传 directoriesState（HomeView 未接线时的保守推断）：空目录数组 → pending → unknown；非空 → loaded', async () => {
    // 空数组（初始/失败形态不可区分）→ 保守 pending → unknown（F4 修复前会误判 empty）。
    const empty = mountSidebar({ directories: [], recentPrecise: true })
    await chevronOf(empty, '/p/b').trigger('click')
    expect(rowBText(empty)).toBe('不可用/未知')
    // 非空数组 → 推断 loaded → 含键 + precise → 精确空组可达（展开记忆跨 mount
    // 保留——/p/b 已展开，二次 mount 无需再点）。
    const filled = mountSidebar({ recentPrecise: true })
    expect(rowBText(filled)).toBe('无会话')
  })
})
