import type { CapacitorConfig } from '@capacitor/cli'

// Spike #18 : coque native Android autour du client web (dist-android/, voir `pnpm cap:sync`).
const config: CapacitorConfig = {
  appId: 'coop.causette.app',
  appName: 'Causette',
  webDir: 'dist-android',
  // Dev uniquement : la stack locale est en http://localhost:* (cleartext).
  // Sans `cleartext`, Android bloque tout http, même vers localhost.
  server: { androidScheme: 'https', cleartext: true },
}

export default config
