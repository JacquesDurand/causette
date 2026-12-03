import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, type Page } from '@playwright/test'

const INFRA_DIR = fileURLToPath(new URL('../../infra', import.meta.url))

export interface TestUser {
  login: string
  password: string
  displayName: string
  mxid: string
}

/** Crée un compte neuf dans MAS (un par exécution : chaque test part d'une vraie première connexion). */
export function registerUser(prefix: string, displayName: string): TestUser {
  const login = `${prefix}-${Date.now().toString(36)}`
  const password = `e2e-${login}-mdp`
  execFileSync(
    'docker',
    [
      'compose', 'exec', '-T', 'mas', 'mas-cli', 'manage', 'register-user',
      '-c', '/config/config.yaml', '-c', '/secrets/mas-secrets.yaml',
      '--yes', '--password', password, '--display-name', displayName, login,
    ],
    { cwd: INFRA_DIR, stdio: 'pipe' },
  )
  return { login, password, displayName, mxid: `@${login}:localhost` }
}

/**
 * Connexion complète : page d'accueil → MAS (identifiants) → « C'est bien vous ? » → appli prête.
 * L'appli est prête quand la barre latérale affiche « Se déconnecter » : le chiffrement est alors
 * configuré, sans aucun écran intermédiaire.
 */
export async function login(page: Page, user: TestUser): Promise<void> {
  await page.goto('/')
  await page.getByRole('button', { name: 'Se connecter' }).click()

  // Page de connexion de MAS (en français grâce à la locale du navigateur)
  await page.locator('input[name="username"]').fill(user.login)
  await page.locator('input[name="password"]').fill(user.password)
  await page.locator('input[name="password"]').press('Enter')

  // « C'est bien vous ? » (image MAS de Causette) ou écran de consentement d'origine
  await page.getByRole('button', { name: /Oui, c’est moi|Continuer|Continue/ }).click()

  await expect(page.getByRole('button', { name: 'Se déconnecter' })).toBeVisible({ timeout: 60_000 })
}

/** Aucun écran ni vocabulaire technique de chiffrement ne doit apparaître. */
export async function expectNoCryptoJargon(page: Page): Promise<void> {
  await expect(page.locator('body')).not.toContainText(
    /clé de (sécurité|récupération)|vérifi(er|cation) (de l’|l’)?appareil|session non vérifiée|phrase secrète/i,
  )
}

/**
 * Attend que la sauvegarde de clés de l'utilisateur connecté sur `page` contienne au moins
 * `sessions` sessions, en interrogeant l'API Matrix avec son jeton.
 * matrix-js-sdk n'envoie les clés à la sauvegarde qu'après un délai aléatoire (jusqu'à 10 s,
 * `RustBackupManager.maxBackupLoopStartDelayMillis`) : fermer le navigateur avant fait perdre ces
 * clés aux futurs appareils (voir l'issue dédiée).
 */
export async function waitForKeyBackup(page: Page, sessions: number): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const session = JSON.parse(localStorage.getItem('causette.session') ?? '{}') as { accessToken?: string }
          const { homeserverUrl } = (await (await fetch('/config.json')).json()) as { homeserverUrl: string }
          const headers = { Authorization: `Bearer ${session.accessToken}` }
          const version = await fetch(`${homeserverUrl}/_matrix/client/v3/room_keys/version`, { headers })
          if (!version.ok) return 0
          const { version: v } = (await version.json()) as { version: string }
          const keys = await fetch(`${homeserverUrl}/_matrix/client/v3/room_keys/keys?version=${v}`, { headers })
          if (!keys.ok) return 0
          const { rooms } = (await keys.json()) as { rooms: Record<string, { sessions: object }> }
          return Object.values(rooms).reduce((n, r) => n + Object.keys(r.sessions).length, 0)
        }),
      { timeout: 30_000, message: `sauvegarde de clés avec au moins ${sessions} session(s)` },
    )
    .toBeGreaterThanOrEqual(sessions)
}

/** Ouvre un groupe de la barre latérale. */
export async function openGroup(page: Page, name: string): Promise<void> {
  await page.locator('aside').getByText(name, { exact: true }).click()
}
