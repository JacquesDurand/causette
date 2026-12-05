import { expect, test, type Browser, type Page } from '@playwright/test'
import { createInvitationLink, expectNoCryptoJargon, login, promoteAdmin, registerUser } from './helpers'

// Issue #78 : à l'inscription par invitation, la personne est invitée dans le groupe commun par le robot
// Causette et l'accepte automatiquement à sa première connexion, sans écran. Le groupe est chiffré.
test.describe.configure({ mode: 'serial' })

// Nom par défaut du service (COMMON_GROUP_NAME dans infra/compose.yaml)
const GROUP_NAME = /Toute l['’]association/

const suffix = Date.now().toString(36)
const password = `Mdp-${suffix}-solide-et-long`

interface Member {
  page: Page
  username: string
  close: () => Promise<void>
}

/** Inscription par le lien puis première connexion, jusqu'à l'appli prête. */
async function joinByLink(browser: Browser, link: string, username: string, firstName: string): Promise<Member> {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(link)
  await page.getByLabel('Votre prénom').fill(firstName)
  await page.getByLabel('Votre identifiant').fill(username)
  await page.getByLabel('Votre mot de passe').fill(password)
  await page.getByRole('button', { name: 'Créer mon compte' }).click()
  await page.locator('input[name="password"]').fill(password)
  await page.locator('input[name="password"]').press('Enter')
  await page.getByRole('button', { name: /Oui, c’est moi|Continuer|Continue/ }).click()
  await expect(page.getByRole('button', { name: 'Se déconnecter' })).toBeVisible({ timeout: 60_000 })
  return { page, username, close: () => context.close() }
}

const groupEntry = (page: Page) => page.locator('aside .room', { hasText: GROUP_NAME })

async function writeMessage(page: Page, text: string) {
  await page.getByLabel('Message', { exact: true }).fill(text)
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.locator('.timeline .msg.mine', { hasText: text })).toBeVisible({ timeout: 30_000 })
}

let adminPage: Page
let first: Member
let second: Member

test('1. la première personne inscrite voit le groupe commun sans écran, et peut y écrire', async ({ browser }) => {
  const admin = registerUser('admin-e2e', 'Admin E2E')
  promoteAdmin(admin)
  const adminContext = await browser.newContext()
  adminPage = await adminContext.newPage()
  await login(adminPage, admin)

  first = await joinByLink(browser, await createInvitationLink(adminPage), `commun1-${suffix}`, 'Camille')

  // Dès la première connexion : le groupe est là, déjà rejoint (pas de badge « Invitation », pas de bouton Rejoindre)
  await expect(groupEntry(first.page)).toBeVisible({ timeout: 60_000 })
  await expect(groupEntry(first.page).locator('.badge')).toHaveCount(0)
  await groupEntry(first.page).click()
  await expect(first.page.getByRole('button', { name: 'Rejoindre' })).toHaveCount(0)
  await expect(first.page.getByRole('heading', { name: GROUP_NAME })).toBeVisible()
  await expect(first.page.getByTitle('Conversation chiffrée')).toBeVisible()
  await expectNoCryptoJargon(first.page)

  await writeMessage(first.page, `avant-arrivee-${suffix}`)
})

test('2. une deuxième personne arrive : elle lit les messages envoyés après son arrivée', async ({ browser }) => {
  second = await joinByLink(browser, await createInvitationLink(adminPage), `commun2-${suffix}`, 'Dominique')
  await expect(groupEntry(second.page)).toBeVisible({ timeout: 60_000 })
  await expect(groupEntry(second.page).locator('.badge')).toHaveCount(0)
  await groupEntry(second.page).click()
  await expect(second.page.getByRole('heading', { name: GROUP_NAME })).toBeVisible()

  // La première personne écrit après l'arrivée de la deuxième
  await first.page.getByLabel('Message', { exact: true }).waitFor()
  await writeMessage(first.page, `apres-arrivee-${suffix}`)
  await expect(second.page.locator('.timeline .msg', { hasText: `apres-arrivee-${suffix}` })).toBeVisible({
    timeout: 60_000,
  })

  // Et la réponse de la deuxième est lue par la première
  await writeMessage(second.page, `reponse-${suffix}`)
  await expect(first.page.locator('.timeline .msg', { hasText: `reponse-${suffix}` })).toBeVisible({ timeout: 60_000 })
})

test('3. historique antérieur à l’arrivée : limite connue, masqué par une seule ligne discrète', async () => {
  // Le robot n'a pas de chiffrement : il ne peut ni envoyer les clés du groupe ni lancer le rattrapage
  // d'historique (#65, fait par l'invitant). Un message écrit AVANT l'arrivée est donc
  // illisible. Il n'est pas affiché : une seule ligne discrète le signale. Voir docs/architecture.md §11.
  // Si cette limite est levée un jour, ce test échouera : mettre alors à jour la doc et l'assertion.
  const timeline = second.page.locator('.timeline')
  await expect(timeline).not.toContainText(`avant-arrivee-${suffix}`)
  await expect(timeline).toContainText('Les messages échangés avant votre arrivée dans ce groupe ne sont pas affichés.')
  await expect(timeline).not.toContainText('pas encore lisible')
  await expectNoCryptoJargon(second.page)
  await adminPage.context().close()
  await first.close()
  await second.close()
})
