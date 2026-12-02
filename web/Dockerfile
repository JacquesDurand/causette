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
# nginx-unprivileged : utilisateur non root (uid 101), écoute sur le port 8080.
FROM nginxinc/nginx-unprivileged:alpine

COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080
