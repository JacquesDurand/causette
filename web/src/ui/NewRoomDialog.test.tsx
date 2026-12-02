import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NewRoomDialog } from './NewRoomDialog'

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

function render(open: boolean, handlers: { onCreate?: () => void; onClose?: () => void } = {}) {
  const onCreate = vi.fn(handlers.onCreate)
  const onClose = vi.fn(handlers.onClose)
  act(() => root.render(<NewRoomDialog open={open} onCreate={onCreate} onClose={onClose} />))
  const dialog = container.querySelector('dialog')!
  return { dialog, onCreate, onClose }
}

function type(input: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setValue.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const nameInput = () => container.querySelector<HTMLInputElement>('input')!
const inviteInput = () => container.querySelectorAll<HTMLInputElement>('input')[1]!
const createButton = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Créer')!
const cancelButton = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Annuler')!
const submitForm = () => act(() => container.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })))

describe('NewRoomDialog', () => {
  it('reste fermée tant que open est faux', () => {
    const { dialog } = render(false)
    expect(dialog.open).toBe(false)
  })

  it('s’ouvre et place le focus sur le champ « Nom du groupe »', () => {
    const { dialog } = render(true)
    expect(dialog.open).toBe(true)
    expect(document.activeElement).toBe(nameInput())
  })

  it('désactive « Créer » tant que le nom est vide ou ne contient que des espaces', () => {
    render(true)
    expect(createButton().disabled).toBe(true)
    type(nameInput(), '   ')
    expect(createButton().disabled).toBe(true)
    type(nameInput(), 'Bureau')
    expect(createButton().disabled).toBe(false)
  })

  it('ne crée rien si le nom est vide', () => {
    const { onCreate } = render(true)
    submitForm()
    type(nameInput(), '  ')
    submitForm()
    expect(onCreate).not.toHaveBeenCalled()
  })

  it('crée le groupe avec le nom sans espaces superflus, sans invitation', () => {
    const { onCreate } = render(true)
    type(nameInput(), '  Bureau  ')
    submitForm()
    expect(onCreate).toHaveBeenCalledOnce()
    expect(onCreate).toHaveBeenCalledWith('Bureau', undefined)
  })

  it('transmet l’invitation facultative quand elle est remplie', () => {
    const { onCreate } = render(true)
    type(nameInput(), 'Bureau')
    type(inviteInput(), ' @alice:localhost ')
    submitForm()
    expect(onCreate).toHaveBeenCalledWith('Bureau', '@alice:localhost')
  })

  it('« Annuler » ferme la boîte sans rien créer', () => {
    const { dialog, onCreate, onClose } = render(true)
    type(nameInput(), 'Bureau')
    act(() => cancelButton().click())
    expect(dialog.open).toBe(false)
    expect(onClose).toHaveBeenCalled()
    expect(onCreate).not.toHaveBeenCalled()
  })

  it('prévient le parent quand la boîte est fermée par Échap', () => {
    const { dialog, onClose } = render(true)
    act(() => dialog.close())
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('se vide après une création', () => {
    render(true)
    type(nameInput(), 'Bureau')
    submitForm()
    expect(nameInput().value).toBe('')
  })
})
