#!/bin/sh
# Génère, au démarrage, les fichiers qui dépendent du déploiement :
#  - /.well-known/assetlinks.json (liens d'appli Android) à partir du modèle ;
#  - /site-config.js (lien « Installer l'appli », facultatif).
# Variables : ANDROID_PACKAGE, ANDROID_CERT_SHA256 (obligatoires), APP_INSTALL_URL (facultative).
set -eu

OUT=/tmp/site-generated
mkdir -p "$OUT"

if [ -z "${ANDROID_PACKAGE:-}" ] || [ -z "${ANDROID_CERT_SHA256:-}" ]; then
    echo "Erreur : ANDROID_PACKAGE et ANDROID_CERT_SHA256 sont obligatoires (paquet de l'appli et empreinte SHA-256 de sa clé de signature)." >&2
    exit 1
fi
# Paquet Android : segments séparés par des points, chacun commençant par une lettre.
if ! printf '%s\n' "$ANDROID_PACKAGE" | grep -Eq '^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$'; then
    echo "Erreur : ANDROID_PACKAGE mal formé (attendu : par ex. app.causette.demo)." >&2
    exit 1
fi
# Empreinte : 32 octets en hexadécimal majuscule, séparés par des deux-points.
if ! printf '%s\n' "$ANDROID_CERT_SHA256" | grep -Eq '^([0-9A-F]{2}:){31}[0-9A-F]{2}$'; then
    echo "Erreur : ANDROID_CERT_SHA256 mal formée (attendu : 32 octets hexadécimaux majuscules séparés par « : »)." >&2
    exit 1
fi

envsubst '${ANDROID_PACKAGE} ${ANDROID_CERT_SHA256}' \
    < /etc/site/templates/assetlinks.json.template > "$OUT/assetlinks.json"

install_url="${APP_INSTALL_URL:-}"
if [ -n "$install_url" ]; then
    # Adresse http(s) sans guillemet, espace ni caractère qui sortirait de la chaîne JavaScript.
    if ! printf '%s\n' "$install_url" | grep -Eq '^https?://[A-Za-z0-9._~:/?&=%+#@!$,;-]+$'; then
        echo "Erreur : APP_INSTALL_URL doit être une adresse http(s) simple." >&2
        exit 1
    fi
    printf 'window.CAUSETTE_SITE = { installUrl: "%s" };\n' "$install_url" > "$OUT/site-config.js"
else
    printf 'window.CAUSETTE_SITE = {};\n' > "$OUT/site-config.js"
fi
