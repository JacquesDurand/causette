import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResetResult } from '../matrix/encryption'
import { ResetEncryptionScreen } from './ResetEncryptionScreen'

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

async function render(onReset: () => Promise<ResetResult>, onLogout = vi.fn()) {
  await act(async () => {
    root.render(<ResetEncryptionScreen onReset={onReset} onLogout={onLogout} />)
  })
  return onLogout
}

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((b) => b.textContent === text)
  if (!found) throw new Error(`bouton « ${text} » introuvable`)
  return found
}

async function click(text: string) {
  await act(async () => {
    button(text).click()
  })
}

function link() {
  return container.querySelector<HTMLAnchorElement>('a')
}

const needsApproval = async (): Promise<ResetResult> => ({ status: 'needs-approval', url: 'http://mas.test/account/?action=x' })

describe('ResetEncryptionScreen', () => {
  it('explique la perte de l’historique, donne le focus au titre et propose deux vrais boutons', async () => {
    const onReset = vi.fn()
    await render(onReset)

    const h1 = container.querySelector('h1')!
    expect(h1.textContent).toBe('Vos anciens messages ne pourront pas être relus sur cet appareil.')
    expect(container.textContent).toContain('Les nouveaux fonctionneront normalement.')
    expect(document.activeElement).toBe(h1)
    expect(container.querySelector('main')!.getAttribute('aria-labelledby')).toBe(h1.id)
    expect([...container.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Continuer', 'Se déconnecter'])
    expect(container.textContent).not.toContain('Plus tard')
    expect(onReset).not.toHaveBeenCalled() // jamais sans clic
  })

  it('« Se déconnecter » appelle onLogout sans réinitialiser', async () => {
    const onReset = vi.fn()
    const onLogout = await render(onReset)
    await click('Se déconnecter')
    expect(onLogout).toHaveBeenCalledOnce()
    expect(onReset).not.toHaveBeenCalled()
  })

  it('« Continuer » lance la réinitialisation une seule fois et masque les boutons pendant ce temps', async () => {
    let finish!: (r: ResetResult) => void
    const onReset = vi.fn(() => new Promise<ResetResult>((resolve) => (finish = resolve)))
    await render(onReset)

    await click('Continuer')

    expect(onReset).toHaveBeenCalledOnce()
    expect(container.querySelector('button')).toBeNull()
    expect(container.querySelector('[role="status"]')!.textContent).toBe('Un instant…')
    expect(container.querySelector('main')!.getAttribute('aria-busy')).toBe('true')
    await act(async () => finish({ status: 'ready' }))
  })

  it('affiche l’étape de confirmation avec un lien sûr vers l’adresse reçue, et le focus sur le titre', async () => {
    await render(needsApproval)
    await click('Continuer')

    const h1 = container.querySelector('h1')!
    expect(h1.textContent).toBe('Dernière étape : confirmez sur la page qui va s’ouvrir.')
    expect(container.textContent).toContain(
      'Elle utilise des mots techniques : cliquez simplement sur le bouton rouge « Terminer la réinitialisation », puis revenez ici.',
    )
    expect(document.activeElement).toBe(h1)
    const a = link()!
    expect(a.textContent).toBe('Ouvrir la page de confirmation')
    expect(a.getAttribute('href')).toBe('http://mas.test/account/?action=x')
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toBe('noopener noreferrer')
    expect([...container.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['C’est fait'])
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('« C’est fait » réessaie ; encore refusé : l’étape reste, avec un message simple', async () => {
    const onReset = vi.fn(needsApproval)
    await render(onReset)
    await click('Continuer')
    await click('C’est fait')

    expect(onReset).toHaveBeenCalledTimes(2)
    expect(container.querySelector('h1')!.textContent).toContain('Dernière étape')
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('La confirmation n’a pas encore été reçue')
    expect(link()).not.toBeNull()
  })

  it('« C’est fait » puis succès : plus rien à afficher ici (l’appli bascule d’elle-même)', async () => {
    const onReset = vi.fn<() => Promise<ResetResult>>().mockImplementationOnce(needsApproval).mockResolvedValueOnce({ status: 'ready' })
    await render(onReset)
    await click('Continuer')
    await click('C’est fait')
    expect(onReset).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('échec ou exception : retour à l’accueil de l’écran avec un message, et on peut réessayer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const onReset = vi
      .fn<() => Promise<ResetResult>>()
      .mockResolvedValueOnce({ status: 'failed' })
      .mockRejectedValueOnce(new Error('boum'))
    await render(onReset)

    await click('Continuer')
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Une erreur est survenue. Vous pouvez réessayer.')
    expect(document.activeElement).toBe(container.querySelector('h1'))

    await click('Continuer')
    expect(onReset).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Une erreur est survenue. Vous pouvez réessayer.')
  })

  it('ne met pas l’état à jour après démontage (déconnexion ou changement d’onglet pendant la réinitialisation)', async () => {
    let finish!: (r: ResetResult) => void
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await render(() => new Promise<ResetResult>((resolve) => (finish = resolve)))
    await click('Continuer')
    act(() => root.unmount())
    await act(async () => finish({ status: 'needs-approval', url: 'http://mas.test/' }))
    expect(error).not.toHaveBeenCalled()
    root = createRoot(container) // pour le démontage de afterEach
  })
})
