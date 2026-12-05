import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AccueilError,
  cancelInvitation,
  checkIsAdmin,
  createInvitation,
  invitationLink,
  listInvitations,
  listMembers,
  organizationSlug,
  removeMember,
} from './admin'

function mockFetch(status: number, body?: unknown) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response(body === undefined ? null : JSON.stringify(body), { status }),
  )
}

afterEach(() => vi.restoreAllMocks())

describe('accueil/admin', () => {
  it('liste les invitations avec le jeton Matrix, les plus récentes d’abord', async () => {
    const spy = mockFetch(200, {
      invitations: [
        { id: 'a', created_by: '@x:t', created_at: 10, expires_at: 20 },
        { id: 'b', created_by: '@x:t', created_at: 30, expires_at: 40 },
      ],
    })
    const list = await listInvitations('tok')
    expect(list.map((i) => i.id)).toEqual(['b', 'a'])
    expect(list[0]).toEqual({ id: 'b', createdAt: 30, expiresAt: 40 })
    const [url, init] = spy.mock.calls[0]
    expect(url).toBe('http://localhost:8091/v1/invitations')
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer tok')
  })

  it('crée une invitation (POST) et renvoie le jeton', async () => {
    const spy = mockFetch(201, { id: 'i', token: 'secret', created_at: 1, expires_at: 2 })
    expect(await createInvitation('tok')).toEqual({ id: 'i', token: 'secret', createdAt: 1, expiresAt: 2 })
    expect(spy.mock.calls[0][1]!.method).toBe('POST')
  })

  it('annule une invitation (DELETE)', async () => {
    const spy = mockFetch(204)
    await cancelInvitation('tok', 'a/b')
    expect(spy.mock.calls[0][0]).toBe('http://localhost:8091/v1/invitations/a%2Fb')
    expect(spy.mock.calls[0][1]!.method).toBe('DELETE')
  })

  it('liste les membres avec le jeton Matrix', async () => {
    const spy = mockFetch(200, {
      members: [{ user_id: '@marie:t', username: 'marie', display_name: 'Marie Dupont', admin: true }],
    })
    expect(await listMembers('tok')).toEqual([
      { userId: '@marie:t', username: 'marie', displayName: 'Marie Dupont', admin: true },
    ])
    expect(spy.mock.calls[0][0]).toBe('http://localhost:8091/v1/members')
    expect((spy.mock.calls[0][1]!.headers as Record<string, string>).Authorization).toBe('Bearer tok')
  })

  it('retire un membre (DELETE, identifiant encodé)', async () => {
    const spy = mockFetch(204)
    await removeMember('tok', 'a/b')
    expect(spy.mock.calls[0][0]).toBe('http://localhost:8091/v1/members/a%2Fb')
    expect(spy.mock.calls[0][1]!.method).toBe('DELETE')
  })

  it('expose le code d’erreur d’un retrait refusé', async () => {
    mockFetch(409, { error: 'cannot_remove_self' })
    await expect(removeMember('tok', 'moi')).rejects.toMatchObject({ status: 409, code: 'cannot_remove_self' })
  })

  it('expose le statut et le code d’erreur du service', async () => {
    mockFetch(403, { error: 'forbidden' })
    await expect(listInvitations('tok')).rejects.toMatchObject({ status: 403, code: 'forbidden' })
  })

  it('signale un service injoignable par le statut 0', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('network'))
    await expect(createInvitation('tok')).rejects.toEqual(expect.any(AccueilError))
    await expect(createInvitation('tok')).rejects.toMatchObject({ status: 0 })
  })

  it('checkIsAdmin : 200 = admin, 403 / 401 / 500 / réseau = non', async () => {
    mockFetch(200, { invitations: [] })
    expect(await checkIsAdmin('t')).toBe(true)
    for (const status of [403, 401, 500]) {
      mockFetch(status, { error: 'x' })
      expect(await checkIsAdmin('t')).toBe(false)
    }
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('network'))
    expect(await checkIsAdmin('t')).toBe(false)
  })

  it('fabrique un slug d’organisation', () => {
    expect(organizationSlug('Syndicat Étoile & Co')).toBe('syndicat-etoile-co')
    expect(organizationSlug(undefined)).toBe('causette')
    expect(organizationSlug('***')).toBe('causette')
  })

  it('compose le lien d’invitation sur l’origine du client web', () => {
    expect(invitationLink('a-b_c')).toBe(`${window.location.origin}/rejoindre/causette?t=a-b_c`)
  })
})
