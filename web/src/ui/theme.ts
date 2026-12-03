import type { ThemeConfig } from '../matrix/config'

/** Contraste minimal WCAG AA pour du texte normal. */
export const MIN_CONTRAST_RATIO = 4.5

/** Couleur de texte utilisée quand `accentContrast` n'est pas fourni. */
const DEFAULT_ACCENT_TEXT = '#ffffff'

interface Rgb {
  r: number
  g: number
  b: number
}

/** Accepte `#rgb` et `#rrggbb` (insensible à la casse) ; `null` sinon. */
export function parseHexColor(color: string): Rgb | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!match) return null
  const hex = match[1].length === 3 ? [...match[1]].map((c) => c + c).join('') : match[1]
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  }
}

function channel(value: number): number {
  const c = value / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

/** Luminance relative WCAG d'une couleur hex ; `null` si la couleur est invalide. */
export function relativeLuminance(color: string): number | null {
  const rgb = parseHexColor(color)
  if (!rgb) return null
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
}

/** Ratio de contraste WCAG (1 à 21) ; `null` si une des couleurs est invalide. */
export function contrastRatio(colorA: string, colorB: string): number | null {
  const a = relativeLuminance(colorA)
  const b = relativeLuminance(colorB)
  if (a === null || b === null) return null
  const [light, dark] = a >= b ? [a, b] : [b, a]
  return (light + 0.05) / (dark + 0.05)
}

/**
 * Applique `theme` aux variables CSS d'accent. Sans accent fourni, ne fait rien.
 * Refuse une couleur absente/invalide ou un contraste < 4.5:1 : avertissement console
 * et couleurs par défaut conservées.
 */
export function applyTheme(theme: ThemeConfig | undefined, root: HTMLElement = document.documentElement): void {
  const accent = theme?.accent
  if (!accent) return

  const accentText = theme?.accentContrast ?? DEFAULT_ACCENT_TEXT
  const ratio = contrastRatio(accent, accentText)

  if (ratio === null) {
    console.warn(`Thème ignoré : couleur d'accent invalide (« ${accent} » / « ${accentText} »).`)
    return
  }
  if (ratio < MIN_CONTRAST_RATIO) {
    console.warn(
      `Thème ignoré : contraste insuffisant entre l'accent « ${accent} » et le texte « ${accentText} » ` +
        `(${ratio.toFixed(2)}:1 < ${MIN_CONTRAST_RATIO}:1).`,
    )
    return
  }

  root.style.setProperty('--accent', accent)
  root.style.setProperty('--accent-text', accentText)
}
