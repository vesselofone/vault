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
To embed in another app, iframe `/vault/ui` or build against the wire.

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

## V2.6 — Adapter foundations (read-side)

Goal: refactor the adapter boundary so a new runtime is added *outside* core, and validate a runtime-neutral content model against a deliberately diverse sample — read-only — before later phases build on it. Today the two adapters (OpenClaw, Hermes) ship inside core and file classification is a single global path map; both are from the same design family, so a "neutral" model derived from them alone would be over-fit. This phase fixes the seam and pressure-tests the model against a third, divergent runtime first.

**Sequencing.** Numbered after V2.5 but **independent of it, and intended to land before both V2.5 and V3 in execution.** Collaboration's `feedback` type (V2.5) and the `.agent` format (V3) both build on classification and canonical paths; getting the seam and the canonical model right first avoids retrofitting them onto OpenClaw-shaped assumptions later. The read-only half also delivers immediate value on its own — observability of a major new runtime — independent of the portability arc.

**Spike + gate.** This phase is committed only after a thin, throwaway spike: wire the extensible-classification seam and a **read-only Claude Code adapter**, then express all three runtimes (OpenClaw, Hermes, Claude Code) through one canonical vocabulary. The spike answers one question — *does the neutral model survive a divergent runtime, or does it leak?*
- **Pass** → the canonical vocabulary expresses all three with **no runtime-specific carve-out in core** (no Claude-Code-only escape hatch in the classifier or path model). Promote the seam + read-side model to the full phase below.
- **Leak** → the model needs per-runtime special-casing to fit Claude Code. The vocabulary is wrong; revise it *before* it becomes load-bearing under V2.5/V3. Days spent, not weeks — the same cheap-spike discipline as V2.5's gate.

**Representative sample (why three, not eight).** The sample is chosen to *span* the two axes that stress the abstraction — path-convention divergence × storage backend — not by popularity: **OpenClaw** (filesystem baseline), **Hermes** (DB-backed / SQLite), **Claude Code** (filesystem but maximally divergent conventions — `CLAUDE.md`, the `~/.claude` tree, JSONL sessions, `SKILL.md` — and the largest real install base). Three points spanning both axes is a genuinely representative set; Codex / Aider / Goose / Cursor are variations on points already covered and are deferred to V3.2.

**Scope**

- **Adapter-extensible classification.** File→type classification moves from one hardcoded global path map to a per-adapter contribution layered over a shared default. Each adapter declares its own path→type rules; no runtime-specific classification remains in core.
- **Read-side canonical content model.** A runtime-neutral vocabulary of canonical types and canonical paths (instruction/identity file, skill bundle, memory record, cron definition). Each adapter declares its **native→canonical** map — the read/index/export direction only.
- **Read-only Claude Code adapter** — the third, divergent runtime in the spanning set, validating the model.
- **Instruction files as first-class identity/config.** `AGENTS.md`, `CLAUDE.md`, and equivalents classify as the agent's declared identity/config rather than `other`.
- **Read-side conformance checks.** Fixtures classify correctly, `native→canonical` is stable, and the read/write blocklist + immutable paths are honored. (The write-direction half of conformance lands in V3.1.)
- **Distribution.** List vault in the MCP Registry so any MCP-aware runtime can mount it without bespoke setup — the read observability is the adoption surface.

**Out of scope for V2.6**

- `canonical→native` (the reverse map) and per-adapter write contracts — V3.1.
- Any runtime beyond the three-runtime spanning set — V3.2.
- Cross-runtime *translation* between irreconcilable shapes — V4.

**Done when**

- OpenClaw and Hermes are reimplemented through the new seam with no runtime-specific classification left in core.
- A Claude Code user points vault at their agent and sees its memory, skills, config, and instruction file classified in the looking-glass.
- The canonical model expresses all three runtimes with no per-runtime carve-out in core (the spike's pass condition, now permanent).
- Vault is listed in the MCP Registry.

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

## V3.1 — Adapter SDK: write-side and conformance

Goal: extend the V2.6 read-side foundation to the *write* direction and formalize the authoring contract, so an external contributor can ship a fully read/write adapter without touching vault core. V2.6 proved the canonical model on the read side against the three-runtime spanning set; this phase adds the reverse map, per-adapter write safety, and the conformance suite — together the bar that lets `agent-schema-v1` drop its provisional status, and the foundation cross-runtime translation (V4) builds on.

**Scope**

- **`canonical→native` reverse map.** Each adapter gains the import/write direction of the V2.6 map, so a canonical file can be materialized at the correct native path for that runtime.
- **Per-adapter write contracts.** The write path's frontmatter/format validation becomes per-adapter, so a write is rejected if it would produce a file the *target* runtime cannot parse (e.g. a `CLAUDE.md` in a shape Claude Code won't load). The OpenClaw and Hermes contracts from V2 become the first instances; the Claude Code adapter gains its write contract here.
- **Adapter SDK / authoring kit.** The `RuntimeAdapter` interface (`runtimeId`, `workspaceRoot`, `immutablePaths`, `listFiles()`) plus the V2.6 classification/native→canonical extension points and the write contract above, packaged and documented so a third party can author and ship an adapter without modifying core.
- **Conformance suite (full).** A runnable test suite an adapter author executes to prove an adapter is correct: it round-trips `native↔canonical` in **both** directions, honors the read/write blocklist and immutable paths, classifies its fixtures correctly, and refuses unsafe writes. (Extends V2.6's read-side checks with the write-direction half.) Passing it is the definition of a correct adapter.

**Out of scope for V3.1**

- Concrete adapters beyond the V2.6 spanning set (V3.2).
- Cross-runtime *translation* where two runtimes' shapes cannot be reconciled by the canonical model alone (V4). V3.1 completes the bidirectional neutral model; V4 handles the lossy mapping and degradation reporting on top of it.

**Done when**

- The spanning-set adapters (OpenClaw, Hermes, Claude Code) are full read/write through the SDK and pass the conformance suite.
- An external contributor can author and validate a read/write adapter against published docs plus the conformance suite, with zero changes to vault core — the standing condition for de-provisionalizing `agent-schema-v1`.

## V3.2 — Multi-runtime adapters (breadth)

Goal: extend coverage beyond the V2.6/V3.1 spanning set (OpenClaw, Hermes, Claude Code) to the broader set of runtimes people run. Built entirely on the V2.6 seam and the V3.1 SDK + conformance suite; adds no new core surface. This is where the per-adapter cost stays sublinear: each new adapter is "write fixtures, pass the suite," and adapters outside the core-supported reference set can be community-contributed.

**Scope**

- **Additional filesystem-workspace adapters** (state lives as files on disk): Codex CLI, Aider, Goose, OpenHands (local runtime). Each maps its workspace, instruction file, and skills/memory/session conventions to the canonical model. (Claude Code already landed in V2.6.)
- **Database-backed adapters** (state in an embedded DB): Cursor and similar SQLite-backed runtimes, following the Hermes pattern of projecting DB rows as synthetic, read-only entries.
- **Community-contributable.** Adapters beyond the core-supported reference set live as conformance-validated contributions; core supports the reference set, contributors own the long tail. The conformance suite is what makes this safe — a contributed adapter is "correct" exactly when it passes.
- Each adapter ships **read-only first** (observability); writes are enabled only where that adapter's V3.1 write contract is defined and safe.

**Sequencing note**

The read-only half of an adapter depends only on the V2.6 seam, not on the `.agent` format or hosted storage — so observability for a new runtime can be delivered ahead of the portability and storage phases when that serves adoption. The canonical *round-trip* (needed for export/import/translation) is what couples an adapter to V3 / V3.5a / V4.

**Out of scope for V3.2**

- Cloud/proprietary runtimes with no local state to mount (e.g. Devin) — these need an API integration, not a workspace adapter. Demand-gated, later.
- Importing an agent *across* these runtimes (V3.5a cross-instance round trip; V4 cross-runtime translation).

**Done when**

- At least one additional filesystem adapter (Codex / Aider / Goose / OpenHands) and the Cursor SQLite adapter pass the conformance suite and render in the looking-glass.
- A contributed adapter authored outside the core team passes the conformance suite — demonstrating the external-contribution path end to end.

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

Goal: import an agent across runtimes through explicit translators, and watch the file system change in real time. Builds directly on the bidirectional canonical content model (read side V2.6, write side V3.1) and the V3.2 adapters: most cross-runtime mapping is already handled by each adapter's native↔canonical map, so a translator only has to resolve what the neutral model *cannot* reconcile between two specific runtimes, degrading gracefully on the rest.

**Scope**

- Translator plugin interface: `RuntimeTranslator(from: RuntimeId, to: RuntimeId)`, operating over the canonical model. Each translator declares which file types it handles beyond the canonical mapping and degrades gracefully on the rest.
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

OpenClaw and Hermes ship together with vault, so until V2.6 this is mostly an internal coordination problem. From V2.6 on (the extensible seam + read-side canonical model, validated against a divergent third runtime), and completed at V3.1 (the write side + conformance suite), a new runtime joins by authoring an adapter against the published SDK and passing the conformance suite — no core changes — and the canonical content model is where the three requirements above are pinned down once, runtime-neutrally, rather than renegotiated per runtime. That coordination is owned by the vault project: changes to the canonical model or schema need a runtime impact review.

## Open decisions

These do not block V1 but need to be answered before V3:

- ~~**Bundle format**~~: **Decided 2026-05-29** — `.agent` (custom extension on a zip), spec named `agent-schema-v1`. Vault accepts both `.agent` and `.zip` on import. MIME type `application/vnd.vessel.agent+zip` to register post-V3.
- ~~**npm scope**~~: **Decided (v0.3.1)** — `@vesselofone/*` (matches the GitHub org), and **one published package**: `@vesselofone/vault` (CLI + servers + embedded UI + library + `./verify`).
- **License of contributed adapters**: do third-party adapters need to be MIT to live in this repo, or can they be in their own repos under their own licenses?
- **Marketplace topic name**: `agent-format` is the leading candidate for the GitHub topic that V4.5 surfaces; confirm before announcing.
