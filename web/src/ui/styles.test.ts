import { describe, expect, it } from 'vitest'
import css from '../index.css?inline'

describe('index.css', () => {
  it("n'utilise pas l'accent comme couleur de texte, son contraste n'étant garanti que sur le fond des boutons", () => {
    expect(css).toContain('.primary')
    expect(css).not.toMatch(/(^|[\s;{])color:\s*var\(--accent\)/)
  })

  it('masque un logo marqué hidden (erreur de chargement), même avec display: block', () => {
    expect(css).toMatch(/\.logo\[hidden\]\s*\{\s*display:\s*none;?\s*\}/)
  })

  it("aligne l'en-tête de la barre latérale au centre, pour que le logo ne décale pas « Se déconnecter »", () => {
    expect(css).toMatch(/\.sidebar header\s*\{[^}]*align-items:\s*center;?[^}]*\}/)
    expect(css).not.toMatch(/\.sidebar header\s*\{[^}]*align-items:\s*baseline/)
  })

  it("dérive la couleur des bulles propres de l'accent, en clair comme en sombre", () => {
    const derived = css.match(/--bubble-mine:\s*color-mix\(in srgb,\s*var\(--accent\)\s*\d+%,\s*var\(--bg\)\)/g) ?? []
    expect(derived).toHaveLength(2)
    expect(css).not.toMatch(/--bubble-mine:\s*#/)
  })
})
