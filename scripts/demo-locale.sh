#!/usr/bin/env bash
# Prépare la démo locale guidée (issue #105) : stack de dev, compte admin de démo, téléphone Android.
# Tuto à suivre ensuite : docs/demo-locale.md
set -euo pipefail

REPO=$(cd "$(dirname "$0")/.." && pwd)
INFRA=$REPO/infra
WEB=$REPO/web
DEMO_DIR=$INFRA/.demo                      # ignoré par git
PASSWORD_FILE=$DEMO_DIR/admin-password     # mode 600
PROJECT=${COMPOSE_PROJECT_NAME:-causette}
APP_ID=app.causette.demo
PRODUCT_URL=http://localhost:8082
REVERSE_PORTS=(8008 8080 8081 8082 8083 8084 8090 8091)
BOOTSTRAP_USER=demo-amorce                 # compte jetable qui invite l'admin de démo, puis est retiré

ADMIN_USER=${DEMO_ADMIN:-admin-demo}
DO_RESET=0
ASSUME_YES=0
WITH_BRANDS=0
WITH_PHONE=1
COMMAND=prepare
LINK=

usage() {
  cat <<EOF
Usage : scripts/demo-locale.sh [options]
        scripts/demo-locale.sh lien '<lien d'invitation>'

Prépare la démo locale : démarre la stack de dev, crée le compte admin de démo et, si un téléphone
Android est branché, l'installe et le relie à la stack. Le tuto est dans docs/demo-locale.md.
Relancé sans --reset, il ne casse rien et ne recrée pas l'admin.

Options :
  --reset           remet tout à zéro (comptes, messages, groupes) avant de démarrer ; demande confirmation
  --yes             ne demande pas la confirmation de --reset
  --marques         démarre aussi les clients aux couleurs de Tilia (:8083) et des Tilleuls (:8084)
  --sans-telephone  ne s'occupe pas du téléphone
  --admin NOM       identifiant de l'admin de démo (défaut : admin-demo, ou variable DEMO_ADMIN)
  -h, --help        cette aide

Commande « lien » : ouvre un lien d'invitation dans l'appli Causette du téléphone.

Variables : COMPOSE_PROJECT_NAME (projet Docker Compose, défaut causette),
            ANDROID_SERIAL (téléphone à utiliser s'il y en a plusieurs).
EOF
}

say() { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
die() { printf 'Erreur : %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case $1 in
    --reset) DO_RESET=1 ;;
    --yes | -y) ASSUME_YES=1 ;;
    --marques) WITH_BRANDS=1 ;;
    --sans-telephone) WITH_PHONE=0 ;;
    --admin) shift; [ $# -gt 0 ] || die "--admin demande un identifiant"; ADMIN_USER=$1 ;;
    -h | --help) usage; exit 0 ;;
    lien) COMMAND=lien; shift; [ $# -gt 0 ] || die "lien demande le lien d'invitation entre apostrophes"; LINK=$1 ;;
    *) usage >&2; die "option inconnue : $1" ;;
  esac
  shift
done

[[ $ADMIN_USER =~ ^[a-z0-9][a-z0-9._-]{1,30}$ ]] || die "identifiant admin invalide (lettres minuscules sans accent, chiffres, points, tirets)"
[[ $PROJECT =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "nom de projet Compose invalide : $PROJECT"

dc() { (cd "$INFRA" && docker compose -p "$PROJECT" "$@"); }
masctl() { # masctl <sous-commande> [arguments] : mas-cli manage dans le conteneur MAS
  local sub=$1; shift
  dc exec -T mas mas-cli manage "$sub" -c /config/config.yaml -c /secrets/mas-secrets.yaml "$@"
}

# Appel d'API sans jamais mettre le jeton ni le corps dans les arguments (visibles par `ps`) :
# curl lit sa configuration sur l'entrée standard. Résultat dans API_STATUS et API_BODY.
api() { # api METHODE URL [JETON] [CORPS-JSON]
  local method=$1 url=$2 token=${3:-} body=${4:-} out
  out=$({
    [ -z "$token" ] || printf 'header = "Authorization: Bearer %s"\n' "$token"
    if [ -n "$body" ]; then
      printf 'header = "Content-Type: application/json"\n'
      printf 'data = "%s"\n' "$(printf '%s' "$body" | sed 's/\\/\\\\/g; s/"/\\"/g')"
    fi
  } | curl -sS -K - -X "$method" -w '\n%{http_code}' --max-time 30 "$url" 2>&1) || true
  API_STATUS=${out##*$'\n'}
  API_BODY=${out%$'\n'*}
  [[ $API_STATUS =~ ^[0-9]{3}$ ]] || { API_BODY=$out; API_STATUS=000; }
}

json_field() { sed -n "s/.*\"$1\" *: *\"\\([^\"]*\\)\".*/\\1/p" | head -n 1; }

find_adb() {
  if command -v adb >/dev/null 2>&1; then ADB_BIN=$(command -v adb)
  elif [ -x "${ANDROID_HOME:-$HOME/Android/Sdk}/platform-tools/adb" ]; then ADB_BIN=${ANDROID_HOME:-$HOME/Android/Sdk}/platform-tools/adb
  else return 1
  fi
}

# Choisit le téléphone (ANDROID_SERIAL, sinon l'unique appareil, sinon demande). Remplit SERIAL.
pick_phone() {
  find_adb || { say "adb est introuvable (outils Android absents) : téléphone ignoré."; return 1; }
  local lines serials=() unauthorized=0 line serial state
  lines=$("$ADB_BIN" devices | tail -n +2 | tr -d '\r')
  while read -r serial state; do
    [ -n "$serial" ] || continue
    if [ "$state" = device ]; then serials+=("$serial"); elif [ "$state" = unauthorized ]; then unauthorized=1; fi
  done <<<"$lines"
  if [ -n "${ANDROID_SERIAL:-}" ]; then
    local s found=0
    for s in "${serials[@]}"; do [ "$s" = "$ANDROID_SERIAL" ] && found=1; done
    [ "$found" = 1 ] || { say "ANDROID_SERIAL=$ANDROID_SERIAL n'est pas branché : téléphone ignoré."; return 1; }
    SERIAL=$ANDROID_SERIAL
  elif [ ${#serials[@]} -eq 0 ]; then
    say "Aucun téléphone détecté : on continue sans (voir « Si ça coince » dans docs/demo-locale.md)."
    [ "$unauthorized" = 0 ] || say "Un appareil est branché mais n'a pas autorisé ce PC : acceptez la fenêtre « Autoriser le débogage USB » sur le téléphone."
    return 1
  elif [ ${#serials[@]} -eq 1 ]; then
    SERIAL=${serials[0]}
  else
    [ -t 0 ] || { say "Plusieurs téléphones détectés : indiquez lequel avec ANDROID_SERIAL=<numéro> (adb devices). Téléphone ignoré."; return 1; }
    say "Plusieurs téléphones détectés :"
    local i=1
    for s in "${serials[@]}"; do say "  $i) $s"; i=$((i + 1)); done
    local choice
    read -r -p "Lequel utiliser ? (numéro) " choice
    [[ $choice =~ ^[0-9]+$ ]] && [ "$choice" -ge 1 ] && [ "$choice" -le ${#serials[@]} ] || { say "Choix invalide : téléphone ignoré."; return 1; }
    SERIAL=${serials[$((choice - 1))]}
  fi
  return 0
}

adb_cmd() { "$ADB_BIN" -s "$SERIAL" "$@"; }

reverse_ports() {
  local p
  for p in "${REVERSE_PORTS[@]}"; do adb_cmd reverse "tcp:$p" "tcp:$p" >/dev/null; done
}

# ---------------------------------------------------------------------------------------------
# Commande « lien » : ouvre un lien d'invitation dans l'appli du téléphone
# ---------------------------------------------------------------------------------------------
if [ "$COMMAND" = lien ]; then
  [[ $LINK =~ ^http://localhost:8082/rejoindre/[A-Za-z0-9.-]+(:[0-9]+)?#t=[A-Za-z0-9_%.~-]+$ ]] \
    || die "ce n'est pas un lien d'invitation de la démo locale (http://localhost:8082/rejoindre/…#t=…). Copiez-le en entier, entre apostrophes."
  pick_phone || die "pas de téléphone utilisable"
  reverse_ports
  adb_cmd shell "am start -n $APP_ID/.MainActivity -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d '$LINK'" >/dev/null \
    || die "l'appli Causette n'est pas installée sur le téléphone (relancez scripts/demo-locale.sh)"
  say "Lien ouvert sur le téléphone ($SERIAL) : l'écran « Rejoindre » doit s'afficher."
  exit 0
fi

command -v docker >/dev/null || die "docker est introuvable"
command -v curl >/dev/null || die "curl est introuvable"
docker compose version >/dev/null 2>&1 || die "« docker compose » est introuvable"

# ---------------------------------------------------------------------------------------------
# Remise à zéro (explicite et confirmée)
# ---------------------------------------------------------------------------------------------
if [ "$DO_RESET" = 1 ]; then
  step "Remise à zéro"
  say "Cela efface TOUTES les données locales de la stack « $PROJECT » : comptes, groupes, messages, clés."
  say "Dossier concerné : $INFRA/data"
  if [ "$ASSUME_YES" != 1 ]; then
    [ -t 0 ] || die "confirmation impossible sans terminal : ajoutez --yes pour confirmer."
    read -r -p "Tout effacer ? Tapez « oui » pour confirmer : " answer
    [ "$answer" = oui ] || { say "Abandon, rien n'a été effacé."; exit 1; }
  fi
  dc --profile brands down -v --remove-orphans
  mkdir -p "$INFRA/data"
  # Les données sont dans des dossiers montés, qui appartiennent à d'autres utilisateurs du système :
  # on les efface depuis un conteneur (image de Synapse, déjà utilisée par la stack).
  docker run --rm -v "$INFRA/data:/data" --entrypoint sh ghcr.io/element-hq/synapse:latest \
    -c 'rm -rf /data/postgres /data/synapse'
  rm -f "$PASSWORD_FILE"
  say "Données effacées."
fi

# ---------------------------------------------------------------------------------------------
# Démarrage de la stack
# ---------------------------------------------------------------------------------------------
step "Démarrage de la stack ($PROJECT)"
"$INFRA/setup.sh" >/dev/null
if [ ! -f "$INFRA/data/synapse/localhost.signing.key" ]; then
  say "Première fois : création de la clé de signature de Synapse."
  mkdir -p "$INFRA/data/synapse"
  docker run --rm -v "$INFRA/synapse:/config:ro" -v "$INFRA/data/synapse:/data" -v "$INFRA/.secrets:/secrets:ro" \
    --entrypoint sh ghcr.io/element-hq/synapse:latest \
    -c "chown 991:991 /data && python -m synapse.app.homeserver --generate-keys -c /config/homeserver.yaml && chown -R 991:991 /data" >/dev/null
fi
up_args=(up -d --build --quiet-build --wait)
profile_args=()
if [ "$WITH_BRANDS" = 1 ]; then profile_args=(--profile brands); fi
# Au tout premier démarrage, Synapse peut tomber avant que la base soit prête ; Docker le relance seul,
# on réessaie donc jusqu'à trois fois avant de renoncer.
started=0
for attempt in 1 2 3; do
  if dc "${profile_args[@]}" "${up_args[@]}"; then started=1; break; fi
  [ "$attempt" = 3 ] || { say "Un service n'était pas prêt : nouvel essai dans 10 secondes."; sleep 10; }
done
if [ "$started" != 1 ]; then
  die "la stack n'a pas démarré. Un autre projet Docker occupe peut-être les mêmes ports (docker ps) : arrêtez-le, puis relancez."
fi

wait_http() { # wait_http NOM URL [secondes]
  local name=$1 url=$2 tries=${3:-90} i
  for ((i = 0; i < tries; i++)); do
    if curl -fsS -o /dev/null --max-time 3 "$url" 2>/dev/null; then return 0; fi
    sleep 1
  done
  die "$name ne répond pas ($url)"
}
wait_http "Synapse" http://localhost:8008/health
wait_http "MAS" http://localhost:8080/
wait_http "Le service d'invitations" http://localhost:8091/health
wait_http "Le client web" http://localhost:8081/
say "Services prêts."

step "Robot et groupe commun"
wait_http "Le robot Causette" http://localhost:8091/v1/bot 120
room=""
for _ in $(seq 1 60); do
  room=$(dc exec -T postgres psql -U causette -d accueil -tAc 'SELECT room_id FROM groupe_commun' 2>/dev/null | tr -d '[:space:]' || true)
  [[ $room == !* ]] && break
  sleep 1
done
[[ $room == !* ]] || die "le groupe commun n'a pas été créé (docker compose -p $PROJECT logs accueil)"
say "Le robot est en place et le groupe commun existe."

# ---------------------------------------------------------------------------------------------
# Compte admin de démo
# ---------------------------------------------------------------------------------------------
step "Compte admin « $ADMIN_USER »"
NEW_PASSWORD=""
mkdir -p "$DEMO_DIR"
chmod 700 "$DEMO_DIR"

admin_exists() { masctl list-admin-users 2>&1 | grep -qE "username=$ADMIN_USER( |$)"; }

compat_token() { # compat_token UTILISATEUR : jeton d'accès jetable (sans mot de passe)
  masctl issue-compatibility-token "$1" 2>&1 | grep -o 'mct_[A-Za-z0-9_]*' | head -n 1 || true
}

new_password() { openssl rand -base64 48 | tr -dc 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789' | cut -c1-16; }

store_password() { # store_password MOT_DE_PASSE
  (umask 077; printf '%s\n' "$1" >"$PASSWORD_FILE")
  chmod 600 "$PASSWORD_FILE"
  NEW_PASSWORD=$1
}

if admin_exists; then
  say "Le compte existe déjà : rien à faire."
  [ -f "$PASSWORD_FILE" ] || say "Attention : le fichier du mot de passe ($PASSWORD_FILE) est absent. Relancez avec --reset pour repartir de zéro."
else
  password=$(new_password)
  [ "${#password}" -ge 12 ] || die "génération du mot de passe impossible (openssl ?)"
  # Le compte est créé par une invitation, comme un vrai membre : le robot l'invite ainsi dans le groupe
  # commun. Un compte créé directement avec mas-cli n'y serait pas. Un compte jetable, admin, invite donc
  # l'admin de démo ; il est retiré ensuite. Le mot de passe voyage par l'entrée standard de curl.
  masctl register-user --yes "$BOOTSTRAP_USER" >/dev/null 2>&1 || true
  masctl promote-admin "$BOOTSTRAP_USER" >/dev/null 2>&1 || true
  boot_token=$(compat_token "$BOOTSTRAP_USER")
  [ -n "$boot_token" ] || die "impossible d'obtenir l'accès du compte d'amorçage (docker compose -p $PROJECT logs mas)"
  api POST http://localhost:8091/v1/invitations "$boot_token"
  [ "$API_STATUS" = 201 ] || die "création de l'invitation d'amorçage refusée (HTTP $API_STATUS)"
  invitation=$(printf '%s' "$API_BODY" | json_field token)
  [ -n "$invitation" ] || die "réponse inattendue du service d'invitations"
  api POST http://localhost:8091/v1/invitations/redeem "" \
    "{\"token\":\"$invitation\",\"username\":\"$ADMIN_USER\",\"password\":\"$password\"}"
  case $API_STATUS in
    201) ;;
    409)
      # Le compte existe sans être admin (exécution interrompue) : on lui redonne un mot de passe.
      # Limite : mas-cli ne lit le mot de passe que dans ses arguments, visible un instant par `ps`.
      say "Le compte existe déjà sans être admin : on le reprend."
      DEMO_PW=$password dc exec -T -e DEMO_PW mas sh -c \
        'mas-cli manage set-password -c /config/config.yaml -c /secrets/mas-secrets.yaml "$0" "$DEMO_PW"' "$ADMIN_USER" >/dev/null ;;
    *) die "création du compte refusée (HTTP $API_STATUS : $(printf '%s' "$API_BODY" | json_field error))" ;;
  esac
  masctl promote-admin "$ADMIN_USER" >/dev/null 2>&1
  store_password "$password"

  admin_token=$(compat_token "$ADMIN_USER")
  if [ -n "$admin_token" ]; then
    api PUT "http://localhost:8008/_matrix/client/v3/profile/@$ADMIN_USER:localhost/displayname" "$admin_token" \
      '{"displayname":"Admin de démo"}'
    api DELETE "http://localhost:8091/v1/members/$BOOTSTRAP_USER" "$admin_token"
    [[ $API_STATUS =~ ^(204|404)$ ]] || say "Le compte d'amorçage « $BOOTSTRAP_USER » n'a pas pu être retiré (HTTP $API_STATUS) : sans gravité."
  fi
  say "Compte créé et promu admin ; il est invité dans le groupe commun."
fi

# ---------------------------------------------------------------------------------------------
# Téléphone Android
# ---------------------------------------------------------------------------------------------
PHONE_STATE="non utilisé (--sans-telephone)"
if [ "$WITH_PHONE" = 1 ]; then
  step "Téléphone Android"
  SERIAL=""
  if pick_phone; then
    say "Téléphone : $SERIAL"
    reverse_ports
    say "Ports reliés à la stack (adb reverse)."
    PHONE_STATE="$SERIAL : relié, appli à installer"
    apk=$WEB/android/app/build/outputs/apk/debug/app-debug.apk
    build_ok=1
    say "Construction de l'appli (quelques minutes la première fois)…"
    (
      cd "$WEB"
      export JAVA_HOME=${JAVA_HOME:-/usr/lib/jvm/java-21-openjdk}
      export ANDROID_HOME=${ANDROID_HOME:-$HOME/Android/Sdk}
      # Le CLI Capacitor demande Node 24 ou plus
      if ! node -e 'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)' 2>/dev/null \
        && /usr/bin/node -e 'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)' 2>/dev/null; then
        export PATH=/usr/bin:$PATH
      fi
      [ -d node_modules ] || pnpm install --frozen-lockfile
      CAUSETTE_PRODUCT_URL=$PRODUCT_URL pnpm android:build
    ) >"$DEMO_DIR/build-android.log" 2>&1 || build_ok=0
    if [ "$build_ok" = 0 ] || [ ! -f "$apk" ]; then
      say "La construction de l'appli a échoué (détails : $DEMO_DIR/build-android.log)."
      PHONE_STATE="$SERIAL : relié, mais appli non installée"
    elif adb_cmd install -r "$apk" >/dev/null; then
      # Base neuve (remise à zéro ou premier admin créé) : l'appli ne doit garder aucune ancienne session
      # ni ancien enregistrement auprès de MAS, sinon la connexion échoue (« could not find client »).
      if [ "$DO_RESET" = 1 ] || [ -n "$NEW_PASSWORD" ]; then adb_cmd shell pm clear "$APP_ID" >/dev/null; fi
      say "Appli Causette installée sur le téléphone."
      PHONE_STATE="$SERIAL : appli installée, ports reliés"
    else
      say "L'installation a échoué (téléphone verrouillé, ou ancienne version signée autrement : désinstallez « Causette » du téléphone puis relancez)."
      PHONE_STATE="$SERIAL : relié, mais installation échouée"
    fi
  else
    PHONE_STATE="aucun téléphone"
  fi
fi

# ---------------------------------------------------------------------------------------------
# Récapitulatif
# ---------------------------------------------------------------------------------------------
step "Prêt !"
cat <<EOF
Adresses à ouvrir sur le PC :
  Client web ........ http://localhost:8081
EOF
if [ "$WITH_BRANDS" = 1 ]; then
  cat <<EOF
  Aux couleurs de Tilia ......... http://localhost:8083
  Aux couleurs des Tilleuls ..... http://localhost:8084
EOF
fi
say ""
say "Admin de démo :"
say "  Identifiant ....... $ADMIN_USER"
if [ -n "$NEW_PASSWORD" ]; then
  say "  Mot de passe ...... $NEW_PASSWORD"
  say "  (affiché une seule fois ; gardé dans $PASSWORD_FILE, lisible par vous seul)"
else
  say "  Mot de passe ...... déjà créé ; il est dans $PASSWORD_FILE"
fi
say ""
say "Téléphone : $PHONE_STATE"
say ""
say "Pour la suite : ouvrez docs/demo-locale.md, partie 2 (Admin). Première étape :"
say "ouvrez http://localhost:8081 sur le PC et cliquez sur « Se connecter »."
