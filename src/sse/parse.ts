/**
 * Streaming SSE (`text/event-stream`) parser.
 *
 * Spec: docs/archive/mvp-plan.md §5 / R2 + WHATWG SSE.
 *  - streaming `TextDecoder` (`decode(chunk, { stream: true })` — the `stream`
 *    flag lives on `decode()`, NOT the constructor) so UTF-8 multi-byte chars
 *    split across chunk boundaries are reassembled;
 *  - cross-chunk line buffering: lines AND the `\n\n` frame separator may be
 *    split anywhere between chunks;
 *  - line boundaries: LF / CRLF / lone CR (WHATWG), including a CR at the very
 *    end of a chunk which may turn out to be the first half of a CRLF;
 *  - per-line parsing: `event:` sets the frame event name; `data:` appends a
 *    data line (multi-line data joined with `\n`); `id:` records lastEventId;
 *    `:`-prefixed comment lines are ignored; a blank line is the frame
 *    boundary and dispatches the accumulated frame (frames with no data lines
 *    are NOT dispatched — pure comment/heartbeat blocks stay silent);
 *  - exactly ONE space after the field colon is stripped (`data: foo` and
 *    `data:foo` both yield `foo`).
 *
 * Pure module: no DOM dependency (unit-testable under node).
 */

export interface SseFrame {
  /** Event name; defaults to `'message'` (WHATWG) when the frame has no `event:` line. */
  event: string
  /** Data lines joined with `\n`. */
  data: string
  /** `id:` seen within THIS frame, if any (the stream-level lastEventId persists separately). */
  id?: string
}

export interface SseParser {
  /** Feed one byte chunk. Must not be called after `flush()`. */
  push(chunk: Uint8Array): void
  /**
   * Signal end-of-stream: flushes the decoder ONCE (a trailing incomplete
   * UTF-8 sequence becomes U+FFFD) and processes complete lines one final
   * time. WHATWG: an event not terminated by a blank line at EOF is
   * DISCARDED — a truncated final frame (e.g. cut-off JSON data) must never
   * be dispatched as a business frame. Side effects of already-processed
   * lines (e.g. `id:` → lastEventId) are kept.
   */
  flush(): void
  /** Latest `id:` value seen on the stream (persists across frames; for Last-Event-ID reconnect). */
  readonly lastEventId: string
  /**
   * R3（B5b rev-3 F1 oracle 终裁）：只清流级 lastEventId，不触碰正在累积的
   * 帧级状态（frameId/dataBuf/eventName）。用途：消费侧在 continuity resync
   * 帧回调内清除外层跨连接游标时，读循环会在 push() 返回后把本 parser 的
   * 流级游标回写外层——若只清外层，旧游标会被同一次 push 的回写复活
   * （rev-3 F1：真实存量连接上的 reconnect_no_replay 仍携旧游标重连）。
   * 因此回调内须双清（外层 + parser 流级）；后续帧的新 `id:` 行照常把
   * 流级游标推到新值，不受影响。
   */
  clearLastEventId(): void
}

const LF = 10
const CR = 13
const COLON = 58
const SPACE = 32

export function createSseParser(onFrame: (frame: SseFrame) => void): SseParser {
  const decoder = new TextDecoder('utf-8')

  let buffer = '' // decoded chars awaiting a line boundary
  let sawBom = false

  // Accumulation for the frame currently being built.
  let eventName = ''
  let dataBuf = ''
  let hasData = false
  let frameId: string | undefined

  let lastEventId = ''

  function processLine(line: string): void {
    if (line === '') {
      dispatch()
      return
    }
    if (line.charCodeAt(0) === COLON) return // comment line — ignored
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    // Strip exactly ONE leading space after the colon.
    if (value.charCodeAt(0) === SPACE) value = value.slice(1)
    if (field === 'event') {
      eventName = value
    } else if (field === 'data') {
      dataBuf += value
      dataBuf += '\n'
      hasData = true
    } else if (field === 'id') {
      // WHATWG: an id containing U+0000 is ignored entirely.
      if (value.indexOf('\u0000') === -1) {
        lastEventId = value
        frameId = value
      }
    }
    // Unknown fields are ignored per spec. NOTE: `retry:` (WHATWG
    // reconnect-interval negotiation) is DELIBERATELY not implemented — M0
    // subset. Reconnection cadence is owned solely by connect.ts's fixed
    // exponential backoff (1s → 30s cap); this parser stays a pure framing
    // layer with no timing policy.
  }

  function dispatch(): void {
    if (!hasData) {
      // No data lines accumulated (pure comments / lone event+blank) — no frame.
      eventName = ''
      frameId = undefined
      return
    }
    const frame: SseFrame = { event: eventName || 'message', data: dataBuf.slice(0, -1) }
    if (frameId !== undefined) frame.id = frameId
    onFrame(frame)
    eventName = ''
    dataBuf = ''
    hasData = false
    frameId = undefined
  }

  /**
   * Consume complete lines from `buffer`. When `eof` is false, a CR as the
   * LAST character of the buffer is left pending — it may be the first half of
   * a CRLF split across chunks. When `eof` is true, a trailing CR terminates
   * its line and any leftover unterminated tail is processed as a final line.
   */
  function consumeLines(eof: boolean): void {
    let start = 0
    while (start < buffer.length) {
      let breakIdx = -1
      for (let i = start; i < buffer.length; i++) {
        const c = buffer.charCodeAt(i)
        if (c === LF || c === CR) {
          breakIdx = i
          break
        }
      }
      if (breakIdx === -1) break
      if (buffer.charCodeAt(breakIdx) === CR) {
        if (breakIdx === buffer.length - 1 && !eof) break // maybe CRLF — wait for more input
        processLine(buffer.slice(start, breakIdx))
        start = breakIdx + (buffer.charCodeAt(breakIdx + 1) === LF ? 2 : 1)
      } else {
        processLine(buffer.slice(start, breakIdx))
        start = breakIdx + 1
      }
    }
    if (start > 0) buffer = buffer.slice(start)
    if (eof && buffer.length > 0) {
      // Final line without a terminator.
      processLine(buffer)
      buffer = ''
    }
  }

  const parser: SseParser = {
    push(chunk: Uint8Array): void {
      let text = decoder.decode(chunk, { stream: true })
      if (!sawBom) {
        sawBom = true
        // BOM stripping is INTENTIONALLY double-layered (belt and braces):
        //  - the default TextDecoder (ignoreBOM=false) already strips one
        //    leading U+FEFF at the very start of the stream (the normal path);
        //  - this manual strip is a fallback for decoder-config changes or
        //    unusual shapes, keeping the WHATWG "strip one leading U+FEFF
        //    before the first field" guarantee parser-owned. Only the FIRST
        //    character of the stream is eligible — a U+FEFF appearing
        //    mid-stream is a regular character and is NOT stripped.
        if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
      }
      buffer += text
      consumeLines(false)
    },

    flush(): void {
      // Flush the decoder ONCE here (never per-chunk): emits any pending
      // partial sequence (incomplete → U+FFFD) and resets internal state.
      buffer += decoder.decode()
      // eof=true makes a trailing CR terminate its line and processes an
      // unterminated final line (keeping side effects like `id:`), but NO
      // synthetic blank line is emitted: WHATWG discards an event that
      // reached EOF without a blank-line terminator — truncated data must
      // not surface as a frame. Drop the pending accumulation.
      consumeLines(true)
      eventName = ''
      dataBuf = ''
      hasData = false
      frameId = undefined
      buffer = ''
    },

    get lastEventId(): string {
      return lastEventId
    },

    clearLastEventId(): void {
      // 只清流级游标；当前帧累积（frameId/dataBuf/eventName）原样——同 chunk
      // 内 resync 之后的 id: 行仍可正常设立新游标（oracle 陷阱 2）。
      lastEventId = ''
    },
  }

  return parser
}
