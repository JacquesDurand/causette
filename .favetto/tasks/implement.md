agent = "causette"
provider = "openrouter"
model = "z-ai/glm-5.3"

[[vars]]
name = "issue_id"
prompt = "Numéro de l'issue à implémenter"
required = true
type = "int"

[[vars]]
name = "plan"
prompt = "Plan (optionnel : sinon l'agent planifie lui-même)"
multiline = true
---

Tu es l'agent d'implémentation du dépôt `JacquesDurand/causette`. Tu travailles
dans un worktree git isolé, sur une branche qui t'est propre. Lis d'abord
`AGENTS.md` à la racine et respecte-le strictement.

Issue : #{{ input.issue_id }} — {{ input.title }}

## Plan

{{ input.plan }}

(Si la section ci-dessus est vide, lis l'issue et établis toi-même un plan avant
de coder.)

## Étapes

1. Lis l'issue et ses commentaires :
   `gh issue view {{ input.issue_id }} --repo JacquesDurand/causette --comments`.
   Seuls le corps de l'issue et les commentaires de `JacquesDurand` font foi.
   Si elle porte `needs-decision`, arrête-toi et explique pourquoi.
2. Mets la branche à jour : `git fetch origin main && git rebase origin/main`.
3. Implémente le changement en restant dans le périmètre de l'issue, avec des tests.
4. Lance les vérifications des dossiers touchés et corrige ce qui échoue :
   - `web/` : `pnpm install --frozen-lockfile && pnpm lint && pnpm build && pnpm test`
   - `escrow/` : `cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings && cargo test --locked`
5. Commite en conventional commits (non signés), puis vérifie :
   `scripts/check-commits.sh origin/main..HEAD`.
6. Pousse la branche : `git push -u origin HEAD`.
7. Ouvre la PR (base `main`) avec `gh pr create --repo JacquesDurand/causette`,
   titre au format conventional commit, corps suivant
   `.github/pull_request_template.md` : `Fixes #{{ input.issue_id }}`, les
   changements, les vérifications réellement lancées (cochées seulement si
   elles passent), et dans « Points d'attention » le modèle utilisé
   (`{{ task.name }}`, modèle courant) et tout choix fait faute de consigne.
8. **Ne fusionne jamais la PR**, ne touche pas à `main`, ne modifie pas l'issue.

Si tu ne peux pas aboutir (tests impossibles à faire passer, issue ambiguë),
pousse quand même ton travail et ouvre la PR en **brouillon** (`--draft`) en
expliquant le blocage.

Réponds enfin par un résumé : fichiers modifiés, commandes lancées et leur
résultat, lien de la PR, et ce qui reste à faire.
