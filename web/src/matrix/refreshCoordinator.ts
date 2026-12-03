// Suit les rafraîchissements OAuth pour ne pas libérer le verrou inter-onglets tant que
// les nouveaux jetons à usage unique ne sont pas enregistrés.

if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate())
}

export interface TokenRefreshCoordinator {
  fetchFn: typeof globalThis.fetch
  /** Interdit les nouveaux rafraîchissements et attend ceux déjà partis. */
  stop: () => Promise<void>
}

function isRefreshRequest(options?: RequestInit): boolean {
  const body = options?.body
  if (body instanceof URLSearchParams) return body.get('grant_type') === 'refresh_token'
  if (typeof body === 'string') return new URLSearchParams(body).get('grant_type') === 'refresh_token'
  return false
}

export function createTokenRefreshCoordinator(fetchImpl: typeof globalThis.fetch): TokenRefreshCoordinator {
  const pending = new Set<Promise<void>>()
  let stopping = false
  let stopPromise: Promise<void> | null = null

  const fetchFn: typeof globalThis.fetch = async (resource, options) => {
    if (!isRefreshRequest(options)) return fetchImpl(resource, options)
    if (stopping) throw new DOMException('Rafraîchissement interrompu', 'AbortError')

    let finish: () => void = () => {}
    const drained = new Promise<void>((resolve) => {
      finish = () => {
        pending.delete(drained)
        resolve()
      }
    })
    pending.add(drained)

    try {
      const response = await fetchImpl(resource, options)
      const readJson = response.json.bind(response)
      response.json = async () => {
        try {
          return await readJson()
        } finally {
          // Le SDK lit le JSON puis appelle onTokenRefresh. Une tâche complète laisse
          // ce callback enregistrer les jetons avant de libérer l'autre onglet.
          setTimeout(finish, 0)
        }
      }
      return response
    } catch (error) {
      finish()
      throw error
    }
  }

  function stop(): Promise<void> {
    stopping = true
    stopPromise ??= (async () => {
      while (pending.size > 0) await Promise.all([...pending])
    })()
    return stopPromise
  }

  return { fetchFn, stop }
}
