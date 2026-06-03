# @vessel/vault-mcp

The MCP + HTTP server and CLI for [vault](https://github.com/vesselofone/vault) — a portable identity and context layer for AI agents. Runs as a sidecar next to your agent and exposes a stable, type-classified view of its workspace files over two transports, plus an embedded browser UI.

Built on [`@vessel/vault-index`](https://www.npmjs.com/package/@vessel/vault-index).

## Run it (don't install it into your app)

Vault is a sidecar you *run* and talk to over a wire protocol — your code (in any language) is the client.

**MCP over stdio** (Claude Desktop, Cursor, any MCP client):

```jsonc
{
  "mcpServers": {
    "vault": {
      "command": "npx",
      "args": ["@vessel/vault-mcp", "serve", "--workspace", "/path/to/agent"]
    }
  }
}
```

Read tools: `get_vault_tree`, `browse_vault`, `read_vault_file`, `search_vault`, `refresh_index`, `get_vault_identity` (the agent's self-owned `did:key`). With `--writable` (V2): `write_vault_file`, `add_frontmatter`, `validate_vault_file`.

**HTTP REST + embedded UI** on `:18791`:

```bash
npx @vessel/vault-mcp serve --workspace ~/.openclaw/workspace/default \
  --runtime openclaw --http-port 18791
```

Routes: `GET /vault/tree`, `/vault/browse`, `/vault/file`, `/vault/search`, `POST /vault/refresh`, `GET /health`, `GET /vault/version`, `GET /vault/identity` (public; the agent's `did:key`). With `--writable` (V2): `PUT /vault/file`, `POST /vault/frontmatter`, `GET /vault/audit` (reports `signed`/`signatureValid`/`signerDid` alongside the HMAC `tampered` fields). All `/vault/*` routes except the public health/version/identity ones require `Authorization: Bearer <token>`. Open `http://localhost:18791/` for the UI.

```bash
# the agent's verifiable self-owned identity (no auth needed)
curl -s localhost:18791/vault/identity   # → {"did":"did:key:z6Mk…","publicKeyMultibase":"z6Mk…"}
```

## Configuration

Flags fall back to env vars, then defaults — so a container runs from `-e` alone:

| Flag | Env | Default |
|---|---|---|
| `--workspace` | `VAULT_WORKSPACE` | per runtime |
| `--runtime` | `VAULT_RUNTIME` | `openclaw` |
| `--agent-id` | `VAULT_AGENT_ID` | workspace dir name |
| `--http-port` | `VAULT_HTTP_PORT` | unset → stdio |

HTTP also reads `VAULT_AUTH_TOKEN` (or `OPENCLAW_GATEWAY_TOKEN`; auto-generated and persisted if unset), `VAULT_ALLOWED_ORIGINS`, `VAULT_BIND`, `VAULT_STALE_MS`, `VAULT_STATE_DIR`.

Identity/audit keys are minted and persisted under `$VAULT_STATE_DIR/<agentId>/` on first use. Override them only for advanced/migration cases: `VAULT_AUDIT_KEY` (raw bytes) and `VAULT_IDENTITY_KEY` (a **PKCS8 PEM** Ed25519 private key — note the different format from `VAULT_AUDIT_KEY`).

## Docker

```bash
docker run -d -p 127.0.0.1:18791:18791 \
  -v ~/.openclaw/workspace:/workspace:ro \
  -e VAULT_AUTH_TOKEN=$(openssl rand -hex 32) \
  ghcr.io/vesselofone/vault:latest
```

## License

MIT.
