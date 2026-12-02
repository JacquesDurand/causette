#!/usr/bin/env bash
# Lance un agent ACP (par ex. `opencode acp`) dans le conteneur causette-agent.
# favetto l'utilise comme `command` d'agent : stdin/stdout sont relayés tels quels.
#
#   run-agent.sh opencode acp
#
# Le conteneur voit uniquement :
#   - le dépôt git courant (et ses worktrees, qui doivent être dedans : voir
#     `worktree_dir` dans la config favetto), monté au même chemin que sur l'hôte ;
#   - un HOME dédié ($CAUSETTE_AGENT_HOME) pour les caches pnpm/cargo/opencode ;
#   - les secrets de $CAUSETTE_AGENT_ENV (GH_TOKEN, OPENROUTER_API_KEY) ;
#   - les variables GIT_* injectées par favetto (identité git des commits).
set -euo pipefail

image=${CAUSETTE_AGENT_IMAGE:-causette-agent}
env_file=${CAUSETTE_AGENT_ENV:-$HOME/.config/causette-agent/env}
agent_home=${CAUSETTE_AGENT_HOME:-$HOME/.cache/causette-agent/home}

if [[ ! -r $env_file ]]; then
  echo "run-agent.sh : fichier de secrets introuvable ($env_file)" >&2
  exit 1
fi
mkdir -p "$agent_home"

# Racine du dépôt principal, même si on est dans un worktree lié.
if common_dir=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null); then
  repo_root=$(dirname "$common_dir")
else
  repo_root=$PWD
fi
case $PWD in
  "$repo_root" | "$repo_root"/*) ;;
  *)
    echo "run-agent.sh : $PWD est hors du dépôt monté ($repo_root)" >&2
    exit 1
    ;;
esac

# Identité git et réglages injectés par favetto
git_env=()
while IFS='=' read -r name _; do
  git_env+=(-e "$name")
done < <(env | grep -E '^GIT_[A-Z0-9_]+=' || true)

exec docker run --rm -i --init \
  --user "$(id -u):$(id -g)" \
  --cap-drop ALL --security-opt no-new-privileges \
  --pids-limit 2048 --memory 8g \
  --env-file "$env_file" \
  "${git_env[@]}" \
  -v "$agent_home:/home/agent" \
  -v "$repo_root:$repo_root" \
  -w "$PWD" \
  "$image" "$@"
