import { describe, expect, it } from 'vitest'
import { createSseParser, type SseFrame, type SseParser } from './parse'

const enc = new TextEncoder()
const bytes = (s: string): Uint8Array => enc.encode(s)

function collect(): { frames: SseFrame[]; parser: SseParser } {
  const frames: SseFrame[] = []
  const parser = createSseParser((f) => {
    frames.push(f)
  })
  return { frames, parser }
}

describe('sse parser', () => {
  it('dispatches a single frame from a single chunk', () => {
    const { frames, parser } = collect()
    parser.push(bytes('event: session.digest\ndata: {"a":1}\n\n'))
    expect(frames).toEqual([{ event: 'session.digest', data: '{"a":1}' }])
  })

  it('dispatches multiple frames from a single chunk', () => {
    const { frames, parser } = collect()
    parser.push(bytes('event: a\ndata: 1\n\nevent: b\ndata: 2\n\n'))
    expect(frames).toEqual([
      { event: 'a', data: '1' },
      { event: 'b', data: '2' },
    ])
  })

  it('reassembles a UTF-8 emoji split mid-byte across chunks', () => {
    // 'data: hi 😀\n\n' — 😀 is U+1F600 (F0 9F 98 80, 4 bytes); cut after 2 of them.
    const raw = bytes('data: hi 😀\n\n')
    const cut = bytes('data: hi ').length + 2
    expect(cut).toBe(11)
    const { frames, parser } = collect()
    parser.push(raw.slice(0, cut))
    parser.push(raw.slice(cut))
    expect(frames).toEqual([{ event: 'message', data: 'hi 😀' }])
  })

  it('reassembles UTF-8 Chinese text split mid-byte across chunks', () => {
    // '你' is U+4F60 (E4 BD A0, 3 bytes); cut after its first byte.
    const raw = bytes('data: 你好吗\n\n')
    const cut = bytes('data: ').length + 1
    const { frames, parser } = collect()
    parser.push(raw.slice(0, cut))
    parser.push(raw.slice(cut))
    expect(frames).toEqual([{ event: 'message', data: '你好吗' }])
  })

  it('splits frames correctly when the \\n\\n separator is split across chunks', () => {
    const { frames, parser } = collect()
    parser.push(bytes('data: first\n'))
    parser.push(bytes('\ndata: second\n\n'))
    expect(frames).toEqual([
      { event: 'message', data: 'first' },
      { event: 'message', data: 'second' },
    ])
  })

  it('handles CRLF line endings', () => {
    const { frames, parser } = collect()
    parser.push(bytes('event: x\r\ndata: y\r\n\r\n'))
    expect(frames).toEqual([{ event: 'x', data: 'y' }])
  })

  it('handles a CRLF split across the chunk boundary (CR then LF)', () => {
    // If the trailing CR were treated as a terminator immediately, the leading
    // LF of chunk 2 would become a spurious blank line and dispatch an early
    // frame — detectable via frame count / event names.
    const { frames, parser } = collect()
    parser.push(bytes('event: e1\r'))
    parser.push(bytes('\ndata: a\r\n\r\nevent: e2\r\ndata: b\r\n\r\n'))
    expect(frames).toEqual([
      { event: 'e1', data: 'a' },
      { event: 'e2', data: 'b' },
    ])
  })

  it('joins multi-line data fields with \\n', () => {
    const { frames, parser } = collect()
    parser.push(bytes('data: line1\ndata: line2\ndata:line3\n\n'))
    expect(frames).toEqual([{ event: 'message', data: 'line1\nline2\nline3' }])
  })

  it('handles lone CR line endings', () => {
    // A CR as the very last character of the current input is held pending
    // (WHATWG: it might be the first half of a CRLF). The first frame —
    // terminated by the lone-CR blank line — dispatches during push(); the
    // second frame never gets its blank-line terminator, so flush() DISCARDS
    // it per WHATWG EOF rules.
    const { frames, parser } = collect()
    parser.push(bytes('event: cr\rdata: v\r\revent: cr2\rdata: w\r'))
    expect(frames).toEqual([{ event: 'cr', data: 'v' }])
    parser.flush()
    expect(frames).toEqual([{ event: 'cr', data: 'v' }])
  })

  it('ignores comment lines and emits no empty frames', () => {
    const { frames, parser } = collect()
    parser.push(bytes(': ping\n\n: keep-alive\n\n'))
    parser.push(bytes(': mid-frame comment\ndata: x\n\n'))
    expect(frames).toEqual([{ event: 'message', data: 'x' }])
  })

  it('parses event and id fields, stripping exactly one space after the colon', () => {
    const { frames, parser } = collect()
    parser.push(bytes('event:spaced\ndata:  keep-second-space\nid: 7\n\n'))
    expect(frames).toEqual([
      { event: 'spaced', data: ' keep-second-space', id: '7' },
    ])
  })

  it('accumulates lastEventId across frames; frames without an id line carry none', () => {
    const { frames, parser } = collect()
    parser.push(bytes('id: 1\ndata: a\n\n'))
    parser.push(bytes('id: 2\ndata: b\n\n'))
    parser.push(bytes('data: c\n\n'))
    expect(frames.map((f) => f.id)).toEqual(['1', '2', undefined])
    expect('id' in frames[2]).toBe(false)
    expect(parser.lastEventId).toBe('2')
  })

  it('flush() discards a final frame not terminated by a blank line (WHATWG: EOF discards incomplete events)', () => {
    // Prevents surfacing truncated data (e.g. cut-off JSON) as a business
    // frame. The sidecar terminates every frame with `\n\n`, so a legal
    // stream never has an EOF-pending frame.
    const { frames, parser } = collect()
    parser.push(bytes('event: tail\ndata: no-newline'))
    expect(frames).toEqual([])
    parser.flush()
    expect(frames).toEqual([])
  })

  it('dispatches only the complete frame when EOF follows an incomplete one', () => {
    const { frames, parser } = collect()
    parser.push(bytes('data: full\n\nevent: cut\ndata: {"trunc'))
    parser.flush()
    expect(frames).toEqual([{ event: 'message', data: 'full' }])
  })

  it('drops orphan bytes of a multi-byte UTF-8 char truncated at EOF (decoder flush → U+FFFD, frame discarded)', () => {
    // 'data: 😀' — emoji is F0 9F 98 80 (4 bytes); cut before the last 2
    // bytes. flush() finishes the decoder (→ U+FFFD), but the frame never
    // got its blank-line terminator, so nothing is dispatched.
    const raw = bytes('data: \u{1F600}')
    const { frames, parser } = collect()
    parser.push(raw.slice(0, raw.length - 2))
    parser.flush()
    expect(frames).toEqual([])
  })

  it('keeps lastEventId for an id line processed before EOF discards the frame', () => {
    const { frames, parser } = collect()
    parser.push(bytes('id: eof-1\ndata: partial'))
    parser.flush()
    expect(frames).toEqual([])
    expect(parser.lastEventId).toBe('eof-1')
  })

  it('defaults the event name to message; a colonless data line is an empty value', () => {
    const { frames, parser } = collect()
    parser.push(bytes('data\n\n'))
    expect(frames).toEqual([{ event: 'message', data: '' }])
  })

  it('strips a leading UTF-8 BOM before the first field', () => {
    const { frames, parser } = collect()
    parser.push(bytes('\uFEFFdata: bom\n\n'))
    expect(frames).toEqual([{ event: 'message', data: 'bom' }])
  })

  it('strips a BOM split into its own chunk and still parses the following frame', () => {
    // BOM bytes (EF BB BF) as the entire first push — exercises the byte-level
    // BOM handling before any field text arrives.
    const { frames, parser } = collect()
    parser.push(new Uint8Array([0xef, 0xbb, 0xbf]))
    parser.push(bytes('event: a\ndata: 1\n\n'))
    expect(frames).toEqual([{ event: 'a', data: '1' }])
  })

  it('does not let a mid-stream U+FEFF line prefix break frame parsing', () => {
    // Actual behavior (verified by running): U+FEFF mid-stream is NOT a BOM —
    // it passes through as a regular character, so `\uFEFFevent: x` has field
    // name `\uFEFFevent` (unknown → ignored) and the frame falls back to
    // 'message' instead of 'x'.
    const { frames, parser } = collect()
    parser.push(bytes('data: first\n\n\uFEFFevent: x\ndata: second\n\n'))
    expect(frames).toEqual([
      { event: 'message', data: 'first' },
      { event: 'message', data: 'second' },
    ])
  })

  it('clears the pending event name on a no-data frame (WHATWG dispatchMessage step 1: empty data clears both buffers)', () => {
    // `event: foo` + blank line dispatches nothing (no data), and per WHATWG
    // dispatchMessage step 1 the event type buffer is ALSO cleared — so the
    // next data-carrying frame must fall back to 'message', NOT 'foo'.
    const { frames, parser } = collect()
    parser.push(bytes('event: foo\n\ndata: x\n\n'))
    expect(frames).toEqual([{ event: 'message', data: 'x' }])
  })
})
