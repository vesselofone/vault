import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { stateDirForAgent } from './auth.js';
import {
  VaultIndexer,
  VaultWriter,
  VaultWriteError,
  OpenClawAdapter,
  HermesAdapter,
  isReadBlocked,
  validateVaultFile,
  mergeFrontmatter,
  loadOrCreateIdentity,
  type AgentIdentity,
} from '@vessel/vault-index';

export const VAULT_VERSION = '0.3.0';
export const SCHEMA_VERSION = 'vault-v1';
const HTTP_LOG_PREFIX = '[vault]';

export interface VaultServerConfig {
  agentId: string;
  workspaceRoot: string;
  runtime: 'openclaw' | 'hermes';
  staleMs?: number;
  // Write surface opt-in (invariant #3). Default false — writes refused before
  // any path resolution. Write routes/tools land in M2/M5; the seam is here.
  writable?: boolean;
}

export interface HttpServerOptions {
  port: number;
  authToken: string;
  allowedOrigins: readonly string[];
  bind?: string;
  serveUi?: boolean;
}

// Blocklist is shared with the write path via @vessel/vault-index's paths.ts —
// single source of truth (invariants #2/#4). Read routes use the read blocklist.
const isBlocked = isReadBlocked;

function makeAdapter(config: VaultServerConfig) {
  return config.runtime === 'hermes'
    ? new HermesAdapter(config.workspaceRoot)
    : new OpenClawAdapter(config.workspaceRoot);
}

// Writer options shared by both transports. auditDir is ALWAYS wired (not just
// when writable) so the trail stays readable on a read-only server — including
// one that wrote in a prior session and restarted read-only. This is safe:
// AuditLog construction touches no disk (the key loads lazily), read() of a
// missing log returns empty without creating anything, and a read-only server
// never appends (write() refuses with not_writable first).
function writerOptions(
  config: VaultServerConfig,
  signer: AgentIdentity,
): { writable: boolean; auditDir: string; signer: AgentIdentity } {
  return { writable: config.writable ?? false, auditDir: stateDirForAgent(config.agentId), signer };
}

export function createVaultServer(config: VaultServerConfig): McpServer {
  const adapter = makeAdapter(config);
  const indexer = new VaultIndexer(
    adapter,
    config.agentId,
    config.staleMs !== undefined ? { staleMs: config.staleMs } : {}
  );

  // The agent's self-owned did:key identity, minted on first start under
  // ~/.vault/<agentId>/identity.key. Signs the audit log (public verifiability)
  // and is surfaced via get_vault_identity. The private key never leaves the host.
  const identity = loadOrCreateIdentity(stateDirForAgent(config.agentId));

  // Both transports invoke the same write core (no second source of truth),
  // exactly as they share the indexer.
  const writer = new VaultWriter(indexer, adapter, writerOptions(config, identity));

  const server = new McpServer({
    name: 'vault-mcp',
    version: VAULT_VERSION,
  });

  // ── get_vault_identity ───────────────────────────────────────────────────
  // The agent's verifiable self-owned identity (did:key). Read-only — no writable
  // opt-in. This is the identity the signed audit log is verified against and the
  // value that becomes the .agent manifest `id` in V3.
  server.registerTool(
    'get_vault_identity',
    {
      description: "Return the agent's self-owned verifiable identity (a did:key).",
      inputSchema: {},
      outputSchema: {
        did: z.string().describe('did:key of the agent (self-owned, registry-less)'),
        publicKeyMultibase: z.string().describe('Multibase base58btc public key'),
      },
    },
    async () => {
      const sc = { did: identity.did, publicKeyMultibase: identity.publicKeyMultibase };
      return { content: [{ type: 'text', text: JSON.stringify(sc) }], structuredContent: sc };
    }
  );

  // ── get_vault_tree ───────────────────────────────────────────────────────
  server.tool(
    'get_vault_tree',
    'Return a hierarchical tree of all files in the agent workspace.',
    { depth: z.number().int().min(0).max(10).optional().describe('Max depth (0 = unlimited)') },
    async ({ depth }) => {
      const idx = await indexer.getIndex();
      const tree = indexer.getTree(depth ?? 0);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { agentId: idx.agentId, indexedAt: idx.indexedAt, totalFiles: idx.entries.length, tree },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // ── browse_vault ─────────────────────────────────────────────────────────
  server.tool(
    'browse_vault',
    'List files and directories under a given path in the agent workspace.',
    { path: z.string().default('').describe('Relative path to browse (empty = root)') },
    async ({ path: browseAt }) => {
      if (isBlocked(browseAt)) {
        return { content: [{ type: 'text', text: 'Access denied.' }], isError: true };
      }
      const idx = await indexer.getIndex();
      const prefix = browseAt ? browseAt.replace(/\/?$/, '/') : '';
      const children = idx.entries.filter(e => {
        if (!e.path.startsWith(prefix)) return false;
        const rest = e.path.slice(prefix.length);
        return !rest.includes('/');
      });
      return {
        content: [{ type: 'text', text: JSON.stringify({ path: browseAt || '/', entries: children }, null, 2) }],
      };
    }
  );

  // ── read_vault_file ──────────────────────────────────────────────────────
  // outputSchema is declared so structuredContent is spec-correct and validated
  // by the SDK, not an incidental passthrough. Consequence: every NON-error
  // branch must return structuredContent (the SDK throws otherwise), so the
  // image/video branches carry it too. `hash` is optional (binary/video skip it).
  server.registerTool(
    'read_vault_file',
    {
      description: 'Read the content of a file in the agent workspace.',
      inputSchema: { path: z.string().describe('Relative path to the file') },
      outputSchema: {
        path: z.string(),
        mimeType: z.string(),
        hash: z.string().optional().describe('Scheme-tagged content hash; use as baseHash for a conditional write'),
        sizeBytes: z.number().int().optional(),
        note: z.string().optional(),
      },
    },
    async ({ path: filePath }) => {
      if (isBlocked(filePath)) {
        return { content: [{ type: 'text', text: 'Access denied.' }], isError: true };
      }
      const idx = await indexer.getIndex();
      const entry = idx.entries.find(e => e.path === filePath);
      if (!entry) {
        return { content: [{ type: 'text', text: `File not found: ${filePath}` }], isError: true };
      }
      const isImage = entry.mimeType.startsWith('image/');
      const isVideo = entry.mimeType.startsWith('video/');

      if (isVideo) {
        const sc = { path: filePath, mimeType: entry.mimeType, sizeBytes: entry.sizeBytes, note: 'video content not served inline' };
        return { content: [{ type: 'text', text: JSON.stringify(sc) }], structuredContent: sc };
      }

      if (isImage) {
        const buf = indexer.readBinary(filePath);
        if (!buf) return { content: [{ type: 'text', text: 'Could not read file.' }], isError: true };
        return {
          content: [{ type: 'image', data: buf.toString('base64'), mimeType: entry.mimeType }],
          structuredContent: { path: filePath, mimeType: entry.mimeType, sizeBytes: entry.sizeBytes },
        };
      }

      const result = indexer.readWithHash(filePath);
      if (result === null) {
        return { content: [{ type: 'text', text: 'Could not read file.' }], isError: true };
      }
      // content[0].text stays the raw file (agent contract); the scheme-tagged
      // hash rides along in structuredContent so a client can use it as the
      // baseHash for a later conditional write_vault_file.
      return {
        content: [{ type: 'text', text: result.content }],
        structuredContent: { path: filePath, mimeType: entry.mimeType, hash: result.hash },
      };
    }
  );

  // ── search_vault ─────────────────────────────────────────────────────────
  server.tool(
    'search_vault',
    'Full-text BM25 search across all text files in the agent workspace.',
    {
      query: z.string().min(1).describe('Search query'),
      types: z
        .array(z.enum(['memory', 'skill', 'session', 'canvas', 'cron', 'config', 'other']))
        .optional()
        .describe('Filter to specific file types'),
      limit: z.number().int().min(1).max(50).optional().describe('Max results (default 20)'),
    },
    async ({ query, types, limit }) => {
      await indexer.getIndex();
      const results = indexer.search(query, types);
      return {
        content: [{ type: 'text', text: JSON.stringify(results.slice(0, limit ?? 20), null, 2) }],
      };
    }
  );

  // ── refresh_index ─────────────────────────────────────────────────────────
  server.tool(
    'refresh_index',
    'Force a full re-scan and rebuild of the vault index.',
    {},
    async () => {
      const idx = await indexer.rebuild();
      return {
        content: [{ type: 'text', text: JSON.stringify({ agentId: idx.agentId, indexedAt: idx.indexedAt, totalFiles: idx.entries.length }) }],
      };
    }
  );

  // ── validate_vault_file ───────────────────────────────────────────────────
  // Read-only: validates the file currently on disk against its type's contract.
  // No writable opt-in needed — it's a read operation that returns a report.
  server.registerTool(
    'validate_vault_file',
    {
      description:
        "Validate a file's frontmatter against its type's contract (read-only). Returns valid plus any offending fields.",
      inputSchema: { path: z.string().describe('Relative path to the file') },
      outputSchema: {
        valid: z.boolean(),
        type: z.string(),
        issues: z.array(z.object({ field: z.string(), message: z.string() })),
      },
    },
    async ({ path: filePath }) => {
      if (isBlocked(filePath)) {
        return { content: [{ type: 'text', text: 'Access denied.' }], isError: true };
      }
      const idx = await indexer.getIndex();
      const entry = idx.entries.find(e => e.path === filePath);
      if (!entry) {
        return { content: [{ type: 'text', text: `File not found: ${filePath}` }], isError: true };
      }
      const content = indexer.readText(filePath);
      if (content === null) {
        return { content: [{ type: 'text', text: 'Could not read file.' }], isError: true };
      }
      const report = validateVaultFile(filePath, content);
      // Inline literal (not the named ValidationReport) so the type carries the
      // index signature the SDK's structuredContent expects.
      const sc = { valid: report.valid, type: report.type, issues: report.issues };
      return { content: [{ type: 'text', text: JSON.stringify(report) }], structuredContent: sc };
    }
  );

  // ── write_vault_file ──────────────────────────────────────────────────────
  // Actor is 'agent' on stdio: the transport is process-local, spawned by the
  // runtime, with no human bearer token (the HTTP route passes 'human' in M5).
  server.registerTool(
    'write_vault_file',
    {
      description:
        'Write (create or overwrite) a file in the agent workspace. Requires the server to be started with --writable. Pass baseHash (from read_vault_file) for a conditional write that rejects if the file changed underneath.',
      inputSchema: {
        path: z.string().describe('Relative path to the file'),
        content: z.string().describe('Full new file content'),
        baseHash: z
          .string()
          .optional()
          .describe('Scheme-tagged hash the edit was based on; rejects with precondition_failed if stale'),
        reason: z.string().optional().describe('Short human-readable reason for the change'),
      },
      outputSchema: {
        path: z.string(),
        hash: z.string().describe('Scheme-tagged hash of the written content'),
        bytesWritten: z.number().int(),
      },
    },
    async ({ path: filePath, content, baseHash, reason }) => {
      try {
        const res = await writer.write(filePath, content, {
          actor: 'agent',
          ...(baseHash !== undefined ? { baseHash } : {}),
          ...(reason !== undefined ? { reason } : {}),
        });
        const sc = { path: res.path, hash: res.afterHash, bytesWritten: res.bytesWritten };
        return { content: [{ type: 'text', text: JSON.stringify(sc) }], structuredContent: sc };
      } catch (err) {
        if (err instanceof VaultWriteError) {
          return { content: [{ type: 'text', text: JSON.stringify(err.toJSON()) }], isError: true };
        }
        throw err;
      }
    }
  );

  // ── add_frontmatter ───────────────────────────────────────────────────────
  // Merge fields into a file's frontmatter (create if absent) and write it back.
  // Routes through writer.write, so the blocklist, traversal, validation,
  // conditional-write, and audit guarantees all apply — it cannot bypass them.
  server.registerTool(
    'add_frontmatter',
    {
      description:
        'Merge frontmatter fields into a file (creating it if absent) and write it back. Requires --writable. Subject to the same guardrails as write_vault_file.',
      inputSchema: {
        path: z.string().describe('Relative path to the file'),
        fields: z.record(z.string(), z.unknown()).describe('Frontmatter fields to merge in'),
        baseHash: z.string().optional().describe('Scheme-tagged hash for a conditional write'),
        reason: z.string().optional().describe('Short human-readable reason for the change'),
      },
      outputSchema: {
        path: z.string(),
        hash: z.string(),
        bytesWritten: z.number().int(),
      },
    },
    async ({ path: filePath, fields, baseHash, reason }) => {
      try {
        const current = isBlocked(filePath) ? null : indexer.readWithHash(filePath);
        const merged = mergeFrontmatter(current?.content ?? '', fields);
        const res = await writer.write(filePath, merged, {
          actor: 'agent',
          ...(baseHash !== undefined ? { baseHash } : {}),
          ...(reason !== undefined ? { reason } : {}),
        });
        const sc = { path: res.path, hash: res.afterHash, bytesWritten: res.bytesWritten };
        return { content: [{ type: 'text', text: JSON.stringify(sc) }], structuredContent: sc };
      } catch (err) {
        if (err instanceof VaultWriteError) {
          return { content: [{ type: 'text', text: JSON.stringify(err.toJSON()) }], isError: true };
        }
        throw err;
      }
    }
  );

  return server;
}

export async function startStdioServer(config: VaultServerConfig): Promise<void> {
  const server = createVaultServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// ── HTTP REST server ──────────────────────────────────────────────────────────
// Exposes the same vault capabilities over HTTP for browser UIs (Studio,
// embedded UI, third-party dashboards) and non-MCP clients.
// Agents (Claude Desktop, OpenClaw) continue to use startStdioServer.

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function isOriginAllowed(origin: string | undefined, allowed: readonly string[]): boolean {
  if (allowed.length === 0) return false;
  if (allowed.includes('*')) return true;
  if (!origin) return false;
  return allowed.includes(origin);
}

function applyCorsHeaders(
  res: http.ServerResponse,
  origin: string | undefined,
  allowed: readonly string[],
): void {
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  if (isOriginAllowed(origin, allowed)) {
    res.setHeader('Access-Control-Allow-Origin', allowed.includes('*') ? '*' : (origin as string));
    res.setHeader('Vary', 'Origin');
  }
}

// Cap request bodies before reading (mirrors the import threat model's
// "cap before reading" spirit — defuses a client streaming an unbounded body).
const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MB

class BodyError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function readJsonBody(req: http.IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new BodyError(413, 'Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new BodyError(400, 'Body must be a JSON object'));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new BodyError(400, 'Invalid JSON body'));
      }
    });
    req.on('error', err => reject(err));
  });
}

// Map a VaultWriteError to its HTTP status + { error: code, ...details }. Returns
// true if it handled the error, false if it wasn't a VaultWriteError (caller
// rethrows / 500s). Single source of truth so all write routes map identically.
function sendWriteError(res: http.ServerResponse, err: unknown): boolean {
  if (err instanceof VaultWriteError) {
    res.writeHead(err.httpStatus).end(JSON.stringify(err.toJSON()));
    return true;
  }
  if (err instanceof BodyError) {
    res.writeHead(err.status).end(JSON.stringify({ error: err.message }));
    return true;
  }
  return false;
}

const PUBLIC_ROUTES = new Set(['/health', '/vault/health', '/vault/version', '/vault/identity']);
// UI accessible at the bare root (for self-hosters who hit http://localhost:18791/)
// and under /vault/ui (for hosts where vault is reverse-proxied under a /vault prefix,
// like the Cloudflare tunnel ingress used by Vessel).
const UI_ROUTES = new Set(['/', '/index.html', '/vault/ui']);

export function createHttpServer(
  config: VaultServerConfig,
  options: HttpServerOptions,
): http.Server {
  const adapter = makeAdapter(config);
  const indexer = new VaultIndexer(
    adapter,
    config.agentId,
    config.staleMs !== undefined ? { staleMs: config.staleMs } : {}
  );
  // The agent's self-owned did:key identity (see createVaultServer). Signs the
  // audit log and is exposed at GET /vault/identity and /health.
  const identity = loadOrCreateIdentity(stateDirForAgent(config.agentId));
  // Same write core as the stdio transport — one source of truth for writes.
  const writer = new VaultWriter(indexer, adapter, writerOptions(config, identity));

  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    applyCorsHeaders(res, origin, options.allowedOrigins);

    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }

    const url = new URL(req.url ?? '/', `http://localhost`);

    // Embedded UI — public, served as text/html, no auth required for the page itself.
    // The UI's API calls (/vault/*) are still authed.
    if (options.serveUi !== false && req.method === 'GET' && UI_ROUTES.has(url.pathname)) {
      // Lazy import keeps the UI string out of the stdio-only code path.
      const { renderUi } = await import('./ui.js');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(renderUi());
      return;
    }

    res.setHeader('Content-Type', 'application/json');

    // Public routes — no auth required
    if (PUBLIC_ROUTES.has(url.pathname)) {
      if (url.pathname === '/health' || url.pathname === '/vault/health') {
        res.end(JSON.stringify({
          ok: true,
          agentId: config.agentId,
          runtime: config.runtime,
          vault: VAULT_VERSION,
          // Capability flag so a UI can show/hide its Edit affordance without
          // probing a write (M6 consumes this).
          writable: config.writable ?? false,
          // The agent's self-owned verifiable identity (the "who am I" probe).
          identity: identity.did,
        }));
        return;
      }
      if (url.pathname === '/vault/version') {
        res.end(JSON.stringify({
          vault: VAULT_VERSION,
          schema: SCHEMA_VERSION,
          runtime: config.runtime,
        }));
        return;
      }
      if (url.pathname === '/vault/identity') {
        res.end(JSON.stringify({ did: identity.did, publicKeyMultibase: identity.publicKeyMultibase }));
        return;
      }
    }

    const auth = req.headers['authorization'] ?? '';
    const expectedAuth = `Bearer ${options.authToken}`;
    if (!constantTimeEquals(auth, expectedAuth)) {
      res.writeHead(401).end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    try {
      if (url.pathname === '/vault/tree') {
        const idx = await indexer.getIndex();
        const depth = parseInt(url.searchParams.get('depth') ?? '0', 10);
        res.end(JSON.stringify({
          agentId: idx.agentId,
          indexedAt: idx.indexedAt,
          totalFiles: idx.entries.length,
          tree: indexer.getTree(depth),
        }));
        return;
      }

      if (url.pathname === '/vault/browse') {
        const p = url.searchParams.get('path') ?? '';
        if (isBlocked(p)) { res.writeHead(403).end(JSON.stringify({ error: 'Access denied' })); return; }
        const idx = await indexer.getIndex();
        const prefix = p ? p.replace(/\/?$/, '/') : '';
        const entries = idx.entries.filter(e => {
          if (!e.path.startsWith(prefix)) return false;
          return !e.path.slice(prefix.length).includes('/');
        });
        res.end(JSON.stringify({ path: p || '/', entries }));
        return;
      }

      // ── PUT /vault/file — write (create/overwrite) ─────────────────────────
      // Auth already passed above. Actor is 'human': the HTTP surface is the
      // UI/Studio/curl path a person drives (stdio writes are 'agent').
      if (url.pathname === '/vault/file' && req.method === 'PUT') {
        const body = await readJsonBody(req, MAX_BODY_BYTES);
        const p = typeof body['path'] === 'string' ? body['path'] : '';
        const content = typeof body['content'] === 'string' ? body['content'] : null;
        if (!p) { res.writeHead(400).end(JSON.stringify({ error: 'path required' })); return; }
        if (content === null) { res.writeHead(400).end(JSON.stringify({ error: 'content required' })); return; }
        const baseHash = typeof body['baseHash'] === 'string' ? body['baseHash'] : undefined;
        const reason = typeof body['reason'] === 'string' ? body['reason'] : undefined;
        const result = await writer.write(p, content, {
          actor: 'human',
          ...(baseHash !== undefined ? { baseHash } : {}),
          ...(reason !== undefined ? { reason } : {}),
        });
        res.writeHead(200).end(JSON.stringify({ path: result.path, hash: result.afterHash, bytesWritten: result.bytesWritten }));
        return;
      }

      // ── POST /vault/frontmatter — merge fields then write ──────────────────
      // Routes through writer.write so blocklist, traversal, validation,
      // conditional-write, and audit all apply uniformly (no guardrail bypass).
      if (url.pathname === '/vault/frontmatter' && req.method === 'POST') {
        const body = await readJsonBody(req, MAX_BODY_BYTES);
        const p = typeof body['path'] === 'string' ? body['path'] : '';
        const fields = body['fields'];
        if (!p) { res.writeHead(400).end(JSON.stringify({ error: 'path required' })); return; }
        if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
          res.writeHead(400).end(JSON.stringify({ error: 'fields must be an object' })); return;
        }
        const baseHash = typeof body['baseHash'] === 'string' ? body['baseHash'] : undefined;
        const reason = typeof body['reason'] === 'string' ? body['reason'] : undefined;
        // Merge into the current content (empty if the file is new).
        const current = isBlocked(p) ? null : indexer.readWithHash(p);
        const merged = mergeFrontmatter(current?.content ?? '', fields as Record<string, unknown>);
        const result = await writer.write(p, merged, {
          actor: 'human',
          ...(baseHash !== undefined ? { baseHash } : {}),
          ...(reason !== undefined ? { reason } : {}),
        });
        res.writeHead(200).end(JSON.stringify({ path: result.path, hash: result.afterHash }));
        return;
      }

      // ── GET /vault/audit — the tamper-evident write trail ──────────────────
      if (url.pathname === '/vault/audit') {
        const limitParam = url.searchParams.get('limit');
        const limit = limitParam ? Math.max(1, parseInt(limitParam, 10)) : undefined;
        const { entries, tamperedAt, signed, signatureTamperedAt, unsignedAt } = writer.readAudit(
          limit !== undefined ? { limit } : {},
        );
        res.end(JSON.stringify({
          entries,
          tampered: tamperedAt !== null,
          tamperedAt,
          // Signature verification (public verifiability): signatureValid is true
          // when every present signature checks out against signerDid.
          signed,
          signatureValid: signatureTamperedAt === null,
          signatureTamperedAt,
          unsignedAt,
          signerDid: identity.did,
        }));
        return;
      }

      if (url.pathname === '/vault/file') {
        const p = url.searchParams.get('path') ?? '';
        if (!p) { res.writeHead(400).end(JSON.stringify({ error: 'path required' })); return; }
        if (isBlocked(p)) { res.writeHead(403).end(JSON.stringify({ error: 'Access denied' })); return; }
        const idx = await indexer.getIndex();
        const entry = idx.entries.find(e => e.path === p);
        if (!entry) { res.writeHead(404).end(JSON.stringify({ error: 'File not found' })); return; }
        if (entry.mimeType.startsWith('video/')) {
          res.end(JSON.stringify({ path: p, mimeType: entry.mimeType, sizeBytes: entry.sizeBytes }));
          return;
        }
        if (entry.mimeType.startsWith('image/')) {
          const buf = indexer.readBinary(p);
          res.setHeader('Content-Type', entry.mimeType);
          res.end(buf ?? Buffer.alloc(0));
          return;
        }
        const rd = indexer.readWithHash(p);
        res.end(JSON.stringify({
          path: p,
          mimeType: entry.mimeType,
          content: rd?.content ?? '',
          hash: rd?.hash ?? null,
        }));
        return;
      }

      if (url.pathname === '/vault/search') {
        const q = url.searchParams.get('q') ?? '';
        if (!q) { res.writeHead(400).end(JSON.stringify({ error: 'q required' })); return; }
        const types = url.searchParams.get('types')?.split(',').filter(Boolean);
        await indexer.getIndex();
        const results = indexer.search(q, types);
        res.end(JSON.stringify(results.slice(0, 20)));
        return;
      }

      if (url.pathname === '/vault/refresh' && req.method === 'POST') {
        const idx = await indexer.rebuild();
        res.end(JSON.stringify({ agentId: idx.agentId, indexedAt: idx.indexedAt, totalFiles: idx.entries.length }));
        return;
      }

      res.writeHead(404).end(JSON.stringify({ error: 'Not found' }));
    } catch (err) {
      if (res.headersSent) { res.end(); return; }
      // VaultWriteError → its mapped status; BodyError → 413/400. Anything else
      // is an unexpected 500.
      if (sendWriteError(res, err)) return;
      console.error(`${HTTP_LOG_PREFIX} HTTP error:`, err);
      res.writeHead(500).end(JSON.stringify({ error: 'Internal error' }));
    }
  });
}

export async function startHttpServer(
  config: VaultServerConfig,
  options: HttpServerOptions,
): Promise<http.Server> {
  const server = createHttpServer(config, options);
  const bind = options.bind ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.on('error', reject);
    server.listen(options.port, bind, () => {
      console.error(`${HTTP_LOG_PREFIX} HTTP listening on ${bind}:${options.port}`);
      resolve();
    });
  });
  return server;
}
