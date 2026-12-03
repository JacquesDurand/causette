// Verrou inter-onglets : un seul onglet détient le client Matrix à la fois.
// Le verrou exclusif `navigator.locks` est tenu tant que l'onglet vit. La bascule passe par
// `BroadcastChannel` : l'onglet actif arrête son client, puis libère le verrou.

if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate())
}

export const TAB_LOCK_NAME = 'causette.active-tab'
export const TAB_CHANNEL_NAME = 'causette.tabs'

export type TabRole = 'active' | 'standby'

type TabMessage = { type: 'takeover' } | { type: 'active' }

export interface LockManagerLike {
  request(
    name: string,
    options: { mode: 'exclusive'; ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => Promise<void> | void,
  ): Promise<void>
  query(): Promise<{ held: Array<{ name: string }> }>
}

export interface BroadcastChannelLike {
  postMessage(message: unknown): void
  close(): void
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void
}

export interface TabLockOptions {
  locks?: LockManagerLike
  channel?: BroadcastChannelLike
  onRoleChange: (role: TabRole) => void
  /** Arrête le client Matrix avant que le verrou ne soit libéré. */
  onBeforeRelease: () => void | Promise<void>
}

export interface TabLockController {
  readonly role: TabRole | null
  start(): Promise<void>
  takeover(): Promise<void>
  release(): Promise<void>
  isAvailable(): Promise<boolean>
  dispose(): Promise<void>
}

const noopChannel: BroadcastChannelLike = {
  postMessage() {},
  close() {},
  addEventListener() {},
  removeEventListener() {},
}

export function createTabLock(options: TabLockOptions): TabLockController {
  const locks = options.locks ?? (navigator.locks as unknown as LockManagerLike | undefined)
  const channel =
    options.channel ??
    (typeof BroadcastChannel === 'undefined'
      ? noopChannel
      : (new BroadcastChannel(TAB_CHANNEL_NAME) as unknown as BroadcastChannelLike))

  let role: TabRole | null = null
  let releaseHeld: (() => void) | null = null
  let pending: AbortController | null = null
  let started = false
  let closed = false
  let releasePromise: Promise<void> | null = null

  function setRole(next: TabRole) {
    role = next
    options.onRoleChange(next)
  }

  function freeLock() {
    const release = releaseHeld
    releaseHeld = null
    release?.()
  }

  // Résout `true` dès que le verrou est accordé ; le callback le garde jusqu'à `freeLock()`.
  function acquire(ifAvailable: boolean, signal?: AbortSignal): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      locks!
        .request(
          TAB_LOCK_NAME,
          { mode: 'exclusive', ifAvailable, signal },
          (lock) => {
            if (!lock || closed) {
              resolve(false)
              return
            }
            resolve(true)
            return new Promise<void>((release) => {
              releaseHeld = release
            })
          },
        )
        .catch((error: unknown) => {
          if ((error as Error | undefined)?.name !== 'AbortError') console.warn('Verrou inter-onglets indisponible.')
          resolve(false)
        })
    })
  }

  function finishRelease() {
    freeLock()
    releasePromise = null
    if (!closed) setRole('standby')
  }

  function yieldLock(): Promise<void> {
    if (releasePromise) return releasePromise
    if (role !== 'active') return Promise.resolve()
    releasePromise = Promise.resolve()
      .then(() => options.onBeforeRelease())
      .then(finishRelease, (error: unknown) => {
        finishRelease()
        throw error
      })
    return releasePromise
  }

  function onMessage(event: MessageEvent) {
    const message = event.data as TabMessage | undefined
    if (closed) return
    if (message?.type === 'takeover') {
      yieldLock().catch(() => console.warn('Arrêt de Causette impossible dans cet onglet.'))
    } else if (message?.type === 'active') {
      pending?.abort()
      pending = null
    }
  }

  return {
    get role() {
      return role
    },

    async start() {
      if (started) return
      started = true
      channel.addEventListener('message', onMessage as (event: MessageEvent) => void)
      if (!locks) {
        console.warn('Verrou inter-onglets non supporté par ce navigateur.')
        setRole('active')
        return
      }
      const acquired = await acquire(true)
      if (closed) {
        freeLock()
        return
      }
      setRole(acquired ? 'active' : 'standby')
    },

    async takeover() {
      if (role === 'active' || closed) return
      channel.postMessage({ type: 'takeover' } satisfies TabMessage)
      pending?.abort()
      const controller = new AbortController()
      pending = controller
      const acquired = await acquire(false, controller.signal)
      if (pending === controller) pending = null
      if (!acquired || closed) return
      setRole('active')
      channel.postMessage({ type: 'active' } satisfies TabMessage)
    },

    async release() {
      if (role !== 'active') return
      await yieldLock()
    },

    async isAvailable() {
      if (!locks) return true
      const { held } = await locks.query()
      return !held.some((lock) => lock.name === TAB_LOCK_NAME)
    },

    async dispose() {
      if (closed) {
        await releasePromise
        return
      }
      closed = true
      pending?.abort()
      pending = null
      channel.removeEventListener('message', onMessage as (event: MessageEvent) => void)
      channel.close()
      try {
        await yieldLock()
      } catch {
        console.warn('Arrêt de Causette impossible dans cet onglet.')
      } finally {
        freeLock()
      }
    },
  }
}
