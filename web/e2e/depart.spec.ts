import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { ACCUEIL_URL, COMPOSE_ARGS, HOMESERVER_URL, SERVER_NAME, createInvitationLink, expectNoCryptoJargon, login, promoteAdmin, registerUser } from './helpers'

// Issue #14 : un admin retire un membre de l'association. Sa session est coupée, il ne peut plus se
// connecter, il n'est plus dans le groupe commun, son entrée au séquestre est effacée, et les messages
// suivants du groupe utilisent de nouvelles clés (nouvelle session Megolm, qu'il n'a jamais reçue).
test.describe.configure({ mode: 'serial' })

const INFRA_DIR = fileURLToPath(new URL('../../infra', import.meta.url))
const HOMESERVER = HOMESERVER_URL
const GROUP_NAME = /Toute l['’]association/

const suffix = Date.now().toString(36)
const password = `Mdp-${suffix}-solide-et-long`
const adminName = `Alix ${suffix}`
const memberName = `Bernard ${suffix}`
const adminLogin = `depart-admin-${suffix}`
const memberLogin = `depart-membre-${suffix}`
const memberMxid = `@${memberLogin}:${SERVER_NAME}`

/** Requête SQL à une base de la stack (valeurs fournies par le test, jamais de clé). */
function psql(db: string, sql: string): string {
  return execFileSync('docker', ['compose', ...COMPOSE_ARGS, 'exec', '-T', 'postgres', 'psql', '-U', 'causette', '-d', db, '-tAc', sql], {
    cwd: INFRA_DIR,
    stdio: 'pipe',
  })
    .toString()
    .trim()
}

/** Inscription par le lien puis première connexion, jusqu'à l'appli prête. */
async function joinByLink(browser: Browser, link: string, username: string, firstName: string): Promise<Page> {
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
  return page
}

const groupEntry = (page: Page) => page.locator('aside .room', { hasText: GROUP_NAME })

async function writeMessage(page: Page, text: string) {
  await page.getByLabel('Message', { exact: true }).fill(text)
  await page.getByRole('button', { name: 'Envoyer' }).click()
  await expect(page.locator('.timeline .msg.mine', { hasText: text })).toBeVisible({ timeout: 30_000 })
}

/** Appel d'API depuis la page, avec le jeton de sa session (jamais renvoyé ni journalisé). */
async function api(page: Page, url: string, method = 'GET'): Promise<{ status: number; body: unknown }> {
  return page.evaluate(
    async ({ url, method }) => {
      const stored = localStorage.getItem('causette.session')
      const accessToken = stored ? (JSON.parse(stored) as { accessToken: string }).accessToken : ''
      const res = await fetch(url, { method, headers: { Authorization: `Bearer ${accessToken}` } })
      return { status: res.status, body: await res.json().catch(() => null) }
    },
    { url, method },
  )
}

/** Identifiants des sessions Megolm des événements chiffrés du groupe envoyés par `sender`, du plus récent au plus ancien. */
async function megolmSessions(page: Page, roomId: string, sender: string): Promise<string[]> {
  const filter = encodeURIComponent(JSON.stringify({ types: ['m.room.encrypted'] }))
  const { status, body } = await api(
    page,
    `${HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=100&filter=${filter}`,
  )
  expect(status).toBe(200)
  const chunk = (body as { chunk: { sender: string; content: { session_id?: string } }[] }).chunk
  return chunk.filter((e) => e.sender === sender && e.content.session_id).map((e) => e.content.session_id!)
}

async function joinedMembers(page: Page, roomId: string): Promise<string[]> {
  const { status, body } = await api(
    page,
    `${HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/joined_members`,
  )
  expect(status).toBe(200)
  return Object.keys((body as { joined: Record<string, unknown> }).joined)
}

let adminPage: Page
let memberPage: Page
let roomId = ''
let sessionBefore = ''

test('1. un admin et un membre sont dans le groupe commun et s’écrivent', async ({ browser }) => {
  // Admin de départ (mas-cli) : il ne sert qu'à inviter les deux comptes du test, qui entrent ainsi
  // tous deux dans le groupe commun (un compte créé par mas-cli n'y est pas invité).
  const bootstrap = registerUser('depart-boot', 'Bootstrap')
  promoteAdmin(bootstrap)
  const bootContext = await browser.newContext()
  const bootPage = await bootContext.newPage()
  await login(bootPage, bootstrap)

  adminPage = await joinByLink(browser, await createInvitationLink(bootPage), adminLogin, adminName)
  memberPage = await joinByLink(browser, await createInvitationLink(bootPage), memberLogin, memberName)
  await bootContext.close()

  // Le service lit le statut admin dans MAS à chaque appel ; la page le revérifie au chargement.
  promoteAdmin({ login: adminLogin, password, displayName: adminName, mxid: `@${adminLogin}:${SERVER_NAME}` })
  await adminPage.reload()
  await expect(adminPage.getByRole('button', { name: 'Membres de l’association' })).toBeVisible({ timeout: 60_000 })

  roomId = psql('accueil', 'SELECT room_id FROM groupe_commun')
  expect(roomId).toMatch(/^!/)

  for (const page of [adminPage, memberPage]) {
    await expect(groupEntry(page)).toBeVisible({ timeout: 60_000 })
    await groupEntry(page).click()
    await expect(page.getByTitle('Conversation chiffrée')).toBeVisible()
  }

  await writeMessage(memberPage, `message-membre-${suffix}`)
  await expect(adminPage.locator('.timeline .msg', { hasText: `message-membre-${suffix}` })).toBeVisible({
    timeout: 60_000,
  })
  await writeMessage(adminPage, `message-admin-avant-${suffix}`)
  await expect(memberPage.locator('.timeline .msg', { hasText: `message-admin-avant-${suffix}` })).toBeVisible({
    timeout: 60_000,
  })

  // Avant le retrait : l'entrée du membre est au séquestre, et il est bien dans le groupe.
  expect(psql('escrow', `SELECT count(*) FROM recovery_keys WHERE user_id = '${memberMxid}'`)).toBe('1')
  expect(await joinedMembers(adminPage, roomId)).toContain(memberMxid)

  const sessions = await megolmSessions(adminPage, roomId, `@${adminLogin}:${SERVER_NAME}`)
  expect(sessions.length).toBeGreaterThan(0)
  sessionBefore = sessions[0]
})

test('2. un membre qui n’est pas admin ne peut ni voir l’action ni appeler les routes', async () => {
  await expect(memberPage.getByRole('button', { name: 'Membres de l’association' })).toHaveCount(0)
  expect((await api(memberPage, `${ACCUEIL_URL}/v1/members`)).status).toBe(403)
  expect((await api(memberPage, `${ACCUEIL_URL}/v1/members/${adminLogin}`, 'DELETE')).status).toBe(403)
  // le compte visé n'a pas été touché
  expect((await api(adminPage, `${HOMESERVER}/_matrix/client/v3/account/whoami`)).status).toBe(200)
})

test('3. l’admin retire le membre depuis l’interface, avec confirmation', async () => {
  await adminPage.getByRole('button', { name: 'Membres de l’association' }).click()
  const dialog = adminPage.getByRole('dialog', { name: 'Membres de l’association' })
  const row = dialog.locator('li', { hasText: memberName })
  await expect(row).toBeVisible()
  // On ne peut pas se retirer soi-même
  await expect(dialog.getByRole('button', { name: `Retirer ${adminName} de l’association` })).toHaveCount(0)
  // Le robot n'est pas dans la liste
  await expect(dialog.locator('li', { hasText: /^Causette/ })).toHaveCount(0)

  await row.getByRole('button', { name: `Retirer ${memberName} de l’association` }).click()
  await expect(dialog.getByText('Cette personne ne pourra plus lire les nouveaux messages.')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Non, garder' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Non, garder' }).click()
  expect(psql('escrow', `SELECT count(*) FROM recovery_keys WHERE user_id = '${memberMxid}'`)).toBe('1')

  await row.getByRole('button', { name: `Retirer ${memberName} de l’association` }).click()
  await dialog.getByRole('button', { name: 'Oui, retirer' }).click()
  await expect(dialog.getByRole('status')).toHaveText(`${memberName} a été retiré·e de l’association.`)
  await expect(dialog.locator('li', { hasText: memberName })).toHaveCount(0)
  await expectNoCryptoJargon(adminPage)
  await dialog.getByRole('button', { name: 'Fermer' }).click()
})

test('4. la session du membre est coupée et il ne peut plus se connecter', async ({ browser }) => {
  // Son ancien jeton ne vaut plus rien
  await expect
    .poll(async () => (await api(memberPage, `${HOMESERVER}/_matrix/client/v3/account/whoami`)).status, { timeout: 30_000 })
    .toBe(401)
  // Et l'appli le ramène à l'écran de connexion
  await expect(memberPage.getByRole('button', { name: 'Se connecter' })).toBeVisible({ timeout: 60_000 })

  // Nouvelle connexion refusée
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto('/')
  await page.getByRole('button', { name: 'Se connecter' }).click()
  await page.locator('input[name="username"]').fill(memberLogin)
  await page.locator('input[name="password"]').fill(password)
  await page.locator('input[name="password"]').press('Enter')
  await expect(page.getByRole('button', { name: 'Se déconnecter' })).toHaveCount(0)
  // MAS refuse la connexion d'un compte désactivé (« Compte supprimé »)
  await expect(page.getByRole('heading', { name: 'Compte supprimé' })).toBeVisible()
  // toujours sur la page de MAS, jamais revenu dans l'appli
  expect(new URL(page.url()).port).toBe(process.env.E2E_MAS_PORT ?? '8080')
  await context.close()
})

test('5. il n’est plus dans le groupe commun et son entrée au séquestre est effacée', async () => {
  await expect.poll(() => joinedMembers(adminPage, roomId), { timeout: 30_000 }).not.toContain(memberMxid)
  expect(await joinedMembers(adminPage, roomId)).toContain(`@${adminLogin}:${SERVER_NAME}`)
  expect(psql('escrow', `SELECT count(*) FROM recovery_keys WHERE user_id = '${memberMxid}'`)).toBe('0')
  // rien ne reste en attente dans le service accueil
  expect(psql('accueil', 'SELECT count(*) FROM effacements_sequestre_en_attente')).toBe('0')
  // idempotent : retirer à nouveau la même personne réussit
  expect((await api(adminPage, `${ACCUEIL_URL}/v1/members/${memberLogin}`, 'DELETE')).status).toBe(204)
})

test('6. le message suivant du groupe utilise de nouvelles clés (nouvelle session Megolm)', async () => {
  await writeMessage(adminPage, `message-admin-apres-${suffix}`)
  // Le message est parti chez le serveur quand il apparaît dans l'historique du salon.
  await expect
    .poll(async () => (await megolmSessions(adminPage, roomId, `@${adminLogin}:${SERVER_NAME}`)).length, { timeout: 30_000 })
    .toBeGreaterThan(1)
  const sessions = await megolmSessions(adminPage, roomId, `@${adminLogin}:${SERVER_NAME}`)
  // Le plus récent (envoyé après le départ) n'est pas dans une session que le membre a reçue
  expect(sessions[0]).not.toBe(sessionBefore)
  expect(sessions.slice(1)).toContain(sessionBefore)
  await adminPage.context().close()
  await memberPage.context().close()
})
