# Spike #18 : le client web dans une appli Android/iOS (Capacitor)

> Bilan du spike, tel que rédigé alors. L'appli unique de l'issue #90 le remplace en pratique (identifiant
> `app.causette.demo`, organisation lue dans le lien d'invitation, liens d'appli, CSP, `pendingLogin` persistant) :
> voir [../android.md](../android.md). Les commandes et valeurs `coop.causette.app` plus bas sont celles du spike.

Bilan factuel du spike. Tout ce qui est marqué « observé » a été vu sur l'émulateur Android
(`medium_phone`, Android 16, API 36, WebView Chrome 133) contre la stack Docker locale. **Rien n'a été
testé sur iOS** : ce qui le concerne vient de la documentation citée.

## Résultat en bref

| Question de l'issue | Verdict |
|---|---|
| 1. Crypto Rust (WASM) dans la WebView | Marche (Android, observé). iOS non testé. |
| 2. Persistance IndexedDB | Marche sur Android (observé). Risque réel sur iOS, non testé. |
| 3. Retour OIDC par navigateur système + schéma | Marche (Android, observé), avec réserves pour la production. |
| 4. Refresh token en stockage sécurisé natif | Pas fait : le jeton est en `localStorage` en clair. Faisable, à planifier. |

Recommandation : **poursuivre avec Capacitor** pour Android, et traiter avant toute diffusion le stockage
sécurisé de la session, le passage aux liens d'applis https et un test iOS sur appareil réel (voir la fin).

![Appli connectée, avec le groupe et un message envoyé](capacitor-groupes.png)

## Ce qui a été ajouté

- Capacitor **9.0.0** (`@capacitor/core`, `@capacitor/android`, `@capacitor/cli`) et **9.0.2**
  (`@capacitor/app`, `@capacitor/browser`). La 9.1.0, publiée la veille, est refusée par la règle d'âge
  minimal de pnpm ; on reste en 9.0.0 pour `core`/`android`/`cli`. Le CLI exige Node >= 24 (le dépôt
  demande Node >= 22) : `pnpm cap …` ne tourne pas sous Node 22. Les autres commandes ne sont pas touchées.
- `web/src/native/` : détection Capacitor (`platform.ts`) et connexion native (`login.ts`, avec tests).
- `web/capacitor.config.ts`, `web/capacitor/config.dev.json` (config de l'appli pour la stack locale),
  `web/android/` (projet natif).
- Modifs de code existant, minimes : `web/src/matrix/auth.ts` (**zone sensible**) : `application_type`
  `native` en natif et ouverture de l'URL d'autorisation via `openAuthorizationUrl` ; aucune autre
  ligne. `web/src/matrix/config.ts` : `REDIRECT_URI` natif. `web/src/main.tsx` : écoute du retour.
  `client.ts`, `session.ts`, `encryption.ts`, `recovery.ts` : **non modifiés**.
- `infra/compose.yaml` : `https://localhost` ajouté à `ALLOWED_ORIGINS` du séquestre et de l'accueil.

### `web/android/` : versionné

Le dossier est **versionné** (hors générés). Il contient le manifeste (filtre d'intention du schéma),
les ressources, et le Gradle wrapper : on veut le manifeste et les réglages natifs sous revue, et les
régénérer à chaque fois les perdrait. Sont ignorés : `build/`, `.gradle/`, `app/src/main/assets/`
(copie du web, `capacitor.config.json`), `capacitor-cordova-android-plugins/`, `local.properties`,
`*.apk`. Piège : le `.gitignore` global de certaines machines ignore `*.jar`, donc
`gradle-wrapper.jar` ; une exception est ajoutée dans `web/.gitignore`. Le build web destiné à l'appli va
dans `web/dist-android/` (ignoré), séparé de `dist/` du client web.

### Reconstruire et installer l'APK

Prérequis : JDK 21, Android SDK, Node >= 24 pour le CLI Capacitor, stack Docker lancée.

```bash
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk ANDROID_HOME=$HOME/Android/Sdk
cd web
pnpm install --frozen-lockfile
pnpm android:build        # = pnpm cap:sync (build web + config dev + cap sync) puis ./gradlew assembleDebug
$ANDROID_HOME/platform-tools/adb install -r android/app/build/outputs/apk/debug/app-debug.apk
for p in 8008 8080 8090 8091; do $ANDROID_HOME/platform-tools/adb reverse tcp:$p tcp:$p; done
$ANDROID_HOME/platform-tools/adb shell am start -n coop.causette.app/.MainActivity
```

Les `adb reverse` sont nécessaires (MAS a pour issuer `http://localhost:8080/`, Synapse :8008,
séquestre :8090, accueil :8091). Le build web utilise `capacitor/config.dev.json` comme `config.json`
(en natif, il n'y a pas de nginx pour le servir).

## 1. Crypto WASM dans la WebView

Observé : `initRustCrypto` s'exécute (« Initialising Rust crypto-sdk WASM artifact » dans la console
WebView, lue par `adb logcat`, tag `Capacitor/Console`). Première connexion sans écran technique :
identité de chiffrement créée, sauvegarde et séquestre faits, la liste des groupes s'affiche. Création
d'un groupe, envoi d'un message : la requête part en `m.room.encrypted`, et le message se relit déchiffré
après redémarrage de l'appli.

Mesures grossières (horodatage logcat, émulateur sur PC, non représentatif d'un téléphone d'entrée de
gamme) :
- première connexion : de la réception du retour de MAS à l'appli prête, environ 3,3 s ;
- redémarrage à chaud (appli tuée, session existante) : environ 2,4 s du lancement à la synchronisation ;
  le module WASM s'initialise environ 1,4 s après le lancement.

Non vérifié : un message **reçu** d'un autre compte (un seul compte utilisé), les performances sur un vrai
téléphone, WKWebView (iOS). Le WASM est supporté par WKWebView depuis iOS 11 ; cela reste à tester.

## 2. Persistance IndexedDB

Android, observé : après `adb shell am force-stop coop.causette.app` puis relance, la session et le store
crypto sont là : aucun appel d'enregistrement ni d'échange de jeton, pas de `device_signing/upload`,
pas de nouvel appareil, le groupe et le message sont présents. La session survit aussi à
`adb install -r` (mise à jour de l'APK). L'appli garde donc le même appareil Matrix.

iOS, non testé, d'après la documentation :
- Capacitor : le `localStorage` « doit être considéré comme transitoire » et l'OS peut reprendre le
  stockage des WebViews quand l'appareil manque de place ; IndexedDB est soumis au même risque sur iOS
  (https://capacitorjs.com/docs/guides/storage). Sur Android, l'API de stockage persistant peut marquer
  IndexedDB comme persistant.
- WebKit (ITP) : plafond de 7 jours sans interaction pour le stockage inscriptible par script (IndexedDB,
  localStorage) ; les applis ajoutées à l'écran d'accueil en sont exemptées
  (https://webkit.org/tracking-prevention/). Cette page ne dit rien de WKWebView dans une appli native :
  on ne sait pas, sans test, si ce plafond s'y applique.
- Conséquence : sur iOS, perdre IndexedDB signifie perdre la clé de l'appareil. Le séquestre permet de
  récupérer l'identité, mais l'appareil devient un nouvel appareil. À tester sur iPhone réel (appli
  non ouverte pendant plus de 7 jours, stockage plein) avant de s'engager sur iOS. Alternatives à étudier
  si nécessaire : miroir de la base crypto dans un stockage natif, ou reconnexion automatique avec
  restauration depuis le séquestre.

## 3. Retour OIDC depuis MAS

Observé sur Android, de bout en bout : « Se connecter » ouvre la page MAS dans un Custom Tab
(`@capacitor/browser`), l'utilisateur saisit ses identifiants et valide « C'est bien vous ? », MAS
redirige vers `coop.causette.app:/callback#code=…&state=…`, Android rouvre l'appli (filtre d'intention
`VIEW`/`BROWSABLE`, schéma `coop.causette.app`), `appUrlOpen` de `@capacitor/app` livre l'URL. Le code
place les paramètres dans le fragment de la page et recharge : `isLoginCallback`/`completeLogin` existants
font la suite sans modification. L'appli ne voit jamais le mot de passe.

Points d'attention :
- L'enregistrement dynamique du client passe avec `application_type: native` et
  `redirect_uris: ["coop.causette.app:/callback"]` (201), et `client_uri` pris de l'origine de la WebView
  (`https://localhost/`) en dev. **En production, la politique de MAS exige que le schéma soit le domaine
  du `client_uri` à l'envers** : il faudra un vrai `client_uri` (domaine produit, cf. #19) et le schéma
  correspondant (par exemple `client_uri` `https://app.causette.coop` donne le schéma `coop.causette.app`),
  à la fois dans MAS, dans `NATIVE_REDIRECT_URI` et dans le manifeste. Le client mis en cache
  (`causette.clientId.<issuer>`) est lié à l'ancienne `redirect_uri` : à invalider si ces valeurs changent.
- Un schéma personnalisé n'est pas exclusif : une autre appli peut déclarer le même schéma et intercepter
  le code. PKCE (S256, déjà utilisé) limite le risque, mais ne le supprime pas pour un attaquant qui
  capte aussi l'ouverture. **Alternative recommandée : App Links Android / Universal Links iOS**
  (`https://<domaine-produit>/…`, fichiers `assetlinks.json` et `apple-app-site-association`), qui
  rejoignent l'issue #19. Non implémenté.
- L'état de la connexion en cours (`causette.pendingLogin`) est dans `sessionStorage`. Il survit au
  rechargement, mais **pas** si Android tue le processus de l'appli pendant la saisie dans le navigateur :
  la connexion échouerait alors avec « La connexion a expiré ». Non testé ; à passer en stockage
  persistant en natif.
- Sur un appareil neuf, Chrome affiche ses écrans de premier lancement dans le Custom Tab (« Make Chrome
  your own », notification) : observé après effacement des données de Chrome. Sur le téléphone d'un
  utilisateur, c'est rare mais possible.
- La session MAS du navigateur persiste (cookies de Chrome) : une nouvelle connexion dans l'appli
  réutilise le compte déjà connecté dans le navigateur sans redemander le mot de passe (observé : on est
  tombé directement sur « C'est bien vous ? » du mauvais compte). Pratique, mais risque de confusion sur
  un téléphone partagé. La déconnexion de l'appli ne ferme pas la session MAS du navigateur.
- iOS : `@capacitor/browser` utilise SFSafariViewController ; le code appelle `Browser.close()` au retour.
  Non testé.

## 4. Stockage du refresh token

Aujourd'hui (`web/src/matrix/session.ts`) : la session complète (`accessToken`, `refreshToken`, `userId`,
`deviceId`, `clientId`) est en JSON dans `localStorage` (clé `causette.session`), donc en clair dans le
profil de la WebView, avec les bases IndexedDB du SDK (clés de l'appareil). Les refresh tokens MAS étant à
usage unique, `session.ts` est réécrit à chaque renouvellement.

Ce que demanderait un stockage natif : Keystore Android / Keychain iOS, via un plugin Capacitor (API
asynchrone, alors que `loadSession`/`saveSession` sont synchrones : il faudra charger la session de façon
asynchrone au démarrage, et prévoir une migration depuis `localStorage`). Aucun plugin communautaire n'a
été installé ni essayé dans ce spike, faute d'avoir pu les évaluer en profondeur ; **rien n'a été évalué,
même sur documentation**. Pistes à évaluer (noms cités de mémoire, non consultés) (maintenance, licence, dépendances,
accès au Keystore/Keychain) : le plugin `capacitor-secure-storage-plugin`, `@aparajita/capacitor-secure-storage`
et le plugin Preferences officiel (non chiffré). Si on veut éviter une dépendance communautaire, un petit
plugin Capacitor maison (Kotlin autour d'EncryptedSharedPreferences/Keystore, Swift autour du Keychain)
est une option, à chiffrer en charge.

Réserves de fond :
- Protéger le seul refresh token n'a de sens que si les clés du store crypto (IndexedDB) sont elles aussi
  protégées : un attaquant qui lit le profil de la WebView lit aussi IndexedDB. Sur Android, le profil de
  l'appli est isolé par le système (sandbox) ; `android:allowBackup="true"` est la valeur par défaut du
  modèle : à passer à `false` (ou à restreindre) pour que la session ne parte pas dans les sauvegardes.
- Gain réel du stockage sécurisé : appareil rooté ou sauvegardes, pas de protection contre un script
  injecté dans la WebView (qui peut lire ce qu'elle déchiffre). D'où l'importance d'une CSP en natif.

Recommandation : stockage natif du refresh token (et de l'access token) en phase 2, après décision sur le
plugin ; `allowBackup=false` dès maintenant ; ne pas viser davantage tant qu'IndexedDB reste en clair.

## Origine de l'appli et réseau (ce qu'il a fallu changer en dev)

- **Origine** : Capacitor sert le web depuis `https://localhost` (`androidScheme: 'https'`, défaut de
  Capacitor 6 et suivants). C'est un contexte sécurisé : `crypto.subtle`, IndexedDB et WASM fonctionnent.
  L'origine `http://localhost` (`androidScheme: 'http'`) a été essayée un temps, sans aller au bout
  (le blocage cleartext masquait tout) ; elle est à éviter : changer de schéma change l'origine de stockage.
- **Trafic http** : Android bloque tout trafic http clair par défaut, **même vers localhost**. Sans réglage,
  tous les appels échouaient (« Failed to fetch » en quelques ms). Réglé en dev avec
  `server.cleartext: true` dans `capacitor.config.ts`. Le contenu mixte (page https vers `http://localhost:*`)
  n'a **pas** eu besoin d'`allowMixedContent` : testé sans, ça marche (loopback traité comme sûr par
  Chromium). En production, tout est en https : retirer `cleartext`.
- **CORS** : l'origine `https://localhost` est rejetée par le séquestre (« blocked by CORS policy » sur
  `/v1/recovery-key`, observé). Il a fallu l'ajouter à `ALLOWED_ORIGINS` du séquestre et de l'accueil
  (`infra/compose.yaml`, dev). Synapse (`Access-Control-Allow-Origin: *`) et MAS n'ont rien demandé. En
  production : l'origine de la coque sera `https://localhost` pour **tous** les déploiements (ou le
  schéma choisi), donc chaque séquestre et chaque accueil devra l'autoriser en plus de l'origine web.
  `https://localhost` n'est pas une origine unique à l'échelle du monde : n'importe quelle appli Capacitor
  l'a, mais CORS ne protège pas de l'appli native ; l'authentification reste par jeton. Option : un
  `hostname` propre (`server.hostname`) pour une origine dédiée, par exemple `https://app.causette.coop`
  (non essayé).
- **CSP** : en web, la CSP vient de nginx (`connect-src` = `CAUSETTE_CONNECT_SRC`). En natif, il n'y a pas
  de nginx : **aucune CSP n'est appliquée** aujourd'hui. À ajouter par une balise `<meta http-equiv>`
  dans le build natif, avec les mêmes origines (homeserver, MAS, séquestre, accueil) et `wasm-unsafe-eval`.
  Non fait. Autre conséquence : `config.json` est embarqué dans l'APK, donc **une appli par organisation**
  ou un mécanisme de configuration dynamique (cf. #19), pas la configuration de déploiement actuelle.
- **Layout** : sur l'émulateur, avec le clavier ouvert, l'en-tête de l'appli est décalé vers le haut
  (viewport) : la mise en page web n'est pas adaptée au mobile (hauteur d'écran, zones sûres). Non traité
  dans le spike ; visible sur la capture.

## Ce qui n'a pas été vérifié

- Tout iOS (WKWebView, WASM, persistance, Safari View Controller, Keychain).
- Un téléphone Android réel ; les performances sont celles d'un émulateur sur un PC.
- Réception d'un message envoyé par un autre compte ; reprise après perte de réseau ; renouvellement du
  jeton (access token ~5 min) en natif avec l'appli en arrière-plan ; notifications.
- Process tué par Android pendant la connexion (voir point 3).
- App Links https ; plugin de stockage sécurisé ; build `release` (signature, minification).

## Recommandation

1. **Android avec Capacitor : go.** La crypto WASM, IndexedDB, l'OIDC par navigateur système et le retour
   par lien fonctionnent sans modifier le cœur du client (une seule ligne sensible touchée dans `auth.ts`).
2. Avant de diffuser : liens d'applis https (#19) à la place du schéma personnalisé ; stockage sécurisé de
   la session ; `allowBackup=false` ; CSP native ; `pendingLogin` persistant ; adaptation de la mise en page.
3. **iOS : go sous condition.** Faire un test sur iPhone réel de la persistance IndexedDB (plus de 7 jours,
   stockage plein) avant de s'engager, car c'est le seul risque qui peut faire perdre un appareil Matrix.
4. Décision à prendre : une appli par organisation (config embarquée) ou une appli unique qui résout
   l'organisation (#19), car cela conditionne `client_uri`, le schéma, les origines CORS et la CSP.
