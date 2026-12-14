import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseConfig } from '../matrix/config'
import { applyTheme, contrastRatio, FONT_STACKS, parseColor, parseHexColor, relativeLuminance, THEME_STYLE_ID } from './theme'

function css(): string {
  return document.getElementById(THEME_STYLE_ID)?.textContent ?? ''
}

afterEach(() => {
  document.getElementById(THEME_STYLE_ID)?.remove()
  vi.restoreAllMocks()
})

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

describe('parseColor', () => {
  it('accepte rgb() avec virgules ou espaces', () => {
    expect(parseColor('rgb(47, 111, 79)')).toEqual({ r: 47, g: 111, b: 79 })
    expect(parseColor('rgb(47 111 79)')).toEqual({ r: 47, g: 111, b: 79 })
  })

  it('refuse tout ce qui pourrait glisser du CSS ou une valeur hors format', () => {
    for (const value of [
      'rgb(256, 0, 0)',
      'rgb(1, 2)',
      'rgba(1, 2, 3, 0.5)',
      '#fff; background: url(http://x)',
      '#fff}body{display:none',
      'red',
      'var(--x)',
      'url(http://x)',
      '#ffff',
      'rgb(1,2,3) !important',
    ]) {
      expect(parseColor(value), value).toBeNull()
    }
  })
})

describe('applyTheme', () => {
  it('ne crée aucune feuille sans thème', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    applyTheme(undefined)
    applyTheme({})
    expect(document.getElementById(THEME_STYLE_ID)).toBeNull()
    expect(warn).not.toHaveBeenCalled()
  })

  it("ancien format : accent et accentContrast valent pour le clair et le sombre", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    applyTheme({ accent: '#2f6f4f', accentContrast: '#ffffff' })
    expect(css()).toContain('@media not (prefers-color-scheme: dark){:root{--accent:#2f6f4f;--accent-text:#ffffff}}')
    expect(css()).toContain('@media (prefers-color-scheme: dark){:root{--accent:#2f6f4f;--accent-text:#ffffff}}')
    expect(warn).not.toHaveBeenCalled()
  })

  it("utilise l'accent par défaut du mode quand accentContrast est absent, et vérifie le contraste avec lui", () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    applyTheme({ accent: '#2f6f4f' })
    expect(css()).toContain('--accent:#2f6f4f')
    expect(css()).not.toContain('--accent-text')
  })

  it('pose toutes les variables, normalisées en #rrggbb, et dérive bulles et bordures', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    applyTheme({
      light: { bg: '#fff', panel: 'rgb(250 250 250)', text: '#111', muted: '#555', accent: '#a00', accentContrast: '#fff' },
    })
    expect(css()).toContain(
      '@media not (prefers-color-scheme: dark){:root{--bg:#ffffff;--panel:#fafafa;--text:#111111;--muted:#555555;--accent:#aa0000;--accent-text:#ffffff;',
    )
    expect(css()).toContain('--bubble:color-mix(')
    expect(css()).not.toContain('@media (prefers-color-scheme: dark)')
    expect(warn).not.toHaveBeenCalled()
  })

  it('applique la police choisie (pile système) et rien pour « system »', () => {
    applyTheme({ font: 'humanist' })
    expect(css()).toContain(`:root{font-family:${FONT_STACKS.humanist}}`)
    applyTheme({ font: 'system' })
    expect(document.getElementById(THEME_STYLE_ID)).toBeNull()
  })

  it('remplace la feuille précédente au lieu de s\'empiler', () => {
    applyTheme({ accent: '#2f6f4f' })
    applyTheme({ accent: '#a00' })
    expect(document.querySelectorAll(`#${THEME_STYLE_ID}`)).toHaveLength(1)
    expect(css()).toContain('#aa0000')
  })

  it('refuse un contraste insuffisant, garde les valeurs par défaut du mode et avertit', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    applyTheme({ accent: '#777777', accentContrast: '#ffffff' })
    expect(document.getElementById(THEME_STYLE_ID)).toBeNull()
    expect(warn).toHaveBeenCalledTimes(2)
    expect(String(warn.mock.calls[0][0])).toContain('contraste insuffisant')
  })

  it('contrôle chaque mode séparément : un mode illisible n\'empêche pas l\'autre', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    applyTheme({
      light: { text: '#1f2328', accent: '#2f6f4f' },
      dark: { text: '#555555', bg: '#16181b' },
    })
    expect(css()).toContain('@media not (prefers-color-scheme: dark){:root{--text:#1f2328;--accent:#2f6f4f;')
    expect(css()).not.toContain('@media (prefers-color-scheme: dark)')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toContain('sombre')
  })

  it('contrôle le texte secondaire et le texte sur les bulles propres', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    applyTheme({ light: { muted: '#aaaaaa' } })
    expect(String(warn.mock.calls[0][0])).toContain('texte secondaire')
    applyTheme({ light: { text: '#1f2328', bg: '#ffffff', accent: '#000000', accentContrast: '#ffffff' } })
    expect(css()).toContain('--accent:#000000')
    warn.mockClear()
    applyTheme({ light: { text: '#444444', bg: '#cccccc' } })
    expect(warn).toHaveBeenCalled()
  })

  it('une couleur invalide ne produit aucun CSS', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    applyTheme({ accent: '#fff; } body { display: none' })
    expect(document.getElementById(THEME_STYLE_ID)).toBeNull()
  })

  it('un thème passé par parseConfig ne laisse passer ni valeur invalide ni injection', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { theme } = parseConfig({
      homeserverUrl: 'a', escrowUrl: 'b', accueilUrl: 'c',
      theme: { accent: 'bleu', font: 'Comic Sans; x', light: { bg: '#f00}', text: 5, panel: '#ffffff' }, dark: 'noir' },
    })
    expect(theme).toEqual({ light: { panel: '#ffffff' } })
    expect(warn).toHaveBeenCalledTimes(5)
    applyTheme(theme)
    expect(css()).not.toContain('}body')
  })
})
