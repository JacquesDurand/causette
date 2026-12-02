# Agents de code (favetto + conteneur)

Les agents lancés par [favetto](https://github.com/oknozor/favetto) tournent dans un
conteneur Docker, sur un **clone dédié** du dépôt. Ils ne voient ni ta copie de
travail, ni tes clés SSH/GPG, ni ton compte Claude.

## Pipeline (`.favetto/tasks/`)

| Tâche | Rôle | Modèle par défaut |
|---|---|---|
| `triage` | Choisit les issues `agent-ok` prêtes (sans `needs-decision`, sans PR ouverte, dépendances fermées) | `deepseek/deepseek-v4.1-flash` |
| `plan` | Écrit un plan d'implémentation, le passe à `implement` | `deepseek/deepseek-v4.1-flash` |
| `implement` | Code dans un worktree, teste, pousse une branche, ouvre une PR (jamais de fusion), puis passe la PR à `review` | `anthropic/claude-haiku-5.5` |
| `review` | Relit la PR (correction, règles d'`AGENTS.md`, périmètre, tests, simplicité) et publie un commentaire de revue avec un verdict | `moonshotai/kimi-k3.1-pro` |
| `fix` | Applique la dernière relecture (et tes consignes facultatives) sur la branche de la PR, pousse de nouveaux commits, puis relance `review` | `anthropic/claude-haiku-5.5` |

Les modèles passent par OpenRouter et se changent au lancement manuel d'une tâche.
`implement` se lance aussi seul sur une issue (le plan est alors facultatif), et
`review` seul sur n'importe quelle PR.

Choix des modèles (essai comparatif sur #15) : Haiku a produit une PR presque aussi
bonne que Kimi K3.1 Pro et GLM-5.3 pour 30 à 40 fois moins cher (≈ 0,014 $ contre
0,41 $ et 0,59 $). Il code donc par défaut, et un modèle d'une autre famille, plus
fort, le relit. Pour une issue délicate, lance `implement` avec Kimi.

Le relecteur publie sous ton compte (même token) : GitHub n'autorise alors qu'un
commentaire de revue, ni approbation ni demande de changements. Le verdict guide ta
décision de lancer `scripts/adopt-pr.sh`.

Boucle de correction : `fix` n'est jamais lancé automatiquement. Après une relecture
« ⚠️ à corriger », lance `fix` sur la PR (avec des consignes en plus si besoin) ;
il relance `review` à la fin. Tu gardes la main sur le nombre de tours.

## Garde-fous

- `main` est protégée : PR, CI verte et **commits signés** obligatoires. Les commits de
  l'agent ne sont pas signés : une PR d'agent ne peut être fusionnée qu'après
  `scripts/adopt-pr.sh <n>`, qui les reprend à ton nom et les signe.
- Token GitHub fine-grained limité au dépôt, sans permission Administration.
- Crédits OpenRouter prépayés : plafond de dépense strict.

## Installation

```bash
# 1. Image de l'agent
docker build -t causette-agent .favetto/agent

# 2. Clone dédié aux agents (HTTPS : l'agent s'authentifie avec GH_TOKEN)
git clone https://github.com/JacquesDurand/causette ~/code/causette-agents

# 3. Secrets (fichier 600, format docker --env-file, sans guillemets)
#    ~/.config/causette-agent/env :
#      GH_TOKEN=github_pat_…
#      OPENROUTER_API_KEY=sk-or-…

# 4. Config favetto : ~/.config/favetto/config.toml (agent `causette` qui lance
#    .favetto/agent/run-agent.sh, dépôt ~/code/causette-agents,
#    worktree_dir = ".favetto/worktrees")

# 5. Lancer
favetto daemon     # terminal 1
favetto tui        # terminal 2
```

Mettre à jour les tâches ou l'image : `git -C ~/code/causette-agents pull`, puis
reconstruire l'image si `.favetto/agent/` a changé.
