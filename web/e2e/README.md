# Tests de bout en bout

Parcours critiques (issue #16) contre la vraie stack : première connexion sans écran de chiffrement,
échange chiffré entre deux comptes, historique relu sur un nouvel appareil grâce au séquestre,
déconnexion qui efface les données locales.
Scénarios `historique.spec.ts` (issues #12 et #65) : invitation dans un groupe existant ; l'invité déjà
connecté lit les messages antérieurs à son arrivée, et un invité qui ne s'est jamais connecté avant
l'invitation lit le message envoyé avant sa première arrivée grâce au rattrapage par l'invitant (#65) ; le bandeau
signale un invité qui ne s'est jamais connecté, puis disparaît à sa première connexion (#66).
Scénario `reinitialisation.spec.ts` (issue #10) : séquestre vidé après une première connexion (`DELETE /v1/recovery-key`
avec le jeton de la session), puis nouvel appareil : écran « Vos anciens messages… », étape de confirmation, page
d'approbation de MAS ouverte dans un nouvel onglet (« Terminer la réinitialisation »), appli prête, message envoyé ;
un troisième appareil se connecte ensuite sans aucun écran.
Scénario `rejoindre.spec.ts` (issue #76) : un compte rendu admin (`mas-cli manage promote-admin`) crée une invitation auprès du service accueil avec le jeton de sa session ; une autre personne ouvre le lien direct `/rejoindre#t=…` (jeton absent de l'adresse et de toute adresse de requête ; un ancien lien `?t=` fonctionne encore), essuie un mot de passe trop faible, crée son compte, retrouve son identifiant prérempli sur la page de MAS (`login_hint`) et arrive dans l'appli sans écran technique, avec son prénom comme nom affiché ; le même lien rouvert affiche « Ce lien n'est plus valable ». Le service accueil doit tourner (port 8091).
Scénario `admin-invitations.spec.ts` (issue #77) : un compte non admin ne voit pas « Inviter dans l’association » ;
un compte promu admin (`mas-cli manage promote-admin`, helper `promoteAdmin`) crée un lien, le copie, puis l’annule, et
`POST /v1/invitations/verify` du service accueil (`E2E_ACCUEIL_URL`, `http://localhost:8091` par défaut) refuse
ensuite le lien (`410 invitation_cancelled`). Le service accueil et le `config.json` de la stack doivent être à jour
(`accueilUrl`, et `http://localhost:8091` dans `CAUSETTE_CONNECT_SRC` de `infra/compose.yaml`).
Scénario `groupe-commun.spec.ts` (issue #78) : un admin crée deux invitations ; chaque personne inscrite par le lien voit le groupe commun
(« Toute l'association », chiffré) dès sa première connexion, déjà rejoint, sans écran ni bouton « Rejoindre » (invitation du robot
acceptée automatiquement), et peut y écrire ; la deuxième lit le message envoyé par la première après son arrivée. Le message
antérieur à son arrivée n'est **pas lisible** (le robot n'a pas de clés et ne peut pas lancer le rattrapage #65) : le test fixe cette
limite, documentée dans `docs/architecture.md` §11. Le service accueil doit être reconstruit (`docker compose up -d --build accueil web`).
Scénario `depart.spec.ts` (issue #14) : un admin (invité par lien puis promu) retire depuis « Membres de l'association » un membre
du groupe commun, avec confirmation. L'ancien jeton du membre répond 401 et sa page revient à l'écran de connexion, sa nouvelle
connexion est refusée par MAS (« Compte supprimé »), il n'est plus dans le groupe, son entrée au séquestre est effacée (vérifiée en
base `escrow` via `docker compose exec postgres psql`, sans lire de clé), et le message suivant de l'admin dans le groupe utilise une
**nouvelle session Megolm** (comparaison des `content.session_id` des événements chiffrés lus par l'API Matrix). Un membre non admin
reçoit 403 sur les routes. Le séquestre et l'accueil doivent être reconstruits et `infra/setup.sh` relancé (secret `escrow_admin_secret`).

```bash
cd infra && docker compose up -d --build   # stack complète, client web servi par nginx sur :8081
cd ../web && pnpm test:e2e
```

- Les comptes sont créés à chaque exécution (`mas-cli manage register-user` via `docker compose exec`) :
  chaque test part d'une vraie première connexion. Ils s'accumulent dans la base de dev, sans gêne.
  Remise à zéro possible avec `docker compose down -v` puis `infra/setup.sh` : **cela efface toutes les données locales**.
- Pour utiliser le Chromium du système plutôt que celui de Playwright :
  `CHROMIUM_PATH=/usr/bin/chromium pnpm test:e2e`.
- Autre adresse que `:8081` (par ex. `pnpm dev`) : `E2E_BASE_URL=http://localhost:5173 pnpm test:e2e`.
- En cas d'échec : captures et traces dans `test-results/` (`pnpm exec playwright show-trace …`).
- La CI lance ces tests dans le workflow `e2e` (stack démarrée par `docker compose`).
- `site-repli.spec.ts` teste le domaine produit (service `site`, `http://localhost:8082`) : page de repli
  `/rejoindre/<domaine>#t=…`, refus des domaines malveillants, jeton absent des requêtes, `assetlinks.json`.
  Autre adresse : `E2E_SITE_URL=http://… pnpm test:e2e`.
- **Viser la démo de prod** (`infra/demo`, issue #91) plutôt que la stack de dev : variables `E2E_COMPOSE_ARGS` (arguments
  `docker compose` pour `mas-cli` et `psql`), `E2E_HOMESERVER_URL`, `E2E_SERVER_NAME`, `E2E_MAS_PORT`, `E2E_IGNORE_HTTPS_ERRORS=1`
  (certificats internes de Caddy), en plus de `E2E_BASE_URL`, `E2E_ACCUEIL_URL` et `E2E_SITE_URL`. Exemple complet dans `infra/demo/README.md`.
  `rejoindre-site.spec.ts` fait le parcours par le domaine produit : lien d'invitation, page de repli, compte, groupe commun, message chiffré.
