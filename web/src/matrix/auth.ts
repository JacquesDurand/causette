// Connexion OIDC native via Matrix Authentication Service (MAS).
// L'utilisateur saisit ses identifiants sur la page de MAS ; l'appli ne voit jamais le mot de passe.
import { createClient, OAuth2, type ValidatedAuthMetadata } from 'matrix-js-sdk'
import { APP_NAME, CLIENT_URI, getConfig, REDIRECT_URI } from './config'
import { IS_NATIVE } from '../native/platform'
import { openAuthorizationUrl } from '../native/login'
import { saveSession, type StoredSession } from './session'

if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate())
}

const PENDING_KEY = 'causette.pendingLogin'
// Natif : le client enregistré est lié à la redirect_uri (donc au domaine produit) ; si elle change, on en enregistre un autre.
const clientIdKey = (issuer: string) =>
  IS_NATIVE ? `causette.clientId.native.${issuer}.${REDIRECT_URI}` : `causette.clientId.${issuer}`

// Une connexion commencée doit se terminer dans les 10 minutes.
const PENDING_TTL_MS = 10 * 60 * 1000

interface PendingLogin {
  state: string
  clientId: string
  deviceId: string
  codeVerifier: string
  /** Échéance (ms depuis 1970) : au-delà, le retour de MAS est refusé. */
  expiresAt?: number
}

// Natif : Android peut arrêter le processus pendant la saisie dans le navigateur (sessionStorage perdu),
// l'état de la connexion en cours est donc en localStorage. Il est supprimé dès qu'il est lu.
const pendingStore = () => (IS_NATIVE ? localStorage : sessionStorage)

async function getAuthMetadata(): Promise<ValidatedAuthMetadata> {
  return createClient({ baseUrl: getConfig().homeserverUrl }).getAuthMetadata()
}

async function getOrRegisterClientId(metadata: ValidatedAuthMetadata): Promise<string> {
  const cached = localStorage.getItem(clientIdKey(metadata.issuer))
  if (cached) return cached
  const clientId = await OAuth2.registerClient(metadata, {
    client_name: APP_NAME,
    client_uri: CLIENT_URI,
    redirect_uris: [REDIRECT_URI],
    application_type: IS_NATIVE ? 'native' : 'web',
  })
  localStorage.setItem(clientIdKey(metadata.issuer), clientId)
  return clientId
}

/** Redirige vers la page de connexion de MAS. */
export async function startLogin(loginHint?: string): Promise<void> {
  const metadata = await getAuthMetadata()
  const clientId = await getOrRegisterClientId(metadata)
  const oauth = new OAuth2(metadata, { clientId })
  const state = crypto.randomUUID()
  const pending: PendingLogin = { state, ...oauth.context, expiresAt: Date.now() + PENDING_TTL_MS }
  pendingStore().setItem(PENDING_KEY, JSON.stringify(pending))
  const url = new URL(await oauth.generateAuthorizationCodeGrantUrl(state, REDIRECT_URI, 'fragment'))
  // Le SDK ne gère pas login_hint (OIDC Core) : MAS préremplit l'identifiant avec `mxid:@nom:serveur`.
  if (loginHint) url.searchParams.set('login_hint', loginHint)
  await openAuthorizationUrl(url.toString())
}

/** Indique si l'URL courante est un retour de la page de connexion. */
export function isLoginCallback(): boolean {
  const p = new URLSearchParams(window.location.hash.slice(1))
  return p.has('state') && (p.has('code') || p.has('error'))
}

/** Termine la connexion après le retour de MAS et enregistre la session. */
export async function completeLogin(): Promise<StoredSession> {
  const params = new URLSearchParams(window.location.hash.slice(1))
  history.replaceState(null, '', window.location.pathname)

  // L'état de la connexion en cours ne sert qu'une fois, succès ou non.
  const raw = pendingStore().getItem(PENDING_KEY)
  pendingStore().removeItem(PENDING_KEY)

  const error = params.get('error')
  if (error) throw new Error(error === 'access_denied' ? 'Connexion annulée.' : `Erreur de connexion : ${error}`)

  const pending = raw ? (JSON.parse(raw) as PendingLogin) : null
  if (!pending || pending.state !== params.get('state') || (pending.expiresAt !== undefined && pending.expiresAt < Date.now())) {
    throw new Error('La connexion a expiré, merci de réessayer.')
  }

  const metadata = await getAuthMetadata()
  const oauth = new OAuth2(metadata, pending)
  const tokens = await oauth.completeAuthorizationCodeGrant(params.get('code')!, REDIRECT_URI)

  const whoami = await createClient({ baseUrl: getConfig().homeserverUrl, accessToken: tokens.access_token }).whoami()
  const session: StoredSession = {
    userId: whoami.user_id,
    deviceId: whoami.device_id ?? pending.deviceId,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    clientId: pending.clientId,
  }
  saveSession(session)
  return session
}
