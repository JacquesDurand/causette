// Traitement d'un lien reçu par l'appli native (lien d'invitation ou retour de MAS).
// Sans accès à Capacitor : les dépendances sont injectables, tout est testé dans linkHandler.test.ts.
import { loadSession } from '../matrix/session'
import { oauthReturnParams, parseInvitationLink, type ProductUrl } from './links'
import { fetchOrganization, loadOrganization, saveOrganization, type StoredOrganization } from './organization'

export type Notice =
  | { kind: 'invalid-link' }
  | { kind: 'unreachable'; host: string }
  | { kind: 'other-organization'; current: { name?: string; host: string }; requested: string }

export type LinkResult =
  | { kind: 'ignored' }
  /** Adresse interne à ouvrir : `/rejoindre#t=…` (invitation) ou `/#code=…` (retour de MAS). */
  | { kind: 'navigate'; url: string }
  | { kind: 'notice'; notice: Notice }

export interface LinkDeps {
  product: ProductUrl
  redirectUri: string
  hasSession: () => boolean
  loadOrganization: () => StoredOrganization | null
  saveOrganization: (org: StoredOrganization) => void
  fetchOrganization: typeof fetchOrganization
}

export const defaultDeps = (product: ProductUrl, redirectUri: string): LinkDeps => ({
  product,
  redirectUri,
  hasSession: () => loadSession() !== null,
  loadOrganization,
  saveOrganization,
  fetchOrganization,
})

export async function handleLink(url: string, deps: LinkDeps): Promise<LinkResult> {
  // Retour de MAS : toujours sur « / » (la page « Rejoindre » ne termine pas la connexion).
  const params = oauthReturnParams(url, deps.redirectUri)
  if (params !== null) return { kind: 'navigate', url: `/#${params}` }

  const invitation = parseInvitationLink(url, deps.product)
  if (!invitation) {
    return url.startsWith(`${deps.product.origin}/rejoindre`) ? { kind: 'notice', notice: { kind: 'invalid-link' } } : { kind: 'ignored' }
  }

  // Pas de bascule silencieuse : une session ouverte chez une autre organisation reste intacte.
  const current = deps.loadOrganization()
  if (current && current.host !== invitation.org.host && deps.hasSession()) {
    return {
      kind: 'notice',
      notice: {
        kind: 'other-organization',
        current: { name: current.config.organization?.name, host: current.host },
        requested: invitation.org.host,
      },
    }
  }

  let organization: StoredOrganization
  try {
    organization = await deps.fetchOrganization(invitation.org)
  } catch {
    return { kind: 'notice', notice: { kind: 'unreachable', host: invitation.org.host } }
  }
  deps.saveOrganization(organization)
  return { kind: 'navigate', url: `/rejoindre#t=${invitation.token}` }
}
