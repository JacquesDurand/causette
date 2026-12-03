import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { MatrixClient, Room } from 'matrix-js-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Chat } from './Chat'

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

const room = {
  roomId: '!bureau:test',
  name: 'Bureau',
  getMyMembership: () => 'join',
  getLiveTimeline: () => ({ getEvents: () => [] }),
  getLastActiveTimestamp: () => 0,
  hasEncryptionStateEvent: () => true,
  getMember: () => undefined,
} as unknown as Room

function fakeClient() {
  return {
    on: vi.fn(),
    off: vi.fn(),
    getRooms: () => [room],
    getRoom: () => room,
    getUser: () => undefined,
    getSafeUserId: () => '@alice:test',
    getUserId: () => '@alice:test',
    createRoom: vi.fn<(options: { invite?: unknown }) => Promise<{ room_id: string }>>(async () => ({
      room_id: '!nouveau:test',
    })),
    invite: vi.fn<(roomId: string, userId: string) => Promise<unknown>>(async () => ({})),
  }
}

type FakeClient = ReturnType<typeof fakeClient>

async function renderChat(client: FakeClient) {
  await act(async () => {
    root.render(<Chat client={client as unknown as MatrixClient} encryption="ready" onLogout={vi.fn()} />)
  })
}

function changeValue(input: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setValue.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((b) => b.textContent === text)
  if (!found) throw new Error(`bouton « ${text} » introuvable`)
  return found
}

async function clickButton(text: string) {
  await act(async () => {
    button(text).click()
  })
}

async function submitForm(fieldSelector: string) {
  await act(async () => {
    container.querySelector(fieldSelector)!.closest('form')!.requestSubmit()
  })
}

function alertText() {
  return container.querySelector('[role="alert"]')?.textContent ?? null
}

describe('Chat : invitations', () => {
  it('invite une personne dans un groupe existant via client.invite', async () => {
    const client = fakeClient()
    await renderChat(client)

    await clickButton('Bureau')
    await clickButton('Inviter quelqu’un')
    changeValue(container.querySelector<HTMLInputElement>('#invite-member-id')!, '@bob:test')
    await submitForm('#invite-member-id')

    expect(client.invite).toHaveBeenCalledWith('!bureau:test', '@bob:test')
    expect(container.querySelector<HTMLDialogElement>('#invite-member-id')!.closest('dialog')!.open).toBe(false)
  })

  it('crée un groupe sans invitation : createRoom sans invite, pas de client.invite', async () => {
    const client = fakeClient()
    await renderChat(client)

    await clickButton('+ Nouveau groupe')
    changeValue(container.querySelector<HTMLInputElement>('#create-group-name')!, 'Nouveau groupe')
    await submitForm('#create-group-name')

    expect(client.createRoom).toHaveBeenCalledOnce()
    expect(client.createRoom.mock.calls[0][0]).not.toHaveProperty('invite')
    expect(client.invite).not.toHaveBeenCalled()
  })

  it('crée un groupe avec invitation : createRoom sans invite, puis client.invite', async () => {
    const client = fakeClient()
    await renderChat(client)

    await clickButton('+ Nouveau groupe')
    changeValue(container.querySelector<HTMLInputElement>('#create-group-name')!, 'Nouveau groupe')
    changeValue(container.querySelector<HTMLInputElement>('#create-group-invite')!, '@bob:test')
    await submitForm('#create-group-name')

    expect(client.createRoom.mock.calls[0][0]).not.toHaveProperty('invite')
    expect(client.invite).toHaveBeenCalledWith('!nouveau:test', '@bob:test')
  })

  it('affiche le message d’erreur quand l’invitation échoue à la création', async () => {
    const client = fakeClient()
    client.invite.mockImplementation(() => Promise.reject({ errcode: 'M_NOT_FOUND' }))
    await renderChat(client)

    await clickButton('+ Nouveau groupe')
    changeValue(container.querySelector<HTMLInputElement>('#create-group-name')!, 'Nouveau groupe')
    changeValue(container.querySelector<HTMLInputElement>('#create-group-invite')!, '@nobody:test')
    await submitForm('#create-group-name')

    expect(alertText()).toBe('Personne ne correspond à cet identifiant.')
  })

  it('efface l’erreur précédente quand on crée un groupe sans invitation', async () => {
    const client = fakeClient()
    client.invite.mockImplementation(() => Promise.reject({ errcode: 'M_NOT_FOUND' }))
    await renderChat(client)

    await clickButton('+ Nouveau groupe')
    changeValue(container.querySelector<HTMLInputElement>('#create-group-name')!, 'Premier')
    changeValue(container.querySelector<HTMLInputElement>('#create-group-invite')!, '@nobody:test')
    await submitForm('#create-group-name')
    expect(alertText()).toBe('Personne ne correspond à cet identifiant.')

    await clickButton('+ Nouveau groupe')
    changeValue(container.querySelector<HTMLInputElement>('#create-group-name')!, 'Second')
    await submitForm('#create-group-name')

    expect(alertText()).toBeNull()
  })

  it('efface l’erreur précédente après une invitation réussie à la création suivante', async () => {
    const client = fakeClient()
    client.invite.mockImplementationOnce(() => Promise.reject({ errcode: 'M_NOT_FOUND' }))
    await renderChat(client)

    await clickButton('+ Nouveau groupe')
    changeValue(container.querySelector<HTMLInputElement>('#create-group-name')!, 'Premier')
    changeValue(container.querySelector<HTMLInputElement>('#create-group-invite')!, '@nobody:test')
    await submitForm('#create-group-name')
    expect(alertText()).toBe('Personne ne correspond à cet identifiant.')

    await clickButton('+ Nouveau groupe')
    changeValue(container.querySelector<HTMLInputElement>('#create-group-name')!, 'Second')
    changeValue(container.querySelector<HTMLInputElement>('#create-group-invite')!, '@bob:test')
    await submitForm('#create-group-name')

    expect(client.invite).toHaveBeenLastCalledWith('!nouveau:test', '@bob:test')
    expect(alertText()).toBeNull()
  })
})
