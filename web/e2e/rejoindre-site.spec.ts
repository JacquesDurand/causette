import { expect, test } from '@playwright/test'
import { createInvitationLink, expectNoCryptoJargon, invitationToken, login, promoteAdmin, registerUser } from './helpers'

// Parcours complet par le domaine produit (issues #89 et #91) : le lien d'invitation est celui de la
// décision #19 (`<domaine produit>/rejoindre/<domaine de l'organisation>#t=<jeton>`). La page de repli du
// site renvoie vers le client web, la personne crée son compte, se connecte et arrive dans le groupe commun,
// où elle écrit un message chiffré. Adresse du site : E2E_SITE_URL (défaut http://localhost:8082).
const SITE = process.env.E2E_SITE_URL ?? 'http://localhost:8082'
const GROUP_NAME = /Toute l['’]association/

test('invitation par le domaine produit : « Rejoindre », compte, groupe commun, message chiffré', async ({ browser, page, baseURL }) => {
  const suffix = Date.now().toString(36)
  const username = `site-${suffix}`
  const password = `Mdp-${suffix}-solide-et-long`

  const admin = registerUser('admin-e2e', 'Admin E2E')
  promoteAdmin(admin)
  await login(page, admin)
  const token = invitationToken(await createInvitationLink(page))

  const context = await browser.newContext({ ignoreHTTPSErrors: process.env.E2E_IGNORE_HTTPS_ERRORS === '1' })
  const guest = await context.newPage()
  const organization = new URL(baseURL!).host
  await guest.goto(`${SITE}/rejoindre/${organization}#t=${encodeURIComponent(token)}`)
  await guest.getByRole('link', { name: 'Continuer dans le navigateur' }).click()

  await expect(guest.getByRole('heading', { name: /Bienvenue/ })).toBeVisible()
  await guest.getByLabel('Votre prénom').fill('Camille')
  await guest.getByLabel('Votre identifiant').fill(username)
  await guest.getByLabel('Votre mot de passe').fill(password)
  await guest.getByRole('button', { name: 'Créer mon compte' }).click()

  await expect(guest.locator('input[name="username"]')).toHaveValue(username)
  await guest.locator('input[name="password"]').fill(password)
  await guest.locator('input[name="password"]').press('Enter')
  await guest.getByRole('button', { name: /Oui, c’est moi|Continuer|Continue/ }).click()
  await expect(guest.getByRole('button', { name: 'Se déconnecter' })).toBeVisible({ timeout: 60_000 })

  const group = guest.locator('aside').getByText(GROUP_NAME)
  await expect(group).toBeVisible({ timeout: 60_000 })
  await group.click()
  await expect(guest.getByTitle('Conversation chiffrée')).toBeVisible()
  const text = `bonjour-demo-${suffix}`
  await guest.getByRole('textbox').last().fill(text)
  await guest.getByRole('button', { name: 'Envoyer' }).click()
  await expect(guest.locator('.timeline .msg.mine', { hasText: text })).toBeVisible({ timeout: 30_000 })
  await expectNoCryptoJargon(guest)
  await context.close()
})
