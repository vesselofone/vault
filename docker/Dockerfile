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

# Default: start MCP server on stdio
# Override VAULT_WORKSPACE and VAULT_RUNTIME via environment
ENV VAULT_RUNTIME=openclaw
ENV VAULT_WORKSPACE=/workspace
ENV VAULT_AGENT_ID=agent
ENV VAULT_BIND=0.0.0.0

EXPOSE 18791

CMD ["node", "packages/vault-mcp/bin/vault.js", "serve", \
     "--workspace", "/workspace", \
     "--runtime", "openclaw"]
