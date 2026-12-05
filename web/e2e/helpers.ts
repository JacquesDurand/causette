import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, type Page } from '@playwright/test'

const INFRA_DIR = fileURLToPath(new URL('../../infra', import.meta.url))

// Par défaut la stack de dev (infra/compose.yaml, serveur « localhost »). Pour viser une autre stack,
// par exemple la démo (infra/demo, issue #91) : E2E_COMPOSE_ARGS="-p causette-demo --env-file … -f …",
// E2E_HOMESERVER_URL et E2E_SERVER_NAME (voir e2e/README.md).
export const HOMESERVER_URL = process.env.E2E_HOMESERVER_URL ?? 'http://localhost:8008'
export const SERVER_NAME = process.env.E2E_SERVER_NAME ?? 'localhost'
export const COMPOSE_ARGS = (process.env.E2E_COMPOSE_ARGS ?? '').split(/\s+/).filter(Boolean)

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
      'compose', ...COMPOSE_ARGS, 'exec', '-T', 'mas', 'mas-cli', 'manage', 'register-user',
      '-c', '/config/config.yaml', '-c', '/secrets/mas-secrets.yaml',
      '--yes', '--password', password, '--display-name', displayName, login,
    ],
    { cwd: INFRA_DIR, stdio: 'pipe' },
  )
  return { login, password, displayName, mxid: `@${login}:${SERVER_NAME}` }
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

/** Rend un compte administrateur dans MAS (le service accueil lit ce statut à chaque appel d'admin). */
export function promoteAdmin(user: TestUser): void {
  execFileSync(
    'docker',
    [
      'compose', ...COMPOSE_ARGS, 'exec', '-T', 'mas', 'mas-cli', 'manage', 'promote-admin',
      '-c', '/config/config.yaml', '-c', '/secrets/mas-secrets.yaml', user.login,
    ],
    { cwd: INFRA_DIR, stdio: 'pipe' },
  )
}

/**
 * Crée une invitation avec le jeton de la session de la page (celle d'un·e admin connecté·e).
 * Renvoie le lien direct vers le client web (`/rejoindre#t=<jeton>`, jeton dans le fragment) : le site du
 * domaine produit n'est pas servi par cette suite. Le jeton Matrix n'est ni journalisé ni renvoyé.
 */
export async function createInvitationLink(page: Page): Promise<string> {
  const token = await page.evaluate(async () => {
    const config = (await (await fetch('/config.json')).json()) as { accueilUrl: string }
    const { accessToken } = JSON.parse(localStorage.getItem('causette.session')!) as { accessToken: string }
    const res = await fetch(`${config.accueilUrl}/v1/invitations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    if (!res.ok) throw new Error(`création de l’invitation refusée (${res.status})`)
    return ((await res.json()) as { token: string }).token
  })
  return `/rejoindre#t=${encodeURIComponent(token)}`
}

/** Jeton d'invitation d'un lien `…#t=<jeton>` (ou, ancien format, `…?t=<jeton>`). */
export function invitationToken(link: string): string {
  const url = new URL(link, 'http://x')
  return new URLSearchParams(url.hash.slice(1)).get('t') ?? url.searchParams.get('t')!
}

/** Ouvre un groupe de la barre latérale. */
export async function openGroup(page: Page, name: string): Promise<void> {
  await page.locator('aside').getByText(name, { exact: true }).click()
}

/** Adresse du service accueil de la stack de dev (surchargeable par E2E_ACCUEIL_URL). */
export const ACCUEIL_URL = process.env.E2E_ACCUEIL_URL ?? 'http://localhost:8091'
