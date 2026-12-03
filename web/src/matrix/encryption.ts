// Mise en place "invisible" du chiffrement.
// Objectif : aucun écran de vérification, aucune clé à recopier.
import type { MatrixClient } from 'matrix-js-sdk'
import type { RecoveryKeyManager } from './recovery'

if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate())
}

type CryptoApi = NonNullable<ReturnType<MatrixClient['getCrypto']>>

export type EncryptionStatus =
  | 'ready' // cet appareil est de confiance et la sauvegarde des clés est active
  | 'needs-recovery' // compte existant mais aucune clé de récupération disponible

export async function ensureEncryption(client: MatrixClient, recovery: RecoveryKeyManager): Promise<EncryptionStatus> {
  const crypto = client.getCrypto()
  if (!crypto) throw new Error('Chiffrement indisponible')
  const userId = client.getSafeUserId()

  if (!(await crypto.userHasCrossSigningKeys(userId, true))) {
    // Tout premier appareil du compte : on crée tout, silencieusement.
    // Avec MAS, le premier envoi des clés de signature ne demande pas de ré-authentification (MSC3967).
    await crypto.bootstrapCrossSigning({ authUploadDeviceSigningKeys: (makeRequest) => makeRequest(null) })
    await crypto.bootstrapSecretStorage({
      createSecretStorageKey: () => crypto.createRecoveryKeyFromPassphrase(),
      setupNewSecretStorage: true,
      setupNewKeyBackup: true,
    })
    await recovery.flush()
    return 'ready'
  }

  if (!(await crypto.isCrossSigningReady())) {
    // Compte existant, nouvel appareil : on récupère les secrets grâce à la clé du séquestre
    if (!(await recovery.get())) return 'needs-recovery'
    await crypto.bootstrapCrossSigning({}) // importe les clés depuis le coffre et signe cet appareil
    await crypto.loadSessionBackupPrivateKeyFromSecretStorage()
  } else if (!(await recovery.get())) {
    // Appareil de confiance mais séquestre vide : on répare sans rien perdre
    await repairEscrow(crypto)
  }

  await crypto.checkKeyBackupAndEnable()
  // Restauration de l'historique en tâche de fond
  void crypto.restoreKeyBackup().catch((e) => console.warn('Restauration de la sauvegarde', e))
  return 'ready'
}

/**
 * Cet appareil détient tous les secrets en local : on crée une nouvelle clé de coffre,
 * on y range les secrets, et la nouvelle clé part au séquestre.
 */
async function repairEscrow(crypto: CryptoApi): Promise<void> {
  const { privateKeysCachedLocally: k } = await crypto.getCrossSigningStatus()
  const hasBackupKey = (await crypto.getSessionBackupPrivateKey()) !== null
  if (!(k.masterKey && k.selfSigningKey && k.userSigningKey && hasBackupKey)) {
    console.warn('Séquestre vide et secrets incomplets sur cet appareil : réparation impossible')
    return
  }
  await crypto.bootstrapSecretStorage({
    createSecretStorageKey: () => crypto.createRecoveryKeyFromPassphrase(),
    setupNewSecretStorage: true,
  })
  console.info('Séquestre réparé depuis cet appareil')
}
