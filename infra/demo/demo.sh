#!/usr/bin/env bash
# Commandes de la démo de prod (issue #91). Voir README.md.
#   ./demo.sh setup               génère les secrets (une seule fois) et rend les configs depuis demo.env
#   ./demo.sh up                  setup puis construit et démarre la stack
#   ./demo.sh down                arrête la stack (données conservées)
#   ./demo.sh status              état des conteneurs et du robot Causette
#   ./demo.sh first-admin <nom>   crée le premier compte administrateur (mot de passe demandé)
#   ./demo.sh promote <nom>       rend admin un compte existant
#   ./demo.sh backup [dossier]    sauvegarde les bases, les secrets et les données de Synapse
#   ./demo.sh check               vérifie que les routes d'administration ne sont pas exposées
#   ./demo.sh reset [--yes] [--keep-certs]   efface TOUT (conteneurs, volumes, secrets, configs rendues)
#   ./demo.sh compose …           commande docker compose sur le projet de démo
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE="$DIR/.state"
ENV_FILE="${DEMO_ENV_FILE:-$DIR/demo.env}"
PROJECT=causette-demo

die() { echo "Erreur : $*" >&2; exit 1; }

need() { command -v "$1" >/dev/null 2>&1 || die "« $1 » est introuvable ($2)."; }

load_env() {
  [ -f "$ENV_FILE" ] || die "$ENV_FILE introuvable : copiez demo.env.example en demo.env et adaptez-le."
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  : "${DOMAIN:?DOMAIN manquant}" "${ACME_EMAIL:?ACME_EMAIL manquant}" "${ORG_NAME:?ORG_NAME manquant}"
  : "${HTTP_PORT:=80}" "${HTTPS_PORT:=443}" "${DEMO_SUBNET:=10.89.77.0/24}"
  [ -n "${COMMON_GROUP_NAME:-}" ] || COMMON_GROUP_NAME="Toute l'association"
  : "${CADDY_GLOBAL_OPTS:=}" "${APP_INSTALL_URL:=}"
  : "${ANDROID_PACKAGE:=app.causette.demo}"
  : "${ANDROID_CERT_SHA256:=DE:AD:BE:EF:DE:AD:BE:EF:DE:AD:BE:EF:DE:AD:BE:EF:DE:AD:BE:EF:DE:AD:BE:EF:DE:AD:BE:EF:DE:AD:BE:EF}"
  printf '%s' "$DOMAIN" | grep -Eq '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]*[a-z0-9])?$' \
    || die "DOMAIN mal formé (attendu : demo.example.org, en minuscules, sans port ni schéma)."
  printf '%s' "$ACME_EMAIL" | grep -Eq '^[^[:space:]@]+@[^[:space:]@]+$' || die "ACME_EMAIL mal formé."
  for v in HTTP_PORT HTTPS_PORT; do
    printf '%s' "${!v}" | grep -Eq '^[0-9]{2,5}$' || die "$v doit être un numéro de port."
  done
  # Valeurs insérées dans du JSON, du YAML et des fichiers d'environnement : pas de caractère spécial.
  for v in ORG_NAME COMMON_GROUP_NAME; do
    [ "$(printf '%s' "${!v}" | tr -d '"\\$\140')" = "${!v}" ] || die "$v ne doit contenir ni guillemet double, ni antislash, ni dollar, ni accent grave."
  done
  if [ "$HTTPS_PORT" = 443 ]; then PUBLIC_SUFFIX=""; else PUBLIC_SUFFIX=":$HTTPS_PORT"; fi
  export PUBLIC_SUFFIX
}

dc() {
  docker compose -p "$PROJECT" --env-file "$STATE/compose.env" -f "$DIR/compose.yaml" "$@"
}

cmd_setup() {
  need docker "installez Docker Engine et le plugin compose"
  need openssl "apt install openssl"
  need envsubst "apt install gettext-base"
  load_env
  local S="$STATE/secrets" C="$STATE/config"
  umask 077
  mkdir -p "$S" "$C"
  chmod 700 "$STATE" "$S" "$C"

  # Secrets : générés une seule fois, jamais régénérés (idempotent). Jamais affichés.
  if [ ! -f "$S/mas-secrets.yaml" ]; then
    docker run --rm "$(grep -m1 '^FROM ' "$DIR/../mas/Dockerfile" | cut -d' ' -f2)" config generate 2>/dev/null \
      | sed -n '/^secrets:/,/^passwords:/p' | sed '$d' > "$S/mas-secrets.yaml"
    [ -s "$S/mas-secrets.yaml" ] || { rm -f "$S/mas-secrets.yaml"; die "génération des clés MAS impossible."; }
    echo "clés de MAS générées"
  fi
  [ -f "$S/postgres_password" ] || { openssl rand -hex 24 > "$S/postgres_password"; echo "mot de passe Postgres généré"; }
  [ -f "$S/synapse_mas_secret" ] || { openssl rand -hex 32 > "$S/synapse_mas_secret"; echo "secret partagé Synapse<->MAS généré"; }
  [ -f "$S/escrow_key" ] || { openssl rand -base64 32 > "$S/escrow_key"; echo "clé du séquestre générée"; }
  [ -f "$S/escrow_admin_secret" ] || { openssl rand -hex 32 > "$S/escrow_admin_secret"; echo "secret admin du séquestre généré"; }
  [ -f "$S/accueil_client_secret" ] || { openssl rand -hex 32 > "$S/accueil_client_secret"; echo "secret du client accueil généré"; }
  # Client OAuth du service accueil : le client_id doit rester celui de policy.data.admin_clients
  # (templates/mas.yaml.tmpl) et de MAS_CLIENT_ID (compose.yaml).
  if ! grep -q '^clients:' "$S/mas-secrets.yaml"; then
    cat >> "$S/mas-secrets.yaml" <<YAML

clients:
  - client_id: 01KT7ACC3E1DEM0000000000AB
    client_auth_method: client_secret_basic
    client_secret: $(cat "$S/accueil_client_secret")
YAML
    echo "client accueil déclaré dans mas-secrets.yaml"
  fi
  # Les conteneurs (uid variés) lisent des fichiers montés un par un ; le dossier .state reste en 700.
  chmod 644 "$S"/*

  DB_PASSWORD="$(cat "$S/postgres_password")"
  export DB_PASSWORD
  local vars='${DOMAIN} ${PUBLIC_SUFFIX} ${DEMO_SUBNET} ${DB_PASSWORD} ${ORG_NAME}'
  envsubst "$vars" < "$DIR/templates/mas.yaml.tmpl" > "$C/mas.yaml"
  envsubst "$vars" < "$DIR/templates/homeserver.yaml.tmpl" > "$C/homeserver.yaml"
  envsubst "$vars" < "$DIR/templates/web-config.json.tmpl" > "$C/web-config.json"
  chmod 644 "$C"/*

  # Variables d'interpolation de compose.yaml (contient le mot de passe Postgres : reste dans .state, en 600).
  {
    for v in DOMAIN PUBLIC_SUFFIX ACME_EMAIL HTTP_PORT HTTPS_PORT CADDY_GLOBAL_OPTS ORG_NAME COMMON_GROUP_NAME \
             ANDROID_PACKAGE ANDROID_CERT_SHA256 APP_INSTALL_URL DEMO_SUBNET DB_PASSWORD; do
      printf '%s="%s"\n' "$v" "${!v}"
    done
  } > "$STATE/compose.env"
  chmod 600 "$STATE/compose.env"
  echo "OK : configuration rendue dans $STATE (ignoré par git)"
}

cmd_up() {
  cmd_setup
  dc up -d --build
  echo "Démarré. Site : https://$DOMAIN$PUBLIC_SUFFIX/ — voir « ./demo.sh status »."
}

cmd_status() {
  load_env
  dc ps
  local ins=""
  case "$CADDY_GLOBAL_OPTS" in *local_certs*) ins="-k" ;; esac
  echo "Robot Causette (503 tant que le groupe commun n'est pas créé) :"
  # shellcheck disable=SC2086
  curl -sS $ins --max-time 10 "https://accueil.$DOMAIN$PUBLIC_SUFFIX/v1/bot" || true
  echo
}

# Mot de passe : demandé par mas-cli lui-même (interactif), sans passer par la ligne de commande.
# DEMO_ADMIN_PASSWORD existe pour les scripts et les tests, au prix d'un mot de passe visible dans la liste des processus.
cmd_first_admin() {
  local name="${1:-}"
  [ -n "$name" ] || die "usage : ./demo.sh first-admin <identifiant>"
  printf '%s' "$name" | grep -Eq '^[a-z0-9._-]{1,64}$' || die "identifiant : minuscules, chiffres, . _ - (64 au plus)."
  load_env
  local mas=(mas-cli manage register-user -c /config/config.yaml -c /secrets/mas-secrets.yaml --admin)
  if [ -n "${DEMO_ADMIN_PASSWORD:-}" ]; then
    dc exec -T mas "${mas[@]}" --yes --password "$DEMO_ADMIN_PASSWORD" --display-name "${DEMO_ADMIN_DISPLAY_NAME:-$name}" "$name"
  else
    dc exec mas "${mas[@]}" "$name"
  fi
  echo "Compte administrateur créé : @$name:matrix.$DOMAIN"
  echo "Le robot Causette et le groupe commun « $COMMON_GROUP_NAME » sont créés par le service accueil à son démarrage (voir « ./demo.sh status »)."
}

cmd_promote() {
  local name="${1:-}"
  [ -n "$name" ] || die "usage : ./demo.sh promote <identifiant>"
  load_env
  dc exec -T mas mas-cli manage promote-admin -c /config/config.yaml -c /secrets/mas-secrets.yaml "$name"
}

cmd_backup() {
  load_env
  local out="${1:-$DIR/backups/$(date +%Y%m%d-%H%M%S)}"
  umask 077
  mkdir -p "$out/db"
  for db in synapse mas escrow accueil; do
    dc exec -T postgres pg_dump -U causette -Fc "$db" > "$out/db/$db.dump"
  done
  # Sans les secrets, les bases sont inutilisables (clés de MAS, clé du séquestre) ; avec les secrets ET les
  # bases au même endroit, elles se lisent ensemble : à ranger séparément, voir README.
  tar -C "$STATE" -czf "$out/secrets.tgz" secrets
  dc cp synapse:/data - | gzip > "$out/synapse-data.tgz"
  echo "Sauvegarde dans $out (db/*.dump, secrets.tgz, synapse-data.tgz). Contient des clés : ne pas la versionner ni la laisser en clair hors de la machine."
}

# Les routes d'administration répondent 404 depuis Caddy (et pas celles du service, qui répondraient 401/403).
cmd_check() {
  load_env
  local ins="" fail=0
  case "$CADDY_GLOBAL_OPTS" in *local_certs*) ins="-k" ;; esac
  expect() { # code url [méthode]
    local want="$1" url="$2" method="${3:-GET}" got
    # shellcheck disable=SC2086
    got=$(curl -sS $ins -o /dev/null -w '%{http_code}' --max-time 15 -X "$method" "$url" || echo "000")
    if [ "$got" = "$want" ]; then echo "ok   $got $method $url"; else echo "ECHEC $got (attendu $want) $method $url"; fail=1; fi
  }
  local auth="https://auth.$DOMAIN$PUBLIC_SUFFIX" mx="https://matrix.$DOMAIN$PUBLIC_SUFFIX"
  local sq="https://sequestre.$DOMAIN$PUBLIC_SUFFIX" ac="https://accueil.$DOMAIN$PUBLIC_SUFFIX"
  echo "-- routes d'administration : bloquées par Caddy"
  expect 404 "$auth/api/admin/v1/users"
  expect 404 "$auth/api/admin/v1/users/by-username/x"
  expect 404 "$auth/api/admin/v1/personal-sessions" POST
  expect 404 "$auth/api/admin/v1/spec.json"
  expect 404 "$auth//api/admin/v1/users"
  expect 404 "$auth/API/admin/v1/users"
  expect 404 "$auth/api/doc/"
  expect 404 "$sq/v1/admin/recovery-key/%40x%3Ax"
  expect 404 "$sq/v1/admin/recovery-key/%40x%3Ax" DELETE
  expect 404 "$sq//v1/admin/recovery-key/x" DELETE
  expect 404 "$mx/_synapse/admin/v1/server_version"
  expect 404 "$mx/_synapse/admin/v2/users"
  expect 404 "$mx/_synapse/mas/query_user"
  echo "-- routes publiques : joignables"
  expect 200 "$auth/.well-known/openid-configuration"
  expect 200 "$mx/_matrix/client/versions"
  expect 200 "$mx/.well-known/matrix/client"
  expect 200 "https://$DOMAIN$PUBLIC_SUFFIX/.well-known/assetlinks.json"
  expect 200 "https://chat.$DOMAIN$PUBLIC_SUFFIX/config.json"
  expect 401 "$sq/v1/recovery-key"
  expect 401 "$ac/v1/invitations"
  return $fail
}

cmd_reset() {
  local yes=0 keep_certs=0 a
  for a in "$@"; do
    case "$a" in --yes) yes=1 ;; --keep-certs) keep_certs=1 ;; *) die "option inconnue : $a" ;; esac
  done
  if [ ! -f "$STATE/compose.env" ]; then echo "Rien à effacer (pas de $STATE/compose.env)."; return 0; fi
  if [ "$yes" != 1 ]; then
    echo "Ceci efface TOUTES les données de la démo : comptes, messages, bases, clés du séquestre et secrets."
    printf 'Tapez « oui » pour continuer : '
    read -r answer
    [ "$answer" = "oui" ] || die "annulé."
  fi
  if [ "$keep_certs" = 1 ]; then
    # Garde les certificats de Caddy (Let's Encrypt limite le nombre d'émissions par semaine).
    dc down --remove-orphans
    docker volume rm "${PROJECT}_postgres_data" "${PROJECT}_synapse_data" >/dev/null 2>&1 || true
  else
    dc down --remove-orphans --volumes
  fi
  rm -rf "$STATE"
  echo "Démo effacée. Les images construites restent (docker image prune pour les retirer)."
}

case "${1:-}" in
  setup) cmd_setup ;;
  up) cmd_up ;;
  down) load_env; dc down ;;
  status) cmd_status ;;
  first-admin) shift; cmd_first_admin "$@" ;;
  promote) shift; cmd_promote "$@" ;;
  backup) shift; cmd_backup "$@" ;;
  check) cmd_check ;;
  reset) shift; cmd_reset "$@" ;;
  compose) shift; load_env; dc "$@" ;;
  *) sed -n '2,12p' "${BASH_SOURCE[0]}"; exit 2 ;;
esac
