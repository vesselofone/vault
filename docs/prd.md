# Product Requirements

This document describes what vault ships, in phases. Each phase is independently shippable and independently useful. Later phases assume earlier ones but do not re-open their decisions.

## Audiences and value

| Audience | Value vault delivers |
|---|---|
| End user (non-technical) | See, edit, export, and re-import the agent I own. |
| Developer adding vault to an agent | One-command install, secure by default, removable, observable. |
| Runtime author | A drop-in identity layer for my runtime; an adapter interface to plug into. |
| Tool builder | A stable schema and wire protocol to target without per-runtime work. |

## V1 — Read-only observability *(shipping)*

Goal: any user can see the files that shape their agent's behavior, in human terms, without SSH or filesystem literacy.

**Scope**

- MCP server (stdio transport) exposing five tools: `get_vault_tree`, `browse_vault`, `read_vault_file`, `search_vault`, `refresh_index`.
- HTTP REST server on port 18791 with the same surface: `GET /vault/tree`, `/vault/browse`, `/vault/file`, `/vault/search`, `POST /vault/refresh`, `GET /health`.
- Bearer-token auth on every HTTP route. Token sourced from `VAULT_AUTH_TOKEN`, with `OPENCLAW_GATEWAY_TOKEN` as a fall-back alias for the Vessel sidecar.
- CORS configurable via `VAULT_ALLOWED_ORIGINS` (comma-separated; default deny). `OPTIONS` preflight for the `Authorization` header.
- Two runtime adapters: OpenClaw, Hermes.
- BM25 full-text search via SQLite FTS5, with type-grouped tree view (`memory | skill | session | canvas | cron | config | other`).
- Blocklist on path resolution: `.env`, `.env.local`, `.env.production`, `credentials/` cannot be read regardless of caller.
- Docker image at `ghcr.io/vesselofone/vault:vX.Y.Z`. npm publish of `@vessel/vault-index` and `@vessel/vault-mcp` (rename from current `@vessel/mcp-server`).
- Health and version endpoints (`GET /health`, `GET /vault/version`).
- Structured JSON logs to stdout. Graceful SIGTERM shutdown.

**Out of scope for V1**

- Writes of any kind. The workspace mount stays read-only.
- Embedded UI. Studio (in the Vessel monorepo) and direct curl are the only V1 surfaces.
- Schema validation on existing files (V2 problem — see below).

**Done when**

- A Vessel customer opens their vessel detail page and sees the VaultCard render their agent's files.
- A developer self-hosting OpenClaw can run `docker run … ghcr.io/vesselofone/vault:vX.Y.Z` and curl `/vault/tree` with a bearer token.
- An MCP client (Claude Desktop, Cursor) can register vault as a tool source and call all five tools.

## V1.1 — Embedded UI and React package

Goal: a self-hoster gets a usable browser UI without standing up their own React app.

- Static React bundle served by the same Node process at `GET /`. Same-origin, no CORS dance.
- React component published as `@vessel/vault-ui-react`. Single prop API: `<VaultCard endpoint="…" token="…" />`. No Vessel-monorepo dependencies, no hard-coded brand colors.
- The Vessel monorepo's `VaultCard.tsx` is replaced by an import from `@vessel/vault-ui-react`.
- Both surfaces (embedded UI and Vessel Studio) consume the same component. There is one UI codebase, two hosts.

## V2 — Editable identity

Goal: the same user who can see their agent's files can change them, with guardrails.

**Scope**

- New MCP tools: `write_vault_file(path, content)`, `add_frontmatter(path, fields)`, `validate_vault_file(path)`.
- HTTP equivalents: `PUT /vault/file`, `POST /vault/frontmatter`.
- Write blocklist mirrors read blocklist plus `.openclaw/`, `.hermes/`, anywhere the adapter declares immutable.
- Schema-driven validation on write. If a SKILL.md fails frontmatter validation, the write is rejected with a structured error pointing at the invalid field.
- Structured editors in the UI for the highest-traffic file types — start with `memory` (SOUL.md key-value cards) and `skill` (form for name/description/install).
- Audit log entry on every write: `who, when, path, before-hash, after-hash, reason`. Exposed at `GET /vault/audit`.

**Out of scope for V2**

- Conflict resolution if the agent and the user write the same file simultaneously. V2 assumes the runtime serializes its own writes.
- Cross-runtime portability (V3).

## V3 — Portable identity

Goal: a user can export their agent and re-import it later, in the same runtime, with no loss.

**Scope**

- `vault-schema-v1` published as JSON Schema in `docs/schema-v1.md`. See that doc for the formal spec.
- New endpoints: `GET /vault/export` (returns a `.vault` zip), `POST /vault/import` (accepts one).
- Bundle contents: `manifest.json` (schema version, source runtime, timestamp, content list) + the files themselves under their canonical paths.
- Bundle includes: `memory`, `skill`, `config`, `cron`. Bundle excludes: `session` (runtime history, not identity).
- Same-runtime round-trip is lossless: export from OpenClaw, import into a fresh OpenClaw vessel, every file lands at the same path with the same frontmatter.
- UI: Export button on the embedded UI and Studio card. Import is drag-and-drop.

**Out of scope for V3**

- Cross-runtime import. Trying to import an OpenClaw bundle into Hermes returns a structured incompatibility report — no partial writes.

## V4 — Cross-runtime portability and live observability

Goal: import an agent across runtimes through explicit translators, and watch the file system change in real time.

**Scope**

- Translator plugin interface: `RuntimeTranslator(from: RuntimeId, to: RuntimeId)`. Each translator declares which file types it handles and degrades gracefully on the rest.
- First translator: OpenClaw → Hermes (memory: lossless; config: best-effort with a report; skills: declines, surfaces what needs human attention).
- Import UI surfaces translation results: green for clean, yellow for degraded, red for declined, with reasons per file.
- `GET /vault/events` (Server-Sent Events) stream emitting create/modify/delete from the workspace as the agent operates. Lets a UI render live what the agent just touched.
- Audit log (introduced in V2) gains a queryable filter: by file type, by time window, by caller.

## V5 — Hosted multi-agent console and `vault://` URIs

Goal: agents become addressable across hosts; users see all their agents in one place.

This phase mostly lives in the Vessel monorepo, not here. Vault's responsibility is to define the contracts that make it possible.

**Scope (vault repo)**

- Relay client mode in `vault-mcp`: `vault serve --relay` establishes a WebSocket to a configurable relay host.
- `vault://` URI scheme spec for stable cross-host file addressing.

**Scope (Vessel monorepo, out of this repo)**

- `relay.vesselofone.com` WebSocket relay server.
- `connected_vaults` DB model.
- `/vault` hosted console page rendering managed and relay-connected agents in one grid.

## Non-goals (all phases)

- **Multi-user vault.** One vault, one agent, one workspace. Multi-tenancy lives in the host (Vessel does this).
- **Storage layer.** Vault indexes files the agent already has. It does not host, replicate, or migrate them beyond export/import.
- **Encryption at rest.** Vault delegates to the host filesystem.
- **Generic file manager.** If a file isn't an agent identity artifact, vault classifies it as `other` and stops caring.
- **Coordination between agents.** Agent-to-agent contracts (orchestration, handoff, shared memory) belong in a different project.

## Dependency on the runtime

Vault makes agents portable *to the extent that runtimes honor the schema*. For V3+ to deliver, the runtime side has to:

- Read frontmatter when loading files into context.
- Emit frontmatter when writing files.
- Agree on canonical paths (`/memory/SOUL.md` means the same thing everywhere).

OpenClaw and Hermes ship together with vault, so this is mostly an internal coordination problem until a third runtime joins. That coordination is owned by the vault project: schema changes need a runtime impact review.

## Open decisions

These do not block V1 but need to be answered before V3:

- **Bundle format**: `.vault` (custom extension on a zip) vs `.tar.gz` with `vault.json` manifest. Custom extension is friendlier for users; `.tar.gz` is friendlier for tooling.
- **npm scope**: keep `@vessel/*` (matches existing publishes) or migrate to `@vesselofone/*` (matches GitHub org). Pick one and stick.
- **License of contributed adapters**: do third-party adapters need to be MIT to live in this repo, or can they be in their own repos under their own licenses?
