/** Identifiant Matrix complet : @localpart:domaine. */
export function isValidUserId(userId: string): boolean {
  return /^@[^:\s]+:[^\s]+$/.test(userId)
}

/** Traduit une erreur d'invitation en message français, sans jargon. */
export function describeInviteError(error: unknown): string {
  const errcode = String((error as { errcode?: unknown })?.errcode ?? '')
  const message = String((error as { message?: unknown })?.message ?? '')
  const both = `${errcode} ${message}`
  if (/already in the room|ALREADY_JOINED/i.test(both)) {
    return 'Cette personne fait déjà partie du groupe.'
  }
  if (errcode === 'M_NOT_FOUND' || /not found|does not exist/i.test(message)) {
    return 'Personne ne correspond à cet identifiant.'
  }
  if (errcode === 'M_INVALID_PARAM' || /invalid|malformed/i.test(message)) {
    return 'Cet identifiant n’est pas valide.'
  }
  return 'L’invitation n’a pas pu être envoyée. Réessayez plus tard.'
}
