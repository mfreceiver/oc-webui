import { describe, expect, it, vi } from 'vitest'
import type { MessageSkeleton } from '../api/protocol'
import { useLiveClosure, type UseLiveClosureOptions } from './useLiveClosure'

function message(id: string, text: string): MessageSkeleton {
  return { info: { id, role: 'assistant' }, parts: [{ type: 'text', text }] }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function harness(readFull: UseLiveClosureOptions['readFull']) {
  let epoch = 1
  let sessionID = 'sess-1'
  let directory = '/work-1'
  const closure = useLiveClosure({
    currentEpoch: () => epoch,
    currentSessionID: () => sessionID,
    resolveDirectory: () => directory,
    readFull,
  })
  return {
    closure,
    setEpoch: (value: number) => { epoch = value },
    setSessionID: (value: string) => { sessionID = value },
    setDirectory: (value: string) => { directory = value },
  }
}

describe('useLiveClosure', () => {
  it('idle：按当前 session/directory 发一次 /full 并返回结果', async () => {
    const full = message('m1', '终稿')
    const readFull = vi.fn(async () => full)
    const { closure } = harness(readFull)

    await expect(closure.fetchFullForLiveClosure('m1')).resolves.toEqual(full)
    expect(readFull).toHaveBeenCalledOnce()
    expect(readFull).toHaveBeenCalledWith('sess-1', 'm1', '/work-1')
  })

  it('同 key：旧 trailing 被最新触发以 null 取代，owner 后只补发一次', async () => {
    const first = deferred<MessageSkeleton>()
    const latest = deferred<MessageSkeleton>()
    const readFull = vi.fn<UseLiveClosureOptions['readFull']>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => latest.promise)
    const { closure } = harness(readFull)

    const owner = closure.fetchFullForLiveClosure('m1')
    const superseded = closure.fetchFullForLiveClosure('m1')
    const trailing = closure.fetchFullForLiveClosure('m1')
    await expect(superseded).resolves.toBeNull()
    expect(readFull).toHaveBeenCalledTimes(1)

    first.resolve(message('m1', '第一读'))
    await expect(owner).resolves.toEqual(message('m1', '第一读'))
    expect(readFull).toHaveBeenCalledTimes(2)

    latest.resolve(message('m1', '尾随读'))
    await expect(trailing).resolves.toEqual(message('m1', '尾随读'))
    expect(readFull).toHaveBeenCalledTimes(2)
  })

  it('跨 key：新 owner 立即发出，旧 owner 晚归不清新 owner', async () => {
    const oldRead = deferred<MessageSkeleton>()
    const newRead = deferred<MessageSkeleton>()
    const newTrailing = deferred<MessageSkeleton>()
    const readFull = vi.fn<UseLiveClosureOptions['readFull']>()
      .mockImplementationOnce(() => oldRead.promise)
      .mockImplementationOnce(() => newRead.promise)
      .mockImplementationOnce(() => newTrailing.promise)
    const { closure } = harness(readFull)

    const oldOwner = closure.fetchFullForLiveClosure('m1')
    const newOwner = closure.fetchFullForLiveClosure('m2')
    expect(readFull).toHaveBeenCalledTimes(2)

    oldRead.resolve(message('m1', '旧 owner 迟到'))
    await expect(oldOwner).resolves.toEqual(message('m1', '旧 owner 迟到'))
    const queued = closure.fetchFullForLiveClosure('m2')
    expect(readFull).toHaveBeenCalledTimes(2)

    newRead.resolve(message('m2', '新 owner'))
    await expect(newOwner).resolves.toEqual(message('m2', '新 owner'))
    expect(readFull).toHaveBeenCalledTimes(3)
    newTrailing.resolve(message('m2', '新 owner 尾随'))
    await expect(queued).resolves.toEqual(message('m2', '新 owner 尾随'))
  })

  it('M1 owner + M1 trailing 后切 M2：旧 trailing 立即 null 且不补发 M1', async () => {
    const m1Read = deferred<MessageSkeleton>()
    const m2Read = deferred<MessageSkeleton>()
    const readFull = vi.fn<UseLiveClosureOptions['readFull']>()
      .mockImplementationOnce(() => m1Read.promise)
      .mockImplementationOnce(() => m2Read.promise)
    const { closure } = harness(readFull)

    const m1Owner = closure.fetchFullForLiveClosure('m1')
    const m1Trailing = closure.fetchFullForLiveClosure('m1')
    const m2Owner = closure.fetchFullForLiveClosure('m2')

    await expect(m1Trailing).resolves.toBeNull()
    expect(readFull).toHaveBeenCalledTimes(2)
    expect(readFull).toHaveBeenNthCalledWith(1, 'sess-1', 'm1', '/work-1')
    expect(readFull).toHaveBeenNthCalledWith(2, 'sess-1', 'm2', '/work-1')

    m1Read.resolve(message('m1', 'M1 owner'))
    m2Read.resolve(message('m2', 'M2 owner'))
    await expect(m1Owner).resolves.toEqual(message('m1', 'M1 owner'))
    await expect(m2Owner).resolves.toEqual(message('m2', 'M2 owner'))
    expect(readFull).toHaveBeenCalledTimes(2)
  })

  it('epoch 漂移：旧响应整包返回 null', async () => {
    const pending = deferred<MessageSkeleton>()
    const readFull = vi.fn<UseLiveClosureOptions['readFull']>(() => pending.promise)
    const { closure, setEpoch } = harness(readFull)

    const result = closure.fetchFullForLiveClosure('m1')
    setEpoch(2)
    pending.resolve(message('m1', '旧 epoch'))
    await expect(result).resolves.toBeNull()
  })

  it('readFull reject：静默返回 null', async () => {
    const readFull = vi.fn<UseLiveClosureOptions['readFull']>().mockRejectedValue(new Error('offline'))
    const { closure } = harness(readFull)
    await expect(closure.fetchFullForLiveClosure('m1')).resolves.toBeNull()
  })

  it('cancel：trailing 立即 null；epoch 不变时旧 owner 仍向自身调用方返回结果', async () => {
    const pending = deferred<MessageSkeleton>()
    const readFull = vi.fn<UseLiveClosureOptions['readFull']>(() => pending.promise)
    const { closure } = harness(readFull)
    const owner = closure.fetchFullForLiveClosure('m1')
    const trailing = closure.fetchFullForLiveClosure('m1')

    closure.cancelLiveClosure()
    await expect(trailing).resolves.toBeNull()
    pending.resolve(message('m1', '未物理 abort'))
    await expect(owner).resolves.toEqual(message('m1', '未物理 abort'))
  })

  it('cancel 后新请求立即成为 owner；旧 finally 不清新 owner', async () => {
    const oldRead = deferred<MessageSkeleton>()
    const newRead = deferred<MessageSkeleton>()
    const newTrailing = deferred<MessageSkeleton>()
    const readFull = vi.fn<UseLiveClosureOptions['readFull']>()
      .mockImplementationOnce(() => oldRead.promise)
      .mockImplementationOnce(() => newRead.promise)
      .mockImplementationOnce(() => newTrailing.promise)
    const { closure } = harness(readFull)

    const oldOwner = closure.fetchFullForLiveClosure('m1')
    closure.cancelLiveClosure()
    const newOwner = closure.fetchFullForLiveClosure('m2')
    oldRead.resolve(message('m1', '旧读'))
    await expect(oldOwner).resolves.toEqual(message('m1', '旧读'))

    const queued = closure.fetchFullForLiveClosure('m2')
    expect(readFull).toHaveBeenCalledTimes(2)
    newRead.resolve(message('m2', '新读'))
    await expect(newOwner).resolves.toEqual(message('m2', '新读'))
    expect(readFull).toHaveBeenCalledTimes(3)
    newTrailing.resolve(message('m2', '新尾随'))
    await expect(queued).resolves.toEqual(message('m2', '新尾随'))
  })

  it('trailing 真正执行时读取最新 session/directory', async () => {
    const first = deferred<MessageSkeleton>()
    const second = deferred<MessageSkeleton>()
    const readFull = vi.fn<UseLiveClosureOptions['readFull']>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
    const { closure, setSessionID, setDirectory } = harness(readFull)

    const owner = closure.fetchFullForLiveClosure('m1')
    const trailing = closure.fetchFullForLiveClosure('m1')
    setSessionID('sess-2')
    setDirectory('/work-2')
    first.resolve(message('m1', '第一读'))
    await owner

    expect(readFull).toHaveBeenNthCalledWith(2, 'sess-2', 'm1', '/work-2')
    second.resolve(message('m1', '尾随读'))
    await expect(trailing).resolves.toEqual(message('m1', '尾随读'))
  })

  it('epoch 漂移后同 MID 触发：立即发第二个 read（非 trailing），旧 owner null、新 owner full', async () => {
    const oldRead = deferred<MessageSkeleton>()
    const newRead = deferred<MessageSkeleton>()
    const readFull = vi.fn<UseLiveClosureOptions['readFull']>()
      .mockImplementationOnce(() => oldRead.promise)
      .mockImplementationOnce(() => newRead.promise)
    const { closure, setEpoch } = harness(readFull)

    const oldOwner = closure.fetchFullForLiveClosure('m1')
    expect(readFull).toHaveBeenCalledTimes(1)

    setEpoch(2)
    const newOwner = closure.fetchFullForLiveClosure('m1')
    // 双键（epoch+messageID）：epoch 漂移 → 非 same key → 立即新读，不是 trailing。
    expect(readFull).toHaveBeenCalledTimes(2)

    oldRead.resolve(message('m1', '旧 epoch 迟到'))
    await expect(oldOwner).resolves.toBeNull()
    newRead.resolve(message('m1', '新 epoch 终稿'))
    await expect(newOwner).resolves.toEqual(message('m1', '新 epoch 终稿'))
  })
})
