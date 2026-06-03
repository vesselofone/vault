# @vessel/vault-index

The runtime-side file scanner and full-text indexer for agent workspaces. Pure Node — zero network, zero MCP, zero HTTP. Embed it in any host that wants the indexing without the server.

It powers [`@vessel/vault-mcp`](https://www.npmjs.com/package/@vessel/vault-mcp), but is usable on its own.

## What it does

- Walks a runtime's workspace via a `RuntimeAdapter` (OpenClaw and Hermes ship today)
- Classifies each file into a type: `memory | skill | session | canvas | cron | config | other`
- Parses YAML frontmatter and extracts a description
- Indexes content into SQLite FTS5 for BM25 search
- Serves a cached index with a configurable stale window
- Mints the agent's self-owned `did:key` identity (`loadOrCreateIdentity`) and signs the tamper-evident audit log (`AuditLog`) with it — Ed25519, registry-less, the private key never leaves the host

## Install

```bash
npm install @vessel/vault-index
```

## Usage

```ts
import { VaultIndexer, OpenClawAdapter } from '@vessel/vault-index';

const adapter = new OpenClawAdapter('/path/to/workspace');
const indexer = new VaultIndexer(adapter, 'my-agent', { staleMs: 5_000 });

const index = await indexer.getIndex();      // { entries: [...] } — rebuilds if stale
const hits = indexer.search('deployment');   // BM25 results with excerpts
indexer.dispose();
```

### Verifying an audit trail (zero-trust, no indexer)

A consumer that only needs to verify an agent's signed audit log can import the
pure verification entry point — `node:crypto` only, no SQLite, no file scanning:

```ts
import { verifyAuditSignature } from '@vessel/vault-index/verify';

// did from GET /vault/identity; entry from GET /vault/audit
const ok = verifyAuditSignature(did, entry.chainHmac, entry.sig);
// or verify a whole trail against a pinned did:
import { verifyAuditTrail } from '@vessel/vault-index/verify';
const { signatureValid, signatureTamperedAt } = verifyAuditTrail(did, entries);
```

Contract: `sig = hex(Ed25519_sign(Buffer.from(chainHmac, 'utf8')))`. Re-verifying
yourself (rather than trusting the server's `signatureValid`) is the zero-trust
posture — the signed-bytes definition lives in vault so it can't drift.

### Adding a runtime

Implement `RuntimeAdapter` and emit a flat list of files; classification and parsing happen in this package, not the adapter.

```ts
import type { RuntimeAdapter, AdapterFile } from '@vessel/vault-index';

class MyAdapter implements RuntimeAdapter {
  readonly runtimeId = 'openclaw';
  readonly workspaceRoot = '/path';
  async listFiles(): Promise<AdapterFile[]> { /* … */ return []; }
}
```

## License

MIT. Part of [vault](https://github.com/vesselofone/vault).
