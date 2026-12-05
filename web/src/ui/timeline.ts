import { EventType, KnownMembership, type MatrixEvent, type Room } from 'matrix-js-sdk'

/** Messages affichables dans la conversation : texte, ou chiffré (déchiffré ou non). */
export function isDisplayable(ev: MatrixEvent): boolean {
  return ev.getType() === EventType.RoomMessage || ev.isEncrypted()
}

/** Date d'arrivée de la personne dans le groupe (son dernier événement « join »), si on la connaît. */
export function arrivalTs(room: Room, userId: string | null): number | undefined {
  if (!userId) return undefined
  const member = room.getMember(userId)?.events.member
  if (!member || member.getContent().membership !== KnownMembership.Join) return undefined
  return member.getTs()
}

/**
 * Messages à afficher, et nombre de messages masqués : un message écrit avant l'arrivée de la personne
 * et qu'elle ne peut pas déchiffrer (cas normal de Matrix quand personne ne lui a transmis les clés,
 * par ex. dans le groupe commun créé par le robot) n'est pas affiché un par un. Si ses clés arrivent plus
 * tard (rattrapage #65, sauvegarde), le message est déchiffré et réapparaît normalement.
 */
export function visibleMessages(events: MatrixEvent[], arrival: number | undefined): { shown: MatrixEvent[]; hiddenBefore: number } {
  const shown: MatrixEvent[] = []
  let hiddenBefore = 0
  for (const ev of events) {
    if (!isDisplayable(ev)) continue
    if (arrival !== undefined && ev.isDecryptionFailure() && ev.getTs() < arrival) {
      hiddenBefore += 1
      continue
    }
    shown.push(ev)
  }
  return { shown, hiddenBefore }
}
