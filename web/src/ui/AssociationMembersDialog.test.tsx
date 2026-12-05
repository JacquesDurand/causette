import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssociationMembersDialog } from './AssociationMembersDialog'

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
  vi.restoreAllMocks()
})

interface FakeMember {
  user_id: string
  username: string
  display_name: string
  admin: boolean
}

function mockAccueil(options: { remove?: { status: number; error: string } } = {}) {
  const members: FakeMember[] = [
    { user_id: '@alice:test', username: 'alice', display_name: 'Alice', admin: true },
    { user_id: '@bob:test', username: 'bob', display_name: 'Bob Martin', admin: false },
  ]
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if ((init?.method ?? 'GET') === 'GET') return json(200, { members })
    if (options.remove) return json(options.remove.status, { error: options.remove.error })
    const username = decodeURIComponent(url.split('/').pop()!)
    members.splice(members.findIndex((m) => m.username === username), 1)
    return new Response(null, { status: 204 })
  })
  return { spy, members }
}

async function renderDialog(open = true) {
  await act(async () => {
    root.render(
      <AssociationMembersDialog open={open} onClose={vi.fn()} getToken={() => 'tok'} selfUserId="@alice:test" />,
    )
  })
}

const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)

async function click(label: string) {
  const b = button(label)
  if (!b) throw new Error(`bouton introuvable : ${label}`)
  await act(async () => {
    b.click()
  })
}

const alertText = () => container.querySelector('[role="alert"]')?.textContent ?? null

describe('AssociationMembersDialog', () => {
  it('ne charge rien tant que la fenêtre est fermée', async () => {
    const { spy } = mockAccueil()
    await renderDialog(false)
    expect(spy).not.toHaveBeenCalled()
  })

  it('liste les membres et ne propose pas de se retirer soi-même', async () => {
    mockAccueil()
    await renderDialog()
    const rows = [...container.querySelectorAll('li')].map((li) => li.textContent)
    expect(rows).toEqual([
      'Alice (administrateur) (vous)',
      'Bob Martin' + 'Retirer de l’association',
    ])
    expect(button('Retirer Alice de l’association')).toBeUndefined()
    expect(button('Retirer Bob Martin de l’association')).toBeTruthy()
  })

  it('demande confirmation avant de retirer, et « Non, garder » ne fait rien', async () => {
    const { spy } = mockAccueil()
    await renderDialog()
    await click('Retirer Bob Martin de l’association')
    expect(container.textContent).toContain('Cette personne ne pourra plus lire les nouveaux messages.')
    expect(spy.mock.calls.filter((c) => c[1]?.method === 'DELETE')).toHaveLength(0)
    await click('Non, garder')
    expect(container.textContent).not.toContain('Cette personne ne pourra plus')
    expect(spy.mock.calls.filter((c) => c[1]?.method === 'DELETE')).toHaveLength(0)
  })

  it('met le focus sur « Non, garder » à l’ouverture de la confirmation', async () => {
    mockAccueil()
    await renderDialog()
    await click('Retirer Bob Martin de l’association')
    expect(document.activeElement).toBe(button('Non, garder'))
  })

  it('retire après confirmation avec le jeton Matrix, puis actualise la liste', async () => {
    const { spy, members } = mockAccueil()
    await renderDialog()
    await click('Retirer Bob Martin de l’association')
    await click('Oui, retirer')
    const [url, init] = spy.mock.calls.find((c) => c[1]?.method === 'DELETE')!
    expect(String(url)).toBe('http://localhost:8091/v1/members/bob')
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    expect(members.map((m) => m.username)).toEqual(['alice'])
    expect(container.querySelectorAll('li')).toHaveLength(1)
    const status = container.querySelector('[role="status"]')!
    expect(status.textContent).toBe('Bob Martin a été retiré·e de l’association.')
    expect(document.activeElement).toBe(status)
  })

  it('affiche un message simple si le retrait échoue et garde la personne dans la liste', async () => {
    mockAccueil({ remove: { status: 500, error: 'internal_error' } })
    await renderDialog()
    await click('Retirer Bob Martin de l’association')
    await click('Oui, retirer')
    expect(alertText()).toContain('problème')
    expect(container.textContent).toContain('Bob Martin')
  })

  it('explique un refus du service (soi-même)', async () => {
    mockAccueil({ remove: { status: 409, error: 'cannot_remove_self' } })
    await renderDialog()
    await click('Retirer Bob Martin de l’association')
    await click('Oui, retirer')
    expect(alertText()).toBe('Vous ne pouvez pas vous retirer vous-même.')
  })

  it('signale une personne déjà partie et actualise la liste', async () => {
    mockAccueil({ remove: { status: 404, error: 'member_not_found' } })
    await renderDialog()
    await click('Retirer Bob Martin de l’association')
    await click('Oui, retirer')
    expect(alertText()).toBe('Cette personne n’est plus dans l’association.')
    expect(container.textContent).not.toContain('Cette personne ne pourra plus')
  })

  it('explique que le service est injoignable', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('network'))
    await renderDialog()
    expect(alertText()).toContain('Impossible de joindre')
  })

  it('un non-admin (403) ne voit que le message d’erreur', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }),
    )
    await renderDialog()
    expect(alertText()).toBe('Seuls les administrateurs peuvent faire cela.')
    expect(container.querySelectorAll('li')).toHaveLength(0)
  })
})
