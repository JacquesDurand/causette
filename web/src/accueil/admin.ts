// Client des routes d'administration du service accueil (docs/architecture.md §11).
// Authentification : jeton d'accès Matrix de la personne connectée. Aucun jeton n'est journalisé.
import { getConfig } from '../matrix/config'

export interface Invitation {
  id: string
  /** Secondes Unix. */
  createdAt: number
  /** Secondes Unix. */
  expiresAt: number
}

export interface CreatedInvitation {
  id: string
  /** Jeton en clair : renvoyé une seule fois, à la création. */
  token: string
  createdAt: number
  expiresAt: number
}

export interface Member {
  /** Identifiant Matrix complet (`@nom:serveur`). */
  userId: string
  username: string
  /** Nom affiché ; à défaut, l'identifiant. */
  displayName: string
  admin: boolean
}

/** Erreur du service : `status` est le statut HTTP, 0 si le service est injoignable. */
export class AccueilError extends Error {
  status: number
  code?: string
  constructor(status: number, code?: string) {
    super(code ?? `accueil ${status}`)
    this.name = 'AccueilError'
    this.status = status
    this.code = code
  }
}

async function call(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  let response: Response
  try {
    response = await fetch(`${getConfig().accueilUrl}${path}`, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${token}` },
    })
  } catch {
    throw new AccueilError(0)
  }
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null)
    const code = typeof body === 'object' && body !== null && 'error' in body ? String(body.error) : undefined
    throw new AccueilError(response.status, code)
  }
  return response
}

/** Invitations en cours, les plus récentes d'abord. 403 (`AccueilError`) si la personne n'est pas admin. */
export async function listInvitations(token: string): Promise<Invitation[]> {
  const response = await call('/v1/invitations', token)
  const body = (await response.json()) as {
    invitations: { id: string; created_at: number; expires_at: number }[]
  }
  return body.invitations
    .map((i) => ({ id: i.id, createdAt: i.created_at, expiresAt: i.expires_at }))
    .sort((a, b) => b.createdAt - a.createdAt)
}

export async function createInvitation(token: string): Promise<CreatedInvitation> {
  const response = await call('/v1/invitations', token, { method: 'POST' })
  const body = (await response.json()) as { id: string; token: string; created_at: number; expires_at: number }
  return { id: body.id, token: body.token, createdAt: body.created_at, expiresAt: body.expires_at }
}

export async function cancelInvitation(token: string, id: string): Promise<void> {
  await call(`/v1/invitations/${encodeURIComponent(id)}`, token, { method: 'DELETE' })
}

/** Membres actifs de l'organisation (sans le robot), par ordre alphabétique. Admins seulement (403 sinon). */
export async function listMembers(token: string): Promise<Member[]> {
  const response = await call('/v1/members', token)
  const body = (await response.json()) as {
    members: { user_id: string; username: string; display_name: string; admin: boolean }[]
  }
  return body.members.map((m) => ({
    userId: m.user_id,
    username: m.username,
    displayName: m.display_name,
    admin: m.admin,
  }))
}

/**
 * Retire une personne de l'association : sessions coupées, compte désactivé, clé de récupération effacée.
 * Idempotent côté service. Erreurs : 409 `cannot_remove_self` / `cannot_remove_bot`, 404 `member_not_found`.
 */
export async function removeMember(token: string, username: string): Promise<void> {
  await call(`/v1/members/${encodeURIComponent(username)}`, token, { method: 'DELETE' })
}

/**
 * Pas de route « suis-je admin ? » : la liste des invitations répond 200 aux admins et 403 aux autres.
 * Toute autre réponse (réseau, 401, 500) est traitée comme « pas admin » : l'entrée reste simplement cachée.
 */
export async function checkIsAdmin(token: string): Promise<boolean> {
  try {
    await listInvitations(token)
    return true
  } catch {
    return false
  }
}

/**
 * Lien à transmettre (format B1, docs/architecture.md §11). Le jeton va dans le fragment : il n'est jamais
 * envoyé au serveur, donc absent des journaux du domaine produit.
 * - avec `productUrl` : `<productUrl>/rejoindre/<host du client web>#t=<jeton>` ;
 * - sans : `<origine du client web>/rejoindre#t=<jeton>`.
 */
export function invitationLink(token: string): string {
  const fragment = `#t=${encodeURIComponent(token)}`
  const productUrl = getConfig().productUrl
  if (productUrl) {
    const host = new URL(window.location.origin).host
    return `${productUrl.replace(/\/+$/, '')}/rejoindre/${host}${fragment}`
  }
  return `${window.location.origin}/rejoindre${fragment}`
}
