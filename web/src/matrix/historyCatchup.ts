import {
  HistoryVisibility,
  KnownMembership,
  RoomMemberEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
  type RoomMember,
} from 'matrix-js-sdk'

// Durée pendant laquelle le client de l'invité accepte encore le paquet de son invitant.
// MAX_INVITE_ACCEPTANCE_MS_FOR_KEY_BUNDLE dans matrix-js-sdk 45.2.0.
const INVITE_ACCEPTANCE_MS = 24 * 60 * 60 * 1000
const STORAGE_PREFIX = 'causette.historyCatchup.'

type CompletedCatchups = Record<string, string[]>

interface HistorySharingCrypto {
  shareRoomHistoryWithUser: (roomId: string, userId: string) => Promise<void>
}

export interface HistoryCatchupHandle {
  /** Promesse du parcours initial ; les arrivées suivantes restent surveillées. */
  done: Promise<void>
  stop: () => void
}

function historySharingCrypto(client: MatrixClient): HistorySharingCrypto | null {
  // Méthode interne de RustCrypto, absente de CryptoApi en matrix-js-sdk 45.2.0.
  // La garde évite de planter si le SDK change ; dependencies.test.ts surveille sa présence.
  const crypto = client.getCrypto() as { shareRoomHistoryWithUser?: unknown } | undefined
  if (typeof crypto?.shareRoomHistoryWithUser !== 'function') return null
  return crypto as HistorySharingCrypto
}

function loadCompleted(storageKey: string): CompletedCatchups {
  const completed: CompletedCatchups = {}
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return completed
    for (const [roomId, userIds] of Object.entries(parsed)) {
      if (Array.isArray(userIds)) {
        completed[roomId] = userIds.filter((userId): userId is string => typeof userId === 'string')
      }
    }
  } catch {
    // Une donnée locale corrompue ne doit pas empêcher le client de démarrer.
  }
  return completed
}

function canShareHistory(room: Room): boolean {
  return ![HistoryVisibility.Joined, HistoryVisibility.Invited].includes(room.getHistoryVisibility())
}

function isWithinInviteAcceptanceWindow(joinEvent: MatrixEvent): boolean {
  const joinedAt = joinEvent.getTs()
  return joinedAt > 0 && Date.now() - joinedAt <= INVITE_ACCEPTANCE_MS
}

function followsMyInvite(joinEvent: MatrixEvent, ownUserId: string): boolean {
  return (
    joinEvent.getContent().membership === KnownMembership.Join &&
    joinEvent.getPrevContent().membership === KnownMembership.Invite &&
    joinEvent.getUnsigned().prev_sender === ownUserId
  )
}

const noopHandle = (): HistoryCatchupHandle => ({ done: Promise.resolve(), stop: () => {} })

/**
 * Renvoie l'historique aux personnes que ce compte a invitées lorsqu'elles se connectent enfin.
 * À démarrer une fois l'appareil signé et la sauvegarde des clés active.
 */
export function startHistoryCatchup(client: MatrixClient): HistoryCatchupHandle {
  const ownUserId = client.getUserId()
  const crypto = historySharingCrypto(client)
  if (!ownUserId || !crypto) return noopHandle()

  const storageKey = `${STORAGE_PREFIX}${encodeURIComponent(ownUserId)}`
  const completed = loadCompleted(storageKey)
  const inFlight = new Set<string>()
  const invitedByMe = new Set<string>()
  let active = true

  const isCompleted = (roomId: string, userId: string) => completed[roomId]?.includes(userId) ?? false

  const rememberCompleted = (roomId: string, userId: string) => {
    if (isCompleted(roomId, userId)) return
    completed[roomId] = [...(completed[roomId] ?? []), userId]
    try {
      localStorage.setItem(storageKey, JSON.stringify(completed))
    } catch (error) {
      // Le partage reste dédupliqué en mémoire pendant cette session.
      console.warn('Impossible de retenir le rattrapage de l’historique', error)
    }
  }

  const share = async (room: Room, userId: string, joinEvent: MatrixEvent) => {
    const key = `${room.roomId}\n${userId}`
    if (
      !active ||
      userId === ownUserId ||
      isCompleted(room.roomId, userId) ||
      inFlight.has(key) ||
      !isWithinInviteAcceptanceWindow(joinEvent) ||
      room.getMyMembership() !== KnownMembership.Join ||
      !canShareHistory(room)
    ) {
      return
    }

    inFlight.add(key)
    try {
      // Revérifier après les éventuels chargements et avant toute écriture persistante.
      if (!active || isCompleted(room.roomId, userId) || !canShareHistory(room)) return
      await crypto.shareRoomHistoryWithUser(room.roomId, userId)
      rememberCompleted(room.roomId, userId)
    } catch (error) {
      // Un échec n'est pas mémorisé : la prochaine arrivée ou ouverture pourra réessayer.
      console.warn('Rattrapage de l’historique impossible pour un membre', error)
    } finally {
      inFlight.delete(key)
    }
  }

  const onMembership = (event: MatrixEvent, member: RoomMember, oldMembership?: string) => {
    if (!active || member.isOutOfBand()) return
    const key = `${member.roomId}\n${member.userId}`
    const membership = event.getContent().membership

    if (membership === KnownMembership.Invite) {
      if (event.getSender() === ownUserId) invitedByMe.add(key)
      else invitedByMe.delete(key)
      return
    }

    const previousMembership = oldMembership ?? event.getPrevContent().membership
    const previousSender = event.getUnsigned().prev_sender
    // Si le serveur fournit l'expéditeur précédent, il fait foi. Sinon, on utilise
    // uniquement une invitation effectivement observée sur cet appareil.
    const wasInvitedByMe =
      previousMembership === KnownMembership.Invite &&
      (previousSender === ownUserId || (previousSender === undefined && invitedByMe.has(key)))
    invitedByMe.delete(key)

    if (membership !== KnownMembership.Join || !wasInvitedByMe) return
    const room = client.getRoom(member.roomId)
    if (room) void share(room, member.userId, event)
  }

  const catchUpRoom = async (room: Room) => {
    if (room.getMyMembership() !== KnownMembership.Join || !canShareHistory(room)) return
    try {
      // Le client utilise le chargement paresseux : l'état initial ne suffit pas.
      await room.loadMembersIfNeeded()
      if (!active) return

      for (const member of room.getMembers()) {
        const event = member.events.member
        if (event?.getContent().membership !== KnownMembership.Invite) continue
        const key = `${room.roomId}\n${member.userId}`
        if (event.getSender() === ownUserId) invitedByMe.add(key)
        else invitedByMe.delete(key)
      }

      for (const member of room.getJoinedMembers()) {
        const joinEvent = member.events.member
        if (!joinEvent || !followsMyInvite(joinEvent, ownUserId)) continue
        await share(room, member.userId, joinEvent)
        if (!active) return
      }
    } catch (error) {
      console.warn('Chargement des arrivées pour le rattrapage de l’historique impossible', error)
    }
  }

  client.on(RoomMemberEvent.Membership, onMembership)
  const done = (async () => {
    for (const room of client.getRooms()) {
      if (!active) return
      await catchUpRoom(room)
    }
  })().catch((error) => console.warn('Rattrapage initial de l’historique impossible', error))

  return {
    done,
    stop: () => {
      if (!active) return
      active = false
      client.off(RoomMemberEvent.Membership, onMembership)
    },
  }
}
