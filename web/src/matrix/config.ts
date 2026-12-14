import { IS_NATIVE, NATIVE_CLIENT_URI, NATIVE_REDIRECT_URI } from '../native/platform'
import { parseColor } from '../ui/theme'

export interface OrganizationConfig {
  name: string
  logoUrl?: string
  /** Variante du logo pour le mode sombre (facultative). */
  logoDarkUrl?: string
}

/** Couleurs d'un thème pour un mode (clair ou sombre) : `#rgb`, `#rrggbb` ou `rgb(r, g, b)`. */
export interface ThemePalette {
  /** Fond de la page. */
  bg?: string
  /** Surface : barre latérale, en-têtes, boîtes de dialogue. */
  panel?: string
  /** Texte principal. */
  text?: string
  /** Texte secondaire. */
  muted?: string
  accent?: string
  /** Texte posé sur l'accent (boutons, pastilles). Blanc par défaut en clair. */
  accentContrast?: string
}

/** Piles de polices système proposées (aucune police n'est chargée). */
export const THEME_FONTS = ['system', 'humanist', 'geometric', 'serif'] as const
export type ThemeFont = (typeof THEME_FONTS)[number]

export interface ThemeConfig extends Pick<ThemePalette, 'accent' | 'accentContrast'> {
  /** `accent` et `accentContrast` à la racine valent pour les deux modes (ancien format, toujours valide). */
  font?: ThemeFont
  light?: ThemePalette
  dark?: ThemePalette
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

const PALETTE_KEYS = ['bg', 'panel', 'text', 'muted', 'accent', 'accentContrast'] as const

/** Une couleur invalide n'empêche jamais de démarrer : elle est ignorée et signalée dans la console. */
function parsePalette(raw: Record<string, unknown>, path: string): ThemePalette {
  const palette: ThemePalette = {}
  for (const key of PALETTE_KEYS) {
    const value = raw[key]
    if (value === undefined) continue
    if (typeof value === 'string' && parseColor(value) !== null) palette[key] = value.trim()
    else console.warn(`Thème : couleur « ${path}${key} » invalide, valeur par défaut conservée.`)
  }
  return palette
}

function parseTheme(raw: Record<string, unknown>): ThemeConfig {
  const theme: ThemeConfig = {}
  const { accent, accentContrast } = parsePalette(raw, 'theme.')
  if (typeof accent === 'string') theme.accent = accent
  if (typeof accentContrast === 'string') theme.accentContrast = accentContrast

  if (raw.font !== undefined) {
    if (typeof raw.font === 'string' && (THEME_FONTS as readonly string[]).includes(raw.font)) {
      theme.font = raw.font as ThemeFont
    } else {
      console.warn(`Thème : police « theme.font » invalide (valeurs : ${THEME_FONTS.join(', ')}), police par défaut conservée.`)
    }
  }

  for (const mode of ['light', 'dark'] as const) {
    const value = raw[mode]
    if (value === undefined) continue
    if (isRecord(value)) theme[mode] = parsePalette(value, `theme.${mode}.`)
    else console.warn(`Thème : « theme.${mode} » doit être un objet, valeurs par défaut conservées.`)
  }
  return theme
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
    if (raw.organization.logoDarkUrl !== undefined) {
      config.organization.logoDarkUrl = requireString(raw.organization.logoDarkUrl, 'organization.logoDarkUrl')
    }
  }

  if (raw.theme !== undefined) {
    if (!isRecord(raw.theme)) throw new Error('Configuration invalide : le champ « theme » doit être un objet.')
    config.theme = parseTheme(raw.theme)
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
