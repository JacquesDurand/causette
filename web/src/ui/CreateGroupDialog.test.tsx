import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CreateGroupDialog } from './CreateGroupDialog'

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

function renderDialog(open: boolean, onCreate: (name: string, invite?: string) => void, onClose: () => void) {
  act(() => {
    root.render(<CreateGroupDialog open={open} onCreate={onCreate} onClose={onClose} />)
  })
}

function changeValue(input: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setValue.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('CreateGroupDialog', () => {
  it('ouvre le dialogue natif et met le focus sur le nom', () => {
    renderDialog(true, vi.fn(), vi.fn())

    expect(container.querySelector('dialog')!.open).toBe(true)
    expect(document.activeElement).toBe(container.querySelector('#create-group-name'))
  })

  it('valide le nom et l’invitation avec le formulaire', () => {
    const onCreate = vi.fn()
    const onClose = vi.fn()
    renderDialog(true, onCreate, onClose)
    changeValue(container.querySelector('#create-group-name')!, '  Les ami·es  ')
    changeValue(container.querySelector('#create-group-invite')!, '  @bob:localhost  ')

    act(() => container.querySelector('form')!.requestSubmit())

    expect(onCreate).toHaveBeenCalledWith('Les ami·es', '@bob:localhost')
    expect(onClose).toHaveBeenCalledOnce()
    expect(container.querySelector('dialog')!.open).toBe(false)
  })

  it('refuse une invitation mal formée avant de créer le groupe', () => {
    const onCreate = vi.fn()
    const onClose = vi.fn()
    renderDialog(true, onCreate, onClose)
    changeValue(container.querySelector('#create-group-name')!, 'Les ami·es')
    changeValue(container.querySelector('#create-group-invite')!, 'bob')

    act(() => container.querySelector('form')!.requestSubmit())

    expect(onCreate).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Cet identifiant n’est pas valide.')
    expect(container.querySelector('dialog')!.open).toBe(true)
  })

  it('annule sans créer et vide les champs pour la prochaine ouverture', () => {
    const onCreate = vi.fn()
    const onClose = vi.fn()
    renderDialog(true, onCreate, onClose)
    changeValue(container.querySelector('#create-group-name')!, 'Groupe à abandonner')

    act(() => container.querySelector<HTMLButtonElement>('button[type="button"]')!.click())

    expect(onCreate).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
    expect(container.querySelector('dialog')!.open).toBe(false)

    renderDialog(false, onCreate, onClose)
    renderDialog(true, onCreate, onClose)
    expect(container.querySelector<HTMLInputElement>('#create-group-name')!.value).toBe('')
  })

  it('désactive la création si le nom est vide ou ne contient que des espaces', () => {
    const onCreate = vi.fn()
    const onClose = vi.fn()
    renderDialog(true, onCreate, onClose)
    const submitButton = container.querySelector<HTMLButtonElement>('button[type="submit"]')!
    expect(submitButton.disabled).toBe(true)

    changeValue(container.querySelector('#create-group-name')!, '   ')
    expect(submitButton.disabled).toBe(true)
    act(() => container.querySelector('form')!.requestSubmit())

    expect(onCreate).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(container.querySelector('dialog')!.open).toBe(true)
  })

  it('ferme le dialogue quand Échap déclenche son annulation native', () => {
    const onCreate = vi.fn()
    const onClose = vi.fn()
    renderDialog(true, onCreate, onClose)

    act(() => {
      container.querySelector('dialog')!.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }))
    })

    expect(onCreate).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
    expect(container.querySelector('dialog')!.open).toBe(false)
  })
})
