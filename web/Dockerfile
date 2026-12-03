# syntax=docker/dockerfile:1

# --- Étape 1 : build du client web (pnpm + Vite) ---
FROM node:22-alpine AS build
WORKDIR /app

# pnpm à la version épinglée dans package.json (champ « packageManager »)
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

# Dépendances : couche mise en cache tant que le manifeste et le lockfile ne changent pas
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

# Reste du client, puis build : `tsc -b && vite build` → /app/dist
COPY . .
RUN pnpm build

# --- Étape 2 : serveur statique non privilégié ---
# nginx-unprivileged (image maintenue par NGINX) : utilisateur non root (uid 101), écoute sur le port 8080.
FROM nginx/nginx-unprivileged:alpine

COPY --from=build /app/dist /usr/share/nginx/html
# Configuration générée au démarrage à partir du modèle (variables d'environnement).
COPY nginx/default.conf.template /etc/nginx/templates/default.conf.template
# Contrôles exécutés avant la génération : échec si CAUSETTE_CONNECT_SRC est absente ou vide.
COPY nginx/docker-entrypoint.d/ /docker-entrypoint.d/

# Variable obligatoire au déploiement : CAUSETTE_CONNECT_SRC, liste d'origines séparées par
# des espaces (homeserver, MAS, séquestre), insérée dans connect-src de la CSP.
# Ex. : -e CAUSETTE_CONNECT_SRC="https://matrix.exemple.org https://auth.exemple.org https://sequestre.exemple.org"

EXPOSE 8080
