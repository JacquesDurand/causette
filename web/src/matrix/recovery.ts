// Où vit la clé de récupération (clé du "secret storage" Matrix).
// L'abstraction RecoveryProvider permet de changer de stratégie sans toucher au reste :
//   - EscrowRecoveryProvider : séquestre sur l'instance (MVP, l'admin est de confiance)
//   - plus tard : PasskeyRecoveryProvider (WebAuthn PRF) si l'admin entre dans le modèle de menace
import { getConfig } from './config'

export interface RecoveryKey {
  keyId: string
  key: Uint8Array<ArrayBuffer>
}

export interface RecoveryProvider {
  save(recovery: RecoveryKey): Promise<void>
  load(): Promise<RecoveryKey | null>
}

const b64 = {
  encode: (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)),
  decode: (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)),
}

/** Séquestre sur l'instance, authentifié par le jeton d'accès Matrix. */
export class EscrowRecoveryProvider implements RecoveryProvider {
  private getAccessToken: () => string | null
  private baseUrl: string

  constructor(getAccessToken: () => string | null, baseUrl = getConfig().escrowUrl) {
    this.getAccessToken = getAccessToken
    this.baseUrl = baseUrl
  }

  private async request(method: 'GET' | 'PUT', body?: unknown): Promise<Response> {
    const token = this.getAccessToken()
    if (!token) throw new Error('Pas de session active')
    return fetch(`${this.baseUrl}/v1/recovery-key`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
  }

  async save({ keyId, key }: RecoveryKey): Promise<void> {
    const res = await this.request('PUT', { key_id: keyId, key: b64.encode(key) })
    if (!res.ok) throw new Error(`Séquestre : échec de l'enregistrement (${res.status})`)
  }

  async load(): Promise<RecoveryKey | null> {
    const res = await this.request('GET')
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`Séquestre : échec de la lecture (${res.status})`)
    const { key_id, key } = (await res.json()) as { key_id: string; key: string }
    return { keyId: key_id, key: b64.decode(key) }
  }
}

/**
 * Cache mémoire + suivi de l'enregistrement en cours.
 * Le SDK demande la clé plusieurs fois de suite, et nous signale une nouvelle clé
 * via un callback synchrone : on garde la promesse pour pouvoir l'attendre (flush).
 */
export class RecoveryKeyManager {
  private cached: RecoveryKey | null = null
  private pendingSave: Promise<void> = Promise.resolve()

  private provider: RecoveryProvider

  constructor(provider: RecoveryProvider) {
    this.provider = provider
  }

  onNewKey(key: RecoveryKey): void {
    this.cached = key
    this.pendingSave = this.provider.save(key)
  }

  async get(): Promise<RecoveryKey | null> {
    this.cached ??= await this.provider.load()
    return this.cached
  }

  /** Attend que la dernière clé créée soit bien en sécurité (lève une erreur sinon). */
  flush(): Promise<void> {
    return this.pendingSave
  }
}
