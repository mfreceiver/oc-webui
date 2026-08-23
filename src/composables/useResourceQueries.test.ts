import { effectScope, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listAgents, listCommands } from '../api/resources/catalogs'
import { listDirectories } from '../api/resources/files'
import { useCatalogs, useDirectories, type UseDirectoriesReturn } from './useResourceQueries'

vi.mock('../api/resources/catalogs', () => ({
  listAgents: vi.fn(),
  listCommands: vi.fn(),
  getProviders: vi.fn(),
}))
vi.mock('../api/resources/files', () => ({ listDirectories: vi.fn() }))

let scope: EffectScope | null = null

function setupDirectories(): UseDirectoriesReturn {
  scope = effectScope()
  return scope.run(() => useDirectories())!
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(listDirectories).mockReset().mockResolvedValue({ items: [], discoveryComplete: true })
  vi.mocked(listAgents).mockReset().mockResolvedValue([])
  vi.mocked(listCommands).mockReset().mockResolvedValue([])
})

afterEach(() => {
  scope?.stop()
  scope = null
  vi.useRealTimers()
})

describe('useDirectories', () => {
  it('eagerly loads the v4 envelope and preserves stale data when a refresh fails', async () => {
    vi.mocked(listDirectories).mockResolvedValueOnce({
      items: [{ directory: '/repo', activeRootSessionCount: 2 }],
      discoveryComplete: false,
    })
    const query = setupDirectories()
    await vi.advanceTimersByTimeAsync(0)
    expect(query.directories.value).toEqual([{ directory: '/repo', activeRootSessionCount: 2 }])
    expect(query.discoveryComplete.value).toBe(false)
    expect(query.directoriesState.value).toBe('loaded')

    vi.mocked(listDirectories).mockRejectedValueOnce(new Error('offline'))
    await query.loadDirectories()
    expect(query.directories.value).toEqual([{ directory: '/repo', activeRootSessionCount: 2 }])
    expect(query.directoriesState.value).toBe('failed')
  })

  it('coalesces resync refreshes into one trailing request', async () => {
    const query = setupDirectories()
    await vi.advanceTimersByTimeAsync(0)
    query.onResync()
    query.onResync()
    await vi.advanceTimersByTimeAsync(4_999)
    expect(listDirectories).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(listDirectories).toHaveBeenCalledTimes(2)
  })
})

describe('useCatalogs', () => {
  it('lands the successful catalog side while keeping loaded false for a partial failure', async () => {
    vi.mocked(listAgents).mockResolvedValue([{ name: 'build', description: '', mode: 'primary' }])
    vi.mocked(listCommands).mockRejectedValue(new Error('commands offline'))
    scope = effectScope()
    const query = scope.run(() => useCatalogs())!

    await query.load()

    expect(query.agents.value).toEqual([{ name: 'build', description: '', mode: 'primary' }])
    expect(query.commands.value).toEqual([])
    expect(query.loaded.value).toBe(false)
    expect(query.error.value).toBe('commands offline')
  })
})
