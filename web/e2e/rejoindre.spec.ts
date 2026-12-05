import { expect, test } from '@playwright/test'
import { HOMESERVER_URL, SERVER_NAME, createInvitationLink, expectNoCryptoJargon, invitationToken, login, promoteAdmin, registerUser } from './helpers'

// Issue #76 : un·e admin crée une invitation ; une nouvelle personne ouvre le lien, choisit son mot de passe
// et arrive dans l'appli sans écran technique. Un lien déjà utilisé affiche le message prévu.
test.describe.configure({ mode: 'serial' })

const DEAD = 'Ce lien n’est plus valable. Demandez-en un nouveau à la personne qui vous a invité·e.'

let link = ''
const suffix = Date.now().toString(36)
const username = `invite-${suffix}`
const password = `Mdp-${suffix}-solide-et-long`

test('1. un·e admin crée une invitation, la personne invitée arrive dans l’appli', async ({ browser, page }) => {
  const admin = registerUser('admin-e2e', 'Admin E2E')
  promoteAdmin(admin)
  await login(page, admin)
  link = await createInvitationLink(page)

  const context = await browser.newContext()
  const guest = await context.newPage()
  const token = invitationToken(link)
  const requested: string[] = []
  guest.on('request', (r) => requested.push(r.url()))
  await guest.goto(link)

  // Le jeton n'est ni dans l'adresse ni dans la page, et n'a voyagé dans aucune adresse de requête
  // (le fragment n'est jamais envoyé ; le jeton ne part que dans le corps JSON vers le service accueil)
  await expect(guest.getByRole('heading', { name: /Bienvenue/ })).toBeFocused()
  expect(guest.url()).not.toContain(token)
  await expect(guest.locator('body')).not.toContainText(token)

  await guest.getByLabel('Votre prénom').fill('Camille')
  await guest.getByLabel('Votre identifiant').fill(username)
  // mot de passe trop faible : message sur le champ, on reste sur la page
  await guest.getByLabel('Votre mot de passe').fill('123')
  await guest.getByRole('button', { name: 'Créer mon compte' }).click()
  await expect(guest.getByRole('alert')).toContainText('trop simple')
  await expect(guest.getByLabel('Votre mot de passe')).toBeFocused()

  await guest.getByLabel('Votre mot de passe').fill(password)
  await guest.getByRole('button', { name: 'Créer mon compte' }).click()

  // Connexion enchaînée : l'identifiant est prérempli (login_hint), la personne ne saisit que son mot de passe
  await expect(guest.locator('input[name="username"]')).toHaveValue(username)
  await guest.locator('input[name="password"]').fill(password)
  await guest.locator('input[name="password"]').press('Enter')
  await guest.getByRole('button', { name: /Oui, c’est moi|Continuer|Continue/ }).click()

  await expect(guest.getByRole('button', { name: 'Se déconnecter' })).toBeVisible({ timeout: 60_000 })
  await expectNoCryptoJargon(guest)

  // Le prénom saisi devient le nom affiché (posé après la première connexion, sans écran)
  await expect
    .poll(async () => {
      const res = await guest.request.get(`${HOMESERVER_URL}/_matrix/client/v3/profile/%40${username}%3A${SERVER_NAME}`)
      return ((await res.json()) as { displayname?: string }).displayname
    })
    .toBe('Camille')
  expect(requested.filter((u) => u.includes(token))).toEqual([])
  await context.close()
})

test('2. un lien déjà utilisé affiche le message prévu', async ({ page }) => {
  await page.goto(link)
  await expect(page.getByText(DEAD)).toBeVisible()
  await expect(page.getByLabel('Votre mot de passe')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Ce lien n’est plus valable' })).toBeFocused()
  await expectNoCryptoJargon(page)
})

test('3. un ancien lien ?t= (envoyé avant le passage au fragment) est encore accepté, jeton effacé de l’adresse', async ({ browser, page }) => {
  const admin = registerUser('admin-e2e', 'Admin E2E')
  promoteAdmin(admin)
  await login(page, admin)
  const token = invitationToken(await createInvitationLink(page))

  const context = await browser.newContext()
  const guest = await context.newPage()
  await guest.goto(`/rejoindre/e2e?t=${encodeURIComponent(token)}`)
  await expect(guest.getByRole('heading', { name: /Bienvenue/ })).toBeFocused()
  await expect(guest.getByLabel('Votre mot de passe')).toBeVisible()
  expect(guest.url()).not.toContain(token)
  await context.close()
})
