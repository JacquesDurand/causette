import { ClientEvent, createClient, HttpApiEvent, SyncState, type MatrixClient } from 'matrix-js-sdk'
import { getConfig } from './config'
import { EscrowRecoveryProvider, RecoveryKeyManager } from './recovery'
import { createTokenRefreshCoordinator, type TokenRefreshCoordinator } from './refreshCoordinator'
import { saveSession, type StoredSession } from './session'

if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate())
}

const refreshCoordinators = new WeakMap<MatrixClient, TokenRefreshCoordinator>()

export interface MatrixContext {
  client: MatrixClient
  recovery: RecoveryKeyManager
}

export interface StartMatrixClientOptions {
  /** Appelé dès la création du client, avant l’initialisation du chiffrement. */
  onClientCreated?: (client: MatrixClient) => void
}

/** Crée le client, initialise le chiffrement et attend la première synchro. */
export async function startMatrixClient(
  session: StoredSession,
  onSessionLost: () => void,
  options: StartMatrixClientOptions = {},
): Promise<MatrixContext> {
  let current = session
  const refreshCoordinator = createTokenRefreshCoordinator((resource, options) => globalThis.fetch(resource, options))
  // Le fournisseur a besoin du jeton courant (il change à chaque rafraîchissement)
  const recovery = new RecoveryKeyManager(
    new EscrowRecoveryProvider(() => client.getAccessToken(), {
      // Sur 401 du séquestre, on laisse le SDK renouveler le jeton : une requête authentifiée
      // déclenche son rafraîchissement automatique, et il gère le refresh token à usage unique.
      refreshAccessToken: async () => {
        await client.whoami()
      },
    }),
  )

  const client = createClient({
    baseUrl: getConfig().homeserverUrl,
    fetchFn: refreshCoordinator.fetchFn,
    userId: session.userId,
    deviceId: session.deviceId,
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    oauthClientId: session.clientId,
    onTokenRefresh: (tokens) => {
      current = { ...current, accessToken: tokens.accessToken, refreshToken: tokens.refreshToken ?? current.refreshToken }
      saveSession(current)
    },
    cryptoCallbacks: {
      // Appelé quand une nouvelle clé est créée : on la confie au séquestre
      cacheSecretStorageKey: (keyId, _info, key) => recovery.onNewKey({ keyId, key }),
      // Appelé quand le SDK a besoin de lire le coffre de secrets : jamais de question à l'utilisateur
      getSecretStorageKey: async ({ keys }) => {
        const k = await recovery.get()
        return k && k.keyId in keys ? [k.keyId, k.key] : null
      },
    },
  })

  refreshCoordinators.set(client, refreshCoordinator)
  options.onClientCreated?.(client)

  // Jeton révoqué ou rafraîchissement refusé : la session est morte côté serveur
  client.on(HttpApiEvent.SessionLoggedOut, onSessionLost)

  await client.initRustCrypto()

  const ready = new Promise<void>((resolve, reject) => {
    const onSync = (state: SyncState) => {
      if (state === SyncState.Prepared || state === SyncState.Syncing) {
        client.off(ClientEvent.Sync, onSync)
        resolve()
      } else if (state === SyncState.Error) {
        client.off(ClientEvent.Sync, onSync)
        reject(new Error('Impossible de joindre le serveur.'))
      }
    }
    client.on(ClientEvent.Sync, onSync)
  })
  await client.startClient({ initialSyncLimit: 30, lazyLoadMembers: true })
  await ready
  return { client, recovery }
}

/** Arrête les requêtes sans abandonner un rafraîchissement dont les jetons seraient perdus. */
export async function stopMatrixClient(client: MatrixClient): Promise<void> {
  const refreshCoordinator = refreshCoordinators.get(client)
  const drained = refreshCoordinator?.stop()
  client.stopClient()
  await drained
  client.http.abort()
  refreshCoordinators.delete(client)
}
