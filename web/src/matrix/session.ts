// Persistance de la session (spike : localStorage ; plus tard stockage chiffré / Keychain via Capacitor)
export interface StoredSession {
  userId: string
  deviceId: string
  accessToken: string
  refreshToken?: string
  clientId: string
}

const KEY = 'causette.session'

export function loadSession(): StoredSession | null {
  const raw = localStorage.getItem(KEY)
  return raw ? (JSON.parse(raw) as StoredSession) : null
}

export function saveSession(session: StoredSession): void {
  localStorage.setItem(KEY, JSON.stringify(session))
}

export function clearSession(): void {
  localStorage.removeItem(KEY)
}

// --- Nettoyage des données locales -------------------------------------------------
// Les bases IndexedDB du SDK ne peuvent pas être supprimées tant que le client tourne :
// on marque le nettoyage, on recharge la page, et on nettoie au démarrage.

const WIPE_KEY = 'causette.wipePending'
export type WipeReason = 'logout' | 'expired'

export function scheduleWipeAndReload(reason: WipeReason): void {
  clearSession()
  localStorage.setItem(WIPE_KEY, reason)
  window.location.reload()
}

/** À appeler au démarrage, avant de créer le client. Renvoie la raison du nettoyage s'il a eu lieu. */
export async function wipeIfPending(): Promise<WipeReason | null> {
  const reason = localStorage.getItem(WIPE_KEY) as WipeReason | null
  if (!reason) return null
  const dbs = await indexedDB.databases()
  await Promise.all(
    dbs
      .filter((d) => d.name?.startsWith('matrix-js-sdk'))
      .map(
        (d) =>
          new Promise<void>((resolve) => {
            const req = indexedDB.deleteDatabase(d.name!)
            req.onsuccess = req.onerror = req.onblocked = () => resolve()
          }),
      ),
  )
  for (const k of Object.keys(localStorage)) {
    if (
      k.startsWith('mxjssdk_') ||
      k.startsWith('causette.recovery.') ||
      k.startsWith('causette.historyCatchup.')
    ) {
      localStorage.removeItem(k)
    }
  }
  localStorage.removeItem(WIPE_KEY)
  return reason
}
