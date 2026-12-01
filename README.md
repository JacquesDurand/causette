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
docker compose up -d       # Postgres + Synapse (:8008) + MAS (:8080) + séquestre (:8090)

cd ../web
pnpm install
pnpm dev                   # http://localhost:5173
```

Comptes de test : voir `infra/dev-users.md`.
Astuce : ouvrir un second compte sur http://127.0.0.1:5173 (stockage séparé de localhost).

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
- [ ] Plusieurs onglets sur la même session : rafraîchissements concurrents → MAS tue la session (verrou inter-onglets à prévoir)
- [ ] Déconnexion : fermer aussi la session MAS du navigateur (ordinateurs partagés)
- [ ] Supprimer l'écran de consentement MAS (client "first-party")
- [ ] Séquestre : gérer l'expiration du jeton (pas de rafraîchissement sur un 401)
- [ ] Cas « tout perdu » (séquestre vide, aucun appareil) : réinitialisation de l'identité
- [ ] Connexion d'un second appareil par QR code
- [ ] Partage de l'historique avec les nouveaux membres invités
- [ ] Empaquetage Capacitor (Android / iOS) + notifications
