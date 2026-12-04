import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ClientEvent, type MatrixClient, type Room } from 'matrix-js-sdk'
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

function fakeRoom(roomId: string, name: string) {
  return {
    roomId,
    name,
    getMyMembership: () => 'join',
    getLiveTimeline: () => ({ getEvents: () => [] }),
    getLastActiveTimestamp: () => 0,
    hasEncryptionStateEvent: () => true,
    getMember: () => undefined,
  } as unknown as Room
}

function fakeClient() {
  const listeners = new Map<unknown, Set<() => void>>()
  const rooms = new Map<string, Room>([['!bureau:test', fakeRoom('!bureau:test', 'Bureau')]])
  let created = 0
  return {
    on: vi.fn((event: unknown, listener: () => void) => {
      listeners.set(event, (listeners.get(event) ?? new Set()).add(listener))
    }),
    off: vi.fn((event: unknown, listener: () => void) => {
      listeners.get(event)?.delete(listener)
    }),
    getCrypto: () => undefined,
    getRooms: () => [...rooms.values()],
    getRoom: (roomId: string) => rooms.get(roomId) ?? null,
    getUser: () => undefined,
    getSafeUserId: () => '@alice:test',
    getUserId: () => '@alice:test',
    createRoom: vi.fn<(options: { name: string; invite?: unknown }) => Promise<{ room_id: string }>>(async ({ name }) => {
      created += 1
      const roomId = `!nouveau${created}:test`
      rooms.set(roomId, fakeRoom(roomId, name))
      listeners.get(ClientEvent.Room)?.forEach((listener) => listener())
      return { room_id: roomId }
    }),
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

function deferred() {
  let reject!: (reason: unknown) => void
  let resolve!: (value: unknown) => void
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function createGroupWithInvite(name: string, invite: string) {
  await clickButton('+ Nouveau groupe')
  changeValue(container.querySelector<HTMLInputElement>('#create-group-name')!, name)
  changeValue(container.querySelector<HTMLInputElement>('#create-group-invite')!, invite)
  await submitForm('#create-group-name')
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
    expect(client.invite).toHaveBeenCalledWith('!nouveau1:test', '@bob:test')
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

  it('n’affiche pas l’erreur d’un groupe précédent quand on crée un groupe sans invitation', async () => {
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

  it('n’affiche pas le bandeau d’un groupe quand on ouvre un autre groupe, même si l’invitation échoue plus tard', async () => {
    const client = fakeClient()
    const pending = deferred()
    client.invite.mockImplementationOnce(() => pending.promise)
    await renderChat(client)

    await createGroupWithInvite('Premier', '@nobody:test')
    await clickButton('Bureau')
    await act(async () => {
      pending.reject({ errcode: 'M_NOT_FOUND' })
    })

    expect(alertText()).toBeNull()

    await clickButton('Premier')
    expect(alertText()).toBe('Personne ne correspond à cet identifiant.')
  })

  it('la réussite d’une invitation n’efface pas le bandeau d’un autre groupe', async () => {
    const client = fakeClient()
    const first = deferred()
    const second = deferred()
    client.invite.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
    await renderChat(client)

    await createGroupWithInvite('Premier', '@nobody:test')
    await createGroupWithInvite('Second', '@bob:test')
    await act(async () => {
      first.reject({ errcode: 'M_NOT_FOUND' })
    })
    await act(async () => {
      second.resolve({})
    })

    await clickButton('Premier')
    expect(alertText()).toBe('Personne ne correspond à cet identifiant.')
  })

  it('deux invitations qui échouent dans l’ordre inverse gardent chacune leur message', async () => {
    const client = fakeClient()
    const first = deferred()
    const second = deferred()
    client.invite.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
    await renderChat(client)

    await createGroupWithInvite('Premier', '@nobody:test')
    await createGroupWithInvite('Second', '@bob:test')
    await act(async () => {
      second.reject({ errcode: 'M_INVALID_PARAM' })
    })
    await act(async () => {
      first.reject({ errcode: 'M_NOT_FOUND' })
    })

    expect(alertText()).toBe('Cet identifiant n’est pas valide.')
    await clickButton('Premier')
    expect(alertText()).toBe('Personne ne correspond à cet identifiant.')
  })
})
