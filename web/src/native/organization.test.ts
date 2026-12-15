import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchOrganization, loadOrganization, organizationDomain, OrganizationError, saveOrganization } from './organization'
import { parseOrgHost } from './orgHost'

const GOOD = {
  homeserverUrl: 'https://matrix.asso.org',
  escrowUrl: 'https://sequestre.asso.org',
  accueilUrl: 'https://accueil.asso.org',
  organization: { name: 'Mon association' },
}
const org = parseOrgHost('chat.asso.org')!

function respond(body: unknown, init: ResponseInit = {}) {
  return vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status: 200, ...init })) as unknown as typeof fetch
}

describe('fetchOrganization', () => {
  it('charge https://<domaine>/config.json et valide comme parseConfig', async () => {
    const f = respond(GOOD)
    expect(await fetchOrganization(org, f)).toEqual({ host: 'chat.asso.org', scheme: 'https', config: GOOD })
    expect(f).toHaveBeenCalledWith('https://chat.asso.org/config.json', expect.objectContaining({ cache: 'no-store', redirect: 'error' }))
  })

  it('résout un logo donné par un chemin sur le domaine de l’organisation, pas sur celui de l’appli', async () => {
    const withLogo = (logoUrl: string) => respond({ ...GOOD, organization: { name: 'A', logoUrl } })
    expect((await fetchOrganization(org, withLogo('/themes/logo.svg'))).config.organization?.logoUrl).toBe(
      'https://chat.asso.org/themes/logo.svg',
    )
    expect((await fetchOrganization(org, withLogo('https://cdn.asso.org/l.svg'))).config.organization?.logoUrl).toBe(
      'https://cdn.asso.org/l.svg',
    )
  })

  it('résout aussi la variante sombre du logo sur le domaine de l’organisation', async () => {
    const cfg = await fetchOrganization(
      org,
      respond({ ...GOOD, organization: { name: 'A', logoUrl: '/l.svg', logoDarkUrl: '/l-sombre.svg' } }),
    )
    expect(cfg.config.organization?.logoDarkUrl).toBe('https://chat.asso.org/l-sombre.svg')
  })

  it('http seulement pour localhost / 127.0.0.1 (dev)', async () => {
    const f = respond({ ...GOOD, homeserverUrl: 'http://localhost:8008', escrowUrl: 'http://localhost:8090', accueilUrl: 'http://localhost:8091' })
    await fetchOrganization(parseOrgHost('localhost:8081')!, f)
    expect(f).toHaveBeenCalledWith('http://localhost:8081/config.json', expect.anything())
  })

  it.each([
    ['champ manquant', { ...GOOD, escrowUrl: undefined }],
    ['pas un objet', ['x']],
    ['service en http chez une organisation https', { ...GOOD, homeserverUrl: 'http://matrix.asso.org' }],
    ['service avec une adresse invalide', { ...GOOD, accueilUrl: 'pas une adresse' }],
  ])('refuse une configuration invalide : %s', async (_nom, body) => {
    await expect(fetchOrganization(org, respond(body))).rejects.toBeInstanceOf(OrganizationError)
  })

  it('refuse un JSON invalide, une erreur HTTP et une erreur réseau, sans repli par défaut', async () => {
    const notJson = vi.fn(async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch
    await expect(fetchOrganization(org, notJson)).rejects.toBeInstanceOf(OrganizationError)
    await expect(fetchOrganization(org, respond(GOOD, { status: 404 }))).rejects.toBeInstanceOf(OrganizationError)
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch
    await expect(fetchOrganization(org, down)).rejects.toBeInstanceOf(OrganizationError)
  })
})

describe('organisation mémorisée', () => {
  beforeEach(() => localStorage.clear())

  it('se relit telle qu’enregistrée, et affiche le domaine de l’organisation en natif', () => {
    saveOrganization({ host: 'chat.asso.org', scheme: 'https', config: GOOD })
    expect(loadOrganization()).toEqual({ host: 'chat.asso.org', scheme: 'https', config: GOOD })
    expect(organizationDomain(true)).toBe('chat.asso.org')
    expect(organizationDomain(false)).toBe(window.location.host)
  })

  it('une valeur altérée ou invalide n’est jamais utilisée', () => {
    localStorage.setItem('causette.organization', JSON.stringify({ host: 'https://evil.example/x', scheme: 'https', config: GOOD }))
    expect(loadOrganization()).toBeNull()
    localStorage.setItem('causette.organization', JSON.stringify({ host: 'chat.asso.org', scheme: 'https', config: { homeserverUrl: 1 } }))
    expect(loadOrganization()).toBeNull()
    localStorage.setItem('causette.organization', '{pas du json')
    expect(loadOrganization()).toBeNull()
  })

  it('le schéma est déduit du domaine, pas de la valeur stockée', () => {
    localStorage.setItem('causette.organization', JSON.stringify({ host: 'chat.asso.org', scheme: 'http', config: GOOD }))
    expect(loadOrganization()?.scheme).toBe('https')
  })
})
