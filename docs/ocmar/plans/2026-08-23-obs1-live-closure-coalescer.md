# OBS-1 Live Closure Coalescer Extraction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use ocmar-subagent-driven-development (recommended) or ocmar-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 从 `src/composables/useMessages.ts` 提取 liveClosure `/full` 单飞/尾随合并状态机，在不改变任何请求时序、返回值、ChatView 调用或列表写入语义的前提下缩小 `useMessages` 的状态机面积。

**Architecture:** 新增 `src/composables/useLiveClosure.ts`，只拥有 `liveClosureFlight`、`liveClosureTrailing`、同 key 尾随、跨 key 即时取代、epoch stale 丢弃和取消结算。`useMessages` 继续拥有 `epoch`、session/directory、作用域生命周期、`messages` 列表及 `adoptLiveClosureFull`，通过 getter/函数注入把当前值传给新模块；`UseMessagesReturn` 与 `ChatView` 保持原接口。

**Tech Stack:** Vue 3 Composition API、TypeScript、Vitest、pnpm、Vite。

## Global Constraints

- 基线 HEAD：`92615fa refactor(stream): 删除不可达 v3 snapshot 分支`。
- 这是行为保持型重构：不新增功能、不改变 `/full` 请求数/顺序、不引入 `AbortSignal`、不改变 reject→`null` 语义。
- `fetchFullForLiveClosure(mid: string): Promise<MessageSkeleton | null>` 的公开签名必须不变。
- `adoptLiveClosureFull(messageID, full)` 必须留在 `src/composables/useMessages.ts`；它属于消息列表写入域，不属于 coalescer。
- `src/components/chat/ChatView.vue`、`src/api/endpoints.ts`、`src/api/protocol.ts` 不应因本提取而修改。
- 不引入新依赖；新模块仅依赖 `MessageSkeleton` 类型和注入函数。
- 当前精确语义：key 是 `epoch + messageID`；同 key 第二次触发不是共享首个 Promise，而是建立最多一个 trailing Promise；第三次同 key 会让旧 trailing 立即 resolve(`null`) 并取代它。
- 当前精确语义：跨 MID 新请求立即发出；旧请求若 epoch 未变，仍向旧调用方返回其 full，只是旧 finally 不得触碰新 owner。
- 当前精确语义：trailing 真正执行时读取当前 session/directory，而不是触发时快照。
- 方案必须先经 `fixer-sgpt` 9.5 门控通过；未过门不得修改 `src/` 源码。
- 源码改动完成后必须依次通过 `pnpm test` 与 `pnpm build`；build 完成即部署到现有双入口，禁止 rsync。

---

## File Structure

| Path | Responsibility |
|---|---|
| `src/composables/useLiveClosure.ts` | 纯 liveClosure coalescer：flight/trailing/取代/epoch/cancel；不写 messages，不拥有 Vue 生命周期。 |
| `src/composables/useLiveClosure.test.ts` | 直接、确定性地验证 coalescer 的 Promise 与所有权时序。 |
| `src/composables/useMessages.ts` | 注入当前 epoch/session/directory/readFull；保留 reset/dispose 接线、公开 API 与 `adoptLiveClosureFull`。 |
| `src/composables/useMessages.test.ts` | 提取前先冻结 `UseMessagesReturn` 边界上的三项关键契约；提取后原样通过。 |

---

### Task 1: Characterize the Existing Public Boundary

**Files:**
- Modify: `src/composables/useMessages.test.ts:3618-3697`（在 CQ-003 describe 前插入新 describe）

**Interfaces:**
- Consumes: `UseMessagesReturn.fetchFullForLiveClosure(mid: string): Promise<MessageSkeleton | null>`
- Produces: 三个提取前即通过、提取后不得修改的边界回归测试。

**Acceptance Criteria:**
- `T1-C1`: 同 key 首读在途时最多保留最新 trailing；被第三次触发取代的第二个 Promise resolve(`null`)，首读结算后只补发一次。
- `T1-C2`: M1 在途时 M2 立即发请求；M1 迟到 finally 不清 M2 owner，随后对 M2 的同 key 触发仍排为 trailing。
- `T1-C3`: session reset 使旧 epoch 首读和 trailing 都结算为 `null`；新 session 可立即发起新 closure 读。

- [x] **Step 1: 记录基线并新增边界测试**

在 `src/composables/useMessages.test.ts` 的 CQ-003 `adoptLiveClosureFull` describe 前加入：

```ts
describe('useMessages liveClosure coalescer 公共契约', () => {
  it('同 key 在途只保留最新 trailing：旧 trailing 结算 null，首读后仅补发一次', async () => {
    const first = deferred<MessageSkeleton>()
    const trailing = deferred<MessageSkeleton>()
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => trailing.promise)
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    const owner = list.fetchFullForLiveClosure('lm1')
    const superseded = list.fetchFullForLiveClosure('lm1')
    const latest = list.fetchFullForLiveClosure('lm1')

    await expect(superseded).resolves.toBeNull()
    expect(getMessageFull).toHaveBeenCalledTimes(1)

    first.resolve(textMsg('lm1', '第一读'))
    await expect(owner).resolves.toEqual(textMsg('lm1', '第一读'))
    expect(getMessageFull).toHaveBeenCalledTimes(2)

    trailing.resolve(textMsg('lm1', '尾随读'))
    await expect(latest).resolves.toEqual(textMsg('lm1', '尾随读'))
    expect(getMessageFull).toHaveBeenCalledTimes(2)
  })

  it('跨 MID 即时取代；旧 owner 晚归不清新 owner，同 M2 后续触发仍为 trailing', async () => {
    const m1 = deferred<MessageSkeleton>()
    const m2 = deferred<MessageSkeleton>()
    const m2Trailing = deferred<MessageSkeleton>()
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementationOnce(() => m1.promise)
      .mockImplementationOnce(() => m2.promise)
      .mockImplementationOnce(() => m2Trailing.promise)
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    const oldOwner = list.fetchFullForLiveClosure('lm1')
    const newOwner = list.fetchFullForLiveClosure('lm2')
    expect(getMessageFull).toHaveBeenCalledTimes(2)

    m1.resolve(textMsg('lm1', 'M1 迟到终稿'))
    await expect(oldOwner).resolves.toEqual(textMsg('lm1', 'M1 迟到终稿'))

    const queuedForM2 = list.fetchFullForLiveClosure('lm2')
    expect(getMessageFull).toHaveBeenCalledTimes(2)
    m2.resolve(textMsg('lm2', 'M2 首读'))
    await expect(newOwner).resolves.toEqual(textMsg('lm2', 'M2 首读'))
    expect(getMessageFull).toHaveBeenCalledTimes(3)

    m2Trailing.resolve(textMsg('lm2', 'M2 尾随'))
    await expect(queuedForM2).resolves.toEqual(textMsg('lm2', 'M2 尾随'))
  })

  it('session reset 作废旧 owner 与 trailing，新 session 可立即发新读', async () => {
    const old = deferred<MessageSkeleton>()
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementationOnce(() => old.promise)
      .mockResolvedValueOnce(textMsg('lm2', '新会话终稿'))
    const { sidRef, list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    const owner = list.fetchFullForLiveClosure('lm1')
    const trailing = list.fetchFullForLiveClosure('lm1')
    sidRef.value = 'sess-2'
    await vi.advanceTimersByTimeAsync(0)

    await expect(trailing).resolves.toBeNull()
    old.resolve(textMsg('lm1', '旧会话迟到'))
    await expect(owner).resolves.toBeNull()

    await expect(list.fetchFullForLiveClosure('lm2')).resolves.toEqual(textMsg('lm2', '新会话终稿'))
    expect(getMessageFull).toHaveBeenLastCalledWith('sess-2', 'lm2', '/work')
  })
})
```

- [x] **Step 2: 运行提取前 characterization tests**

Run:

```bash
pnpm vitest run src/composables/useMessages.test.ts
```

Expected: PASS；三个新测试在未改实现时即通过。若失败，先修正测试对当前行为的误解，不得改生产代码。

- [x] **Step 3: 记录 Task 1 diff**

```bash
git rev-parse HEAD
git diff --stat
git diff --check
```

Expected: 仅 `src/composables/useMessages.test.ts` 有变化；`git diff --check` 无输出。

---

### Task 2: Build the Isolated Coalescer with Direct Tests

**Files:**
- Create: `src/composables/useLiveClosure.ts`
- Create: `src/composables/useLiveClosure.test.ts`

**Interfaces:**
- Consumes: `MessageSkeleton`；注入的 current epoch/session/directory/readFull。
- Produces:

```ts
export interface UseLiveClosureOptions {
  currentEpoch: () => number
  currentSessionID: () => string
  resolveDirectory: () => string
  readFull: (sessionID: string, messageID: string, directory?: string) => Promise<MessageSkeleton>
}

export interface UseLiveClosureReturn {
  fetchFullForLiveClosure: (messageID: string) => Promise<MessageSkeleton | null>
  cancelLiveClosure: () => void
}

export function useLiveClosure(options: UseLiveClosureOptions): UseLiveClosureReturn
```

**Acceptance Criteria:**
- `T2-C1`: idle 读按调用时当前 session/directory 发一次请求并返回 full。
- `T2-C2`: 同 key latest-wins trailing 精确保持：旧 trailing→`null`、首 owner 保持自身结果、只补一次读。
- `T2-C3`: 跨 key 新读立即发出；旧 finally 不能清新 owner。
- `T2-C4`: 读失败静默返回 `null`；epoch 漂移时成功响应也返回 `null`。
- `T2-C5`: `cancelLiveClosure()` 立即以 `null` 结算 trailing、清 owner 槽但不物理 abort；单独 cancel 不改旧 owner 自身返回值，epoch 漂移时旧 owner 才返回 `null`；之后可立即发新读。
- `T2-C6`: trailing 实际执行时重新读取 current session/directory；不捕获触发时 directory 快照。
- `T2-C7`: `M1 owner + M1 trailing → M2 cross-key` 时，M1 trailing 立即结算 `null` 且绝不补发 M1 请求；M1 owner 与 M2 owner 各自正常结算。
- `T2-C8`: messageID 相同但 epoch 已变化时属于 cross-key，新 epoch 请求必须立即发出，不能排在旧 epoch owner 后成为 trailing。

- [x] **Step 1: 写新模块的失败测试**

`src/composables/useLiveClosure.test.ts` 使用局部 `epoch`/`sessionID`/`directory`、`deferred<T>()` 和注入的 `readFull=vi.fn()`；完整测试骨架如下（实现者可只调整排版，不得删减断言语义）：

```ts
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

  it('同 MID 但 epoch 已变化：新 epoch 立即发新读，不挂成旧 owner 的 trailing', async () => {
    const oldRead = deferred<MessageSkeleton>()
    const newRead = deferred<MessageSkeleton>()
    const readFull = vi.fn<UseLiveClosureOptions['readFull']>()
      .mockImplementationOnce(() => oldRead.promise)
      .mockImplementationOnce(() => newRead.promise)
    const { closure, setEpoch } = harness(readFull)

    const oldOwner = closure.fetchFullForLiveClosure('m1')
    setEpoch(2)
    const newOwner = closure.fetchFullForLiveClosure('m1')
    expect(readFull).toHaveBeenCalledTimes(2)

    oldRead.resolve(message('m1', '旧 epoch'))
    newRead.resolve(message('m1', '新 epoch'))
    await expect(oldOwner).resolves.toBeNull()
    await expect(newOwner).resolves.toEqual(message('m1', '新 epoch'))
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
})
```

- [x] **Step 2: 运行测试并确认因模块缺失而失败**

Run:

```bash
pnpm vitest run src/composables/useLiveClosure.test.ts
```

Expected: FAIL，原因是 `./useLiveClosure` 尚不存在或导出尚未实现。

- [x] **Step 3: 实现最小 coalescer**

`src/composables/useLiveClosure.ts` 的实现必须保持以下结构与所有权检查：

```ts
import type { MessageSkeleton } from '../api/protocol'

export interface UseLiveClosureOptions {
  currentEpoch: () => number
  currentSessionID: () => string
  resolveDirectory: () => string
  readFull: (sessionID: string, messageID: string, directory?: string) => Promise<MessageSkeleton>
}

export interface UseLiveClosureReturn {
  fetchFullForLiveClosure: (messageID: string) => Promise<MessageSkeleton | null>
  cancelLiveClosure: () => void
}

interface LiveClosureKey {
  epoch: number
  messageID: string
}

interface LiveClosureTrailing extends LiveClosureKey {
  resolve: (result: MessageSkeleton | null) => void
}

export function useLiveClosure(options: UseLiveClosureOptions): UseLiveClosureReturn {
  let flight: LiveClosureKey | null = null
  let trailing: LiveClosureTrailing | null = null

  async function runRead(mine: LiveClosureKey): Promise<MessageSkeleton | null> {
    flight = mine
    try {
      try {
        const full = await options.readFull(
          options.currentSessionID(),
          mine.messageID,
          options.resolveDirectory(),
        )
        return mine.epoch === options.currentEpoch() ? full : null
      } catch {
        return null
      }
    } finally {
      if (flight === mine) {
        flight = null
        const pending = trailing
        trailing = null
        if (pending !== null) {
          if (pending.epoch === options.currentEpoch()) {
            void runRead(pending).then(
              (result) => pending.resolve(result),
              () => pending.resolve(null),
            )
          } else {
            pending.resolve(null)
          }
        }
      }
    }
  }

  function fetchFullForLiveClosure(messageID: string): Promise<MessageSkeleton | null> {
    const mine: LiveClosureKey = { epoch: options.currentEpoch(), messageID }
    const owner = flight
    if (owner !== null && owner.epoch === mine.epoch && owner.messageID === mine.messageID) {
      if (trailing !== null) trailing.resolve(null)
      return new Promise((resolve) => {
        trailing = { ...mine, resolve }
      })
    }
    if (trailing !== null) {
      const superseded = trailing
      trailing = null
      superseded.resolve(null)
    }
    return runRead(mine)
  }

  function cancelLiveClosure(): void {
    const pending = trailing
    trailing = null
    if (pending !== null) pending.resolve(null)
    flight = null
  }

  return { fetchFullForLiveClosure, cancelLiveClosure }
}
```

- [x] **Step 4: 运行新模块单测**

Run:

```bash
pnpm vitest run src/composables/useLiveClosure.test.ts
```

Expected: 10 tests PASS。

- [x] **Step 5: 记录 Task 2 diff**

```bash
git diff --stat
git diff --check
```

Expected: 新增 `src/composables/useLiveClosure.ts` 与 `.test.ts`；Task 1 的 `useMessages.test.ts` 仍是唯一其他变化；无格式错误。

---

### Task 3: Wire useMessages and Remove the Embedded State Machine

**Files:**
- Modify: `src/composables/useMessages.ts:16-22,1303-1392,1860-1913,1948-1949`
- Verify unchanged: `src/components/chat/ChatView.vue`
- Verify unchanged: `src/components/chat/ChatView.test.ts`

**Interfaces:**
- Consumes: `useLiveClosure(options: UseLiveClosureOptions): UseLiveClosureReturn` from Task 2.
- Produces: unchanged `UseMessagesReturn.fetchFullForLiveClosure` and unchanged reset/dispose behavior.

**Acceptance Criteria:**
- `T3-C1`: `src/composables/useMessages.ts` no longer declares `LiveClosureKey`、`liveClosureFlight`、`liveClosureTrailing`、`runLiveClosureRead`。
- `T3-C2`: `useMessages` injects getters `() => epoch`、`() => sessionId.value`、`resolveDirectory` and `getMessageFull`; reset/dispose still call the returned `cancelLiveClosure()` at the same lifecycle boundaries.
- `T3-C3`: `UseMessagesReturn` and ChatView call sites compile unchanged; `adoptLiveClosureFull` remains byte-for-byte behaviorally unchanged in `useMessages.ts`。
- `T3-C4`: Task 1 characterization、Task 2 direct tests、ChatView BLOCK-3/IC-003 integration all pass without weakening assertions。
- `T3-C5`: full suite ≥2330 tests PASS，`pnpm build` PASS，no new dependency，`git diff --check` clean。

- [x] **Step 1: 接入新模块并删除内嵌 coalescer**

在 `src/composables/useMessages.ts` 加 import：

```ts
import { useLiveClosure } from './useLiveClosure'
```

用以下接线替换原 `LiveClosureKey` 至 `fetchFullForLiveClosure` 整块（原 :1303-1392）；`adoptLiveClosureFull` 从原 :1394 起保留：

```ts
  const { fetchFullForLiveClosure, cancelLiveClosure } = useLiveClosure({
    currentEpoch: () => epoch,
    currentSessionID: () => sessionId.value,
    resolveDirectory,
    readFull: getMessageFull,
  })
```

`src/composables/useMessages.ts:1860-1913` 的两个生命周期调用点不改行序或控制流：

- `resetForNewSession()` 仍先 `epoch += 1`，再按现有顺序执行 `cancelDigestTimer()`、`stopCatchUp()`、`cancelLiveClosure()`。
- `onScopeDispose()` 仍按现有顺序执行 `cancelDigestTimer()`、`stopCatchUp()`、`cancelLiveClosure()`，随后才置 `scopeDisposed=true` 和清 barrier 状态。

接线完成后，这两个既有调用自动指向 `useLiveClosure()` 返回的 `cancelLiveClosure`；不得为提取而改写 lifecycle 函数的其他行。

- [x] **Step 2: 运行窄验证**

Run:

```bash
pnpm vitest run \
  src/composables/useLiveClosure.test.ts \
  src/composables/useMessages.test.ts \
  src/components/chat/ChatView.test.ts
```

Expected: 全部 PASS；现有 BLOCK-3、IC-003、CQ-003 测试不修改断言。

- [x] **Step 3: 检查结构边界**

Run:

```bash
rg -n "LiveClosureKey|liveClosureFlight|liveClosureTrailing|runLiveClosureRead" src/composables/useMessages.ts
rg -n "adoptLiveClosureFull" src/composables/useMessages.ts src/components/chat/ChatView.vue
git diff -- src/components/chat/ChatView.vue src/api/endpoints.ts src/api/protocol.ts
```

Expected:
- 第一条无匹配。
- 第二条仍显示 `useMessages` 定义/返回与 ChatView 调用。
- 第三条无输出。

- [x] **Step 4: 全量验证与部署构建**

Run:

```bash
pnpm test
pnpm build
git diff --check
git status --short
```

Expected:
- `pnpm test`：94 个 test files 全绿；在基线 2330 上新增 Task 1 三项 + Task 2 十项，预期 2343 tests PASS。
- `pnpm build`：`vue-tsc -b + vite build` exit 0；仅允许既有 >500kB chunk advisory。
- `git diff --check` 无输出。
- 写域仅本计划四个文件：`useLiveClosure.ts/.test.ts`、`useMessages.ts/.test.ts`。

- [x] **Step 5: 代码审阅门**

把最终 diff、Task 1-3 验证结果送 `rev-sgpt`；要求审查：

1. Promise 结算值/时序是否逐项保持。
2. 跨 key 取代与旧 finally identity 是否保持。
3. reset/dispose 是否会让 trailing 悬挂。
4. directory/session 读取时机是否保持。
5. 是否出现重复状态源、过度抽象或无关重构。

Expected: `PASS`；若有 P0/P1/P2 finding，修复后复审通过才能 commit。

- [x] **Step 6: 最终提交**

提交前先完整检查：

```bash
git status --short
git diff
git log --oneline -10
```

Expected: 仅计划允许的五个文件；diff 无秘密、生成物或无关改动；HEAD 仍为基线 `92615fa`。

```bash
git add \
  src/composables/useLiveClosure.ts \
  src/composables/useLiveClosure.test.ts \
  src/composables/useMessages.ts \
  src/composables/useMessages.test.ts \
  docs/ocmar/plans/2026-08-23-obs1-live-closure-coalescer.md
git commit -m "refactor(messages): 提取 liveClosure coalescer（OBS-1）"
```

Expected: 单一原子 commit；不含其他文件。

---

## Criterion Ownership Matrix

| Criterion ID | Spec requirement | Owner task | Cross-task deps | Verification | Final-only? |
|---|---|---|---|---|---|
| T1-C1 | 同 key latest-wins trailing | Task 1 | — | `useMessages.test.ts` 新测试 PASS | N |
| T1-C2 | 跨 MID 即时取代且旧 finally 不清新 owner | Task 1 | — | `useMessages.test.ts` 新测试 PASS | N |
| T1-C3 | session reset 作废旧 owner/trailing | Task 1 | — | `useMessages.test.ts` 新测试 PASS | N |
| T2-C1 | idle 读参数与结果 | Task 2 | — | `useLiveClosure.test.ts` PASS | N |
| T2-C2 | direct same-key Promise 精确语义 | Task 2 | Task 1 | `useLiveClosure.test.ts` PASS | N |
| T2-C3 | direct cross-key owner identity | Task 2 | Task 1 | `useLiveClosure.test.ts` PASS | N |
| T2-C4 | reject/null 与 epoch stale | Task 2 | — | `useLiveClosure.test.ts` PASS | N |
| T2-C5 | cancel 结算与可重启 | Task 2 | — | `useLiveClosure.test.ts` PASS | N |
| T2-C6 | trailing 执行时读取最新 directory | Task 2 | — | `useLiveClosure.test.ts` PASS | N |
| T2-C7 | 旧 MID trailing 被跨 key 取代后不补发 | Task 2 | — | `useLiveClosure.test.ts` PASS | N |
| T2-C8 | 同 MID 新 epoch 立即取代旧 epoch owner | Task 2 | — | `useLiveClosure.test.ts` PASS | N |
| T3-C1 | useMessages 删除内嵌状态机 | Task 3 | Task 2 | `rg` 无旧符号 | N |
| T3-C2 | getter 注入与 lifecycle 接线 | Task 3 | Task 2 | code review + reset tests | N |
| T3-C3 | 外部 API/ChatView/adopt 写入不变 | Task 3 | Tasks 1-2 | build + ChatView/useMessages tests | N |
| T3-C4 | 集成契约不回退 | Task 3 | Tasks 1-2 | 窄验证三文件 PASS | N |
| T3-C5 | 仓库级质量门 | Task 3 | All | `pnpm test` + `pnpm build` + diff-check | Y |

---

## Verification Evidence Path

**Claim:** 提取后 coalescer 的外部行为与提取前完全一致，同时 `useMessages.ts` 不再拥有该子状态机。

**Primary evidence:**
1. Task 1 测试先在旧实现上 PASS，形成行为基线。
2. Task 2 直接测试把隐式 Promise/owner 状态变成可控、可重复的验证 affordance。
3. Task 3 接线后 Task 1 原样 PASS，证明模块边界外契约未变。
4. ChatView BLOCK-3、IC-003、CQ-003 集成测试证明最终消费链未变。
5. 全量 test/build 证明类型、部署产物和其余 90+ 测试文件未回退。

**Most important failure modes:**
- 把同 key trailing 错实现成共享首 Promise。
- same-key 判断只比较 messageID 而漏掉 epoch，导致新 epoch 同 MID 被错误排为旧 owner trailing。
- 跨 MID 时把旧调用方强制改成 `null`，改变现有返回语义。
- 旧 owner finally 清掉新 owner，导致额外请求或尾随丢失。
- reset/dispose 后 trailing 永不结算。
- directory 在触发时快照，改变 trailing 实际执行的目录。
- 把 `adoptLiveClosureFull` 一并迁出，扩大模块职责并引入第二个列表写入源。

**Fallback evidence:** 若集成测试因 fake timer 难以解释，优先依靠 `useLiveClosure.test.ts` 的 deferred Promise 直接测试定位；不得通过放宽 ChatView 断言让测试转绿。

## Self-Review Result

- Spec coverage：第一阶段仅提取 liveClosure coalescer；未混入同步引擎、barrier、T5、分页或 UI 重构。
- Placeholder scan：无 TBD/TODO/“类似上项”等占位步骤。
- Type consistency：计划中 `UseLiveClosureOptions`/`UseLiveClosureReturn` 名称、参数与 Task 3 接线一致。
- Acceptance observability：每个 criterion 均有具体测试、结构查询或仓库命令作为证据。
