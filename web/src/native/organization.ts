// Organisation de l'appli native : elle vient du lien d'invitation, pas d'une configuration embarquée.
// Mémorisée en localStorage (comme la session) : `{ host, scheme, config }`, la config ayant été validée.
import { parseConfig, type AppConfig } from '../matrix/config'
import { parseOrgHost, type OrgHost } from './orgHost'

const KEY = 'causette.organization'

export interface StoredOrganization {
  /** Domaine de l'organisation, avec son port éventuel (`chat.asso.org`, `localhost:8081` en dev). */
  host: string
  scheme: 'http' | 'https'
  config: AppConfig
}

export class OrganizationError extends Error {}

export function loadOrganization(): StoredOrganization | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const stored = JSON.parse(raw) as { host?: unknown }
    // Tout est revalidé : une valeur altérée n'est jamais utilisée telle quelle.
    const org = typeof stored.host === 'string' ? parseOrgHost(stored.host) : null
    if (!org) return null
    return { host: org.host, scheme: org.scheme, config: parseConfig((stored as StoredOrganization).config) }
  } catch {
    return null
  }
}

export function saveOrganization(org: StoredOrganization): void {
  localStorage.setItem(KEY, JSON.stringify(org))
}

/** Domaine affiché sur l'écran « Rejoindre » : celui de l'organisation en natif, celui de la page sur le web. */
export function organizationDomain(native: boolean): string {
  return native ? (loadOrganization()?.host ?? window.location.host) : window.location.host
}

/** Une organisation en https ne peut pas pointer vers des services en http (seul le dev en localhost le fait). */
function requireSecureServices(config: AppConfig): void {
  for (const url of [config.homeserverUrl, config.escrowUrl, config.accueilUrl]) {
    let protocol: string
    try {
      protocol = new URL(url).protocol
    } catch {
      throw new OrganizationError('Adresse de service invalide.')
    }
    if (protocol !== 'https:') throw new OrganizationError('Adresse de service non sécurisée.')
  }
}

/**
 * Charge `<schéma>://<host>/config.json` (https, http pour localhost en dev) avec la validation de
 * `parseConfig`. Pas de repli sur des valeurs par défaut, pas de redirection suivie : le domaine affiché
 * à la personne est bien celui qui a répondu.
 */
export async function fetchOrganization(
  org: OrgHost,
  fetchFn: typeof fetch = fetch,
  timeoutMs = 8000,
): Promise<StoredOrganization> {
  let response: Response
  try {
    response = await fetchFn(`${org.scheme}://${org.host}/config.json`, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new OrganizationError('Organisation injoignable.')
  }
  if (!response.ok) throw new OrganizationError(`Configuration indisponible (${response.status}).`)
  let config: AppConfig
  try {
    config = parseConfig(await response.json())
    if (org.scheme === 'https') requireSecureServices(config)
  } catch (e) {
    throw e instanceof OrganizationError ? e : new OrganizationError('Configuration invalide.')
  }
  // Un logo donné par un chemin (`/themes/…`) est servi par le domaine de l'organisation, pas par la coque de l'appli.
  const organization = config.organization
  if (organization) {
    for (const key of ['logoUrl', 'logoDarkUrl'] as const) {
      const logo = organization[key]
      if (logo?.startsWith('/') && !logo.startsWith('//')) organization[key] = `${org.scheme}://${org.host}${logo}`
    }
  }
  return { host: org.host, scheme: org.scheme, config }
}
