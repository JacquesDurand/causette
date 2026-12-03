#!/bin/sh
# Arrête le conteneur si CAUSETTE_CONNECT_SRC est absente, vide ou mal formée :
# sans elle, la Content-Security-Policy générée bloquerait les appels au serveur.
set -eu

if [ -z "${CAUSETTE_CONNECT_SRC:-}" ]; then
    echo "Erreur : la variable CAUSETTE_CONNECT_SRC est absente ou vide." >&2
    echo "Indiquez les adresses (origines) du homeserver, de MAS et du séquestre, séparées par des espaces." >&2
    echo "Exemple : https://matrix.exemple.org https://auth.exemple.org https://sequestre.exemple.org" >&2
    exit 1
fi

if printf '%s\n' "$CAUSETTE_CONNECT_SRC" | grep -q '[^][A-Za-z0-9:/._ -]'; then
    echo "Erreur : CAUSETTE_CONNECT_SRC ne doit contenir que des adresses (lettres, chiffres, : / . _ - [ ]), séparées par des espaces." >&2
    echo "Valeur reçue : $CAUSETTE_CONNECT_SRC" >&2
    exit 1
fi
