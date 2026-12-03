import { describe, expect, it, vi } from 'vitest'
import { applyTheme, contrastRatio, parseHexColor, relativeLuminance } from './theme'

function detachedRoot(): HTMLElement {
  return document.createElement('div')
}

describe('parseHexColor', () => {
  it('accepte les formats #rgb et #rrggbb, sans tenir compte de la casse', () => {
    expect(parseHexColor('#fff')).toEqual({ r: 255, g: 255, b: 255 })
    expect(parseHexColor('#2F6F4F')).toEqual({ r: 47, g: 111, b: 79 })
  })

  it('refuse les couleurs invalides', () => {
    for (const value of ['bleu', '#12', '#12345', '']) {
      expect(parseHexColor(value)).toBeNull()
    }
  })
})

describe('relativeLuminance', () => {
  it('vaut 0 pour le noir et 1 pour le blanc', () => {
    expect(relativeLuminance('#000000')).toBeCloseTo(0, 10)
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 10)
  })

  it('renvoie null pour une couleur invalide', () => {
    expect(relativeLuminance('pas une couleur')).toBeNull()
  })
})

describe('contrastRatio', () => {
  it('vaut 21 entre noir et blanc, dans les deux sens', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 10)
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 10)
  })

  it('vaut 1 pour une même couleur', () => {
    expect(contrastRatio('#2f6f4f', '#2f6f4f')).toBeCloseTo(1, 10)
  })

  it('respecte la frontière WCAG AA de 4.5:1', () => {
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 1)
    expect(contrastRatio('#767676', '#ffffff')!).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 1)
    expect(contrastRatio('#777777', '#ffffff')!).toBeLessThan(4.5)
  })

  it('renvoie null si une couleur est invalide', () => {
    expect(contrastRatio('bleu', '#ffffff')).toBeNull()
    expect(contrastRatio('#000000', '')).toBeNull()
  })
})

describe('applyTheme', () => {
  it('ne pose aucune variable sans accent ni thème', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const root = detachedRoot()

    applyTheme(undefined, root)
    applyTheme({}, root)

    expect(root.style.getPropertyValue('--accent')).toBe('')
    expect(root.style.getPropertyValue('--accent-text')).toBe('')
    expect(warn).not.toHaveBeenCalled()
  })

  it('pose les deux variables pour une paire au contraste suffisant', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const root = detachedRoot()

    applyTheme({ accent: '#2f6f4f', accentContrast: '#ffffff' }, root)

    expect(root.style.getPropertyValue('--accent')).toBe('#2f6f4f')
    expect(root.style.getPropertyValue('--accent-text')).toBe('#ffffff')
    expect(warn).not.toHaveBeenCalled()
  })

  it('utilise le blanc comme texte quand accentContrast est absent', () => {
    const root = detachedRoot()

    applyTheme({ accent: '#2f6f4f' }, root)

    expect(root.style.getPropertyValue('--accent')).toBe('#2f6f4f')
    expect(root.style.getPropertyValue('--accent-text')).toBe('#ffffff')
  })

  it('refuse un contraste insuffisant et garde les couleurs par défaut', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const root = detachedRoot()

    applyTheme({ accent: '#777777', accentContrast: '#ffffff' }, root)

    expect(root.style.getPropertyValue('--accent')).toBe('')
    expect(root.style.getPropertyValue('--accent-text')).toBe('')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toContain('contraste')
  })

  it('refuse une couleur invalide et avertit', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const root = detachedRoot()

    applyTheme({ accent: 'bleu' }, root)

    expect(root.style.getPropertyValue('--accent')).toBe('')
    expect(root.style.getPropertyValue('--accent-text')).toBe('')
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("applique les variables sur la racine passée en paramètre", () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const root = detachedRoot()
    const before = document.documentElement.style.getPropertyValue('--accent')

    applyTheme({ accent: '#2f6f4f', accentContrast: '#ffffff' }, root)

    expect(root.style.getPropertyValue('--accent')).toBe('#2f6f4f')
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe(before)
  })
})
