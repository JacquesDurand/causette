import { describe, expect, it, vi } from 'vitest'
import { handleLink, type LinkDeps } from './linkHandler'
import { parseProductUrl, redirectUri } from './links'
import { OrganizationError, type StoredOrganization } from './organization'

const product = parseProductUrl('https://causette.example')

const org = (host: string, name = 'Association'): StoredOrganization => ({
  host,
  scheme: 'https',
  config: { homeserverUrl: `https://matrix.${host}`, escrowUrl: `https://e.${host}`, accueilUrl: `https://a.${host}`, organization: { name } },
})

function makeDeps(over: Partial<LinkDeps> = {}) {
  const saved: StoredOrganization[] = []
  const deps: LinkDeps = {
    product,
    redirectUri: redirectUri(product),
    hasSession: () => false,
    loadOrganization: () => null,
    saveOrganization: (o) => void saved.push(o),
    fetchOrganization: vi.fn(async (o) => org(o.host)),
    ...over,
  }
  return { deps, saved }
}

const INVITE = 'https://causette.example/rejoindre/chat.asso.org#t=tok_EN-1'

describe('handleLink : invitation', () => {
  it('charge la config de l’organisation, la mémorise puis ouvre « Rejoindre » avec le jeton', async () => {
    const { deps, saved } = makeDeps()
    expect(await handleLink(INVITE, deps)).toEqual({ kind: 'navigate', url: '/rejoindre#t=tok_EN-1' })
    expect(deps.fetchOrganization).toHaveBeenCalledWith(expect.objectContaining({ host: 'chat.asso.org', scheme: 'https' }))
    expect(saved).toEqual([org('chat.asso.org')])
  })

  it('une organisation injoignable ou invalide : message, rien de mémorisé', async () => {
    const { deps, saved } = makeDeps({
      fetchOrganization: vi.fn(async () => {
        throw new OrganizationError('Configuration invalide.')
      }),
    })
    expect(await handleLink(INVITE, deps)).toEqual({ kind: 'notice', notice: { kind: 'unreachable', host: 'chat.asso.org' } })
    expect(saved).toEqual([])
  })

  it('un lien du domaine produit mal formé : « lien non valable » sans requête réseau', async () => {
    const { deps } = makeDeps()
    const bad = 'https://causette.example/rejoindre/10.0.0.1#t=abc'
    expect(await handleLink(bad, deps)).toEqual({ kind: 'notice', notice: { kind: 'invalid-link' } })
    expect(await handleLink('https://causette.example/rejoindre/chat.asso.org', deps)).toEqual({
      kind: 'notice',
      notice: { kind: 'invalid-link' },
    })
    expect(deps.fetchOrganization).not.toHaveBeenCalled()
  })

  it('un lien d’une autre origine est ignoré', async () => {
    const { deps } = makeDeps()
    expect(await handleLink('https://autre.example/rejoindre/chat.asso.org#t=abc', deps)).toEqual({ kind: 'ignored' })
  })

  it('autre organisation sans session : on change d’organisation', async () => {
    const { deps, saved } = makeDeps({ loadOrganization: () => org('vieille.asso.org') })
    expect((await handleLink(INVITE, deps)).kind).toBe('navigate')
    expect(saved[0].host).toBe('chat.asso.org')
  })

  it('autre organisation avec une session ouverte : message clair, aucune bascule', async () => {
    const { deps, saved } = makeDeps({ loadOrganization: () => org('vieille.asso.org', 'Vieille asso'), hasSession: () => true })
    expect(await handleLink(INVITE, deps)).toEqual({
      kind: 'notice',
      notice: { kind: 'other-organization', current: { name: 'Vieille asso', host: 'vieille.asso.org' }, requested: 'chat.asso.org' },
    })
    expect(deps.fetchOrganization).not.toHaveBeenCalled()
    expect(saved).toEqual([])
  })

  it('même organisation avec une session : la page « Rejoindre » s’ouvre', async () => {
    const { deps } = makeDeps({ loadOrganization: () => org('chat.asso.org'), hasSession: () => true })
    expect((await handleLink(INVITE, deps)).kind).toBe('navigate')
  })
})

describe('handleLink : retour de MAS', () => {
  it('place les paramètres dans le fragment de « / » (jamais sur /rejoindre)', async () => {
    const { deps } = makeDeps()
    expect(await handleLink('https://causette.example/oauth/retour#code=c&state=s', deps)).toEqual({
      kind: 'navigate',
      url: '/#code=c&state=s',
    })
  })

  it('un retour sans paramètre est ignoré', async () => {
    const { deps } = makeDeps()
    expect(await handleLink('https://causette.example/oauth/retour', deps)).toEqual({ kind: 'ignored' })
  })
})
