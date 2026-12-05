// Client HTTP du service accueil pour la page « Rejoindre » : vérification et utilisation d'une invitation.
// Le jeton voyage dans le corps JSON (jamais dans l'URL) et n'est jamais journalisé.
import { getConfig } from '../matrix/config'

if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate())
}

/** Codes d'erreur de l'API, plus `network` (service injoignable) et `unknown` (réponse inattendue). */
export type JoinErrorCode =
  | 'invitation_not_found'
  | 'invitation_used'
  | 'invitation_cancelled'
  | 'invitation_expired'
  | 'invalid_username'
  | 'username_taken'
  | 'weak_password'
  | 'internal_error'
  | 'network'
  | 'unknown'

const API_CODES: readonly string[] = [
  'invitation_not_found',
  'invitation_used',
  'invitation_cancelled',
  'invitation_expired',
  'invalid_username',
  'username_taken',
  'weak_password',
  'internal_error',
]

export class JoinError extends Error {
  code: JoinErrorCode
  constructor(code: JoinErrorCode) {
    super(code)
    this.name = 'JoinError'
    this.code = code
  }
}

/** Le lien ne sert plus : inconnu, déjà utilisé, annulé ou expiré (même message pour la personne). */
export function isDeadLink(code: JoinErrorCode): boolean {
  return (
    code === 'invitation_not_found' ||
    code === 'invitation_used' ||
    code === 'invitation_cancelled' ||
    code === 'invitation_expired'
  )
}

async function post(path: string, body: Record<string, string>): Promise<Response> {
  let response: Response
  try {
    response = await fetch(`${getConfig().accueilUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new JoinError('network')
  }
  if (response.ok) return response
  let code: JoinErrorCode = 'unknown'
  try {
    const data = (await response.json()) as { error?: unknown }
    if (typeof data.error === 'string' && API_CODES.includes(data.error)) code = data.error as JoinErrorCode
  } catch {
    // corps absent ou non JSON : erreur inconnue
  }
  throw new JoinError(code)
}

/** Vérifie que l'invitation est utilisable. Lève une `JoinError` sinon. */
export async function verifyInvitation(token: string): Promise<void> {
  await post('/v1/invitations/verify', { token })
}

/** Crée le compte. Renvoie l'identifiant créé. Lève une `JoinError` en cas de refus. */
export async function redeemInvitation(token: string, username: string, password: string): Promise<string> {
  const response = await post('/v1/invitations/redeem', { token, username, password })
  try {
    const data = (await response.json()) as { username?: unknown }
    if (typeof data.username === 'string') return data.username
  } catch {
    // réponse illisible : on garde l'identifiant envoyé
  }
  return username
}
