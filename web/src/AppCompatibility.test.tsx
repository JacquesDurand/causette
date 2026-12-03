import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { startMatrixClient } from './matrix/client'
import { ensureEncryption } from './matrix/encryption'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock('./matrix/auth', () => ({
  completeLogin: vi.fn(),
  isLoginCallback: () => false,
  startLogin: vi.fn(),
}))
vi.mock('./matrix/client', () => ({ startMatrixClient: vi.fn(), stopMatrixClient: vi.fn() }))
vi.mock('./matrix/config', () => ({ APP_NAME: 'Causette', getConfig: () => ({ organization: undefined }) }))
vi.mock('./matrix/encryption', () => ({ ensureEncryption: vi.fn() }))
vi.mock('./matrix/session', () => ({
  loadSession: () => ({
    userId: '@alice:test',
    deviceId: 'DEVICE',
    accessToken: 'access',
    refreshToken: 'refresh',
    clientId: 'client',
  }),
  scheduleWipeAndReload: vi.fn(),
  wipeIfPending: async () => null,
}))
vi.mock('./ui/Chat', () => ({ Chat: () => null }))

const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
const unsupportedMessage =
  'Ce navigateur est trop ancien pour Causette. Mettez-le à jour ou utilisez un autre navigateur.'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  vi.mocked(startMatrixClient).mockImplementation(() => new Promise<never>(() => {}))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks)
  else Reflect.deleteProperty(navigator, 'locks')
  vi.unstubAllGlobals()
})

async function renderApp() {
  await act(async () => {
    root.render(<App />)
    await Promise.resolve()
    await Promise.resolve()
  })
}

function expectUnsupportedScreen() {
  expect(container.textContent).toContain(unsupportedMessage)
  expect(startMatrixClient).not.toHaveBeenCalled()
  expect(ensureEncryption).not.toHaveBeenCalled()
}

describe('compatibilité du navigateur', () => {
  it('sans Web Locks, affiche un message et ne démarre aucun client', async () => {
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })

    await renderApp()

    expectUnsupportedScreen()
  })

  it('sans BroadcastChannel, affiche un message et ne démarre aucun client', async () => {
    const request = vi.fn((_name: string, _options: unknown, callback: (lock: unknown) => void) => {
      callback({ name: 'causette.active-tab' })
      return Promise.resolve()
    })
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true })
    vi.stubGlobal('BroadcastChannel', undefined)

    await renderApp()

    expectUnsupportedScreen()
    expect(request).not.toHaveBeenCalled()
  })
})
