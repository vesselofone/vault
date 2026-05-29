# Architecture

This document describes how vault is built today and the contracts that make it extensible.

## Component overview

```
┌────────────────────────────────────────────────────────────────────┐
│                          Host machine                              │
│                                                                    │
│  ┌────────────────┐    ┌──────────────────────────────────────┐   │
│  │ Agent runtime  │    │ vault-mcp (sidecar)                  │   │
│  │ (OpenClaw,     │    │                                      │   │
│  │  Hermes, …)    │    │  ┌──────────────────────────────┐    │   │
│  │                │    │  │ Adapter (per runtime)        │    │   │
│  │  writes/reads  │    │  │   listFiles(): AdapterFile[] │    │   │
│  │  workspace     │◀───┼──┤   workspaceRoot              │    │   │
│  │                │    │  └──────────────────────────────┘    │   │
│  └────────────────┘    │                ▼                     │   │
│         │              │  ┌──────────────────────────────┐    │   │
│         │              │  │ vault-index                  │    │   │
│         │              │  │   - frontmatter parser       │    │   │
│         ▼              │  │   - type classifier          │    │   │
│  ┌──────────────┐      │  │   - SQLite FTS5 (BM25)       │    │   │
│  │  workspace/  │◀─────┼──┤   - 5-min stale window       │    │   │
│  │   (read-only │      │  └──────────────────────────────┘    │   │
│  │    mount)    │      │                ▼                     │   │
│  └──────────────┘      │  ┌────────────┐  ┌────────────────┐  │   │
│                        │  │ MCP server │  │ HTTP server    │  │   │
│                        │  │ (stdio)    │  │ (:18791)       │  │   │
│                        │  │ 5 tools    │  │ /vault/* + UI  │  │   │
│                        │  └────────────┘  └────────────────┘  │   │
│                        └──────────────────────────────────────┘   │
└────────────────────────────────────────────────────────────────────┘
```

Two npm packages, one binary:

- `@vessel/vault-index` — pure-Node library. Adapters, frontmatter parser, FTS5 wrapper, type classifier. Zero network, zero MCP, zero HTTP. Can be embedded in any host that wants the indexing without the server.
- `@vessel/vault-mcp` — depends on `@vessel/vault-index`. Adds the MCP stdio server, the HTTP REST server, the CLI (`vessel-mcp serve …`), and (V1.1) the embedded UI.

The Docker image (`ghcr.io/vesselofone/vault`) wraps `@vessel/vault-mcp` on Node 22 LTS Linux with `better-sqlite3` precompiled. Self-hosters who don't want Docker can `npx @vessel/vault-mcp serve …` directly.

## Transports

Vault speaks two protocols against the same underlying data:

| Transport | Use case | Auth |
|---|---|---|
| **MCP over stdio** | Agent runtimes, Claude Desktop, Cursor, any MCP client | None required (process-local) |
| **HTTP REST on :18791** | Browser UIs (Studio, embedded UI, third-party dashboards), CLIs, programmatic clients | Bearer token |

Both transports invoke the same indexer functions. There is no second source of truth.

### MCP tools

| Tool | Purpose |
|---|---|
| `get_vault_tree(depth?)` | Hierarchical file tree, optionally truncated by depth |
| `browse_vault(path)` | Directory listing at one path |
| `read_vault_file(path)` | Text content (UTF-8) or base64 (images). Blocklist applied. |
| `search_vault(query, types?, limit?)` | BM25 FTS5 search with excerpts, optional type filter |
| `refresh_index()` | Force a re-scan of the workspace |

### HTTP routes

| Method + path | Returns |
|---|---|
| `GET /health` | `{ ok: true, version, indexedAt }` |
| `GET /vault/version` | `{ vault, schema, runtime }` |
| `GET /vault/tree?depth=N` | Tree JSON |
| `GET /vault/browse?path=…` | Directory listing |
| `GET /vault/file?path=…` | Content (text or base64) |
| `GET /vault/search?q=…&types=…&limit=N` | Hits with excerpts |
| `POST /vault/refresh` | Re-scan, returns new index summary |

All `/vault/*` routes require `Authorization: Bearer <token>`. `OPTIONS` preflight handled for browser clients.

## Adapter contract

The runtime port. A `RuntimeAdapter` is responsible for walking one runtime's workspace layout and emitting a flat list of files. Type classification and frontmatter parsing happen in `vault-index`, not in the adapter — adapters do not need to know what a `skill` is.

```ts
export interface RuntimeAdapter {
  readonly runtimeId: RuntimeId;
  readonly workspaceRoot: string;
  listFiles(): Promise<AdapterFile[]>;
}

export interface AdapterFile {
  relPath: string;
  absPath: string;
  sizeBytes: number;
  modifiedAt: Date;
}
```

Today: `OpenClawAdapter`, `HermesAdapter`. Both skip `.env`, `credentials/`, `.memory/`, `browser/` by convention.

To add a new runtime: implement `RuntimeAdapter`, register a `RuntimeId`, contribute a PR. No core changes required.

## Schema and classification

After an adapter emits files, `vault-index` runs each one through:

1. **Type classifier** — path patterns map to `FileType` (`memory | skill | session | canvas | cron | config | other`). The classifier is deterministic and runtime-aware (passed the `RuntimeId`).
2. **Frontmatter parser** — YAML at the top of the file, validated against the type's schema where one exists.
3. **Description extractor** — first non-frontmatter prose paragraph.
4. **FTS5 ingest** — content goes into the search index keyed by path.

The full type and frontmatter contract is in [agent-format.md](agent-format.md).

## Storage

Two things land on disk besides the workspace itself:

| Path | What |
|---|---|
| `~/.vault/<agentId>/index.db` | SQLite FTS5 index, regenerated lazily on stale (5-min window) |
| `~/.vault/<agentId>/audit.log` *(V2+)* | Append-only write audit |

Both are vault-owned. Vault never writes elsewhere outside the workspace it was pointed at, and even there only on explicit V2+ write calls. Removing vault means `rm -rf ~/.vault/` and stopping the process; nothing else.

## Auth

Bearer token, pluggable source:

```
priority 1: VAULT_AUTH_TOKEN env var
priority 2: OPENCLAW_GATEWAY_TOKEN env var  (Vessel sidecar compat)
priority 3: --auth-token CLI flag  (last resort; visible in process table)
```

Tokens are compared in constant time. There is no token rotation in V1 — restart the process to rotate.

## CORS

`VAULT_ALLOWED_ORIGINS` is a comma-separated allow-list. The default is empty (browser fetch will be blocked, which is the safe failure mode for misconfigured deploys). The Vessel sidecar sets this to `https://vesselofone.com`. A self-hoster running the embedded UI on the same port doesn't need to set anything (same-origin).

`*` is accepted for fully-local installs where the token alone is the perimeter. We warn in logs when origin is `*` and `VAULT_AUTH_TOKEN` is shorter than 32 chars.

## Security model

- **Read-only workspace mount by default.** The Docker image declares the workspace volume `:ro`. V2 introduces an opt-in writable mount; the read-only default does not change.
- **Path traversal blocked.** `path` parameters are resolved against `workspaceRoot` and rejected if they escape.
- **Hard blocklist.** `.env*`, `credentials/`, and adapter-declared immutable paths cannot be read or written via any transport.
- **No network egress by default.** Vault makes no outbound calls. Pattern B registration (V5) is initiated by the user, not by vault — vault hands the user a token to paste into Vessel; no agent-driven outbound connection.
- **Audit log on every write (V2+).** Tampering with the audit log is detected on next read (HMAC chain).
- **No agent-level data leaves the host without the user enabling relay or export.**

## Failure modes and observability

- **Sidecar fails to start**: non-fatal to the agent runtime by design. Vault should never block the agent.
- **Index corruption**: vault detects on read, drops the DB file, re-indexes. Loud log line.
- **Adapter exception during scan**: file is skipped, error logged, scan continues. Index reflects the rest of the workspace.
- **HTTP server health**: `GET /health` returns liveness plus `indexedAt`. UIs degrade gracefully (show last-good index with a stale marker).

Logs are structured JSON to stdout. Suggested fields: `ts, level, event, path?, runtime, agentId, durationMs?`.

## Extension points

| Extension | Interface | Lives where |
|---|---|---|
| New runtime adapter | `RuntimeAdapter` | `packages/vault-index/src/adapters/` |
| New file type *(V3+)* | Extension of `FILE_TYPES` + classifier rule + frontmatter schema | `packages/vault-index/src/types.ts` + `agent-format.md` |
| New transport | Direct dependency on `@vessel/vault-index` | New package |
| Custom UI | `@vessel/vault-ui-react` component, or implement against the HTTP REST contract | Anywhere |
| Cross-runtime translator *(V4+)* | `RuntimeTranslator(from, to)` | `packages/vault-translators/` (new) |

## What lives in the Vessel monorepo (not here)

To keep vault's scope tight, three things stay on the consumer side:

- The Cloudflare path-scoped ingress rule (`/vault → localhost:18791`).
- The Studio mount of `<VaultCard/>` on the vessel detail page.
- The `vesselofone.com/vault` multi-agent console and the `relay.vesselofone.com` WebSocket server (V5).

The contract between the two repos is the HTTP REST surface plus the React npm package. If vault changes either, the Vessel monorepo upgrades; nothing about vessel's internals leaks back into vault.
