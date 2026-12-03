import { describe, expect, it, vi } from 'vitest'
import { createTokenRefreshCoordinator } from './refreshCoordinator'

const refreshOptions = {
  method: 'POST',
  body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'ancien' }),
}

describe('refreshCoordinator', () => {
  it('ne bloque pas l’arrêt quand le rafraîchissement échoue', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('Réseau indisponible')
    })
    const refreshes = createTokenRefreshCoordinator(fetchImpl)

    const refreshing = refreshes.fetchFn('https://auth.test/token', refreshOptions)
    const stopping = refreshes.stop()

    await expect(refreshing).rejects.toThrow('Réseau indisponible')
    await stopping
  })

  it('empêche tout nouveau rafraîchissement après l’arrêt', async () => {
    const fetchImpl = vi.fn()
    const refreshes = createTokenRefreshCoordinator(fetchImpl)
    await refreshes.stop()

    await expect(refreshes.fetchFn('https://auth.test/token', refreshOptions)).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
