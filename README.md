# Causette (nom provisoire)

Client Matrix pensé pour un public non technique : connexion classique, chiffrement invisible.

Architecture, flux et modèle de menace, avec schémas : [docs/architecture.md](docs/architecture.md).

## Lancer en local

```bash
cd infra
./setup.sh                 # génère les secrets (une seule fois)
# première fois seulement : clé de signature Synapse
docker run --rm -v ./synapse:/config:ro -v ./data/synapse:/data -v ./.secrets:/secrets:ro \
  --entrypoint sh ghcr.io/element-hq/synapse:latest \
  -c "chown 991:991 /data && python -m synapse.app.homeserver --generate-keys -c /config/homeserver.yaml && chown -R 991:991 /data"
docker compose up -d       # Postgres + Synapse (:8008) + MAS (:8080) + séquestre (:8090) + accueil (:8091) + site (:8082)

cd ../web
pnpm install
pnpm dev                   # http://localhost:5173
```

Comptes de test : voir `infra/dev-users.md`.
Astuce : ouvrir un second compte sur http://127.0.0.1:5173 (stockage séparé de localhost).

Clients aux couleurs de Tilia (:8083) et des Tilleuls (:8084) sur la même stack : `docker compose --profile brands up -d --build web-tilia web-tilleuls`
(voir [infra/web/themes/README.md](infra/web/themes/README.md)).

Domaine produit (`site/`, port 8082) : page d'accueil provisoire et page de repli des liens d'invitation,
par ex. http://localhost:8082/rejoindre/localhost:8081#t=abc (renvoie vers le client web de l'organisation).
Variables du service `site` (voir `infra/compose.yaml`) : `ANDROID_PACKAGE` et `ANDROID_CERT_SHA256`
(`/.well-known/assetlinks.json`, valeurs factices en dev), `APP_INSTALL_URL` (bouton « Installer l'appli »,
masqué si vide).

Démo locale guidée (PC + téléphone Android, un script prépare tout) : [docs/demo-locale.md](docs/demo-locale.md).

Démo sur Internet (Caddy, HTTPS, APK de démo signé) : [infra/demo/README.md](infra/demo/README.md).

### Stack créée avec Postgres 17

Postgres 19 ne relit pas les données d'une version majeure précédente, et l'image range désormais
ses données dans `data/postgres/19/docker` : sans migration, la stack repart sur une base **vide**
(les anciennes données restent à côté, ignorées). Avant de mettre à jour, depuis `infra/`, stack
encore en Postgres 17 :

```bash
docker compose stop synapse mas escrow accueil
mkdir -p data/backup-pg17
for db in synapse mas escrow accueil; do
  docker compose exec -T postgres pg_dump -U causette -Fc $db > data/backup-pg17/$db.dump
done
docker compose stop postgres && mv data/postgres data/postgres-17
git pull                                  # compose en Postgres 19
docker compose up -d postgres             # recrée les bases vides (init.sql)
for db in synapse mas escrow accueil; do
  docker compose exec -T postgres pg_restore -U causette -d $db --exit-on-error < data/backup-pg17/$db.dump
done
docker compose up -d
```

Une fois la stack vérifiée, `data/postgres-17` et `data/backup-pg17` peuvent être supprimés.

## Tests

```bash
cd web && pnpm test          # client (Vitest) : auth, session, séquestre, logique de chiffrement
cd escrow && cargo test      # séquestre : chiffrement, validation, API (faux homeserver)
# + stockage Postgres réel (stack lancée) :
TEST_DATABASE_URL=postgresql://causette:causette@localhost:5432/escrow_test cargo test
```

## Architecture du client (`web/src/matrix`)

- `auth.ts` : connexion OIDC native via MAS (enregistrement dynamique du client, PKCE).
- `client.ts` : création du client, crypto Rust (WASM), première synchro.
- `encryption.ts` : mise en place silencieuse du chiffrement (cross-signing, coffre de secrets, sauvegarde des clés).
- `recovery.ts` : où vit la clé de récupération. `EscrowRecoveryProvider` (séquestre de l'instance) derrière l'interface `RecoveryProvider`.
- `session.ts` : session + nettoyage local (déconnexion / session expirée).

## Service de séquestre (`escrow/`, Rust)

Garde la clé du coffre de secrets Matrix de chaque utilisateur, pour qu'un nouvel appareil
ou un mot de passe oublié ne fasse jamais perdre l'historique. Modèle de menace MVP : l'admin de l'instance est de confiance.

- `GET|PUT|DELETE /v1/recovery-key`, authentifié par le jeton Matrix (vérifié via `whoami` sur Synapse).
- Clé chiffrée au repos en AES-256-GCM (clé serveur dans `.secrets/escrow_key`), liée à l'identifiant utilisateur.
- Code : `cipher.rs` (chiffrement), `store.rs` (Postgres / mémoire), `lib.rs` (routes), `main.rs` (configuration).

## État du spike

- [x] Connexion OIDC via MAS
- [x] Premier appareil : chiffrement configuré sans aucun écran
- [x] Messages chiffrés entre deux comptes
- [x] Séquestre de la clé : nouvel appareil = historique restauré sans aucun écran
- [x] Auto-réparation : appareil de confiance + séquestre vide → nouvelle clé déposée
- [x] Déconnexion et session expirée : nettoyage local fiable

Le travail restant est suivi dans les [issues GitHub](https://github.com/JacquesDurand/causette/issues), par jalon : voir [docs/roadmap.md](docs/roadmap.md).
