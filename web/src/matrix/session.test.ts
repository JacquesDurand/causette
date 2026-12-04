import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearSession, loadSession, saveSession, scheduleWipeAndReload, wipeIfPending, type StoredSession } from './session'

const SESSION: StoredSession = {
  userId: '@alice:localhost',
  deviceId: 'DEV',
  accessToken: 'at',
  refreshToken: 'rt',
  clientId: 'client',
}

function createDb(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name)
    req.onsuccess = () => {
      req.result.close()
      resolve()
    }
    req.onerror = () => reject(req.error)
  })
}

const dbNames = async () => (await indexedDB.databases()).map((d) => d.name).sort()

beforeEach(async () => {
  localStorage.clear()
  for (const name of await dbNames()) indexedDB.deleteDatabase(name!)
})

describe('session', () => {
  it('sauvegarde, relit et efface la session', () => {
    expect(loadSession()).toBeNull()
    saveSession(SESSION)
    expect(loadSession()).toEqual(SESSION)
    clearSession()
    expect(loadSession()).toBeNull()
  })
})

describe('nettoyage local', () => {
  it('ne fait rien si aucun nettoyage n’est prévu', async () => {
    saveSession(SESSION)
    await createDb('matrix-js-sdk::matrix-sdk-crypto')
    expect(await wipeIfPending()).toBeNull()
    expect(loadSession()).toEqual(SESSION)
    expect(await dbNames()).toEqual(['matrix-js-sdk::matrix-sdk-crypto'])
  })

  it('scheduleWipeAndReload efface la session et recharge', () => {
    const reload = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload })
    saveSession(SESSION)
    scheduleWipeAndReload('expired')
    expect(loadSession()).toBeNull()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('au démarrage suivant : supprime les données du SDK et garde le reste', async () => {
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload: vi.fn() })
    await createDb('matrix-js-sdk::matrix-sdk-crypto')
    await createDb('matrix-js-sdk::matrix-sdk-crypto-meta')
    await createDb('autre-appli')
    localStorage.setItem('mxjssdk_memory_filter_FILTER_SYNC_@alice:localhost', '0')
    localStorage.setItem('causette.recovery.@alice:localhost', 'ancienne clé locale')
    localStorage.setItem('causette.historyCatchup.%40alice%3Alocalhost', '{"!groupe:localhost":["@bob:localhost"]}')
    localStorage.setItem('causette.clientId.http://localhost:8080/', 'client')

    scheduleWipeAndReload('logout')
    expect(await wipeIfPending()).toBe('logout')

    expect(await dbNames()).toEqual(['autre-appli'])
    expect(Object.keys(localStorage)).toEqual(['causette.clientId.http://localhost:8080/'])
  })

  it('le nettoyage n’a lieu qu’une fois', async () => {
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload: vi.fn() })
    scheduleWipeAndReload('expired')
    expect(await wipeIfPending()).toBe('expired')
    expect(await wipeIfPending()).toBeNull()
  })
})
