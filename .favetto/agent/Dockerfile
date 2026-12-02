# Image dans laquelle tournent les agents de code lancés par favetto.
# L'agent n'a accès qu'au dépôt monté et à son propre HOME : ni tes clés SSH/GPG,
# ni ton compte Claude, ni le reste de ton disque.
#
# Construction : docker build -t causette-agent .favetto/agent

FROM rust:1.93-slim-trixie AS rust

FROM node:22-trixie-slim

ARG OPENCODE_VERSION=2.4.3
ARG OPENCODE_SHA256=1bf509e8055b00693bf14d1623fd74712a7c6c107565e2acf38044944e7535d7
ARG PNPM_VERSION=12.24.0

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git gh jq ripgrep build-essential pkg-config libssl-dev \
 && rm -rf /var/lib/apt/lists/*

# Rust (stable, même version que la CI et le Dockerfile de l'escrow)
COPY --from=rust /usr/local/rustup /usr/local/rustup
COPY --from=rust /usr/local/cargo /usr/local/cargo
ENV RUSTUP_HOME=/usr/local/rustup \
    PATH=/usr/local/cargo/bin:$PATH
RUN rustup component add rustfmt clippy && chmod -R a+rX /usr/local/rustup /usr/local/cargo

RUN npm install -g pnpm@${PNPM_VERSION} && npm cache clean --force

# opencode, version et empreinte figées (release GitHub officielle)
RUN curl -fsSL -o /tmp/opencode.tar.gz \
      "https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_VERSION}/opencode-linux-x64.tar.gz" \
 && echo "${OPENCODE_SHA256}  /tmp/opencode.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/opencode.tar.gz -C /usr/local/bin opencode \
 && rm /tmp/opencode.tar.gz

COPY gitconfig /etc/gitconfig
COPY opencode.json /etc/opencode/opencode.json

# Le conteneur tourne avec l'UID de l'utilisateur hôte (voir run-agent.sh) ;
# HOME est un dossier monté, pour garder les caches pnpm/cargo entre deux runs.
ENV HOME=/home/agent \
    CARGO_HOME=/home/agent/.cargo \
    PATH=/usr/local/cargo/bin:/home/agent/.cargo/bin:$PATH \
    OPENCODE_CONFIG=/etc/opencode/opencode.json
