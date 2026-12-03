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
  it('fait attendre le nouvel effet HMR jusqu’à l’arrêt du client de l’ancien effet', async () => {
    const starts: Array<ReturnType<typeof vi.fn>> = []
    createLock.mockImplementation((options: TabLockOptions) => {
      let role: TabRole | null = null
      const start = vi.fn(async () => {
        role = 'active'
        options.onRoleChange('active')
      })
      starts.push(start)
      const controller: TabLockController = {
        get role() {
          return role
        },
        start,
        takeover: vi.fn(),
        release: vi.fn(),
        isAvailable: vi.fn(),
        dispose: vi.fn(async () => {
          await options.onBeforeRelease()
        }),
      }
      return controller
    })
    let finishStop: () => void = () => {}
    const firstStop = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve
        }),
    )

    const first = mount(firstStop)
    await act(async () => Promise.resolve())
    expect(starts[0]).toHaveBeenCalledOnce()

    act(() => first.unmount())
    roots.delete(first)
    expect(firstStop).toHaveBeenCalledOnce()

    mount(vi.fn())
    await act(async () => Promise.resolve())
    expect(starts).toHaveLength(2)
    expect(starts[1]).not.toHaveBeenCalled()

    finishStop()
    await act(async () => Promise.resolve())
    await act(async () => Promise.resolve())
    expect(starts[1]).toHaveBeenCalledOnce()
  })
})
