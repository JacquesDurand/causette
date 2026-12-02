import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { NewGroupDialog } from './NewGroupDialog'

// React exige ce drapeau pour act() en dehors de @testing-library.
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

describe('NewGroupDialog', () => {
  let container: HTMLDivElement
  let root: Root
  let onCreate: Mock<(name: string, invite?: string) => void>
  let onCancel: Mock<() => void>

  const dialog = () => container.querySelector('dialog') as HTMLDialogElement
  const inputs = () => [...dialog().querySelectorAll<HTMLInputElement>('input')]
  const button = (text: string) =>
    [...dialog().querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement

  const render = (open: boolean) => act(() => root.render(createElement(NewGroupDialog, { open, onCreate, onCancel })))

  /** Écrit dans un champ contrôlé comme le ferait un vrai clavier. */
  const type = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }

  const press = (key: string, target: HTMLElement) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))

  beforeEach(() => {
    onCreate = vi.fn()
    onCancel = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('ouvre la boîte et met le focus sur le champ « Nom du groupe »', () => {
    render(true)
    expect(dialog().open).toBe(true)
    expect(inputs()[0]).toBe(document.activeElement)
  })

  it('crée le groupe quand on clique sur « Créer »', () => {
    render(true)
    act(() => type(inputs()[0], 'Amis du syndicat'))
    act(() => button('Créer').click())
    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(onCreate).toHaveBeenCalledWith('Amis du syndicat', undefined)
    expect(onCancel).not.toHaveBeenCalled()
    expect(dialog().open).toBe(false)
  })

  it('valide avec la touche Entrée', () => {
    render(true)
    act(() => type(inputs()[0], 'Amis'))
    act(() => press('Enter', inputs()[0]))
    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(onCreate).toHaveBeenCalledWith('Amis', undefined)
    expect(dialog().open).toBe(false)
  })

  it('refuse un nom vide : « Créer » désactivé, Entrée sans effet', () => {
    render(true)
    expect(button('Créer').disabled).toBe(true)
    act(() => press('Enter', inputs()[0]))
    expect(onCreate).not.toHaveBeenCalled()
    expect(dialog().open).toBe(true)
    // Des espaces ne suffisent pas non plus.
    act(() => type(inputs()[0], '   '))
    expect(button('Créer').disabled).toBe(true)
  })

  it('annule sans créer quand on clique sur « Annuler »', () => {
    render(true)
    act(() => type(inputs()[0], 'Amis'))
    act(() => button('Annuler').click())
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onCreate).not.toHaveBeenCalled()
    expect(dialog().open).toBe(false)
  })

  it('ferme la boîte avec la touche Échap', () => {
    render(true)
    act(() => type(inputs()[0], 'Amis'))
    act(() => press('Escape', inputs()[0]))
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onCreate).not.toHaveBeenCalled()
    expect(dialog().open).toBe(false)
  })

  it('transmet l’invitation facultative, sans les espaces autour', () => {
    render(true)
    act(() => type(inputs()[0], 'Amis'))
    act(() => type(inputs()[1], '  @bob:localhost  '))
    act(() => button('Créer').click())
    expect(onCreate).toHaveBeenCalledWith('Amis', '@bob:localhost')
  })

  it('referme la boîte sans annulation quand le parent le demande', () => {
    render(true)
    act(() => type(inputs()[0], 'Amis'))
    render(false)
    expect(dialog().open).toBe(false)
    expect(onCancel).not.toHaveBeenCalled()
    expect(onCreate).not.toHaveBeenCalled()
  })

  it('réouvre la boîte avec des champs vides', () => {
    render(true)
    act(() => type(inputs()[0], 'Amis'))
    act(() => button('Annuler').click())
    render(false)
    render(true)
    expect(dialog().open).toBe(true)
    expect(inputs()[0].value).toBe('')
    expect(inputs()[1].value).toBe('')
    expect(button('Créer').disabled).toBe(true)
  })
})
