import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { MatrixClient, Room } from 'matrix-js-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { unconnectedMemberNames, unconnectedNotice, useUnconnectedMembers } from './useUnconnectedMembers'

const BOT = '@causette:test'
vi.mock('../accueil/commonGroup', () => ({ fetchBotUserId: vi.fn(async () => BOT) }))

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

describe('unconnectedMemberNames', () => {
  const member = (userId: string, name: string, membership = 'invite') => ({ userId, name, membership })

  it('retient les invités et arrivés sans appareil, sauf soi-même', () => {
    const members = [
      member('@alice:test', 'Alice', 'join'),
      member('@marie:test', 'Marie', 'invite'),
      member('@paul:test', 'Paul', 'join'),
      member('@lea:test', 'Léa', 'leave'),
    ]
    const devices = new Map([['@paul:test', new Map([['PAUL', {}]])]])

    expect(unconnectedMemberNames(members, devices, '@alice:test')).toEqual(['Marie'])
  })

  it('considère qu’un membre absent de la carte d’appareils, ou à carte vide, n’en a aucun', () => {
    const members = [member('@marie:test', 'Marie'), member('@paul:test', 'Paul')]
    const devices = new Map([['@marie:test', new Map()]])

    expect(unconnectedMemberNames(members, devices, '@alice:test')).toEqual(['Marie', 'Paul'])
  })
})

describe('unconnectedMemberNames et le robot', () => {
  it('ne compte jamais le robot Causette, qui n’a pas d’appareil', () => {
    const members = [
      { userId: BOT, name: 'Causette', membership: 'join' },
      { userId: '@marie:test', name: 'Marie', membership: 'join' },
    ]
    expect(unconnectedMemberNames(members, new Map(), '@alice:test', BOT)).toEqual(['Marie'])
    // Sans identifiant du robot (service injoignable), il reste compté comme avant
    expect(unconnectedMemberNames(members, new Map(), '@alice:test', null)).toEqual(['Causette', 'Marie'])
  })
})

describe('unconnectedNotice', () => {
  it('formule le texte pour une personne, sans genre imposé', () => {
    expect(unconnectedNotice(['Marie'])).toBe(
      'Marie ne s’est pas encore connecté·e. Vos messages seront lisibles dès la première connexion.',
    )
  })

  it('accorde au masculin pluriel pour plusieurs personnes', () => {
    expect(unconnectedNotice(['Marie', 'Paul'])).toBe(
      'Marie et Paul ne se sont pas encore connectés. Vos messages seront lisibles dès leur première connexion.',
    )
    expect(unconnectedNotice(['Marie', 'Paul', 'Léa'])).toBe(
      'Marie, Paul et Léa ne se sont pas encore connectés. Vos messages seront lisibles dès leur première connexion.',
    )
  })
})

type Listener = (...args: unknown[]) => void

interface FakeMember {
  roomId: string
  userId: string
  name: string
  membership: string
}

function fakeClient(devices: Record<string, string[]>) {
  const listeners = new Map<string, Set<Listener>>()
  const getUserDeviceInfo = vi.fn(async (userIds: string[]) => {
    const map = new Map<string, Map<string, unknown>>()
    for (const userId of userIds) {
      if (devices[userId]) map.set(userId, new Map(devices[userId].map((id) => [id, {}])))
    }
    return map
  })
  return {
    getUserDeviceInfo,
    client: {
      getUserId: () => '@alice:test',
      getCrypto: () => ({ getUserDeviceInfo }),
      on: vi.fn((event: string, listener: Listener) => {
        if (!listeners.has(event)) listeners.set(event, new Set())
        listeners.get(event)!.add(listener)
      }),
      off: vi.fn((event: string, listener: Listener) => {
        listeners.get(event)?.delete(listener)
      }),
    },
    emit: (event: string, ...args: unknown[]) => {
      for (const listener of listeners.get(event) ?? []) listener(...args)
    },
  }
}

function fakeRoom(roomId: string, members: FakeMember[]) {
  return {
    roomId,
    loadMembersIfNeeded: async () => {},
    getMembers: () => members.filter((m) => m.roomId === roomId),
    getMember: (userId: string) => members.find((m) => m.roomId === roomId && m.userId === userId),
  }
}

function Probe({ client, room }: { client: MatrixClient; room: Room }) {
  const names = useUnconnectedMembers(client, room)
  return <p role="status">{names.length > 0 ? unconnectedNotice(names) : ''}</p>
}

async function render(client: unknown, room: unknown) {
  await act(async () => {
    root.render(<Probe client={client as MatrixClient} room={room as Room} />)
  })
}

function statusText() {
  return container.querySelector('[role="status"]')?.textContent ?? ''
}

async function flush() {
  await act(async () => {})
}

const marie = (roomId: string, membership = 'invite'): FakeMember => ({ roomId, userId: '@marie:test', name: 'Marie', membership })

describe('useUnconnectedMembers', () => {
  it('affiche le bandeau pour un invité sans appareil, puis le masque dès qu’il en a un', async () => {
    const fake = fakeClient({})
    const room = fakeRoom('!bureau:test', [marie('!bureau:test')])
    await render(fake.client, room)
    await flush()

    expect(statusText()).toBe(
      'Marie ne s’est pas encore connecté·e. Vos messages seront lisibles dès la première connexion.',
    )

    fake.getUserDeviceInfo.mockResolvedValueOnce(new Map([['@marie:test', new Map([['MARIE', {}]])]]))
    await act(async () => {
      fake.emit('crypto.devicesUpdated', ['@marie:test'], false)
    })

    expect(statusText()).toBe('')
  })

  it('n’affiche pas le bandeau pour le seul robot du groupe commun', async () => {
    const fake = fakeClient({})
    const room = fakeRoom('!commun:test', [{ roomId: '!commun:test', userId: BOT, name: 'Causette', membership: 'join' }])
    await render(fake.client, room)
    await flush()
    expect(statusText()).toBe('')
  })

  it('ignore une mise à jour d’appareils qui ne concerne aucun membre du groupe', async () => {
    const fake = fakeClient({})
    const room = fakeRoom('!bureau:test', [marie('!bureau:test')])
    await render(fake.client, room)
    await flush()
    fake.getUserDeviceInfo.mockClear()

    await act(async () => {
      fake.emit('crypto.devicesUpdated', ['@inconnu:test'], false)
    })

    expect(fake.getUserDeviceInfo).not.toHaveBeenCalled()
  })

  it('met à jour le bandeau quand un membre arrive', async () => {
    const fake = fakeClient({})
    const members: FakeMember[] = [marie('!bureau:test', 'join')]
    const room = fakeRoom('!bureau:test', members)
    await render(fake.client, room)
    await flush()
    expect(statusText()).toContain('Marie ne s’est pas encore connecté·e')

    members.push({ roomId: '!bureau:test', userId: '@paul:test', name: 'Paul', membership: 'invite' })
    await act(async () => {
      fake.emit('RoomMember.membership', {}, members[1])
    })

    expect(statusText()).toBe(
      'Marie et Paul ne se sont pas encore connectés. Vos messages seront lisibles dès leur première connexion.',
    )
  })

  it('n’affiche pas le bandeau d’un groupe précédent après un changement de groupe, même si sa réponse arrive plus tard', async () => {
    const fake = fakeClient({ '@paul:test': ['PAUL'] })
    const membersA: FakeMember[] = [marie('!a:test')]
    const membersB: FakeMember[] = [{ roomId: '!b:test', userId: '@paul:test', name: 'Paul', membership: 'join' }]
    const roomA = fakeRoom('!a:test', membersA)
    const roomB = fakeRoom('!b:test', membersB)

    let resolveA!: (value: Map<string, Map<string, unknown>>) => void
    fake.getUserDeviceInfo.mockImplementationOnce(
      () => new Promise((resolve) => (resolveA = resolve)),
    )
    await render(fake.client, roomA)
    await render(fake.client, roomB)
    await flush()
    expect(statusText()).toBe('')

    await act(async () => {
      resolveA(new Map())
    })

    expect(statusText()).toBe('')
  })
})
