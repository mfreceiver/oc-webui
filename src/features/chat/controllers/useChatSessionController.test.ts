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

describe('createChatSessionController：会话 busy 状态与强制中止', () => {
  const child = (id: string, parentID: string) => ({ id, parentID })

  it('refreshSessionStatus 汇出 selfBusy 与递归 busy 后代计数', async () => {
    const getSessionStatus = vi.fn().mockResolvedValue({
      s1: { type: 'busy' }, c1: { type: 'busy' }, c2: { type: 'idle' }, g1: { type: 'busy' },
    })
    const getChildren = vi.fn().mockImplementation(async (sid: string) =>
      sid === 's1' ? [child('c1', 's1'), child('c2', 's1')] : sid === 'c1' ? [child('g1', 'c1')] : [])
    const controller = createChatSessionController({
      directory: '/repo', sessionID: 's1', statusPollMs: 0,
      getSessionStatus, getChildren,
      commands: { abort: vi.fn().mockResolvedValue(undefined) } as never,
    })
    await controller.refreshSessionStatus()
    expect(controller.selfBusy.value).toBe(true)
    expect(controller.busyChildCount.value).toBe(2) // c1 + 孙代 g1；idle 的 c2 不计
    controller.dispose()
  })

  it('busyChildCount>0 时 abort 中止整个子树；无 busy 后代时仅当前会话', async () => {
    const abort = vi.fn().mockResolvedValue(undefined)
    const getSessionStatus = vi.fn().mockResolvedValue({ s1: { type: 'idle' }, c1: { type: 'busy' } })
    const getChildren = vi.fn().mockImplementation(async (sid: string) => sid === 's1' ? [child('c1', 's1')] : [])
    const controller = createChatSessionController({
      directory: '/repo', sessionID: 's1', statusPollMs: 0, getSessionStatus, getChildren,
      commands: { abort } as never,
    })
    await controller.refreshSessionStatus()
    expect(controller.busyChildCount.value).toBe(1)
    await expect(controller.abort()).resolves.toBe(true)
    expect(abort).toHaveBeenCalledTimes(2)
    expect(abort).toHaveBeenCalledWith('s1', '/repo')
    expect(abort).toHaveBeenCalledWith('c1', '/repo')
    expect(controller.mutation.value).toBe('idle')
    controller.dispose()

    const single = createChatSessionController({
      directory: '/repo', sessionID: 's2', statusPollMs: 0,
      getSessionStatus: vi.fn().mockResolvedValue({ s2: { type: 'idle' } }),
      getChildren: vi.fn().mockResolvedValue([]),
      commands: { abort } as never,
    })
    await single.refreshSessionStatus()
    await expect(single.abort()).resolves.toBe(true)
    expect(abort).toHaveBeenCalledTimes(3)
    expect(abort).toHaveBeenLastCalledWith('s2', '/repo')
    single.dispose()
  })

  it('sending 态可被打断：abort 不再被 mutation 守卫拒绝', async () => {
    let finishSend!: (value: unknown) => void
    const sendPrompt = vi.fn(() => new Promise((resolve) => { finishSend = resolve }))
    const abort = vi.fn().mockResolvedValue(undefined)
    const controller = createChatSessionController({
      directory: '/repo', sessionID: 's1', statusPollMs: 0,
      sendPrompt: sendPrompt as never,
      getSessionStatus: vi.fn().mockResolvedValue({ s1: { type: 'idle' } }),
      getChildren: vi.fn().mockResolvedValue([]),
      commands: { abort } as never,
    })
    controller.draft.value = 'hi'
    const sending = controller.send()
    expect(controller.mutation.value).toBe('sending')
    await expect(controller.abort()).resolves.toBe(true)
    expect(abort).toHaveBeenCalledWith('s1', '/repo')
    finishSend(undefined)
    await sending
    expect(controller.mutation.value).toBe('idle')
    controller.dispose()
  })

  it('send 成功后乐观置 selfBusy 并触发状态刷新', async () => {
    const sendPrompt = vi.fn().mockResolvedValue(undefined)
    const getSessionStatus = vi.fn().mockResolvedValue({ s1: { type: 'busy' } })
    const controller = createChatSessionController({
      directory: '/repo', sessionID: 's1', statusPollMs: 0, sendPrompt: sendPrompt as never,
      getSessionStatus, getChildren: vi.fn().mockResolvedValue([]),
      commands: { abort: vi.fn() } as never,
    })
    controller.draft.value = 'hello'
    await expect(controller.send()).resolves.toBe(true)
    expect(controller.selfBusy.value).toBe(true) // 乐观置位（服务器侧 busy 由轮询校正）
    await controller.refreshSessionStatus()
    expect(getSessionStatus).toHaveBeenCalledWith({ directory: '/repo' })
    controller.dispose()
  })

  it('loadInitial 启动状态轮询，dispose 停止', async () => {
    vi.useFakeTimers()
    try {
      const getSessionStatus = vi.fn().mockResolvedValue({})
      const getChildren = vi.fn().mockResolvedValue([])
      const controller = createChatSessionController({
        directory: '/repo', sessionID: 's1', statusPollMs: 1_000,
        getSessionStatus, getChildren,
        sync: { sync: vi.fn().mockResolvedValue({ status: 'committed', changed: false }), syncAuthorityMessage: vi.fn(), schedule: vi.fn(), dispose: vi.fn() } as never,
        recovery: { resync: vi.fn() },
        commands: { abort: vi.fn() } as never,
      })
      await controller.loadInitial()
      expect(getSessionStatus).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(getSessionStatus).toHaveBeenCalledTimes(2)
      controller.dispose()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(getSessionStatus).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('createChatSessionController：busy 期间允许发送（服务端排队）', () => {
  function makeStatusDeps() {
    return {
      getSessionStatus: vi.fn().mockResolvedValue({}),
      getChildren: vi.fn().mockResolvedValue([]),
      statusPollMs: 0,
    }
  }

  it('sending 态 send() 不被拒：连发两条按序 POST（第二条等第一条完成后才发出）', async () => {
    localStorage.clear()
    let finishFirst!: () => void
    const sendPrompt = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishFirst = resolve }))
      .mockResolvedValueOnce(undefined)
    const controller = createChatSessionController({
      directory: '/repo', sessionID: 's1', sendPrompt, ...makeStatusDeps(),
    })
    controller.draft.value = 'first'
    const first = controller.send()
    expect(controller.mutation.value).toBe('sending')

    controller.draft.value = 'second'
    const second = controller.send()
    await Promise.resolve()
    await Promise.resolve()
    // 本地串行排队：第一条在飞期间第二条不 POST
    expect(sendPrompt).toHaveBeenCalledTimes(1)
    expect(sendPrompt).toHaveBeenNthCalledWith(1, 's1', { parts: [{ type: 'text', text: 'first' }] }, { directory: '/repo' })

    finishFirst()
    await expect(first).resolves.toBe(true)
    await expect(second).resolves.toBe(true)
    expect(sendPrompt).toHaveBeenCalledTimes(2)
    expect(sendPrompt).toHaveBeenNthCalledWith(2, 's1', { parts: [{ type: 'text', text: 'second' }] }, { directory: '/repo' })
    expect(controller.mutation.value).toBe('idle')
    controller.dispose()
  })

  it('前一条发送失败不阻塞链：后续 send 仍发出', async () => {
    const sendPrompt = vi.fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(undefined)
    const controller = createChatSessionController({
      directory: '/repo', sessionID: 's1', sendPrompt, ...makeStatusDeps(),
    })
    controller.draft.value = 'doomed'
    await expect(controller.send()).resolves.toBe(false)
    expect(controller.error.value).not.toBeNull()
    controller.draft.value = 'retry'
    await expect(controller.send()).resolves.toBe(true)
    expect(sendPrompt).toHaveBeenCalledTimes(2)
    controller.dispose()
  })

  it('互斥不回归：sending 在飞时 revert/fork 仍被 runCommand 守卫拒绝', async () => {
    let finishFirst!: () => void
    const sendPrompt = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { finishFirst = resolve }))
    const fork = vi.fn().mockResolvedValue(undefined)
    const controller = createChatSessionController({
      directory: '/repo', sessionID: 's1', sendPrompt,
      commands: { fork } as never,
      ...makeStatusDeps(),
    })
    controller.draft.value = 'in flight'
    const sending = controller.send()
    await expect(controller.fork('m1')).resolves.toBe(false)
    expect(fork).not.toHaveBeenCalled()
    finishFirst()
    await sending
    controller.dispose()
  })
})
