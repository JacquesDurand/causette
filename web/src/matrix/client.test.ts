import { ClientEvent, SyncState, type MatrixClient } from 'matrix-js-sdk'
import { describe, expect, it, vi } from 'vitest'
import { createTokenRefreshCoordinator } from './refreshCoordinator'
import { startMatrixClient, stopMatrixClient } from './client'

const sdk = vi.hoisted(() => ({ createClient: vi.fn() }))
vi.mock('matrix-js-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('matrix-js-sdk')>()),
  createClient: sdk.createClient,
}))
vi.mock('./refreshCoordinator', () => ({ createTokenRefreshCoordinator: vi.fn() }))
vi.mock('./session', () => ({ saveSession: vi.fn() }))

describe('arrêt du client Matrix', () => {
  it('draine le rafraîchissement entre stopClient et l’abandon des autres requêtes', async () => {
    const order: string[] = []
    const refreshes = {
      fetchFn: vi.fn(),
      stop: vi.fn(() => {
        order.push('drain')
        return Promise.resolve().then(() => {
          order.push('drained')
        })
      }),
    }
    vi.mocked(createTokenRefreshCoordinator).mockReturnValue(refreshes)
    const listeners = new Map<string, unknown>()
    const client = {
      http: {
        abort: vi.fn(() => {
          order.push('abort')
        }),
      },
      on: vi.fn((event: string, listener: unknown) => listeners.set(event, listener)),
      off: vi.fn(),
      getAccessToken: vi.fn(() => 'access'),
      initRustCrypto: vi.fn(async () => {}),
      startClient: vi.fn(async () => {
        const onSync = listeners.get(ClientEvent.Sync) as ((state: SyncState) => void) | undefined
        onSync?.(SyncState.Prepared)
      }),
      stopClient: vi.fn(() => {
        order.push('stop')
      }),
    } as unknown as MatrixClient
    sdk.createClient.mockReturnValue(client)

    const { client: started } = await startMatrixClient(
      {
        userId: '@alice:test',
        deviceId: 'DEVICE',
        accessToken: 'access',
        refreshToken: 'refresh',
        clientId: 'client',
      },
      vi.fn(),
    )
    expect(sdk.createClient).toHaveBeenCalledWith(expect.objectContaining({ fetchFn: refreshes.fetchFn }))

    await stopMatrixClient(started)

    expect(refreshes.stop).toHaveBeenCalledOnce()
    expect(order).toEqual(['drain', 'stop', 'drained', 'abort'])
  })
})
