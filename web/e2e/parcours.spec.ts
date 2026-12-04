import { expect, test } from '@playwright/test'
import { expectNoCryptoJargon, login, openGroup, registerUser, type TestUser } from './helpers'

// Parcours critiques de l'issue #16, contre la stack réelle. Ils s'enchaînent (série) :
// les comptes et le groupe créés au début servent aux tests suivants.
test.describe.configure({ mode: 'serial' })

let alice: TestUser
let bob: TestUser
const group = `Groupe e2e ${Date.now().toString(36)}`
const message = `Bonjour Bob, réunion jeudi (${Date.now().toString(36)})`

test.beforeAll(() => {
  alice = registerUser('alice-e2e', 'Alice E2E')
  bob = registerUser('bob-e2e', 'Bob E2E')
})

test('1. première connexion : chiffrement prêt sans aucun écran', async ({ page }) => {
  await login(page, alice)
  await expectNoCryptoJargon(page)
  await expect(page.getByText('Choisissez une conversation.')).toBeVisible()
})

test('2. alice et bob échangent un message chiffré', async ({ browser }) => {
  const bobContext = await browser.newContext()
  const bobPage = await bobContext.newPage()
  // Bob se connecte avant l'envoi : un message envoyé avant la toute première connexion d'un
  // membre lui reste illisible (issue #59).
  await login(bobPage, bob)

  const aliceContext = await browser.newContext()
  const alicePage = await aliceContext.newPage()
  await login(alicePage, alice)

  await alicePage.getByRole('button', { name: '+ Nouveau groupe' }).click()
  await alicePage.getByLabel('Nom du groupe').fill(group)
  await alicePage.getByLabel('Inviter quelqu’un (facultatif)').fill(bob.mxid)
  await alicePage.getByRole('button', { name: 'Créer' }).click()
  await expect(alicePage.getByRole('heading', { name: group })).toBeVisible()
  await expect(alicePage.getByTitle('Conversation chiffrée')).toBeVisible()

  // Bob rejoint avant l'envoi, pour recevoir la clé du message
  await openGroup(bobPage, group)
  await bobPage.getByRole('button', { name: 'Rejoindre' }).click()
  await expect(bobPage.getByRole('heading', { name: group })).toBeVisible()

  await alicePage.getByLabel('Message').fill(message)
  await alicePage.getByRole('button', { name: 'Envoyer' }).click()

  await expect(bobPage.getByText(message)).toBeVisible()
  await bobPage.getByLabel('Message').fill('Ça marche pour moi !')
  await bobPage.getByRole('button', { name: 'Envoyer' }).click()
  await expect(alicePage.getByText('Ça marche pour moi !')).toBeVisible()

  await expectNoCryptoJargon(bobPage)
  // Déconnexion immédiate, sans attendre la sauvegarde dans le test : l'application doit le faire.
  await alicePage.getByRole('button', { name: 'Se déconnecter' }).click()
  await expect(alicePage.getByRole('button', { name: 'Se connecter' })).toBeVisible()
  await aliceContext.close()
  await bobContext.close()
})

test('3. nouvel appareil : historique relu grâce au séquestre', async ({ page }) => {
  // Contexte neuf = second navigateur, sans aucune donnée locale
  await login(page, alice)
  await openGroup(page, group)
  await expect(page.getByText(message)).toBeVisible()
  await expect(page.getByText('Ça marche pour moi !')).toBeVisible()
  await expect(page.getByText('Ce message n’est pas encore lisible sur cet appareil.')).toHaveCount(0)
  await expectNoCryptoJargon(page)
})

test('4. déconnexion : données locales effacées', async ({ page }) => {
  await login(page, bob)
  await page.getByRole('button', { name: 'Se déconnecter' }).click()
  await expect(page.getByRole('button', { name: 'Se connecter' })).toBeVisible()

  // Seul l'identifiant d'enregistrement du client auprès de MAS (non personnel) peut rester.
  await expect
    .poll(() =>
      page.evaluate(async () => ({
        localStorage: Object.keys(localStorage).filter((k) => !k.startsWith('causette.clientId.')),
        indexedDB: (await indexedDB.databases()).map((d) => d.name),
      })),
    )
    .toEqual({ localStorage: [], indexedDB: [] })
})
