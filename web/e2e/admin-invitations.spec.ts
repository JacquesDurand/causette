import { expect, test } from '@playwright/test'
import { ACCUEIL_URL, expectNoCryptoJargon, invitationToken, login, promoteAdmin, registerUser, type TestUser } from './helpers'

// Issue #77 : interface admin des invitations, contre la vraie stack (MAS, accueil).
test.describe.configure({ mode: 'serial' })

let admin: TestUser
let member: TestUser

test.beforeAll(() => {
  admin = registerUser('admin-e2e', 'Admin E2E')
  promoteAdmin(admin)
  member = registerUser('membre-e2e', 'Membre E2E')
})

test('un compte non admin ne voit pas l’entrée d’invitation', async ({ page }) => {
  const checked = page.waitForResponse((r) => r.url().endsWith('/v1/invitations') && r.request().method() === 'GET')
  await login(page, member)
  await expect(page.getByRole('button', { name: '+ Nouveau groupe' })).toBeVisible()
  // La vérification du statut admin doit avoir répondu 403 avant qu'on constate l'absence de l'entrée.
  expect((await checked).status()).toBe(403)
  await expect(page.getByRole('button', { name: 'Inviter dans l’association' })).toHaveCount(0)
})

test('un admin crée un lien, le copie, puis l’annule : le lien annulé est refusé', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const requested: string[] = []
  page.on('request', (r) => requested.push(r.url()))
  await login(page, admin)
  const { productUrl } = (await (await page.request.get('/config.json')).json()) as { productUrl?: string }
  const clientHost = new URL(page.url()).host
  await page.getByRole('button', { name: 'Inviter dans l’association' }).click()
  const dialog = page.getByRole('dialog', { name: 'Inviter quelqu’un dans l’association' })
  await dialog.getByRole('button', { name: 'Créer un lien d’invitation' }).click()

  const link = await dialog.getByLabel('Lien d’invitation').inputValue()
  // Format B1 : `<domaine produit>/rejoindre/<host du client web>#t=<jeton>` (lien direct sans domaine produit)
  const url = new URL(link)
  const token = invitationToken(link)
  expect(link).toBe(
    productUrl
      ? `${productUrl.replace(/\/+$/, '')}/rejoindre/${clientHost}#t=${encodeURIComponent(token)}`
      : `${new URL(page.url()).origin}/rejoindre#t=${encodeURIComponent(token)}`,
  )
  expect(url.search).toBe('')
  expect(url.hash).toBe(`#t=${encodeURIComponent(token)}`)
  expect(token.length).toBeGreaterThan(20)
  await expect(dialog.getByText(/Valable jusqu’au \d{1,2} \p{L}+\./u)).toBeVisible()
  await expect(dialog.getByRole('img', { name: /QR code/ })).toBeVisible()
  await expect(dialog.getByText('Copiez le lien maintenant')).toBeVisible()

  await dialog.getByRole('button', { name: 'Copier le lien' }).click()
  await expect(dialog.getByText('Lien copié.')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link)
  await expectNoCryptoJargon(page)

  // Le lien est valable tant qu'il n'est pas annulé.
  const verify = () => page.request.post(`${ACCUEIL_URL}/v1/invitations/verify`, { data: { token } })
  expect((await verify()).status()).toBe(200)

  // La liste montre toutes les invitations en cours (d'autres exécutions peuvent en avoir laissé) :
  // la nôtre est la plus récente, donc la première.
  const items = dialog.locator('.invitations li')
  const before = await items.count()
  await items.first().getByRole('button', { name: /^Annuler l’invitation/ }).click()
  await dialog.getByRole('button', { name: 'Oui, annuler' }).click()
  await expect(items).toHaveCount(before - 1)
  await expect(dialog.getByLabel('Lien d’invitation')).toHaveCount(0)

  const refused = await verify()
  expect(refused.status()).toBe(410)
  expect(await refused.json()).toEqual({ error: 'invitation_cancelled' })

  // Aucune requête du navigateur (donc aucune adresse du domaine produit) n'a porté le jeton
  expect(requested.filter((u) => u.includes(token))).toEqual([])
})
