// Mise en place "invisible" du chiffrement.
// Objectif : aucun écran de vérification, aucune clé à recopier.
import type { MatrixClient } from 'matrix-js-sdk'
import { CryptoEvent } from 'matrix-js-sdk/lib/crypto-api'
import type { RecoveryKeyManager } from './recovery'

if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate())
}

type CryptoApi = NonNullable<ReturnType<MatrixClient['getCrypto']>>

export type EncryptionStatus =
  | 'ready' // cet appareil est de confiance et la sauvegarde des clés est active
  | 'needs-recovery' // compte existant mais aucune clé de récupération disponible

export const KEY_BACKUP_TIMEOUT_MS = 12_000

/**
 * Attend que la boucle de sauvegarde du SDK ait déposé toutes les sessions connues.
 * Le SDK ne propose pas d'API publique pour compter les sessions en attente ni pour supprimer
 * son délai aléatoire : on se contente donc de relancer sa vérification et d'attendre son événement.
 */
export async function waitForKeyBackup(client: MatrixClient, timeoutMs = KEY_BACKUP_TIMEOUT_MS): Promise<void> {
  const crypto = client.getCrypto()
  if (!crypto) return

  let timeout: ReturnType<typeof setTimeout> | undefined
  let resolveDone: () => void = () => {}
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const onSessionsRemaining = (remaining: number) => {
    if (remaining === 0) resolveDone()
  }

  client.on(CryptoEvent.KeyBackupSessionsRemaining, onSessionsRemaining)
  try {
    // Si aucune sauvegarde n'est active après la vérification, il n'y a rien à attendre.
    // En cas d'erreur, on reste conservateur et on attend au maximum le délai prévu.
    void crypto
      .checkKeyBackupAndEnable()
      .then(() => crypto.getActiveSessionBackupVersion())
      .then((activeVersion) => {
        if (activeVersion === null) resolveDone()
      })
      .catch((e) => console.warn('Sauvegarde avant déconnexion impossible', e))
    await Promise.race([
      done,
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, timeoutMs)
      }),
    ])
  } finally {
    client.off(CryptoEvent.KeyBackupSessionsRemaining, onSessionsRemaining)
    if (timeout !== undefined) clearTimeout(timeout)
  }
}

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
