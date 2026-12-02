# Feuille de route

Le détail vit dans les [issues GitHub](https://github.com/JacquesDurand/causette/issues). Ce document
donne la vue d'ensemble et les règles d'organisation.

## Principe

Causette s'adresse à des personnes peu à l'aise avec le numérique (associations, syndicats). Chaque
choix est jugé à l'aune de : **identifiants classiques, aucun écran technique, chiffrement de bout en
bout invisible.**

## Jalons

| Jalon | Contenu | Suivi |
|---|---|---|
| **0 · Socle** | CI (web + séquestre), `AGENTS.md`, configuration de favetto, mises à jour de dépendances | [milestone](https://github.com/JacquesDurand/causette/milestone/1) |
| **1 · MVP web solide** | Sessions robustes (onglets, déconnexion MAS, consentement, 401 du séquestre), parcours « tout perdu », invitations, départs, historique des nouveaux membres, tests de bout en bout | [milestone](https://github.com/JacquesDurand/causette/milestone/2) |
| **2 · Mobile** | Capacitor, liaison au serveur par lien d'invitation (+ code d'organisation en repli), notifications push | [milestone](https://github.com/JacquesDurand/causette/milestone/3) |
| **3 · Prod & produit** | `config.json` à l'exécution, thème par organisation, images Docker publiées, Helm/k8s, durcissement du séquestre, page de présentation | [milestone](https://github.com/JacquesDurand/causette/milestone/4) |

Les jalons 0 et 1 sont séquentiels. Une partie du jalon 3 (config à l'exécution, images, Helm) peut
avancer en parallèle dès que la CI existe.

```mermaid
flowchart LR
  CI[CI web + séquestre] --> FAV[favetto]
  AG[AGENTS.md] --> FAV
  INV[Invitations] --> LINK[Lien d'invitation mobile]
  CAP[Spike Capacitor] --> LINK
  LINK --> DIR[Code d'organisation]
  CAP --> PUSH[Notifications]
  CFG[config.json] --> THEME[Thème]
  CFG --> IMG[Image web]
  IMG --> GHCR[Images GHCR]
  GHCR --> HELM[Helm]
  SITE[Page de présentation] -. domaine produit .- LINK
```

## Labels

- **Zone** : `area:web`, `area:escrow`, `area:infra`, `area:mobile`, `area:site`.
- **`agent-ok`** : issue bien délimitée, vérifiable par la CI ; favetto peut la prendre.
- **`needs-decision`** : choix de conception à trancher ensemble avant tout code ; jamais pour un agent.
  Une fois tranchée, on la découpe en sous-issues (dont certaines `agent-ok`).
- **`tracking`** : issue de suivi qui regroupe des sous-issues.
- **`security`** : authentification, chiffrement, séquestre.

## Travail avec favetto

[favetto](https://github.com/oknozor/favetto) lit les issues ouvertes, planifie, implémente dans un
worktree isolé et ouvre une PR. Règles :

1. Il ne prend que les issues `agent-ok` sans `needs-decision`.
2. Le cœur sensible (auth, crypto, séquestre) reste revu à la main, quelle que soit l'origine de la PR.
3. Aucune PR n'est fusionnée sans CI verte.

## Décisions déjà prises

- Une instance (Synapse + MAS + séquestre) par organisation.
- Admin de l'instance de confiance pour le MVP : clé de récupération au séquestre.
- Client neuf en TypeScript (matrix-js-sdk + React/Vite), mobile via Capacitor ; séquestre en Rust.
- L'invitation est le point d'entrée : sécurité d'entrée et liaison de l'appli mobile au serveur.
