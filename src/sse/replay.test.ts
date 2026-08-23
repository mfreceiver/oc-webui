import { describe, expect, it } from 'vitest'
import type { SseEvent } from './parser'
import { createReplayStateMachine } from './replay'

const E1 = '0123456789abcdef'
const E2 = 'fedcba9876543210'

function meta(epoch = E1, tokens = false): SseEvent {
  return {
    event: 'slimapi.meta',
    data: JSON.stringify({
      subscriberId: 'subscriber-1',
      tokens,
      capabilities: tokens
        ? { sseReplay: true, tokenFrameSeq: true }
        : { sseReplay: true },
      epoch,
      seqBase: 0,
    }),
  }
}

function digest(seq: number, epoch = E1): SseEvent {
  return { event: 'session.digest', id: `g:${epoch}:${seq}`, data: '{}' }
}

function resync(reason = 'replay_gap'): SseEvent {
  return { event: 'resync', data: JSON.stringify({ reason }) }
}

describe('createReplayStateMachine', () => {
  it('preserves id continuity and injects Last-Event-ID on reconnect', () => {
    const replay = createReplayStateMachine({ scope: 'global' })
    replay.beginConnection()
    replay.admit(meta())
    replay.admit(digest(8))
    expect(replay.beginConnection().get('Last-Event-ID')).toBe(`g:${E1}:8`)
  })

  it('deduplicates within an epoch and accepts low seq after epoch change', () => {
    const replay = createReplayStateMachine({ scope: 'global' })
    replay.beginConnection()
    replay.admit(meta())
    expect(replay.admit(digest(9)).kind).toBe('accepted')
    expect(replay.admit(digest(9)).kind).toBe('duplicate')
    expect(replay.admit(digest(8)).kind).toBe('duplicate')

    replay.beginConnection()
    replay.admit(meta(E2))
    expect(replay.admit(digest(1, E2)).kind).toBe('accepted')
    expect(replay.lastAppliedSeq).toBe(1)
  })

  it('clears the private cursor exactly once for repeated continuity resync', () => {
    const replay = createReplayStateMachine({ scope: 'global' })
    replay.beginConnection()
    replay.admit(meta())
    replay.admit(digest(5))

    expect(replay.admit(resync())).toMatchObject({ kind: 'accepted', cursorCleared: true })
    expect(replay.admit(resync())).toMatchObject({ kind: 'accepted', cursorCleared: false })
    expect(replay.beginConnection().has('Last-Event-ID')).toBe(false)
  })

  it('advances to an id arriving after resync in the same connection', () => {
    const replay = createReplayStateMachine({ scope: 'global' })
    replay.beginConnection()
    replay.admit(meta())
    replay.admit(digest(5))
    replay.admit(resync())
    replay.admit(digest(6))
    expect(replay.beginConnection().get('Last-Event-ID')).toBe(`g:${E1}:6`)
  })

  it('requires meta first and rejects malformed/cross-scope ids', () => {
    const global = createReplayStateMachine({ scope: 'global' })
    global.beginConnection()
    expect(() => global.admit(digest(1))).toThrow('first v4 SSE frame')

    const token = createReplayStateMachine({ scope: 'token', sessionID: 'ses-a' })
    token.beginConnection()
    token.admit(meta(E1, true))
    expect(() => token.admit({
      event: 'message.part.delta',
      id: `t:ses-b:${E1}:1`,
      data: '{}',
    })).toThrow('does not match the subscribed session')
  })

  it('rejects id-less business frames and token payload/id sequence mismatch', () => {
    const global = createReplayStateMachine({ scope: 'global' })
    global.beginConnection()
    global.admit(meta())
    expect(() => global.admit({ event: 'session.digest', data: '{}' })).toThrow('missing its v4 SSE id')

    const token = createReplayStateMachine({ scope: 'token', sessionID: 'ses-a' })
    token.beginConnection()
    token.admit(meta(E1, true))
    expect(() => token.admit({
      event: 'message.part.delta',
      id: `t:ses-a:${E1}:4`,
      data: JSON.stringify({ sessionID: 'ses-a', messageID: 'm', partID: 'p', text: 'x', seq: 3 }),
    })).toThrow('must equal its SSE id sequence')
  })

  it('does not advance cursor when pre-commit payload decoding rejects a frame', () => {
    const replay = createReplayStateMachine({ scope: 'global' })
    replay.beginConnection()
    replay.admit(meta())
    replay.admit(digest(1))
    expect(() => replay.admit(digest(2), () => {
      throw new Error('bad payload')
    })).toThrow('bad payload')
    expect(replay.beginConnection().get('Last-Event-ID')).toBe(`g:${E1}:1`)
  })

  it('does not clear the cursor for token_memory_limit business resync', () => {
    const replay = createReplayStateMachine({ scope: 'token', sessionID: 'ses-a' })
    replay.beginConnection()
    replay.admit(meta(E1, true))
    replay.admit({
      event: 'resync',
      id: `t:ses-a:${E1}:2`,
      data: JSON.stringify({ reason: 'token_memory_limit', sessionID: 'ses-a', seq: 2 }),
    })
    expect(replay.beginConnection().get('Last-Event-ID')).toBe(`t:ses-a:${E1}:2`)
  })

  it('rejects ids on heartbeat and continuity-control resync frames', () => {
    const replay = createReplayStateMachine({ scope: 'global' })
    replay.beginConnection()
    replay.admit(meta())
    expect(() => replay.admit({
      event: 'server.heartbeat', id: `g:${E1}:1`, data: '{}',
    })).toThrow('heartbeat control frames must not carry an SSE id')
    expect(() => replay.admit({
      event: 'resync', id: `g:${E1}:1`, data: JSON.stringify({ reason: 'replay_gap' }),
    })).toThrow('continuity resync control frames must not carry an SSE id')
  })
})
