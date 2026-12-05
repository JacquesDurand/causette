/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// Coque native : pas de nginx, donc pas d'en-tête CSP. On la pose par <meta>, au build natif seulement
// (`vite build --mode android`) : le build web garde la CSP de nginx (web/nginx/default.conf.template).
// Les services de l'organisation ne sont connus qu'à l'exécution (lien d'invitation) : `connect-src https:`.
// Le http en clair n'est autorisé que vers localhost, quand le domaine produit de dev est en http.
function nativeCsp(): Plugin {
  return {
    name: 'causette-native-csp',
    transformIndexHtml(html, ctx) {
      if (ctx.server) return html
      const dev = (process.env.VITE_PRODUCT_URL ?? 'http://localhost:8082').startsWith('http:')
      const loopback = dev ? ' http://localhost:* http://127.0.0.1:*' : ''
      const csp = [
        "default-src 'self'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "worker-src 'self' blob:",
        "style-src 'self' 'unsafe-inline'",
        `img-src 'self' data: https:${loopback}`,
        "font-src 'self'",
        `connect-src 'self' https:${loopback}`,
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join('; ')
      return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`)
    },
  }
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'android' ? [nativeCsp()] : [])],
  server: { port: 5173, strictPort: true },
  // Le module WASM de chiffrement doit être servi tel quel, pas pré-bundlé. Il est en
  // dépendance directe pour que le SDK pré-bundlé puisse le résoudre (pnpm strict).
  optimizeDeps: { exclude: ['@matrix-org/matrix-sdk-crypto-wasm'] },
  test: {
    // Les tests de bout en bout (e2e/, Playwright) se lancent à part : pnpm test:e2e
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'happy-dom',
    setupFiles: ['fake-indexeddb/auto'],
    restoreMocks: true,
    css: true,
  },
}))
