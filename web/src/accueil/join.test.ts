import { afterEach, describe, expect, it, vi } from 'vitest'
import { isDeadLink, JoinError, redeemInvitation, verifyInvitation } from './join'

vi.mock('../matrix/config', () => ({ getConfig: () => ({ accueilUrl: 'https://accueil.test' }) }))

function mockFetch(body: unknown, status = 200) {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }))
}

afterEach(() => vi.restoreAllMocks())

async function codeOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e) => e,
  )
  expect(error).toBeInstanceOf(JoinError)
  return (error as JoinError).code
}

describe('verifyInvitation', () => {
  it('envoie le jeton dans le corps JSON, pas dans l’adresse', async () => {
    const fetch = mockFetch({ valid: true, expires_at: 1 })
    await verifyInvitation('secret-token')
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('https://accueil.test/v1/invitations/verify')
    expect(String(url)).not.toContain('secret-token')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(init?.body as string)).toEqual({ token: 'secret-token' })
  })

  it.each([
    ['invitation_not_found', 404],
    ['invitation_used', 410],
    ['invitation_cancelled', 410],
    ['invitation_expired', 410],
  ])('traduit %s', async (code, status) => {
    mockFetch({ error: code }, status)
    const got = await codeOf(verifyInvitation('t'))
    expect(got).toBe(code)
    expect(isDeadLink(got)).toBe(true)
  })

  it('signale une erreur réseau', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'))
    expect(await codeOf(verifyInvitation('t'))).toBe('network')
  })

  it('traite internal_error, un code inconnu et un corps illisible comme des erreurs non définitives', async () => {
    mockFetch({ error: 'internal_error' }, 500)
    expect(await codeOf(verifyInvitation('t'))).toBe('internal_error')
    mockFetch({ error: 'autre chose' }, 500)
    expect(await codeOf(verifyInvitation('t'))).toBe('unknown')
    mockFetch('<html>', 502)
    const code = await codeOf(verifyInvitation('t'))
    expect(code).toBe('unknown')
    expect(isDeadLink(code)).toBe(false)
  })
})

describe('redeemInvitation', () => {
  it('renvoie l’identifiant créé', async () => {
    const fetch = mockFetch({ username: 'alice' }, 201)
    expect(await redeemInvitation('t', 'alice', 'pw')).toBe('alice')
    expect(fetch.mock.calls[0][0]).toBe('https://accueil.test/v1/invitations/redeem')
    expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual({ token: 't', username: 'alice', password: 'pw' })
  })

  it.each([
    ['invalid_username', 400],
    ['username_taken', 409],
    ['weak_password', 400],
    ['invitation_used', 410],
  ])('traduit %s', async (code, status) => {
    mockFetch({ error: code }, status)
    expect(await codeOf(redeemInvitation('t', 'a', 'b'))).toBe(code)
  })
})
