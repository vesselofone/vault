import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  VaultIndexer,
  OpenClawAdapter,
  HermesAdapter,
  type TreeNode,
  type VaultEntry,
} from '@vessel/vault-index';

export interface VaultServerConfig {
  agentId: string;
  workspaceRoot: string;
  runtime: 'openclaw' | 'hermes';
  staleMs?: number;
}

// Paths that must never be served regardless of caller
const BLOCKED_PATHS = new Set(['.env', '.env.local', '.env.production', 'credentials']);
function isBlocked(p: string): boolean {
  const first = p.split('/')[0] ?? '';
  return BLOCKED_PATHS.has(first) || BLOCKED_PATHS.has(p);
}

export function createVaultServer(config: VaultServerConfig): McpServer {
  const adapter =
    config.runtime === 'hermes'
      ? new HermesAdapter(config.workspaceRoot)
      : new OpenClawAdapter(config.workspaceRoot);

  const indexer = new VaultIndexer(
    adapter,
    config.agentId,
    config.staleMs !== undefined ? { staleMs: config.staleMs } : {}
  );

  const server = new McpServer({
    name: 'vault-mcp',
    version: '0.1.0',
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
  server.tool(
    'read_vault_file',
    'Read the content of a file in the agent workspace.',
    { path: z.string().describe('Relative path to the file') },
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
        return {
          content: [{ type: 'text', text: JSON.stringify({ path: filePath, mimeType: entry.mimeType, sizeBytes: entry.sizeBytes, note: 'video content not served inline' }) }],
        };
      }

      if (isImage) {
        const buf = indexer.readBinary(filePath);
        if (!buf) return { content: [{ type: 'text', text: 'Could not read file.' }], isError: true };
        return {
          content: [{ type: 'image', data: buf.toString('base64'), mimeType: entry.mimeType }],
        };
      }

      const text = indexer.readText(filePath);
      if (text === null) {
        return { content: [{ type: 'text', text: 'Could not read file.' }], isError: true };
      }
      return { content: [{ type: 'text', text }] };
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

  return server;
}

export async function startStdioServer(config: VaultServerConfig): Promise<void> {
  const server = createVaultServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
