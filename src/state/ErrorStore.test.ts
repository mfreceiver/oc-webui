import { describe, expect, it } from 'vitest'
import { ErrorStore } from './ErrorStore'

const first = {
  name: 'ProviderError',
  message: 'quota exhausted',
  at: 1,
  code: 'provider_quota_exceeded',
  provider: 'openai',
}

describe('ErrorStore scoped error ownership', () => {
  it('routes directory global errors only to that workspace', () => {
    const store = new ErrorStore()
    store.applyEvent({ type: 'global.error', eventID: 'g:aaaaaaaaaaaaaaaa:1', directory: '/a', ...first })

    expect(store.snapshot.value.workspaceErrors.get('/a')).toHaveLength(1)
    expect(store.snapshot.value.workspaceErrors.has('/b')).toBe(false)
    expect(store.snapshot.value.applicationErrors).toEqual([])
  })

  it('routes global errors without a directory only to the application area', () => {
    const store = new ErrorStore()
    store.applyEvent({ type: 'global.error', eventID: 'g:aaaaaaaaaaaaaaaa:2', ...first })

    expect(store.snapshot.value.applicationErrors).toHaveLength(1)
    expect(store.snapshot.value.workspaceErrors.size).toBe(0)
  })

  it('keeps workspace and application errors stable while session selection changes', () => {
    const store = new ErrorStore()
    store.applyEvent({ type: 'global.error', eventID: 'g:aaaaaaaaaaaaaaaa:3', directory: '/a', ...first })
    store.applyEvent({ type: 'global.error', eventID: 'g:aaaaaaaaaaaaaaaa:4', ...first })

    expect(store.workspace('/a')).toHaveLength(1)
    expect(store.workspace('/a')).toHaveLength(1)
    expect(store.snapshot.value.applicationErrors).toHaveLength(1)
  })

  it('deduplicates a replayed global error by its SSE event ID', () => {
    const store = new ErrorStore()
    const event = { type: 'global.error' as const, eventID: 'g:aaaaaaaaaaaaaaaa:5', directory: '/a', ...first }
    store.applyEvent(event)
    store.applyEvent(event)

    expect(store.workspace('/a')).toHaveLength(1)
  })

  it('keeps equal messages from distinct global SSE event IDs as distinct errors', () => {
    const store = new ErrorStore()
    store.applyEvent({ type: 'global.error', eventID: 'g:aaaaaaaaaaaaaaaa:6', directory: '/a', ...first })
    store.applyEvent({ type: 'global.error', eventID: 'g:aaaaaaaaaaaaaaaa:7', directory: '/a', ...first })

    expect(store.workspace('/a')).toHaveLength(2)
  })
})
