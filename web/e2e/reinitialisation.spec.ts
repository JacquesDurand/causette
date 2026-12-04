import { expect, test, type Page } from '@playwright/test'
import { expectNoCryptoJargon, login, registerUser, type TestUser } from './helpers'

// Issue #10 : compte déjà chiffré mais séquestre vide (aucune clé de récupération). Le client affiche son écran,
// puis la page d'approbation de MAS ; ensuite l'identité est remplacée et un nouvel appareil se connecte sans écran.
test.describe.configure({ mode: 'serial' })

let user: TestUser
const message = `Nouveau départ (${Date.now().toString(36)})`

test.beforeAll(() => {
  user = registerUser('reset-e2e', 'Reset E2E')
})

/** Vide le séquestre avec le jeton de la session de la page (le jeton n'est ni journalisé ni renvoyé). */
async function clearEscrow(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const config = (await (await fetch('/config.json')).json()) as { escrowUrl: string }
    const { accessToken } = JSON.parse(localStorage.getItem('causette.session')!) as { accessToken: string }
    const res = await fetch(`${config.escrowUrl}/v1/recovery-key`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    return res.status
  })
}

test('1. première connexion, puis séquestre vidé', async ({ page }) => {
  await login(page, user)
  await expect(page.getByText('Choisissez une conversation.')).toBeVisible()
  expect(await clearEscrow(page)).toBeLessThan(300)
})

test('2. nouvel appareil sans clé au séquestre : écran, confirmation MAS, puis appli prête', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  await login(page, user) // « Se déconnecter » est aussi sur l'écran de réinitialisation

  const title = page.getByRole('heading', { name: /Vos anciens messages ne pourront pas être relus sur cet appareil\./ })
  await expect(title).toBeVisible()
  await expect(title).toBeFocused()
  await expect(page.getByText('Les nouveaux fonctionneront normalement.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Plus tard' })).toHaveCount(0)
  await expect(page.getByText('Choisissez une conversation.')).toHaveCount(0)
  await expectNoCryptoJargon(page)

  await page.getByRole('button', { name: 'Continuer' }).click()
  await expect(page.getByRole('heading', { name: /Dernière étape/ })).toBeVisible()
  const open = page.getByRole('link', { name: 'Ouvrir la page de confirmation' })
  await expect(open).toHaveAttribute('target', '_blank')
  await expect(open).toHaveAttribute('rel', 'noopener noreferrer')

  // « C'est fait » avant d'avoir confirmé : l'étape reste, avec un message simple
  await page.getByRole('button', { name: /C’est fait/ }).click()
  await expect(page.getByRole('alert')).toContainText('La confirmation n’a pas encore été reçue')
  await expect(page.getByRole('heading', { name: /Dernière étape/ })).toBeVisible()

  // Page de MAS dans un nouvel onglet
  const [masPage] = await Promise.all([context.waitForEvent('page'), open.click()])
  await masPage.getByRole('button', { name: 'Terminer la réinitialisation' }).click()
  await masPage.close()

  await page.getByRole('button', { name: /C’est fait/ }).click()
  await expect(page.getByText('Choisissez une conversation.')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('button', { name: 'Se déconnecter' })).toBeVisible()
  await expect(page.getByText('Vos anciens messages ne pourront pas être relus')).toHaveCount(0)

  // Prêt pour de bon : un groupe chiffré, un message
  await page.getByRole('button', { name: '+ Nouveau groupe' }).click()
  await page.getByLabel('Nom du groupe').fill('Après réinitialisation')
  await page.getByRole('button', { name: 'Créer' }).click()
  await expect(page.getByRole('heading', { name: 'Après réinitialisation' })).toBeVisible()
  await page.getByLabel('Message').fill(message)
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.getByText(message)).toBeVisible()

  await page.getByRole('button', { name: 'Se déconnecter' }).click()
  await expect(page.getByRole('button', { name: 'Se connecter' })).toBeVisible()
  await context.close()
})

test('3. un autre appareil se connecte ensuite sans aucun écran (nouvelle clé au séquestre)', async ({ page }) => {
  await login(page, user)
  await expect(page.getByText('Choisissez une conversation.')).toBeVisible()
  await expect(page.getByText('Vos anciens messages ne pourront pas être relus')).toHaveCount(0)
  await page.locator('aside').getByText('Après réinitialisation', { exact: true }).click()
  await expect(page.getByText(message)).toBeVisible()
  await expectNoCryptoJargon(page)
})
