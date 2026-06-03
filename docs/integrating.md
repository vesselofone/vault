# Integrating vault (for consumers and agent builders)

This is for anyone building *on top of* vault — Vessel's console, another agent
platform, a backup tool, a CI linter. If you're an end user or a self-hoster,
start with [getting-started.md](getting-started.md).

## The contract is the wire protocol

A consumer integrates against vault's **HTTP REST + MCP** surface, versioned by
`SCHEMA_VERSION` (returned from `GET /vault/version`). The npm packages
(`@vessel/vault-ui-react`, `@vessel/vault-index`) are *conveniences* layered on
that wire — useful, but not the contract. Targeting the wire keeps you decoupled
from vault's internals and lets vault be swapped or upgraded under you.

Coupling is **one-directional**: a consumer depends on vault (npm or HTTP); vault
never depends on a consumer. Vault *issues* the agent's identity; the host *maps
to* it (see [identity](#identity--audit) below). Don't invert that.

## Four integration tiers (simple → powerful)

| Tier | You use | Good for |
|---|---|---|
| **1. Drop-in UI** | `<VaultCard endpoint token />` from `@vessel/vault-ui-react` | A React host that wants the whole browser (Studio's vessel page) |
| **2. Data client** | `createVaultClient(endpoint, token)` → `.tree()` `.file()` `.identity()` `.audit()` | A custom UI / console rendering its own surface |
| **3. Raw wire** | `fetch`/`curl` the REST routes | Any language, no JS dependency |
| **4. Deep verify** | `import { verifyAuditSignature } from '@vessel/vault-index/verify'` | **Zero-trust** re-verification of the audit log, server-side |

Trust-tier integration needs only `(endpoint, token)`. Zero-trust adds one tiny
pure package — never the SQLite indexer.

```ts
// Tier 2 — data client
import { createVaultClient } from '@vessel/vault-ui-react';
const vault = createVaultClient('https://vault.example.com', token);
const { did } = await vault.identity();      // public; no token needed
const trail = await vault.audit({ limit: 100 });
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
  import { verifyAuditSignature } from '@vessel/vault-index/verify';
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
