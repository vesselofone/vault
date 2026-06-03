FROM node:22-slim

WORKDIR /app

# Install build deps for better-sqlite3 native module
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY packages/vault/package.json ./packages/vault/

RUN npm ci --ignore-scripts=false

COPY packages/vault/dist ./packages/vault/dist
COPY packages/vault/bin ./packages/vault/bin

# The image serves the HTTP transport + embedded UI on :18791 by default.
# Everything is driven by env so `docker run -e VAULT_*` needs no command
# override. Auth: VAULT_AUTH_TOKEN (or OPENCLAW_GATEWAY_TOKEN) — if unset,
# vault generates a token on first run and prints it to the logs.
ENV VAULT_RUNTIME=openclaw
ENV VAULT_WORKSPACE=/workspace
ENV VAULT_AGENT_ID=agent
ENV VAULT_HTTP_PORT=18791
ENV VAULT_BIND=0.0.0.0

EXPOSE 18791

# Stable entrypoint: the vault bin. Consumers pass ARGS ONLY — never an internal
# path — e.g. `docker run … serve --workspace /workspace --http-port 18791`.
# Default args (CMD) start the HTTP server; override them by appending your own.
ENTRYPOINT ["node", "packages/vault/bin/vault.js"]
CMD ["serve"]
