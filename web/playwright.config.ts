import { defineConfig, devices } from '@playwright/test'

// Tests de bout en bout contre la stack locale (infra/compose.yaml) : Synapse, MAS, séquestre et
// l'image web servie par nginx sur :8081. Lancer la stack avant (voir e2e/README.md).
export default defineConfig({
  testDir: './e2e',
  // Les parcours partagent des comptes et un groupe : exécution en série, dans l'ordre du fichier.
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:8081',
    locale: 'fr-FR',
    // Démo locale : certificats internes de Caddy (E2E_IGNORE_HTTPS_ERRORS=1), jamais en CI.
    ignoreHTTPSErrors: process.env.E2E_IGNORE_HTTPS_ERRORS === '1',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // En local, on peut réutiliser le Chromium du système plutôt que celui de Playwright.
        launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
      },
    },
  ],
})
