// Démarrage de la coque native : lien de lancement, liens reçus pendant que l'appli tourne, organisation.
import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { setConfig } from '../matrix/config'
import { handleLink, defaultDeps, type LinkResult, type Notice } from './linkHandler'
import { parseOrgHost } from './orgHost'
import { fetchOrganization, loadOrganization, saveOrganization, type StoredOrganization } from './organization'
import { NATIVE_REDIRECT_URI, PRODUCT } from './platform'

const NOTICE_KEY = 'causette.nativeNotice'
const LAUNCH_KEY = 'causette.launchUrlHandled'

export type NativeStart = { kind: 'app' } | { kind: 'no-organization' } | { kind: 'notice'; notice: Notice }

const deps = () => defaultDeps(PRODUCT!, NATIVE_REDIRECT_URI)

async function sha256(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * `getLaunchUrl` renvoie toujours le lien de lancement de l'activité, même après un rechargement de la page
 * (déconnexion, retour de MAS) : on retient une empreinte du lien déjà traité, le temps de vie du processus
 * (sessionStorage), pour ne pas le rejouer. Aucun jeton n'est conservé, seulement son empreinte.
 */
async function takeLaunchUrl(): Promise<string | null> {
  const launch = (await App.getLaunchUrl())?.url
  if (!launch) return null
  const digest = await sha256(launch)
  if (sessionStorage.getItem(LAUNCH_KEY) === digest) return null
  sessionStorage.setItem(LAUNCH_KEY, digest)
  return launch
}

function takeNotice(): Notice | null {
  const raw = sessionStorage.getItem(NOTICE_KEY)
  sessionStorage.removeItem(NOTICE_KEY)
  try {
    return raw ? (JSON.parse(raw) as Notice) : null
  } catch {
    return null
  }
}

/** Lien reçu pendant que l'appli tourne : on prépare l'état puis on recharge, comme pour un lancement. */
function listenForLinks(): void {
  void App.addListener('appUrlOpen', ({ url }) => {
    void (async () => {
      const result: LinkResult = await handleLink(url, deps())
      if (result.kind === 'ignored') return
      void Browser.close().catch(() => {}) // iOS : ferme la feuille Safari ; sans effet sur Android
      if (result.kind === 'notice') sessionStorage.setItem(NOTICE_KEY, JSON.stringify(result.notice))
      const target = result.kind === 'navigate' ? result.url : '/'
      const samePage = new URL(target, window.location.href).pathname === window.location.pathname
      window.location.replace(target)
      // Même page, seul le fragment change : pas de rechargement automatique, on le force. Sinon la navigation
      // charge déjà la page (un reload() immédiat l'annulerait).
      if (samePage) window.location.reload()
    })()
  })
}

/** Au mieux : met à jour la configuration mémorisée pour le prochain lancement. */
async function refreshOrganization(org: StoredOrganization): Promise<void> {
  const host = parseOrgHost(org.host)
  if (!host) return
  try {
    const fresh = await fetchOrganization(host)
    if (JSON.stringify(fresh.config) !== JSON.stringify(org.config)) saveOrganization(fresh)
  } catch {
    // hors ligne ou serveur indisponible : on garde la configuration mémorisée
  }
}

export async function startNative(): Promise<NativeStart> {
  listenForLinks()
  let notice = takeNotice()

  const launch = await takeLaunchUrl()
  if (launch) {
    const result = await handleLink(launch, deps())
    if (result.kind === 'navigate') history.replaceState(null, '', result.url)
    else if (result.kind === 'notice') notice = result.notice
  }
  if (notice) return { kind: 'notice', notice }

  const organization = loadOrganization()
  if (!organization) return { kind: 'no-organization' }
  setConfig(organization.config)
  void refreshOrganization(organization)
  return { kind: 'app' }
}
