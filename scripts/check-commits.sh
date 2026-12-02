#!/usr/bin/env bash
# Vérifie que les commits d'une plage suivent les conventional commits.
# Usage : scripts/check-commits.sh [plage]   (défaut : origin/main..HEAD)
# Les commits de fusion sont ignorés.
set -euo pipefail

range=${1:-origin/main..HEAD}
types='feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert'
pattern="^(${types})(\([a-z0-9._/-]+\))?!?: [^ ].*$"

bad=0
while IFS=$'\t' read -r sha subject; do
  [[ -z $sha ]] && continue
  if [[ ! $subject =~ $pattern ]]; then
    echo "✗ ${sha:0:12} ${subject}"
    bad=$((bad + 1))
  fi
done < <(git log --no-merges --format=$'%H\t%s' "$range")

if ((bad > 0)); then
  cat >&2 <<MSG

${bad} commit(s) ne respectent pas le format conventionnel :
  <type>(<portée optionnelle>): <description>
  types : ${types//|/, }
  exemple : feat(web): boîte de dialogue de création de groupe
MSG
  exit 1
fi
echo "✓ commits conformes (${range})"
