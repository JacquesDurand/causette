import { expect, test } from '@playwright/test'

// Issue #89 : page de repli du domaine produit (/rejoindre/<domaine>#t=<jeton>). Ne dépend que du
// service `site` (pas de compte ni de Matrix). Adresse surchargeable : E2E_SITE_URL.
const SITE = process.env.E2E_SITE_URL ?? 'http://localhost:8082'

test('la page de repli affiche le domaine et mène au client web, sans envoyer le jeton', async ({ page }) => {
  const requests: string[] = []
  page.on('request', (r) => requests.push(r.url()))

  await page.goto(`${SITE}/rejoindre/localhost:8081#t=abc`)
  await expect(page.getByText('localhost:8081', { exact: true })).toBeVisible()
  const link = page.getByRole('link', { name: 'Continuer dans le navigateur' })
  await expect(link).toHaveAttribute('href', 'http://localhost:8081/rejoindre#t=abc')
  // Aucun lien d'installation tant qu'il n'est pas configuré.
  await expect(page.getByRole('link', { name: 'Installer l’appli' })).toBeHidden()

  expect(requests.length).toBeGreaterThan(0)
  expect(requests.filter((u) => u.includes('abc'))).toEqual([])
})

for (const bad of ['evil.com/x', 'javascript:alert(1)', 'a@b.c', 'https://evil.com', 'evil.com%2fx', 'intranet']) {
  test(`un domaine non valable est refusé : ${bad}`, async ({ page }) => {
    await page.goto(`${SITE}/rejoindre/${bad}#t=abc`)
    await expect(page.getByRole('alert')).toHaveText('Ce lien n’est pas valable.')
    await expect(page.getByRole('link', { name: 'Continuer dans le navigateur' })).toBeHidden()
  })
}

test('un lien sans jeton est refusé', async ({ page }) => {
  await page.goto(`${SITE}/rejoindre/localhost:8081`)
  await expect(page.getByRole('alert')).toHaveText('Ce lien n’est pas valable.')
})

test('assetlinks.json est servi en application/json', async ({ request }) => {
  const res = await request.get(`${SITE}/.well-known/assetlinks.json`)
  expect(res.status()).toBe(200)
  expect(res.headers()['content-type']).toContain('application/json')
  const body = await res.json()
  expect(body[0].target.namespace).toBe('android_app')
})

test('la page d’accueil provisoire répond', async ({ page }) => {
  await page.goto(`${SITE}/`)
  await expect(page.getByRole('heading', { name: 'Causette' })).toBeVisible()
})
