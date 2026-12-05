import type { CapacitorConfig } from '@capacitor/cli'

// Spike #18 : coque native Android autour du client web (dist/).
const config: CapacitorConfig = {
  appId: 'coop.causette.app',
  appName: 'Causette',
  webDir: 'dist-android',
  server: { androidScheme: 'https', cleartext: true },
  android: {
    // Dev uniquement : le homeserver, MAS, le séquestre et l'accueil sont en http://localhost:*
    allowMixedContent: true,
  },
}

export default config
