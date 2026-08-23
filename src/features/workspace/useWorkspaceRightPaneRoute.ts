import { watch, type Ref } from 'vue'
import type { LocationQueryRaw, RouteLocationNormalizedLoaded, Router } from 'vue-router'
import {
  useRightPane,
  type FileOpenRequest,
  type RightPaneTab,
} from '../../composables/useRightPane'

type RightPanePort = ReturnType<typeof useRightPane>

interface WorkspaceRightPaneRouteOptions {
  route: Pick<RouteLocationNormalizedLoaded, 'name' | 'params' | 'query'>
  router: Pick<Router, 'replace'>
  directory: Readonly<Ref<string | null>>
  pane?: RightPanePort
}

export interface WorkspaceRightPaneRouteBridge {
  dispose(): void
}

const ROUTE_BY_TAB: Record<RightPaneTab, string> = {
  context: 'session-context',
  files: 'session-files',
  diff: 'session-diff',
}

function tabFromRoute(name: unknown): RightPaneTab | null {
  if (name === 'session-files') return 'files'
  if (name === 'session-diff') return 'diff'
  if (name === 'session-context' || name === 'session-chat') return 'context'
  return null
}

function queryWithoutPath(query: RouteLocationNormalizedLoaded['query']): LocationQueryRaw {
  const next: LocationQueryRaw = { ...query }
  delete next.path
  return next
}

export function useWorkspaceRightPaneRoute(
  options: WorkspaceRightPaneRouteOptions,
): WorkspaceRightPaneRouteBridge {
  const pane = options.pane ?? useRightPane()

  const stopRoute = watch(
    () => [options.route.name, options.route.query.path, options.directory.value] as const,
    ([name, path, directory]) => {
      const nextTab = tabFromRoute(name)
      if (nextTab !== null && pane.tab.value !== nextTab) pane.setTab(nextTab)
      if (nextTab !== 'files' || typeof path !== 'string' || directory === null) return
      if (pane.fileRequest.value?.directory === directory && pane.fileRequest.value.path === path) return
      pane.openFile({ directory, path })
    },
    { immediate: true, flush: 'sync' },
  )

  const stopTab = watch(
    pane.tab,
    (nextTab) => {
      const sessionID = options.route.params.sessionId
      if (typeof sessionID !== 'string' || tabFromRoute(options.route.name) === nextTab) return
      const query = queryWithoutPath(options.route.query)
      const request = pane.fileRequest.value
      if (nextTab === 'files' && request?.directory === options.directory.value) query.path = request.path
      void options.router.replace({
        name: ROUTE_BY_TAB[nextTab],
        params: { sessionId: sessionID },
        query,
      })
    },
    { flush: 'sync' },
  )

  const stopFile = watch(
    pane.fileRequest,
    (request: FileOpenRequest | null) => {
      const sessionID = options.route.params.sessionId
      if (request === null || typeof sessionID !== 'string') return
      if (options.directory.value !== request.directory) return
      if (options.route.name === 'session-files' && options.route.query.path === request.path) return
      void options.router.replace({
        name: ROUTE_BY_TAB.files,
        params: { sessionId: sessionID },
        query: { ...queryWithoutPath(options.route.query), path: request.path },
      })
    },
    { flush: 'sync' },
  )

  return {
    dispose() {
      stopRoute()
      stopTab()
      stopFile()
    },
  }
}
