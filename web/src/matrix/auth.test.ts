import { beforeEach, describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => {
  const metadata = { issuer: 'https://auth.test/', authorization_endpoint: 'https://auth.test/authorize' }
  const oauthInstances: { context: Record<string, string> }[] = []
  return {
    metadata,
    oauthInstances,
    registerClient: vi.fn(async () => 'client-123'),
    completeAuthorizationCodeGrant: vi.fn(async () => ({ access_token: 'at', refresh_token: 'rt' })),
    whoami: vi.fn(async () => ({ user_id: '@alice:localhost', device_id: 'DEVICE' })),
    createClient: vi.fn(),
  }
})

vi.mock('matrix-js-sdk', () => {
  class OAuth2 {
    static registerClient = sdk.registerClient
    context: Record<string, string>
    constructor(_metadata: unknown, context: Record<string, string>) {
      this.context = { deviceId: 'DEVICE', codeVerifier: 'verifier', ...context }
      sdk.oauthInstances.push(this)
    }
    async generateAuthorizationCodeGrantUrl(state: string, redirect: string, _mode: string, prompt?: string) {
      return `https://auth.test/authorize?state=${state}&redirect=${redirect}${prompt ? `&prompt=${prompt}` : ''}`
    }
    completeAuthorizationCodeGrant = sdk.completeAuthorizationCodeGrant
  }
  sdk.createClient.mockImplementation(() => ({ getAuthMetadata: async () => sdk.metadata, whoami: sdk.whoami }))
  return { OAuth2, createClient: sdk.createClient }
})

const { completeLogin, isLoginCallback, startLogin } = await import('./auth')
const { loadSession } = await import('./session')

let href = ''
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  sdk.registerClient.mockClear()
  sdk.oauthInstances.length = 0
  href = ''
  history.replaceState(null, '', '/')
})

function mockLocationHref() {
  vi.spyOn(window, 'location', 'get').mockReturnValue({
    ...window.location,
    origin: window.location.origin,
    get href() {
      return href
    },
    set href(v: string) {
      href = v
    },
  } as unknown as Location)
}

function setHash(hash: string) {
  history.replaceState(null, '', `/#${hash}`)
}

describe('isLoginCallback', () => {
  it.each([
    ['', false],
    ['state=s', false],
    ['code=c', false],
    ['state=s&code=c', true],
    ['state=s&error=access_denied', true],
  ])('%s → %s', (hash, expected) => {
    setHash(hash)
    expect(isLoginCallback()).toBe(expected)
  })
})

describe('startLogin', () => {
  it('enregistre le client une seule fois puis redirige vers MAS', async () => {
    mockLocationHref()
    await startLogin()
    await startLogin()
    expect(sdk.registerClient).toHaveBeenCalledOnce()
    expect(href).toMatch(/^https:\/\/auth\.test\/authorize\?state=/)
    expect(href).not.toContain('prompt=')
  })

  it('demande la page d’inscription en mode register', async () => {
    mockLocationHref()
    await startLogin('register')
    expect(href).toContain('prompt=create')
  })

  it('ajoute login_hint à l’adresse de MAS quand on le demande, sans toucher au reste', async () => {
    mockLocationHref()
    await startLogin('login', 'mxid:@alice:localhost')
    const url = new URL(href)
    expect(url.searchParams.get('login_hint')).toBe('mxid:@alice:localhost')
    expect(url.searchParams.get('state')).toBeTruthy()
    await startLogin()
    expect(href).not.toContain('login_hint')
  })

  it('garde le contexte PKCE pour le retour', async () => {
    mockLocationHref()
    await startLogin()
    const state = new URL(href).searchParams.get('state')
    const pending = JSON.parse(sessionStorage.getItem('causette.pendingLogin')!)
    expect(pending).toMatchObject({ state, clientId: 'client-123', codeVerifier: 'verifier' })
  })
})

describe('completeLogin', () => {
  async function loginRoundTrip() {
    mockLocationHref()
    await startLogin()
    vi.restoreAllMocks()
    return new URL(href).searchParams.get('state')!
  }

  it('échange le code et enregistre la session', async () => {
    const state = await loginRoundTrip()
    setHash(`state=${state}&code=abc`)

    const session = await completeLogin()

    expect(sdk.completeAuthorizationCodeGrant).toHaveBeenCalledWith('abc', `${window.location.origin}/`)
    expect(session).toEqual({
      userId: '@alice:localhost',
      deviceId: 'DEVICE',
      accessToken: 'at',
      refreshToken: 'rt',
      clientId: 'client-123',
    })
    expect(loadSession()).toEqual(session)
  })

  it('nettoie l’URL et le contexte (le code ne doit pas traîner)', async () => {
    const state = await loginRoundTrip()
    setHash(`state=${state}&code=abc`)
    await completeLogin()
    expect(window.location.hash).toBe('')
    expect(sessionStorage.getItem('causette.pendingLogin')).toBeNull()
  })

  it('refuse un state inconnu (protection CSRF)', async () => {
    await loginRoundTrip()
    setHash('state=forge&code=abc')
    await expect(completeLogin()).rejects.toThrow(/expiré/)
    expect(loadSession()).toBeNull()
  })

  it('refuse un retour sans connexion en cours', async () => {
    setHash('state=s&code=abc')
    await expect(completeLogin()).rejects.toThrow(/expiré/)
  })

  it('message clair si l’utilisateur annule', async () => {
    setHash('state=s&error=access_denied')
    await expect(completeLogin()).rejects.toThrow('Connexion annulée.')
  })
})
