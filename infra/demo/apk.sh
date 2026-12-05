#!/usr/bin/env bash
# APK de démo signé (issue #91). Construit l'appli Android en release, la signe avec une clé de démo et
# affiche l'empreinte SHA-256 à placer dans ANDROID_CERT_SHA256 (assetlinks.json du domaine produit, #89).
#
# Usage : ./apk.sh [https://domaine-produit]
#   Sans argument : https://<DOMAIN><:port> de demo.env, ou la variable CAUSETTE_PRODUCT_URL.
#
# La clé de démo est générée au premier lancement avec keytool, HORS du dépôt :
#   $DEMO_KEY_DIR (défaut ~/.config/causette-demo) : demo.keystore, keystore.pass (mot de passe aléatoire, 600).
# Pour un mot de passe de votre choix, créez keystore.pass avant le premier lancement. Ne perdez pas
# cette clé : sans elle, il faut réinstaller l'appli (Android refuse une mise à jour signée autrement).
# L'APK est écrit dans $APK_OUT_DIR (défaut : $DEMO_KEY_DIR/apk), jamais dans le dépôt.
#
# Prérequis : JDK (keytool), Android SDK (ANDROID_HOME, build-tools avec apksigner), Node >= 24 pour le CLI
# Capacitor, pnpm. Voir docs/android.md.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$DIR/../.." && pwd)"
KEY_DIR="${DEMO_KEY_DIR:-$HOME/.config/causette-demo}"
OUT_DIR="${APK_OUT_DIR:-$KEY_DIR/apk}"
KEYSTORE="$KEY_DIR/demo.keystore"
PASS_FILE="$KEY_DIR/keystore.pass"
ALIAS=causette-demo

die() { echo "Erreur : $*" >&2; exit 1; }

case "$KEY_DIR" in "$ROOT"/*) die "DEMO_KEY_DIR ($KEY_DIR) est dans le dépôt : choisissez un dossier extérieur." ;; esac
command -v keytool >/dev/null || die "keytool introuvable (installez un JDK 21)."
: "${ANDROID_HOME:=$HOME/Android/Sdk}"
export ANDROID_HOME
APKSIGNER="$(find "$ANDROID_HOME/build-tools" -name apksigner 2>/dev/null | sort -V | tail -1 || true)"
[ -n "$APKSIGNER" ] || die "apksigner introuvable dans $ANDROID_HOME/build-tools (installez les build-tools Android)."

# Domaine produit : argument, sinon CAUSETTE_PRODUCT_URL, sinon demo.env.
PRODUCT_URL="${1:-${CAUSETTE_PRODUCT_URL:-}}"
if [ -z "$PRODUCT_URL" ]; then
  ENV_FILE="${DEMO_ENV_FILE:-$DIR/demo.env}"
  [ -f "$ENV_FILE" ] || die "indiquez le domaine produit : ./apk.sh https://demo.example.org"
  # shellcheck disable=SC1090
  DOMAIN="$(. "$ENV_FILE"; printf '%s' "${DOMAIN:-}")"
  # shellcheck disable=SC1090
  PORT="$(. "$ENV_FILE"; printf '%s' "${HTTPS_PORT:-443}")"
  [ -n "$DOMAIN" ] || die "DOMAIN absent de $ENV_FILE."
  PRODUCT_URL="https://$DOMAIN"
  [ "$PORT" = 443 ] || PRODUCT_URL="$PRODUCT_URL:$PORT"
fi
# Même validation que web/android/app/build.gradle : https://domaine[:port], sans chemin.
printf '%s' "$PRODUCT_URL" | grep -Eq '^https://[A-Za-z0-9.-]+(:[0-9]+)?/?$' \
  || die "adresse du domaine produit invalide : $PRODUCT_URL (attendu : https://domaine)."
PRODUCT_URL="${PRODUCT_URL%/}"
export CAUSETTE_PRODUCT_URL="$PRODUCT_URL"

# --- Clé de démo (hors dépôt, jamais commitée) ---
umask 077
mkdir -p "$KEY_DIR" "$OUT_DIR"
chmod 700 "$KEY_DIR"
if [ ! -f "$KEYSTORE" ]; then
  [ -f "$PASS_FILE" ] || { openssl rand -hex 24 > "$PASS_FILE"; echo "mot de passe de la clé généré dans $PASS_FILE"; }
  keytool -genkeypair -keystore "$KEYSTORE" -storetype PKCS12 -alias "$ALIAS" \
    -keyalg RSA -keysize 3072 -validity 9125 -dname "CN=Causette demo" \
    -storepass:file "$PASS_FILE" -keypass:file "$PASS_FILE" >/dev/null
  echo "clé de démo générée : $KEYSTORE"
fi
[ -f "$PASS_FILE" ] || die "$PASS_FILE manquant : mettez-y le mot de passe du magasin de clés."

# --- Build release non signé ---
echo "Domaine produit de l'appli : $CAUSETTE_PRODUCT_URL"
cd "$ROOT/web"
pnpm install --frozen-lockfile
# Node >= 24 requis par le CLI Capacitor : /usr/bin/node en premier si le node courant est plus ancien.
if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ] && [ -x /usr/bin/node ]; then PATH="/usr/bin:$PATH"; fi
pnpm cap:sync
cd android
./gradlew assembleRelease
UNSIGNED="$(ls app/build/outputs/apk/release/*-unsigned.apk 2>/dev/null | head -1 || true)"
[ -n "$UNSIGNED" ] || die "APK release non signé introuvable dans web/android/app/build/outputs/apk/release/."

# --- Signature (v2/v3) et vérification ---
OUT="$OUT_DIR/causette-demo.apk"
"$APKSIGNER" sign --ks "$KEYSTORE" --ks-key-alias "$ALIAS" --ks-pass "file:$PASS_FILE" --out "$OUT" "$UNSIGNED"
"$APKSIGNER" verify --verbose "$OUT" | head -4
rm -f "$OUT.idsig"

SHA="$(LC_ALL=C keytool -list -v -keystore "$KEYSTORE" -alias "$ALIAS" -storepass:file "$PASS_FILE" | sed -n 's/^[[:space:]]*SHA256:[[:space:]]*//p' | head -1)"
printf '%s' "$SHA" | grep -Eq '^([0-9A-F]{2}:){31}[0-9A-F]{2}$' || die "empreinte illisible."
echo
echo "APK signé : $OUT"
echo "Empreinte SHA-256 de la clé de signature :"
echo "ANDROID_CERT_SHA256=$SHA"
echo "À mettre dans demo.env, puis : ./demo.sh up   (le site régénère assetlinks.json)."
echo "Installation : adb install -r $OUT"
