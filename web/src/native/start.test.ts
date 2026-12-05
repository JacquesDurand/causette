import { beforeEach, describe, expect, it, vi } from 'vitest'

const cap = vi.hoisted(() => ({
  launchUrl: undefined as string | undefined,
  listeners: [] as ((e: { url: string }) => void)[],
}))

vi.mock('@capacitor/app', () => ({
  App: {
    getLaunchUrl: async () => (cap.launchUrl ? { url: cap.launchUrl } : undefined),
    addListener: async (_name: string, cb: (e: { url: string }) => void) => void cap.listeners.push(cb),
  },
}))
vi.mock('@capacitor/browser', () => ({ Browser: { close: async () => {} } }))
vi.mock('./platform', () => ({
  IS_NATIVE: true,
  PRODUCT: { origin: 'https://causette.example', scheme: 'https', hostname: 'causette.example' },
  NATIVE_REDIRECT_URI: 'https://causette.example/oauth/retour',
  NATIVE_CLIENT_URI: 'https://causette.example/',
}))

const CONFIG = {
  homeserverUrl: 'https://matrix.asso.org',
  escrowUrl: 'https://s.asso.org',
  accueilUrl: 'https://a.asso.org',
  organization: { name: 'Mon association' },
}

const { startNative } = await import('./start')
const { getConfig } = await import('../matrix/config')

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  cap.launchUrl = undefined
  cap.listeners.length = 0
  history.replaceState(null, '', '/')
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(CONFIG), { status: 200 })))
})

describe('startNative', () => {
  it('premier lancement sans lien : aucune organisation', async () => {
    expect(await startNative()).toEqual({ kind: 'no-organization' })
  })

  it('lancement par un lien d’invitation : organisation mémorisée, page « Rejoindre », config appliquée', async () => {
    cap.launchUrl = 'https://causette.example/rejoindre/chat.asso.org#t=tok'
    expect(await startNative()).toEqual({ kind: 'app' })
    expect(window.location.pathname).toBe('/rejoindre')
    expect(window.location.hash).toBe('#t=tok')
    expect(getConfig().organization?.name).toBe('Mon association')
    expect(JSON.parse(localStorage.getItem('causette.organization')!).host).toBe('chat.asso.org')
  })

  it('le lien de lancement n’est pas rejoué après un rechargement', async () => {
    cap.launchUrl = 'https://causette.example/rejoindre/chat.asso.org#t=tok'
    await startNative()
    history.replaceState(null, '', '/')
    expect(await startNative()).toEqual({ kind: 'app' })
    expect(window.location.pathname).toBe('/')
    expect(fetch).toHaveBeenCalledTimes(3) // chargement du lien + un rafraîchissement discret à chaque démarrage, jamais un second chargement du lien
    expect(sessionStorage.getItem('causette.launchUrlHandled')).not.toContain('tok')
  })

  it('un lien vers une autre organisation avec une session ouverte : message, pas de bascule', async () => {
    localStorage.setItem('causette.organization', JSON.stringify({ host: 'vieille.asso.org', scheme: 'https', config: CONFIG }))
    localStorage.setItem('causette.session', JSON.stringify({ userId: '@a:b', deviceId: 'D', accessToken: 't', clientId: 'c' }))
    cap.launchUrl = 'https://causette.example/rejoindre/chat.asso.org#t=tok'
    const started = await startNative()
    expect(started).toMatchObject({ kind: 'notice', notice: { kind: 'other-organization', requested: 'chat.asso.org' } })
    expect(JSON.parse(localStorage.getItem('causette.organization')!).host).toBe('vieille.asso.org')
  })

  it('retour de MAS au lancement : paramètres posés dans le fragment de « / »', async () => {
    localStorage.setItem('causette.organization', JSON.stringify({ host: 'chat.asso.org', scheme: 'https', config: CONFIG }))
    cap.launchUrl = 'https://causette.example/oauth/retour#code=c&state=s'
    expect(await startNative()).toEqual({ kind: 'app' })
    expect(window.location.pathname).toBe('/')
    expect(window.location.hash).toBe('#code=c&state=s')
  })

  it('un message laissé avant un rechargement est affiché une fois', async () => {
    sessionStorage.setItem('causette.nativeNotice', JSON.stringify({ kind: 'invalid-link' }))
    expect(await startNative()).toEqual({ kind: 'notice', notice: { kind: 'invalid-link' } })
    expect(await startNative()).toEqual({ kind: 'no-organization' })
  })
})
