import { describe, expect, it, vi } from 'vitest'
import { createTokenRefreshCoordinator } from './refreshCoordinator'
import {
  createTabLock,
  TAB_LOCK_NAME,
  type BroadcastChannelLike,
  type LockManagerLike,
  type TabLockController,
  type TabRole,
} from './tabLock'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

interface Waiter {
  callback: (lock: unknown) => Promise<void> | void
  resolve: () => void
  reject: (error: unknown) => void
  signal?: AbortSignal
}

// Faux navigator.locks : un seul verrou, file FIFO, libéré quand le callback se résout.
function createFakeLocks() {
  let held = false
  const queue: Waiter[] = []

  const grant = (waiter: Waiter) => {
    held = true
    Promise.resolve(waiter.callback({ name: TAB_LOCK_NAME })).then(
      () => {
        held = false
        waiter.resolve()
        serve()
      },
      (error) => {
        held = false
        waiter.reject(error)
        serve()
      },
    )
  }

  const serve = () => {
    const next = queue.shift()
    if (next) grant(next)
  }

  const locks: LockManagerLike = {
    request(_name, options, callback) {
      return new Promise<void>((resolve, reject) => {
        const waiter: Waiter = { callback, resolve, reject, signal: options.signal }
        if (options.signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'))
          return
        }
        if (!held) {
          grant(waiter)
          return
        }
        if (options.ifAvailable) {
          Promise.resolve(callback(null)).then(resolve, reject)
          return
        }
        queue.push(waiter)
        options.signal?.addEventListener('abort', () => {
          const index = queue.indexOf(waiter)
          if (index >= 0) {
            queue.splice(index, 1)
            reject(new DOMException('Aborted', 'AbortError'))
          }
        })
      })
    },
    async query() {
      return { held: held ? [{ name: TAB_LOCK_NAME }] : [] }
    },
  }
  return locks
}

interface FakeChannel extends BroadcastChannelLike {
  closed: boolean
  deliver(data: unknown): void
}

// Faux BroadcastChannel : bus partagé, un message part vers toutes les autres instances ouvertes.
function createFakeChannelBus() {
  const channels = new Set<FakeChannel>()
  return () => {
    const listeners = new Set<(event: MessageEvent) => void>()
    const channel: FakeChannel = {
      closed: false,
      postMessage(message) {
        for (const other of channels) {
          if (other !== channel && !other.closed) other.deliver(message)
        }
      },
      close() {
        channel.closed = true
        channels.delete(channel)
      },
      addEventListener(_type, listener) {
        listeners.add(listener)
      },
      removeEventListener(_type, listener) {
        listeners.delete(listener)
      },
      deliver(data) {
        for (const listener of [...listeners]) listener({ data } as MessageEvent)
      },
    }
    channels.add(channel)
    return channel
  }
}

function createEnvironment() {
  return { locks: createFakeLocks(), openChannel: createFakeChannelBus(), log: [] as string[] }
}

type Env = ReturnType<typeof createEnvironment>

function createTab(env: Env, name: string) {
  const roles: TabRole[] = []
  const channel = env.openChannel()
  const beforeRelease = vi.fn(() => {
    env.log.push(`stop:${name}`)
  })
  const ctl: TabLockController = createTabLock({
    locks: env.locks,
    channel,
    onRoleChange: (role) => {
      roles.push(role)
      env.log.push(`${name}:${role}`)
    },
    onBeforeRelease: beforeRelease,
  })
  return { ctl, roles, beforeRelease, channel }
}

describe('tabLock', () => {
  it('donne le rôle actif au premier onglet et veille au second', async () => {
    const env = createEnvironment()
    const a = createTab(env, 'A')
    const b = createTab(env, 'B')

    await a.ctl.start()
    await b.ctl.start()

    expect(a.roles).toEqual(['active'])
    expect(b.roles).toEqual(['standby'])
    expect(b.beforeRelease).not.toHaveBeenCalled()
  })

  it('bascule : arrêt, libération, puis activation dans cet ordre', async () => {
    const env = createEnvironment()
    const a = createTab(env, 'A')
    const b = createTab(env, 'B')
    await a.ctl.start()
    await b.ctl.start()
    env.log.splice(0)

    await b.ctl.takeover()

    expect(a.beforeRelease).toHaveBeenCalledOnce()
    expect(a.ctl.role).toBe('standby')
    expect(b.ctl.role).toBe('active')
    expect(env.log).toEqual(['stop:A', 'A:standby', 'B:active'])
  })

  it('n’accorde le verrou qu’après la fin de onBeforeRelease', async () => {
    const env = createEnvironment()
    const a = createTab(env, 'A')
    const b = createTab(env, 'B')
    await a.ctl.start()
    await b.ctl.start()
    let finishStop: () => void = () => {}
    a.beforeRelease.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve
        }),
    )

    const takeover = b.ctl.takeover()
    await flush()
    expect(a.ctl.role).toBe('active')
    expect(b.ctl.role).toBe('standby')

    finishStop()
    await takeover
    expect(b.ctl.role).toBe('active')
  })

  it('attend la persistance d’un rafraîchissement différé pendant la bascule', async () => {
    const env = createEnvironment()
    let finishRefresh: (response: Response) => void = () => {}
    const fetchRefresh = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finishRefresh = resolve
        }),
    )
    const refreshes = createTokenRefreshCoordinator(fetchRefresh)
    const a = createTab(env, 'A')
    const b = createTab(env, 'B')
    a.beforeRelease.mockImplementation(() => {
      env.log.push('stop:A')
      return refreshes.stop()
    })
    await a.ctl.start()
    await b.ctl.start()
    env.log.splice(0)

    const refreshing = refreshes.fetchFn('https://auth.test/token', {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'ancien' }),
    })
    const takeover = b.ctl.takeover()
    await flush()
    expect(a.ctl.role).toBe('active')
    expect(b.ctl.role).toBe('standby')

    finishRefresh(new Response(JSON.stringify({ access_token: 'nouveau', refresh_token: 'suivant' }), { status: 200 }))
    const response = await refreshing
    await response.json()
    env.log.push('tokens:persisted')
    await takeover

    expect(b.ctl.role).toBe('active')
    expect(env.log).toEqual(['stop:A', 'tokens:persisted', 'A:standby', 'B:active'])
  })

  it('détecte un verrou libre après fermeture de l’onglet actif, sans bascule automatique', async () => {
    const env = createEnvironment()
    const a = createTab(env, 'A')
    const b = createTab(env, 'B')
    await a.ctl.start()
    await b.ctl.start()

    await a.ctl.dispose()
    await flush()

    expect(await b.ctl.isAvailable()).toBe(true)
    expect(b.ctl.role).toBe('standby')

    await b.ctl.takeover()
    expect(b.ctl.role).toBe('active')
    expect(a.beforeRelease).toHaveBeenCalledOnce()
  })

  it('un seul onglet en attente prend la main quand plusieurs demandent la bascule', async () => {
    const env = createEnvironment()
    const a = createTab(env, 'A')
    const b = createTab(env, 'B')
    const c = createTab(env, 'C')
    await a.ctl.start()
    await b.ctl.start()
    await c.ctl.start()

    await Promise.all([b.ctl.takeover(), c.ctl.takeover()])

    expect(a.beforeRelease).toHaveBeenCalledOnce()
    expect(a.ctl.role).toBe('standby')
    expect(b.ctl.role).toBe('active')
    expect(c.ctl.role).toBe('standby')
  })

  it('isAvailable reflète l’état du verrou', async () => {
    const env = createEnvironment()
    const a = createTab(env, 'A')
    const b = createTab(env, 'B')
    await a.ctl.start()
    await b.ctl.start()
    await flush()
    expect(await b.ctl.isAvailable()).toBe(false)

    await a.ctl.release()
    await flush()
    expect(await b.ctl.isAvailable()).toBe(true)
  })

  it('dispose ferme le canal et attend l’arrêt du client avant de libérer le verrou', async () => {
    const env = createEnvironment()
    const a = createTab(env, 'A')
    const b = createTab(env, 'B')
    await a.ctl.start()
    await b.ctl.start()
    let finishStop: () => void = () => {}
    a.beforeRelease.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve
        }),
    )

    const disposing = a.ctl.dispose()
    await flush()
    expect(a.channel.closed).toBe(true)
    expect(a.beforeRelease).toHaveBeenCalledOnce()
    expect(await b.ctl.isAvailable()).toBe(false)

    finishStop()
    await disposing
    expect(await b.ctl.isAvailable()).toBe(true)
  })

  it('ignore un message takeover reçu alors qu’on n’est pas actif', async () => {
    const env = createEnvironment()
    const a = createTab(env, 'A')
    const b = createTab(env, 'B')
    await a.ctl.start()
    await b.ctl.start()
    const rolesBefore = [...b.roles]

    b.channel.deliver({ type: 'takeover' })
    await flush()

    expect(b.roles).toEqual(rolesBefore)
    expect(b.beforeRelease).not.toHaveBeenCalled()
    expect(a.ctl.role).toBe('active')
    expect(await b.ctl.isAvailable()).toBe(false)
  })
})
