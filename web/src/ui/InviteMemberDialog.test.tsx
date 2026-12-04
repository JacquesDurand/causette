import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InviteMemberDialog } from './InviteMemberDialog'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function renderDialog(open: boolean, onInvite: (userId: string) => Promise<unknown>, onClose: () => void) {
  act(() => {
    root.render(<InviteMemberDialog open={open} onInvite={onInvite} onClose={onClose} />)
  })
}

function changeValue(input: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setValue.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function submitAndFlush() {
  await act(async () => {
    container.querySelector('form')!.requestSubmit()
  })
}

function errorText() {
  return container.querySelector('[role="alert"]')?.textContent ?? null
}

function deferred() {
  let resolve!: (value: unknown) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('InviteMemberDialog', () => {
  it('ouvre le dialogue natif et met le focus sur l’identifiant', () => {
    renderDialog(true, vi.fn(), vi.fn())

    expect(container.querySelector('dialog')!.open).toBe(true)
    expect(document.activeElement).toBe(container.querySelector('#invite-member-id'))
  })

  it('invite un identifiant valide entouré d’espaces puis ferme le dialogue', async () => {
    const onInvite = vi.fn(async () => ({}))
    const onClose = vi.fn()
    renderDialog(true, onInvite, onClose)
    changeValue(container.querySelector('#invite-member-id')!, '  @bob:localhost  ')

    await submitAndFlush()

    expect(onInvite).toHaveBeenCalledWith('@bob:localhost')
    expect(onClose).toHaveBeenCalledOnce()
    expect(container.querySelector('dialog')!.open).toBe(false)
  })

  it('refuse un identifiant mal formé sans inviter', async () => {
    const onInvite = vi.fn(async () => ({}))
    const onClose = vi.fn()
    renderDialog(true, onInvite, onClose)
    changeValue(container.querySelector('#invite-member-id')!, 'bob')

    await submitAndFlush()

    expect(onInvite).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(errorText()).toBe('Cet identifiant n’est pas valide.')
    expect(container.querySelector('dialog')!.open).toBe(true)
  })

  it('affiche « déjà membre » et garde le dialogue ouvert', async () => {
    const onInvite = vi.fn(() => Promise.reject({ errcode: 'M_FORBIDDEN', message: '@bob:localhost is already in the room.' }))
    const onClose = vi.fn()
    renderDialog(true, onInvite, onClose)
    changeValue(container.querySelector('#invite-member-id')!, '@bob:localhost')

    await submitAndFlush()

    expect(errorText()).toBe('Cette personne fait déjà partie du groupe.')
    expect(onClose).not.toHaveBeenCalled()
    expect(container.querySelector('dialog')!.open).toBe(true)
  })

  it('affiche « introuvable » quand la personne n’existe pas', async () => {
    const onInvite = vi.fn(() => Promise.reject({ errcode: 'M_NOT_FOUND' }))
    renderDialog(true, onInvite, vi.fn())
    changeValue(container.querySelector('#invite-member-id')!, '@nobody:localhost')

    await submitAndFlush()

    expect(errorText()).toBe('Personne ne correspond à cet identifiant.')
    expect(container.querySelector('dialog')!.open).toBe(true)
  })

  it('affiche un message générique pour une erreur inconnue', async () => {
    const onInvite = vi.fn(() => Promise.reject(new Error('réseau coupé')))
    renderDialog(true, onInvite, vi.fn())
    changeValue(container.querySelector('#invite-member-id')!, '@bob:localhost')

    await submitAndFlush()

    expect(errorText()).toBe('L’invitation n’a pas pu être envoyée. Réessayez plus tard.')
    expect(container.querySelector('dialog')!.open).toBe(true)
  })

  it('annule sans inviter et vide le champ pour la prochaine ouverture', () => {
    const onInvite = vi.fn(async () => ({}))
    const onClose = vi.fn()
    renderDialog(true, onInvite, onClose)
    changeValue(container.querySelector('#invite-member-id')!, '@bob:localhost')

    act(() => container.querySelector<HTMLButtonElement>('button[type="button"]')!.click())

    expect(onInvite).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
    expect(container.querySelector('dialog')!.open).toBe(false)

    renderDialog(false, onInvite, onClose)
    renderDialog(true, onInvite, onClose)
    expect(container.querySelector<HTMLInputElement>('#invite-member-id')!.value).toBe('')
  })

  it('désactive l’invitation tant que le champ est vide', () => {
    renderDialog(true, vi.fn(), vi.fn())
    const submitButton = container.querySelector<HTMLButtonElement>('button[type="submit"]')!
    expect(submitButton.disabled).toBe(true)

    changeValue(container.querySelector('#invite-member-id')!, '   ')
    expect(submitButton.disabled).toBe(true)

    changeValue(container.querySelector('#invite-member-id')!, '@bob:localhost')
    expect(submitButton.disabled).toBe(false)
  })

  it('ignore la réussite d’une invitation fermée pendant l’envoi, quand une nouvelle boîte est ouverte', async () => {
    const pending = deferred()
    const onInvite = vi.fn(() => pending.promise)
    const onClose = vi.fn()
    renderDialog(true, onInvite, onClose)
    changeValue(container.querySelector('#invite-member-id')!, '@bob:localhost')
    await submitAndFlush()

    act(() => container.querySelector<HTMLButtonElement>('button[type="button"]')!.click())
    renderDialog(false, onInvite, onClose)
    renderDialog(true, onInvite, onClose)
    await act(async () => {
      pending.resolve({})
    })

    expect(onClose).toHaveBeenCalledOnce()
    expect(container.querySelector('dialog')!.open).toBe(true)
  })

  it('n’affiche pas l’erreur d’une invitation fermée dans la nouvelle boîte ouverte', async () => {
    const pending = deferred()
    const onInvite = vi.fn(() => pending.promise)
    renderDialog(true, onInvite, vi.fn())
    changeValue(container.querySelector('#invite-member-id')!, '@bob:localhost')
    await submitAndFlush()

    act(() => container.querySelector<HTMLButtonElement>('button[type="button"]')!.click())
    renderDialog(false, onInvite, vi.fn())
    renderDialog(true, onInvite, vi.fn())
    await act(async () => {
      pending.reject({ errcode: 'M_NOT_FOUND' })
    })

    expect(errorText()).toBeNull()
    expect(container.querySelector('dialog')!.open).toBe(true)
  })

  it('ferme sans inviter quand Échap déclenche son annulation native', () => {
    const onInvite = vi.fn(async () => ({}))
    const onClose = vi.fn()
    renderDialog(true, onInvite, onClose)

    act(() => {
      container.querySelector('dialog')!.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }))
    })

    expect(onInvite).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
    expect(container.querySelector('dialog')!.open).toBe(false)
  })
})
