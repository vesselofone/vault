# Product Requirements

This document describes what vault ships, in phases. Each phase is independently shippable and independently useful. Later phases assume earlier ones but do not re-open their decisions.

## Audiences and value

| Audience | Value vault delivers |
|---|---|
| End user (non-technical) | See, edit, export, and re-import the agent I own. |
| Developer adding vault to an agent | One-command install, secure by default, removable, observable. |
| Runtime author | A drop-in identity layer for my runtime; an adapter interface to plug into. |
| Tool builder | A stable schema and wire protocol to target without per-runtime work. |

The end-to-end journey for each audience — what they do today and what each phase below unlocks for them — is documented in [getting-started.md](getting-started.md).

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
- Docker image at `ghcr.io/vesselofone/vault:vX.Y.Z`. npm publish of a single package, `@vesselofone/vault` (CLI + MCP/HTTP servers + embedded UI + library + `./verify`).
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

## V1.1 — Embedded UI and React component *(shipped)*

Goal: a self-hoster gets a usable browser UI without standing up their own React app, and a React host can embed the same view with one component.

- **Embedded UI** — a dependency-free HTML/JS file browser served by the same Node process at `GET /`, `/index.html`, and `/vault/ui`. Same-origin, no CORS dance, no build step. Type-grouped tree, full-text search, file viewer, settings panel with a type filter, and live updates as the agent works.
- **React component** — `<VaultCard endpoint token pollMs? />` plus a lower-level `createVaultClient`, themeable via CSS variables. **Kept in the repo under `packages/vault-ui` but unpublished (`private: true`) as of v0.3.1** — the shipped UI is the embedded one above. To embed the browser in another app, iframe `/vault/ui` or build against the wire; the React source remains for possible later revival.

> The embedded UI (the shipped surface) and the unpublished React component are two implementations of the same view. The embedded one stays vanilla for the zero-dependency, one-command Docker/npx case. Reviving and publishing the React component is a future decision, not on the current path.

## V2 — Editable identity *(shipped; manual verification pending)*

Goal: the same user who can see their agent's files can change them, with guardrails. Editing is the *editable* pillar of the thesis, and it is the substrate every later write feature builds on — so V2 is built **collaboration-aware** (see V2.5): the write path is designed so comments and agent-feedback drop in later with no rework.

**Scope**

- New MCP tools: `write_vault_file(path, content)`, `add_frontmatter(path, fields)`, `validate_vault_file(path)`.
- HTTP equivalents: `PUT /vault/file`, `POST /vault/frontmatter`.
- Writes are opt-in: the read-only mount stays the default; a writable workspace is enabled explicitly (e.g. `--writable` / a writable mount). Nothing becomes writable by accident.
- Write blocklist mirrors read blocklist plus `.openclaw/`, `.hermes/`, anywhere the adapter declares immutable.
- Schema-driven validation on write. If a SKILL.md fails frontmatter validation, the write is rejected with a structured error pointing at the invalid field.
- **Conditional writes (optimistic concurrency).** A write carries the content hash/version it was based on; the server rejects it if the file changed underneath (`409`/precondition-failed). This prevents a human and the agent from silently clobbering each other — the case that becomes common once collaboration (V2.5) lands.
- **Actor-aware audit.** Audit log entry on every write: `actor (human | agent), when, path, before-hash, after-hash, reason`. The actor distinction is recorded now because comments need to know who did what. Exposed at `GET /vault/audit`.
- Structured editors in the UI for the highest-traffic file types — start with `memory` (SOUL.md key-value cards) and `skill` (form for name/description/install).

**Out of scope for V2**

- Automatic *merge* of concurrent edits. V2 detects conflicts (conditional writes) and rejects the stale write; it does not three-way-merge. The caller re-reads and retries.
- Comments / collaboration UI (V2.5).
- Cross-runtime portability (V3).

## V2.x — Agent identity + signed audit *(shipping)*

Goal: give the agent a self-owned, verifiable identity (a `did:key`) and make the write audit trail verifiable by a third party holding only the public key. This also provides the stable identity that V3's portable `.agent` manifest `id` adopts. A focused increment on top of V2's write layer; it does not depend on the full export format.

**Scope**

- **Self-owned `did:key` identity.** On first start, vault mints one Ed25519 keypair per agent under `~/.vault/<agentId>/identity.key` (0600, PKCS8 PEM) and derives a [`did:key`](agent-format.md#agent-identity). It is self-owned and decentralized — no account, no registry, no network call — and is the same identity V3's bundle `manifest.id` adopts.
- **Surfaced** at `GET /vault/identity` (public — the did is public) and the `get_vault_identity` MCP tool; the did is also included in `GET /health`.
- **Signed audit log.** Each audit entry is additionally signed (Ed25519 over its `chainHmac`) by the identity and records the `signerDid`. This makes the trail **publicly verifiable** — an auditor verifies it with the public did, no shared secret. `GET /vault/audit` reports `signed`, `signatureValid`, `signatureTamperedAt`, `unsignedAt`, and `signerDid` alongside the existing HMAC `tampered` fields.
- **The private key never leaves the host.** It is never written to an export bundle; a shareable `.agent` carries only the public did. Continuity across a move = backing up `identity.key` (or Vessel-hosted storage); losing it re-mints a new identity.
- `VAULT_IDENTITY_KEY` (a PKCS8 PEM) overrides the persisted key, mirroring `VAULT_AUDIT_KEY`.

**Out of scope for V2.x**

- **External anchoring** (transparency log / timestamping) for non-repudiation *against the operator* — signing gives public verifiability, not forge-resistance against the key-holder. Deferred; the hook is the latest `chainHmac` head.
- **Key rotation / DID documents / verifiable credentials** — a re-mint is simply a new identity; richer DID methods (`did:self`, KERI) are out of scope.
- The `.agent` export/manifest itself (V3) — this only mints and surfaces the did; the manifest consumes it later.

## V2.5 — Collaboration *(gated)*

Goal: the vault UI is where a user *works with* their agent on its output — not just configures it. A user can comment on a specific part of an artifact the agent produced, and the agent reads that feedback and acts on it. This builds directly on V2's write layer.

**Gate.** This phase is not committed as a bundled deliverable. It ships only after (1) V2 has landed and its write layer is solid, and (2) a thin validation spike — the crudest end-to-end comment loop — shows the agent-response experience is actually good. The spike is cheap; a weak first version of the differentiator is not worth shipping.

**Design (settled)**

- **Comments are workspace files** (a `feedback` type), not a vault-owned store. They are written via V2's write path, ported with the agent, and — crucially — readable by the agent with no special tooling.
- **Baseline loop requires zero runtime cooperation.** The human comments in the vault UI (→ a comment file); the human triggers the agent through their *existing* chat channel ("address my comments"); the agent reads the comment files and edits the artifact with the **file access it already has**; the human sees the result via the live-polling UI. No skill, no MCP tool for the native agent, no runtime prompt change. The filesystem is the runtime-agnostic interface.
- **Proactive notification is an optional, per-adapter best-effort.** Where an adapter knows a surface the runtime *already* loads into context, it may place an open-feedback digest there so the agent notices without being told (see [`surfaceFeedback`](architecture.md#vault-adapts-to-runtimes)). Quality varies by runtime; the baseline always works.
- **Async human ↔ agent only.** No real-time, multi-human, cursor/CRDT collaboration — that is a different product and an explicit non-goal.
- **Anchoring**: a comment targets a file path plus an anchor — a quoted snippet for text (with an orphan-on-drift fallback) or a cell coordinate for tables. The comment body is never inlined into the artifact.
- **Scope first to `canvas`** (the agent's own outputs); `memory`/`skill` are edited, not commented on.
- **Read-only table/grid renderer** for `JSON`/`CSV`/`JSONL`/`sqlite` tables, so feedback can target tabular work too. Editing a cell is just a V2 write; **spreadsheet formulas are out of scope.**

**Deferred / separate track**

- **Rendered export** (`md → docx`, `json → xlsx`) and pushing artifacts to Google Drive: a one-way *share-the-output* feature, later, and deliberately distinct from the `.agent` bundle (which is *identity portability*, V3). No two-way Drive comment sync — it breaks the workspace-is-truth model and is brittle.

## V3 — Portable identity (the `.agent` format)

Goal: a user can export their agent as a single portable file and re-import it later, in the same runtime, with no loss. The format becomes a stable open spec that any tool can read and write.

**Format**

- Extension: **`.agent`** — internally a zip + `manifest.json`, same on-disk layout as `.docx`, `.epub`, `.jar`. Power users can rename to `.zip` and inspect with any zip tool; vault accepts both extensions on import.
- Schema: **`agent-schema-v1`** — formally published as JSON Schema in `docs/agent-format.md`. The spec lives independently of vault; vault is the reference implementation.
- MIME type (to register with IANA post-V3 stabilization): `application/vnd.vessel.agent+zip`.

**Scope**

- New endpoints: `GET /vault/export` (returns an `.agent` bundle), `POST /vault/import` (accepts one).
- Bundle contents: `manifest.json` (schema version, source runtime, timestamp, content list with sha256 hashes) + the files themselves under their canonical paths.
- Bundle includes: `memory`, `skill`, `config`, `cron`. Bundle excludes: `session` (runtime history, not identity). The inclusion rule — *deterministically shapes behavior, user/runtime-owned, safe and portable* — is specified in [what the bundle captures](agent-format.md#what-the-bundle-captures).
- **No secrets on export.** Credentials, tokens, `.env*`, and `credentials/` are never written to a bundle, regardless of classification. Export records *that* an integration exists, not its secret value. A bundle is assumed shareable.
- Same-runtime round-trip is lossless: export from OpenClaw, import into a fresh OpenClaw vessel, every file lands at the same path with the same frontmatter.
- UI: Export button on the embedded UI and Studio card. Import is drag-and-drop.
- **Untrusted import.** `POST /vault/import` and the drag-and-drop UI accept files from anyone. Every bundle is treated as hostile: reject path-traversal / zip-slip entries, cap uncompressed size and entry count against decompression bombs, validate `manifest.json` against `agent-schema-v1`, and extract into a staging dir that is checked before anything lands in the workspace. See the [bundle-import threat model](architecture.md#security-model).

**Export destinations (phased)**

- **V3:** local folder download (always free, always available — the exit that keeps vault honest).
- **Later phases:** push an `.agent` bundle directly to **GitHub** (a repo / release) and **Google Drive**. These widen the free, self-owned export options so a user is never dependent on Vessel-hosted storage. (Vessel-hosted storage in V3.5a remains the *managed* option for users who want sync, versioning, and cross-agent import.)

**Out of scope for V3**

- Cross-runtime import (V4).
- Hosted cloud backup and cross-instance import (V3.5a).
- Git / Google Drive export destinations (later phase).
- Git workspace integration (V3.5b).

## V3.5a — Vessel-hosted storage and cross-agent import

Goal: a logged-in user can save their `.agent` bundle to Vessel-managed storage, restore it from any device, version it across time, and **import it into a *different* agent** — stand up a fresh agent anywhere, add vault, and pull a stored identity back in. This is an optional paid Vessel service; the local `.agent` download from V3 stays free forever, so the user always retains an exit.

This is where the [capture → portability → hosted storage](vision.md#the-vessel-vault-service) arc becomes a managed product: the cross-instance round trip (export from vault A → Vessel storage → import into vault B) made effortless across machines and devices.

**Scope (vault repo)**

- `vault backup --to vessel` CLI helper that authenticates against the Vessel API and uploads the current bundle.
- `vault restore --from vessel <bundle-id>` (and the existing `POST /vault/import`) to pull a stored bundle into a fresh workspace — the import side of the round trip.
- Optional periodic backup via cron / systemd.

**Scope (Vessel monorepo — out of this repo)**

- Storage backend (R2 / S3 / GCS).
- Versioning + retention (limits defined by Vessel).
- Restore endpoint that streams an `.agent` bundle back.
- **Upload security.** Bundles arrive from anywhere and *will* be hostile — malware in bundles, decompression bombs, path-traversal entries. Uploads are virus-scanned and validated (same threat model as the sidecar's [untrusted import](#v3--portable-identity-the-agent-format)) before they enter storage or are served back for import. Never trust a stored bundle just because it is stored.
- Studio UI for "Backups & Import" — list, download, restore, and import a stored bundle into another connected agent.

**Commercial terms**

Vessel-hosted storage is an optional paid service; the local `.agent` export from V3 is free forever. Tier and limit definitions are owned by Vessel and tracked outside this repository.

**Why this stays open**

The `.agent` format is open and the local download is always free. Users can keep their bundles on a USB stick, Google Drive, S3, anywhere — and in later phases vault exports *natively* to GitHub and Google Drive (see V3 export destinations), so the free, self-owned path keeps improving over time. Vessel-hosted storage is an optional convenience (sync, versioning, restore from any device, cross-agent import) alongside that free path. Vault is not a lock-in; the open format and the always-available local export guarantee the exit.

## V3.5b — Git workspace integration (developer power feature)

Goal: developers who already use git treat the agent workspace as a git repo. Vault surfaces git state in the UI so non-CLI users can also commit and push.

**Shape**

- The agent's workspace IS a git repo. The user runs `git init`, `git remote add`, etc. themselves.
- Vault ships a sensible default `.gitignore` (sessions, runtime sqlite, caches) installable via `vault git init`.
- The UI shows a header badge: `● 3 uncommitted`, `↓ 2 behind`, `↑ 1 ahead`, or `✓ in sync`.
- Per-file indicators on items with uncommitted changes.
- Settings panel option: "Sync with GitHub" — buttons for pull / commit-and-push.
- `vault git status` CLI mirrors `git status` scoped to recognized vault file types.

**Why this pairs with V3 / V3.5a**

- `.agent` bundle = snapshot. Self-contained, single-file.
- Git workspace = history. Granular commits, branches, diffs, PRs.
- Vessel-hosted backup = managed snapshots.

A serious user lives in all three. Vault makes them visible to non-developers via the UI without replacing git.

## V4 — Cross-runtime portability and live observability

Goal: import an agent across runtimes through explicit translators, and watch the file system change in real time.

**Scope**

- Translator plugin interface: `RuntimeTranslator(from: RuntimeId, to: RuntimeId)`. Each translator declares which file types it handles and degrades gracefully on the rest.
- First translator: OpenClaw → Hermes (memory: lossless; config: best-effort with a report; skills: declines, surfaces what needs human attention).
- Import UI surfaces translation results: green for clean, yellow for degraded, red for declined, with reasons per file.
- `GET /vault/events` (Server-Sent Events) stream emitting create/modify/delete from the workspace as the agent operates. Lets a UI render live what the agent just touched.
- Audit log (introduced in V2) gains a queryable filter: by file type, by time window, by caller.

## V4.5 — Public agent marketplace

Goal: a user can discover, fork, and install agents that other people published. Built on the foundations of V3 (`.agent` format) and V3.5b (git workspaces).

**Shape**

- `vesselofone.com/marketplace` page driven by GitHub topic search — `topic:agent-format` or similar. Vessel doesn't host the agents; we discover them.
- "Install" button on a listing performs a `git clone` + `vault import` into a new workspace, or downloads the latest tagged `.agent` bundle from releases.
- Filter by agent role (Lawyer, Marketer, Accountant, …), by runtime (OpenClaw, Hermes), by rating, by recency.
- Author identity is just the GitHub author; community moderation is the GitHub abuse model. Vessel only adds discovery.

**Why this is cheap to build**

- The catalog backend is GitHub's search API.
- Authentication is OAuth-with-GitHub.
- Storage costs are zero — agents live in their authors' repos.
- The Studio UI is a thin wrapper around what is essentially a curated package registry.

**Why this is strategic**

- A public marketplace is the natural place for the "AI hire" framing to manifest: `vesselofone.com/marketplace/lawyer` lists every lawyer agent the community has published. Customer signs up for Vessel, installs one in two clicks.
- Vault becomes the underlying format; Vessel becomes the discovery and runtime layer.
- Agent authors get GitHub-native CI: linting, tests, schema validation on PRs.

## V5 — Hosted multi-agent console + `vault://` URIs

Goal: any user can manage one or many agents from one URL, whether the agent runs on a Vessel-managed VM, a self-hosted box, or both. The technical mechanism is *registration*, not a Vessel-built tunnel — vault stays simple, the user supplies a URL.

This phase mostly lives in the Vessel monorepo. Vault's responsibility is to define the contracts.

### Three product patterns the URL hierarchy serves

These are documented in detail in [deployment.md](deployment.md). The PRD captures them here so any future doc or code change against them stays coherent.

| Pattern | What the user does | What they get |
|---|---|---|
| **A — Vessel hosted** | Provision a vessel on Vessel | `vesselofone.com/vault/<vessel-slug>` |
| **B — Self-hosted, registered** | Run vault anywhere they expose publicly, register the URL + token with Vessel | `vesselofone.com/vault/<assigned-uuid>` |
| **C — Pure self-hosted** | Run vault, never tell Vessel | `http://localhost:18791/` or their own domain |

### Canonical URL hierarchy

```
https://vesselofone.com/vault                  ← logged-in grid of all your vaults
https://vesselofone.com/vault/<id>             ← one vault (Pattern A vessel-slug or Pattern B UUID)
https://vesselofone.com/vault/register         ← Pattern B registration form
https://vesselofone.com/studio/vessels/<slug>  ← existing Studio detail page

http://localhost:18791/                        ← Pattern C embedded UI (and Pattern A/B local fallback)
https://<your-host>/vault/ui                   ← Pattern C behind a reverse proxy
```

The **identity primitive** is the agent's **self-owned ID** — a UUID minted by vault and carried in the agent's own files (the `.agent` manifest; see [agent-format.md](agent-format.md#agent-identity)). It exists with or without Vessel, survives runtime migrations and device moves, and needs no account or registry. A host's addressing ID — the `vesselofone.com/vault/<id>` *vessel slug* (Pattern A) or the UUID Vessel records on registration (Pattern B) — is an **alias that maps to** the self-owned ID, not the identity itself. **Vessel points at your agent's identity; it does not issue it.** This is what keeps identity portability honest: your agent's ID does not depend on Vessel existing.

### Scope (vault repo)

- `vault://` URI scheme spec for stable cross-host file addressing, using the self-owned agent ID as the authority.
- Optional `vault register --vessel <email>` helper that posts a self-described URL + token to `vesselofone.com/api/vault/register` (Pattern B convenience — could also be a copy-paste flow in the Vessel UI). Registration *connects* an agent to a host console; it does not mint identity (the ID already exists, from V3's manifest).
- **No global name registry.** Self-owned UUIDs are collision-free and need no central authority. Human-readable agent names would require uniqueness/governance/anti-squatting infrastructure — a service, not a sidecar — and are explicitly out of scope.

### Scope (Vessel monorepo — out of this repo)

- `connected_vaults` DB model (id UUID, userId, displayName, vaultUrl, encrypted vaultToken, createdAt).
- `/vault/register` page (Pattern B URL + token entry form).
- `/vault` console page (grid of vessels + registered vaults).
- `/vault/<id>` page (single vault detail, server-side proxy of `/vault/tree`, `/vault/file`, etc.).

### Explicitly not building

- A WebSocket relay. The earlier design used `vault serve --relay` to punch through NAT to a Vessel-controlled relay server. We chose Pattern B's "user-supplied URL" instead because it is cheaper to maintain, lower effort on both sides, and keeps the open-source binary independent of Vessel infrastructure. Self-hosters expose vault their own way (Cloudflare Tunnel, ngrok, their own reverse proxy) and *give us the URL*.
- Cloudflare-Tunnel-by-default in the vault binary. The user picks their own exposure mechanism. Vault stays focused on being the file-system layer.

The relay rejection is the most important architectural decision in this section: it cuts the V5 server-side complexity by an order of magnitude while preserving what matters (the hosted console + identity portability for self-hosters).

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

- ~~**Bundle format**~~: **Decided 2026-05-29** — `.agent` (custom extension on a zip), spec named `agent-schema-v1`. Vault accepts both `.agent` and `.zip` on import. MIME type `application/vnd.vessel.agent+zip` to register post-V3.
- ~~**npm scope**~~: **Decided (v0.3.1)** — `@vesselofone/*` (matches the GitHub org), and **one published package**: `@vesselofone/vault` (CLI + servers + embedded UI + library + `./verify`). The React component (`packages/vault-ui`) is kept private/unpublished.
- **License of contributed adapters**: do third-party adapters need to be MIT to live in this repo, or can they be in their own repos under their own licenses?
- **Marketplace topic name**: `agent-format` is the leading candidate for the GitHub topic that V4.5 surfaces; confirm before announcing.
