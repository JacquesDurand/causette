import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JoinError } from '../accueil/join'
import { JoinScreen } from './JoinScreen'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const api = vi.hoisted(() => ({ verify: vi.fn(), redeem: vi.fn(), startLogin: vi.fn() }))

vi.mock('../accueil/join', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../accueil/join')>()),
  verifyInvitation: api.verify,
  redeemInvitation: api.redeem,
}))
vi.mock('../matrix/auth', () => ({ startLogin: api.startLogin }))
vi.mock('../matrix/config', () => ({
  APP_NAME: 'Causette',
  getConfig: () => ({ homeserverUrl: 'http://localhost:8008', organization: { name: 'Le syndicat' } }),
}))

const DEAD = 'Ce lien n’est plus valable. Demandez-en un nouveau à la personne qui vous a invité·e.'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  sessionStorage.clear()
  history.replaceState(null, '', '/rejoindre/syndicat?t=secret-token')
  api.verify.mockReset().mockResolvedValue(undefined)
  api.redeem.mockReset().mockResolvedValue('alice')
  api.startLogin.mockReset().mockResolvedValue(undefined)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function render() {
  await act(async () => root.render(<JoinScreen />))
}

function input(id: string) {
  return container.querySelector<HTMLInputElement>(`#join-${id}`)!
}

async function type(id: string, value: string) {
  const el = input(id)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function submit() {
  await act(async () => {
    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

async function fill(name = 'Alice', username = 'Alice', password = 'un-bon-mot-de-passe') {
  await type('name', name)
  await type('username', username)
  await type('password', password)
}

describe('JoinScreen', () => {
  it('retire le jeton de l’adresse, le vérifie, puis affiche le formulaire avec ses étiquettes', async () => {
    await render()
    expect(window.location.href).not.toContain('secret-token')
    expect(api.verify).toHaveBeenCalledWith('secret-token')
    expect(container.textContent).not.toContain('secret-token')
    for (const id of ['name', 'username', 'password']) {
      expect(container.querySelector(`label[for="join-${id}"]`)).not.toBeNull()
    }
    expect(input('password').type).toBe('password')
    expect(document.activeElement).toBe(container.querySelector('h1'))
    expect(container.querySelector('h1')!.textContent).toContain('Le syndicat')
  })

  it('survit à un rechargement grâce au jeton gardé dans l’onglet', async () => {
    await render()
    act(() => root.unmount())
    root = createRoot(container)
    api.verify.mockClear()
    await render()
    expect(api.verify).toHaveBeenCalledWith('secret-token')
  })

  it.each(['invitation_not_found', 'invitation_used', 'invitation_cancelled', 'invitation_expired'] as const)(
    'affiche le message prévu si la vérification répond %s',
    async (code) => {
      api.verify.mockRejectedValue(new JoinError(code))
      await render()
      expect(container.textContent).toContain(DEAD)
      expect(container.querySelector('form')).toBeNull()
      expect(document.activeElement).toBe(container.querySelector('h1'))
    },
  )

  it('affiche le message prévu sans jeton dans le lien', async () => {
    history.replaceState(null, '', '/rejoindre/syndicat')
    await render()
    expect(api.verify).not.toHaveBeenCalled()
    expect(container.textContent).toContain(DEAD)
  })

  it('propose de réessayer quand le service est injoignable', async () => {
    api.verify.mockRejectedValueOnce(new JoinError('network'))
    await render()
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('Vérifiez votre connexion')
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click())
    expect(container.querySelector('form')).not.toBeNull()
  })

  it('annonce les champs vides et met le focus sur le premier', async () => {
    await render()
    await submit()
    expect(api.redeem).not.toHaveBeenCalled()
    const alerts = [...container.querySelectorAll('[role="alert"]')].map((a) => a.textContent)
    expect(alerts).toEqual(['Indiquez votre prénom.', 'Choisissez un identifiant.', 'Choisissez un mot de passe.'])
    expect(document.activeElement).toBe(input('name'))
    expect(input('name').getAttribute('aria-invalid')).toBe('true')
    expect(input('name').getAttribute('aria-describedby')).toBe('join-name-error')
  })

  it('crée le compte puis enchaîne la connexion avec l’identifiant prérempli', async () => {
    await render()
    await fill()
    await submit()
    // identifiant normalisé en minuscules
    expect(api.redeem).toHaveBeenCalledWith('secret-token', 'alice', 'un-bon-mot-de-passe')
    expect(api.startLogin).toHaveBeenCalledWith('login', 'mxid:@alice:localhost')
    expect(sessionStorage.getItem('causette.joinToken')).toBeNull()
    expect(JSON.parse(sessionStorage.getItem('causette.pendingDisplayName')!)).toEqual({ username: 'alice', displayName: 'Alice' })
  })

  it.each([
    ['weak_password', 'password', 'trop simple'],
    ['username_taken', 'username', 'déjà pris'],
    ['invalid_username', 'username', 'sans accent'],
  ] as const)('%s : message sur le champ concerné, annoncé et focalisé', async (code, field, text) => {
    api.redeem.mockRejectedValue(new JoinError(code))
    await render()
    await fill()
    await submit()
    const alert = container.querySelector(`#join-${field}-error`)!
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.textContent).toContain(text)
    expect(input(field).getAttribute('aria-describedby')).toContain(`join-${field}-error`)
    expect(document.activeElement).toBe(input(field))
    expect(api.startLogin).not.toHaveBeenCalled()
    expect(input('name').value).toBe('Alice') // la saisie est conservée
  })

  it('affiche le message prévu si le lien devient inutilisable à l’envoi', async () => {
    api.redeem.mockRejectedValue(new JoinError('invitation_used'))
    await render()
    await fill()
    await submit()
    expect(container.textContent).toContain(DEAD)
    expect(sessionStorage.getItem('causette.joinToken')).toBeNull()
  })

  it('affiche un message générique sur une erreur réseau, sans perdre la saisie', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    api.redeem.mockRejectedValue(new JoinError('network'))
    await render()
    await fill()
    await submit()
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('Une erreur est survenue')
    expect(input('password').value).toBe('un-bon-mot-de-passe')
    expect(container.querySelector('form')).not.toBeNull()
  })
})
