# Architecture

This document describes how vault is built today and the contracts that make it extensible.

## Component overview

```
┌────────────────────────────────────────────────────────────────────┐
│                          Host machine                              │
│                                                                    │
│  ┌────────────────┐    ┌──────────────────────────────────────┐   │
│  │ Agent runtime  │    │ @vesselofone/vault (sidecar)         │   │
│  │ (OpenClaw,     │    │                                      │   │
│  │  Hermes, …)    │    │  ┌──────────────────────────────┐    │   │
│  │                │    │  │ Adapter (per runtime)        │    │   │
│  │  writes/reads  │    │  │   listFiles(): AdapterFile[] │    │   │
│  │  workspace     │◀───┼──┤   workspaceRoot              │    │   │
│  │                │    │  └──────────────────────────────┘    │   │
│  └────────────────┘    │                ▼                     │   │
│         │              │  ┌──────────────────────────────┐    │   │
│         │              │  │ indexer + identity           │    │   │
│         │              │  │   - frontmatter parser       │    │   │
│         ▼              │  │   - type classifier          │    │   │
│  ┌──────────────┐      │  │   - SQLite FTS5 (BM25)       │    │   │
│  │  workspace/  │◀─────┼──┤   - did:key + signed audit   │    │   │
│  │   (read-only │      │  └──────────────────────────────┘    │   │
│  │    mount)    │      │                ▼                     │   │
│  └──────────────┘      │  ┌────────────┐  ┌────────────────┐  │   │
│                        │  │ MCP server │  │ HTTP server    │  │   │
│                        │  │ (stdio)    │  │ (:18791)       │  │   │
│                        │  │ tools      │  │ /vault/* + UI  │  │   │
│                        │  └────────────┘  └────────────────┘  │   │
│                        └──────────────────────────────────────┘   │
└────────────────────────────────────────────────────────────────────┘
```

**One published package, one binary:**

- `@vesselofone/vault` — everything in one package. The pure-Node library (adapters, frontmatter parser, FTS5 wrapper, type classifier, `did:key` identity, signed audit), the MCP stdio server, the HTTP REST server, the CLI (`vault serve …`), **and the embedded browser UI served at `/vault/ui`**. A `./verify` subpath exposes the pure-crypto audit verifier with no native dependency (`better-sqlite3` is optional + lazily loaded). Normally run as a process; embeddable in a Node host.

The Docker image (`ghcr.io/vesselofone/vault`) wraps it on Node 22 LTS Linux with `better-sqlite3` precompiled. Self-hosters who don't want Docker can `npx @vesselofone/vault serve …` directly.

> The repo also holds `packages/vault-ui` — a React `<VaultCard/>` + data client — but it is **private/unpublished**. The shipped UI is the embedded one; to embed in your own app, iframe `/vault/ui` or build against the wire.

## Distribution and consumption model

Vault is a **sidecar you run, not a library you link into your application**. Your code does not import vault — it talks to a vault *process* over a wire protocol. This is what keeps vault language-agnostic: the only thing that has to be Node is vault itself.

There are two distinct surfaces, and they are easy to conflate:

| Surface | What it is | Who uses it | Language |
|---|---|---|---|
| **Wire protocols** — MCP (stdio) + HTTP REST (`:18791`) | What you talk *to* | Agents, UIs, dashboards, any client | **Any** |
| **npm package** — `@vesselofone/vault` (+ `./verify`) | What you *obtain and run* (or, rarely, embed) | Node hosts | Node/TS only |

How each consumer reaches it:

- **Run it as a process** — `docker run … ghcr.io/vesselofone/vault` (HTTP sidecar) or `npx @vesselofone/vault serve …`. This is the dominant path. Nothing is installed into the consumer's codebase.
- **Let an MCP client spawn it** — Claude Desktop, Cursor, or any MCP client launches `npx @vesselofone/vault serve` on demand over stdio. No long-lived server, no auth (process-local).
- **`npm install` the library** — only when a **Node** host wants the indexer embedded in-process without a server (`@vesselofone/vault`). This is the exception, not the rule.

**Other languages (e.g. Python)** install nothing Node-related. They run vault via Docker and call the HTTP REST API like any service:

```python
import requests
r = requests.get("http://localhost:18791/vault/tree",
                 headers={"Authorization": f"Bearer {token}"})
```

…or, if the client speaks MCP, spawn `npx @vesselofone/vault serve` as a subprocess.

**One asymmetry to know:** the *consumer* surface is polyglot, but **runtime adapters are TypeScript-only**. Consuming vault works from any language; teaching vault about a new runtime's on-disk layout means contributing a `RuntimeAdapter` (see [Adapter contract](#adapter-contract)) to `@vesselofone/vault` in TypeScript.

## Transports

Vault speaks two protocols against the same underlying data:

| Transport | Use case | Auth |
|---|---|---|
| **MCP over stdio** | Agent runtimes, Claude Desktop, Cursor, any MCP client | None required (process-local) |
| **HTTP REST on :18791** | Browser UIs (Studio, embedded UI, third-party dashboards), CLIs, programmatic clients | Bearer token |

Both transports invoke the same indexer functions. There is no second source of truth.

**Write actor (V2+).** Every write records who made it, for the audit log (and so V2.5 collaboration drops in). The transport sets the default: **MCP over stdio → `agent`** (process-local, spawned by the runtime, no human bearer token), **bearer-token HTTP → `human`** (the UI/Studio/curl path a person drives). The mapping lives at the server seam, not in the write core, so V2.5 can pass a richer per-actor identity without changing the writer.

### MCP tools

| Tool | Purpose |
|---|---|
| `get_vault_tree(depth?)` | Hierarchical file tree, optionally truncated by depth |
| `browse_vault(path)` | Directory listing at one path |
| `read_vault_file(path)` | Text content (UTF-8) or base64 (images). Blocklist applied. |
| `search_vault(query, types?, limit?)` | BM25 FTS5 search with excerpts, optional type filter |
| `refresh_index()` | Force a re-scan of the workspace |
| `get_vault_identity()` *(V2.x+)* | The agent's self-owned verifiable identity (`did:key`). Read-only. |

### HTTP routes

| Method + path | Returns |
|---|---|
| `GET /health` | `{ ok: true, agentId, runtime, vault, writable, identity }` (`identity` = the agent's `did:key`, V2.x+) |
| `GET /vault/version` | `{ vault, schema, runtime }` |
| `GET /vault/identity` *(V2.x+)* | `{ did, publicKeyMultibase }` — public, no auth (the did is public) |
| `GET /vault/tree?depth=N` | Tree JSON |
| `GET /vault/browse?path=…` | Directory listing |
| `GET /vault/file?path=…` | Content (text or base64) |
| `GET /vault/search?q=…&types=…&limit=N` | Hits with excerpts |
| `POST /vault/refresh` | Re-scan, returns new index summary |

All `/vault/*` routes require `Authorization: Bearer <token>`. `OPTIONS` preflight handled for browser clients.

## Adapter contract

The runtime port. A `RuntimeAdapter` is responsible for walking one runtime's workspace layout and emitting a flat list of files. Type classification and frontmatter parsing happen in the indexer core, not in the adapter — adapters do not need to know what a `skill` is.

```ts
export interface RuntimeAdapter {
  readonly runtimeId: RuntimeId;
  readonly workspaceRoot: string;
  listFiles(): Promise<AdapterFile[]>;

  // Optional (V2.5+). Place an open-feedback digest where THIS runtime already
  // surfaces context to its agent, so the agent notices comments without being
  // told. Defaults to a no-op; the baseline collaboration loop works without it.
  // See "Vault adapts to runtimes" below.
  surfaceFeedback?(digest: FeedbackDigest): Promise<void>;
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

## Vault adapts to runtimes

A hard design rule, the sibling of the one-directional Vessel coupling:

> **Vault adapts to runtimes. The integration burden is always on vault's side, never the runtime's.** We never ask OpenClaw, Hermes, or any future framework to change its agent's behavior, prompt, or config to suit vault.

The adapter is where that adaptation lives — it already encodes a runtime's *layout*; it may also encode how that runtime *surfaces context*. The consequence is that the only interface vault may rely on across all runtimes is the one every runtime already has: **the filesystem.** The agent reads and writes its own workspace; vault is a view over that. This is what lets vault drop in next to a runtime it has never heard of.

This shapes collaboration (V2.5):

- **Baseline — zero runtime cooperation.** Comments are workspace files. The human comments in vault's UI (a file write); triggers the agent through the runtime's *existing* chat channel; the agent reads the comment files and edits the artifact with the file access it already has. Nothing new is required of the runtime.
- **`surfaceFeedback` — optional, per-adapter.** Where an adapter knows a context surface the runtime *already* loads (a memory bank, a heartbeat file, Hermes's synthetic memories row), it may write an open-feedback digest there so the agent notices proactively. This is vault adapting to the runtime, encoded on our side — not the runtime adapting to us. It defaults to a no-op; quality varies by runtime; the baseline always works. Injection must be least-invasive and clean up resolved feedback (e.g. don't pollute durable memory with transient comments).

## Schema and classification

After an adapter emits files, the indexer runs each one through:

1. **Type classifier** — path patterns map to `FileType` (`memory | skill | session | canvas | cron | config | other`). The classifier is deterministic and runtime-aware (passed the `RuntimeId`).
2. **Frontmatter parser** — YAML at the top of the file, validated against the type's schema where one exists.
3. **Description extractor** — first non-frontmatter prose paragraph.
4. **FTS5 ingest** — content goes into the search index keyed by path.

The full type and frontmatter contract is in [agent-format.md](agent-format.md).

## Storage

A few things land on disk besides the workspace itself:

| Path | What |
|---|---|
| `~/.vault/<agentId>/index.db` | SQLite FTS5 index, regenerated lazily on stale (5-min window) |
| `~/.vault/<agentId>/audit.log` *(V2+)* | Append-only write audit |
| `~/.vault/<agentId>/audit.key` *(V2+)* | Per-agent HMAC key (0600), generated on first write |
| `~/.vault/<agentId>/identity.key` *(V2.x+)* | The agent's Ed25519 private key (0600, PKCS8 PEM), minted on first start. Backs the self-owned `did:key`. **Never** written to an export bundle. |
| `~/.vault/<agentId>/token` | Bearer auth token (0600) for the HTTP surface |

All are vault-owned. Vault never writes elsewhere outside the workspace it was pointed at, and even there only on explicit V2+ write calls. Removing vault means `rm -rf ~/.vault/` and stopping the process; nothing else — note that this also discards `identity.key`, so the agent re-mints a new `did:key` (identity discontinuity). To preserve a stable identity across a move, back up `identity.key` (or use Vessel-hosted storage).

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
- **Signed audit log (V2.x+).** Each entry is additionally signed (Ed25519) over its `chainHmac` by the agent's `did:key` identity. This adds **public verifiability**: a third party verifies the trail with the public did alone — no shared secret — which the HMAC chain alone cannot offer. It does **not** provide non-repudiation against the key-holder (the operator holds the private key); that would need external anchoring (e.g. publishing chain heads to an append-only external log), which is deferred — the hook is the latest `chainHmac`. A missing signature is tolerated, never treated as tampering (legacy logs stay valid).
- **No agent-level data leaves the host without the user enabling relay or export.**

### Bundle-import threat model *(V3+)*

`.agent` import is the one surface where vault ingests data authored by someone other than the workspace owner — drag-and-drop into the UI, `POST /vault/import`, or a bundle pulled from Vessel-hosted storage. A bundle is a zip from an untrusted source and is treated as hostile until proven safe. The import path must, in order:

1. **Cap before reading.** Reject bundles over a size ceiling; cap entry count and total uncompressed size to defuse decompression bombs (zip bombs). Enforce the uncompressed limit *during* extraction, not after.
2. **Reject unsafe entries.** No absolute paths, no `..` traversal, no symlinks, no entries resolving outside the staging directory (zip-slip). No device/special files.
3. **Validate the manifest.** `manifest.json` must parse and conform to `agent-schema-v1`; the declared content list must match the actual entries; sha256 hashes must verify.
4. **Stage, then promote.** Extract into an isolated staging directory, run validation (and, on the Vessel-hosted side, virus scanning) there, and only promote files into the workspace once every check passes. A failed import leaves the workspace untouched.

The same model applies on both sides of the [capture → portability → hosted storage](vision.md#the-vessel-vault-service) arc: the open-source sidecar validates on `import`, and the Vessel-hosted layer additionally virus-scans on upload — a stored bundle is never trusted just because it is stored.

## Failure modes and observability

- **Sidecar fails to start**: non-fatal to the agent runtime by design. Vault should never block the agent.
- **Index corruption**: vault detects on read, drops the DB file, re-indexes. Loud log line.
- **Adapter exception during scan**: file is skipped, error logged, scan continues. Index reflects the rest of the workspace.
- **HTTP server health**: `GET /health` returns liveness plus `indexedAt`. UIs degrade gracefully (show last-good index with a stale marker).

Logs are structured JSON to stdout. Suggested fields: `ts, level, event, path?, runtime, agentId, durationMs?`.

## Extension points

| Extension | Interface | Lives where |
|---|---|---|
| New runtime adapter | `RuntimeAdapter` | `packages/vault/src/adapters/` |
| New file type *(V3+)* | Extension of `FILE_TYPES` + classifier rule + frontmatter schema | `packages/vault/src/types.ts` + `agent-format.md` |
| New transport | Direct dependency on `@vesselofone/vault` | New package |
| Custom UI | Iframe the embedded `/vault/ui`, or implement against the HTTP REST contract | Anywhere |
| Cross-runtime translator *(V4+)* | `RuntimeTranslator(from, to)` | `packages/vault-translators/` (new) |

## Boundary: what lives here vs in a consumer

This repo is open source: everything in it must be usable by a developer adding vault to their *own* agent. That gives one litmus test for where anything belongs:

> **Would a developer adding vault to their own agent — with no Vessel account — need it?** If yes, it lives here. If it's about a host's deployment, product, or billing, it lives in that consumer's repo (for us, the Vessel monorepo).

By that test, the **consumer/host** side keeps:

- **Deployment & infra** — the host `docker-compose.yml` that *merges* vault's [compose fragment](../docker/docker-compose-fragment.yaml), image build/mirroring (Cloud Build, registries), VM provisioning, and the reverse-proxy / tunnel ingress (`/vault → localhost:18791`).
- **Studio & console** — the app that embeds the vault browser (iframing `/vault/ui`, or its own UI against the wire), plus the `vesselofone.com/vault` multi-agent console and the `/vault/<id>` server-side proxy pages (V5).
- **Hosted storage** (V3.5a) — storage backend, versioning/retention, restore, the backups UI (and any pricing).
- **Registration & connected vaults** (V5) — the `connected_vaults` mapping (the agent's [self-owned id](agent-format.md#agent-identity) ↔ a console URL) and the register flow. The host *maps to* the self-owned id; it does not issue identity.
- **Host identity/auth** — accounts and token issuance.

The only things that cross the boundary are the **contract**: the HTTP REST surface, the npm packages, the `.agent` format, the Docker image, and the adapter/translator interfaces. If vault changes one of those, the consumer upgrades — nothing about a consumer's internals leaks back into vault. This is the structural half of [one-directional coupling](#vault-and-vessel-one-directional-coupling).

## Vault and Vessel: one-directional coupling

Vessel is the first consumer of vault and integrates with it tightly. The coupling points **one way**, and keeping it that way is a hard design rule:

> **Vessel depends on vault. Vault never depends on Vessel.**

- Vessel may build as much as it wants on vault's stable contract (the HTTP REST surface, the npm package, the `.agent` format). That is encouraged — it is how the open primitive gets proven in production.
- Vault, run by itself, must deliver its entire value with Vessel switched off: no account, no Vessel API, no outbound calls. The test for any change is simple — *does the standalone sidecar still work with Vessel absent?* If a change makes the answer "no," it does not belong in this repo.

**Moving toward Vessel is a user option, not a dependency.** Vault can hand off to Vessel — `vault backup --to vessel`, `vault register`, or an `.agent` bundle imported into a vessel — but only when the user explicitly invokes it, against a configurable endpoint, and never as a precondition for the sidecar to function. The same open `.agent` format powers the path *into* Vessel and the path back *out*, so the two ramps are symmetric: a self-hoster can migrate into Vessel hosting later, connect a self-hosted vault to Vessel's console without moving it, or export back out at any time.

Anything Vessel-specific — authenticating to the Vessel API, the hosted console, hosted storage, registration — lives behind opt-in flags or in the Vessel monorepo, as enumerated above. This is what lets Vessel be deeply vault-powered while vault stays a standalone, removable, runtime-agnostic tool.
