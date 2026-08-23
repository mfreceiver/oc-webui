import { reactive, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { RightPaneTab } from '../../composables/useRightPane'
import { useWorkspaceRightPaneRoute } from './useWorkspaceRightPaneRoute'

describe('useWorkspaceRightPaneRoute', () => {
  it('按路由选择右栏 tab，并把 ?path= 投递给文件面板', () => {
    const route = reactive({
      name: 'session-files',
      params: { sessionId: 's1' },
      query: { directory: '/repo', path: 'src/main.ts' },
    })
    const tab = ref<RightPaneTab>('context')
    const fileRequest = ref<{ directory: string; path: string } | null>(null)

    useWorkspaceRightPaneRoute({
      route,
      router: { replace: vi.fn() },
      directory: ref('/repo'),
      pane: {
        tab,
        fileRequest,
        setTab: (next) => { tab.value = next },
        openFile: (target) => { fileRequest.value = target; tab.value = 'files' },
      },
    })

    expect(tab.value).toBe('files')
    expect(fileRequest.value).toEqual({ directory: '/repo', path: 'src/main.ts' })
  })

  it('把右栏 tab 和文件打开意图回写到具名路由', () => {
    const route = reactive({
      name: 'session-context',
      params: { sessionId: 's1' },
      query: { directory: '/repo' } as Record<string, string>,
    })
    const replace = vi.fn()
    const tab = ref<RightPaneTab>('context')
    const fileRequest = ref<{ directory: string; path: string } | null>(null)
    const pane = {
      tab,
      fileRequest,
      setTab: (next: RightPaneTab) => { tab.value = next },
      openFile: (target: { directory: string; path: string }) => {
        fileRequest.value = target
        tab.value = 'files' as const
      },
    }

    useWorkspaceRightPaneRoute({
      route,
      router: { replace },
      directory: ref('/repo'),
      pane,
    })

    tab.value = 'diff'
    expect(replace).toHaveBeenLastCalledWith({
      name: 'session-diff',
      params: { sessionId: 's1' },
      query: { directory: '/repo' },
    })

    pane.openFile({ directory: '/repo', path: 'src/App.vue' })
    expect(replace).toHaveBeenLastCalledWith({
      name: 'session-files',
      params: { sessionId: 's1' },
      query: { directory: '/repo', path: 'src/App.vue' },
    })
  })
})
