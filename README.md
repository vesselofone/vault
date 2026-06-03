# Vault

A portable identity and context layer for AI agents.

Vault makes an agent's working files — its memory, skills, schedules, configuration — observable, editable, and portable across runtimes. It runs as a sidecar next to your agent, exposes a stable file-system view through MCP tools and an HTTP REST API, and ships an embedded UI so any user can browse and edit what shapes their agent's behavior.

## Why

Agents have an identity, but today it's illegible to humans, locked inside one runtime's file conventions, and impossible to move. Vault treats the file system as a first-class product surface: the same agent should be observable by the user who owns it, plug into different runtimes over time, and travel with them as they switch tools.

See [docs/vision.md](docs/vision.md) for the full thesis.

## Capture → portability → hosted storage

Vault's thesis becomes a product through one arc, in two parts:

- **The open-source sidecar** (this repo, MIT) — **captures** an agent's identity from its live workspace and makes it **portable** as a single open `.agent` file you own. No account, no lock-in. Export to a local folder today; to GitHub and Google Drive in later phases.
- **The Vessel-hosted layer** (storage + UI on `vesselofone.com`) — the optional, paid service: connect any agent, **export** its `.agent` bundle into secure managed storage, and **import** it into a *different* agent on another machine or runtime. One console for every agent you own.

The format stays open and the local download stays free, so you can always walk away with your bundle. The hosted layer is an optional convenience (sync, versioning, cross-agent import), never a gate. Moving between self-hosted and Vessel-hosted is a user option in both directions. See [The Vessel Vault service](docs/vision.md#the-vessel-vault-service).

## How you run it

Vault is a **sidecar you run, not a library you link into your app**. Your code talks to a vault *process* over a wire protocol, so the consumer can be in any language — only vault itself is Node.

- **Run it** — `docker run … ghcr.io/vesselofone/vault` or `npx @vesselofone/vault serve …`. Nothing gets installed into your codebase.
- **Or have an MCP client spawn it** — Claude Desktop / Cursor launch it on demand over stdio.
- **Talk to it from anything** — call the HTTP REST API from Python, Go, curl, a browser, anywhere.
- **`npm install` only if** you're a Node host embedding the raw indexer (`@vesselofone/vault`) — the exception, not the path.

See [docs/architecture.md](docs/architecture.md#distribution-and-consumption-model) for the full model.

## Install

Three shapes — same binary, same data model.

**Docker (recommended for production sidecar)**

```bash
docker run -d \
  -v ~/.openclaw/workspace:/workspace:ro \
  -v vault-state:/data -e VAULT_STATE_DIR=/data \
  -p 127.0.0.1:18791:18791 \
  -e VAULT_AUTH_TOKEN=$(openssl rand -hex 32) \
  ghcr.io/vesselofone/vault:0.3.1
# → open http://localhost:18791  (public image — no docker login)
```

**npm (for local agents, MCP clients, and CI)**

```bash
npx @vesselofone/vault serve --workspace ~/.openclaw/workspace/default --runtime openclaw
```

**MCP stdio (Claude Desktop, Cursor, any MCP-aware client)**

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

## What you get

- **MCP tools**: `get_vault_tree`, `browse_vault`, `read_vault_file`, `search_vault`, `refresh_index`, `get_vault_identity` — plus `write_vault_file`, `add_frontmatter`, `validate_vault_file` when started `--writable` (V2)
- **HTTP REST**: `GET /vault/tree`, `/vault/browse`, `/vault/file`, `/vault/search`, `POST /vault/refresh`, `GET /health`, `GET /vault/identity` — plus `PUT /vault/file`, `POST /vault/frontmatter`, `GET /vault/audit` when writable (V2)
- **Editable identity (V2)**: opt-in writes with a blocklist, path-traversal guard, frontmatter validation, optimistic-concurrency conflict detection, and a tamper-evident audit log — read-only stays the default
- **Self-owned identity + signed audit (V2.x)**: each agent gets a verifiable `did:key` (Ed25519, minted locally, no registry); the audit log is signed by it so a third party can verify the trail with the public key alone — the private key never leaves the host
- **BM25 search** over the agent's files with SQLite FTS5
- **Type-aware view**: files are grouped as `memory`, `skill`, `session`, `canvas`, `cron`, `config`, `other`
- **Runtime adapters**: OpenClaw and Hermes ship today; new runtimes plug in through a small `RuntimeAdapter` interface
- **Embedded UI, included**: the same process serves a full HTML file browser at `GET /` and `/vault/ui` — browse, search, edit, and see the agent's `did:key` + verified-audit badge. No separate install; to embed it elsewhere, iframe `/vault/ui`. (A React `<VaultCard/>` lives in the repo under `packages/vault-ui` but is unpublished/internal.)

## Documentation

| Doc | What it covers |
|---|---|
| [docs/getting-started.md](docs/getting-started.md) | Three user journeys (non-technical user, self-hosting developer, Vessel customer) — what works today vs. what's coming |
| [docs/vision.md](docs/vision.md) | Why vault exists and what success looks like |
| [docs/prd.md](docs/prd.md) | Capability phases V1–V5, scope, non-goals |
| [docs/architecture.md](docs/architecture.md) | Components, contracts, security model, extension points |
| [docs/agent-format.md](docs/agent-format.md) | The `.agent` file format and `agent-schema-v1` spec |
| [docs/integrating.md](docs/integrating.md) | For consumers/builders: the wire contract, integration tiers, identity + zero-trust audit verification, persistence |
| [docs/deployment.md](docs/deployment.md) | Three deployment shapes (loopback, LAN, public) and three product patterns (Vessel hosted, self-hosted registered, pure self-hosted) |

## Status

Alpha. V1 (read-only observability), V2 (editable identity — opt-in writes, validation, conditional writes, audit log, structured editors in both UIs), and V2.x (self-owned `did:key` identity + signed, publicly-verifiable audit log) are implemented and covered by automated tests (unit, end-to-end, and CI). **Manual end-to-end verification — exercising the editors in a real browser and against a live agent — is still pending.** The HTTP REST surface and MCP tool names are stable. The schema (`agent-schema-v1`) is provisional until a second runtime adapter contributed from outside this repo lands.

Vault is sponsored by [Vessel](https://vesselofone.com), which uses it to render every customer's agent files in Studio. The Vessel monorepo is the canonical first consumer; everything Vessel needs from vault is what an external developer adding vault to their own agent will need.

## License

MIT. See [LICENSE](LICENSE).
