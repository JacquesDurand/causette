// Lien d'invitation `/rejoindre#t=<jeton>` (ou `?t=` des anciens liens) : lecture du jeton et mémorisation du prénom.
import { getConfig } from '../matrix/config'
import { IS_NATIVE } from '../native/platform'

const TOKEN_KEY ='causette.joinToken'
const NAME_KEY = 'causette.pendingDisplayName'

// Natif : Android peut arrêter le processus pendant la connexion dans le navigateur, le prénom doit y survivre.
const nameStore = () => (IS_NATIVE ? localStorage : sessionStorage)

/** Vrai si l'adresse courante est une page « Rejoindre ». */
export function isJoinPath(pathname = window.location.pathname): boolean {
  return pathname === '/rejoindre' || pathname.startsWith('/rejoindre/')
}

/**
 * Lit le jeton du lien et le retire aussitôt de l'adresse visible (historique, signet, capture d'écran).
 * Il reste dans le sessionStorage de l'onglet pour survivre à un rechargement : il n'est partagé avec aucun
 * autre onglet, disparaît à la fermeture de l'onglet et n'est pas plus exposé qu'une variable en mémoire face
 * à un script de la page. Effacé par `forgetJoinToken` dès que le lien est inutilisable ou utilisé.
 */
export function takeJoinToken(): string | null {
  const url = new URL(window.location.href)
  // Fragment d'abord (format B1), puis `?t=` des liens déjà envoyés. Les autres paramètres du fragment
  // (p.ex. un retour de connexion `state`/`code`) sont conservés tels quels.
  const hash = new URLSearchParams(url.hash.slice(1))
  const fromHash = hash.get('t')
  const fromQuery = url.searchParams.get('t')
  if (fromHash !== null || fromQuery !== null) {
    url.searchParams.delete('t')
    let fragment = url.hash
    if (fromHash !== null) {
      hash.delete('t')
      const rest = hash.toString()
      fragment = rest ? `#${rest}` : ''
    }
    history.replaceState(null, '', `${url.pathname}${url.search}${fragment}`)
    const token = fromHash || fromQuery || ''
    try {
      sessionStorage.setItem(TOKEN_KEY, token)
    } catch {
      // stockage indisponible : le jeton reste seulement dans la valeur renvoyée
    }
    return token || null
  }
  try {
    return sessionStorage.getItem(TOKEN_KEY) || null
  } catch {
    return null
  }
}

/**
 * Valeur de `login_hint` pour préremplir l'identifiant sur la page de MAS (`mxid:@nom:serveur`).
 * Le nom du serveur est le domaine du homeserver ; si le déploiement utilise un autre nom, MAS ignore
 * simplement l'indication et la personne saisit son identifiant.
 */
export function loginHintFor(username: string): string {
  return `mxid:@${username}:${new URL(getConfig().homeserverUrl).hostname}`
}

export function forgetJoinToken(): void {
  try {
    sessionStorage.removeItem(TOKEN_KEY)
  } catch {
    // rien à effacer
  }
}

/** Prénom saisi à l'inscription, à appliquer au compte après la première connexion. */
export function rememberDisplayName(username: string, displayName: string): void {
  try {
    nameStore().setItem(NAME_KEY, JSON.stringify({ username, displayName }))
  } catch {
    // le nom affiché restera l'identifiant
  }
}

interface NameClient {
  getUserId(): string | null
  setDisplayName(name: string): Promise<unknown>
}

/**
 * Applique le prénom mémorisé, une seule fois, si la session est bien celle du compte créé.
 * Au mieux : un échec laisse l'identifiant comme nom affiché, sans bloquer la personne.
 */
export async function applyPendingDisplayName(client: NameClient): Promise<void> {
  let raw: string | null = null
  try {
    raw = nameStore().getItem(NAME_KEY)
  } catch {
    return
  }
  if (!raw) return
  let pending: { username?: unknown; displayName?: unknown }
  try {
    pending = JSON.parse(raw)
  } catch {
    nameStore().removeItem(NAME_KEY)
    return
  }
  const localpart = client.getUserId()?.replace(/^@/, '').split(':')[0]
  if (!localpart || localpart !== pending.username) return
  nameStore().removeItem(NAME_KEY)
  if (typeof pending.displayName !== 'string' || !pending.displayName) return
  try {
    await client.setDisplayName(pending.displayName)
  } catch (e) {
    console.warn('Prénom non enregistré', e)
  }
}
