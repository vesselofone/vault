# Vault

A portable identity and context layer for AI agents.

Vault makes an agent's working files — its memory, skills, schedules, configuration — observable, editable, and portable across runtimes. It runs as a sidecar next to your agent, exposes a stable file-system view through MCP tools and an HTTP REST API, and ships an embedded UI so any user can browse and edit what shapes their agent's behavior.

## Why

Agents have an identity, but today it's illegible to humans, locked inside one runtime's file conventions, and impossible to move. Vault treats the file system as a first-class product surface: the same agent should be observable by the user who owns it, plug into different runtimes over time, and travel with them as they switch tools.

See [docs/vision.md](docs/vision.md) for the full thesis.

## Install

Three shapes — same binary, same data model.

**Docker (recommended for production sidecar)**

```bash
docker run -d \
  -v ~/.openclaw/workspace:/workspace:ro \
  -p 127.0.0.1:18791:18791 \
  -e VAULT_AUTH_TOKEN=$(openssl rand -hex 32) \
  ghcr.io/vesselofone/vault:latest
```

**npm (for local agents, MCP clients, and CI)**

```bash
npx @vessel/vault-mcp serve --workspace ~/.agent --runtime generic
```

**MCP stdio (Claude Desktop, Cursor, any MCP-aware client)**

```json
{
  "mcpServers": {
    "vault": {
      "command": "npx",
      "args": ["@vessel/vault-mcp", "serve", "--workspace", "/path/to/agent"]
    }
  }
}
```

## What you get

- **5 MCP tools**: `get_vault_tree`, `browse_vault`, `read_vault_file`, `search_vault`, `refresh_index`
- **HTTP REST**: `GET /vault/tree`, `/vault/browse`, `/vault/file`, `/vault/search`, `POST /vault/refresh`, `GET /health`
- **BM25 search** over the agent's files with SQLite FTS5
- **Type-aware view**: files are grouped as `memory`, `skill`, `session`, `canvas`, `cron`, `config`, `other`
- **Runtime adapters**: OpenClaw and Hermes ship today; new runtimes plug in through a small interface
- **Embedded UI** (planned, V1.1): the same Docker image serves a static React file browser at `/`

## Documentation

| Doc | What it covers |
|---|---|
| [docs/vision.md](docs/vision.md) | Why vault exists and what success looks like |
| [docs/prd.md](docs/prd.md) | Capability phases V1–V5, scope, non-goals |
| [docs/architecture.md](docs/architecture.md) | Components, contracts, security model, extension points |
| [docs/agent-format.md](docs/agent-format.md) | The `.agent` file format and `agent-schema-v1` spec |
| [docs/deployment.md](docs/deployment.md) | Three deployment shapes (loopback, LAN, public) and three product patterns (Vessel hosted, self-hosted registered, pure self-hosted) |

## Status

Alpha. The HTTP REST surface and MCP tool names are stable for V1. The schema (`agent-schema-v1`) is provisional until a second runtime adapter contributed from outside this repo lands.

Vault is sponsored by [Vessel](https://vesselofone.com), which uses it to render every customer's agent files in Studio. The Vessel monorepo is the canonical first consumer; everything Vessel needs from vault is what an external developer adding vault to their own agent will need.

## License

MIT. See [LICENSE](LICENSE).
