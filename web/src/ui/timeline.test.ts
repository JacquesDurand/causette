import { EventType, type MatrixEvent, type Room } from 'matrix-js-sdk'
import { describe, expect, it } from 'vitest'
import { arrivalTs, visibleMessages } from './timeline'

function fakeEvent({ ts, failed = false, type = EventType.RoomMessageEncrypted }: { ts: number; failed?: boolean; type?: string }) {
  return {
    getType: () => type,
    isEncrypted: () => type === EventType.RoomMessageEncrypted,
    isDecryptionFailure: () => failed,
    getTs: () => ts,
  } as unknown as MatrixEvent
}

function fakeRoom(member?: { membership: string; ts: number }) {
  return {
    getMember: () =>
      member && { events: { member: { getContent: () => ({ membership: member.membership }), getTs: () => member.ts } } },
  } as unknown as Room
}

describe('visibleMessages', () => {
  it('masque les messages illisibles écrits avant l’arrivée et les compte', () => {
    const before = fakeEvent({ ts: 100, failed: true })
    const readableBefore = fakeEvent({ ts: 150 })
    const after = fakeEvent({ ts: 300, failed: true })
    const { shown, hiddenBefore } = visibleMessages([before, readableBefore, after], 200)
    expect(shown).toEqual([readableBefore, after])
    expect(hiddenBefore).toBe(1)
  })

  it('ne masque rien quand la date d’arrivée est inconnue', () => {
    const failed = fakeEvent({ ts: 100, failed: true })
    expect(visibleMessages([failed], undefined)).toEqual({ shown: [failed], hiddenBefore: 0 })
  })

  it('ignore les événements qui ne sont pas des messages', () => {
    const state = fakeEvent({ ts: 100, type: EventType.RoomMember })
    expect(visibleMessages([state], 200)).toEqual({ shown: [], hiddenBefore: 0 })
  })
})

describe('arrivalTs', () => {
  it('renvoie la date du « join » de la personne', () => {
    expect(arrivalTs(fakeRoom({ membership: 'join', ts: 42 }), '@a:test')).toBe(42)
  })

  it('renvoie undefined sans « join » ni identifiant', () => {
    expect(arrivalTs(fakeRoom({ membership: 'invite', ts: 42 }), '@a:test')).toBeUndefined()
    expect(arrivalTs(fakeRoom(), '@a:test')).toBeUndefined()
    expect(arrivalTs(fakeRoom({ membership: 'join', ts: 42 }), null)).toBeUndefined()
  })
})
