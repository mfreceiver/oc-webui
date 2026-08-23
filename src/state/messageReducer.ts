import type {
  AuthorityDeltaEvent,
  AuthorityFullEvent,
  AuthorityResetEvent,
  DomainEvent,
  MessageEntity,
  MessageTombstone,
  PartEntity,
  SessionSnapshot,
  StreamDeltaEvent,
  StreamSnapshotEvent,
} from './domain'

type AuthorityEvent = AuthorityFullEvent | AuthorityDeltaEvent | AuthorityResetEvent

function belongs(snapshot: SessionSnapshot, event: { directory: string; sessionID: string }): boolean {
  return snapshot.directory === event.directory && snapshot.sessionID === event.sessionID
}

function unique(items: readonly string[]): string[] {
  return [...new Set(items)]
}

function reconcileMessage(current: MessageEntity | undefined, incoming: MessageEntity): MessageEntity {
  if (current === undefined || incoming.settled) {
    if (!incoming.settled) return incoming
    const parts: Record<string, PartEntity> = {}
    for (const id of incoming.partOrder) {
      const part = incoming.parts[id]
      if (part !== undefined) parts[id] = { ...part, ownership: 'rest' }
    }
    return { ...incoming, parts, authority: 'rest', settled: true }
  }

  const parts: Record<string, PartEntity> = { ...incoming.parts }
  const partOrder = [...incoming.partOrder]
  for (const id of current.partOrder) {
    const existing = current.parts[id]
    if (existing === undefined || existing.ownership !== 'stream') continue
    const authorityPart = parts[id]
    parts[id] = authorityPart === undefined
      ? existing
      : {
          ...authorityPart,
          text: existing.text,
          ownership: 'stream',
          partEventRevision: existing.partEventRevision,
        }
    if (!partOrder.includes(id)) partOrder.push(id)
  }
  return {
    ...incoming,
    parts,
    partOrder,
    authority: current.authority === 'stream' ? 'stream' : 'rest',
    settled: false,
  }
}

function canAdopt(tombstone: MessageTombstone | undefined, requestClock: number): boolean {
  return tombstone === undefined || requestClock >= tombstone.clock
}

function authority(snapshot: SessionSnapshot, event: AuthorityEvent): SessionSnapshot {
  if (!belongs(snapshot, event)) return snapshot
  const policy: AuthorityEvent['policy'] = event.type === 'authority.reset'
    || (event.type === 'authority.full' && event.operation === 'delta')
    ? 'resync'
    : event.policy
  const clock = snapshot.clock + 1
  const entities: Record<string, MessageEntity> = { ...snapshot.entities }
  const tombstones: Record<string, MessageTombstone> = { ...snapshot.tombstones }
  const admitted: string[] = []

  for (const item of event.items) {
    if (item.sessionID !== snapshot.sessionID) continue
    const tombstone = tombstones[item.id]
    if (!canAdopt(tombstone, event.requestClock)) continue
    if (tombstone !== undefined) delete tombstones[item.id]
    entities[item.id] = reconcileMessage(entities[item.id], item)
    admitted.push(item.id)
  }

  if (event.type === 'authority.delta') {
    for (const id of event.removed) {
      delete entities[id]
      tombstones[id] = { messageID: id, clock, source: 'authority' }
    }
  }

  let order: string[]
  if (event.type === 'authority.delta') {
    const removed = new Set(event.removed)
    order = snapshot.order.filter((id) => !removed.has(id) && entities[id] !== undefined)
    for (const id of admitted) if (!order.includes(id)) order.push(id)
  } else if (policy === 'prepend') {
    order = unique([...admitted, ...snapshot.order]).filter((id) => entities[id] !== undefined)
  } else if (policy === 'merge-latest') {
    const incoming = new Set(admitted)
    order = [...snapshot.order.filter((id) => !incoming.has(id) && entities[id] !== undefined), ...admitted]
  } else {
    const preserveLive = snapshot.generation === null ? [] : [snapshot.generation.messageID]
    const keep = new Set([...admitted, ...preserveLive])
    for (const id of Object.keys(entities)) {
      if (!keep.has(id)) delete entities[id]
    }
    order = unique([...admitted, ...preserveLive]).filter((id) => entities[id] !== undefined)
  }

  let generation = snapshot.generation
  if (generation !== null) {
    const live = entities[generation.messageID]
    if (live === undefined || live.settled) generation = null
    else generation = { ...generation, partIDs: live.partOrder }
  }

  return {
    ...snapshot,
    clock,
    entities,
    order,
    generation,
    tombstones,
    nextCursor: event.type === 'authority.delta' ? snapshot.nextCursor : event.nextCursor,
    nextSince: event.nextSince,
    loadedPages: policy === 'prepend'
      ? snapshot.loadedPages + 1
      : event.type === 'authority.delta' || policy === 'merge-latest'
        ? Math.max(1, snapshot.loadedPages)
        : 1,
    needsResync: event.type === 'authority.delta' && event.nextSince === null,
  }
}

function authorityMessage(
  snapshot: SessionSnapshot,
  event: Extract<DomainEvent, { type: 'authority.message' }>,
): SessionSnapshot {
  if (!belongs(snapshot, event)) return snapshot
  if (event.item.sessionID !== snapshot.sessionID) return snapshot
  const tombstone = snapshot.tombstones[event.item.id]
  if (!canAdopt(tombstone, event.requestClock)) return snapshot

  const item = reconcileMessage(snapshot.entities[event.item.id], event.item)
  const tombstones = { ...snapshot.tombstones }
  delete tombstones[item.id]
  return {
    ...snapshot,
    clock: snapshot.clock + 1,
    entities: { ...snapshot.entities, [item.id]: item },
    order: snapshot.order.includes(item.id) ? snapshot.order : [...snapshot.order, item.id],
    generation: snapshot.generation?.messageID === item.id && item.settled
      ? null
      : snapshot.generation,
    tombstones,
  }
}

function validRevision(value: number | null): value is number {
  return value !== null && Number.isSafeInteger(value) && value >= 0
}

function streamDelta(snapshot: SessionSnapshot, event: StreamDeltaEvent): SessionSnapshot {
  if (!belongs(snapshot, event) || snapshot.tombstones[event.messageID] !== undefined) return snapshot
  const currentMessage = snapshot.entities[event.messageID]
  if (currentMessage?.settled === true) return snapshot
  const currentPart = currentMessage?.parts[event.partID]
  const currentRevision = currentPart?.partEventRevision ?? null
  if (
    validRevision(event.partEventRevision)
    && validRevision(currentRevision)
    && event.partEventRevision <= currentRevision
  ) return snapshot

  const raw = currentPart?.raw ?? {
    id: event.partID,
    sessionID: event.sessionID,
    messageID: event.messageID,
    type: 'text',
    text: '',
  }
  const part: PartEntity = currentPart === undefined
    ? {
        id: event.partID,
        sessionID: event.sessionID,
        messageID: event.messageID,
        kind: 'text',
        wireType: 'text',
        text: event.text,
        files: [],
        filesTotal: null,
        state: null,
        toolName: null,
        toolCategory: null,
        ownership: 'stream',
        partEventRevision: validRevision(event.partEventRevision) ? event.partEventRevision : null,
        raw: { ...raw, text: event.text },
      }
    : {
        ...currentPart,
        text: `${currentPart.text ?? ''}${event.text}`,
        ownership: 'stream',
        partEventRevision: validRevision(event.partEventRevision)
          ? event.partEventRevision
          : currentPart.partEventRevision,
        raw: { ...currentPart.raw, text: `${currentPart.text ?? ''}${event.text}` },
      }

  const message: MessageEntity = currentMessage === undefined
    ? {
        id: event.messageID,
        sessionID: event.sessionID,
        info: {
          id: event.messageID,
          sessionID: event.sessionID,
          role: 'assistant',
          time: { created: 0 },
        },
        parts: { [event.partID]: part },
        partOrder: [event.partID],
        contentFingerprint: null,
        authority: 'stream',
        settled: false,
      }
    : {
        ...currentMessage,
        parts: { ...currentMessage.parts, [event.partID]: part },
        partOrder: currentMessage.partOrder.includes(event.partID)
          ? currentMessage.partOrder
          : [...currentMessage.partOrder, event.partID],
        authority: 'stream',
        settled: false,
      }
  return {
    ...snapshot,
    clock: snapshot.clock + 1,
    entities: { ...snapshot.entities, [event.messageID]: message },
    order: snapshot.order.includes(event.messageID) ? snapshot.order : [...snapshot.order, event.messageID],
    generation: { messageID: event.messageID, partIDs: message.partOrder, phase: 'streaming' },
  }
}

function streamSnapshot(snapshot: SessionSnapshot, event: StreamSnapshotEvent): SessionSnapshot {
  if (event.phase === 'active') {
    if (!belongs(snapshot, event) || snapshot.tombstones[event.messageID] !== undefined) return snapshot
    const currentMessage = snapshot.entities[event.messageID]
    const current = currentMessage?.parts[event.partID]
    if (currentMessage?.settled === true) return snapshot
    const withoutOldText: SessionSnapshot = current === undefined
      ? snapshot
      : {
          ...snapshot,
          entities: {
            ...snapshot.entities,
            [event.messageID]: {
              ...snapshot.entities[event.messageID]!,
              parts: {
                ...snapshot.entities[event.messageID]!.parts,
                [event.partID]: { ...current, text: '', raw: { ...current.raw, text: '' } },
              },
            },
          },
        }
    return streamDelta(withoutOldText, { ...event, type: 'stream.delta', partEventRevision: null })
  }
  if (!belongs(snapshot, event) || snapshot.generation?.messageID !== event.messageID) return snapshot
  return {
    ...snapshot,
    clock: snapshot.clock + 1,
    generation: {
      ...snapshot.generation,
      phase: event.phase === 'done' ? 'done' : 'truncated',
    },
  }
}

function removed(snapshot: SessionSnapshot, event: Extract<DomainEvent, { type: 'message.removed' }>): SessionSnapshot {
  if (!belongs(snapshot, event)) return snapshot
  const clock = snapshot.clock + 1
  const entities = { ...snapshot.entities }
  delete entities[event.messageID]
  return {
    ...snapshot,
    clock,
    entities,
    order: snapshot.order.filter((id) => id !== event.messageID),
    generation: snapshot.generation?.messageID === event.messageID ? null : snapshot.generation,
    tombstones: {
      ...snapshot.tombstones,
      [event.messageID]: { messageID: event.messageID, clock, source: event.source },
    },
  }
}

export function reduceMessage(snapshot: SessionSnapshot, event: DomainEvent): SessionSnapshot {
  switch (event.type) {
    case 'authority.full':
    case 'authority.delta':
    case 'authority.reset':
      return authority(snapshot, event)
    case 'authority.message':
      return authorityMessage(snapshot, event)
    case 'stream.delta':
      return streamDelta(snapshot, event)
    case 'stream.snapshot':
      return streamSnapshot(snapshot, event)
    case 'message.removed':
      return removed(snapshot, event)
    case 'session.resync':
      if (event.directory !== snapshot.directory) return snapshot
      if (event.sessionID !== null && event.sessionID !== snapshot.sessionID) return snapshot
      return { ...snapshot, clock: snapshot.clock + 1, needsResync: true }
    case 'session.idle':
      if (!belongs(snapshot, event) || snapshot.generation === null) return snapshot
      return { ...snapshot, clock: snapshot.clock + 1, generation: { ...snapshot.generation, phase: 'done' } }
    case 'session.digest':
      if (!belongs(snapshot, event)) return snapshot
      {
        const messagesRevision = event.messagesRevision === null
          ? snapshot.messagesRevision
          : event.messagesRevision
        const lastError = event.deleted === true
          ? null
          : event.lastError === undefined
            ? snapshot.lastError
            : event.lastError
        if (messagesRevision === snapshot.messagesRevision && lastError === snapshot.lastError) return snapshot
        return { ...snapshot, messagesRevision, lastError, clock: snapshot.clock + 1 }
      }
    case 'global.error':
    case 'workflow.asked':
    case 'workflow.resolved':
    case 'transport.meta':
    case 'transport.heartbeat':
      return snapshot
  }
}
