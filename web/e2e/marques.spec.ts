import { expect, test } from '@playwright/test'
import { invitationToken, login, promoteAdmin, registerUser } from './helpers'

// Thèmes de marque (issue #104) : les deux clients de dev aux couleurs de Tilia (:8083) et des Tilleuls (:8084)
// affichent chacun leur marque, en clair et en sombre, et une invitation faite depuis l'un mène à « Rejoindre »
// du même client. Hors du parcours par défaut de la CI : lancer la stack avec `docker compose --profile brands up -d`
// puis `E2E_BRANDS=1 pnpm test:e2e e2e/marques.spec.ts` (captures dans E2E_SHOTS_DIR si défini).
test.skip(process.env.E2E_BRANDS !== '1', 'Clients de marque non lancés (E2E_BRANDS=1 pour les tester).')

const SITE = process.env.E2E_SITE_URL ?? 'http://localhost:8082'
const SHOTS = process.env.E2E_SHOTS_DIR

const BRANDS = [
  { slug: 'tilia', name: 'Tilia', url: 'http://localhost:8083', light: { accent: '#22a055', bg: '#f7f4ec' }, dark: { accent: '#55d388', bg: '#121629' } },
  { slug: 'les-tilleuls', name: 'Les Tilleuls', url: 'http://localhost:8084', light: { accent: '#df3011', bg: '#f0eded' }, dark: { accent: '#df3011', bg: '#131a25' } },
]

function hex(rgb: string): string {
  const [r, g, b] = rgb.match(/\d+/g)!.map(Number)
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')
}

for (const brand of BRANDS) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`${brand.name}, mode ${scheme === 'light' ? 'clair' : 'sombre'} : marque, invitation, « Rejoindre »`, async ({ browser }) => {
      const context = await browser.newContext({ baseURL: brand.url, colorScheme: scheme, locale: 'fr-FR', viewport: { width: 1100, height: 720 } })
      const page = await context.newPage()
      const shot = async (p: typeof page, name: string) => {
        if (SHOTS) await p.screenshot({ path: `${SHOTS}/${brand.slug}-${scheme}-${name}.png` })
      }
      const expected = brand[scheme]
      const colors = (p: typeof page) =>
        p.evaluate(() => {
          const probe = document.createElement('i')
          probe.style.cssText = 'color:var(--accent);background:var(--bg)'
          document.body.append(probe)
          const s = getComputedStyle(probe)
          const out = { accent: s.color, bg: s.backgroundColor }
          probe.remove()
          return out
        })

      // Connexion : nom et couleurs de la marque ; le logo manquant est masqué sans casser l'écran.
      await page.goto('/')
      await expect(page.getByRole('heading', { name: new RegExp(brand.name) })).toBeVisible()
      const c = await colors(page)
      expect(hex(c.accent)).toBe(expected.accent)
      expect(hex(c.bg)).toBe(expected.bg)
      await shot(page, '1-connexion')

      const admin = registerUser('marque-e2e', 'Admin Marque')
      promoteAdmin(admin)
      await login(page, admin)
      await shot(page, '2-groupes')

      await page.getByRole('button', { name: '+ Nouveau groupe' }).click()
      await shot(page, '5-dialogue')
      await page.getByLabel('Nom du groupe').fill('Bureau')
      await page.getByRole('button', { name: 'Créer' }).click()
      await expect(page.getByRole('heading', { name: 'Bureau' })).toBeVisible()
      await page.getByLabel('Message').fill('Bonjour à toutes et à tous !')
      await page.getByRole('button', { name: 'Envoyer' }).click()
      await expect(page.locator('.timeline .msg.mine')).toBeVisible()
      await shot(page, '3-conversation')

      // Invitation faite depuis ce client : le lien porte son host et mène à « Rejoindre » de la même marque.
      await page.getByRole('button', { name: 'Inviter dans l’association' }).click()
      const dialog = page.getByRole('dialog', { name: 'Inviter quelqu’un dans l’association' })
      await dialog.getByRole('button', { name: 'Créer un lien d’invitation' }).click()
      const link = await dialog.getByLabel('Lien d’invitation').inputValue()
      expect(link).toContain(`/rejoindre/${new URL(brand.url).host}#t=`)
      await shot(page, '6-invitation')

      const guest = await (await browser.newContext({ colorScheme: scheme, locale: 'fr-FR', viewport: { width: 1100, height: 720 } })).newPage()
      await guest.goto(`${SITE}/rejoindre/${new URL(brand.url).host}#t=${encodeURIComponent(invitationToken(link))}`)
      await guest.getByRole('link', { name: 'Continuer dans le navigateur' }).click()
      await expect(guest).toHaveURL(new RegExp(`^${brand.url}/rejoindre`))
      await expect(guest.getByRole('heading', { name: /Bienvenue/ })).toBeVisible()
      await expect(guest.getByLabel('Votre mot de passe')).toBeVisible()
      expect(hex((await colors(guest)).accent)).toBe(expected.accent)
      await shot(guest, '4-rejoindre')
      await context.close()
    })
  }
}
