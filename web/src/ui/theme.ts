import type { ThemeConfig, ThemeFont, ThemePalette } from '../matrix/config'

/** Contraste minimal WCAG AA pour du texte normal. */
export const MIN_CONTRAST_RATIO = 4.5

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

/** `rgb(r, g, b)` ou `rgb(r g b)`, entiers de 0 à 255 (ni pourcentage, ni alpha). */
function parseRgbFunction(color: string): Rgb | null {
  const match = /^rgb\(\s*(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})\s*\)$/i.exec(color.trim())
  if (!match) return null
  const [r, g, b] = [match[1], match[2], match[3]].map(Number)
  return [r, g, b].every((v) => v <= 255) ? { r, g, b } : null
}

/** Couleur de configuration (`#rgb`, `#rrggbb`, `rgb()`) ; `null` si le format n'est pas exactement l'un d'eux. */
export function parseColor(color: string): Rgb | null {
  return parseHexColor(color) ?? parseRgbFunction(color)
}

/** Forme normalisée `#rrggbb` : seule valeur qui est écrite dans le CSS généré. */
function toHex({ r, g, b }: Rgb): string {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')
}

function channel(value: number): number {
  const c = value / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

function luminance(rgb: Rgb): number {
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
}

/** Luminance relative WCAG d'une couleur ; `null` si la couleur est invalide. */
export function relativeLuminance(color: string): number | null {
  const rgb = parseColor(color)
  return rgb ? luminance(rgb) : null
}

function ratio(a: Rgb, b: Rgb): number {
  const [la, lb] = [luminance(a), luminance(b)]
  const [light, dark] = la >= lb ? [la, lb] : [lb, la]
  return (light + 0.05) / (dark + 0.05)
}

/** Ratio de contraste WCAG (1 à 21) ; `null` si une des couleurs est invalide. */
export function contrastRatio(colorA: string, colorB: string): number | null {
  const a = parseColor(colorA)
  const b = parseColor(colorB)
  return a && b ? ratio(a, b) : null
}

/** Équivalent de `color-mix(in srgb, top pct%, base)`. */
function mix(top: Rgb, base: Rgb, pct: number): Rgb {
  const f = (t: number, b: number) => Math.round((t * pct + b * (100 - pct)) / 100)
  return { r: f(top.r, base.r), g: f(top.g, base.g), b: f(top.b, base.b) }
}

type Mode = 'light' | 'dark'
type Colors = Required<ThemePalette>

/** Valeurs par défaut de `index.css`, qui servent de base aux contrôles de contraste. */
const DEFAULTS: Record<Mode, Colors> = {
  light: { bg: '#f6f4ef', panel: '#ffffff', text: '#1f2328', muted: '#6b6f76', accent: '#2f6f4f', accentContrast: '#ffffff' },
  dark: { bg: '#16181b', panel: '#1f2226', text: '#eceae4', muted: '#9aa0a6', accent: '#5fb58a', accentContrast: '#0e1a13' },
}
const DEFAULT_BUBBLE: Record<Mode, string> = { light: '#ecebe6', dark: '#2a2e33' }

/** Piles de polices système : aucune police n'est chargée, ni depuis un service tiers ni depuis le domaine. */
export const FONT_STACKS: Record<ThemeFont, string> = {
  system: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  humanist: "Ubuntu, Seravek, 'Gill Sans Nova', Calibri, 'Segoe UI', 'DejaVu Sans', system-ui, sans-serif",
  geometric: "Avenir, 'Avenir Next', Montserrat, Corbel, 'URW Gothic', 'Segoe UI', system-ui, sans-serif",
  serif: "Charter, 'Bitstream Charter', 'Sitka Text', Cambria, Georgia, serif",
}

interface Resolved {
  vars: string[]
  problem?: string
}

/** Palette d'un mode : valeurs de la config sur les valeurs par défaut, puis contrôles de contraste. */
function resolveMode(mode: Mode, theme: ThemeConfig): Resolved {
  const given: ThemePalette = { accent: theme.accent, accentContrast: theme.accentContrast, ...theme[mode] }
  const base = DEFAULTS[mode]
  const rgb = {} as Record<keyof Colors, Rgb>
  for (const key of Object.keys(base) as (keyof Colors)[]) {
    const value = given[key]
    const parsed = value === undefined ? null : parseColor(value)
    if (value !== undefined && !parsed) return { vars: [], problem: `couleur « ${key} » invalide (« ${value} »)` }
    rgb[key] = parsed ?? parseColor(base[key])!
  }
  const set = (Object.keys(base) as (keyof Colors)[]).filter((k) => given[k] !== undefined)
  if (set.length === 0) return { vars: [] }

  const surfaces = set.some((k) => k === 'bg' || k === 'panel' || k === 'text')
  // Bulles et bordures dérivées du fond et du texte dès qu'un de ces trois réglages change.
  const bubble = surfaces ? mix(rgb.text, rgb.bg, 8) : parseColor(DEFAULT_BUBBLE[mode])!
  const bubbleMine = mix(rgb.accent, rgb.bg, 20)

  const checks: [string, Rgb, Rgb][] = [
    ['texte sur fond', rgb.text, rgb.bg],
    ['texte sur surface', rgb.text, rgb.panel],
    ['texte sur bulle', rgb.text, bubble],
    ['texte sur bulle propre', rgb.text, bubbleMine],
    ['texte secondaire sur fond', rgb.muted, rgb.bg],
    ['texte secondaire sur surface', rgb.muted, rgb.panel],
    ['texte sur accent', rgb.accentContrast, rgb.accent],
  ]
  for (const [name, a, b] of checks) {
    const r = ratio(a, b)
    if (r < MIN_CONTRAST_RATIO) {
      return { vars: [], problem: `contraste insuffisant (${name} : ${r.toFixed(2)}:1 < ${MIN_CONTRAST_RATIO}:1)` }
    }
  }

  const names: Record<keyof Colors, string> = {
    bg: '--bg', panel: '--panel', text: '--text', muted: '--muted', accent: '--accent', accentContrast: '--accent-text',
  }
  const vars = set.map((k) => `${names[k]}:${toHex(rgb[k])}`)
  if (surfaces) {
    vars.push('--bubble:color-mix(in srgb, var(--text) 8%, var(--bg))', '--border:color-mix(in srgb, var(--text) 16%, var(--bg))')
  }
  return { vars }
}

export const THEME_STYLE_ID = 'causette-theme'

/**
 * Applique `theme` : une feuille de style générée, uniquement à partir de couleurs normalisées
 * (`#rrggbb`) et de piles de polices fixes, jamais de texte venant de la config.
 * Chaque mode (clair, sombre) est contrôlé séparément : une couleur invalide ou un contraste
 * inférieur à 4,5:1 laisse les valeurs par défaut de ce mode, avec un avertissement dans la console.
 * L'application démarre dans tous les cas.
 */
export function applyTheme(theme: ThemeConfig | undefined, doc: Document = document): void {
  doc.getElementById(THEME_STYLE_ID)?.remove()
  if (!theme) return

  const rules: string[] = []
  const font = theme.font && theme.font !== 'system' ? FONT_STACKS[theme.font] : undefined
  if (font) rules.push(`:root{font-family:${font}}`)

  const queries: Record<Mode, string> = { light: 'not (prefers-color-scheme: dark)', dark: '(prefers-color-scheme: dark)' }
  for (const mode of ['light', 'dark'] as const) {
    const { vars, problem } = resolveMode(mode, theme)
    if (problem) console.warn(`Thème ignoré (mode ${mode === 'light' ? 'clair' : 'sombre'}) : ${problem}.`)
    if (vars.length > 0) rules.push(`@media ${queries[mode]}{:root{${vars.join(';')}}}`)
  }
  if (rules.length === 0) return

  const style = doc.createElement('style')
  style.id = THEME_STYLE_ID
  style.textContent = rules.join('\n')
  doc.head.append(style)
}
