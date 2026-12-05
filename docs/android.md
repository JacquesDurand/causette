# Appli Android unique (issue #90)

Une seule appli « Causette » (identifiant `app.causette.demo`, neutre pour la démo ; l'identifiant définitif
sera choisi à la publication sur les stores). Elle ne contient **aucune configuration d'organisation** :
l'organisation vient du lien d'invitation (décision de l'issue #19, option B1). Coque Capacitor autour du
client web ; bilan du spike dans [spikes/capacitor.md](spikes/capacitor.md).

![Écran « Rejoindre » avec le nom et le domaine, puis le groupe commun après connexion](android-parcours.png)

## Parcours

1. **Premier lancement sans lien** : « Ouvrez le lien d'invitation reçu de votre association. » Aucune saisie de serveur.
2. **Lien d'invitation** `<domaine-produit>/rejoindre/<domaine-de-l-organisation>#t=<jeton>` (#88) : Android
   l'ouvre dans l'appli (lien d'appli). L'appli
   1. valide le domaine et le jeton (mêmes règles que la page de repli du site, voir plus bas) ;
   2. charge `<schéma>://<domaine>/config.json` (https, http pour `localhost`/`127.0.0.1` en dev), sans suivre de
      redirection, avec la validation de `parseConfig` ; une organisation en https ne peut pas désigner de
      service en http ;
   3. mémorise l'organisation (`localStorage`, clé `causette.organization` : domaine + configuration validée,
      revalidés à chaque lecture) ;
   4. ouvre l'écran « Rejoindre », qui affiche **le nom et le domaine** de l'organisation.
3. La personne crée son compte, la connexion à MAS s'ouvre dans le navigateur système (Custom Tab), MAS rappelle
   l'appli, le groupe commun apparaît.
4. Au lancement suivant, l'organisation mémorisée est utilisée (et sa config rafraîchie discrètement pour le
   lancement d'après). « Se connecter » sert aux retours.

**Un lien vers une autre organisation** alors qu'une session est ouverte : écran « Vous êtes déjà connecté·e à
… », la session n'est pas touchée (pas de multi-organisation). Sans session ouverte, l'organisation du lien
remplace la précédente. Lien invalide ou organisation injoignable : message clair, rien n'est mémorisé.

## Connexion OIDC (MAS)

- `client_uri` = domaine produit (`https://<domaine-produit>/`) : cela lève la contrainte de MAS relevée par le
  spike (schéma = domaine du `client_uri` à l'envers).
- `redirect_uri` :
  - **production (domaine produit en https)** : lien d'appli `https://<domaine-produit>/oauth/retour`
    (`intent-filter` `autoVerify`, vérifié par `/.well-known/assetlinks.json` du site #89) ;
  - **dev (domaine produit `http://localhost:8082`, non vérifiable par Android)** : repli par le **schéma inversé
    du domaine produit**, ici `localhost:/oauth/retour` (MAS 1.30 de dev l'accepte). Le même repli est déclaré
    en production dans le manifeste ; on peut le forcer au build avec `VITE_NATIVE_RETURN=scheme`
    (par exemple si la vérification du lien d'appli échoue sur un APK de démo).
- Le client enregistré auprès de MAS est mis en cache sous
  `causette.clientId.native.<issuer>.<redirect_uri>` : changer de domaine produit enregistre un nouveau client.
- `pendingLogin` est en `localStorage` en natif (`sessionStorage` sur le web), avec **échéance à 10 minutes**,
  supprimé dès qu'il est lu (succès, erreur ou expiré). Le prénom saisi sur « Rejoindre » suit la même règle.
  Après un arrêt du processus par Android pendant la connexion, le retour de MAS relance l'appli et la
  connexion aboutit.
- Les refresh tokens restent à usage unique : `session.ts` est inchangé, aucun jeton n'est réutilisé ni journalisé
  (`loggingBehavior: 'none'` dans `capacitor.config.ts`).
- Le retour de MAS est toujours replacé sur « / » : la page « Rejoindre » ne termine pas une connexion.
- Android redonne à l'activité le lien qui l'a lancée, même après un rechargement de la page : une empreinte
  (SHA-256) du lien déjà traité est gardée pour la durée du processus, et `MainActivity` n'y rejoue pas l'intent
  d'origine si le système recrée l'activité.

## Validation du lien : copie de `site/host.js`

`web/src/native/orgHost.ts` est une **copie TypeScript** de `site/host.js` (`parseOrgHost`, `parseToken`) : le
contexte de build Docker du client web (`web/`) ne contient pas `site/`, l'importer casserait l'image. Pour
qu'elles ne divergent pas, `web/src/site/parite.test.ts` compare les deux sur les mêmes cas (domaines, ports,
adresses IP, caractères encodés, jetons…) ; modifier l'une sans l'autre fait échouer ce test.

## Réglage au build : le domaine produit

`CAUSETTE_PRODUCT_URL` (défaut : `http://localhost:8082`), lu à la fois par `pnpm cap:sync` (qui le passe à Vite en
`VITE_PRODUCT_URL`) et par `web/android/app/build.gradle` (hôte des liens d'appli, schéma inversé). L'adresse est
validée aux deux endroits : `https://<domaine>`, ou `http://localhost:<port>` en dev uniquement.

```bash
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk ANDROID_HOME=$HOME/Android/Sdk
cd web
pnpm install --frozen-lockfile
# Node >= 24 requis par le CLI Capacitor (pnpm cap sync) ; sous Node 22 : PATH=/usr/bin:$PATH si /usr/bin/node est récent
CAUSETTE_PRODUCT_URL=https://causette.example pnpm android:build   # sans variable : domaine produit de dev
```

L'APK est dans `web/android/app/build/outputs/apk/debug/`. Le build `debug` est le seul à autoriser le trafic http
(`src/debug/` : `network_security_config.xml` avec `cleartextTrafficPermitted`, et un lien `http://localhost:8082`) ;
le manifeste principal n'autorise rien en clair. `android:allowBackup="false"`.

## Parcours sur l'émulateur (dev)

```bash
A=$ANDROID_HOME/platform-tools/adb
$A install -r web/android/app/build/outputs/apk/debug/app-debug.apk
for p in 8008 8080 8081 8082 8090 8091; do $A reverse tcp:$p tcp:$p; done   # stack Docker de dev
```

Créer une invitation (`createInvitationLink` de `web/e2e/helpers.ts`, ou l'interface d'administration), puis :

```bash
$A shell am start -n app.causette.demo/.MainActivity -a android.intent.action.VIEW \
   -c android.intent.category.BROWSABLE -d 'http://localhost:8082/rejoindre/localhost:8081#t=<jeton>'
```

- **Lien non vérifiable en dev** : `localhost` en http ne peut pas être vérifié par Android (aucun domaine
  n'apparaît dans `pm get-app-links`), et `pm set-app-links-user-selection` n'a donc rien à approuver. On cible
  l'activité avec `-n` (sinon Android propose un choix entre Chrome et Causette). En production, c'est le lien
  `https://<domaine-produit>/rejoindre/…` vérifié par `assetlinks.json` qui ouvre l'appli ; l'empreinte de
  `ANDROID_CERT_SHA256` doit être celle de la clé de signature de l'APK (en dev, c'est une valeur factice).
- Le domaine de l'organisation de dev est `localhost:8081` (le client web) ; son `config.json` porte le nom
  « Association de démonstration » (`infra/web/config.json`) et est lisible depuis l'origine de l'appli
  (`https://localhost`) grâce à `Access-Control-Allow-Origin: *` sur ce seul fichier (`web/nginx/default.conf.template`).
  `127.0.0.1:8081` est un second « domaine » valide en dev, pratique pour essayer le changement d'organisation.
- Chrome garde sa propre session MAS : un compte déjà connecté dans le navigateur de l'émulateur est proposé
  (« Non, ce n'est pas moi »). C'est un effet du navigateur système, déjà noté par le spike.

Résultat observé (émulateur `emulator-5554`, Android 16, WebView Chrome) :

| Critère | Résultat |
|---|---|
| Lien d'invitation : l'appli s'ouvre, « Rejoindre » avec nom et domaine | oui (`Association de démonstration (localhost:8081)`) |
| Création du compte, connexion, groupe commun visible | oui (« Toute l'association ») |
| `am force-stop app.causette.demo` pendant que le Custom Tab est ouvert, puis fin de la connexion | la connexion aboutit : MAS relance l'appli par le schéma inversé, `pendingLogin` est relu en `localStorage`, le prénom saisi est conservé |
| Lien vers une autre organisation avec une session ouverte | écran « Vous êtes déjà connecté·e », session intacte |
| Lancement sans lien | écran « Ouvrez le lien d'invitation reçu de votre association. » |

## Mise en page

Observé sur l'émulateur : la WebView commence sous la barre d'état et se redimensionne avec le clavier, l'en-tête ne
passe plus sous la barre d'état. Aucun code de mise en page n'a été ajouté : c'est le comportement par défaut du
plugin `SystemBars` de Capacitor 9 (`insetsHandling: 'native'`, d'après sa documentation). Le spike l'avait
observé autrement (WebView plus ancien) : à revérifier sur un vrai téléphone, où `env(safe-area-inset-*)` peut
valoir autre chose.

## Sécurité : ce qui est en place, ce qui reste

- `allowBackup="false"` ; pas de réseau en clair hors build debug ; journal des plugins coupé.
- **CSP par `<meta>`** dans le build natif seulement (`vite build --mode android`, plugin dans `vite.config.ts`) :
  `default-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'`, `connect-src 'self' https:`… Les services de
  l'organisation ne sont connus qu'à l'exécution, `connect-src` ne peut donc pas les lister : elle autorise
  `https:` (et http vers `localhost`/`127.0.0.1` dans un build de dev). Le build web garde la CSP de nginx.
- Une configuration chargée depuis un domaine arbitraire est validée (`parseConfig`, https obligatoire pour les
  services d'une organisation en https, pas de redirection). Le **domaine est affiché** sur « Rejoindre » ; un lien
  forgé vers un domaine tiers reste possible (hameçonnage), comme pour tout lien d'invitation.
- **Limite connue : la session est en `localStorage`, en clair dans le profil de la WebView** (jetons d'accès et de
  rafraîchissement, `causette.session`), avec les bases IndexedDB du SDK (clés de l'appareil). Le profil est isolé
  par le système et exclu des sauvegardes, mais lisible sur un appareil rooté. Un stockage natif sécurisé
  (Keystore) fera l'objet d'une issue à part avant toute diffusion publique ; à cette échéance, protéger aussi les
  clés d'IndexedDB (voir le spike, § 4).
