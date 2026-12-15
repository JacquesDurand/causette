import { useEffect, useState } from 'react'
import { KnownMembership, RoomMemberEvent, type MatrixClient, type MatrixEvent, type Room, type RoomMember } from 'matrix-js-sdk'
import { CryptoEvent } from 'matrix-js-sdk/lib/crypto-api'
import { fetchBotUserId } from '../accueil/commonGroup'

if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate())
}

type Devices = ReadonlyMap<string, ReadonlyMap<string, unknown>>
type Candidate = Pick<RoomMember, 'userId' | 'name' | 'membership'>

interface UnconnectedState {
  roomId: string
  names: string[]
}

/**
 * Membres invités ou arrivés, sauf soi-même et le robot Causette (qui n'a jamais d'appareil : il ne lit pas
 * les messages), dont aucun appareil n'est connu.
 */
export function unconnectedMemberNames(
  members: Candidate[],
  devices: Devices,
  ownUserId: string | null,
  botUserId: string | null = null,
): string[] {
  return members
    .filter((m) => m.userId !== ownUserId && m.userId !== botUserId)
    .filter((m) => m.membership === KnownMembership.Invite || m.membership === KnownMembership.Join)
    .filter((m) => (devices.get(m.userId)?.size ?? 0) === 0)
    .map((m) => m.name)
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} et ${names[names.length - 1]}`
}

/** Texte du bandeau. Vrai grâce au rattrapage de l'historique (#65) : les messages envoyés avant suivent. */
export function unconnectedNotice(names: string[]): string {
  if (names.length === 1) {
    return `${names[0]} ne s’est pas encore connecté·e. Vos messages seront lisibles dès la première connexion.`
  }
  return `${joinNames(names)} ne se sont pas encore connectés. Vos messages seront lisibles dès leur première connexion.`
}

/**
 * Noms des membres du groupe qui ne se sont jamais connectés (aucun appareil).
 * Se met à jour quand leurs appareils apparaissent ou quand les membres changent.
 */
export function useUnconnectedMembers(client: MatrixClient, room: Room): string[] {
  const [state, setState] = useState<UnconnectedState | null>(null)

  useEffect(() => {
    let current = true
    let latest = 0
    // Le robot n'est jamais « à connecter » ; service injoignable : on ne l'exclut pas (cas rare et sans gravité).
    const botUserId = fetchBotUserId()

    const refresh = async () => {
      const request = ++latest
      const crypto = client.getCrypto()
      if (!crypto) return
      try {
        await room.loadMembersIfNeeded()
        const members = room.getMembers()
        const userIds = members.map((m) => m.userId).filter((id) => id !== client.getUserId())
        const devices: Devices = userIds.length > 0 ? await crypto.getUserDeviceInfo(userIds, true) : new Map()
        const bot = await botUserId
        // Une réponse plus ancienne, ou arrivée après un changement de groupe, ne doit pas s'afficher.
        if (!current || request !== latest) return
        setState({ roomId: room.roomId, names: unconnectedMemberNames(members, devices, client.getUserId() ?? null, bot) })
      } catch (error) {
        console.warn('Vérification des appareils des membres impossible', error)
      }
    }

    const onDevicesUpdated = (userIds: string[]) => {
      if (userIds.some((id) => room.getMember(id))) void refresh()
    }
    const onMembership = (_event: MatrixEvent, member: RoomMember) => {
      if (member.roomId === room.roomId) void refresh()
    }

    client.on(CryptoEvent.DevicesUpdated, onDevicesUpdated)
    client.on(RoomMemberEvent.Membership, onMembership)
    void refresh()
    return () => {
      current = false
      client.off(CryptoEvent.DevicesUpdated, onDevicesUpdated)
      client.off(RoomMemberEvent.Membership, onMembership)
    }
  }, [client, room])

  return state?.roomId === room.roomId ? state.names : []
}
