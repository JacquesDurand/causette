import type { CapacitorConfig } from '@capacitor/cli'

// Appli Android unique (#90) : l'organisation vient du lien d'invitation, rien ne lui est propre ici.
// Le domaine produit est un réglage au build : `CAUSETTE_PRODUCT_URL` (voir `pnpm cap:sync` et
// android/app/build.gradle). Le réseau en clair (stack locale) n'est autorisé que par le build debug
// (android/app/src/debug/), pas par cette configuration.
const config: CapacitorConfig = {
  // Identifiant neutre pour la démo (cohérent avec ANDROID_PACKAGE du domaine produit de dev) ;
  // l'identifiant définitif sera choisi à la publication sur les stores.
  appId: 'app.causette.demo',
  appName: 'Causette',
  webDir: 'dist-android',
  server: { androidScheme: 'https' },
  // Pas de journal des échanges avec les plugins : les liens d'invitation et de retour portent des jetons.
  loggingBehavior: 'none',
}

export default config
