import { useCallback, useEffect, useRef, useState } from 'react'
import { createTabLock, type TabLockController } from '../matrix/tabLock'

export type TabUiState = 'starting' | 'active' | 'standby' | 'switching'

export interface TabLockHook {
  state: TabUiState
  canResume: boolean
  takeover: () => Promise<void>
}

const RESUME_CHECK_MS = 2000

// React peut recréer les effets lors d'un rafraîchissement HMR : le nouvel onglet
// attend que l'ancien effet ait arrêté son client et libéré le verrou.
let previousDispose: Promise<void> = Promise.resolve()

export function useTabLock(onBeforeRelease: () => void | Promise<void>): TabLockHook {
  const [state, setState] = useState<TabUiState>('starting')
  const [canResume, setCanResume] = useState(false)
  const lockRef = useRef<TabLockController | null>(null)
  const releaseRef = useRef(onBeforeRelease)

  useEffect(() => {
    releaseRef.current = onBeforeRelease
  })

  useEffect(() => {
    let disposed = false
    const beforeStart = previousDispose
    const lock = createTabLock({
      onRoleChange: (role) => {
        if (role === 'active') setCanResume(false)
        setState(role)
      },
      onBeforeRelease: () => releaseRef.current(),
    })
    lockRef.current = lock
    void beforeStart.then(() => {
      if (!disposed) return lock.start()
    })
    return () => {
      disposed = true
      const disposing = lock.dispose()
      previousDispose = Promise.all([beforeStart, disposing]).then(() => undefined)
      lockRef.current = null
    }
  }, [])

  useEffect(() => {
    const lock = lockRef.current
    if (state !== 'standby' || !lock) return
    let cancelled = false
    const check = () => {
      lock.isAvailable().then(
        (free) => {
          if (!cancelled) setCanResume(free)
        },
        () => {
          if (!cancelled) setCanResume(false)
        },
      )
    }
    check()
    const interval = setInterval(check, RESUME_CHECK_MS)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      cancelled = true
      clearInterval(interval)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [state])

  const takeover = useCallback(async () => {
    const lock = lockRef.current
    if (!lock) return
    setState('switching')
    await lock.takeover()
    if (lock.role !== 'active') setState('standby')
  }, [])

  return { state, canResume, takeover }
}
