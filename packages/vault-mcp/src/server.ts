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
} from '@vessel/vault-index';

export const VAULT_VERSION = '0.1.0';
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

// Writer options shared by both transports. Audit is enabled only when writes
// are — the log lives next to the agent's token/index under ~/.vault/<agentId>/.
function writerOptions(config: VaultServerConfig): { writable: boolean; auditDir?: string } {
  const writable = config.writable ?? false;
  return writable ? { writable, auditDir: stateDirForAgent(config.agentId) } : { writable };
}

export function createVaultServer(config: VaultServerConfig): McpServer {
  const adapter = makeAdapter(config);
  const indexer = new VaultIndexer(
    adapter,
    config.agentId,
    config.staleMs !== undefined ? { staleMs: config.staleMs } : {}
  );

  // Both transports invoke the same write core (no second source of truth),
  // exactly as they share the indexer.
  const writer = new VaultWriter(indexer, adapter, writerOptions(config));

  const server = new McpServer({
    name: 'vault-mcp',
    version: VAULT_VERSION,
  });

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
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (isOriginAllowed(origin, allowed)) {
    res.setHeader('Access-Control-Allow-Origin', allowed.includes('*') ? '*' : (origin as string));
    res.setHeader('Vary', 'Origin');
  }
}

const PUBLIC_ROUTES = new Set(['/health', '/vault/health', '/vault/version']);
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
  // Same write core as the stdio transport. HTTP write routes (PUT /vault/file
  // etc.) land in M5; the seam is wired here.
  const writer = new VaultWriter(indexer, adapter, writerOptions(config));
  void writer; // write routes registered in M5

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
