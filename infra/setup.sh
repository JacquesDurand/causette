#!/usr/bin/env bash
# Génère les secrets locaux (une seule fois). Idempotent.
set -euo pipefail
cd "$(dirname "$0")"
S=.secrets
mkdir -p "$S" data/synapse
MAS_IMAGE=ghcr.io/element-hq/matrix-authentication-service:latest

if [ ! -f "$S/mas-secrets.yaml" ]; then
  docker run --rm "$MAS_IMAGE" config generate 2>/dev/null \
    | sed -n '/^secrets:/,/^passwords:/p' | sed '$d' > "$S/mas-secrets.yaml"
  echo "mas-secrets.yaml généré"
fi
[ -f "$S/synapse_mas_secret" ] || { openssl rand -hex 32 > "$S/synapse_mas_secret"; echo "secret partagé Synapse<->MAS généré"; }
[ -f "$S/escrow_key" ] || { openssl rand -base64 32 > "$S/escrow_key"; echo "clé du séquestre générée"; }
[ -f "$S/registration_shared_secret" ] || openssl rand -hex 32 > "$S/registration_shared_secret"
# Synapse tourne en uid 991 dans l'image
chmod 644 "$S"/*
echo "OK"
