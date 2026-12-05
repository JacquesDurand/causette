import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyPendingDisplayName, forgetJoinToken, isJoinPath, loginHintFor, rememberDisplayName, takeJoinToken } from './joinLink'

vi.mock('../matrix/config', () => ({ getConfig: () => ({ homeserverUrl: 'https://matrix.exemple.org:8448/' }) }))

beforeEach(() => {
  sessionStorage.clear()
  history.replaceState(null, '', '/')
})

describe('isJoinPath', () => {
  it('reconnaît /rejoindre et ses sous-adresses seulement', () => {
    expect(isJoinPath('/rejoindre')).toBe(true)
    expect(isJoinPath('/rejoindre/syndicat')).toBe(true)
    expect(isJoinPath('/')).toBe(false)
    expect(isJoinPath('/rejoindre-autre')).toBe(false)
  })
})

describe('takeJoinToken', () => {
  it('lit le jeton dans le fragment (#t=) et l’efface de l’adresse', () => {
    history.replaceState(null, '', '/rejoindre#t=abc_DEF-1')
    expect(takeJoinToken()).toBe('abc_DEF-1')
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/rejoindre')
    expect(window.location.href).not.toContain('abc_DEF-1')
    expect(takeJoinToken()).toBe('abc_DEF-1')
  })

  it('décode le jeton encodé du fragment', () => {
    history.replaceState(null, '', `/rejoindre#t=${encodeURIComponent('a+b/c=')}`)
    expect(takeJoinToken()).toBe('a+b/c=')
  })

  it('préfère le fragment à ?t= et efface les deux', () => {
    history.replaceState(null, '', '/rejoindre?t=ancien#t=nouveau')
    expect(takeJoinToken()).toBe('nouveau')
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/rejoindre')
  })

  it('ne touche pas aux autres paramètres du fragment (retour de connexion)', () => {
    history.replaceState(null, '', '/rejoindre#state=s&code=c')
    expect(takeJoinToken()).toBeNull()
    expect(window.location.hash).toBe('#state=s&code=c')
    history.replaceState(null, '', '/rejoindre#state=s&t=abc')
    expect(takeJoinToken()).toBe('abc')
    expect(window.location.hash).toBe('#state=s')
  })

  it('lit le jeton, le retire de l’adresse et le garde pour un rechargement', () => {
    history.replaceState(null, '', '/rejoindre/syndicat?t=abc_DEF-1&x=2#frag')
    expect(takeJoinToken()).toBe('abc_DEF-1')
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/rejoindre/syndicat?x=2#frag')
    expect(window.location.href).not.toContain('abc_DEF-1')
    // rechargement : plus de jeton dans l’adresse
    expect(takeJoinToken()).toBe('abc_DEF-1')
  })

  it('renvoie null sans jeton, et après forgetJoinToken', () => {
    history.replaceState(null, '', '/rejoindre/syndicat')
    expect(takeJoinToken()).toBeNull()
    history.replaceState(null, '', '/rejoindre/syndicat?t=abc')
    takeJoinToken()
    forgetJoinToken()
    expect(takeJoinToken()).toBeNull()
  })

  it('renvoie null pour un jeton vide', () => {
    history.replaceState(null, '', '/rejoindre/syndicat?t=')
    expect(takeJoinToken()).toBeNull()
  })
})

describe('loginHintFor', () => {
  it('utilise le domaine du homeserver, sans le port', () => {
    expect(loginHintFor('alice')).toBe('mxid:@alice:matrix.exemple.org')
  })
})

describe('applyPendingDisplayName', () => {
  const client = (userId: string | null) => ({ getUserId: () => userId, setDisplayName: vi.fn(async () => ({})) })

  it('applique le prénom une seule fois au bon compte', async () => {
    rememberDisplayName('alice', 'Alice')
    const c = client('@alice:localhost')
    await applyPendingDisplayName(c)
    await applyPendingDisplayName(c)
    expect(c.setDisplayName).toHaveBeenCalledTimes(1)
    expect(c.setDisplayName).toHaveBeenCalledWith('Alice')
  })

  it('ne touche pas au compte d’une autre personne et garde le prénom en attente', async () => {
    rememberDisplayName('alice', 'Alice')
    const other = client('@bob:localhost')
    await applyPendingDisplayName(other)
    expect(other.setDisplayName).not.toHaveBeenCalled()
    const alice = client('@alice:localhost')
    await applyPendingDisplayName(alice)
    expect(alice.setDisplayName).toHaveBeenCalled()
  })

  it('ne fait rien sans prénom en attente, ou avec une valeur corrompue', async () => {
    const c = client('@alice:localhost')
    await applyPendingDisplayName(c)
    sessionStorage.setItem('causette.pendingDisplayName', '{pas du json')
    await applyPendingDisplayName(c)
    expect(c.setDisplayName).not.toHaveBeenCalled()
  })

  it('ne propage pas un échec', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    rememberDisplayName('alice', 'Alice')
    const c = { getUserId: () => '@alice:localhost', setDisplayName: vi.fn().mockRejectedValue(new Error('x')) }
    await expect(applyPendingDisplayName(c)).resolves.toBeUndefined()
  })
})
