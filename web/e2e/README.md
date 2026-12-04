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

```bash
cd infra && docker compose up -d --build   # stack complète, client web servi par nginx sur :8081
cd ../web && pnpm test:e2e
```

- Les comptes sont créés à chaque exécution (`mas-cli manage register-user` via `docker compose exec`) :
  chaque test part d'une vraie première connexion. Ils s'accumulent dans la base de dev, sans gêne.
- Pour utiliser le Chromium du système plutôt que celui de Playwright :
  `CHROMIUM_PATH=/usr/bin/chromium pnpm test:e2e`.
- Autre adresse que `:8081` (par ex. `pnpm dev`) : `E2E_BASE_URL=http://localhost:5173 pnpm test:e2e`.
- En cas d'échec : captures et traces dans `test-results/` (`pnpm exec playwright show-trace …`).
- La CI lance ces tests dans le workflow `e2e` (stack démarrée par `docker compose`).
