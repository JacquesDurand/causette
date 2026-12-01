import { describe, expect, it, vi } from 'vitest'
import { EscrowRecoveryProvider, RecoveryKeyManager, type RecoveryKey, type RecoveryProvider } from './recovery'

const KEY: RecoveryKey = { keyId: 'kid', key: new Uint8Array([1, 2, 3, 250, 255]) }
const KEY_B64 = btoa(String.fromCharCode(1, 2, 3, 250, 255))

function mockFetch(response: Response) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue(response)
}

describe('EscrowRecoveryProvider', () => {
  const provider = (token: string | null = 'tok') => new EscrowRecoveryProvider(() => token, 'https://escrow.test')

  it('envoie la clé en base64 avec le jeton Matrix', async () => {
    const fetch = mockFetch(new Response(null, { status: 204 }))
    await provider().save(KEY)

    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('https://escrow.test/v1/recovery-key')
    expect(init?.method).toBe('PUT')
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    expect(JSON.parse(init?.body as string)).toEqual({ key_id: 'kid', key: KEY_B64 })
  })

  it('relit et décode la clé', async () => {
    mockFetch(Response.json({ key_id: 'kid', key: KEY_B64 }))
    const loaded = await provider().load()
    expect(loaded?.keyId).toBe('kid')
    expect(Array.from(loaded!.key)).toEqual(Array.from(KEY.key))
  })

  it('renvoie null quand le séquestre est vide (404)', async () => {
    mockFetch(new Response(null, { status: 404 }))
    expect(await provider().load()).toBeNull()
  })

  it('lève une erreur sur les autres échecs (ne pas confondre avec "pas de clé")', async () => {
    mockFetch(new Response(null, { status: 401 }))
    await expect(provider().load()).rejects.toThrow(/401/)
    mockFetch(new Response(null, { status: 500 }))
    await expect(provider().save(KEY)).rejects.toThrow(/500/)
  })

  it('refuse de travailler sans session', async () => {
    const fetch = mockFetch(new Response(null, { status: 204 }))
    await expect(provider(null).load()).rejects.toThrow(/session/)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('utilise toujours le jeton courant (il change à chaque rafraîchissement)', async () => {
    const fetch = mockFetch(new Response(null, { status: 404 }))
    let token = 'ancien'
    const p = new EscrowRecoveryProvider(() => token, 'https://escrow.test')
    await p.load()
    token = 'nouveau'
    fetch.mockResolvedValue(new Response(null, { status: 404 }))
    await p.load()
    const auth = fetch.mock.calls.map(([, init]) => (init?.headers as Record<string, string>).Authorization)
    expect(auth).toEqual(['Bearer ancien', 'Bearer nouveau'])
  })
})

function fakeProvider(initial: RecoveryKey | null = null) {
  return {
    stored: initial,
    save: vi.fn(async function (this: { stored: RecoveryKey | null }, k: RecoveryKey) {
      this.stored = k
    }),
    load: vi.fn(async function (this: { stored: RecoveryKey | null }) {
      return this.stored
    }),
  } satisfies RecoveryProvider & { stored: RecoveryKey | null }
}

describe('RecoveryKeyManager', () => {
  it('ne charge la clé qu’une seule fois', async () => {
    const provider = fakeProvider(KEY)
    const m = new RecoveryKeyManager(provider)
    expect(await m.get()).toEqual(KEY)
    expect(await m.get()).toEqual(KEY)
    expect(provider.load).toHaveBeenCalledTimes(1)
  })

  it('recharge tant que le séquestre est vide', async () => {
    const provider = fakeProvider(null)
    const m = new RecoveryKeyManager(provider)
    expect(await m.get()).toBeNull()
    provider.stored = KEY
    expect(await m.get()).toEqual(KEY)
  })

  it('une nouvelle clé est servie immédiatement et envoyée au séquestre', async () => {
    const provider = fakeProvider(null)
    const m = new RecoveryKeyManager(provider)
    m.onNewKey(KEY)
    expect(await m.get()).toEqual(KEY)
    await m.flush()
    expect(provider.save).toHaveBeenCalledWith(KEY)
    expect(provider.load).not.toHaveBeenCalled()
  })

  it('flush remonte l’échec d’enregistrement', async () => {
    const provider: RecoveryProvider = { save: vi.fn().mockRejectedValue(new Error('séquestre HS')), load: vi.fn() }
    const m = new RecoveryKeyManager(provider)
    m.onNewKey(KEY)
    await expect(m.flush()).rejects.toThrow('séquestre HS')
  })

  it('flush sans nouvelle clé ne fait rien', async () => {
    await expect(new RecoveryKeyManager(fakeProvider()).flush()).resolves.toBeUndefined()
  })
})
