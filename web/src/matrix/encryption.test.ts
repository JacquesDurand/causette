import { describe, expect, it, vi } from 'vitest'
import type { MatrixClient } from 'matrix-js-sdk'
import { ensureEncryption } from './encryption'
import { RecoveryKeyManager, type RecoveryKey, type RecoveryProvider } from './recovery'

const KEY: RecoveryKey = { keyId: 'kid', key: new Uint8Array(32) }

interface FakeState {
  accountHasKeys: boolean
  deviceReady: boolean
  privateKeysCached: boolean
  backupKeyCached: boolean
}

/** Imite le comportement observable de l'API crypto du SDK pour ce qui nous concerne. */
function fakeCrypto(state: FakeState, recovery: RecoveryKeyManager) {
  const crypto = {
    userHasCrossSigningKeys: vi.fn(async () => state.accountHasKeys),
    isCrossSigningReady: vi.fn(async () => state.deviceReady),
    bootstrapCrossSigning: vi.fn(async (_opts: unknown) => {
      state.accountHasKeys = true
      state.deviceReady = true
    }),
    bootstrapSecretStorage: vi.fn(async (opts: { createSecretStorageKey?: () => Promise<unknown> }) => {
      await opts.createSecretStorageKey?.()
      // Comme le SDK : la nouvelle clé est signalée via le callback cacheSecretStorageKey
      recovery.onNewKey(KEY)
    }),
    createRecoveryKeyFromPassphrase: vi.fn(async () => ({ privateKey: KEY.key })),
    loadSessionBackupPrivateKeyFromSecretStorage: vi.fn(async () => {}),
    checkKeyBackupAndEnable: vi.fn(async () => null),
    restoreKeyBackup: vi.fn(async () => ({ total: 0, imported: 0 })),
    getCrossSigningStatus: vi.fn(async () => ({
      publicKeysOnDevice: true,
      privateKeysInSecretStorage: true,
      privateKeysCachedLocally: {
        masterKey: state.privateKeysCached,
        selfSigningKey: state.privateKeysCached,
        userSigningKey: state.privateKeysCached,
      },
    })),
    getSessionBackupPrivateKey: vi.fn(async () => (state.backupKeyCached ? new Uint8Array(32) : null)),
  }
  const client = { getCrypto: () => crypto, getSafeUserId: () => '@alice:localhost' } as unknown as MatrixClient
  return { crypto, client }
}

function escrow(initial: RecoveryKey | null) {
  const p = {
    stored: initial as RecoveryKey | null,
    save: vi.fn(async (k: RecoveryKey) => {
      p.stored = k
    }),
    load: vi.fn(async () => p.stored),
  }
  return p satisfies RecoveryProvider
}

function setup(state: Partial<FakeState>, escrowKey: RecoveryKey | null) {
  const provider = escrow(escrowKey)
  const recovery = new RecoveryKeyManager(provider)
  const full: FakeState = { accountHasKeys: true, deviceReady: true, privateKeysCached: true, backupKeyCached: true, ...state }
  return { provider, recovery, state: full, ...fakeCrypto(full, recovery) }
}

describe('ensureEncryption', () => {
  it('premier appareil du compte : crée tout et dépose la clé au séquestre', async () => {
    const { client, crypto, recovery, provider } = setup({ accountHasKeys: false, deviceReady: false }, null)

    expect(await ensureEncryption(client, recovery)).toBe('ready')

    expect(crypto.bootstrapCrossSigning).toHaveBeenCalledOnce()
    expect(crypto.bootstrapSecretStorage).toHaveBeenCalledWith(
      expect.objectContaining({ setupNewSecretStorage: true, setupNewKeyBackup: true }),
    )
    expect(provider.save).toHaveBeenCalledWith(KEY)
  })

  it('premier appareil : la première envoi des clés de signature ne demande rien à l’utilisateur', async () => {
    const { client, crypto, recovery } = setup({ accountHasKeys: false, deviceReady: false }, null)
    await ensureEncryption(client, recovery)
    const { authUploadDeviceSigningKeys } = crypto.bootstrapCrossSigning.mock.calls[0][0] as unknown as {
      authUploadDeviceSigningKeys: (make: (auth: null) => Promise<void>) => Promise<void>
    }
    const makeRequest = vi.fn(async () => {})
    await authUploadDeviceSigningKeys(makeRequest)
    expect(makeRequest).toHaveBeenCalledWith(null)
  })

  it('premier appareil : échoue si la clé n’a pas pu être mise en sécurité', async () => {
    const { client, recovery, provider } = setup({ accountHasKeys: false, deviceReady: false }, null)
    provider.save.mockRejectedValueOnce(new Error('séquestre HS'))
    await expect(ensureEncryption(client, recovery)).rejects.toThrow('séquestre HS')
  })

  it('nouvel appareil avec clé au séquestre : récupère les secrets et l’historique', async () => {
    const { client, crypto, recovery } = setup({ deviceReady: false }, KEY)

    expect(await ensureEncryption(client, recovery)).toBe('ready')

    expect(crypto.bootstrapCrossSigning).toHaveBeenCalledWith({})
    expect(crypto.loadSessionBackupPrivateKeyFromSecretStorage).toHaveBeenCalledOnce()
    expect(crypto.checkKeyBackupAndEnable).toHaveBeenCalledOnce()
    expect(crypto.restoreKeyBackup).toHaveBeenCalledOnce()
    expect(crypto.bootstrapSecretStorage).not.toHaveBeenCalled()
  })

  it('nouvel appareil sans clé au séquestre : signale qu’une récupération est nécessaire', async () => {
    const { client, crypto, recovery } = setup({ deviceReady: false }, null)

    expect(await ensureEncryption(client, recovery)).toBe('needs-recovery')

    // Surtout ne pas écraser l'identité existante
    expect(crypto.bootstrapCrossSigning).not.toHaveBeenCalled()
    expect(crypto.bootstrapSecretStorage).not.toHaveBeenCalled()
  })

  it('appareil déjà prêt avec clé au séquestre : vérifie juste la sauvegarde', async () => {
    const { client, crypto, recovery, provider } = setup({}, KEY)

    expect(await ensureEncryption(client, recovery)).toBe('ready')

    expect(crypto.bootstrapCrossSigning).not.toHaveBeenCalled()
    expect(crypto.bootstrapSecretStorage).not.toHaveBeenCalled()
    expect(provider.save).not.toHaveBeenCalled()
    expect(crypto.checkKeyBackupAndEnable).toHaveBeenCalledOnce()
  })

  it('appareil de confiance mais séquestre vide : répare avec une nouvelle clé', async () => {
    const { client, crypto, recovery, provider } = setup({}, null)

    expect(await ensureEncryption(client, recovery)).toBe('ready')

    expect(crypto.bootstrapSecretStorage).toHaveBeenCalledWith(
      expect.objectContaining({ setupNewSecretStorage: true }),
    )
    // Ne jamais recréer la sauvegarde : on perdrait l'historique
    expect(crypto.bootstrapSecretStorage.mock.calls[0][0]).not.toHaveProperty('setupNewKeyBackup')
    expect(provider.save).toHaveBeenCalledWith(KEY)
  })

  it.each([
    ['clés de signature absentes', { privateKeysCached: false }],
    ['clé de sauvegarde absente', { backupKeyCached: false }],
  ])('réparation impossible (%s) : ne touche à rien', async (_label, state) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { client, crypto, recovery, provider } = setup(state, null)

    expect(await ensureEncryption(client, recovery)).toBe('ready')

    expect(crypto.bootstrapSecretStorage).not.toHaveBeenCalled()
    expect(provider.save).not.toHaveBeenCalled()
  })

  it('un échec de restauration de l’historique ne bloque pas l’appli', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { client, crypto, recovery } = setup({ deviceReady: false }, KEY)
    crypto.restoreKeyBackup.mockRejectedValueOnce(new Error('réseau'))
    expect(await ensureEncryption(client, recovery)).toBe('ready')
  })

  it('lève une erreur si le chiffrement n’est pas initialisé', async () => {
    const client = { getCrypto: () => undefined } as unknown as MatrixClient
    await expect(ensureEncryption(client, new RecoveryKeyManager(escrow(null)))).rejects.toThrow(/indisponible/)
  })
})
