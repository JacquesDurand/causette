// Liens de l'appli native : domaine produit (réglage au build), lien d'invitation, retour de MAS.
// Module pur (aucun accès au DOM ni à Capacitor) : tout est testé dans links.test.ts.
import { parseOrgHost, parseToken, type OrgHost } from './orgHost'

export interface ProductUrl {
  /** `https://causette.example` ou `http://localhost:8082` (dev), sans barre finale. */
  origin: string
  scheme: 'http' | 'https'
  hostname: string
}

/**
 * Valide le domaine produit : une origine seule. `https` avec un nom de domaine, ou `http` pour
 * `localhost` (dev uniquement, non vérifiable par Android).
 */
export function parseProductUrl(value: string): ProductUrl {
  const invalid = () =>
    new Error(`Domaine produit invalide : « ${value} » (attendu : https://domaine, ou http://localhost:port en dev).`)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw invalid()
  }
  const org = parseOrgHost(url.host)
  const plain = url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password
  const schemeOk = url.protocol === 'https:' ? org?.scheme === 'https' : url.protocol === 'http:' && url.hostname === 'localhost'
  if (!org || !plain || !schemeOk) throw invalid()
  return { origin: url.origin, scheme: org.scheme, hostname: org.hostname }
}

/** `client_uri` déclaré à MAS : le domaine produit. */
export function clientUri(product: ProductUrl): string {
  return `${product.origin}/`
}

export type ReturnMode = 'applink' | 'scheme'

/** Lien d'appli https pour un domaine produit https (vérifiable) ; schéma inversé en dev (http, non vérifiable). */
export function defaultReturnMode(product: ProductUrl): ReturnMode {
  return product.scheme === 'https' ? 'applink' : 'scheme'
}

/** `causette.example` donne `example.causette` : le schéma que MAS associe à ce `client_uri`. */
export function reversedDomain(hostname: string): string {
  return hostname.split('.').reverse().join('.')
}

/** Adresse de retour de MAS : lien d'appli `https://<domaine>/oauth/retour`, ou repli `<domaine inversé>:/oauth/retour`. */
export function redirectUri(product: ProductUrl, mode: ReturnMode = defaultReturnMode(product)): string {
  return mode === 'applink' ? `${product.origin}/oauth/retour` : `${reversedDomain(product.hostname)}:/oauth/retour`
}

/**
 * Paramètres (`code=…&state=…`) d'un retour de MAS, ou null si l'adresse n'est pas le retour attendu.
 * Le code d'autorisation n'est jamais journalisé.
 */
export function oauthReturnParams(url: string, redirect: string): string | null {
  if (!url.startsWith(redirect)) return null
  const rest = url.slice(redirect.length)
  return rest.startsWith('#') || rest.startsWith('?') ? rest.slice(1) : null
}

export interface Invitation {
  org: OrgHost
  token: string
}

/**
 * Lit un lien d'invitation `<domaine-produit>/rejoindre/<domaine-de-l-organisation>#t=<jeton>`.
 * Null si l'origine n'est pas le domaine produit, si le chemin a autre chose qu'un domaine, ou si le
 * domaine ou le jeton sont invalides (mêmes règles que la page de repli du site, `orgHost.ts`).
 */
export function parseInvitationLink(link: string, product: ProductUrl): Invitation | null {
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return null
  }
  if (url.origin !== product.origin || url.username || url.password || url.search) return null
  const m = /^\/rejoindre\/([^/]+)$/.exec(url.pathname)
  if (!m) return null
  const org = parseOrgHost(m[1])
  const token = parseToken(url.hash)
  return org && token ? { org, token } : null
}
