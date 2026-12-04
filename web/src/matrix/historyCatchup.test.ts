import {
  EventType,
  HistoryVisibility,
  KnownMembership,
  MatrixEvent,
  RoomMemberEvent,
  type MatrixClient,
  type Room,
  type RoomMember,
} from 'matrix-js-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startHistoryCatchup } from './historyCatchup'

const ALICE = '@alice:test'
const BOB = '@bob:test'
const CHARLIE = '@charlie:test'
const ROOM_ID = '!groupe:test'

function membershipEvent({
  membership,
  sender,
  target = BOB,
  previousMembership,
  previousSender,
  timestamp = Date.now(),
}: {
  membership: KnownMembership
  sender: string
  target?: string
  previousMembership?: KnownMembership
  previousSender?: string
  timestamp?: number
}): MatrixEvent {
  return new MatrixEvent({
    event_id: `$${membership}-${sender}-${timestamp}-${Math.random()}`,
    type: EventType.RoomMember,
    room_id: ROOM_ID,
    state_key: target,
    sender,
    origin_server_ts: timestamp,
    content: { membership },
    unsigned: {
      ...(previousMembership ? { prev_content: { membership: previousMembership } } : {}),
      ...(previousSender ? { prev_sender: previousSender } : {}),
    },
  })
}

function makeMember(event: MatrixEvent, userId = BOB): RoomMember {
  return {
    roomId: ROOM_ID,
    userId,
    membership: event.getContent().membership,
    events: { member: event },
    isOutOfBand: () => false,
  } as RoomMember
}

function makeRoom(members: RoomMember[], visibility = HistoryVisibility.Shared): Room {
  return {
    roomId: ROOM_ID,
    getHistoryVisibility: vi.fn(() => visibility),
    getMyMembership: vi.fn(() => KnownMembership.Join),
    loadMembersIfNeeded: vi.fn(async () => true),
    getMembers: vi.fn(() => members),
    getJoinedMembers: vi.fn(() => members.filter((member) => member.membership === KnownMembership.Join)),
  } as unknown as Room
}

type MembershipListener = (event: MatrixEvent, member: RoomMember, oldMembership?: string) => void

function makeClient(rooms: Room[] = [], share = vi.fn(async () => {})) {
  let listener: MembershipListener | undefined
  const client = {
    getUserId: vi.fn(() => ALICE),
    getCrypto: vi.fn(() => ({ shareRoomHistoryWithUser: share })),
    getRooms: vi.fn(() => rooms),
    getRoom: vi.fn((roomId: string) => rooms.find((room) => room.roomId === roomId) ?? null),
    on: vi.fn((event: string, callback: MembershipListener) => {
      if (event === RoomMemberEvent.Membership) listener = callback
    }),
    off: vi.fn((event: string, callback: MembershipListener) => {
      if (event === RoomMemberEvent.Membership && listener === callback) listener = undefined
    }),
  } as unknown as MatrixClient

  return {
    client,
    share,
    emit: (event: MatrixEvent, member: RoomMember, oldMembership?: string) => listener?.(event, member, oldMembership),
  }
}

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  localStorage.clear()
})

describe('rattrapage de l’historique', () => {
  it('partage à l’arrivée en direct d’une personne invitée par ce compte', async () => {
    const rooms: Room[] = []
    const { client, share, emit } = makeClient(rooms)
    const handle = startHistoryCatchup(client)
    await handle.done
    rooms.push(makeRoom([]))

    const invite = membershipEvent({ membership: KnownMembership.Invite, sender: ALICE })
    emit(invite, makeMember(invite))
    const join = membershipEvent({
      membership: KnownMembership.Join,
      sender: BOB,
      previousMembership: KnownMembership.Invite,
      // Sans prev_sender, l'invitation observée ci-dessus sert de preuve.
    })
    emit(join, makeMember(join), KnownMembership.Invite)

    await vi.waitFor(() => expect(share).toHaveBeenCalledOnce())
    expect(share).toHaveBeenCalledWith(ROOM_ID, BOB)

    handle.stop()
    emit(join, makeMember(join), KnownMembership.Invite)
    await Promise.resolve()
    expect(share).toHaveBeenCalledOnce()
    expect(client.off).toHaveBeenCalledWith(RoomMemberEvent.Membership, expect.any(Function))
  })

  it('rattrape au démarrage une arrivée survenue hors ligne', async () => {
    const join = membershipEvent({
      membership: KnownMembership.Join,
      sender: BOB,
      previousMembership: KnownMembership.Invite,
      previousSender: ALICE,
    })
    const room = makeRoom([makeMember(join)])
    const { client, share } = makeClient([room])

    const handle = startHistoryCatchup(client)
    await handle.done

    expect(room.loadMembersIfNeeded).toHaveBeenCalledOnce()
    expect(share).toHaveBeenCalledWith(ROOM_ID, BOB)
    handle.stop()
  })

  it('ne renvoie pas un rattrapage déjà terminé au démarrage suivant', async () => {
    const join = membershipEvent({
      membership: KnownMembership.Join,
      sender: BOB,
      previousMembership: KnownMembership.Invite,
      previousSender: ALICE,
    })
    const { client, share } = makeClient([makeRoom([makeMember(join)])])

    const first = startHistoryCatchup(client)
    await first.done
    first.stop()
    const second = startHistoryCatchup(client)
    await second.done
    second.stop()

    expect(share).toHaveBeenCalledOnce()
  })

  it('déduplique deux arrivées simultanées avant la fin du partage', async () => {
    let finishShare = () => {}
    const sharing = new Promise<void>((resolve) => {
      finishShare = resolve
    })
    const rooms: Room[] = []
    const { client, share, emit } = makeClient(rooms, vi.fn(() => sharing))
    const handle = startHistoryCatchup(client)
    await handle.done
    rooms.push(makeRoom([]))
    const join = membershipEvent({
      membership: KnownMembership.Join,
      sender: BOB,
      previousMembership: KnownMembership.Invite,
      previousSender: ALICE,
    })
    const member = makeMember(join)

    emit(join, member, KnownMembership.Invite)
    emit(join, member, KnownMembership.Invite)
    expect(share).toHaveBeenCalledOnce()

    finishShare()
    await vi.waitFor(() => expect(localStorage.length).toBe(1))
    handle.stop()
  })

  it.each([HistoryVisibility.Joined, HistoryVisibility.Invited])(
    'ne partage rien si la visibilité est %s',
    async (visibility) => {
      const join = membershipEvent({
        membership: KnownMembership.Join,
        sender: BOB,
        previousMembership: KnownMembership.Invite,
        previousSender: ALICE,
      })
      const room = makeRoom([makeMember(join)], visibility)
      const { client, share } = makeClient([room])

      const handle = startHistoryCatchup(client)
      await handle.done

      expect(share).not.toHaveBeenCalled()
      expect(room.loadMembersIfNeeded).not.toHaveBeenCalled()
      handle.stop()
    },
  )

  it('ignore un membre invité par quelqu’un d’autre', async () => {
    const join = membershipEvent({
      membership: KnownMembership.Join,
      sender: BOB,
      previousMembership: KnownMembership.Invite,
      previousSender: CHARLIE,
    })
    const { client, share } = makeClient([makeRoom([makeMember(join)])])

    const handle = startHistoryCatchup(client)
    await handle.done

    expect(share).not.toHaveBeenCalled()
    handle.stop()
  })

  it('ignore au démarrage une arrivée vieille de plus de 24 heures', async () => {
    const join = membershipEvent({
      membership: KnownMembership.Join,
      sender: BOB,
      previousMembership: KnownMembership.Invite,
      previousSender: ALICE,
      timestamp: Date.now() - 24 * 60 * 60 * 1000 - 1,
    })
    const { client, share } = makeClient([makeRoom([makeMember(join)])])

    const handle = startHistoryCatchup(client)
    await handle.done

    expect(share).not.toHaveBeenCalled()
    handle.stop()
  })

  it('réessaie au démarrage suivant après un échec', async () => {
    const share = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('réseau')).mockResolvedValue(undefined)
    const join = membershipEvent({
      membership: KnownMembership.Join,
      sender: BOB,
      previousMembership: KnownMembership.Invite,
      previousSender: ALICE,
    })
    const { client } = makeClient([makeRoom([makeMember(join)])], share)

    const first = startHistoryCatchup(client)
    await first.done
    first.stop()
    const second = startHistoryCatchup(client)
    await second.done
    second.stop()

    expect(share).toHaveBeenCalledTimes(2)
  })

  it('ne fait rien si la méthode interne du SDK est absente', async () => {
    const { client } = makeClient()
    vi.mocked(client.getCrypto).mockReturnValue({} as never)

    const handle = startHistoryCatchup(client)
    await handle.done

    expect(client.on).not.toHaveBeenCalled()
    expect(client.getRooms).not.toHaveBeenCalled()
    expect(() => handle.stop()).not.toThrow()
  })
})
