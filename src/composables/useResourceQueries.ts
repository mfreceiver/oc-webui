import { computed, onScopeDispose, ref, type Ref } from 'vue'
import type { ProviderEntry } from '../api/contracts'
import { getProviders, listAgents, listCommands } from '../api/resources/catalogs'
import { listDirectories } from '../api/resources/files'
import type { DirectoryEntry, DirectoriesResult } from '../api/contracts/files'
import { useKeyedQuery } from './useKeyedQuery'

export interface AgentEntry {
  name: string
  description?: string
  mode?: string
  hidden?: boolean
  native?: boolean
}

export interface CommandEntry {
  name: string
  description?: string
  agent?: string
  hints?: unknown
}

export interface SelectedModel {
  providerID: string
  modelID: string
}

export interface UseDirectoriesReturn {
  directories: Ref<DirectoryEntry[]>
  discoveryComplete: Ref<boolean>
  directoriesState: Ref<'pending' | 'loaded' | 'failed'>
  error: Ref<string | null>
  loadDirectories(): Promise<void>
  onResync(): void
}

export interface UseCatalogsReturn {
  agents: Ref<AgentEntry[]>
  commands: Ref<CommandEntry[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  loaded: Ref<boolean>
  load(): Promise<void>
  refresh(): Promise<void>
}

export interface UseModelCatalogReturn {
  providers: Ref<ProviderEntry[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  refresh(): Promise<void>
  ensure(): void
}

const GLOBAL_KEY = 'global'

export function useDirectories(options: { eager?: boolean } = {}): UseDirectoriesReturn {
  const query = useKeyedQuery({
    key: ref(GLOBAL_KEY),
    initial: (): DirectoriesResult => ({ items: [], discoveryComplete: false }),
    fetcher: (_key, signal) => listDirectories({ signal }),
  })
  const directories = computed(() => query.data.value.items)
  const discoveryComplete = computed(() => query.data.value.discoveryComplete)
  const directoriesState = computed<'pending' | 'loaded' | 'failed'>(() => {
    if (query.loading.value) return 'pending'
    return query.error.value === null ? 'loaded' : 'failed'
  })
  let resyncTimer: ReturnType<typeof setTimeout> | null = null

  function onResync(): void {
    if (resyncTimer !== null) clearTimeout(resyncTimer)
    resyncTimer = setTimeout(() => {
      resyncTimer = null
      void query.refresh()
    }, 5_000)
  }

  onScopeDispose(() => {
    if (resyncTimer !== null) clearTimeout(resyncTimer)
  })
  if (options.eager !== false) void query.load()
  return {
    directories,
    discoveryComplete,
    directoriesState,
    error: query.error,
    loadDirectories: query.refresh,
    onResync,
  }
}

interface CatalogData {
  agents: AgentEntry[]
  commands: CommandEntry[]
  complete: boolean
  error: string | null
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

export function useCatalogs(): UseCatalogsReturn {
  const query = useKeyedQuery({
    key: ref(GLOBAL_KEY),
    initial: (): CatalogData => ({ agents: [], commands: [], complete: false, error: null }),
    async fetcher(_key, signal): Promise<CatalogData> {
      const [agentsResult, commandsResult] = await Promise.allSettled([
        listAgents({ signal }),
        listCommands({ signal }),
      ])
      const agents = agentsResult.status === 'fulfilled'
        ? agentsResult.value
          .filter((entry) => entry.hidden !== true && (entry.mode === '' || entry.mode === 'primary' || entry.mode === 'all'))
          .map(({ hidden, native, ...entry }) => ({
            ...entry,
            ...(hidden == null ? {} : { hidden }),
            ...(native == null ? {} : { native }),
          }))
        : []
      const commands = commandsResult.status === 'fulfilled' ? commandsResult.value : []
      const error = agentsResult.status === 'rejected'
        ? (console.warn('[catalogs] 加载失败', agentsResult.reason), errorMessage(agentsResult.reason))
        : commandsResult.status === 'rejected'
          ? (console.warn('[catalogs] 加载失败', commandsResult.reason), errorMessage(commandsResult.reason))
          : null
      return { agents, commands, complete: error === null, error }
    },
  })
  return {
    agents: computed(() => query.data.value.agents),
    commands: computed(() => query.data.value.commands),
    loading: query.loading,
    error: computed(() => query.data.value.error ?? query.error.value),
    loaded: computed(() => query.data.value.complete && !query.loading.value),
    load: query.load,
    refresh: query.refresh,
  }
}

export function useModelCatalog(): UseModelCatalogReturn {
  const query = useKeyedQuery({
    key: ref(GLOBAL_KEY),
    initial: (): ProviderEntry[] => [],
    async fetcher(_key, signal): Promise<ProviderEntry[]> {
      const result = await getProviders({ signal })
      return result.providers.filter((provider) => provider.models.length > 0)
    },
  })
  let started = false
  function ensure(): void {
    if (started) return
    started = true
    void query.load()
  }
  return {
    providers: query.data,
    loading: query.loading,
    error: query.error,
    refresh: query.refresh,
    ensure,
  }
}
