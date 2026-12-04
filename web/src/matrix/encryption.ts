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

export type ResetResult =
  | { status: 'ready' } // nouvelle identité, nouveau coffre et nouvelle sauvegarde : l'appareil est prêt
  | { status: 'needs-approval'; url: string } // le serveur demande une approbation sur la page `url`
  | { status: 'failed' } // échec inattendu (ou page d'approbation introuvable) : rien n'est terminé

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

/** Les deux clés `params` sous lesquelles MAS (MSC4312) publie l'adresse de la page d'approbation. */
const APPROVAL_PARAMS = ['org.matrix.cross_signing_reset', 'm.oauth'] as const

/**
 * Lit la réponse 401 « authentification interactive » du serveur. Le SDK la remonte en `MatrixError`
 * (`httpStatus`, `data` = corps JSON brut avec `flows` et `params`). Renvoie `undefined` si l'erreur
 * n'est pas un 401, et `{ url: undefined }` s'il n'y a pas d'adresse exploitable.
 */
function readApprovalRequest(e: unknown): { url: string | undefined } | undefined {
  const err = e as { httpStatus?: number; data?: { params?: Record<string, { url?: unknown } | undefined> } } | null
  if (err?.httpStatus !== 401) return undefined
  for (const key of APPROVAL_PARAMS) {
    const url = err.data?.params?.[key]?.url
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) return { url }
  }
  return { url: undefined }
}

/**
 * Parcours « tout perdu » : remplace l'identité de chiffrement du compte, puis crée un nouveau coffre
 * et une nouvelle sauvegarde, comme pour un tout premier appareil. L'historique d'avant est perdu.
 *
 * À n'appeler QUE sur un clic explicite de la personne (jamais depuis `ensureEncryption`) : c'est la seule
 * exception à la règle « ne jamais écraser une identité existante ».
 *
 * Avec MAS, le remplacement est refusé (401) tant que la personne n'a pas approuvé sur une page de MAS :
 * on renvoie alors `needs-approval` avec l'adresse lue dans la réponse, et l'appelant rappelle cette
 * fonction une fois l'approbation faite.
 */
export async function resetEncryptionIdentity(client: MatrixClient, recovery: RecoveryKeyManager): Promise<ResetResult> {
  const crypto = client.getCrypto()
  if (!crypto) return { status: 'failed' }

  let approval: { url: string | undefined } | undefined
  try {
    // L'ancien coffre est inutilisable (on n'en a plus la clé) mais le SDK tenterait d'y ranger les nouvelles
    // clés de signature et échouerait. On retire son identifiant par défaut (comme le fait le SDK lui-même),
    // ce qui est sans effet tant que rien d'autre n'est créé : sans approbation, le compte reste « à récupérer ».
    // Le nouveau coffre (et sa clé au séquestre) n'est créé qu'une fois la nouvelle identité acceptée.
    await client.secretStorage.setDefaultKeyId(null)
    await crypto.bootstrapCrossSigning({
      setupNewCrossSigning: true,
      // Le SDK appelle ce rappel avec `makeRequest` ; un 401 en sort sous forme de MatrixError, que le SDK
      // relance tel quel (OutgoingRequestProcessor.makeRequestWithUIA) : on le note avant de le laisser passer.
      authUploadDeviceSigningKeys: async (makeRequest) => {
        try {
          await makeRequest(null)
        } catch (e) {
          approval = readApprovalRequest(e) ?? approval
          throw e
        }
      },
    })
  } catch (e) {
    if (approval?.url) return { status: 'needs-approval', url: approval.url }
    console.error('Réinitialisation du chiffrement impossible', approval ? 'adresse d’approbation absente' : e)
    return { status: 'failed' }
  }

  try {
    await crypto.bootstrapSecretStorage({
      createSecretStorageKey: () => crypto.createRecoveryKeyFromPassphrase(),
      setupNewSecretStorage: true,
      setupNewKeyBackup: true,
    })
    await recovery.flush()
  } catch (e) {
    console.error('Réinitialisation du chiffrement impossible', e)
    return { status: 'failed' }
  }
  return { status: 'ready' }
}
