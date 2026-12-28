# Vault

A portable identity, memory, skills, and tamper-evident audit sidecar for any AI agent.

Run Vault next to your agent workspace to browse, search, and edit its working files over MCP stdio, HTTP REST, or an embedded browser UI. Every agent gets a local `did:key` identity (Ed25519) that signs its audit trail so any third party can verify writes with the public key alone. Read-only is the default; writes are opt-in via `--writable`.

Independent, MIT-licensed, no account required.

## Why

Agents accumulate identity, preferences, and knowledge across markdown files, skills, schedules, and config — but today that state is locked inside a single vendor or runtime and fragments every time you switch tools.

Vault exists to do **two jobs** cleanly:

1. **Ownership:** Your memories, identity, and skills stay in plain Markdown and Git on disk that you own — never trapped inside a hosted AI app. Models and harnesses come and go; your memory stays yours.
2. **Interoperability across agent types:** Coding agents, personal assistants, Claude/Codex/Gemini/OpenClaw/Hermes, and external bots all read and write through one contract (MCP stdio + HTTP REST + Markdown + Ed25519 signed audit logs).

You can stack **multiple scoped memory layers** by running separate Vault instances for each trust boundary — for example, a writable private Vault for personal/internal agent loops alongside a read-only allowlisted `public-export/` Vault for public-facing sites or Q&A bots, or a dedicated company/project Vault. Every agent mounts only the layers it is allowed to read or write.

See [docs/vision.md](docs/vision.md) for the full thesis.

## How you run it

Vault is a **sidecar process**, not a library you have to link into your app. Your agent or client talks to Vault over MCP stdio or HTTP REST, so consumers can be written in any language.

- **Docker**: `docker run ... ghcr.io/vesselofone/vault:0.3.1`
- **npm / npx**: `npx @vesselofone/vault serve ...`
- **MCP stdio**: let Claude Desktop, Cursor, or another MCP client spawn it on demand.
- **From source**: build and run directly from this repository.
- **Library (optional)**: import `@vesselofone/vault` if you are a Node host embedding the indexer, or `@vesselofone/vault/verify` for pure-crypto audit verification with no native build.

See [docs/architecture.md](docs/architecture.md#distribution-and-consumption-model) for details.

## Quickstart

Same binary and data model across every transport.

**Docker (sidecar with HTTP REST + embedded UI)**

```bash
docker run -d \
  -v ~/.openclaw/workspace:/workspace:ro \
  -v vault-state:/data \
  -p 127.0.0.1:18791:18791 \
  -e VAULT_STATE_DIR=/data \
  -e VAULT_AUTH_TOKEN=$(openssl rand -hex 32) \
  ghcr.io/vesselofone/vault:0.3.1
```

Mount `VAULT_STATE_DIR` so the agent's generated `did:key` identity and audit chain persist across restarts. To enable writes, add `-e VAULT_WRITABLE=true` and mount the workspace `:rw`.

**npx (local HTTP + UI, or MCP stdio)**

```bash
# HTTP REST + embedded UI on http://127.0.0.1:18791
npx @vesselofone/vault serve --workspace ~/.openclaw/workspace/default --runtime openclaw --http-port 18791

# Generate an explicit bearer token for VAULT_AUTH_TOKEN
npx @vesselofone/vault gen-token
```

**Run from source**

```bash
npm ci && npm run build
node packages/vault/bin/vault.js serve --workspace /path/to/agent --http-port 18791
```

**MCP stdio (Claude Desktop, Cursor, any MCP client)**

```json
{
  "mcpServers": {
    "vault": {
      "command": "npx",
      "args": ["@vesselofone/vault", "serve", "--workspace", "/path/to/agent"]
    }
  }
}
```

## CLI reference

Matches `vault --help` (v0.3.1):

- `serve --workspace <path> [--runtime openclaw|hermes] [--agent-id <id>] [--http-port <port>] [--no-ui] [--writable]`
- `gen-token` (prints a random 32-byte hex token)
- `tree --workspace <path> [--runtime openclaw|hermes] [--depth N]`
- `search --workspace <path> <query> [--runtime openclaw|hermes]`
- `read --workspace <path> <file-path> [--runtime openclaw|hermes]`
- `--version`, `-v`

Environment fallbacks for `serve`: `VAULT_WORKSPACE`, `VAULT_RUNTIME` (`openclaw` or `hermes`), `VAULT_AGENT_ID`, `VAULT_HTTP_PORT`, `VAULT_WRITABLE`, `VAULT_AUTH_TOKEN` (falls back to `OPENCLAW_GATEWAY_TOKEN`, or generates and persists one on first run), `VAULT_ALLOWED_ORIGINS`, `VAULT_BIND` (default `127.0.0.1`; `0.0.0.0` in Docker), `VAULT_STATE_DIR` (default `~/.vault`), and `VAULT_STALE_MS`.

## What you get

- **MCP tools**: `get_vault_tree`, `browse_vault`, `read_vault_file`, `search_vault`, `refresh_index`, `get_vault_identity`, `validate_vault_file`, plus `write_vault_file` and `add_frontmatter` when started with `--writable`
- **HTTP REST**: `GET /vault/tree`, `/vault/browse`, `/vault/file`, `/vault/search`, `/vault/audit`, `POST /vault/refresh`, plus `PUT /vault/file` and `POST /vault/frontmatter` when writable; public endpoints `GET /health`, `/vault/health`, `/vault/version`, and `/vault/identity`
- **Safe opt-in writes**: read-only by default; writable mode enforces a secret/control-dir blocklist (`.env*`, `credentials`, `.openclaw`, `.hermes`), path-traversal checks, frontmatter validation, and optimistic concurrency via `baseHash` (`409` on conflict)
- **Self-owned identity and signed audit**: each agent mints a local Ed25519 `did:key` stored under `VAULT_STATE_DIR/<agentId>/identity.key`. Every write appends an HMAC-chained, Ed25519-signed entry to `audit.log`; verify independently with `@vesselofone/vault/verify` using only the public `did:key`
- **BM25 search**: SQLite FTS5 indexing across workspace text files, with safe fallback for hyphenated and special-character queries
- **Type-aware classification**: groups files into `memory`, `skill`, `session`, `canvas`, `cron`, `config`, and `other` with adapters for OpenClaw and Hermes
- **Embedded UI**: served at `GET /` and `GET /vault/ui` with zero extra install (pass `--no-ui` to disable). Browse files, search, inspect the `did:key` and audit badge, and edit when `--writable` is enabled

## Documentation

| Doc | What it covers |
|---|---|
| [docs/getting-started.md](docs/getting-started.md) | User journeys and setup paths |
| [docs/vision.md](docs/vision.md) | Why Vault exists and the portability thesis |
| [docs/prd.md](docs/prd.md) | Capability phases V1-V5, scope, non-goals |
| [docs/architecture.md](docs/architecture.md) | Components, contracts, security model, extension points |
| [docs/agent-format.md](docs/agent-format.md) | The `.agent` file format and `agent-schema-v1` spec |
| [docs/integrating.md](docs/integrating.md) | Wire contract, integration tiers, zero-trust audit verification |
| [docs/deployment.md](docs/deployment.md) | Deployment shapes (loopback, LAN, public) |

## Optional background: Vessel

Vault originated alongside [Vessel](https://vesselofone.com) as a local sidecar for inspecting and exporting agent workspaces. The optional Vessel-hosted storage layer referenced in earlier design docs is paused; Vault stands completely on its own as an open-source, self-hosted MIT tool with no hosted account or backend required.

## Status

Alpha (`0.3.1`). Core read/write flows, `did:key` identity, HMAC-chained signed audit logs, and zero-trust verification via `@vesselofone/vault/verify` are implemented.

**Verified locally (source build, v0.3.1):**
- Build (`tsc -b`) and automated Vitest suite (unit and HTTP server tests, including FTS5 special-character query fallback)
- Live HTTP server (`--writable`) over a test workspace: health/version/identity, auth enforcement, tree, BM25 search, `.env` exclusion/blocking, raw path-traversal rejection, conditional `PUT /vault/file` persistence, `409` stale-hash conflict, and independent `@vesselofone/vault/verify` verification of signed audit entries
- Embedded UI in headless Chromium (`1440x900` desktop, `390x844` and `320x568` mobile): token fragment login, collapsible mobile sidebar drawer, `did:key` + verified audit badge, zero horizontal overflow, editing/saving files with disk persistence and signed audit trail increment, and zero console or page errors

**Known gaps / not yet verified in this pass:**
- Live end-to-end runs against external OpenClaw/Hermes agent processes and pulling the published Docker image tag are not yet verified here
- `agent-schema-v1` remains provisional until an external runtime adapter lands

## License

MIT. See [LICENSE](LICENSE).
