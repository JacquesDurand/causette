#!/usr/bin/env bash
# Reprend une PR préparée par un agent : chaque commit garde son auteur, mais tu en
# deviens le committer et tu le signes avec ta clé. Sans ça, la PR ne peut pas être
# fusionnée (main exige des commits signés).
#
# Usage : scripts/adopt-pr.sh <numéro de PR>
# À lancer après avoir relu la PR.
set -euo pipefail

pr=${1:?Usage : scripts/adopt-pr.sh <numéro de PR>}
cd "$(git rev-parse --show-toplevel)"

if [[ -n $(git status --porcelain) ]]; then
  echo "Arbre de travail non propre : commite ou mets de côté tes changements d'abord." >&2
  exit 1
fi

start=$(git rev-parse --abbrev-ref HEAD)
gh pr checkout "$pr"
branch=$(git rev-parse --abbrev-ref HEAD)
git fetch origin main

# --force-rebase : réécrit les commits même si la branche est déjà à jour,
# pour qu'ils portent ta signature.
git rebase --force-rebase --gpg-sign origin/main

scripts/check-commits.sh origin/main..HEAD
echo
git log --format='%G? %h  auteur: %an  committer: %cn  %s' origin/main..HEAD
echo

git push --force-with-lease origin "$branch"
echo "Attente de la CI…"
gh pr checks "$pr" --watch --fail-fast

read -r -p "Fusionner la PR #$pr maintenant ? [o/N] " answer
if [[ $answer == [oO] ]]; then
  gh pr merge "$pr" --merge --delete-branch
  git switch "$start"
  git pull --ff-only
fi
