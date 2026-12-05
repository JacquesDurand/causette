import { IS_NATIVE, NATIVE_CLIENT_URI, NATIVE_REDIRECT_URI } from '../native/platform'

export interface OrganizationConfig {
  name: string
  logoUrl?: string
}

export interface ThemeConfig {
  accent?: string
  accentContrast?: string
}

export interface AppConfig {
  homeserverUrl: string
  escrowUrl: string
  accueilUrl: string
  /** Domaine produit (liens d'invitation `<productUrl>/rejoindre/<domaine>#t=…`) ; absent : lien direct vers le client web. */
  productUrl?: string
  organization?: OrganizationConfig
  theme?: ThemeConfig
}

export const REDIRECT_URI = IS_NATIVE ? NATIVE_REDIRECT_URI : `${window.location.origin}/`
/** Adresse de l'appli déclarée à MAS : le domaine produit en natif, l'origine du client web sinon. */
export const CLIENT_URI = IS_NATIVE ? NATIVE_CLIENT_URI : `${window.location.origin}/`
export const APP_NAME = 'Causette'

/** Valeurs utilisées en dev quand /config.json est absent (comportement actuel conservé). */
const FALLBACK_CONFIG: AppConfig = {
  homeserverUrl: import.meta.env.VITE_HOMESERVER_URL ?? 'http://localhost:8008',
  escrowUrl: import.meta.env.VITE_ESCROW_URL ?? 'http://localhost:8090',
  accueilUrl: import.meta.env.VITE_ACCUEIL_URL ?? 'http://localhost:8091',
}

let current: AppConfig = FALLBACK_CONFIG

/** Configuration chargée au démarrage. À n'appeler qu'après `loadConfig()`. */
export function getConfig(): AppConfig {
  return current
}

/** Natif : l'organisation vient du lien d'invitation, pas d'un /config.json embarqué. */
export function setConfig(config: AppConfig): void {
  current = config
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Configuration invalide : le champ « ${field} » doit être une chaîne de caractères non vide.`)
  }
  return value
}

/** Valide un objet déjà désérialisé. Lève une Error au message clair (en français). */
export function parseConfig(raw: unknown): AppConfig {
  if (!isRecord(raw)) throw new Error('Configuration invalide : un objet JSON est attendu.')

  const config: AppConfig = {
    homeserverUrl: requireString(raw.homeserverUrl, 'homeserverUrl'),
    escrowUrl: requireString(raw.escrowUrl, 'escrowUrl'),
    accueilUrl: requireString(raw.accueilUrl, 'accueilUrl'),
  }

  if (raw.productUrl !== undefined) config.productUrl = requireString(raw.productUrl, 'productUrl')

  if (raw.organization !== undefined) {
    if (!isRecord(raw.organization)) throw new Error('Configuration invalide : le champ « organization » doit être un objet.')
    config.organization = { name: requireString(raw.organization.name, 'organization.name') }
    if (raw.organization.logoUrl !== undefined) {
      config.organization.logoUrl = requireString(raw.organization.logoUrl, 'organization.logoUrl')
    }
  }

  if (raw.theme !== undefined) {
    if (!isRecord(raw.theme)) throw new Error('Configuration invalide : le champ « theme » doit être un objet.')
    config.theme = {}
    if (raw.theme.accent !== undefined) config.theme.accent = requireString(raw.theme.accent, 'theme.accent')
    if (raw.theme.accentContrast !== undefined) {
      config.theme.accentContrast = requireString(raw.theme.accentContrast, 'theme.accentContrast')
    }
  }

  return config
}

/**
 * Charge /config.json au démarrage.
 * - fichier absent (404, ou réponse non-JSON : repli SPA de Vite) → valeurs par défaut en dev seulement, erreur en production ;
 * - erreur réseau, autre erreur HTTP, JSON invalide ou schéma invalide → Error avec message clair.
 */
export async function loadConfig(url = '/config.json'): Promise<AppConfig> {
  let response: Response
  try {
    response = await fetch(url, { cache: 'no-store' })
  } catch {
    throw new Error(`Impossible de joindre ${url}.`)
  }

  const isJson = response.headers.get('content-type')?.includes('json') ?? false
  const missing = response.status === 404 || (response.ok && !isJson)
  if (missing) {
    if (!import.meta.env.DEV) throw new Error(`${url} est absent ou n’est pas un JSON (statut ${response.status}).`)
    console.warn(`${url} introuvable : valeurs de configuration par défaut utilisées.`)
    current = FALLBACK_CONFIG
    return current
  }
  if (!response.ok) throw new Error(`Impossible de charger la configuration (${response.status}).`)

  let raw: unknown
  try {
    raw = await response.json()
  } catch {
    throw new Error('Configuration invalide : le fichier n’est pas un JSON valide.')
  }

  current = parseConfig(raw)
  return current
}
