// Connexion OIDC dans la coque native : la page de MAS s'ouvre dans le navigateur système
// (Custom Tab) et MAS rappelle l'appli par un lien d'appli https (repli : schéma inversé du domaine produit).
import { Browser } from '@capacitor/browser'
import { IS_NATIVE } from './platform'

/** Ouvre la page de connexion : navigateur système en natif, redirection de la page sur le web. */
export async function openAuthorizationUrl(url: string): Promise<void> {
  if (IS_NATIVE) await Browser.open({ url })
  else window.location.href = url
}
