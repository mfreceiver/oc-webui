import { describe, expect, it, vi } from 'vitest'
import { nextTick, shallowRef } from 'vue'
import { normalizeMessagesResult } from '../../../state/normalizer'
import { SessionMessageStore } from '../../../state/SessionMessageStore'
import { createChatSessionController } from './useChatSessionController'

describe('createChatSessionController', () => {
  it('does not publish a stale AbortError after a newer initial load succeeds', async () => {
    let finishFirst!: (value: unknown) => void
    let finishSecond!: (value: unknown) => void
    const firstResult = new Promise((resolve) => { finishFirst = resolve })
    const secondResult = new Promise((resolve) => { finishSecond = resolve })
    const sync = vi.fn()
      .mockImplementationOnce(() => firstResult)
      .mockImplementationOnce(() => secondResult)
    const controller = createChatSessionController({
      directory: '/repo',
      sessionID: 's1',
      sync: { sync, syncAuthorityMessage: vi.fn(), schedule: vi.fn(), dispose: vi.fn() } as never,
      recovery: { resync: vi.fn() },
    })

    const staleLoad = controller.loadInitial()
    const winningLoad = controller.loadInitial()
    finishSecond({ status: 'committed', changed: false })
    await winningLoad
    expect(controller.loading.value).toBe(false)
    expect(controller.error.value).toBeNull()

    const abortError = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
    finishFirst({ status: 'failed', error: abortError, retryAt: null })
    await staleLoad

    expect(controller.loading.value).toBe(false)
    expect(controller.error.value).toBeNull()
    controller.dispose()
  })

  it('runs a delayed authority catch-up when terminal live full revalidation fails', async () => {
    const store = new SessionMessageStore('/repo', 's1')
    expect(store.snapshot.value).toBeDefined()
    store.dispatch({ type: 'stream.snapshot', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p1', phase: 'active', text: 'hi' })
    const callbacks: Array<() => void> = []
    const syncAuthorityMessage = vi.fn().mockResolvedValue({ status: 'failed', error: new Error('offline'), retryAt: null })
    const sync = vi.fn().mockResolvedValue({ status: 'committed', changed: false })
    const controller = createChatSessionController({
      directory: '/repo', sessionID: 's1', store,
      sync: { syncAuthorityMessage, sync, dispose: vi.fn() } as never,
      recovery: { resync: vi.fn() },
      schedule: (callback) => {
        callbacks.push(callback)
        return setTimeout(() => undefined, 0)
      },
      cancelSchedule: vi.fn(),
    })

    store.dispatch({ type: 'stream.snapshot', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p1', phase: 'done', text: 'hi' })
    expect(store.snapshot.value.generation?.phase).toBe('done')
    await nextTick()
    await Promise.resolve()

    expect(syncAuthorityMessage).toHaveBeenCalledWith('m1')
    expect(callbacks).toHaveLength(1)
    callbacks[0]!()
    expect(sync).toHaveBeenCalledWith({ operation: 'refresh' })
    controller.dispose()
  })

  it('keeps revert and fork mutually exclusive and restores idle state', async () => {
    let finish!: () => void
    const revert = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    const fork = vi.fn().mockResolvedValue(undefined)
    const controller = createChatSessionController({
      directory: '/repo', sessionID: 's1',
      commands: { revert, fork } as never,
    })

    const reverting = controller.revert('m1')
    expect(controller.mutation.value).toBe('reverting')
    await expect(controller.fork('m1')).resolves.toBe(false)
    expect(fork).not.toHaveBeenCalled()
    finish()
    await reverting
    expect(controller.mutation.value).toBe('idle')
    controller.dispose()
  })

  it('projects canonical authority messages for read-only pane consumers', () => {
    const store = new SessionMessageStore('/repo', 's1')
    store.dispatch(normalizeMessagesResult({
      kind: 'full',
      items: [{
        info: { id: 'm1', sessionID: 's1', role: 'assistant', time: { created: 1 } },
        parts: [{ id: 'p1', sessionID: 's1', messageID: 'm1', type: 'text', text: 'hello' }],
      }],
      nextCursor: null,
    }, {
      directory: '/repo', sessionID: 's1', operation: 'initial', requestClock: 0, policy: 'replace',
    }))
    const controller = createChatSessionController({ directory: '/repo', sessionID: 's1', store })

    expect(controller.authorityMessages.value).toEqual([{
      info: { id: 'm1', sessionID: 's1', role: 'assistant', time: { created: 1 } },
      parts: [{ id: 'p1', sessionID: 's1', messageID: 'm1', type: 'text', text: 'hello' }],
    }])
    controller.dispose()
  })

  it('projects context usage, the latest request tokens, and the latest todo snapshot', () => {
    const store = new SessionMessageStore('/repo', 's1')
    const tokens = {
      total: 31_500,
      input: 20_000,
      output: 8_000,
      reasoning: 2_000,
      cache: { read: 1_500, write: 500 },
    }
    store.dispatch(normalizeMessagesResult({
      kind: 'full',
      items: [{
        info: {
          id: 'm1', sessionID: 's1', role: 'assistant', time: { created: 1 },
          providerID: 'openai', modelID: 'gpt-5', agent: 'build', tokens,
        },
        parts: [{
          id: 'p1', sessionID: 's1', messageID: 'm1', type: 'tool', tool: 'todowrite',
          state: { input: { todos: [
            { content: 'done', status: 'completed' },
            { content: 'next', status: 'in_progress' },
            { content: 123, status: 'pending' },
          ] } },
        }],
      }],
      nextCursor: null,
    } as never, {
      directory: '/repo', sessionID: 's1', operation: 'initial', requestClock: 0, policy: 'replace',
    }))
    const providers = shallowRef([{
      id: 'openai', name: 'OpenAI',
      models: [{ id: 'gpt-5', name: 'GPT-5', providerID: 'openai', limit: { context: 120_000 } }],
    }])
    const controller = createChatSessionController({ directory: '/repo', sessionID: 's1', store, providers })

    expect(controller.lastRequestTokens.value).toEqual({
      tokens, model: 'gpt-5', providerID: 'openai', agent: 'build',
    })
    expect(controller.contextUsage.value).toEqual({ tokens, limit: 120_000, estimated: false })
    expect(controller.todos.value).toEqual({
      items: [
        { content: 'done', status: 'completed' },
        { content: 'next', status: 'in_progress' },
      ],
      completed: 1,
    })
    controller.dispose()
  })

  it('keeps right-pane projections empty when v4 messages contain no usable samples', () => {
    const controller = createChatSessionController({
      directory: '/repo', sessionID: 's1', providers: shallowRef([]),
    })

    expect(controller.lastRequestTokens.value).toBeNull()
    expect(controller.contextUsage.value).toBeNull()
    expect(controller.todos.value).toBeNull()
    controller.dispose()
  })

  it('routes a known slash command to executeCommand with agent preference', async () => {
    localStorage.clear()
    const sendPrompt = vi.fn().mockResolvedValue(undefined)
    const executeCommand = vi.fn().mockResolvedValue(undefined)
    const listCommands = vi.fn().mockResolvedValue([{ name: 'review', description: 'd', hints: ['$ARGUMENTS'] }])
    const controller = createChatSessionController({ directory: '/repo', sessionID: 's1', sendPrompt, executeCommand, listCommands })
    controller.selectAgent('build')
    controller.draft.value = '/review branch main'
    await expect(controller.send()).resolves.toBe(true)
    expect(listCommands).toHaveBeenCalledTimes(1)
    expect(executeCommand).toHaveBeenCalledWith('s1', {
      command: 'review',
      arguments: 'branch main',
      agent: 'build',
    }, { directory: '/repo' })
    expect(sendPrompt).not.toHaveBeenCalled()
    expect(controller.draft.value).toBe('')
    controller.dispose()
  })

  it('falls back to a plain prompt for unknown slash text and keeps model selection', async () => {
    localStorage.clear()
    const sendPrompt = vi.fn().mockResolvedValue(undefined)
    const executeCommand = vi.fn()
    const listCommands = vi.fn().mockResolvedValue([{ name: 'review' }])
    const controller = createChatSessionController({ directory: '/repo', sessionID: 's1', sendPrompt, executeCommand, listCommands })
    controller.selectModel({ providerID: 'openai', modelID: 'gpt-5' })
    controller.draft.value = '/not-a-command hello'
    await expect(controller.send()).resolves.toBe(true)
    expect(sendPrompt).toHaveBeenCalledWith('s1', {
      parts: [{ type: 'text', text: '/not-a-command hello' }],
      model: { providerID: 'openai', modelID: 'gpt-5' },
    }, { directory: '/repo' })
    expect(executeCommand).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('falls back to a plain prompt when the command catalog fails to load', async () => {
    localStorage.clear()
    const sendPrompt = vi.fn().mockResolvedValue(undefined)
    const executeCommand = vi.fn()
    const listCommands = vi.fn().mockRejectedValue(new Error('offline'))
    const controller = createChatSessionController({ directory: '/repo', sessionID: 's1', sendPrompt, executeCommand, listCommands })
    controller.draft.value = '/review'
    await expect(controller.send()).resolves.toBe(true)
    expect(sendPrompt).toHaveBeenCalledWith('s1', { parts: [{ type: 'text', text: '/review' }] }, { directory: '/repo' })
    expect(executeCommand).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('persists directory-scoped agent/model choices and sends them with the prompt', async () => {
    localStorage.clear()
    const sendPrompt = vi.fn().mockResolvedValue(undefined)
    const first = createChatSessionController({ directory: '/repo', sessionID: 's1', sendPrompt })
    first.selectAgent('build')
    first.selectModel({ providerID: 'openai', modelID: 'gpt-5' })
    first.dispose()

    const restored = createChatSessionController({ directory: '/repo', sessionID: 's2', sendPrompt })
    expect(restored.selectedAgent.value).toBe('build')
    expect(restored.selectedModel.value).toEqual({ providerID: 'openai', modelID: 'gpt-5' })
    restored.draft.value = 'hello'
    await expect(restored.send()).resolves.toBe(true)
    expect(sendPrompt).toHaveBeenCalledWith('s2', {
      parts: [{ type: 'text', text: 'hello' }],
      agent: 'build',
      model: { providerID: 'openai', modelID: 'gpt-5' },
    }, { directory: '/repo' })
    restored.dispose()
  })

  it('uses the latest session agent/model without replacing the directory defaults', () => {
    localStorage.clear()
    const defaults = createChatSessionController({ directory: '/repo', sessionID: 'defaults' })
    defaults.selectAgent('build')
    defaults.selectModel({ providerID: 'openai', modelID: 'gpt-5' })
    defaults.dispose()

    const store = new SessionMessageStore('/repo', 'existing')
    store.dispatch(normalizeMessagesResult({
      kind: 'full',
      items: [
        {
          info: {
            id: 'a-old', sessionID: 'existing', role: 'assistant', time: { created: 1 },
            agent: 'old-agent', providerID: 'old-provider', modelID: 'old-model',
          },
          parts: [],
        },
        {
          info: {
            id: 'u-latest', sessionID: 'existing', role: 'user', time: { created: 2 },
            agent: 'review', providerID: 'anthropic', modelID: 'claude-sonnet',
          },
          parts: [],
        },
      ],
      nextCursor: null,
    }, {
      directory: '/repo', sessionID: 'existing', operation: 'initial', requestClock: 0, policy: 'replace',
    }))
    const existing = createChatSessionController({ directory: '/repo', sessionID: 'existing', store })

    expect(existing.selectedAgent.value).toBe('review')
    expect(existing.selectedModel.value).toEqual({ providerID: 'anthropic', modelID: 'claude-sonnet' })
    existing.dispose()

    const empty = createChatSessionController({ directory: '/repo', sessionID: 'empty' })
    expect(empty.selectedAgent.value).toBe('build')
    expect(empty.selectedModel.value).toEqual({ providerID: 'openai', modelID: 'gpt-5' })
    empty.dispose()
  })

  it('does not overwrite a manual composer choice when newer session metadata arrives', () => {
    localStorage.clear()
    const store = new SessionMessageStore('/repo', 's1')
    const dispatchMessages = (agent: string, providerID: string, modelID: string, requestClock: number) => {
      store.dispatch(normalizeMessagesResult({
        kind: 'full',
        items: [{
          info: {
            id: `m-${requestClock}`, sessionID: 's1', role: 'assistant', time: { created: requestClock + 1 },
            agent, providerID, modelID,
          },
          parts: [],
        }],
        nextCursor: null,
      }, {
        directory: '/repo', sessionID: 's1', operation: 'refresh', requestClock, policy: 'replace',
      }))
    }
    dispatchMessages('build', 'openai', 'gpt-5', 0)
    const controller = createChatSessionController({ directory: '/repo', sessionID: 's1', store })
    expect(controller.selectedAgent.value).toBe('build')
    expect(controller.selectedModel.value).toEqual({ providerID: 'openai', modelID: 'gpt-5' })

    controller.selectAgent('review')
    controller.selectModel({ providerID: 'anthropic', modelID: 'claude-sonnet' })
    dispatchMessages('new-agent', 'google', 'gemini', store.snapshot.value.clock)

    expect(controller.selectedAgent.value).toBe('review')
    expect(controller.selectedModel.value).toEqual({ providerID: 'anthropic', modelID: 'claude-sonnet' })
    controller.dispose()
  })
})
