import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MatrixClient } from 'matrix-js-sdk'
import { acceptBotInvites, fetchBotUserId } from './commonGroup'

const BOT = '@causette:test'

function fakeRoom(roomId: string, membership: string, inviter?: string) {
  return {
    roomId,
    getMyMembership: () => membership,
    getMember: () => ({ events: { member: inviter ? { getSender: () => inviter } : undefined } }),
  }
}

function fakeClient(rooms: ReturnType<typeof fakeRoom>[], join = vi.fn(async () => ({}))) {
  return { client: { getUserId: () => '@marie:test', getRooms: () => rooms, joinRoom: join } as unknown as MatrixClient, join }
}

afterEach(() => vi.unstubAllGlobals())

describe('acceptBotInvites', () => {
  it('accepte l’invitation du robot', async () => {
    const { client, join } = fakeClient([fakeRoom('!commun:test', 'invite', BOT)])
    expect(await acceptBotInvites(client, BOT, new Set())).toEqual(['!commun:test'])
    expect(join).toHaveBeenCalledWith('!commun:test')
  })

  it('n’accepte jamais une invitation d’une autre personne, ni un salon déjà rejoint', async () => {
    const { client, join } = fakeClient([
      fakeRoom('!autre:test', 'invite', '@alice:test'),
      fakeRoom('!sans-expediteur:test', 'invite'),
      fakeRoom('!rejoint:test', 'join', BOT),
      fakeRoom('!quitte:test', 'leave', BOT),
    ])
    expect(await acceptBotInvites(client, BOT, new Set())).toEqual([])
    expect(join).not.toHaveBeenCalled()
  })

  it('ne confond pas un identifiant qui ressemble à celui du robot', async () => {
    const { client, join } = fakeClient([fakeRoom('!x:test', 'invite', '@causette:evil.test')])
    await acceptBotInvites(client, BOT, new Set())
    expect(join).not.toHaveBeenCalled()
  })

  it('ne réessaie pas en boucle une acceptation déjà tentée, même échouée', async () => {
    const join = vi.fn(async () => {
      throw new Error('boom')
    })
    const { client } = fakeClient([fakeRoom('!commun:test', 'invite', BOT)], join)
    const attempted = new Set<string>()
    await acceptBotInvites(client, BOT, attempted)
    await acceptBotInvites(client, BOT, attempted)
    expect(join).toHaveBeenCalledTimes(1)
  })
})

describe('fetchBotUserId', () => {
  it('lit l’identifiant publié par le service', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ user_id: BOT }))))
    expect(await fetchBotUserId()).toBe(BOT)
  })

  it.each([
    ['service indisponible (503)', () => new Response('{}', { status: 503 })],
    ['réponse inattendue', () => new Response('{"user_id": 3}')],
  ])('renvoie null : %s', async (_, make) => {
    vi.stubGlobal('fetch', vi.fn(async () => make()))
    expect(await fetchBotUserId()).toBeNull()
  })

  it('renvoie null si le service est injoignable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('network')
    }))
    expect(await fetchBotUserId()).toBeNull()
  })
})
