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
})
