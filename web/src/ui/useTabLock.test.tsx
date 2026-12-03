import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TabLockController, TabLockOptions, TabRole } from '../matrix/tabLock'
import { useTabLock } from './useTabLock'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const createLock = vi.hoisted(() => vi.fn())
vi.mock('../matrix/tabLock', () => ({ createTabLock: createLock }))

function Harness({ onBeforeRelease }: { onBeforeRelease: () => void | Promise<void> }) {
  useTabLock(onBeforeRelease)
  return null
}

const roots = new Set<Root>()
afterEach(() => {
  for (const root of roots) act(() => root.unmount())
  roots.clear()
  createLock.mockReset()
})

function mount(onBeforeRelease: () => void | Promise<void>): Root {
  const root = createRoot(document.createElement('div'))
  roots.add(root)
  act(() => root.render(<Harness onBeforeRelease={onBeforeRelease} />))
  return root
}

describe('useTabLock', () => {
  it('attend l’arrêt du client pour libérer le verrou au démontage', async () => {
    let finishStop: () => void = () => {}
    let disposed = false
    const stop = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve
        }),
    )
    const dispose = vi.fn(async (options: TabLockOptions) => {
      await options.onBeforeRelease()
      disposed = true
    })
    createLock.mockImplementation((options: TabLockOptions) => {
      let role: TabRole | null = null
      const controller: TabLockController = {
        get role() {
          return role
        },
        start: vi.fn(async () => {
          role = 'active'
          options.onRoleChange('active')
        }),
        takeover: vi.fn(),
        release: vi.fn(),
        isAvailable: vi.fn(),
        dispose: () => dispose(options),
      }
      return controller
    })

    const root = mount(stop)
    await act(async () => Promise.resolve())
    act(() => root.unmount())
    roots.delete(root)

    expect(stop).toHaveBeenCalledOnce()
    expect(dispose).toHaveBeenCalledOnce()
    expect(disposed).toBe(false)

    finishStop()
    await act(async () => Promise.resolve())
    await act(async () => Promise.resolve())
    expect(disposed).toBe(true)
  })
})
