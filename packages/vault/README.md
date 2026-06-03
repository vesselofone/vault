# @vesselofone/vault

The agent-workspace vault in one package: a pure-Node **file scanner + FTS5 indexer**, the **MCP stdio** and **HTTP REST** servers, the **`vault` CLI**, the embedded browser UI, and the agent's **`did:key` identity + signed audit log**.

Normally you *run* it as a process (Docker or `npx`); you can also embed the library in a Node host. A `./verify` subpath exposes the pure-crypto audit verifier with no native dependency.

## Run it (the common path)

**HTTP REST + embedded UI** on `:18791`:

```bash
npx @vesselofone/vault serve --workspace ~/.openclaw/workspace/default \
  --runtime openclaw --http-port 18791
```

**MCP stdio** (Claude Desktop, Cursor, any MCP client spawns it):

```bash
npx @vesselofone/vault serve --workspace ~/.openclaw/workspace/default --runtime openclaw
```

Or via Docker (the image's entrypoint is the `vault` bin — pass args only):

```bash
docker run -d -p 127.0.0.1:18791:18791 \
  -v ~/.openclaw/workspace:/workspace:ro \
  -v vault-state:/data -e VAULT_STATE_DIR=/data \
  ghcr.io/vesselofone/vault:0.3.1 serve --http-port 18791
```

- **Read tools / routes:** `get_vault_tree`, `browse_vault`, `read_vault_file`, `search_vault`, `refresh_index`, `get_vault_identity`; `GET /vault/{tree,browse,file,search,identity}`, `GET /health`, `GET /vault/version`.
- **Write surface (opt-in, `--writable`):** `write_vault_file`, `add_frontmatter`, `validate_vault_file`; `PUT /vault/file`, `POST /vault/frontmatter`, `GET /vault/audit` (signed, tamper-evident).
- All `/vault/*` routes require `Authorization: Bearer <token>` except the public health/version/identity ones.

## Configuration

Flags fall back to env, then defaults: `--workspace`/`VAULT_WORKSPACE`, `--runtime`/`VAULT_RUNTIME` (`openclaw`|`hermes`), `--agent-id`/`VAULT_AGENT_ID`, `--http-port`/`VAULT_HTTP_PORT`, plus `VAULT_AUTH_TOKEN`, `VAULT_ALLOWED_ORIGINS`, `VAULT_BIND`, `VAULT_STATE_DIR`.

Identity/audit keys persist under `$VAULT_STATE_DIR/<agentId>/` — **mount it** to keep a stable `did:key` across restarts/redeploys, or inject `VAULT_IDENTITY_KEY` (PKCS8 PEM) + `VAULT_AUDIT_KEY` for a stateless deployment.

## Verify an audit trail (zero-trust, no indexer, no native build)

A consumer that only needs to verify an agent's signed audit log imports the pure verification entry point — `node:crypto` only, no SQLite, no file scanning:

```ts
import { verifyAuditSignature, verifyAuditTrail } from '@vesselofone/vault/verify';

// did from GET /vault/identity; entries from GET /vault/audit
const ok = verifyAuditSignature(did, entry.chainHmac, entry.sig);
const { signatureValid, signatureTamperedAt } = verifyAuditTrail(did, entries);
```

Contract: `sig = hex(Ed25519_sign(Buffer.from(chainHmac, 'utf8')))`. Re-verifying yourself — rather than trusting the server's reported `signatureValid` — is the zero-trust posture; the signed-bytes definition lives in vault so it can't drift. (`better-sqlite3` is an optional, lazily-loaded dependency, so this subpath installs and runs without a native build.)

## Embed the library

```ts
import { VaultIndexer, OpenClawAdapter } from '@vesselofone/vault';

const indexer = new VaultIndexer(new OpenClawAdapter('/path/to/workspace'), 'my-agent', { staleMs: 5_000 });
const index = await indexer.getIndex();    // rebuilds if stale
const hits = indexer.search('deployment'); // BM25 results
indexer.dispose();
```

### Adding a runtime

Implement `RuntimeAdapter` and emit a flat list of files; classification and parsing happen in this package, not the adapter.

```ts
import type { RuntimeAdapter, AdapterFile } from '@vesselofone/vault';

class MyAdapter implements RuntimeAdapter {
  readonly runtimeId = 'openclaw';
  readonly workspaceRoot = '/path';
  async listFiles(): Promise<AdapterFile[]> { /* … */ return []; }
}
```

## License

MIT. Part of [vault](https://github.com/vesselofone/vault).
