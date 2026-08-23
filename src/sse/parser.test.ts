import { describe, expect, it, vi } from 'vitest'
import { createSseParser, parseReplayEventId, SseProtocolError, type SseEvent } from './parser'

const encoder = new TextEncoder()

function parseChunks(...chunks: Uint8Array[]): SseEvent[] {
  const events: SseEvent[] = []
  const parser = createSseParser((event) => events.push(event))
  for (const chunk of chunks) parser.push(chunk)
  parser.finish()
  return events
}

describe('createSseParser', () => {
  it('is safe across UTF-8 byte boundaries', () => {
    const bytes = encoder.encode('event: note\ndata: 你🙂\n\n')
    const split = bytes.indexOf(0xe4) + 1
    expect(parseChunks(bytes.slice(0, split), bytes.slice(split))).toEqual([
      { event: 'note', data: '你🙂' },
    ])
  })

  it('joins multiline data and accepts mixed CRLF/LF delimiters', () => {
    const events = parseChunks(
      encoder.encode('event: session.digest\r\ndata: {"a":1,\r'),
      encoder.encode('\ndata: "b":2}\n\r\n'),
    )
    expect(events).toEqual([{ event: 'session.digest', data: '{"a":1,\n"b":2}' }])
  })

  it('ignores comment heartbeats and unknown WHATWG fields', () => {
    expect(parseChunks(encoder.encode(': keepalive\nretry: 1000\ndata: ok\n\n'))).toEqual([
      { event: 'message', data: 'ok' },
    ])
  })

  it('discards an unterminated final event', () => {
    expect(parseChunks(encoder.encode('data: incomplete'))).toEqual([])
  })

  it('rejects malformed ids instead of failing open', () => {
    const parser = createSseParser(vi.fn())
    expect(() => parser.push(encoder.encode('id: malformed\n'))).toThrowError(SseProtocolError)
    expect(() => parseReplayEventId('g:ABCDEF0123456789:1')).toThrow('invalid v4 SSE id')
    expect(() => parseReplayEventId('t::0123456789abcdef:1')).toThrow('invalid v4 SSE id')
  })

  it('parses strict global and token ids', () => {
    expect(parseReplayEventId('g:0123456789abcdef:42')).toEqual({
      scope: 'global', epoch: '0123456789abcdef', seq: 42,
    })
    expect(parseReplayEventId('t:ses:with:colon:0123456789abcdef:7')).toEqual({
      scope: 'token', sessionID: 'ses:with:colon', epoch: '0123456789abcdef', seq: 7,
    })
  })
})
