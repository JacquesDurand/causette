/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  // Le module WASM de chiffrement doit être servi tel quel, pas pré-bundlé. Il est en
  // dépendance directe pour que le SDK pré-bundlé puisse le résoudre (pnpm strict).
  optimizeDeps: { exclude: ['@matrix-org/matrix-sdk-crypto-wasm'] },
  test: {
    environment: 'happy-dom',
    setupFiles: ['fake-indexeddb/auto'],
    restoreMocks: true,
    css: true,
  },
})
