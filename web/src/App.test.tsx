import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { MatrixClient } from 'matrix-js-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { ensureEncryption, resetEncryptionIdentity, waitForKeyBackup } from './matrix/encryption'
import { startMatrixClient, stopMatrixClient } from './matrix/client'
import { startHistoryCatchup } from './matrix/historyCatchup'
import { loadSession, scheduleWipeAndReload } from './matrix/session'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const tabLock = vi.hoisted(() => ({
  onBeforeRelease: undefined as undefined | (() => void | Promise<void>),
  state: 'active' as 'starting' | 'active' | 'standby' | 'switching',
}))
const chat = vi.hoisted(() => ({ onLogout: undefined as undefined | (() => void | Promise<void>) }))
const historyCatchup = vi.hoisted(() => ({ stop: vi.fn() }))

vi.mock('./matrix/auth', () => ({
  completeLogin: vi.fn(),
  isLoginCallback: () => false,
  startLogin: vi.fn(),
}))
vi.mock('./matrix/client', () => ({ startMatrixClient: vi.fn(), stopMatrixClient: vi.fn() }))
vi.mock('./matrix/config', () => ({ APP_NAME: 'Causette', getConfig: () => ({ organization: undefined }) }))
vi.mock('./matrix/encryption', () => ({ ensureEncryption: vi.fn(), resetEncryptionIdentity: vi.fn(), waitForKeyBackup: vi.fn() }))
vi.mock('./matrix/historyCatchup', () => ({ startHistoryCatchup: vi.fn() }))
vi.mock('./matrix/session', () => ({
  loadSession: vi.fn(() => ({
    userId: '@alice:test',
    deviceId: 'DEVICE',
    accessToken: 'access',
    refreshToken: 'refresh',
    clientId: 'client',
  })),
  scheduleWipeAndReload: vi.fn(),
  wipeIfPending: async () => null,
}))
vi.mock('./ui/Chat', () => ({
  Chat: ({ onLogout }: { onLogout: () => void | Promise<void> }) => {
    chat.onLogout = onLogout
    return null
  },
}))
vi.mock('./ui/JoinScreen', () => ({ JoinScreen: () => <p>page rejoindre</p> }))
vi.mock('./ui/useTabLock', () => ({
  useTabLock: (onBeforeRelease: () => void | Promise<void>) => {
    tabLock.onBeforeRelease = onBeforeRelease
    return { state: tabLock.state, canResume: false, takeover: vi.fn() }
  },
}))

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  vi.mocked(startMatrixClient).mockReset()
  vi.mocked(stopMatrixClient).mockReset()
  vi.mocked(stopMatrixClient).mockImplementation(async (client) => client.stopClient())
  vi.mocked(ensureEncryption).mockReset()
  vi.mocked(resetEncryptionIdentity).mockReset()
  vi.mocked(startHistoryCatchup).mockReset()
  vi.mocked(startHistoryCatchup).mockReturnValue({ done: Promise.resolve(), stop: historyCatchup.stop })
  historyCatchup.stop.mockReset()
  vi.mocked(waitForKeyBackup).mockReset()
  vi.mocked(waitForKeyBackup).mockResolvedValue(undefined)
  vi.mocked(scheduleWipeAndReload).mockReset()
  tabLock.onBeforeRelease = undefined
  tabLock.state = 'active'
  chat.onLogout = undefined
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function renderApp() {
  await act(async () => {
    root.render(<App />)
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function renderReadyApp(client: MatrixClient) {
  let onSessionLost: (() => void) | undefined
  vi.mocked(startMatrixClient).mockImplementation(async (_session, sessionLost, options) => {
    onSessionLost = sessionLost
    options?.onClientCreated?.(client)
    return { client, recovery: {} as never }
  })
  vi.mocked(ensureEncryption).mockResolvedValue('ready')
  await renderApp()
  expect(chat.onLogout).toBeDefined()
  expect(startHistoryCatchup).toHaveBeenCalledWith(client)
  return { expireSession: () => onSessionLost?.() }
}

describe('cycle de vie du client inter-onglets', () => {
  it('ne lance pas le chiffrement après une bascule pendant le démarrage du client', async () => {
    const client = { stopClient: vi.fn() } as unknown as MatrixClient
    const starting = deferred<Awaited<ReturnType<typeof startMatrixClient>>>()
    vi.mocked(startMatrixClient).mockImplementation((_session, _onSessionLost, options) => {
      options?.onClientCreated?.(client)
      return starting.promise
    })
    await renderApp()
    expect(startMatrixClient).toHaveBeenCalledOnce()

    let release = Promise.resolve()
    act(() => {
      release = Promise.resolve(tabLock.onBeforeRelease!())
    })
    expect(client.stopClient).not.toHaveBeenCalled()

    await act(async () => {
      starting.resolve({ client, recovery: {} as never })
      await starting.promise
      await Promise.resolve()
    })
    await act(async () => release)

    expect(ensureEncryption).not.toHaveBeenCalled()
    expect(stopMatrixClient).toHaveBeenCalledWith(client)
  })

  it('un nettoyage obsolète ne peut pas arrêter le client démarré ensuite', async () => {
    const firstClient = { stopClient: vi.fn() } as unknown as MatrixClient
    const secondClient = { stopClient: vi.fn() } as unknown as MatrixClient
    const firstStarting = deferred<Awaited<ReturnType<typeof startMatrixClient>>>()
    vi.mocked(startMatrixClient)
      .mockImplementationOnce((_session, _onSessionLost, options) => {
        options?.onClientCreated?.(firstClient)
        return firstStarting.promise
      })
      .mockImplementationOnce(async (_session, _onSessionLost, options) => {
        options?.onClientCreated?.(secondClient)
        return { client: secondClient, recovery: {} as never }
      })
    await renderApp()

    let release = Promise.resolve()
    act(() => {
      release = Promise.resolve(tabLock.onBeforeRelease!())
    })
    await act(async () => {
      tabLock.state = 'standby'
      root.render(<App />)
    })
    await act(async () => {
      tabLock.state = 'active'
      root.render(<App />)
      await Promise.resolve()
    })
    expect(startMatrixClient).toHaveBeenCalledTimes(2)

    await act(async () => {
      firstStarting.resolve({ client: firstClient, recovery: {} as never })
      await release
    })

    expect(stopMatrixClient).toHaveBeenCalledWith(firstClient)
    expect(stopMatrixClient).not.toHaveBeenCalledWith(secondClient)
    expect(firstClient.stopClient).toHaveBeenCalledOnce()
    expect(secondClient.stopClient).not.toHaveBeenCalled()
  })

  it('attend la fin du chiffrement en cours avant d’arrêter le client et libérer', async () => {
    const client = { stopClient: vi.fn() } as unknown as MatrixClient
    vi.mocked(startMatrixClient).mockImplementation(async (_session, _onSessionLost, options) => {
      options?.onClientCreated?.(client)
      return { client, recovery: {} as never }
    })
    const ensuring = deferred<never>()
    vi.mocked(ensureEncryption).mockReturnValue(ensuring.promise)
    await renderApp()
    expect(ensureEncryption).toHaveBeenCalledOnce()

    let release = Promise.resolve()
    act(() => {
      release = Promise.resolve(tabLock.onBeforeRelease!())
    })
    await act(async () => Promise.resolve())
    expect(stopMatrixClient).not.toHaveBeenCalled()
    expect(client.stopClient).not.toHaveBeenCalled()

    await act(async () => {
      ensuring.resolve(undefined as never)
      await release
    })
    expect(stopMatrixClient).toHaveBeenCalledWith(client)
    expect(client.stopClient).toHaveBeenCalledOnce()
  })

  it('arrête le rattrapage de l’historique avant de libérer l’onglet', async () => {
    const client = { stopClient: vi.fn() } as unknown as MatrixClient
    await renderReadyApp(client)

    await act(async () => tabLock.onBeforeRelease!())

    expect(historyCatchup.stop).toHaveBeenCalledOnce()
    expect(stopMatrixClient).toHaveBeenCalledWith(client)
  })
})

describe('déconnexion', () => {
  it('attend la sauvegarde avant la révocation et le nettoyage, avec un indicateur', async () => {
    const order: string[] = []
    const client = {
      logout: vi.fn(async () => {
        order.push('logout')
        return {}
      }),
      stopClient: vi.fn(() => order.push('stop')),
    } as unknown as MatrixClient
    const backup = deferred<void>()
    vi.mocked(waitForKeyBackup).mockImplementation(async () => {
      order.push('backup-start')
      await backup.promise
      order.push('backup-done')
    })
    vi.mocked(scheduleWipeAndReload).mockImplementation(() => order.push('wipe'))
    await renderReadyApp(client)

    let closing: void | Promise<void> = undefined
    act(() => {
      closing = chat.onLogout!()
    })

    expect(container.textContent).toContain('Déconnexion…')
    expect(client.logout).not.toHaveBeenCalled()
    expect(scheduleWipeAndReload).not.toHaveBeenCalled()

    await act(async () => {
      backup.resolve()
      await closing
    })

    expect(client.logout).toHaveBeenCalledWith(true)
    expect(order).toEqual(['backup-start', 'backup-done', 'logout', 'stop', 'wipe'])
    expect(historyCatchup.stop).toHaveBeenCalledOnce()
    expect(scheduleWipeAndReload).toHaveBeenCalledWith('logout')
  })

  it('tente aussi la sauvegarde sur une session expirée, sans révoquer à nouveau', async () => {
    const client = { logout: vi.fn(), stopClient: vi.fn() } as unknown as MatrixClient
    const { expireSession } = await renderReadyApp(client)

    await act(async () => {
      expireSession()
      await vi.waitFor(() => expect(scheduleWipeAndReload).toHaveBeenCalledWith('expired'))
    })

    expect(waitForKeyBackup).toHaveBeenCalledWith(client)
    expect(client.logout).not.toHaveBeenCalled()
    expect(client.stopClient).toHaveBeenCalledOnce()
  })
})

describe('réinitialisation du chiffrement (needs-recovery)', () => {
  async function renderNeedsRecovery(client: MatrixClient) {
    vi.mocked(startMatrixClient).mockImplementation(async (_session, _lost, options) => {
      options?.onClientCreated?.(client)
      return { client, recovery: { tag: 'recovery' } as never }
    })
    vi.mocked(ensureEncryption).mockResolvedValue('needs-recovery')
    await renderApp()
  }
  const clickButton = (text: string) =>
    act(async () => {
      ;[...container.querySelectorAll('button')].find((b) => b.textContent === text)!.click()
    })

  it('affiche l’écran de réinitialisation à la place de la conversation, sans rien lancer ni rattraper', async () => {
    await renderNeedsRecovery({ stopClient: vi.fn() } as unknown as MatrixClient)

    expect(container.querySelector('h1')!.textContent).toContain('Vos anciens messages ne pourront pas être relus')
    expect(chat.onLogout).toBeUndefined()
    expect(resetEncryptionIdentity).not.toHaveBeenCalled()
    expect(startHistoryCatchup).not.toHaveBeenCalled()
  })

  it('« Continuer » réinitialise puis affiche la conversation et démarre le rattrapage d’historique', async () => {
    const client = { stopClient: vi.fn() } as unknown as MatrixClient
    vi.mocked(resetEncryptionIdentity).mockResolvedValue({ status: 'ready' })
    await renderNeedsRecovery(client)

    await clickButton('Continuer')

    expect(resetEncryptionIdentity).toHaveBeenCalledWith(client, { tag: 'recovery' })
    expect(chat.onLogout).toBeDefined()
    expect(startHistoryCatchup).toHaveBeenCalledWith(client)
  })

  it('en attente d’approbation : reste sur l’écran, sans rattrapage', async () => {
    vi.mocked(resetEncryptionIdentity).mockResolvedValue({ status: 'needs-approval', url: 'http://mas.test/x' })
    await renderNeedsRecovery({ stopClient: vi.fn() } as unknown as MatrixClient)

    await clickButton('Continuer')

    expect(container.querySelector('a')!.getAttribute('href')).toBe('http://mas.test/x')
    expect(startHistoryCatchup).not.toHaveBeenCalled()
  })

  it('« Se déconnecter » ferme la session sans réinitialiser', async () => {
    const client = { logout: vi.fn(async () => ({})), stopClient: vi.fn() } as unknown as MatrixClient
    await renderNeedsRecovery(client)

    await clickButton('Se déconnecter')
    await vi.waitFor(() => expect(scheduleWipeAndReload).toHaveBeenCalledWith('logout'))

    expect(resetEncryptionIdentity).not.toHaveBeenCalled()
  })

  it('changement d’onglet pendant la réinitialisation : attend sa fin, n’arrête le client qu’ensuite, sans rattrapage', async () => {
    const client = { stopClient: vi.fn() } as unknown as MatrixClient
    const reset = deferred<Awaited<ReturnType<typeof resetEncryptionIdentity>>>()
    vi.mocked(resetEncryptionIdentity).mockReturnValue(reset.promise)
    await renderNeedsRecovery(client)
    await clickButton('Continuer')

    let release = Promise.resolve()
    act(() => {
      release = Promise.resolve(tabLock.onBeforeRelease!())
    })
    await act(async () => Promise.resolve())
    expect(stopMatrixClient).not.toHaveBeenCalled()

    await act(async () => {
      reset.resolve({ status: 'ready' })
      await release
    })

    expect(stopMatrixClient).toHaveBeenCalledWith(client)
    expect(startHistoryCatchup).not.toHaveBeenCalled()
  })

  it('déconnexion pendant la réinitialisation : attend sa fin avant la sauvegarde et le nettoyage', async () => {
    const client = { logout: vi.fn(async () => ({})), stopClient: vi.fn() } as unknown as MatrixClient
    const reset = deferred<Awaited<ReturnType<typeof resetEncryptionIdentity>>>()
    vi.mocked(resetEncryptionIdentity).mockReturnValue(reset.promise)
    await renderNeedsRecovery(client)
    await clickButton('Continuer')

    // Pendant la réinitialisation l'écran masque ses boutons : la déconnexion peut aussi venir d'une session expirée.
    const { expireSession } = { expireSession: () => vi.mocked(startMatrixClient).mock.calls[0][1]() }
    act(() => expireSession())
    await act(async () => Promise.resolve())
    expect(waitForKeyBackup).not.toHaveBeenCalled()

    await act(async () => reset.resolve({ status: 'ready' }))
    await vi.waitFor(() => expect(scheduleWipeAndReload).toHaveBeenCalledWith('expired'))
    expect(waitForKeyBackup).toHaveBeenCalledWith(client)
    expect(startHistoryCatchup).not.toHaveBeenCalled()
  })

  it('écran d’accueil sans session : « Se connecter » et la phrase d’invitation, sans « Créer un compte »', async () => {
    vi.mocked(loadSession).mockReturnValueOnce(null)
    await renderApp()
    const buttons = Array.from(container.querySelectorAll('button')).map((b) => b.textContent)
    expect(buttons).toEqual(['Se connecter'])
    expect(container.textContent).not.toContain('Créer un compte')
    expect(container.querySelector('p.welcome-invite')?.textContent).toBe(
      'Pas encore de compte ? Demandez un lien d’invitation à votre association.',
    )
    expect(startMatrixClient).not.toHaveBeenCalled()
  })

  it('affiche la page « Rejoindre » sur /rejoindre, sans démarrer le client Matrix', async () => {
    history.replaceState(null, '', '/rejoindre/syndicat')
    try {
      await act(async () => root.render(<App />))
      expect(container.textContent).toContain('page rejoindre')
      expect(startMatrixClient).not.toHaveBeenCalled()
    } finally {
      history.replaceState(null, '', '/')
    }
  })
})
