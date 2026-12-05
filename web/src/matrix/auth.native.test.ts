// Connexion dans l'appli native : client_uri = domaine produit, retour par lien d'appli / schéma inversé,
// état de la connexion en cours en localStorage (survit à l'arrêt du processus), avec expiration.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => ({
  metadata: { issuer: 'https://auth.test/', authorization_endpoint: 'https://auth.test/authorize' },
  registerClient: vi.fn(async (_m: unknown, _body: unknown) => 'client-native'),
  completeAuthorizationCodeGrant: vi.fn(async (_code: string, _redirect: string) => ({ access_token: 'at', refresh_token: 'rt' })),
  opened: [] as string[],
}))

vi.mock('matrix-js-sdk', () => {
  class OAuth2 {
    static registerClient = sdk.registerClient
    context: Record<string, string>
    constructor(_metadata: unknown, context: Record<string, string>) {
      this.context = { deviceId: 'DEVICE', codeVerifier: 'verifier', ...context }
    }
    async generateAuthorizationCodeGrantUrl(state: string, redirect: string) {
      return `https://auth.test/authorize?state=${state}&redirect=${encodeURIComponent(redirect)}`
    }
    completeAuthorizationCodeGrant = sdk.completeAuthorizationCodeGrant
  }
  const createClient = () => ({
    getAuthMetadata: async () => sdk.metadata,
    whoami: async () => ({ user_id: '@alice:localhost', device_id: 'DEVICE' }),
  })
  return { OAuth2, createClient }
})
vi.mock('../native/platform', () => ({
  IS_NATIVE: true,
  NATIVE_REDIRECT_URI: 'localhost:/oauth/retour',
  NATIVE_CLIENT_URI: 'http://localhost:8082/',
}))
vi.mock('../native/login', () => ({ openAuthorizationUrl: async (url: string) => void sdk.opened.push(url) }))

const { completeLogin, startLogin } = await import('./auth')
const { loadSession } = await import('./session')

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  sdk.opened.length = 0
  sdk.registerClient.mockClear()
  sdk.completeAuthorizationCodeGrant.mockClear()
  history.replaceState(null, '', '/')
})
afterEach(() => vi.useRealTimers())

async function start() {
  await startLogin()
  return new URL(sdk.opened[0]).searchParams.get('state')!
}

describe('startLogin (natif)', () => {
  it('enregistre un client natif avec le domaine produit et le schéma inversé', async () => {
    await start()
    expect(sdk.registerClient).toHaveBeenCalledWith(
      sdk.metadata,
      expect.objectContaining({
        client_uri: 'http://localhost:8082/',
        redirect_uris: ['localhost:/oauth/retour'],
        application_type: 'native',
      }),
    )
    expect(decodeURIComponent(new URL(sdk.opened[0]).searchParams.get('redirect')!)).toBe('localhost:/oauth/retour')
  })

  it('mémorise le client par redirect_uri : une autre adresse de retour en enregistre un nouveau', async () => {
    await start()
    expect(localStorage.getItem('causette.clientId.native.https://auth.test/.localhost:/oauth/retour')).toBe('client-native')
    expect(localStorage.getItem('causette.clientId.https://auth.test/')).toBeNull()
  })

  it('garde la connexion en cours en localStorage avec une échéance', async () => {
    await start()
    expect(sessionStorage.getItem('causette.pendingLogin')).toBeNull()
    const pending = JSON.parse(localStorage.getItem('causette.pendingLogin')!)
    expect(pending.expiresAt).toBeGreaterThan(Date.now())
    expect(pending.expiresAt).toBeLessThanOrEqual(Date.now() + 10 * 60 * 1000)
  })
})

describe('completeLogin (natif)', () => {
  it('termine la connexion après un « redémarrage » (seul le localStorage reste) et supprime l’état', async () => {
    const state = await start()
    sessionStorage.clear() // le processus a été arrêté
    history.replaceState(null, '', `/#state=${state}&code=abc`)

    const session = await completeLogin()

    expect(sdk.completeAuthorizationCodeGrant).toHaveBeenCalledWith('abc', 'localhost:/oauth/retour')
    expect(session.refreshToken).toBe('rt')
    expect(loadSession()).toEqual(session)
    expect(localStorage.getItem('causette.pendingLogin')).toBeNull()
  })

  it('refuse un retour après l’échéance et supprime l’état', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const state = await start()
    vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 1000)
    history.replaceState(null, '', `/#state=${state}&code=abc`)
    await expect(completeLogin()).rejects.toThrow(/expiré/)
    expect(sdk.completeAuthorizationCodeGrant).not.toHaveBeenCalled()
    expect(localStorage.getItem('causette.pendingLogin')).toBeNull()
  })

  it('un retour d’erreur supprime aussi l’état', async () => {
    const state = await start()
    history.replaceState(null, '', `/#state=${state}&error=access_denied`)
    await expect(completeLogin()).rejects.toThrow(/annulée/)
    expect(localStorage.getItem('causette.pendingLogin')).toBeNull()
  })

  it('un même retour ne sert qu’une fois', async () => {
    const state = await start()
    history.replaceState(null, '', `/#state=${state}&code=abc`)
    await completeLogin()
    history.replaceState(null, '', `/#state=${state}&code=abc`)
    await expect(completeLogin()).rejects.toThrow(/expiré/)
  })
})
