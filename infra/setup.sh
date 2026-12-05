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
# Secret partagé entre le service accueil et le séquestre : authentifie la route admin d'effacement
# des clés (départ d'un membre, issue #14). Lu par escrow (ADMIN_SECRET_FILE) et par accueil
# (ESCROW_ADMIN_SECRET_FILE). Idempotent : ne régénère pas un secret existant.
[ -f "$S/escrow_admin_secret" ] || { openssl rand -hex 32 > "$S/escrow_admin_secret"; echo "secret admin du séquestre généré"; }
[ -f "$S/registration_shared_secret" ] || openssl rand -hex 32 > "$S/registration_shared_secret"
# Client OAuth du service accueil (API d'administration de MAS, issue #75).
# Le secret vit dans accueil_client_secret (lu par accueil) et dans le bloc `clients` ajouté à
# mas-secrets.yaml (lu par MAS). Le client_id doit rester celui de policy.data.admin_clients
# dans mas/config.yaml. Idempotent : ne régénère pas un secret existant.
ACCUEIL_CLIENT_ID=01KT7ACC3E1HDEV0000000000A
[ -f "$S/accueil_client_secret" ] || { openssl rand -hex 32 > "$S/accueil_client_secret"; echo "secret du client accueil généré"; }
if ! grep -q '^clients:' "$S/mas-secrets.yaml"; then
  cat >> "$S/mas-secrets.yaml" <<YAML

clients:
  - client_id: $ACCUEIL_CLIENT_ID
    client_auth_method: client_secret_basic
    client_secret: $(cat "$S/accueil_client_secret")
YAML
  echo "client accueil déclaré dans mas-secrets.yaml"
fi
# Synapse tourne en uid 991 dans l'image
chmod 644 "$S"/*
echo "OK"
