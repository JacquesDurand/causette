import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OtherTabScreen } from './OtherTabScreen'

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

function render(props: { canResume?: boolean; switching?: boolean; onTakeover?: () => void }) {
  act(() => {
    root.render(
      <OtherTabScreen canResume={props.canResume ?? false} switching={props.switching ?? false} onTakeover={props.onTakeover ?? vi.fn()} />,
    )
  })
}

describe('OtherTabScreen', () => {
  it('explique que Causette est ouvert ailleurs et propose un vrai bouton', () => {
    render({})

    expect(container.textContent).toContain('Causette est déjà ouvert dans un autre onglet.')
    const button = container.querySelector('button')!
    expect(button.textContent).toBe('Utiliser cet onglet')
    expect(button.tagName).toBe('BUTTON')
  })

  it('appelle onTakeover au clic', () => {
    const onTakeover = vi.fn()
    render({ onTakeover })

    act(() => container.querySelector('button')!.click())

    expect(onTakeover).toHaveBeenCalledOnce()
  })

  it('affiche le spinner et masque le bouton pendant la bascule', () => {
    render({ switching: true })

    expect(container.textContent).toContain('Ouverture dans cet onglet…')
    expect(container.querySelector('button')).toBeNull()
    expect(container.querySelector('.spinner')!.getAttribute('aria-hidden')).toBe('true')
  })

  it('propose la reprise quand l’autre onglet a été fermé', () => {
    render({ canResume: true })

    expect(container.textContent).toContain('L’autre onglet a été fermé. Vous pouvez reprendre ici.')
    expect(container.textContent).not.toContain('Causette est déjà ouvert dans un autre onglet.')
    expect(container.querySelector('button')).not.toBeNull()
  })

  it('n’affiche pas la reprise tant que l’autre onglet est ouvert', () => {
    render({ canResume: false })

    expect(container.textContent).not.toContain('Vous pouvez reprendre ici.')
  })
})
