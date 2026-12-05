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

  it("affiche le message « non lisible » des bulles en --text (--muted n'atteint pas 4,5:1 sur les bulles), en italique", () => {
    expect(css).toMatch(/\.bubble\.muted\s*\{[^}]*color:\s*var\(--text\);?[^}]*\}/)
    expect(css).toMatch(/\.bubble\.muted\s*\{[^}]*font-style:\s*italic;?[^}]*\}/)
    expect(css).not.toMatch(/\.bubble\.muted\s*\{[^}]*color:\s*var\(--muted\)/)
  })

  it('déclare --error en clair et en sombre, et l’utilise pour les messages d’erreur', () => {
    expect(css).toMatch(/:root\s*\{[^}]*--error:\s*#b3261e;/)
    expect(css).toMatch(/@media \(prefers-color-scheme: dark\)\s*\{[\s\S]*?--error:\s*#ff8a80;/)
    expect(css).toMatch(/\.error\s*\{\s*color:\s*var\(--error\);?\s*\}/)
  })

  it("affiche la phrase d'invitation de l'accueil en --text (lisible en clair comme en sombre)", () => {
    expect(css).toMatch(/\.welcome-invite\s*\{[^}]*color:\s*var\(--text\);?[^}]*\}/)
    expect(css).not.toMatch(/\.welcome-invite\s*\{[^}]*color:\s*var\(--muted\)/)
  })

  it("affiche le bandeau des membres non connectés en --text sur --panel, lisible en clair comme en sombre", () => {
    expect(css).toMatch(/\.pending-notice\s*\{[^}]*color:\s*var\(--text\);?[^}]*\}/)
    expect(css).toMatch(/\.pending-notice\s*\{[^}]*background:\s*var\(--panel\);?[^}]*\}/)
    expect(css).not.toMatch(/\.pending-notice\s*\{[^}]*color:\s*var\(--muted\)/)
  })

  it("dérive la couleur des bulles propres de l'accent, en clair comme en sombre", () => {
    const derived = css.match(/--bubble-mine:\s*color-mix\(in srgb,\s*var\(--accent\)\s*\d+%,\s*var\(--bg\)\)/g) ?? []
    expect(derived).toHaveLength(2)
    expect(css).not.toMatch(/--bubble-mine:\s*#/)
  })

  it("style le lien « Ouvrir la page de confirmation » comme un bouton, sans nouvelle couleur (accent sur fond d'accent déjà validé)", () => {
    expect(css).toMatch(/\.button-link\s*\{[^}]*text-decoration:\s*none;[^}]*\}/)
    expect(css).not.toMatch(/\.button-link\s*\{[^}]*(color|background):/)
    expect(css).not.toMatch(/\.reset-title\s*\{[^}]*(color|background):/)
  })

  it('style le formulaire « Rejoindre » avec les couleurs de thème (texte, fond et bordure déjà validés en clair et en sombre)', () => {
    expect(css).toMatch(/\.join-field input\s*\{[^}]*background:\s*var\(--bg\);[^}]*color:\s*var\(--text\);?[^}]*\}/)
    expect(css).toMatch(/\.join-hint\s*\{[^}]*color:\s*var\(--muted\);[^}]*\}/)
    expect(css).not.toMatch(/\.join-[a-z-]+\s*\{[^}]*#[0-9a-f]{3,6}/i)
  })

  it("affiche le QR code sur un fond blanc fixe (sombre sur clair, même en mode sombre) sans texte en --muted", () => {
    expect(css).toMatch(/\.qr\s*\{[^}]*width:\s*12rem;[^}]*\}/)
    expect(css).not.toMatch(/\.(qr|invitations|invite-link)[^{]*\{[^}]*color:\s*var\(--muted\)/)
  })

  it('affiche la liste des membres avec les styles de la liste d’invitations, sans couleur fixe ni --muted', () => {
    expect(css).toMatch(/\.member-status\s*\{[^}]*\}/)
    expect(css).not.toMatch(/\.member-status[^{]*\{[^}]*(#[0-9a-f]{3,6}|var\(--muted\))/i)
  })

  it('écrit la ligne « messages d’avant votre arrivée » en couleur de texte (contraste validé), pas en --muted', () => {
    expect(css).toMatch(/\.timeline-note\s*\{[^}]*color:\s*var\(--text\);[^}]*\}/)
  })
})
