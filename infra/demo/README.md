# Démo de prod de Causette (issue #91)

Montrer Causette (client web et APK Android) sur Internet, sur une petite machine, sans décision d'hébergement :
un `docker compose` de démo derrière **Caddy** (HTTPS automatique), des réglages de production, un script d'APK signé.
Ce n'est **pas** la production (Kubernetes, #26) : une machine, une organisation, des sauvegardes à la main.

Tout est paramétré dans `demo.env` : domaine, e-mail ACME, nom de l'organisation, ports de Caddy.
Le compose de démo (projet `causette-demo`, volumes propres) réutilise les images de la stack de dev et peut tourner à côté d'elle sans la toucher.

## Ce qui est installé

| Adresse | Service | Exposé |
|---|---|---|
| `https://<domaine>` | site produit (accueil, page de repli `/rejoindre/…`, `assetlinks.json`, `.well-known` Matrix) | tout |
| `https://chat.<domaine>` | client web de l'organisation de démo | tout |
| `https://auth.<domaine>` | MAS (connexion) | tout **sauf `/api/*`** (API d'admin et sa doc) → 404 |
| `https://matrix.<domaine>` | Synapse | **seulement `/_matrix/*`** (donc ni `/_synapse/admin`, ni `/_synapse/mas`) ; `.well-known` Matrix |
| `https://sequestre.<domaine>` | séquestre des clés | tout **sauf `/v1/admin/*`** → 404 |
| `https://accueil.<domaine>` | invitations et création des comptes | tout (les routes d'admin exigent un jeton d'admin MAS) |

Seul Caddy publie des ports (80 et 443 par défaut). Entre services, tout passe par le réseau interne du compose :
Synapse ↔ MAS (`http://mas:8080`, `http://synapse:8008`), accueil → MAS, Synapse, séquestre, séquestre → Synapse. Les URL publiques ne servent
qu'aux navigateurs et à l'appli (issuer de MAS, `public_baseurl` de Synapse, `config.json`, CORS, CSP).
Le **nom du serveur Matrix** est `matrix.<domaine>` (sans port) : les identifiants sont `@nom:matrix.<domaine>`. Ce choix permet au client
de préremplir l'identifiant sur la page de MAS (il le déduit du domaine de `homeserverUrl`).

### Réglages de production appliqués

| Réglage | Valeur | Où |
|---|---|---|
| Inscription libre MAS | coupée (`password_registration_enabled: false`) ; Synapse `enable_registration: false` | `templates/` |
| Limite de connexion par IP (#68) | `per_ip` : 30 d'affilée, puis 1 toutes les 2 s (`burst: 30`, `per_second: 0.5`) | `templates/mas.yaml.tmpl` |
| Limite de connexion par compte (#68) | `per_account` : 10, puis 1 par minute (`burst: 10`, `per_second: 0.016666667`) | idem |
| `http.trusted_proxies` | le seul sous-réseau Docker de la démo (`DEMO_SUBNET`) : MAS lit `X-Forwarded-For` posé par Caddy | idem |
| `allow_insecure_uris`, `allow_host_mismatch` | absents (redirections en https, sur le domaine du `client_uri`) | idem |
| CORS séquestre et accueil | `https://chat.<domaine>` et `https://localhost` (origine fixe de la coque Android, Capacitor) | `compose.yaml` |
| CORS Synapse et MAS | ceux des projets (jetons en `Authorization`, pas de cookie : voir « Points à connaître ») | — |
| CSP du client web | `connect-src 'self'` + les 4 origines publiques (matrix, auth, sequestre, accueil) | `compose.yaml` (`CAUSETTE_CONNECT_SRC`) |
| Session MAS du navigateur | 5 min d'inactivité (comme en dev, #7) | `templates/mas.yaml.tmpl` |
| Secrets | générés par `setup`, jamais dans le dépôt, un fichier monté par service (accueil ne voit ni la clé du séquestre ni celles de MAS) | `.state/secrets/` |

### Dimensionnement

Visé : **4 Go de RAM**. Mesuré en local (`docker stats --no-stream`, stack de démo au repos après un jeu complet de tests e2e : une trentaine de comptes créés,
groupes et messages chiffrés) : MAS ~320 Mo, Synapse ~220 Mo, Postgres ~140 Mo, Caddy ~100 Mo, site/web/accueil/séquestre ~10 Mo ou moins chacun,
soit **environ 0,8 Go au total**. Il reste largement de la marge pour le système et pour la construction des images (compilation Rust : prévoir
2 Go de swap ou construire les images ailleurs). 2 vCPU et 20 Go de disque suffisent pour une démo.

## Pas à pas : de la machine vierge à la démo

### 1. Machine et DNS

- Un petit VPS Ubuntu Server (24.04 LTS), 4 Go de RAM, une adresse IPv4 publique (et IPv6 si disponible).
- Chez votre registraire, pour un domaine de démo `demo.example.org` : un enregistrement **A** (et **AAAA**) vers l'adresse de la machine pour
  `demo.example.org` **et** pour chacun de `chat`, `auth`, `matrix`, `sequestre`, `accueil` (`chat.demo.example.org`…), ou un seul joker
  `*.demo.example.org` plus l'enregistrement du domaine lui-même. Chaque nom reçoit son propre certificat : le joker DNS suffit, pas besoin de certificat joker.
- Attendez que `dig +short chat.demo.example.org` renvoie l'adresse de la machine avant de démarrer : Caddy demande ses certificats
  à Let's Encrypt au premier démarrage (limites : quelques échecs par heure, 5 certificats identiques par semaine).

### 2. Préparer la machine

```bash
sudo apt update && sudo apt install -y git curl openssl gettext-base ca-certificates
# Docker Engine + plugin compose : suivre https://docs.docker.com/engine/install/ubuntu/ (dépôt apt officiel)
sudo usermod -aG docker "$USER"      # puis se reconnecter

# Pare-feu : SSH, HTTP (défi ACME et redirection), HTTPS (TCP et UDP pour HTTP/3)
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw allow 443/udp && sudo ufw enable
```

Docker contourne `ufw` pour les ports publiés : seuls ceux de Caddy le sont, aucun autre service ne publie de port.

### 3. Installer

```bash
git clone https://github.com/JacquesDurand/causette.git && cd causette/infra/demo
cp demo.env.example demo.env
nano demo.env        # DOMAIN, ACME_EMAIL, ORG_NAME au minimum
./demo.sh up         # génère les secrets, rend les configs, construit les images, démarre
./demo.sh status     # le robot doit répondre {"user_id":"@causette:matrix.<domaine>"} (une minute environ)
./demo.sh check      # contrôle que les routes d'administration répondent 404 depuis Internet
```

`./demo.sh up` peut être relancé à volonté (idempotent : les secrets existants ne sont jamais régénérés ; les configs sont rendues à nouveau depuis `demo.env`).
Les secrets et configs rendues vivent dans `infra/demo/.state/` (dossier en `700`, ignoré par git) : à ne jamais commiter ni copier en clair.

### 4. Premier admin et organisation de démo

```bash
./demo.sh first-admin alix       # demande un mot de passe (saisi dans mas-cli, absent de la ligne de commande)
```

Cela crée le compte `@alix:matrix.<domaine>` avec le statut admin de MAS (pour un compte déjà existant : `./demo.sh promote alix`).
L'organisation de démo se crée toute seule : au démarrage, le service accueil crée le **robot** `causette` et le **groupe commun**
(« Toute l'association », `COMMON_GROUP_NAME`), et le client affiche `ORG_NAME`. Ouvrez `https://chat.<domaine>`, connectez-vous,
puis « Inviter dans l'association » : le lien produit est de la forme `https://<domaine>/rejoindre/chat.<domaine>#t=<jeton>`.
La personne invitée ouvre le lien (page de repli du site, ou l'appli si elle est installée), crée son compte et arrive dans le groupe commun.

### 5. APK de démo

À faire sur une machine de développement (JDK 21, Android SDK avec build-tools, Node ≥ 24, pnpm : voir `docs/android.md`), pas sur le serveur :

```bash
cd infra/demo
./apk.sh https://demo.example.org    # sans argument : le domaine de demo.env
```

Le script génère une **clé de démo** avec `keytool` dans `~/.config/causette-demo/` (`DEMO_KEY_DIR`, hors dépôt, mot de passe aléatoire dans
`keystore.pass`), construit l'APK release avec `CAUSETTE_PRODUCT_URL` réglé sur le domaine, le signe, le vérifie, et affiche :

```
ANDROID_CERT_SHA256=D8:07:…:5C:B5
```

1. Copiez cette ligne dans `demo.env` sur le serveur, puis `./demo.sh up` : le site régénère `/.well-known/assetlinks.json`
   (vérifiez `https://<domaine>/.well-known/assetlinks.json`).
2. Installez `~/.config/causette-demo/apk/causette-demo.apk` sur le téléphone (`adb install -r …`, ou transfert du fichier puis « sources inconnues »).
   Android vérifie le lien d'appli au premier lancement (internet requis) ; une fois vérifié, le lien d'invitation s'ouvre dans l'appli.
   Si la vérification échoue, voir `VITE_NATIVE_RETURN=scheme` dans `docs/android.md`.
3. **Gardez la clé** : une mise à jour doit être signée par la même clé, sinon il faut désinstaller l'appli. Elle n'est jamais commitée ; sauvegardez `~/.config/causette-demo/`.

### 6. Sauvegarde, remise à zéro, arrêt

```bash
./demo.sh backup                  # → infra/demo/backups/<date>/ : db/*.dump (pg_dump), secrets.tgz, synapse-data.tgz
./demo.sh down                    # arrête sans rien effacer ; ./demo.sh up relance
./demo.sh reset                   # EFFACE tout : conteneurs, volumes (bases, médias, certificats), secrets, configs rendues
./demo.sh reset --yes --keep-certs   # idem sans confirmation, en gardant les certificats (limites de Let's Encrypt)
```

- Une sauvegarde contient les clés (clé du séquestre, clés de MAS) : les bases ne servent à rien sans `secrets.tgz`, et les deux ensemble donnent
  accès aux messages (modèle de menace, `docs/architecture.md` §9). Rangez-les séparément et chiffrées si elles quittent la machine.
- Restauration (stack arrêtée sauf Postgres, secrets remis dans `.state/secrets/`) : `./demo.sh compose exec -T postgres pg_restore -U causette -d <base> --clean --if-exists < db/<base>.dump`
  pour chaque base (`synapse`, `mas`, `escrow`, `accueil`), puis recopier `synapse-data.tgz` dans le volume de Synapse (clé de signature, médias).
- Après la démo : `./demo.sh reset`, puis supprimez les enregistrements DNS et la machine. Rien n'est conservé ailleurs.

## Essai local (sans serveur ni domaine)

```bash
cd infra/demo
cp demo.env.example demo.env
# DOMAIN=demo.localhost  ACME_EMAIL=admin@demo.localhost  HTTP_PORT=8880  HTTPS_PORT=8443  CADDY_GLOBAL_OPTS=local_certs
./demo.sh up && ./demo.sh check
DEMO_ADMIN_PASSWORD=… ./demo.sh first-admin alix       # (mot de passe en variable : essai local seulement)
```

`*.localhost` pointe vers votre machine sans rien configurer (navigateurs et curl). Caddy signe avec son autorité interne (`local_certs`) :
le navigateur affiche un avertissement à accepter. Les ports hauts n'ont aucun effet sur les adresses publiques : elles portent le port
(`https://chat.demo.localhost:8443`), dans l'issuer de MAS, `public_baseurl`, `config.json`, la CSP, les CORS et le `.well-known`.
Aucun service n'a besoin de joindre une URL publique (ni de faire confiance à l'autorité de Caddy) : ils se parlent par le réseau interne.

La suite e2e peut viser cette stack (aucun changement pour la CI, valeurs par défaut = stack de dev) :

```bash
cd web
D=$PWD/../infra/demo
E2E_IGNORE_HTTPS_ERRORS=1 CHROMIUM_PATH=/usr/bin/chromium \
E2E_BASE_URL=https://chat.demo.localhost:8443 E2E_SITE_URL=https://demo.localhost:8443 \
E2E_ACCUEIL_URL=https://accueil.demo.localhost:8443 E2E_HOMESERVER_URL=https://matrix.demo.localhost:8443 \
E2E_SERVER_NAME=matrix.demo.localhost E2E_MAS_PORT=8443 \
E2E_COMPOSE_ARGS="-p causette-demo --env-file $D/.state/compose.env -f $D/compose.yaml" \
pnpm exec playwright test
```

`rejoindre-site.spec.ts` fait le parcours par le domaine produit : lien d'invitation → page de repli → « Continuer dans le navigateur » → création du compte →
connexion → groupe commun → message chiffré.

## Option « machine chez soi »

Possible pour une démo, avec ces réserves :

- **Ports 80 et 443 de la box** à rediriger vers la machine (redirection de ports/NAT). Le port 80 doit rester joignable : c'est lui que Let's Encrypt utilise pour valider le domaine.
  Si votre fournisseur bloque ces ports ou vous place derrière un CGNAT (pas d'adresse IPv4 publique à vous), cela ne marchera pas sans tunnel.
- **Adresse IP changeante** : utilisez un DNS dynamique (le fournisseur de votre domaine ou un service de DNS dynamique mettent à jour les enregistrements A/AAAA quand l'IP change) ;
  tant que le DNS ne suit pas, la démo est injoignable.
- **Ports non standard** (ex. 8443 si 443 est pris) : ils fonctionnent (`HTTPS_PORT`), mais Let's Encrypt ne valide que par les ports 80/443 : gardez-les joignables ou utilisez des
  certificats d'une autre autorité. Les liens d'appli Android exigent un https valide sur le domaine produit.
- **Un tunnel tiers** (service de tunnel HTTPS, proxy de type CDN) **voit passer le trafic HTTPS déchiffré** : jetons de session, identifiants de connexion, jetons d'invitation. Le
  chiffrement de bout en bout protège le contenu des messages, mais pas les mots de passe ni les métadonnées. Pour une démo avec de vraies données, évitez-le ou prenez un tunnel que vous maîtrisez.
- Surveillez la sécurité de la machine (mises à jour, pare-feu, accès SSH par clé) : c'est un serveur exposé.

## Points à connaître

- **Pas de limitation de débit au proxy** : Caddy n'a pas de module de limitation dans l'image officielle. Les routes publiques d'invitation (`/v1/invitations/verify`, `redeem`)
  s'appuient sur des jetons de 256 bits (devinette impossible). À revoir pour la vraie production (#26, #27).
- **CORS de Synapse et de MAS** : ils répondent `Access-Control-Allow-Origin: *` sur leurs routes publiques (comportement des projets, requis par l'enregistrement dynamique des clients) ; les jetons sont envoyés en en-tête
  `Authorization`, pas en cookie, donc une autre origine ne gagne rien. Les deux services propres à Causette (séquestre, accueil) sont limités aux origines de la démo.
- **HSTS** n'est pas activé (une démo doit pouvoir être démontée sans laisser de règle dans les navigateurs).
- L'image de Synapse est `latest` comme dans la stack de dev : épinglez une version avant de laisser la démo tourner longtemps. MAS (1.30.0) et Caddy (2.10.2) sont épinglés.
- `setup` mémorise le mot de passe Postgres dans `.state/compose.env` (600) pour les URL de base du séquestre et de l'accueil ; ils n'ont pas de variante par fichier.
- Mises à jour : `git pull && ./demo.sh up` (les volumes sont conservés).
