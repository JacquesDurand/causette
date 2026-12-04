import { expect, test } from '@playwright/test'
import { expectNoCryptoJargon, login, openGroup, registerUser, type TestUser } from './helpers'

let alice: TestUser
let bob: TestUser

test.beforeAll(() => {
  alice = registerUser('alice-hist', 'Alice Hist')
  bob = registerUser('bob-hist', 'Bob Hist')
})

test('un nouveau membre invité lit l’historique antérieur à son arrivée', async ({ browser }) => {
  const bobContext = await browser.newContext()
  const bobPage = await bobContext.newPage()
  // Bob se connecte une fois AVANT l'invitation : il a un appareil et une identité de chiffrement.
  await login(bobPage, bob)

  const aliceContext = await browser.newContext()
  const alicePage = await aliceContext.newPage()
  await login(alicePage, alice)

  const group = `Groupe historique ${Date.now().toString(36)}`
  await alicePage.getByRole('button', { name: '+ Nouveau groupe' }).click()
  await alicePage.getByLabel('Nom du groupe').fill(group)
  await alicePage.getByRole('button', { name: 'Créer' }).click() // sans invitation
  await expect(alicePage.getByRole('heading', { name: group })).toBeVisible()

  const message = `Avant l’arrivée de Bob (${Date.now().toString(36)})`
  await alicePage.getByLabel('Message').fill(message)
  await alicePage.getByRole('button', { name: 'Envoyer' }).click()

  await alicePage.getByRole('button', { name: 'Inviter quelqu’un' }).click()
  await alicePage.getByLabel('Identifiant de la personne').fill(bob.mxid)
  await alicePage.getByRole('button', { name: 'Inviter', exact: true }).click()
  await expect(alicePage.getByRole('dialog')).toBeHidden()

  await openGroup(bobPage, group)
  await bobPage.getByRole('button', { name: 'Rejoindre' }).click()
  await expect(bobPage.getByRole('heading', { name: group })).toBeVisible()

  await expect(bobPage.getByText(message)).toBeVisible()
  await expect(bobPage.getByText('Ce message n’est pas encore lisible sur cet appareil.')).toHaveCount(0)
  await expectNoCryptoJargon(bobPage)

  await aliceContext.close()
  await bobContext.close()
})

test('un membre invité avant sa toute première connexion lit le message envoyé après son invitation', async ({ browser }) => {
  const firstAlice = registerUser('alice-first-hist', 'Alice première historique')
  const firstBob = registerUser('bob-first-hist', 'Bob première historique')
  const aliceContext = await browser.newContext()
  const alicePage = await aliceContext.newPage()
  await login(alicePage, firstAlice)

  const group = `Groupe première connexion ${Date.now().toString(36)}`
  await alicePage.getByRole('button', { name: '+ Nouveau groupe' }).click()
  await alicePage.getByLabel('Nom du groupe').fill(group)
  await alicePage.getByRole('button', { name: 'Créer' }).click()
  await expect(alicePage.getByRole('heading', { name: group })).toBeVisible()

  await alicePage.getByRole('button', { name: 'Inviter quelqu’un' }).click()
  await alicePage.getByLabel('Identifiant de la personne').fill(firstBob.mxid)
  await alicePage.getByRole('button', { name: 'Inviter', exact: true }).click()
  await expect(alicePage.getByRole('dialog')).toBeHidden()

  const message = `Avant la première connexion de Bob (${Date.now().toString(36)})`
  await alicePage.getByLabel('Message').fill(message)
  await alicePage.getByRole('button', { name: 'Envoyer' }).click()
  await expect(alicePage.getByText(message)).toBeVisible()

  // Bob n'a ouvert aucun contexte avant l'invitation et le message : c'est sa première connexion.
  const bobContext = await browser.newContext()
  const bobPage = await bobContext.newPage()
  await login(bobPage, firstBob)
  await openGroup(bobPage, group)
  await bobPage.getByRole('button', { name: 'Rejoindre' }).click()
  await expect(bobPage.getByRole('heading', { name: group })).toBeVisible()

  await expect(bobPage.getByText(message)).toBeVisible()
  await expect(bobPage.getByText('Ce message n’est pas encore lisible sur cet appareil.')).toHaveCount(0)
  await expectNoCryptoJargon(bobPage)

  await aliceContext.close()
  await bobContext.close()
})

test('le bandeau signale un membre invité qui ne s’est jamais connecté, puis disparaît à sa première connexion', async ({ browser }) => {
  const bannerAlice = registerUser('alice-banner', 'Alice bandeau')
  const bannerBob = registerUser('bob-banner', 'Bob Banner')
  const aliceContext = await browser.newContext()
  const alicePage = await aliceContext.newPage()
  await login(alicePage, bannerAlice)

  const group = `Groupe bandeau ${Date.now().toString(36)}`
  await alicePage.getByRole('button', { name: '+ Nouveau groupe' }).click()
  await alicePage.getByLabel('Nom du groupe').fill(group)
  await alicePage.getByRole('button', { name: 'Créer' }).click()
  await expect(alicePage.getByRole('heading', { name: group })).toBeVisible()

  await alicePage.getByRole('button', { name: 'Inviter quelqu’un' }).click()
  await alicePage.getByLabel('Identifiant de la personne').fill(bannerBob.mxid)
  await alicePage.getByRole('button', { name: 'Inviter', exact: true }).click()
  await expect(alicePage.getByRole('dialog')).toBeHidden()

  await expect(alicePage.getByRole('status')).toContainText('Bob Banner ne s’est pas encore connecté·e.')
  await expectNoCryptoJargon(alicePage)

  // Bob se connecte pour la toute première fois : son appareil apparaît chez Alice.
  const bobContext = await browser.newContext()
  const bobPage = await bobContext.newPage()
  await login(bobPage, bannerBob)
  await openGroup(bobPage, group)
  await bobPage.getByRole('button', { name: 'Rejoindre' }).click()
  await expect(bobPage.getByRole('heading', { name: group })).toBeVisible()

  await expect(alicePage.getByRole('status')).toHaveCount(0)

  await aliceContext.close()
  await bobContext.close()
})
