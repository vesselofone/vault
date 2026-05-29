FROM node:22-slim

WORKDIR /app

# Install build deps for better-sqlite3 native module
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY packages/vault-index/package.json ./packages/vault-index/
COPY packages/vault-mcp/package.json ./packages/vault-mcp/

RUN npm ci --ignore-scripts=false

COPY packages/vault-index/dist ./packages/vault-index/dist
COPY packages/vault-mcp/dist ./packages/vault-mcp/dist
COPY packages/vault-mcp/bin ./packages/vault-mcp/bin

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

CMD ["node", "packages/vault-mcp/bin/vault.js", "serve"]
