# Integrating vault (for consumers and agent builders)

This is for anyone building *on top of* vault — Vessel's console, another agent
platform, a backup tool, a CI linter. If you're an end user or a self-hoster,
start with [getting-started.md](getting-started.md).

## One package, and the contract is the wire protocol

There is **one published package, `@vesselofone/vault`** — the CLI, both servers
(MCP stdio + HTTP REST), the **embedded browser UI** (served at `/vault/ui`), the
library, and the `./verify` subpath. You don't install a UI package; the UI ships
*inside* vault and is served by the running process.

A consumer integrates against vault's **HTTP REST + MCP** surface, versioned by
`SCHEMA_VERSION` (`GET /vault/version`). That wire is the contract — targeting it
keeps you decoupled and lets vault be upgraded under you.

Coupling is **one-directional**: a consumer depends on vault; vault never depends
on a consumer. Vault *issues* the agent's identity; the host *maps to* it (see
[identity](#identity--audit)). Don't invert that.

> The repo also contains a React component (`<VaultCard/>`) and a JS data client
> under `packages/vault-ui`, but it is **private/unpublished** — the shipped UI is
> the embedded one. To embed the browser in your app, **iframe `/vault/ui`** or
> build your own against the wire.

## Integration tiers (simple → powerful)

| Tier | You use | Good for |
|---|---|---|
| **1. Built-in UI** | `npx @vesselofone/vault serve …` → open / iframe `/vault/ui` | A host that wants the whole browser with zero UI code |
| **2. Raw wire** | `fetch`/`curl` the REST routes; or MCP tools | Any language, no dependency — the primary contract |
| **3. Library (Node)** | `import { VaultIndexer } from '@vesselofone/vault'` | A Node host embedding the indexer in-process |
| **4. Deep verify** | `import { verifyAuditSignature } from '@vesselofone/vault/verify'` | **Zero-trust** re-verification of the audit log, server-side |

Tier 4 imports one tiny pure-crypto entry — never the SQLite indexer (it's an
optional, lazily-loaded dependency).

```ts
// Tier 2 — raw wire, any language (shown in JS)
const base = 'https://vault.example.com';
const { did } = await fetch(`${base}/vault/identity`).then(r => r.json()); // public
const trail = await fetch(`${base}/vault/audit?limit=100`,
  { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json());
```

## Endpoints a consumer cares about

| Route | Auth | Returns |
|---|---|---|
| `GET /health` | public | `{ ok, agentId, runtime, vault, writable, identity }` |
| `GET /vault/version` | public | `{ vault, schema, runtime }` |
| `GET /vault/identity` | public | `{ did, publicKeyMultibase }` — the agent's self-owned `did:key` |
| `GET /vault/tree` · `/vault/file` · `/vault/search` | bearer | the file surface |
| `GET /vault/audit` | bearer | the signed write trail (see below) |
| `PUT /vault/file` · `POST /vault/frontmatter` | bearer | writes (only when the server is `--writable`) |

MCP clients get the same via tools (`get_vault_tree`, `read_vault_file`,
`get_vault_identity`, …).

## Identity & audit

Each agent has a **self-owned `did:key`** (Ed25519, minted locally, no registry).
It's stable across moves *as long as the agent's state dir persists* (see
[Persistence](#persistence-you-must-handle-this)). Use it as the **join key**:
register/key your records on the did, not on a URL or an `agentId`.

The audit log is **signed** by that did. Two ways to consume the trust signal:

- **Cheap / trust** — read `GET /vault/audit` → `signatureValid`. You're trusting
  vault's self-report. Fine for a soft UI badge. *(A browser can only do this —
  it can't run `node:crypto`.)*
- **Strong / zero-trust** — re-verify each entry yourself against the public did,
  **server-side**, and don't trust the wire's `signatureValid`:

  ```ts
  import { verifyAuditSignature } from '@vesselofone/vault/verify';
  const { did } = await fetch(`${base}/vault/identity`).then(r => r.json());
  const { entries } = await fetch(`${base}/vault/audit`, { headers }).then(r => r.json());
  const allValid = entries.every(e => verifyAuditSignature(did, e.chainHmac, e.sig));
  ```

  Signed bytes are `Ed25519(Buffer.from(chainHmac, 'utf8'))`; the contract lives
  in vault so it can't drift. Note: a valid signature proves *integrity relative
  to that did* — **not** that the did is who you think. The did→identity binding
  is yours to establish (e.g. at registration).

## Persistence (you must handle this)

Vault keeps tiny durable state in `VAULT_STATE_DIR` (default `~/.vault`): the
identity key, the audit signing key, and the audit log. If that dir does not
persist across container recreate, the agent **re-mints a new did and a fresh
audit chain on every redeploy** — which breaks a pinned-did consumer. Two safe
patterns:

- **Volume:** `-e VAULT_STATE_DIR=/data -v vault-state:/data` (survives recreate; tied to the host).
- **Stateless** (k8s/serverless): inject a stable `VAULT_IDENTITY_KEY` (PKCS8 PEM)
  + `VAULT_AUDIT_KEY` from a secret (survives even VM recreation — fits the
  "did becomes the portable manifest id" goal). Zero persistent disk.

Build your console to **handle a changed did gracefully** anyway — prompt
re-registration / flag discontinuity rather than erroring — so a vault that was
deployed without persistence degrades cleanly.

## Versioning

Additive changes (new routes, tools, optional fields) stay within the current
`SCHEMA_VERSION` (`vault-v1`). A breaking change bumps it. Pin the image tag /
package version you integrated against and read `GET /vault/version` to confirm.
