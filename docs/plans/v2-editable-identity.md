# V2 — Editable Identity: Implementation Plan

> **Status (current):** ✅ **M1–M6 complete and merged** (#28 write core · #29 conditional writes/hashing · #30 validation · #31 audit log · #32 HTTP routes · #33 UI editors). All milestones are covered by automated tests (unit + `scripts/verify-v2.mjs` e2e + CI green). **⚠️ Manual end-to-end verification is still pending** — the editors have not yet been exercised in a real browser or against a live agent. The sections below are the original build plan, retained for reference.

> **How to use this plan (new session, start here).**
> This is the self-contained build+test plan for vault's V2 phase. You can pick it up cold.
> 1. Read the context anchors below first, then this plan top to bottom.
> 2. Build in milestone order (M1→M6); each milestone is independently shippable and testable. Open one PR per milestone (or per 1–2 milestones), squash-merge after CI + review, per the repo's convention.
> 3. The PRD is the authority on *scope*; this plan is the authority on *sequence and tests*. If they conflict, re-read the PRD V2 section and reconcile.
> 4. Resolve each "Open decision" (§5) as you reach it — recommended defaults are given.
>
> **Context anchors (read before coding):**
> - `docs/prd.md` → **V2 — Editable identity** (scope authority; now "collaboration-aware") and **V2.5 — Collaboration (gated)** (why V2's write layer must be collaboration-aware).
> - `docs/vision.md` → the *editable* pillar; "What vault is / is not".
> - `docs/architecture.md` → **Security model**, **Auth**, **Storage**, **Vault adapts to runtimes**, **Vault and Vessel: one-directional coupling**, **Bundle-import threat model** (for the body-size/validate-before-act mindset).
> - `docs/agent-format.md` → frontmatter contract, per-type rules, no-secrets-on-export, the planned `feedback` type.
> - Code to mirror: `packages/vault-index/src/{index.ts,fts.ts,frontmatter.ts,types.ts,adapters/*}`, `packages/vault-mcp/src/{server.ts,cli.ts,auth.ts,ui.ts}`, `packages/vault-ui-react/src/*`, existing `*.test.ts(x)`, `scripts/verify-p1.mjs`, `docker/Dockerfile`, `.github/workflows/{ci.yml,release.yml}`, `vitest.config.ts`.
> - Decisions already settled this planning session (do not re-litigate): comments are deferred/gated (not in V2); V2 must ship **conditional writes** + **actor-aware audit** so V2.5 drops in with no rework; writes are **opt-in**, read-only stays default; the filesystem is the only cross-runtime interface ("vault adapts to runtimes").

---

## 1. Overview & goals

V2 delivers the **"editable"** pillar of the vault thesis (`docs/vision.md`): the same person who can *see* their agent's files can *change* them in human terms, without learning the runtime, and have the agent reflect the change. V1/V1.1 made the workspace observable (read-only MCP + HTTP + embedded UI + React component). V2 adds the **write path**, with guardrails.

The PRD (`docs/prd.md` → "V2 — Editable identity") is the authority on scope and mandates that V2 be built **collaboration-aware**: the write layer is the substrate V2.5 (comments-as-files) drops onto with no rework. Two design consequences flow from this and must be honored throughout:

- **Actor distinction is recorded from day one** (`human | agent`), even though V2 has no comments yet — because V2.5's feedback files need to know who did what.
- **Conditional writes (optimistic concurrency)** ship in V2, not later — because the human-vs-agent clobber case becomes common the moment collaboration lands.

Everything is built so that the standalone sidecar still delivers its full value with Vessel switched off (`docs/architecture.md` → "Vault and Vessel: one-directional coupling").

## 2. Guiding constraints / invariants

These are load-bearing. Each milestone below calls out where it enforces them.

1. **Workspace is the source of truth.** Writes land only in the workspace vault was pointed at, plus vault's own `~/.vault/<agentId>/` for index + audit. Nowhere else. Removability stays `rm -rf ~/.vault/` + stop process (`architecture.md` → Storage).
2. **No secrets, ever.** No secret is written or echoed. The **write blocklist** is enforced on *both* transports (MCP stdio + HTTP) and mirrors the read blocklist plus `.openclaw/`, `.hermes/`, and adapter-declared immutable paths.
3. **Read-only is the default.** Writes are refused unless explicitly opted in. The Docker `:ro` mount stays the default.
4. **Path-traversal safety.** Reuse and harden the existing resolution; a write path that escapes `workspaceRoot` is rejected before any I/O.
5. **Vault adapts to runtimes.** Zero runtime-side changes. The filesystem is the only interface.
6. **Index freshness after write.** After a successful write, the next read reflects it — the write invalidates the indexer's stale window so `staleMs` cannot serve a pre-write cache.
7. **Tamper-evident audit.** Every write appends an HMAC-chained audit entry; tampering is detected on next read (`architecture.md` → Security model).

## 3. Milestones

Each milestone is independently shippable and independently testable. Recommended order: M1 → M2 → M3 → M4 → M5 → M6. M1–M4 are pure `vault-index` + a thin server seam; M5 wires HTTP; M6 is UI. (M5 can technically interleave with M2–M4, but sequencing it after keeps each HTTP route landing with its full backend behavior.)

A key architectural decision up front: **the write logic lives in `@vessel/vault-index`, not in the server.** Both transports (MCP `server.ts` and HTTP `server.ts`) must invoke the same write function, exactly as they share the read indexer today ("Both transports invoke the same indexer functions. There is no second source of truth." — `architecture.md`). So the core is a new `VaultWriter` class (or methods on `VaultIndexer`) in `vault-index`; the server files are thin adapters.

---

### M1 — Backend write core + blocklist + writable opt-in

**Goal:** a single `VaultWriter.write(path, content, opts)` that resolves safely, enforces the write blocklist, refuses when not writable, persists the file, and refreshes the index. No conditional writes, no validation, no audit yet (stubs/hooks left for M2–M4).

**Files to add:**

- `packages/vault-index/src/writer.ts` — new. The write core.
  - `export class VaultWriter` constructed with `(indexer: VaultIndexer, adapter: RuntimeAdapter, opts: WriterOptions)`.
  - `WriterOptions { writable: boolean; immutablePaths?: readonly string[]; auditDir?: string; hmacKey?: Buffer }` (audit/hmac fields unused until M4).
  - `async write(relPath: string, content: string, ctx: WriteContext): Promise<WriteResult>`
  - `WriteContext { actor: 'human' | 'agent'; reason?: string; baseHash?: string }` (baseHash used in M2).
  - `WriteResult { path: string; afterHash: string; bytesWritten: number }`.
  - Throws typed errors (see error model below).
- `packages/vault-index/src/errors.ts` — new. A small structured-error hierarchy so both transports map them to status codes / `isError` consistently:
  - `class VaultWriteError extends Error { code: WriteErrorCode; httpStatus: number; details?: unknown }`
  - `type WriteErrorCode = 'not_writable' | 'blocked' | 'path_traversal' | 'precondition_failed' | 'validation_failed' | 'not_found' | 'io_error'`.
  - HTTP status map: `not_writable→403`, `blocked→403`, `path_traversal→400`, `precondition_failed→409`, `validation_failed→422`, `not_found→404`, `io_error→500`.
- `packages/vault-index/src/paths.ts` — new (extract + extend). A shared, tested path-resolution + blocklist module used by BOTH read and write so the two transports and the read path converge on one implementation.
  - `resolveWorkspacePath(workspaceRoot, relPath): string` — joins, `path.resolve`, and asserts the result stays within `workspaceRoot` (string-prefix check against `workspaceRoot + path.sep`); throws `VaultWriteError('path_traversal')` on escape. This fixes the current weakness where `server.ts` relies on `idx.entries.find` (a non-existent traversal target just 404s today — fine for read, insufficient for write, which must reject *before* touching disk).
  - `isReadBlocked(relPath): boolean` — the existing read blocklist (`.env*`, `credentials/`), moved here verbatim from `server.ts`'s `isBlocked`.
  - `isWriteBlocked(relPath, immutablePaths): boolean` — read blocklist PLUS `.openclaw/`, `.hermes/`, plus any adapter-declared immutable prefixes.

**Files to modify:**

- `packages/vault-index/src/types.ts` — extend `RuntimeAdapter` with an optional declaration of immutable paths:
  - `readonly immutablePaths?: readonly string[];` (e.g. OpenClaw declares `['.openclaw', 'tasks/runs']`-style prefixes; Hermes declares `['.hermes']`). This is how "anywhere the adapter declares immutable" (PRD) is realized without core changes per runtime — it's a per-adapter constant. Document the contract near the interface and in `agent-format.md`/`architecture.md`'s Adapter contract section.
- `packages/vault-index/src/adapters/openclaw.ts`, `adapters/hermes.ts` — add the `immutablePaths` constant to each. (OpenClaw: `.openclaw`, session/run dirs; Hermes: `.hermes`, the synthetic `db/memories.jsonl` is non-writable because its `absPath` is `__sqlite__:` — guard that explicitly.)
- `packages/vault-index/src/index.ts` — export `VaultWriter`, `VaultWriteError`, the `paths.ts` helpers, and `WriteContext`/`WriteResult` types. Add a method to `VaultIndexer` to invalidate the cache after a write: `markStale(): void { this.indexedAt = 0; }` (cheapest correct option — next `getIndex()` rebuilds). Alternatively `write()` calls `indexer.rebuild()` directly; prefer `markStale()` so a burst of writes does not trigger N full rebuilds, with the next read paying for one. **Decision: invalidate, don't eager-rebuild** (see Open Decisions).

**Writable opt-in design:**

- New flag `--writable` and env `VAULT_WRITABLE` (truthy: `1`/`true`). Default **false**.
- Plumbed in `packages/vault-mcp/src/cli.ts`: `const writable = flags['writable'] === 'true' || process.env['VAULT_WRITABLE'] === 'true' || process.env['VAULT_WRITABLE'] === '1';` Pass into both `VaultServerConfig` (for stdio) and `HttpServerOptions` (for HTTP).
- Docker interaction: the image keeps the `:ro` mount default. Enabling writes is a **two-part deliberate act** — the operator must (a) mount the workspace read-write (`:rw` in compose) *and* (b) set `VAULT_WRITABLE=true`. If `VAULT_WRITABLE=true` but the mount is `:ro`, the actual write `fs.writeFileSync` fails with `EACCES` → mapped to `io_error` with a clear message ("workspace appears read-only; mount it :rw to enable writes"). Document this in `docker/docker-compose-fragment.yaml` (a commented opt-in block) and `docs/deployment.md`.
- When `writable` is false, every write entrypoint returns `not_writable` (403 / MCP `isError`) **before** resolving the path — fail fast, leak nothing.

**Server seam (minimal in M1; routes come in M5):**

- `packages/vault-mcp/src/server.ts` — add `writable` and (later) audit/hmac fields to `VaultServerConfig` and `HttpServerOptions`. Construct a `VaultWriter` alongside the `VaultIndexer` in both `createVaultServer` and `createHttpServer`. Replace the local `BLOCKED_PATHS`/`isBlocked` with imports from `@vessel/vault-index`'s `paths.ts` (single source of truth — invariant #2/#4). The MCP `write_vault_file` tool and HTTP `PUT /vault/file` are registered in M2/M5 respectively, but the wiring scaffolding lands here.

**Tests (M1):**

- `packages/vault-index/src/paths.test.ts` (new) — unit:
  - `resolveWorkspacePath` rejects `../`, absolute paths, `..%2f`-decoded, symlink-style escapes; accepts normal nested paths.
  - `isWriteBlocked` blocks `.env`, `.env.local`, `credentials/x`, `.openclaw/y`, `.hermes/z`, adapter `immutablePaths`; allows `memory/SOUL.md`, `skills/x/SKILL.md`.
- `packages/vault-index/src/writer.test.ts` (new) — unit, mirrors `index.test.ts` tmpdir style:
  - write to a tmp workspace actually changes the file on disk; `afterHash` matches recomputed sha256.
  - `writable: false` → throws `VaultWriteError('not_writable')`, file unchanged.
  - blocked path → `VaultWriteError('blocked')`, no file created.
  - traversal path → `VaultWriteError('path_traversal')`, nothing written outside root.
  - after a write, `indexer.getIndex()` reflects the new/changed file (freshness invariant #6) — assert by writing then reading the tree within the stale window and seeing the new entry.

---

### M2 — Conditional writes (optimistic concurrency) + hashing

**Goal:** a write may carry the base content hash it was edited from; the server rejects with `precondition_failed` (HTTP 409) if the file changed underneath. Define the hash, surface it on reads, register `write_vault_file`.

**Hash definition (decide & document):**

- **sha256 over the exact file bytes** (`crypto.createHash('sha256').update(buf).digest('hex')`), prefixed scheme-tagged: returned as `"sha256:<hex>"`. Tagging future-proofs the algorithm and makes the wire value self-describing.
- For a *new* file (does not exist yet), the conditional-write contract is: client sends `baseHash` omitted → create-if-absent; client sends `baseHash: "sha256:..."` for a file that does not exist → `precondition_failed` (someone deleted it / it never existed). Sending a baseHash for an existing file whose current hash differs → `precondition_failed`.
- **How the client obtains it:** add `hash` to read responses. This is the critical UI-flow enabler.

**Files to add:**

- `packages/vault-index/src/hash.ts` (new) — `export function hashContent(buf: Buffer | string): string` returning `"sha256:<hex>"`, and `export function hashesEqual(a, b)`.

**Files to modify:**

- `packages/vault-index/src/writer.ts` — in `write()`, after resolve+blocklist+writable checks: if `ctx.baseHash` provided, read current file (if any), compute current hash, compare; mismatch (or file-missing-but-baseHash-present) → `VaultWriteError('precondition_failed', { currentHash })`. Then write, return `afterHash`.
- `packages/vault-index/src/index.ts` — `readText`/file responses: expose a `readWithHash(relPath): { content: string; hash: string } | null` helper (so the server can attach the hash without re-reading). Optionally add `hash` to `VaultEntry` at index time — **decision: compute hash lazily on file read, not on every index entry** (hashing every file on every rebuild is wasteful; the read path already reads the file). Keep `VaultEntry` lean.
- `packages/vault-mcp/src/server.ts`:
  - Add `hash` to the read responses: MCP `read_vault_file` (text branch) and HTTP `GET /vault/file` JSON now include `hash: "sha256:..."`. This is additive and backward-compatible.
  - Register the MCP **`write_vault_file(path, content, baseHash?, reason?)`** tool. Zod schema: `{ path: z.string(), content: z.string(), baseHash: z.string().optional(), reason: z.string().optional() }`. Actor for MCP stdio = **`agent`** (see M4 actor rule). On `VaultWriteError`, return `{ content: [{ type: 'text', text: JSON.stringify({ error: code, ...details }) }], isError: true }`.

**Tests (M2):**

- `writer.test.ts` extend:
  - write with correct `baseHash` succeeds; with stale `baseHash` → `precondition_failed` and file unchanged; with `baseHash` on missing file → `precondition_failed`; create new file with no `baseHash` succeeds.
- `hash.test.ts` (new) — deterministic hash, scheme prefix, equality.
- MCP e2e: extend `scripts/verify-p1.mjs` pattern in a new `scripts/verify-v2.mjs` (see cross-cutting section) — call `write_vault_file`, then `read_vault_file` and assert the hash round-trips and content changed; second write with the old hash returns `isError` with `precondition_failed`.

---

### M3 — Schema-driven validation on write

**Goal:** validate frontmatter against the type's contract from `agent-format.md`; reject invalid writes with a **structured error pointing at the offending field**. Provide the standalone `validate_vault_file` tool.

**Design:** validation is type-driven. The classifier (`inferType`) already maps path → `FileType`. For the write target, infer the type, parse frontmatter, validate against a per-type zod schema. Per `agent-format.md` rule 1, a `type` frontmatter field that mismatches the classifier is now a **structured error on write** (V1 only warned). Unknown top-level fields are preserved (rule 5) — validation must be non-stripping (`.passthrough()` semantics).

**Files to add:**

- `packages/vault-index/src/schemas.ts` (new) — per-type zod schemas derived from `agent-format.md` "Per-type contracts":
  - base: `{ type: z.enum(FILE_TYPES), description: z.string().min(1) }` + passthrough.
  - `memory`: type+description required.
  - `skill`: type+description+`name` required; `metadata.<runtimeId>.requires` (object) + `metadata.<runtimeId>.install` (array) required. Note the current `parseFrontmatter` is line-based and does NOT parse nested `metadata.openclaw.install`; M3 must upgrade frontmatter parsing to real YAML (js-yaml is already a dependency of vault-index but unused) to validate nested fields. **Decision: swap `frontmatter.ts` internals to `js-yaml` for parsing AND serializing** (keeps nested structures, arrays, round-trips unknown fields), preserving the existing exported function signatures so nothing downstream breaks. Add tests proving round-trip of nested/unknown fields.
  - `cron`: type+description+`schedule` (string) required.
  - `canvas`, `config`, `session`, `other`: lenient (config/session/other carry no frontmatter requirement; `agent-format.md`).
  - `export function validateFrontmatter(type, fm): { ok: true } | { ok: false; field: string; message: string }` — returns the **first offending field path** (e.g. `metadata.openclaw.install`) by walking zod's `error.issues[0].path`.
- `packages/vault-index/src/validate.ts` (new) — `export function validateVaultFile(relPath, content): ValidationReport`. Infers type, parses frontmatter, runs `validateFrontmatter`, also flags classifier/`type`-field mismatch. `ValidationReport { valid: boolean; type: FileType; issues: Array<{ field: string; message: string }> }`.

**Files to modify:**

- `packages/vault-index/src/frontmatter.ts` — re-implement `parseFrontmatter`/`serializeFrontmatter`/`mergeFrontmatter` on `js-yaml` (load/dump the block between `---` fences); keep signatures. Guard: only treat YAML map results as frontmatter; preserve body verbatim.
- `packages/vault-index/src/writer.ts` — before persisting, call `validateVaultFile`; if invalid and the type is one with a contract, throw `VaultWriteError('validation_failed', { issues })`. **Validation applies to markdown/identity types**; `config`/`other`/`session` (byte round-trip) are not blocked.
- `packages/vault-mcp/src/server.ts` — register MCP **`validate_vault_file(path)`** tool and (M5) `POST` validation surfacing. `validate_vault_file` validates the file *currently on disk* (read-only, no writable opt-in needed — it's a read operation).
- `packages/vault-index/src/index.ts` — export `validateVaultFile`, `validateFrontmatter`, schemas.

**Tests (M3):**

- `validate.test.ts` (new): valid `memory`/`skill`/`cron` pass; skill missing `name` → issue at field `name`; skill missing `metadata.openclaw.install` → issue at that nested path; cron missing `schedule` → field `schedule`; `type:` mismatch with classifier → mismatch issue. Unknown top-level field preserved (not an issue).
- `frontmatter.test.ts` (new or extend): nested `metadata`, arrays, and unknown fields round-trip byte-stably through parse→serialize; `mergeFrontmatter` preserves unknown keys (agent-format rule 5).
- `writer.test.ts` extend: writing a SKILL.md with bad frontmatter → `validation_failed` with the offending field; file unchanged; a valid write succeeds.

---

### M4 — Actor-aware, tamper-evident audit log

**Goal:** append-only audit entry per successful write, HMAC-chained for tamper detection, exposed at `GET /vault/audit`, stored under `~/.vault/<agentId>/audit.log` (`architecture.md` → Storage).

**Actor identity rule (make explicit, per PRD):**

- **MCP over stdio → `actor: 'agent'`.** Stdio is process-local, spawned by the runtime/agent; there is no human bearer token. (`architecture.md` Transports: stdio "Agent runtimes…no auth required".)
- **HTTP with bearer token → `actor: 'human'`.** The HTTP surface is the UI/Studio/curl path a person drives.
- This is a **default mapping**, encoded in the server seam (MCP tool passes `actor:'agent'`, HTTP route passes `actor:'human'`), not in `VaultWriter` (which takes `actor` in `WriteContext`). This keeps the door open for V2.5 to pass richer actor info (e.g. a per-comment author) without touching the writer. Document the rule in `architecture.md`.

**Audit entry shape** (matches PRD): `{ seq, actor: 'human'|'agent', when: ISO8601, path, beforeHash, afterHash, reason?, prevChainHmac, chainHmac }`.

**HMAC chain:** `chainHmac = HMAC-SHA256(hmacKey, prevChainHmac + canonicalJSON(entry-without-chainHmac))`. First entry's `prevChainHmac` is a fixed genesis constant. Detection-on-read recomputes the chain and flags the first break.

**HMAC key source:** persisted per agent at `~/.vault/<agentId>/audit.key` (0600), generated on first write if absent (mirrors `auth.ts`'s token persistence pattern exactly). Overridable via `VAULT_AUDIT_KEY` env. Document: the key never leaves the host; it makes tampering by anyone without the key detectable.

**Files to add:**

- `packages/vault-index/src/audit.ts` (new):
  - `class AuditLog` constructed with `(auditDir, hmacKey)`.
  - `append(entry): AuditEntry` — reads last line for `prevChainHmac`, computes `chainHmac`, appends one JSON line (JSONL, append-only with `fs.appendFileSync`). `seq` is monotonic (last seq + 1).
  - `read(opts?): { entries: AuditEntry[]; tamperedAt: number | null }` — parses, recomputes the chain, returns entries plus the seq where the chain first breaks (or `null` if intact). Detection-on-read (invariant #7).
  - `loadOrCreateKey(auditDir): Buffer` helper (genesis on first use).

**Files to modify:**

- `packages/vault-index/src/writer.ts` — after a successful write, compute `beforeHash` (pre-write content hash, or genesis for new file) and `afterHash`, and `audit.append(...)`. Audit append failure must NOT corrupt the (already-written) file — log loudly, but the write succeeded; or **decision: append audit BEFORE the byte write is acknowledged but AFTER it lands**, accepting that a crash between write and audit is a rare, logged inconsistency. (See Open Decisions for the alternative ordering.)
- `packages/vault-mcp/src/server.ts` — construct `AuditLog` with `stateDirForAgent(agentId)` (reuse `auth.ts`'s `stateDirForAgent`) and the loaded key; pass into `VaultWriter`. Add **`GET /vault/audit`** route (M5) returning `{ entries, tampered: boolean, tamperedAt }`. No MCP audit tool required by PRD (HTTP-only `GET /vault/audit`), but optionally add a `read_vault_audit` MCP tool for symmetry — **out of scope unless cheap**.
- `packages/vault-mcp/src/auth.ts` — `stateDirForAgent` is already exported; reuse it. Optionally add `loadOrCreateAuditKey` here next to `resolveAuthToken` for locality, or keep it in `audit.ts`. **Decision: keep key logic in `audit.ts`** so `vault-index` stays self-contained (it must not depend on `vault-mcp`).

**Tests (M4):**

- `audit.test.ts` (new): append N entries → `read` returns them in order with intact chain (`tamperedAt: null`); manually corrupt one line's `path` → `read` flags the right `tamperedAt`; truncating/removing a middle line is detected; actor + before/after hashes recorded correctly.
- `writer.test.ts` extend: a successful write produces exactly one audit entry with correct `actor` (passed through `WriteContext`), `beforeHash`/`afterHash`, and `reason`; a rejected write (blocked/precondition/validation) produces **no** audit entry.

---

### M5 — HTTP routes (PUT /vault/file, POST /vault/frontmatter, GET /vault/audit)

**Goal:** mirror the existing REST/auth/CORS patterns in `server.ts` for the write surface. This is mostly wiring M1–M4 into HTTP.

**Files to modify:**

- `packages/vault-mcp/src/server.ts`:
  - **CORS:** extend `Access-Control-Allow-Methods` to include `PUT` (currently `GET, POST, OPTIONS`). Preflight already handled generically.
  - Add a JSON body reader helper (stream `req` → parse JSON, cap body size, e.g. 5 MB, to avoid memory abuse — mirrors the import threat model's "cap before reading" spirit even though this isn't a bundle).
  - **`PUT /vault/file`** — auth required (existing bearer check applies; it runs before route dispatch). Body `{ path, content, baseHash? , reason? }`. Calls `writer.write(path, content, { actor: 'human', baseHash, reason })`. Maps `VaultWriteError.httpStatus` → response with `{ error: code, ...details }`. On success: `200 { path, hash: afterHash }`. Returns `403 not_writable` when the server is not writable.
  - **`POST /vault/frontmatter`** — body `{ path, fields }`. Reads current content (with hash for optimistic concurrency — accept optional `baseHash`), `mergeFrontmatter(content, fields)`, then routes through `writer.write` (so blocklist, validation, audit, conditional-write all apply uniformly). This guarantees `add_frontmatter` cannot bypass any guardrail. `200 { path, hash }`.
  - **`GET /vault/audit`** — auth required. Returns `{ entries, tampered, tamperedAt }`. Optional query `?limit=&actor=&path=` filters (V4 adds richer filters; keep V2 minimal — `limit` only is fine).
  - Add `hash` to `GET /vault/file` response (done in M2 if not already).
- MCP tool `add_frontmatter(path, fields, baseHash?)` registered (was deferred): same merge-then-write path, `actor:'agent'`.

**Tests (M5):** extend `packages/vault-mcp/src/server.test.ts` (mirrors its existing describe-block structure), constructing the server with `writable: true` (and a separate block with `writable: false`):

- `PUT /vault/file` with valid token + writable → 200, file on disk changed, response carries `hash`.
- `PUT` when `writable: false` → 403 `not_writable`, file unchanged.
- `PUT` without token → 401 (auth runs first).
- `PUT` to `.env`/`credentials/`/`.openclaw/` → 403 `blocked`.
- `PUT` with stale `baseHash` → 409 `precondition_failed`.
- `PUT` SKILL.md with invalid frontmatter → 422 `validation_failed` with offending field.
- `PUT` traversal path → 400 `path_traversal`.
- `POST /vault/frontmatter` merges fields, preserves unknown frontmatter, re-validates.
- After a `PUT`, `GET /vault/tree`/`GET /vault/file` reflect the change (freshness, invariant #6).
- `GET /vault/audit` after a write returns the entry with `actor: 'human'`, `tampered: false`.
- CORS: `OPTIONS` preflight advertises `PUT`.

---

### M6 — UI structured editors (embedded `ui.ts` + React `VaultCard`)

**Goal:** structured editors for the two highest-traffic types — `memory` (SOUL.md key-value cards) and `skill` (name/description/install form) — with the conditional-write/hash flow, validation-error display, coexisting with live polling.

**Shared UX contract (both UIs):**

- A file view gains an **Edit** affordance (only shown when the server is writable — UI queries a capability; add `writable: boolean` to `GET /health` or `GET /vault/version` so the UI can hide Edit when writes are disabled). **Decision: add `writable` to `/health`** (public, already polled by the UI's `checkConnection`).
- On Edit, the UI uses the `hash` returned by `GET /vault/file` as the `baseHash`. On Save, it `PUT`s `{ path, content, baseHash }`.
- **Conflict (409):** show "This file changed since you opened it — reload to see the latest, then re-apply your edit." Offer a Reload button (re-fetches content+hash). No auto-merge (out of scope).
- **Validation (422):** render the structured error inline next to the offending field (`issues[].field` → highlight; `issues[].message` → text).
- **Coexistence with live polling:** while a file is **in edit mode**, suspend the redraw-on-poll for that file (the poll already only redraws on signature change; extend it to skip redrawing the open editor's content so it doesn't clobber unsaved input). The sidebar tree may still update.

**`memory` editor (SOUL.md key-value cards):** parse frontmatter into editable key/value cards + a body textarea. Save serializes via the same `mergeFrontmatter` contract server-side (UI sends full content; server validates).

**`skill` editor:** form with `name`, `description`, and `install` (array → list editor) bound to `metadata.<runtime>.install`; plus body textarea.

**Files to modify:**

- `packages/vault-mcp/src/ui.ts` — the embedded vanilla UI. Add: an Edit button in the viewer (gated on `writable` from `/health`); an editor mode rendering type-specific forms for `memory` and `skill` (fall back to a raw-textarea editor for other writable types); the save flow (`PUT /vault/file` with `baseHash`); 409 and 422 handling; suspend-poll-while-editing. Keep it dependency-free vanilla JS, matching the existing style. Add new CSS for form controls reusing the existing CSS variables.
- `packages/vault-ui-react/src/client.ts` — add `writeFile(path, content, baseHash?)`, `putFrontmatter(path, fields, baseHash?)`, and surface `hash` from `file()`. Extend `VaultHttpError` consumers to read the JSON error body (`code`, `issues`). Add `health()` returning `{ writable }`.
- `packages/vault-ui-react/src/types.ts` — add `hash?` to `VaultFileResponse`; add write request/response and error-body types (`WriteError { code; issues? }`).
- `packages/vault-ui-react/src/VaultCard.tsx` — add edit mode, the two structured editors, conflict/validation handling, and the writable gate. Keep the single-prop API; editing is enabled automatically when the server reports `writable` (no new required prop). Optionally add `readOnly?: boolean` prop to let a host force-disable editing.
- `packages/vault-ui-react/src/index.ts` — export any new public types.

**Tests (M6):**

- `packages/vault-ui-react/src/VaultCard.test.tsx` extend (happy-dom + Testing Library, matching the existing mockFetch pattern): Edit button appears when `/health` reports `writable:true` and is hidden when false; entering edit mode, editing a memory field, Save issues a `PUT` with the right `baseHash`; a mocked 409 shows the conflict message; a mocked 422 shows the field error.
- Embedded UI contract tests in `server.test.ts` (string-body assertions, matching the existing "embedded UI includes the settings panel" tests): assert `ui.ts` output contains the editor markup hooks (e.g. `id="edit"`, the `PUT` call, `baseHash`, the 409/422 handling strings).
- **Playwright e2e** (per the `playwright-skill` usage pattern): start the server with `--writable` against a tmp workspace, load `/` with a token fragment, open SOUL.md, edit a field, Save, assert the file changed (poll reflects it) and a second concurrent edit triggers the conflict path. Script lives under `scripts/` or a `tests/e2e/` dir; not part of `vitest run` (it's a manual/CI-optional gate, like `verify-p1.mjs`).

---

## 4. Cross-cutting test & verification strategy

The end-to-end proof that V2 works, layered from unit to live:

1. **Unit (vitest, `npm test`):** `paths.test.ts`, `writer.test.ts`, `hash.test.ts`, `validate.test.ts`, `frontmatter.test.ts`, `audit.test.ts` — the write core, conditional writes, validation, audit chain.
2. **HTTP integration (vitest):** `server.test.ts` blocks for `PUT`/`POST frontmatter`/`GET audit`, both `writable:true` and `writable:false`, covering auth-first, blocklist, traversal, 409, 422, freshness, CORS `PUT`.
3. **MCP e2e (new `scripts/verify-v2.mjs`, mirrors `scripts/verify-p1.mjs`):** spawn `serve --writable`, drive the JSON-RPC handshake, then:
   - `write_vault_file` a new memory file → `read_vault_file` shows it (file actually changed), `get_vault_tree` includes it (**freshness**).
   - `read_vault_file` returns a `hash`; `write_vault_file` with the *old* hash → `isError` `precondition_failed` (**conflict rejected**).
   - `write_vault_file` to `.env`/`.openclaw/` → `isError` `blocked` (**blocklist holds on stdio**).
   - `validate_vault_file` on a bad SKILL.md → reports the offending field (**validation rejects**).
   - With server started **without** `--writable`, `write_vault_file` → `isError` `not_writable` (**read-only default refuses writes**).
4. **curl e2e (documented in `docs/getting-started.md`, optionally a `scripts/verify-v2-http.mjs`):** `PUT /vault/file` with bearer token changes a file; `GET /vault/audit` shows the entry with `actor:human`; tamper `audit.log` by hand → `GET /vault/audit` reports `tampered:true` (**tamper-evident**); `PUT` against `:ro` Docker mount → `io_error` with the read-only hint.
5. **Playwright UI (per `playwright-skill`):** the M6 edit→save→reflect and conflict flows.
6. **CI:** `.github/workflows/ci.yml` already runs build + typecheck + `npm test`; the new vitest files are picked up automatically by `vitest.config.ts`'s `packages/*/src/**/*.test.{ts,tsx}` glob. Optionally add a CI step invoking `scripts/verify-v2.mjs` after build (mirrors how P1 verification is run).

**Removability check (manual, invariant #1):** after exercising writes, confirm vault wrote only into the target workspace + `~/.vault/<agentId>/{index.db, audit.log, audit.key, token}`; `rm -rf ~/.vault/` + stop = clean.

## 5. Open decisions to resolve during build (with recommended defaults)

1. **Writable opt-in name.** Recommend `--writable` / `VAULT_WRITABLE` (matches PRD wording). *Default: as written.*
2. **Cache invalidation vs eager rebuild after write.** Recommend `markStale()` (invalidate; next read rebuilds once) over rebuilding on every write — cheaper under write bursts, still satisfies freshness. *Default: invalidate.* (A faster future optimization — patch the single entry + FTS row in place — is out of scope for V2.)
3. **Hash scheme on the wire.** Recommend `"sha256:<hex>"` tagged form on read/file responses and `baseHash`. *Default: tagged sha256.*
4. **YAML parser swap in `frontmatter.ts`.** Recommend adopting `js-yaml` (already a dependency) to support nested `metadata.<runtime>.install` validation and faithful round-trip of unknown/nested fields, keeping exported signatures stable. *Default: swap.* Risk: behavior change in edge cases — covered by new `frontmatter.test.ts` round-trip tests.
5. **Validation status code.** Recommend `422 Unprocessable Entity` for `validation_failed` (distinct from `400` traversal/bad-request and `409` conflict). *Default: 422.*
6. **Audit ordering on crash.** Recommend write-file-then-append-audit, accept a logged rare gap on crash between the two; do NOT make audit a precondition for the write to land (the file is the source of truth, not the audit). *Default: file-first, audit-append, loud-log-on-audit-failure.*
7. **Actor mapping.** Recommend stdio→`agent`, bearer-HTTP→`human`, encoded at the server seam, with `WriteContext.actor` overridable for V2.5. *Default: as written.*
8. **Where Edit is gated in the UI.** Recommend adding `writable` to `GET /health` and gating Edit on it. *Default: extend `/health`.*
9. **`config`/`other`/`session` writability.** Recommend allowing writes (byte round-trip, no frontmatter validation) but they remain subject to blocklist + traversal + conditional-write + audit. `session` is runtime-owned history — recommend treating it as *write-blocked by adapter `immutablePaths`* where the adapter knows the session dir (OpenClaw `tasks/runs`), since editing history is not the V2 use case. *Default: block session dirs via adapter immutablePaths; allow config/other.*
10. **MCP audit read tool.** PRD only requires `GET /vault/audit`. Recommend not adding an MCP audit tool in V2. *Default: HTTP-only.*

## 6. Definition of done

Maps to PRD "V2 — Editable identity" scope:

- MCP tools `write_vault_file`, `add_frontmatter`, `validate_vault_file` registered and exercised by `scripts/verify-v2.mjs`.
- HTTP `PUT /vault/file`, `POST /vault/frontmatter`, `GET /vault/audit` live, authed, CORS-correct.
- Read-only is the default; writes require `--writable`/`VAULT_WRITABLE` and a writable mount; refusal is a clear `not_writable` error on both transports.
- Write blocklist mirrors read + `.openclaw/`/`.hermes/` + adapter immutable paths, enforced on both transports, with traversal rejected before I/O.
- Conditional writes reject stale base hashes with 409 / `precondition_failed`; reads expose the hash.
- Schema validation rejects invalid frontmatter with a structured, field-pointing error.
- Actor-aware, HMAC-chained audit log under `~/.vault/<agentId>/audit.log`; tampering detected on read; exposed at `GET /vault/audit`.
- Structured editors for `memory` and `skill` in both the embedded UI and `VaultCard`, with hash/conflict/validation handling, coexisting with live polling.
- All vitest suites green; `npm run build` + `npm run typecheck` clean; `scripts/verify-v2.mjs` passes; Playwright UI flow passes.
- **Docs updated:** `docs/architecture.md` (writable opt-in, write blocklist, conditional-write/hash, audit HMAC + actor rule, freshness-after-write), `docs/agent-format.md` (rule 1 now a write error; per-type validated fields; adapter `immutablePaths` contract), `docs/getting-started.md` (the edit journey + curl examples), `docker/docker-compose-fragment.yaml` + `docs/deployment.md` (opt-in `:rw` mount + `VAULT_WRITABLE`), package READMEs (new tools/routes/props), `README.md` V2 status.

## 7. Explicitly out of scope

- **Automatic three-way merge** of concurrent edits. V2 *detects* conflicts and rejects the stale write; the caller re-reads and retries (PRD).
- **Comments / collaboration UI (V2.5)** — the `feedback` file type, anchoring, `surfaceFeedback`, the table/grid renderer. V2 only ensures the write path makes them drop-in.
- **Cross-runtime portability and the `.agent` bundle (V3)** — no export/import, no manifest, no untrusted-bundle handling.
- **Real-time / multi-human / CRDT collaboration** — explicit non-goal.
- **Spreadsheet formulas, rendered export, Drive sync** — later/separate tracks.
- Structured editors for types beyond `memory` and `skill` (raw-textarea fallback is acceptable for others; richer editors are future work).

---

## Critical files for implementation

- `packages/vault-index/src/index.ts` — exports + `VaultIndexer.markStale`; home of the new `writer`/`paths`/`hash`/`validate`/`audit`/`schemas` modules.
- `packages/vault-mcp/src/server.ts` — both transports' seam: new MCP write tools + HTTP `PUT`/`POST frontmatter`/`GET audit`, CORS `PUT`, actor mapping, hash on reads.
- `packages/vault-index/src/frontmatter.ts` — YAML-backed parse/serialize/merge required for nested-field validation and round-trip.
- `packages/vault-mcp/src/cli.ts` — writable opt-in plumbing (`--writable`/`VAULT_WRITABLE`) into both transports.
- `packages/vault-mcp/src/ui.ts` and `packages/vault-ui-react/src/VaultCard.tsx` — the two structured-editor surfaces.
