/**
 * useTokenStream 单测（M2 Wave2-T1；CQ-001/CQ-004 审计修复 rev）。
 *
 * 帧语义矩阵 + 连接行为（503 Retry-After / Last-Event-ID / sid 切换 / dispose）。
 * fetch 全局 stub 为可控 SSE ReadableStream（push/close 手柄）。
 *
 * wire 形态约定（合法 v4）：
 *  - 业务帧（delta / removed / token_memory_limit advisory）带 id:
 *    `t:<sid>:<epoch>:<seq>`，payload seq 与 id: 同值；
 *  - slimapi.meta 首帧协商无 id:；heartbeat/connected 无 id:；
 *  - continuity resync（reconnect_no_replay/replay_gap/replay_expired/
 *    epoch_changed）与 session_idle 无业务 seq；
 *  - snapshot 族为 v3-only legacy（v4 wire 结构性不发布）——仅存在于文末
 *    明确标注的 legacy 防御 describe（及 β BLOCK-1 truncated 用例）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type Ref } from 'vue'
import { useTokenStream } from './useTokenStream'

const encoder = new TextEncoder()

const E1 = '0123456789abcdef'
const E2 = 'fedcba9876543210'

/** 无 id 通用帧（活性/未知事件——不携带序号，不参与重放去重）。 */
function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

/** v4 首帧协商 meta（无 id:——协商帧不消耗 seq）。 */
function metaFrame(epoch: string, seqBase = 0): string {
  return frame('slimapi.meta', {
    subscriberId: 'sub-t',
    tokens: true,
    capabilities: { sseReplay: true, tokenFrameSeq: true },
    epoch,
    seqBase,
  })
}

/**
 * v4 业务 delta：SSE id: 行与 payload seq 同值（t:<sid>:<epoch>:<seq>）。
 * partEventRevision 经 opts.rev 注入（缺省不携带 → fail-open 路径）。
 */
function v4Delta(
  sid: string,
  seq: number,
  mid: string,
  pid: string,
  text: string,
  opts: { epoch?: string; rev?: unknown } = {},
): string {
  const payload: Record<string, unknown> = { sessionID: sid, messageID: mid, partID: pid, text, seq }
  if (opts.rev !== undefined) payload.partEventRevision = opts.rev
  return `id: t:${sid}:${opts.epoch ?? E1}:${seq}\nevent: message.part.delta\ndata: ${JSON.stringify(payload)}\n\n`
}

/** v4 message.removed：tombstone 照常消耗 seq（C-069）；payload seq 与 id: 末段同值（合法 v4 同值帧）。 */
function v4Removed(sid: string, seq: number, mid: string, epoch = E1): string {
  return `id: t:${sid}:${epoch}:${seq}\nevent: message.removed\ndata: ${JSON.stringify({ sessionID: sid, messageID: mid, seq })}\n\n`
}

/** v4 token_memory_limit advisory resync：带 id/seq（payload seq 与 id: 同值）。 */
function v4MemoryLimit(sid: string, seq: number, epoch = E1): string {
  return `id: t:${sid}:${epoch}:${seq}\nevent: resync\ndata: ${JSON.stringify({ sessionID: sid, reason: 'token_memory_limit', seq })}\n\n`
}

/** continuity / session_idle resync：无业务 seq（v4 断裂/完成帧不携带 id）。 */
function resyncFrame(sid: string, reason: string): string {
  return frame('resync', { sessionID: sid, reason })
}

/**
 * legacy v3 snapshot（无 id:）——v4 wire 不发布，仅用于明确标注的
 * 「legacy v3 snapshot path (defensive, not on v4 wire)」用例。
 */
function legacySnapshot(
  sid: string,
  mid: string,
  pid: string,
  opts: { text?: string; done?: boolean; truncated?: boolean } = {},
): string {
  const payload: Record<string, unknown> = { sessionID: sid, messageID: mid, partID: pid }
  if (opts.text !== undefined) payload.text = opts.text
  if (opts.done !== undefined) payload.done = opts.done
  if (opts.truncated !== undefined) payload.truncated = opts.truncated
  return `event: message.part.snapshot\ndata: ${JSON.stringify(payload)}\n\n`
}

interface StreamHandle {
  /** 推入 wire 文本。 */
  push: (wire: string) => void
  /** 服务端关闭流。 */
  close: () => void
  /** 本连接收到的请求（url/headers）。 */
  request: { url: string; headers: Record<string, string> }
}

let handles: StreamHandle[] = []
let fetchImpl: ((url: string, init: RequestInit) => Promise<Response>) | null = null
let rejectNextFetch: ((e: Error) => void) | null = null

function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit) => {
      const headers = (init.headers ?? {}) as Record<string, string>
      if (rejectNextFetch !== null) {
        const rej = rejectNextFetch
        rejectNextFetch = null
        return Promise.reject(rej(new Error('network down')))
      }
      if (fetchImpl !== null) return fetchImpl(url, init)
      const handle: StreamHandle = {
        request: { url, headers },
        push: () => {},
        close: () => {},
      }
      handles.push(handle)
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          handle.push = (wire: string) => c.enqueue(encoder.encode(wire))
          handle.close = () => c.close()
        },
      })
      return Promise.resolve(
        new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
      )
    }),
  )
}

/** 预置下一次 fetch 为固定响应（如 503）。 */
function respondOnce(status: number, headers: Record<string, string> = {}): void {
  fetchImpl = (_url: string, _init: RequestInit) => {
    fetchImpl = null
    return Promise.resolve(new Response('{}', { status, headers }))
  }
}

interface Setup {
  sid: Ref<string | null>
  stream: ReturnType<typeof useTokenStream>
  onResync: ReturnType<typeof vi.fn>
  onSessionIdle: ReturnType<typeof vi.fn>
  scope: ReturnType<typeof effectScope>
}

function setup(sid: string | null = 'sess-1'): Setup {
  const scope = effectScope()
  const sidRef = ref<string | null>(sid)
  const onResync = vi.fn()
  const onSessionIdle = vi.fn()
  const stream = scope.run(() => useTokenStream(sidRef, { onResync, onSessionIdle }))!
  return { sid: sidRef, stream, onResync, onSessionIdle, scope }
}

let bundle: Setup | null = null

beforeEach(() => {
  vi.useFakeTimers()
  handles = []
  fetchImpl = null
  rejectNextFetch = null
  stubFetch()
})

afterEach(() => {
  bundle?.scope.stop()
  bundle = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

/** 开流并等首连接建立。 */
async function openFirst(s: Setup): Promise<StreamHandle> {
  s.stream.open()
  await vi.advanceTimersByTimeAsync(0)
  return handles[0]!
}

/* =========================================================================
 * CQ-001：v4 live 初始化（delta 三态认领——v4 wire 无 snapshot 前导）
 * ======================================================================= */

describe('useTokenStream CQ-001（v4 live 初始化：delta 三态认领）', () => {
  it('首 delta 认领：meta + 带 id delta（无 snapshot 前导）→ live 建立、多 part 追加', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    // 真实 v4 wire：meta 首帧（无 id）→ 连续 delta（带 id，seq 递增）
    h.push(metaFrame('a1b2c3d4e5f60718', 41))
    h.push(v4Delta('sess-1', 42, 'm1', 'p1', 'Hello', { epoch: 'a1b2c3d4e5f60718', rev: 0 }))
    h.push(v4Delta('sess-1', 43, 'm1', 'p1', ' world', { epoch: 'a1b2c3d4e5f60718', rev: 1 }))
    h.push(v4Delta('sess-1', 44, 'm1', 'p2', ' [p2 开流]', { epoch: 'a1b2c3d4e5f60718', rev: 0 }))
    await vi.advanceTimersByTimeAsync(50)
    expect(bundle.stream.liveMessageID.value).toBe('m1')
    expect(bundle.stream.active.value).toBe(true)
    expect(bundle.stream.liveText.value).toBe('Hello world [p2 开流]')
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(true)
    // 反 tautology：帧确实被解析并进入处理管线（非静默解析失败）
    expect(bundle.stream.lastEventAt.value).not.toBeNull()
    expect(bundle.stream.frames.value.length).toBeGreaterThan(0)
  })

  it('同 mid 连续 delta 续写：三帧拼接（UTF-8 多字节）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '你'))
    h.push(v4Delta('sess-1', 2, 'm1', 'p1', '好'))
    h.push(v4Delta('sess-1', 3, 'm1', 'p1', '，世界'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveMessageID.value).toBe('m1')
    expect(bundle.stream.liveText.value).toBe('你好，世界')
  })

  // CQ-001 返工：partID 校验前置于首认领——首个非法 partID 的 delta 不得
  // 留下「active 但无 part」的假 live（否则后续异 mid 的合法首认领被门拒绝）。
  it('非法首 delta（无/空串/非字符串 partID）不认领 → 假 live 未建立，随后另一 mid 合法首 delta 可认领', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(frame('message.part.delta', { sessionID: 'sess-1', messageID: 'm1', text: '缺 partID' }))
    h.push(frame('message.part.delta', { sessionID: 'sess-1', messageID: 'm1', partID: '', text: '空串' }))
    h.push(frame('message.part.delta', { sessionID: 'sess-1', messageID: 'm1', partID: 7, text: '非字符串' }))
    await vi.advanceTimersByTimeAsync(0)
    // 假 live 未建立（返工前首个非法帧会认领 m1：liveMessageID 非空但零 part）
    expect(bundle.stream.liveMessageID.value).toBeNull()
    expect(bundle.stream.liveText.value).toBe('')
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(false)
    // 若假 live 已建立，此处 m2 会被异 mid 门拒绝；合法 v4 首 delta 应正常认领
    h.push(v4Delta('sess-1', 1, 'm2', 'p1', '真首发'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveMessageID.value).toBe('m2')
    expect(bundle.stream.liveText.value).toBe('真首发')
  })

  it('异 mid delta 拒绝：不切换追踪、不重置；当前消息续写不受干扰', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '一'))
    await vi.advanceTimersByTimeAsync(0)
    // 迟到的旧消息帧（非当前追踪消息）：整帧拒绝
    h.push(v4Delta('sess-1', 2, 'm2', 'p1', '异消息'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveMessageID.value).toBe('m1')
    expect(bundle.stream.liveText.value).toBe('一')
    // m1 续写照常（异 mid 帧未污染任何状态）
    h.push(v4Delta('sess-1', 3, 'm1', 'p1', '+续'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('一+续')
  })

  it('更高 seq 的异 mid delta 仍拒绝（seq 单调不豁免 mid 匹配）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '当前'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(v4Delta('sess-1', 2, 'm2', 'p1', '更高 seq 的异消息'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveMessageID.value).toBe('m1')
    expect(bundle.stream.liveText.value).toBe('当前')
    expect(bundle.stream.active.value).toBe(true)
  })

  it('终态换代：session_idle 后经 clearLive 边界，下一 mid 首 delta 可重新认领', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '第一代'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(resyncFrame('sess-1', 'session_idle'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveDone.value).toBe(true)
    // 换代边界：消息层交接后 clearLive（mid 置 null）——此后新 mid 首 delta 认领
    bundle.stream.clearLive()
    h.push(v4Delta('sess-1', 2, 'm2', 'p1', '第二代'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveMessageID.value).toBe('m2')
    expect(bundle.stream.liveText.value).toBe('第二代')
    expect(bundle.stream.liveDone.value).toBe(false)
    expect(bundle.stream.frozenLive.value).toBeNull()
    expect(bundle.stream.active.value).toBe(true)
  })
})

/* =========================================================================
 * CQ-004：partEventRevision (mid,pid) 域 strict> 去重账本
 * ======================================================================= */

describe('useTokenStream CQ-004（partEventRevision strict> 账本）', () => {
  it('字段缺席 fail-open：不携带 partEventRevision 的 delta 全部照常追加', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A'))
    h.push(v4Delta('sess-1', 2, 'm1', 'p1', 'B'))
    h.push(v4Delta('sess-1', 3, 'm1', 'p1', 'C'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('ABC')
  })

  it('同 part：相等/回退 revision 丢弃、跳跃接受（全新 seq 也不豁免）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A', { rev: 0 }))
    h.push(v4Delta('sess-1', 2, 'm1', 'p1', 'B', { rev: 1 }))
    h.push(v4Delta('sess-1', 3, 'm1', 'p1', '（相等）', { rev: 1 })) // 1 ≤ 1 → 丢弃
    h.push(v4Delta('sess-1', 4, 'm1', 'p1', '（回退）', { rev: 0 })) // 0 ≤ 1 → 丢弃
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('AB')
    h.push(v4Delta('sess-1', 5, 'm1', 'p1', 'C', { rev: 5 })) // 跳跃接受
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('ABC')
  })

  it('不同 part 的 revision 相互独立：p1 高水位不抑制 p2 低 revision', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A1', { rev: 3 }))
    h.push(v4Delta('sess-1', 2, 'm1', 'p2', 'B1', { rev: 1 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('A1B1')
  })

  it('无效值 fail-open 且不写账本：字符串/负数/非整数/null 放行，后续合法值不受污染', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A', { rev: 'x' }))
    h.push(v4Delta('sess-1', 2, 'm1', 'p1', 'B', { rev: -1 }))
    h.push(v4Delta('sess-1', 3, 'm1', 'p1', 'C', { rev: 1.5 }))
    h.push(v4Delta('sess-1', 4, 'm1', 'p1', 'D', { rev: null }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('ABCD')
    // 首个合法值 0 照常入账（无效值未写入垃圾水位），其后 0 重发被抑制。
    h.push(v4Delta('sess-1', 5, 'm1', 'p1', 'E', { rev: 0 }))
    h.push(v4Delta('sess-1', 6, 'm1', 'p1', '（重复 0）', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('ABCDE')
  })

  it('被拒异 mid 帧不污染账本：clearLive 后该 mid 可正常认领，不被旧值抑制', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '一', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    // 异 mid 高 revision 帧被三态拒绝（不切换、不写账本）
    h.push(v4Delta('sess-1', 2, 'm2', 'p1', '异', { rev: 9 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveMessageID.value).toBe('m1')
    expect(bundle.stream.liveText.value).toBe('一')
    // 换代边界后 m2 首 delta（rev 0）正常认领应用
    bundle.stream.clearLive()
    h.push(v4Delta('sess-1', 3, 'm2', 'p1', '二', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveMessageID.value).toBe('m2')
    expect(bundle.stream.liveText.value).toBe('二')
  })

  it('部分 adoptFinalParts 仅清收口 part 水位：未收口 part 的去重水位保留', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A', { rev: 0 }))
    h.push(v4Delta('sess-1', 2, 'm1', 'p2', 'B', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    // 仅 p1 收口（禁整表 clear）：p2 水位必须保留
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p1', text: 'A终稿' }])).toBe(true)
    h.push(v4Delta('sess-1', 3, 'm1', 'p2', '（p2 回退）', { rev: 0 })) // 0 ≤ 0 → 丢弃
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('A终稿B')
    h.push(v4Delta('sess-1', 4, 'm1', 'p2', 'C', { rev: 1 })) // 前进 → 应用
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('A终稿BC')
  })

  it('continuity resync / 会话切换清账本：换代边界后同 (mid,pid) 低 revision 重新可入', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式', { rev: 5 }))
    await vi.advanceTimersByTimeAsync(0)
    // continuity resync → clearLive（账本随 live 终结全清）→ 重认领 rev 0 照常
    h1.push(resyncFrame('sess-1', 'replay_gap'))
    await vi.advanceTimersByTimeAsync(0)
    h1.push(v4Delta('sess-1', 2, 'm1', 'p1', '重流', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('重流')

    // 会话切换 → clearLive + replayDedup.reset：新会话同 mid 低 revision 照常
    bundle.sid.value = 'sess-2'
    await vi.advanceTimersByTimeAsync(0)
    const h2 = handles.at(-1)!
    h2.push(v4Delta('sess-2', 1, 'm1', 'p1', '新会话', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('新会话')
  })

  it('普通网络重连不清账本：跨连接回退 revision 仍被抑制，前进照常应用', async () => {
    bundle = setup()
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A', { rev: 1 }))
    await vi.advanceTimersByTimeAsync(0)
    h1.close()
    await vi.advanceTimersByTimeAsync(1_000)
    const h2 = handles[1]!
    h2.push(v4Delta('sess-1', 2, 'm1', 'p1', '（回退）', { rev: 0 })) // 账本跨连接存续
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('A')
    h2.push(v4Delta('sess-1', 3, 'm1', 'p1', 'B', { rev: 2 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('AB')
  })

  it('visibility pause-resume 不清账本：重开后回退 revision 仍被抑制', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A', { rev: 1 }))
    await vi.advanceTimersByTimeAsync(0)
    const visSpy = vi.spyOn(document, 'visibilityState', 'get')
    visSpy.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    visSpy.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    const h2 = handles[1]!
    h2.push(v4Delta('sess-1', 2, 'm1', 'p1', '（回退）', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('A')
    h2.push(v4Delta('sess-1', 3, 'm1', 'p1', 'B', { rev: 2 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('AB')
    visSpy.mockRestore()
  })

  it('token_memory_limit 不清账本：advisory 后回退 revision 仍被抑制，连接不断', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A', { rev: 1 }))
    await vi.advanceTimersByTimeAsync(0)
    h.push(v4MemoryLimit('sess-1', 2))
    h.push(v4Delta('sess-1', 3, 'm1', 'p1', '（回退）', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('A')
    h.push(v4Delta('sess-1', 4, 'm1', 'p1', 'B', { rev: 2 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('AB')
    expect(handles.length).toBe(1) // 全程同一连接
  })
})

describe('useTokenStream 帧语义矩阵（v4 wire）', () => {
  it('delta 建流 + 追加；snapshot 重置语义见 legacy describe', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '你好'))
    h.push(v4Delta('sess-1', 2, 'm1', 'p1', '，世界'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.active.value).toBe(true)
    expect(bundle.stream.liveMessageID.value).toBe('m1')
    expect(bundle.stream.liveText.value).toBe('你好，世界')
  })

  it('F2：session_idle 仅上抛 generation 完成回调，不冒充连续性 resync', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '正文'))
    h.push(resyncFrame('sess-1', 'session_idle'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveDone.value).toBe(true)
    expect(bundle.onSessionIdle).toHaveBeenCalledTimes(1)
    expect(bundle.onResync).not.toHaveBeenCalled()

    h.push(v4Delta('sess-1', 2, 'm1', 'p1', '后续正文'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveDone.value).toBe(false)

    h.push(resyncFrame('sess-1', 'reconnect_no_replay'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.onResync).toHaveBeenCalledTimes(1)
  })

  it('未知事件（slimapi.meta 等）安全跳过：进 frames 摘要、不动 live 态', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '文本'))
    h.push(frame('slimapi.meta', { subscriberId: 'sub-9', tokens: 12 }))
    h.push(frame('future.event', { whatever: 1 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('文本')
    expect(bundle.stream.active.value).toBe(true)
    expect(bundle.stream.frames.value.map((f) => f.event)).toContain('slimapi.meta')
  })

  it('heartbeat / connected 仅活性统计，不进 liveText', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(frame('server.connected', { sessionID: 'sess-1' }))
    h.push(frame('server.heartbeat', {}))
    h.push(frame('server.heartbeat', {}))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.active.value).toBe(false)
    expect(bundle.stream.liveText.value).toBe('')
    expect(bundle.stream.heartbeatCount.value).toBe(2)
    expect(bundle.stream.lastEventAt.value).not.toBeNull()
  })

  it('resync 帧 → onResync 上抛 + 本地 live 缓存清空', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式中'))
    h.push(resyncFrame('sess-1', 'reconnect_no_replay'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.onResync).toHaveBeenCalledTimes(1)
    expect(bundle.stream.active.value).toBe(false)
    expect(bundle.stream.liveText.value).toBe('')
    expect(bundle.stream.liveMessageID.value).toBeNull()
  })

  it('message.removed 命中当前 live 消息 → 清空；非当前消息 → 不动', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式中'))
    h.push(v4Removed('sess-1', 2, 'other'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.active.value).toBe(true)
    h.push(v4Removed('sess-1', 3, 'm1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.active.value).toBe(false)
    expect(bundle.stream.liveText.value).toBe('')
  })
})

describe('useTokenStream 连接行为', () => {
  it('URL ?v=4 + 零版本头 + 不传 directory', async () => {
    bundle = setup('sess-1')
    await openFirst(bundle)
    expect(handles[0]!.request.url).toBe('/slimapi/sessions/sess-1/stream?v=4')
    expect(handles[0]!.request.headers['X-Slimapi-Version']).toBeUndefined()
    expect(handles[0]!.request.headers.directory).toBeUndefined()
    expect(handles[0]!.request.url).not.toContain('directory')
    expect(handles[0]!.request.headers['X-Client-Id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
  })

  it('v3 注入 wireVersion=4：token stream URL 跟随 selectedWireVersion', async () => {
    bundle = setup('sess-1')
    await openFirst(bundle)
    expect(handles[0]!.request.url).toBe('/slimapi/sessions/sess-1/stream?v=4')
    expect(handles[0]!.request.headers['X-Slimapi-Version']).toBeUndefined()
  })

  it('503 → 按 Retry-After（5s）重连，期间状态 error', async () => {
    bundle = setup()
    respondOnce(503, { 'Retry-After': '5' })
    bundle.stream.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.status.value).toBe('error')
    expect(bundle.stream.lastError.value).toBe('token stream HTTP 503')
    await vi.advanceTimersByTimeAsync(5_000) // Retry-After 窗口
    expect(handles.length).toBe(1) // 已重连
    handles[0]!.push(frame('server.heartbeat', {}))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.status.value).toBe('connected')
  })

  it('断线指数退避（1s→2s）并重连带 Last-Event-ID；干净关闭也重连', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push('id: evt-7\nevent: server.heartbeat\ndata: {}\n\n')
    await vi.advanceTimersByTimeAsync(0)
    h.close() // 服务端关闭 → 1s 后重连
    await vi.advanceTimersByTimeAsync(0)
    expect(handles.length).toBe(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(handles.length).toBe(2)
    expect(handles[1]!.request.headers['Last-Event-ID']).toBe('evt-7')

    handles[1]!.close() // 再断 → 2s 退避
    await vi.advanceTimersByTimeAsync(1_000)
    expect(handles.length).toBe(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(handles.length).toBe(3)
  })

  it('网络错误 → error 态 + 退避重连成功', async () => {
    bundle = setup()
    rejectNextFetch = (e: Error) => e
    bundle.stream.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.status.value).toBe('error')
    expect(bundle.stream.lastError.value).toBe('network down')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(handles.length).toBe(1)
    handles[0]!.push(frame('server.heartbeat', {}))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.status.value).toBe('connected')
  })

  it('sid 切换：旧连接中止、新连接 URL 换向；null → 仅关闭', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', '旧会话流式'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.active.value).toBe(true)

    bundle.sid.value = 'sess-2'
    await vi.advanceTimersByTimeAsync(0)
    expect(handles.length).toBe(2)
    expect(handles[1]!.request.url).toBe('/slimapi/sessions/sess-2/stream?v=4')
    // 旧 live 缓存随切换清空（close() 语义）
    expect(bundle.stream.active.value).toBe(false)
    expect(bundle.stream.liveText.value).toBe('')
    h1.push(v4Delta('sess-1', 2, 'm1', 'p1', '迟到'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('') // 旧连接帧不再影响

    bundle.sid.value = null
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.status.value).toBe('idle')
    const count = handles.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(handles.length).toBe(count) // 不再重连
  })

  it('scope dispose → 连接关闭不再重连', async () => {
    bundle = setup()
    await openFirst(bundle)
    bundle.scope.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(handles.length).toBe(1) // dispose 后零重连
    expect(bundle.stream.status.value).toBe('idle')
  })

  it('未 open 时 fetch 零调用（手动生命周期）', async () => {
    bundle = setup()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(handles.length).toBe(0)
    expect(bundle.stream.status.value).toBe('idle')
  })
})

/* =========================================================================
 * rev-2：generation fencing / 跨会话污染防护 / visibility / 意图生命周期
 * ======================================================================= */

describe('useTokenStream rev-2', () => {
  it('F2：旧 run 的 fetch 在 reopen 后才结算 → 不再发起新连接（恰 1 条新连接）', async () => {
    bundle = setup('sess-1')
    let fetchCalls = 0
    let resolveOld: ((r: Response) => void) | null = null
    fetchImpl = () => {
      fetchCalls += 1
      if (fetchCalls === 1) {
        // 旧连接：fetch 挂起（模拟慢握手），restart 后才结算。
        return new Promise<Response>((res) => {
          resolveOld = res
        })
      }
      // restart 后的新连接：正常挂起流。
      const stream = new ReadableStream<Uint8Array>({ start() {} })
      return Promise.resolve(
        new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
      )
    }
    bundle.stream.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchCalls).toBe(1)

    bundle.sid.value = 'sess-2' // restart：旧连接 abort + 新连接开流
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchCalls).toBe(2)

    // 旧 fetch 迟到结算（合法 Response）→ 旧 run 代次校验后退出，不得再 fetch。
    resolveOld!(
      new Response(new ReadableStream<Uint8Array>({ start(c) { c.close() } }), { status: 200 }),
    )
    await vi.advanceTimersByTimeAsync(30_000) // fencing 失效时：EOF → 退避重连 = 第 3 次
    expect(fetchCalls).toBe(2)
  })

  it('F3：旧连接迟到 delta/resync/removed（跨会话）不污染新会话 live 状态、不触发 onResync', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', '旧会话流式'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.active.value).toBe(true)

    bundle.sid.value = 'sess-2'
    await vi.advanceTimersByTimeAsync(0)
    expect(handles.length).toBe(2)

    // 旧连接 h1 上的迟到业务帧（sess-1 键控）：代次/会话双重校验下全部丢弃。
    h1.push(v4Delta('sess-1', 2, 'm9', 'p1', '污染'))
    h1.push(resyncFrame('sess-1', 'reconnect_no_replay'))
    h1.push(v4Removed('sess-1', 3, 'm9'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.active.value).toBe(false)
    expect(bundle.stream.liveText.value).toBe('')
    expect(bundle.onResync).not.toHaveBeenCalled()
  })

  it('F3：当前连接收到 sid 不匹配的业务帧整帧丢弃；heartbeat/connected 不校验 sid', async () => {
    bundle = setup('sess-1')
    const h = await openFirst(bundle)
    h.push(frame('message.part.delta', { sessionID: 'sess-other', messageID: 'm1', partID: 'p1', text: '别家的' }))
    h.push(frame('message.removed', { sessionID: 'sess-other', messageID: 'x' }))
    h.push(frame('resync', { reason: 'x', sessionID: 'sess-other' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.active.value).toBe(false)
    expect(bundle.stream.liveText.value).toBe('')
    expect(bundle.onResync).not.toHaveBeenCalled()

    // 匹配 sid 的业务帧正常生效；无 sid 的 heartbeat 照常计活性。
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '自家'))
    h.push(frame('server.heartbeat', {}))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('自家')
    expect(bundle.stream.heartbeatCount.value).toBe(1)
  })

  it('F4：visibilitychange hidden → 断开（保留 live 与 Last-Event-ID），visible → 受控重开', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 3, 'm1', 'p1', '流式中'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.active.value).toBe(true)

    const visSpy = vi.spyOn(document, 'visibilityState', 'get')
    visSpy.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.status.value).toBe('idle')
    expect(bundle.stream.active.value).toBe(true) // pause 不清 live——重连是继续
    await vi.advanceTimersByTimeAsync(30_000)
    expect(handles.length).toBe(1) // 切后台后零重连

    visSpy.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(handles.length).toBe(2)
    expect(handles[1]!.request.headers['Last-Event-ID']).toBe(`t:sess-1:${E1}:3`) // 重连语义保留
    visSpy.mockRestore()
  })

  it('F5：sid=null 时 open() 只记意图不开流；sid 到位后自动开流', async () => {
    bundle = setup(null)
    bundle.stream.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(handles.length).toBe(0)

    bundle.sid.value = 'sess-1'
    await vi.advanceTimersByTimeAsync(0)
    expect(handles.length).toBe(1)
    expect(handles[0]!.request.url).toBe('/slimapi/sessions/sess-1/stream?v=4')
  })
})

/* =========================================================================
 * rev-3：F2 终态簿记（liveDone）/ F3 partID 维度 / F5 后台守卫
 * ======================================================================= */

describe('useTokenStream rev-3', () => {
  it('F3：同消息多 part 交错——delta 各进自己的 part、拼接按首次到达序', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A1', { rev: 0 }))
    h.push(v4Delta('sess-1', 2, 'm1', 'p2', 'B1', { rev: 0 }))
    h.push(v4Delta('sess-1', 3, 'm1', 'p1', '+A2', { rev: 1 }))
    h.push(v4Delta('sess-1', 4, 'm1', 'p2', '+B2', { rev: 1 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveMessageID.value).toBe('m1')
    expect(bundle.stream.liveText.value).toBe('A1+A2B1+B2') // p1 前 p2 后（首达序），各 part 自身文本连续聚合
    expect(bundle.stream.liveDone.value).toBe(false)
  })

  it('F3：part 顺序稳定——后到的 part 与既有 part 的 delta 都不改首达序', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p2', 'Second', { rev: 0 }))
    h.push(v4Delta('sess-1', 2, 'm1', 'p1', 'First', { rev: 0 }))
    h.push(v4Delta('sess-1', 3, 'm1', 'p1', '!', { rev: 1 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('SecondFirst!') // p2 首达在前；p1 的 delta 追加到 p1 自身（First!），不改顺序
  })

  it('F3：缺 partID（非字符串/空串）的 delta → fail-closed 整帧丢弃', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A'))
    h.push(frame('message.part.delta', { sessionID: 'sess-1', messageID: 'm1', text: '污染' })) // 无 partID
    h.push(frame('message.part.delta', { sessionID: 'sess-1', messageID: 'm1', partID: '', text: '污染' })) // 空串
    h.push(frame('message.part.delta', { sessionID: 'sess-1', messageID: 'm1', partID: 7, text: '污染' })) // 非字符串
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('A')
    expect(bundle.stream.liveDone.value).toBe(false) // 污染帧不进簿记

    // part 完成不是 generation 终态；必须等待 session_idle。
    h.push(resyncFrame('sess-1', 'session_idle'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveDone.value).toBe(true)
  })

  it('F2：多 part 续流期间 liveDone 恒 false；session_idle 才翻真，新内容再回落', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveDone.value).toBe(false)
    // 消息未结束：第二个 part 开始流式。
    h.push(v4Delta('sess-1', 2, 'm1', 'p2', 'B', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveDone.value).toBe(false)
    h.push(resyncFrame('sess-1', 'session_idle'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveDone.value).toBe(true)
    h.push(v4Delta('sess-1', 3, 'm1', 'p2', ' C', { rev: 1 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveDone.value).toBe(false)
  })

  it('F2：session_idle 置真；连续性 resync/切会话/removed 重置 liveDone', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(resyncFrame('sess-1', 'session_idle'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveDone.value).toBe(true)
    h.push(resyncFrame('sess-1', 'reconnect_no_replay'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveDone.value).toBe(false)
  })

  it('F5：初始 hidden 时 open() 零 fetch（只记意图）；visible 后建立连接', async () => {
    const visSpy = vi.spyOn(document, 'visibilityState', 'get')
    visSpy.mockReturnValue('hidden')
    bundle = setup('sess-1')
    bundle.stream.open()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(handles.length).toBe(0) // 后台挂载不长期占 subscriber

    visSpy.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(handles.length).toBe(1)
    expect(handles[0]!.request.url).toBe('/slimapi/sessions/sess-1/stream?v=4')
    visSpy.mockRestore()
  })
})

describe('useTokenStream B5b-2（v4 id: 重放消费，token 域）', () => {
  it('同 (scope,epoch)：等值（重放已见）与回退 seq 抑制——liveText 不重复追加', async () => {
    bundle = setup('sess-1')
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A'))
    h.push(v4Delta('sess-1', 2, 'm1', 'p1', 'B'))
    h.push(v4Delta('sess-1', 2, 'm1', 'p1', 'B')) // 等值 = 重放已见
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A')) // 回退
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('AB')
    // 单调推进照常。
    h.push(v4Delta('sess-1', 4, 'm1', 'p1', 'D'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('ABD')
  })

  it('重放窗口：断线重连带 Last-Event-ID=t:<sid>:<epoch>:<seq> + URL ?v=4；重叠抑制、仅缺口应用（O(缺口)）', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    expect(h1.request.url).toBe('/slimapi/sessions/sess-1/stream?v=4')
    expect('Last-Event-ID' in h1.request.headers).toBe(false)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A'))
    h1.push(v4Delta('sess-1', 2, 'm1', 'p1', 'B'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('AB')
    h1.close() // 断线（服务端关流）→ 帧已重置退避 1s
    await vi.advanceTimersByTimeAsync(1_000)
    expect(handles.length).toBe(2)
    const h2 = handles[1]!
    expect(h2.request.url).toBe('/slimapi/sessions/sess-1/stream?v=4')
    expect(h2.request.headers['Last-Event-ID']).toBe(`t:sess-1:${E1}:2`)
    // 服务端回放：重叠 seq 2 + 缺口 seq 3 → 仅缺口应用。
    h2.push(v4Delta('sess-1', 2, 'm1', 'p1', 'B'))
    h2.push(v4Delta('sess-1', 3, 'm1', 'p1', 'C'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('ABC') // B 未被二次追加
  })

  it('meta epoch 切换序号世界：token 流低 seq 不误抑制；畸形 meta 容忍', async () => {
    bundle = setup('sess-1')
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 10, 'm1', 'p1', 'X'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(metaFrame(E2))
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'Y', { epoch: E2 })) // 新世界 seq 1
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('XY')
    // 畸形 meta（非 JSON）容忍：世界不被干扰，同世界等值仍抑制。
    h.push('event: slimapi.meta\ndata: not-json\n\n')
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'Y', { epoch: E2 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('XY')
  })

  it('sid 切换：序号世界随会话重置（跨会话不迁移）——新会话低 seq 照常应用', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 8, 'm1', 'p1', '旧会话内容'))
    await vi.advanceTimersByTimeAsync(0)
    bundle.sid.value = 'sess-2' // watch → 停旧连接 + reset + 重开
    await vi.advanceTimersByTimeAsync(0)
    const h2 = handles.at(-1)!
    expect(h2.request.url).toBe('/slimapi/sessions/sess-2/stream?v=4')
    h2.push(v4Delta('sess-2', 2, 'm1', 'p1', '新')) // 同 epoch 低 seq：世界已 reset → 应用
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('新')
  })

  it('双流隔离：全局域 id（g:）抵达 token 流 fail-safe 投放（不参与 token 去重）', async () => {
    bundle = setup('sess-1')
    const h = await openFirst(bundle)
    h.push(`id: g:${E1}:1\nevent: message.part.delta\ndata: ${JSON.stringify({ sessionID: 'sess-1', messageID: 'm1', partID: 'p1', text: 'G' })}\n\n`)
    h.push(v4Delta('sess-1', 5, 'm1', 'p1', 'T'))
    // 全局域 id 不推进 token 水位：token seq 5 等值仍抑制（若有污染会误放行）。
    h.push(v4Delta('sess-1', 5, 'm1', 'p1', 'T'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('GT')
  })

  it('无 id 帧零抑制——重复无 id 帧两次都应用（fail-safe 投放语义）', async () => {
    bundle = setup('sess-1')
    const h = await openFirst(bundle)
    // 无 id 帧不参与去重：同内容 data 帧两次都到达（带 id 的重复帧抑制见首用例对照）。
    h.push(frame('message.part.delta', { sessionID: 'sess-1', messageID: 'm1', partID: 'p1', text: 'A' }))
    h.push(frame('message.part.delta', { sessionID: 'sess-1', messageID: 'm1', partID: 'p1', text: 'A' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('AA')
    expect(h.request.url).toBe('/slimapi/sessions/sess-1/stream?v=4')
  })
})

describe('useTokenStream F1（rev-sgpt B5b 终审：跨连接恢复游标不被无 id 连接清空，token 域）', () => {
  it('三连接：第二连仅无 ID meta 即 EOF → 第三连仍带 Last-Event-ID=t:sid:E:N；缺口恰应用一次', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A'))
    h1.push(v4Delta('sess-1', 2, 'm1', 'p1', 'B'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('AB')

    h1.close() // 断线（帧已重置退避 1s）→ 第二连
    await vi.advanceTimersByTimeAsync(1_000)
    expect(handles.length).toBe(2)
    const h2 = handles[1]!
    expect(h2.request.headers['Last-Event-ID']).toBe(`t:sess-1:${E1}:2`) // 游标随连接携带
    // 第二连：仅无 ID 的 meta，随后 EOF（首个 replay 帧前断开）——修复前这一连
    // 会把持久游标清空（新 parser 空 lastEventId 无条件回写）。
    h2.push(metaFrame(E1))
    h2.close()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(handles.length).toBe(3)
    const h3 = handles[2]!
    // 【F1 核心】第三连请求仍携带上一有效游标（未被第二连清空）。
    expect(h3.request.headers['Last-Event-ID']).toBe(`t:sess-1:${E1}:2`)

    // 第三连重放：重叠 seq 2 抑制（恰一次）+ 缺口 3、4 应用 → 无遗漏无重复。
    h3.push(v4Delta('sess-1', 2, 'm1', 'p1', 'B'))
    h3.push(v4Delta('sess-1', 3, 'm1', 'p1', 'C'))
    h3.push(v4Delta('sess-1', 4, 'm1', 'p1', 'D'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('ABCD')
  })
})

describe('§5.3 回滚开关（v2 方案：回退=代码改动+重部署，开关无运行时效果）', () => {
  it('断言②③改写：VITE_LEGACY_FAVORITE_FANOUT=1 被忽略 → 协商门闩直选 4 → token SSE URL ?v=4；全程零 ?v=3 请求', async () => {
    vi.stubEnv('VITE_LEGACY_FAVORITE_FANOUT', '1')
    // 路由：versions → 协商 JSON（走真实 endpoints 模块，门闩逻辑所在）；
    // 流请求 → 默认 handle 路径（记录 request url/headers）。
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init: RequestInit) => {
        if (String(url).includes('/slimapi/versions')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                current: 4,
                available: [3, 4],
                capabilities: { '4': { globalSessions: true, auxiliaryFilters: true, sseReplay: true, qpImmediateFull: true } },
                sidecarVersion: '4.0.0',
              }),
              { status: 200 },
            ),
          )
        }
        const headers = (init.headers ?? {}) as Record<string, string>
        const handle: StreamHandle = { request: { url, headers }, push: () => {}, close: () => {} }
        handles.push(handle)
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            handle.push = (wire: string) => c.enqueue(encoder.encode(wire))
            handle.close = () => c.close()
          },
        })
        return Promise.resolve(new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
      }),
    )
    const { detectApiMode } = await import('../api/endpoints')
    const mode = await detectApiMode()
    expect(mode.selectedWireVersion).toBe(4) // 开关不影响协商（运行时降级已废除）

    bundle = setup('sess-1')
    const h = await openFirst(bundle)
    expect(h.request.url).toBe('/slimapi/sessions/sess-1/stream?v=4') // ② token SSE 用 v4
    // ③ 全程无任何 ?v=3 请求（versions + 流一并断言）。
    const allUrls = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]))
    expect(allUrls.length).toBeGreaterThan(0)
    expect(allUrls.some((u) => u.includes('v=3'))).toBe(false)
  })
})

describe('useTokenStream F1 rev-2（continuity resync 清游标——终止性，token 域）', () => {
  const REASONS = ['epoch_changed', 'replay_expired', 'replay_gap', 'reconnect_no_replay'] as const

  it.each(REASONS)('reason=%s：二连 resync 后断开 → 三连无 Last-Event-ID、onResync 恰一次、新帧恰应用一次', async (reason) => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A'))
    h1.push(v4Delta('sess-1', 2, 'm1', 'p1', 'B'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('AB')

    h1.close() // 断线 → 第二连（帧已重置退避 1s）
    await vi.advanceTimersByTimeAsync(1_000)
    const h2 = handles[1]!
    expect(h2.request.headers['Last-Event-ID']).toBe(`t:sess-1:${E1}:2`)
    h2.push(resyncFrame('sess-1', reason)) // 无 ID 的 continuity resync
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.onResync).toHaveBeenCalledTimes(1) // 全量恢复恰触发一次
    expect(bundle.stream.liveText.value).toBe('') // clearLive（流缓存不可信）

    h2.close() // 首个新业务帧前断开（F1 rev-2 场景核心）
    await vi.advanceTimersByTimeAsync(1_000)
    const h3 = handles[2]!
    // 【F1 rev-2 核心】第三连不得发送旧游标 N（否则再次命中同一 resync 分支）。
    expect('Last-Event-ID' in h3.request.headers).toBe(false)
    // 服务端按全新订阅：新 epoch 世界 + 新业务帧 seq 1..2 → 恰应用一次。
    h3.push(v4Delta('sess-1', 1, 'm1', 'p1', 'X', { epoch: E2 }))
    h3.push(v4Delta('sess-1', 2, 'm1', 'p1', 'Y', { epoch: E2 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('XY')
    expect(bundle.onResync).toHaveBeenCalledTimes(1) // 不得再次触发
  })

  it('session_idle 不清游标（generation 终态而非连续性断裂）：后续重连仍增量续传', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A'))
    h1.push(v4Delta('sess-1', 2, 'm1', 'p1', 'B'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('AB')

    h1.close()
    await vi.advanceTimersByTimeAsync(1_000)
    const h2 = handles[1]!
    h2.push(resyncFrame('sess-1', 'session_idle'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.onResync).not.toHaveBeenCalled() // 不上抛恢复
    expect(bundle.stream.liveText.value).toBe('AB') // 不 clearLive（终稿由权威落地）

    h2.close()
    await vi.advanceTimersByTimeAsync(1_000)
    const h3 = handles[2]!
    // 游标保留：session_idle 后重连仍携带增量续传起点。
    expect(h3.request.headers['Last-Event-ID']).toBe(`t:sess-1:${E1}:2`)
    h3.push(v4Delta('sess-1', 3, 'm1', 'p1', 'C')) // 重放窗口续传（同 epoch seq 3）
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('ABC')
  })
})

describe('useTokenStream R3（rev-3 F1：存量连接 resync 双清——防 parser 回写复活旧游标，token 域）', () => {
  it('条件②③-分 chunk：h1 消费 ID=N 后（另一 push）resync → close → h2 无 Last-Event-ID、onResync 恰一次、新帧恰应用', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A'))
    h1.push(v4Delta('sess-1', 2, 'm1', 'p1', 'B'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('AB')

    // 另一 chunk 的无 ID resync（真实存量连接形态——parser 仍持流级 t:sid:E1:2）。
    h1.push(resyncFrame('sess-1', 'reconnect_no_replay'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.onResync).toHaveBeenCalledTimes(1) // 全量恢复恰触发一次
    expect(bundle.stream.liveText.value).toBe('') // clearLive（流缓存不可信）

    h1.close() // 存量连接断开（rev-3 场景核心：首个新业务帧前）
    await vi.advanceTimersByTimeAsync(1_000)
    const h2 = handles[1]!
    // 【R3 核心】修复前：push 返回后读循环回写复活 t:sess-1:E1:2 → 此处仍带旧游标。
    expect('Last-Event-ID' in h2.request.headers).toBe(false)
    // 全新订阅：新 epoch 世界 + 新帧恰应用一次。
    h2.push(v4Delta('sess-1', 1, 'm1', 'p1', 'X', { epoch: E2 }))
    h2.push(v4Delta('sess-1', 2, 'm1', 'p1', 'Y', { epoch: E2 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('XY')
    expect(bundle.onResync).toHaveBeenCalledTimes(1) // 不得再次触发
  })

  it('条件③-同 push：id 帧与 resync 同一 chunk（ID 在前）→ h2 仍无 Last-Event-ID', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A'))
    await vi.advanceTimersByTimeAsync(0)
    // 单一 chunk：id 帧（E1:3）在前 + resync 在后。
    h1.push(
      `id: t:sess-1:${E1}:3\nevent: message.part.delta\ndata: ${JSON.stringify({ sessionID: 'sess-1', messageID: 'm1', partID: 'p1', text: 'B' })}\n\n${resyncFrame('sess-1', 'replay_gap')}`,
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.onResync).toHaveBeenCalledTimes(1)
    h1.close()
    await vi.advanceTimersByTimeAsync(1_000)
    const h2 = handles[1]!
    expect('Last-Event-ID' in h2.request.headers).toBe(false) // 同 chunk 双清生效
  })

  it('oracle 形态(b)：session_idle 负向——不清游标（清空不得移到 session_idle 提前 return 前），重连仍增量续传', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A'))
    h1.push(v4Delta('sess-1', 2, 'm1', 'p1', 'B'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('AB')

    h1.push(resyncFrame('sess-1', 'session_idle'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.onResync).not.toHaveBeenCalled() // generation 终态，不上抛恢复
    expect(bundle.onSessionIdle).toHaveBeenCalledTimes(1)
    expect(bundle.stream.liveText.value).toBe('AB') // 不 clearLive

    h1.close()
    await vi.advanceTimersByTimeAsync(1_000)
    const h2 = handles[1]!
    expect(h2.request.headers['Last-Event-ID']).toBe(`t:sess-1:${E1}:2`) // 游标保留
    h2.push(v4Delta('sess-1', 3, 'm1', 'p1', 'C')) // 同 epoch 续传缺口
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('ABC')
  })

  it('条件④：resync 后新 ID=M（重认领 live）→ close → h2 携带 M', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A'))
    await vi.advanceTimersByTimeAsync(0)
    h1.push(resyncFrame('sess-1', 'epoch_changed'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('')
    h1.push(v4Delta('sess-1', 5, 'm1', 'p1', 'X')) // post-resync 新 ID=M=5
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('X')
    h1.close()
    await vi.advanceTimersByTimeAsync(1_000)
    const h2 = handles[1]!
    expect(h2.request.headers['Last-Event-ID']).toBe(`t:sess-1:${E1}:5`)
  })

  it('同连接双 resync 幂等：h2 仍无 Last-Event-ID', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', 'A'))
    await vi.advanceTimersByTimeAsync(0)
    h1.push(resyncFrame('sess-1', 'replay_expired'))
    h1.push(resyncFrame('sess-1', 'reconnect_no_replay'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.onResync).toHaveBeenCalledTimes(2)
    h1.close()
    await vi.advanceTimersByTimeAsync(1_000)
    const h2 = handles[1]!
    expect('Last-Event-ID' in h2.request.headers).toBe(false)
  })
})

describe('useTokenStream 4.12.0 修订六（token_memory_limit：恢复协议 v2 advisory 零动作）', () => {
  it('token_memory_limit：live/冻结/游标/freezeEpoch 全保持，连接不断，不上抛任何回调', async () => {
    bundle = setup()
    const h1 = await openFirst(bundle)
    // 建立游标与 live（带 id: 的业务帧 → parser.lastEventId 回写外层）
    h1.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式中'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('流式中')

    // v2 wire 形态：advisory resync 自身带 id:（payload seq 与 id: 同源同值）
    h1.push(v4MemoryLimit('sess-1', 2))
    await vi.advanceTimersByTimeAsync(0)

    // 零专用恢复动作：连接不断（无新 fetch）、live 原样、无冻结、epoch 不推进、
    // 零回调（onResync/onSessionIdle 均不发）；仅 noteFrame 活性统计照常。
    expect(handles.length).toBe(1)
    expect(bundle.stream.active.value).toBe(true)
    expect(bundle.stream.liveMessageID.value).toBe('m1')
    expect(bundle.stream.liveText.value).toBe('流式中')
    expect(bundle.stream.frozenLive.value).toBeNull()
    expect(bundle.stream.freezeEpoch.value).toBe(0)
    expect(bundle.stream.frames.value.at(-1)?.event).toBe('resync')
    expect(bundle.onResync).not.toHaveBeenCalled()
    expect(bundle.onSessionIdle).not.toHaveBeenCalled()

    // 游标保持（不清 lastEventId）：后续真实断线重连，新连接仍携既有
    // Last-Event-ID（advisory 帧的 id: 也计入游标）——从重放窗口续传。
    h1.close()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(handles.length).toBe(2)
    expect(handles[1]!.request.headers['Last-Event-ID']).toBe(`t:sess-1:${E1}:2`)
  })

  it('memory_limit 后同连接后续 delta 照常追加（未驱逐 part 按 seq strict> 消费）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式中'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(v4MemoryLimit('sess-1', 2))
    await vi.advanceTimersByTimeAsync(0)
    // 同连接继续：下一帧 seq=3 strict> → 照常投放追加
    h.push(v4Delta('sess-1', 3, 'm1', 'p1', '…续写'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('流式中…续写')
    expect(handles.length).toBe(1) // 全程同一连接
  })

  it('对照组：continuity resync 仍冻结 + 推进 freezeEpoch + 上抛 onResync（advisory 不侵蚀断裂路径）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(resyncFrame('sess-1', 'replay_gap'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.freezeEpoch.value).toBe(1)
    expect(bundle.stream.frozenLive.value).toEqual({ messageID: 'm1', text: '流式' })
    expect(bundle.onResync).toHaveBeenCalledTimes(1)
  })

  it('对照组：reconnect_no_replay 等通用断裂仍走 onResync（不主动断开重连）', async () => {
    bundle = setup()
    const h1 = await openFirst(bundle)
    h1.push(resyncFrame('sess-1', 'reconnect_no_replay'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.onResync).toHaveBeenCalledTimes(1)
    // 未主动重连（同一连接上等待既有重试节奏）
    expect(handles.length).toBe(1)
  })

  // 任务 α·任务 2 锁定：token 帧按 per (epoch, sessionID) 连接账本 strict>
  // 消费——切会话时 onSessionChange → replayDedup.reset()，不同 sid 的 seq 域
  // 不得互相抑制（否则 sid-A seq=100 存续下，sid-B 首帧 seq=1 被误判回退丢弃，
  // live 永不建立）。
  // 建议 α 评审项 3/4：advisory 帧 id: seq 计入 replayDedup 账本——后续业务帧
  // strict> 消费；重复/回退 seq 抑制；断连重连游标随账本推进。
  it('advisory seq 计入账本：seq=2 后 delta seq=3 消费；重复/回退 seq 抑制（建议项3/4）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', 'v4 流式'))
    await vi.advanceTimersByTimeAsync(0)
    // v2 wire 形态：advisory resync 自身带 id:（payload seq 与 id: 同源同值）→ 计入账本
    h.push(v4MemoryLimit('sess-1', 2))
    await vi.advanceTimersByTimeAsync(0)

    // strict>：advisory 之后的 delta seq=3 正常消费
    h.push(v4Delta('sess-1', 3, 'm1', 'p1', '，尾段'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('v4 流式，尾段')

    // 重复 seq=3（重发/回放）→ 抑制
    h.push(v4Delta('sess-1', 3, 'm1', 'p1', '（重复帧）'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('v4 流式，尾段')

    // 回退 seq=2（≤ 账本水位，含 advisory 占用的 2）→ 抑制
    h.push(v4Delta('sess-1', 2, 'm1', 'p1', '（回退帧）'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('v4 流式，尾段')

    // 同 id/seq 的 advisory 重发同样被账本吸收（显式断言：lastAppliedSeq 已含
    // advisory 的 seq，不因 advisory 零动作而漏账）
    h.push(v4MemoryLimit('sess-1', 2))
    h.push(v4Delta('sess-1', 2, 'm1', 'p1', '（advisory 后回退）'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('v4 流式，尾段')

    // 游标随流推进（SSE 语义：parser.lastEventId 跟随最近 id: 帧，重连携其
    // 值）；账本（replayDedup.lastAppliedSeq）只被接受的帧推进——末尾补一帧
    // 已接受 seq=4 后断连，重连游标=…:4 且该帧文本已入 liveText。
    h.push(v4Delta('sess-1', 4, 'm1', 'p1', '。'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('v4 流式，尾段。')
    h.close()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(handles.length).toBe(2)
    expect(handles[1]!.request.headers['Last-Event-ID']).toBe(`t:sess-1:${E1}:4`)
  })

  it('seq 账本会话域：sid-A 消费高位 seq → 切 sid-B → 首帧低 seq 正常投放', async () => {
    bundle = setup('sess-1')
    const h1 = await openFirst(bundle)
    h1.push(v4Delta('sess-1', 100, 'm1', 'p1', '高位'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('高位')

    // 切会话：stop → 清态 + 账本 reset → 新 sid 新连接（首连不带游标）
    bundle.sid.value = 'sess-2'
    await vi.advanceTimersByTimeAsync(0)
    expect(handles.length).toBe(2)
    expect(handles[1]!.request.url).toBe('/slimapi/sessions/sess-2/stream?v=4')
    expect('Last-Event-ID' in handles[1]!.request.headers).toBe(false)

    // 同 epoch 世界（服务端进程未重启，epoch 相同）下 sid-B 首帧 seq=1：
    // 账本已重置 → 正常投放（若实例跨会话持久且不重置，将被 seq=100 抑制）。
    handles[1]!.push(v4Delta('sess-2', 1, 'm1', 'p1', '低位首帧'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveMessageID.value).toBe('m1')
    expect(bundle.stream.liveText.value).toBe('低位首帧')
  })
})

describe('useTokenStream Q2（question-sync：断流冻结 live 快照）', () => {
  it('continuity resync → 清 live 前冻结快照（messageID+拼接文本），onResync 照常上抛', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式'))
    h.push(v4Delta('sess-1', 2, 'm1', 'p1', '中…'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(resyncFrame('sess-1', 'reconnect_no_replay'))
    await vi.advanceTimersByTimeAsync(0)
    // live 已清空，但冻结快照保留展示内容
    expect(bundle.stream.liveMessageID.value).toBeNull()
    expect(bundle.stream.liveText.value).toBe('')
    expect(bundle.stream.frozenLive.value).toEqual({ messageID: 'm1', text: '流式中…' })
    expect(bundle.onResync).toHaveBeenCalledTimes(1)
  })

  it('token_memory_limit advisory：不冻结、不清 live（零动作语义见修订六 describe）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '片段'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(v4MemoryLimit('sess-1', 2))
    await vi.advanceTimersByTimeAsync(0)
    // 修订六：advisory 零动作——无冻结快照、live 原样存续、零回调
    expect(bundle.stream.frozenLive.value).toBeNull()
    expect(bundle.stream.liveText.value).toBe('片段')
    expect(bundle.onResync).not.toHaveBeenCalled()
    expect(bundle.onSessionIdle).not.toHaveBeenCalled()
  })

  it('冻结后 delta 重建 live（异 mid 认领 / 同 mid 重新认领）→ 快照清除', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(resyncFrame('sess-1', 'replay_gap'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.frozenLive.value).not.toBeNull()
    // 异 mid 首 delta（generation 翻页）→ 空态认领 + 清冻
    h.push(v4Delta('sess-1', 2, 'm2', 'q1', '新代'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.frozenLive.value).toBeNull()
    expect(bundle.stream.liveText.value).toBe('新代')

    // 再冻结一次，验证同 mid 重新认领路径同样清冻
    h.push(v4Delta('sess-1', 3, 'm2', 'q1', '续写'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(resyncFrame('sess-1', 'reconnect_no_replay'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.frozenLive.value).toEqual({ messageID: 'm2', text: '新代续写' })
    // 恢复后同 mid 首 delta（live 已清 → 空态重新认领）→ 清冻
    h.push(v4Delta('sess-1', 4, 'm2', 'q1', '权威重放'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.frozenLive.value).toBeNull()
    expect(bundle.stream.liveText.value).toBe('权威重放')
  })

  it('message.removed 确认冻结消息 → 清冻', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(resyncFrame('sess-1', 'replay_gap'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.frozenLive.value).not.toBeNull()
    h.push(v4Removed('sess-1', 2, 'm1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.frozenLive.value).toBeNull()
  })

  it('会话切换 → 清冻（快照不跨 session）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(resyncFrame('sess-1', 'replay_gap'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.frozenLive.value).not.toBeNull()
    bundle.sid.value = 'sess-2'
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.frozenLive.value).toBeNull()
  })

  it('close（组件销毁路径）→ 清冻 + freezeEpoch 归零（复位路径有直接测试证据）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(resyncFrame('sess-1', 'replay_gap'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.frozenLive.value).not.toBeNull()
    expect(bundle.stream.freezeEpoch.value).toBe(1) // 冻结建立时已翻代
    bundle.stream.close()
    expect(bundle.stream.frozenLive.value).toBeNull()
    expect(bundle.stream.freezeEpoch.value).toBe(0) // 复位路径归零（与 session-switch 同规）
  })

  it('clearFrozenLive 按 messageID 定点清冻：异 ID no-op 返回 false', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(resyncFrame('sess-1', 'replay_gap'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.clearFrozenLive('m-other')).toBe(false)
    expect(bundle.stream.frozenLive.value).not.toBeNull()
    expect(bundle.stream.clearFrozenLive('m1')).toBe(true)
    expect(bundle.stream.frozenLive.value).toBeNull()
  })

  it('无 live 追踪时断流不产生空快照', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(resyncFrame('sess-1', 'replay_gap'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.frozenLive.value).toBeNull()
    expect(bundle.onResync).toHaveBeenCalledTimes(1)
    // 修订六 advisory：无 live 时同样零动作（无快照、零回调）
    h.push(v4MemoryLimit('sess-1', 1))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.frozenLive.value).toBeNull()
    expect(bundle.onResync).toHaveBeenCalledTimes(1)
    expect(bundle.onSessionIdle).not.toHaveBeenCalled()
  })
})

describe('useTokenStream rev-4（显式冻结回合 epoch）', () => {
  it('连续 resync（第二次 freezeLive no-op、快照身份不变）→ freezeEpoch 逐事件翻代', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    expect(bundle.stream.freezeEpoch.value).toBe(0)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(resyncFrame('sess-1', 'replay_gap'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.freezeEpoch.value).toBe(1) // F1 建立快照 → 翻代
    const snapshot = bundle.stream.frozenLive.value
    expect(snapshot).toEqual({ messageID: 'm1', text: '流式' })

    // F2：live 已被 F1 清空 → freezeLive no-op，快照对象身份不变（rev-4 BLOCK
    // 根源——身份推断漏翻代），但回合代次必须翻。
    h.push(resyncFrame('sess-1', 'reconnect_no_replay'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.freezeEpoch.value).toBe(2)
    expect(bundle.stream.frozenLive.value).toBe(snapshot) // 同一对象
    expect(bundle.onResync).toHaveBeenCalledTimes(2)
  })

  it('无 live 且无冻结快照的断流事件不推进 freezeEpoch（无可保护内容）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(resyncFrame('sess-1', 'replay_gap'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.freezeEpoch.value).toBe(0)
    h.push(v4MemoryLimit('sess-1', 1))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.freezeEpoch.value).toBe(0)
  })

  it('会话切换 → 冻结清除 + freezeEpoch 归零（回合生命周期随快照）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(resyncFrame('sess-1', 'replay_gap'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.freezeEpoch.value).toBe(1)
    bundle.sid.value = 'sess-2'
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.frozenLive.value).toBeNull()
    expect(bundle.stream.freezeEpoch.value).toBe(0)
  })
})

// β（4.12.0 修订六终态收口五步·步骤 4）：/full time.end 终态在 token 层的落地
// ——adoptFinalParts 覆盖终稿 + 标记完成 + 解除 streamOwned（restOwnedParts：
// 后续同 part 流帧丢弃，防服务端拦截遗漏的迟到帧回落 liveDone）；全 part 收口
// → liveDone=true（不 clearLive，交接由消息层 liveHandover 合成）。
describe('useTokenStream β（终态收口：adoptFinalParts / streamOwned 解除）', () => {
  it('全收口：REST 终稿覆盖 live 文本 + liveDone=true + 后续同 part 帧丢弃 + clearLive 复位', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式中'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(true)

    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p1', text: 'REST 终稿' }])).toBe(true)
    expect(bundle.stream.liveText.value).toBe('REST 终稿')
    expect(bundle.stream.liveDone.value).toBe(true)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(false)

    // 服务端已拦截驱逐 part 的后续流事件——防御：迟到同 part 帧丢弃，liveDone 不回落
    h.push(v4Delta('sess-1', 2, 'm1', 'p1', '（迟到帧）'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('REST 终稿')
    expect(bundle.stream.liveDone.value).toBe(true)

    // 新回合：clearLive 复位收口集 → 新消息照常建立流式追踪
    bundle.stream.clearLive()
    h.push(v4Delta('sess-1', 3, 'm2', 'p1', '新回合'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveMessageID.value).toBe('m2')
    expect(bundle.stream.liveDone.value).toBe(false)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(true)
  })

  it('部分收口：多 part 消息仅驱逐 part 终态 → live 保留继续流其余 part（token_memory_limit 场景）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '第一段', { rev: 0 }))
    h.push(v4Delta('sess-1', 2, 'm1', 'p2', '第二段', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('第一段第二段')

    // 仅 p1 驱逐收口（p2 仍在流）——p1 终稿覆盖，行级不交接
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p1', text: '第一段终稿' }])).toBe(true)
    expect(bundle.stream.liveText.value).toBe('第一段终稿第二段')
    expect(bundle.stream.liveDone.value).toBe(false)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(true)

    // 未驱逐 part 照常流式；已收口 part 迟到帧丢弃
    h.push(v4Delta('sess-1', 3, 'm1', 'p2', '，续写', { rev: 1 }))
    h.push(v4Delta('sess-1', 4, 'm1', 'p1', '（迟到）', { rev: 1 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('第一段终稿第二段，续写')
  })

  it('text=null 保留本地流式文本仅解除所有权；mid 失配 no-op', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '本地文本'))
    await vi.advanceTimersByTimeAsync(0)

    // 折叠/非文本 part：/full 无 text → 保留本地文本，仅解除流所有权
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p1', text: null }])).toBe(true)
    expect(bundle.stream.liveText.value).toBe('本地文本')
    expect(bundle.stream.liveDone.value).toBe(true)

    // mid 失配（消息层竞态防御）：no-op
    expect(bundle.stream.adoptFinalParts('other', [{ partID: 'p1', text: 'x' }])).toBe(false)
    expect(bundle.stream.liveMessageID.value).toBe('m1')
  })

  // β 门控 BLOCK-1：truncated（1MiB drop）只清文本、禁后续流帧——**所有权
  // 不解除**（独立 streamOwnedParts 账本，不以保留文本的 liveParts 兼任）。
  // 注：truncated 标记仅经 snapshot 族发布——v3 legacy 防御路径（不在 v4 wire），
  // 本用例为该防御路径的唯一保留锚点。
  it('BLOCK-1：唯一 part truncated → 所有权保留（hasUnfinishedStreamParts=true）→ /full 收口恢复终稿', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '超长流式'))
    await vi.advanceTimersByTimeAsync(0)
    h.push(legacySnapshot('sess-1', 'm1', 'p1', { truncated: true }))
    await vi.advanceTimersByTimeAsync(0)

    // 文本被清，但所有权在账本——仍是未完成 streamOwned
    expect(bundle.stream.liveText.value).toBe('')
    expect(bundle.stream.liveMessageID.value).toBe('m1')
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(true)

    // orphan delta 丢弃（disabled），所有权不受影响
    h.push(v4Delta('sess-1', 2, 'm1', 'p1', '（迟到）'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('')
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(true)

    // /full time.end 终态收口：终稿恢复 + 全收口
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p1', text: 'REST 终稿' }])).toBe(true)
    expect(bundle.stream.liveText.value).toBe('REST 终稿')
    expect(bundle.stream.liveDone.value).toBe(true)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(false)
  })

  // β 门控 BLOCK-2：终态采用与当前 outstanding streamOwned ID 求交集——
  // 历史/REST-only part（对账响应中同消息的旧 part）忽略，不进 live 行。
  it('BLOCK-2：adoptFinalParts 按流所有权交集过滤——未知 part 忽略、不污染 live 文本；收口后迟到 truncated 不逆转（二轮 BLOCK-B1）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式中'))
    await vi.advanceTimersByTimeAsync(0)

    // 纯未知 part（历史 pOld 带 time.end 终稿）→ 整体 no-op
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'pOld', text: '历史段终稿' }])).toBe(false)
    expect(bundle.stream.liveText.value).toBe('流式中')
    expect(bundle.stream.liveDone.value).toBe(false)

    // 混合：pOld 忽略 + p1（streamOwned）收口——无追加污染
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'pOld', text: '历史段终稿' }, { partID: 'p1', text: '终稿' }])).toBe(true)
    expect(bundle.stream.liveText.value).toBe('终稿')
    expect(bundle.stream.liveDone.value).toBe(true)

    // 二轮 BLOCK-B1（HEAD 基线回归恢复，合法 wire 移植）：REST-owned 收口后
    // 迟到 truncated snapshot 整帧丢弃——不删 REST 终稿、不置截断态、不重建
    // 所有权、不回落 liveDone（收口不可被流帧逆转；truncated 标记仅经
    // snapshot 族发布 → legacySnapshot 防御路径）。
    h.push(legacySnapshot('sess-1', 'm1', 'p1', { truncated: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('终稿')
    expect(bundle.stream.liveDone.value).toBe(true)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(false)
    expect(bundle.stream.liveTruncated.value).toBe(false) // 截断态未置
  })

  // β 二轮 BLOCK-B2：新 streamOwned part 登记（空文本 delta / 首帧 truncated）
  // 统一令 liveDone 回落 false——未完成集合增长时不得停留终态（否则 ChatView
  // 收口检查被 liveDone=true 短路，可能提前 handover）。
  it('二轮 BLOCK-B2：全收口后新增空文本 delta / 首帧 truncated part → liveDone=false 且 outstanding=true', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '第一段'))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p1', text: '第一段终稿' }])).toBe(true)
    expect(bundle.stream.liveDone.value).toBe(true)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(false)

    // 空文本 delta 开新 part → 登记 + liveDone 回落
    h.push(v4Delta('sess-1', 2, 'm1', 'p2', ''))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveDone.value).toBe(false)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(true)
    expect(bundle.stream.liveText.value).toBe('第一段终稿') // p2 空文本不追加

    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p2', text: '第二段终稿' }])).toBe(true)
    expect(bundle.stream.liveDone.value).toBe(true)

    // 再开新 part → 同样登记 + 回落；text=null 收口回到全收口终态
    h.push(v4Delta('sess-1', 3, 'm1', 'p3', ''))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveDone.value).toBe(false)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(true)
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p3', text: null }])).toBe(true)
    expect(bundle.stream.liveDone.value).toBe(true)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(false)

    // 首帧即 truncated 的新 part（HEAD 基线回归恢复，合法 wire 移植；truncated
    // 标记仅经 snapshot 族发布 → legacySnapshot 防御路径）：1MiB drop 前置收口
    // 防御——同样登记 streamOwned + liveDone 回落 + outstanding 恢复。
    h.push(legacySnapshot('sess-1', 'm1', 'p4', { truncated: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveDone.value).toBe(false)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(true)
    expect(bundle.stream.liveText.value).toBe('第一段终稿第二段终稿') // p4 无文本不置空

    // 补齐收口 p4 → 回到全收口终态
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p4', text: null }])).toBe(true)
    expect(bundle.stream.liveDone.value).toBe(true)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(false)
  })
})

/* =========================================================================
 * legacy v3 snapshot path (defensive, not on v4 wire)
 * ——v4 wire 结构性不发布 snapshot 族（fanout _deliver_v3_only），以下仅
 * 锚定防御路径语义；v4 行为全部由上方 delta 用例覆盖。
 * ======================================================================= */

describe('useTokenStream legacy v3 snapshot path（defensive，不在 v4 wire 发布）', () => {
  it('snapshot 认领 live、重置 part 文本、异 mid 切换整体重置；迟到旧 mid delta 忽略', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(legacySnapshot('sess-1', 'm1', 'p1', { text: 'A' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveMessageID.value).toBe('m1')
    // delta 追加当前追踪消息
    h.push(frame('message.part.delta', { sessionID: 'sess-1', messageID: 'm1', partID: 'p1', text: '+B' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('A+B')
    // 有 text 的 snapshot = 完整快照：重置该 part
    h.push(legacySnapshot('sess-1', 'm1', 'p1', { text: '重置' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('重置')
    // 异 mid snapshot → v3 翻页切换追踪并重置；旧消息迟到 delta 忽略
    h.push(legacySnapshot('sess-1', 'm2', 'p1', { text: '新消息' }))
    h.push(frame('message.part.delta', { sessionID: 'sess-1', messageID: 'm1', partID: 'p1', text: '旧消息迟到' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveMessageID.value).toBe('m2')
    expect(bundle.stream.liveText.value).toBe('新消息')
  })

  it('N1：truncated 清空并禁用该 part；done 真假同规，不影响其它 part', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(legacySnapshot('sess-1', 'm1', 'p1', { text: '文本' }))
    await vi.advanceTimersByTimeAsync(0)
    h.push(legacySnapshot('sess-1', 'm1', 'p1', { done: false, truncated: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('')
    expect(bundle.stream.liveTruncated.value).toBe(true)
    expect(bundle.stream.liveDone.value).toBe(false)

    h.push(frame('message.part.delta', { sessionID: 'sess-1', messageID: 'm1', partID: 'p1', text: '迟到增量' }))
    h.push(legacySnapshot('sess-1', 'm1', 'p1', { done: true, text: '迟到终稿' }))
    h.push(legacySnapshot('sess-1', 'm1', 'p2', { text: '其它 part' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('其它 part')
    expect(bundle.stream.liveDone.value).toBe(false)

    // done:true 形式同样是截断标记；已 disabled 的 p1 继续丢弃。
    h.push(legacySnapshot('sess-1', 'm1', 'p2', { done: true, truncated: true }))
    h.push(frame('message.part.delta', { sessionID: 'sess-1', messageID: 'm1', partID: 'p2', text: 'p2 迟到' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveText.value).toBe('')
    expect(bundle.stream.liveTruncated.value).toBe(true)
    expect(bundle.stream.active.value).toBe(true)
  })
})

/* =========================================================================
 * CQ-003：unfinishedStreamParts 响应式镜像 + 重复 final 去重
 * （session_idle 后未收口 streamOwned part 的 handover 门数据面）
 * ======================================================================= */
describe('useTokenStream CQ-003（响应式 ownership 镜像 + 重复 final 去重）', () => {
  it('登记即 true → 部分收口仍 true → 全收口 false → 迟到新 part 重新 true → clearLive false（响应式翻转）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '甲', { rev: 0 }))
    h.push(v4Delta('sess-1', 2, 'm1', 'p2', '乙', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    // 先读一次建立 computed 缓存——后续 Set 变异必须经版本 ref 失效缓存，
    // 否则镜像滞留旧值（反 tautology：无版本 ref 时此处之后永远读到 true）。
    expect(bundle.stream.unfinishedStreamParts.value).toBe(true)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(true)

    // 部分收口（仅 p1）：镜像保持 true
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p1', text: '甲终' }])).toBe(true)
    expect(bundle.stream.unfinishedStreamParts.value).toBe(true)

    // 全收口（p2 text=null 仅解除所有权）：Set 变异在 computed 缓存之外 →
    // 响应式镜像必须翻转到 false
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p2', text: null }])).toBe(true)
    expect(bundle.stream.unfinishedStreamParts.value).toBe(false)
    expect(bundle.stream.liveDone.value).toBe(true)

    // 迟到新 part 重新登记 → 镜像回 true，liveDone 同步回落
    h.push(v4Delta('sess-1', 3, 'm1', 'p3', '丙', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.unfinishedStreamParts.value).toBe(true)
    expect(bundle.stream.liveDone.value).toBe(false)

    // clearLive：账本清空 → false
    bundle.stream.clearLive()
    expect(bundle.stream.unfinishedStreamParts.value).toBe(false)
    expect(bundle.stream.hasUnfinishedStreamParts()).toBe(false)
  })

  it('重复 final（已收口 part 再次上报）adopted=false：不覆盖文本、不扰动 liveDone、不虚增进展', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '流式', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p1', text: '终稿一' }])).toBe(true)
    expect(bundle.stream.liveDone.value).toBe(true)

    // 同 part 重复终态（第二份 /full 迟到/重放）：adopted=false——文本不被
    // 迟到版本覆盖，也不触发调用侧 re-gate
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p1', text: '终稿二（迟到）' }])).toBe(false)
    expect(bundle.stream.liveText.value).toBe('终稿一')
    expect(bundle.stream.liveDone.value).toBe(true)
    expect(bundle.stream.unfinishedStreamParts.value).toBe(false)

    // 混合批次：已收口 p1（重复，不计）+ 新 part p2（计进展）→ adopted=true
    h.push(v4Delta('sess-1', 2, 'm1', 'p2', '新流', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(
      bundle.stream.adoptFinalParts('m1', [
        { partID: 'p1', text: '终稿二（迟到）' },
        { partID: 'p2', text: '新流终稿' },
      ]),
    ).toBe(true)
    expect(bundle.stream.liveText.value).toBe('终稿一新流终稿')
    expect(bundle.stream.unfinishedStreamParts.value).toBe(false)
  })

  it('resetForNewMessage（mid 换代）清空旧账本：旧 part 所有权不滞留', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '旧回合', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.unfinishedStreamParts.value).toBe(true)

    // snapshot 认领路径的 mid 换代（v4 delta 路径结构性禁止换代）触发
    // resetForNewMessage → 旧 m1-p1 所有权清空
    h.push(legacySnapshot('sess-1', 'm2', 'p1', { text: '新回合' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(bundle.stream.liveMessageID.value).toBe('m2')
    expect(bundle.stream.adoptFinalParts('m2', [{ partID: 'p1', text: '新终稿' }])).toBe(true)
    // 旧账本若滞留（m1-p1 未解除），此处应仍为 true
    expect(bundle.stream.unfinishedStreamParts.value).toBe(false)
    // 旧 mid 的 final 上报 → mid 失配 no-op
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p1', text: 'x' }])).toBe(false)
  })
})

/* =========================================================================
 * CQ-003-A2（P1）：/full 缓存候选完整性判定 finalsCompleteOutstanding——
 * 仅「本组 finals 单独完成全部 outstanding 收口」才可成为 handover 持久化
 * 候选；部分响应/无 final 永不为真。必须在 adoptFinalParts 之前调用。
 * ======================================================================= */
describe('useTokenStream CQ-003-A2（finalsCompleteOutstanding 缓存候选完整性）', () => {
  it('outstanding {p1,p2}：仅 p1 → false；p1+p2 → true；空 finals → false', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '甲', { rev: 0 }))
    h.push(v4Delta('sess-1', 2, 'm1', 'p2', '乙', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    // 部分 /full（缺 p2 的 final）：不得入缓存
    expect(bundle.stream.finalsCompleteOutstanding([{ partID: 'p1', text: '甲终' }])).toBe(false)
    expect(bundle.stream.finalsCompleteOutstanding([])).toBe(false)
    // 完整 terminal /full（覆盖全部 outstanding）：可入缓存
    expect(
      bundle.stream.finalsCompleteOutstanding([
        { partID: 'p1', text: '甲终' },
        { partID: 'p2', text: '乙终' },
      ]),
    ).toBe(true)
    // 未知 partID 的 extra final 不影响判定（以 outstanding 为准）
    expect(
      bundle.stream.finalsCompleteOutstanding([
        { partID: 'p1', text: '甲终' },
        { partID: 'p9', text: '无关' },
      ]),
    ).toBe(false)
  })

  it('authority items 先收掉 p1 后：仅含 p2 的响应对剩余 outstanding 为 true（当前响应单独完成剩余收口）', async () => {
    bundle = setup()
    const h = await openFirst(bundle)
    h.push(v4Delta('sess-1', 1, 'm1', 'p1', '甲', { rev: 0 }))
    h.push(v4Delta('sess-1', 2, 'm1', 'p2', '乙', { rev: 0 }))
    await vi.advanceTimersByTimeAsync(0)
    // 混合来源前置：items 收掉 p1
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p1', text: '甲权威终' }])).toBe(true)
    // 此时新 /full 仅携带 p2 final：对「当前 outstanding」是完整完成 → true
    expect(bundle.stream.finalsCompleteOutstanding([{ partID: 'p2', text: '乙终' }])).toBe(true)
    // 全收口后（outstanding 空）：任意/空 finals 均 true（vacuous——不再有缺口）
    expect(bundle.stream.adoptFinalParts('m1', [{ partID: 'p2', text: '乙终' }])).toBe(true)
    expect(bundle.stream.finalsCompleteOutstanding([])).toBe(true)
    // 文档化契约：adopt 后调用恒真（outstanding 已空）→ 调用方必须在 adopt 前判定
    expect(bundle.stream.finalsCompleteOutstanding([{ partID: 'p3', text: '迟到' }])).toBe(true)
  })
})
