# agent-schema-v1

The interchange spec. This is what makes vault portable across runtimes: every adapter, every UI, every third-party tool reads and writes against this schema, not against any one runtime's filesystem conventions.

The spec is provisional in V1 (one repo controls all the adapters). It locks in V3, when the first third-party translator lands and changing the schema means coordinating with code we don't own.

## Versioning

- Current version: `agent-schema-v1` (this document).
- The version string travels in every export bundle's `manifest.json` and in `GET /vault/version`.
- Breaking changes bump to `v2`. Additive changes are allowed within `v1` (new optional frontmatter fields, new file-type values), with a `schemaMinor` bump in `GET /vault/version`.
- Adapters and translators declare which schema versions they support. Vault refuses to load an adapter declaring a version it does not understand.

## The bundle manifest

Every `.agent` bundle carries a `manifest.json`:

```jsonc
{
  "schema": "agent-schema-v1",
  "id": "a1b2c3d4-…",            // the agent's self-owned identity (see below)
  "sourceRuntime": "openclaw",
  "exportedAt": "2026-05-30T10:30:00Z",
  "contents": [
    { "path": "memory/SOUL.md", "sha256": "…" }
    // … one entry per bundled file
  ]
}
```

## Agent identity

The manifest's `id` is the agent's **self-owned identity** — a UUID minted once by vault, persisted with the agent's own files (so re-exports are stable), and carried verbatim in every bundle. Its properties define what "the same agent" means across a move:

- **Self-owned and decentralized.** Minted locally — no account, no central registry, no network call. UUIDs are collision-free by construction, so no authority is needed to issue them.
- **Stable across moves.** It survives export/import, runtime migrations, and device moves. This is the anchor that makes "the same agent, somewhere else" meaningful — without it, every move re-mints identity.
- **Distinct from two other IDs.** It is *not* the operational `agentId` (the local, path-derived key for `~/.vault/<agentId>/` state), and it is *not* a host's addressing alias (e.g. a `vesselofone.com/vault/<id>` slug). A host **maps** its alias to this `id`; it never issues it.
- **Not a name.** Vault deliberately does **not** run a registry of human-readable agent names — that needs uniqueness/governance/anti-squatting infrastructure (a service, not a sidecar). The `id` is an opaque UUID; pretty names, if ever, are a separate far-future decision.
- **Opaque, with an active `did:key` form.** Consumers MUST treat `id` as an opaque string and compare it verbatim — never parse it. As of V2.x vault mints a self-certifying [`did:key`](https://www.w3.org/TR/did-core/) per agent (an Ed25519 keypair held locally at `~/.vault/<agentId>/identity.key`, never exported), surfaced at `GET /vault/identity` / the `get_vault_identity` tool and used to sign the audit log. A `did:key` is derived deterministically from the public key, so it adds cryptographic proof-of-control *without* a registry, account, or network call — preserving every property above. The manifest `id` adopting this `did:key` (vs an older UUID) is a forward-compatible minor revision; both are valid opaque `id` values.

The `vault://` URI scheme (V5) uses this `id` as the authority for stable cross-host addressing.

## File types

Every file in a workspace is classified into exactly one type. Classification is deterministic given `(runtimeId, relPath, frontmatter)`.

| Type | Purpose | Carries identity? | In export bundle? |
|---|---|---|---|
| `memory` | Persistent facts the agent uses to shape responses (SOUL.md, memory banks, knowledge files) | Yes | Yes |
| `skill` | Installed capability bundles (SKILL.md + supporting files) | Yes | Yes |
| `session` | Conversation history, run logs, transcripts | No | **No** — too large, not identity |
| `canvas` | User-facing rendered artifacts the agent produced (documents, plans) | No | Optional (V3 `--include-canvas` flag) |
| `cron` | Scheduled tasks the agent runs | Yes | Yes |
| `config` | Runtime configuration touched by the user (model choice, channels, settings) | Yes | Yes |
| `other` | Unclassified files | No | No |

Files declared `other` are visible in the tree and searchable but receive no schema enforcement.

## What the bundle captures

The export bundle aims to hold the agent's *declarative identity* — the part that travels. The inclusion rule is one test:

> A file belongs in the bundle if it **deterministically shapes the agent's behavior**, is **user- or runtime-owned**, and is **safe and portable**.

That rule resolves the grey areas:

- **In:** `memory`, `skill`, `cron`, and `config` that shapes behavior (model choice, channels, settings, privacy rules, tool/MCP wiring). As the classifier matures, configuration that currently falls to `other` should be reclassified into `config` rather than silently dropped.
- **Out — secrets, always.** Credentials, API keys, tokens, `.env*`, and anything under `credentials/` are **never** written to a bundle, regardless of classification. Export captures *that* an integration exists, never its secret value. A portable file is assumed to be shared; a bundle that leaks a key is a breach. This is the export-side twin of the [import threat model](architecture.md#security-model).
- **Out — regenerable or non-identity:** the FTS index, caches, SQLite WAL/SHM sidecars, and `session` history (runtime history, not identity).

**Runtime-specific configuration** that does shape behavior but only means something to one runtime goes in the `metadata.<runtimeId>` block (see the [frontmatter contract](#frontmatter-contract), rule 4), not in the portable body. This keeps same-runtime restore lossless while keeping cross-runtime honest: a translator handles or explicitly declines the namespaced block instead of pretending it ported.

## Frontmatter contract

Every recognized file *should* start with YAML frontmatter:

```yaml
---
type: memory                  # required — must match the type the classifier infers
description: "One-line human description of this file"   # required
provenance:                   # optional
  source: "user-edit" | "agent-write" | "import" | "seed"
  at: "2026-05-28T10:30:00Z"
consumes: ["vault://self/memory/USER.md"]    # optional, V4+
produces: []                                  # optional, V4+
metadata:                     # optional, runtime-specific
  openclaw: { ... }
  hermes: { ... }
---
```

Rules:

1. The `type` declared in frontmatter must match what the classifier infers from path. `type` need **not** appear in frontmatter — the classifier owns it — but if present it must match. Mismatch = warning, not failure in V1 (the classifier wins); V2 returns a structured error on `write_vault_file`.
2. `description` is required for files in the export bundle. **On write** (`write_vault_file`), `description` is required for the contract types (`memory`, `skill`, `cron`) — an explicit description powers the looking-glass cards and search. **At read/index time**, if `description` is absent vault auto-derives one from the first prose paragraph; this is a read-time convenience for files vault did not author and does not relax the write contract.
3. `provenance.source` is the only frontmatter field vault writes on its own. All other fields are caller-owned.
4. `metadata.<runtimeId>` is the escape hatch for runtime-specific fields that should not leak into the schema. Vault round-trips it verbatim and does not validate it.
5. Unknown top-level fields are preserved on round-trip. Vault never strips data it does not understand.

## Per-type contracts

### `memory`

Files that the runtime loads into the agent's context to shape behavior.

- **Path convention**: any of `SOUL.md`, `AGENTS.md`, `IDENTITY.md`, `USER.md`, `BOOTSTRAP.md`, `HEARTBEAT.md`, or anything under `memory/` or `bank/`.
- **Frontmatter — required on write**: `description`. (`type` is inferred from path; if present it must match — rule 1.)
- **Frontmatter — recommended**: `provenance`.
- **Content**: markdown.

### `skill`

Installable capabilities. Each skill is a directory with a `SKILL.md` plus supporting files.

- **Path convention**: `skills/<skill-name>/SKILL.md` and siblings.
- **Frontmatter — required on write**: `description`, `name` (matches directory name), `metadata.<runtimeId>.requires` (object), `metadata.<runtimeId>.install` (array). (`type` is inferred from path; if present it must match.)
- **Content**: markdown, often with a system-prompt fragment.
- **Cross-runtime status**: in V4+, only the prose + required + description port across runtimes by default. The `metadata.<runtimeId>` block is honored by the matching runtime and ignored by others. A translator may rewrite the metadata block; without one, the import is reported as "skill metadata declined."

### `session`

Conversation history, generated by the runtime, not by the user.

- **Path convention**: under `sessions/` or `.openclaw/sessions/` or any path the adapter labels session.
- **Frontmatter**: optional. Sessions are usually JSON or JSONL, no frontmatter.
- **Excluded from export bundles** by default.

### `canvas`

Things the agent produced for the user — a written brief, a plan, a generated doc.

- **Path convention**: under `canvas/` or `outputs/`.
- **Frontmatter — recommended**: `type`, `description`, `provenance` with `source: "agent-write"`.
- **Round-trip**: not in export by default; opt-in via `--include-canvas`.

### `cron`

Scheduled tasks.

- **Path convention**: under `cron/` or a runtime-specific schedule directory.
- **Frontmatter — required on write**: `description`, `schedule` (cron expression). (`type` is inferred from path; if present it must match.)
- **Content**: free-form instructions for what the agent should do when the schedule fires.

### `config`

User-touched configuration.

- **Path convention**: top-level `openclaw.json`, `hermes.json`, or under `config/`.
- **Frontmatter**: usually absent (config files are JSON/YAML, not markdown).
- **Schema**: vault delegates validation to the runtime; it round-trips bytes.

### `other`

Anything that did not match a rule above. Visible in `get_vault_tree` and searchable, but excluded from export and not subject to frontmatter validation.

## Path conventions

Paths in vault are always relative to `workspaceRoot`, POSIX-style, no leading slash:

```
memory/SOUL.md
skills/web-search/SKILL.md
cron/daily-summary.md
config/openclaw.json
```

Adapters that organize files differently on disk (Hermes's flat directory, for example) must produce paths that match this convention. The on-disk path may differ; the vault path is canonical.

## Round-trip guarantees

Vault makes one promise: a file exported from a workspace and re-imported into a workspace served by the same runtime ends up byte-identical to the original, including unknown frontmatter fields. Export/import copies files verbatim, so this holds.

One caveat applies only to *deliberate frontmatter edits* (`add_frontmatter` and the structured editors): those re-serialize the frontmatter block as canonical YAML, so untouched fields may come back re-quoted or re-spaced. The body is preserved verbatim and no field data is lost (unknown fields round-trip), but the frontmatter block itself is not guaranteed byte-identical after such an edit. This does not affect export/import, which never rewrites the block.

Cross-runtime round-trips have no byte-identity guarantee. The translator may rewrite frontmatter, paths, or content. What is guaranteed is that the translator declares per-file what it touched, and the import UI surfaces that.

## Mapping examples

### OpenClaw → agent-schema-v1

The OpenClawAdapter exposes file paths relative to the workspace root (typically `~/.openclaw/`). Paths are not rewritten — the classifier recognizes both the current OpenClaw layout and the older root-files convention.

**Current OpenClaw layout** (verified against a live vessel, 2026-05-29):

| Vault path | Type | Notes |
|---|---|---|
| `canvas/<file>` | `canvas` | Agent-generated artifacts |
| `identity/<file>` | `memory` | Agent identity files |
| `memory/<file>` | `memory` | Working memory store (SQLite or files) |
| `openclaw.json` | `config` | Root runtime config |
| `privacy/<file>` | `config` | PII rules and similar |
| `tasks/runs.<ext>` | `session` | Task execution history |
| `tasks/scheduled/<file>` | `cron` | Scheduled task definitions |
| `logs/<file>` | `other` | Operational logs (not identity) |
| `update-check.json`, other unknown root JSON | `other` | System metadata |

**Older OpenClaw convention** (still recognized — common in legacy workspaces and Skill Packs):

| Vault path | Type |
|---|---|
| `SOUL.md`, `AGENTS.md`, `IDENTITY.md`, `USER.md`, `HEARTBEAT.md`, `BOOTSTRAP.md`, `TOOLS.md` | `memory` |
| `bank/<file>` | `memory` |
| `skills/<name>/SKILL.md` + siblings | `skill` |
| `sessions/<file>` | `session` |
| `cron/<file>`, `schedules/<file>` | `cron` |
| `.openclaw/<file>`, `config/<file>`, `settings/<file>` | `config` |

### Hermes → agent-schema-v1

The HermesAdapter exposes both real files and a synthetic `db/memories.jsonl` view of the Hermes SQLite `memories` table.

| Hermes source | Vault path | Type |
|---|---|---|
| `memory/<file>` | `memory/<file>` | `memory` |
| Hermes SQLite `memories` table | synthetic `db/memories.jsonl` | `memory` |
| `skills/<name>/SKILL.md` | `skills/<name>/SKILL.md` | `skill` |
| `hermes.json` (root) | `hermes.json` | `config` |
| `.hermes/<file>` | `.hermes/<file>` | `config` |

The synthetic-file pattern (SQLite → JSONL view) is the recommended way to expose non-file state through vault without changing the underlying storage.

### Other recognized root config files

To support multi-runtime hosts (and future runtimes), the following root JSON files are classified as `config` by default:

`openclaw.json`, `hermes.json`, `vessel.json`, `claude.json`, `mcp.json`

A future runtime adding its own root config should add its filename to this list, or use a `config/` subdirectory.

## Stability commitments

Until V3 ships, the following may change without a major version bump:

- The set of `FileType` values may grow (additive only). A `feedback` type — comments on an artifact, stored as workspace files — is planned for the collaboration phase (V2.5); whether it is included in the export bundle or excluded as transient (like `session`) is still open.
- The frontmatter contract per type may add optional fields.
- Adapter classification rules may refine (a file currently `other` may be reclassified into a known type).

Once V3 ships and the first third-party translator is in the wild, the only changes allowed within `v1` are: new optional frontmatter fields, new optional file types. Anything else bumps to `agent-schema-v2`.
