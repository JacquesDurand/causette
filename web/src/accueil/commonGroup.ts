// Groupe commun : le robot Causette (service accueil) invite chaque nouveau membre ; le client accepte
// ces invitations-là automatiquement, sans écran, et aucune autre (docs/architecture.md §11).
import { KnownMembership, type MatrixClient, type Room } from 'matrix-js-sdk'
import { getConfig } from '../matrix/config'

/**
 * Identifiant Matrix du robot, publié par le service accueil (`GET /v1/bot`).
 * `null` si le service est injoignable ou le robot pas encore prêt : aucune invitation n'est alors acceptée.
 */
export async function fetchBotUserId(): Promise<string | null> {
  try {
    const response = await fetch(`${getConfig().accueilUrl}/v1/bot`)
    if (!response.ok) return null
    const body: unknown = await response.json()
    if (typeof body === 'object' && body !== null && 'user_id' in body && typeof body.user_id === 'string') {
      return body.user_id
    }
  } catch {
    // Service injoignable : on réessaiera au prochain chargement.
  }
  return null
}

/** Qui a invité la personne dans ce salon (l'expéditeur de son événement d'adhésion, signé par le serveur). */
function inviterOf(room: Room, ownUserId: string): string | undefined {
  return room.getMember(ownUserId)?.events.member?.getSender() ?? undefined
}

/**
 * Accepte les invitations en attente envoyées par le robot, et seulement celles-là.
 * `attempted` évite de réessayer en boucle une acceptation qui échoue (réessayée au prochain chargement).
 * Renvoie les salons dont l'acceptation a été tentée.
 */
export async function acceptBotInvites(client: MatrixClient, botUserId: string, attempted: Set<string>): Promise<string[]> {
  const ownUserId = client.getUserId()
  if (!ownUserId) return []
  const toJoin = client
    .getRooms()
    .filter(
      (room) =>
        room.getMyMembership() === KnownMembership.Invite &&
        !attempted.has(room.roomId) &&
        inviterOf(room, ownUserId) === botUserId,
    )
    .map((room) => room.roomId)
  for (const roomId of toJoin) attempted.add(roomId)
  await Promise.all(
    toJoin.map((roomId) =>
      client.joinRoom(roomId).catch(() => {
        // Échec silencieux : l'invitation reste visible, la personne peut la rejoindre à la main.
      }),
    ),
  )
  return toJoin
}
