// Connexion OIDC dans la coque native : la page de MAS s'ouvre dans le navigateur système
// (Custom Tab) et MAS rappelle l'appli par le schéma personnalisé.
import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { IS_NATIVE, NATIVE_REDIRECT_URI } from './platform'

/** Ouvre la page de connexion : navigateur système en natif, redirection de la page sur le web. */
export async function openAuthorizationUrl(url: string): Promise<void> {
  if (IS_NATIVE) await Browser.open({ url })
  else window.location.href = url
}

/**
 * Extrait la partie après « # » (ou « ? ») d'un retour de MAS, ou null si l'adresse n'est pas le retour attendu.
 * Le code d'autorisation n'est jamais journalisé.
 */
export function callbackParams(url: string): string | null {
  if (!url.startsWith(NATIVE_REDIRECT_URI)) return null
  const rest = url.slice(NATIVE_REDIRECT_URI.length)
  return rest.startsWith('#') || rest.startsWith('?') ? rest.slice(1) : null
}

/**
 * Natif : à la réception du retour de MAS, place les paramètres dans le fragment de la page
 * (là où `isLoginCallback`/`completeLogin` les lisent sur le web) puis recharge, comme le ferait
 * la redirection du navigateur. Sans effet sur le web.
 */
export function listenForLoginCallback(): void {
  if (!IS_NATIVE) return
  void App.addListener('appUrlOpen', ({ url }) => {
    const params = callbackParams(url)
    if (params === null) return
    void Browser.close().catch(() => {}) // iOS : ferme la feuille Safari ; sans effet sur Android
    window.location.replace(`${window.location.pathname}#${params}`)
    window.location.reload()
  })
}
