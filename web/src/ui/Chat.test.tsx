import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { MatrixClient } from 'matrix-js-sdk'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { Chat } from './Chat'

vi.mock('matrix-js-sdk', () => ({
  ClientEvent: { Room: 'Room' },
  RoomEvent: { Timeline: 'Room.timeline', Name: 'Room.name', MyMembership: 'Room.my_membership' },
  MatrixEventEvent: { Decrypted: 'MatrixEvent.decrypted' },
  EventType: { RoomMessage: 'm.room.message', RoomMessageEncrypted: 'm.room.encrypted', RoomEncryption: 'm.room.encryption' },
  KnownMembership: { Join: 'join', Invite: 'invite', Leave: 'leave' },
  MsgType: { Text: 'm.text' },
  Preset: { PrivateChat: 'private_chat' },
}))

// React exige ce drapeau pour act() en dehors de @testing-library.
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const NEW_ROOM = '!nouveau:localhost'

describe('Chat', () => {
  let container: HTMLDivElement
  let root: Root
  let createRoom: Mock

  const render = () => act(() => root.render(createElement(Chat, { client, encryption: 'ready', onLogout: () => {} })))
  const button = (text: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement

  let client: MatrixClient

  beforeEach(() => {
    createRoom = vi.fn(async () => ({ room_id: NEW_ROOM }))
    client = {
      getRooms: () => [],
      getRoom: (id: string) =>
        id === NEW_ROOM
          ? {
              roomId: NEW_ROOM,
              name: 'Amis',
              getMyMembership: () => 'join',
              hasEncryptionStateEvent: () => true,
              getLiveTimeline: () => ({ getEvents: () => [] }),
              getMember: () => null,
            }
          : null,
      getUser: () => null,
      getSafeUserId: () => '@alice:localhost',
      getUserId: () => '@alice:localhost',
      on: () => {},
      off: () => {},
      createRoom,
    } as unknown as MatrixClient
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('crée un groupe chiffré via la boîte de dialogue puis l’affiche', async () => {
    render()

    act(() => button('+ Nouveau groupe').click())
    const dialog = container.querySelector('dialog') as HTMLDialogElement
    expect(dialog.open).toBe(true)

    const name = dialog.querySelector('input') as HTMLInputElement
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(name, 'Amis')
      name.dispatchEvent(new Event('input', { bubbles: true }))
    })

    act(() => button('Créer').click())
    expect(createRoom).toHaveBeenCalledTimes(1)
    // Le comportement d’avant : une salle privée, chiffrée dès la création.
    expect(createRoom).toHaveBeenCalledWith({
      name: 'Amis',
      preset: 'private_chat',
      invite: undefined,
      initial_state: [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }],
    })
    expect(dialog.open).toBe(false)

    // Une fois la salle créée, la conversation est affichée.
    await act(async () => {})
    expect(container.textContent).toContain('Amis')
  })
})
