/**
 * Strict, dependency-free WHATWG event-stream parser for the v4 SSE wire.
 *
 * The parser owns framing only. In particular it deliberately has no
 * last-event cursor API: cursor persistence belongs exclusively to replay.ts.
 */

export type ReplayEventId =
  | { scope: 'global'; epoch: string; seq: number }
  | { scope: 'token'; sessionID: string; epoch: string; seq: number }

export interface SseEvent {
  event: string
  data: string
  id?: string
}

export type SseProtocolErrorCode =
  | 'invalid_utf8'
  | 'invalid_event_id'
  | 'invalid_meta'
  | 'invalid_frame'
  | 'id_without_data'
  | 'parser_closed'

export class SseProtocolError extends Error {
  readonly code: SseProtocolErrorCode

  constructor(code: SseProtocolErrorCode, message: string) {
    super(message)
    this.name = 'SseProtocolError'
    this.code = code
  }
}

export interface SseParser {
  push(chunk: Uint8Array): void
  finish(): void
}

const EPOCH_RE = /^[0-9a-f]{16}$/
const SEQ_RE = /^(?:0|[1-9][0-9]*)$/

/** Strict §7.1 parser shared with replay.ts. Invalid server IDs never fail open. */
export function parseReplayEventId(value: string): ReplayEventId {
  const parts = value.split(':')
  if (parts[0] === 'g' && parts.length === 3) {
    const epoch = parts[1]
    const seqText = parts[2]
    if (epoch !== undefined && seqText !== undefined && EPOCH_RE.test(epoch) && SEQ_RE.test(seqText)) {
      const seq = Number(seqText)
      if (Number.isSafeInteger(seq)) return { scope: 'global', epoch, seq }
    }
  } else if (parts[0] === 't' && parts.length >= 4) {
    const epoch = parts.at(-2)
    const seqText = parts.at(-1)
    const sessionID = parts.slice(1, -2).join(':')
    if (
      sessionID !== '' &&
      epoch !== undefined &&
      seqText !== undefined &&
      EPOCH_RE.test(epoch) &&
      SEQ_RE.test(seqText)
    ) {
      const seq = Number(seqText)
      if (Number.isSafeInteger(seq)) return { scope: 'token', sessionID, epoch, seq }
    }
  }
  throw new SseProtocolError('invalid_event_id', `invalid v4 SSE id: ${JSON.stringify(value)}`)
}

export function createSseParser(onEvent: (event: SseEvent) => void): SseParser {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = ''
  let firstText = true
  let closed = false

  let eventName = ''
  let dataLines: string[] = []
  let eventId: string | undefined

  function resetFrame(): void {
    eventName = ''
    dataLines = []
    eventId = undefined
  }

  function dispatch(): void {
    if (dataLines.length === 0) {
      if (eventId !== undefined) {
        throw new SseProtocolError('id_without_data', 'v4 SSE id appeared on a frame without data')
      }
      resetFrame()
      return
    }
    const event: SseEvent = { event: eventName || 'message', data: dataLines.join('\n') }
    if (eventId !== undefined) event.id = eventId
    resetFrame()
    onEvent(event)
  }

  function processLine(line: string): void {
    if (line === '') {
      dispatch()
      return
    }
    if (line.startsWith(':')) return

    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)

    switch (field) {
      case 'event':
        eventName = value
        break
      case 'data':
        dataLines.push(value)
        break
      case 'id':
        parseReplayEventId(value)
        eventId = value
        break
      default:
        // WHATWG: comments and unknown fields (including retry) are ignored.
        break
    }
  }

  function consumeLines(eof: boolean): void {
    let start = 0
    for (let index = 0; index < buffer.length; index += 1) {
      const char = buffer.charCodeAt(index)
      if (char !== 10 && char !== 13) continue
      if (char === 13 && index === buffer.length - 1 && !eof) break
      processLine(buffer.slice(start, index))
      if (char === 13 && buffer.charCodeAt(index + 1) === 10) index += 1
      start = index + 1
    }
    if (start > 0) buffer = buffer.slice(start)
    if (eof && buffer !== '') {
      processLine(buffer)
      buffer = ''
    }
  }

  function decode(chunk?: Uint8Array): string {
    try {
      return chunk === undefined ? decoder.decode() : decoder.decode(chunk, { stream: true })
    } catch {
      throw new SseProtocolError('invalid_utf8', 'SSE stream contains invalid UTF-8')
    }
  }

  return {
    push(chunk: Uint8Array): void {
      if (closed) throw new SseProtocolError('parser_closed', 'cannot push after finish()')
      let text = decode(chunk)
      if (firstText) {
        firstText = false
        if (text.startsWith('\uFEFF')) text = text.slice(1)
      }
      buffer += text
      consumeLines(false)
    },

    finish(): void {
      if (closed) return
      closed = true
      buffer += decode()
      consumeLines(true)
      // WHATWG discards an event that is not terminated by a blank line.
      resetFrame()
      buffer = ''
    },
  }
}
