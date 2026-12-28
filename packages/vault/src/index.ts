import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeAdapter, VaultEntry, VaultIndex, FileType, RuntimeId } from './types.js';
import { parseFrontmatter, extractDescription } from './frontmatter.js';
import { hashContent } from './hash.js';
import { isReadBlocked } from './paths.js';
import { VaultFts, type SearchResult } from './fts.js';

export { OpenClawAdapter } from './adapters/openclaw.js';
export { HermesAdapter } from './adapters/hermes.js';
export { VaultFts } from './fts.js';
export { parseFrontmatter, extractDescription, mergeFrontmatter } from './frontmatter.js';
export { VaultWriter } from './writer.js';
export type { WriterOptions, WriteContext, WriteResult } from './writer.js';
export { hashContent, hashesEqual } from './hash.js';
export { VaultWriteError, isVaultWriteError } from './errors.js';
export type { WriteErrorCode } from './errors.js';
export { resolveWorkspacePath, isReadBlocked, isWriteBlocked } from './paths.js';
export { validateVaultFile } from './validate.js';
export type { ValidationReport } from './validate.js';
export { validateFrontmatter, hasContract } from './schemas.js';
export type { FieldIssue } from './schemas.js';
export { AuditLog, loadOrCreateKey } from './audit.js';
export type { AuditEntry, AuditReadResult, AuditAppendInput } from './audit.js';
export {
  loadOrCreateIdentity,
  base58btcEncode,
  base58btcDecode,
  publicKeyFromDid,
  verifyAuditSignature,
  verifyAuditEntry,
  verifyAuditTrail,
} from './identity.js';
export type { AgentIdentity, AuditSigner, AuditVerifier, AuditTrailVerification } from './identity.js';
export type { VaultEntry, VaultIndex, RuntimeId, FileType, RuntimeAdapter, AdapterFile } from './types.js';
export type { SearchResult } from './fts.js';

const MIME: Record<string, string> = {
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.js': 'text/javascript',
  '.ts': 'text/typescript',
  '.sh': 'text/x-shellscript',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.pdf': 'application/pdf',
  '.jsonl': 'application/x-ndjson',
  '.csv': 'text/csv',
};

// Classification rules. Order matters — more specific patterns first.
// Patterns use (^|/) prefix so they match at the workspace root OR inside a
// subdirectory like `workspace/` that OpenClaw nests identity under in some
// versions. Tested in classifier.test.ts. When changing, update
// docs/agent-format.md too.
const PATH_TYPE_MAP: Array<[RegExp, FileType]> = [
  // Skill bundles
  [/(^|\/)skills?\//i, 'skill'],

  // Session — explicit task runs come before generic tasks/cron handling
  [/(^|\/)sessions?\//i, 'session'],
  [/(^|\/)tasks\/runs/i, 'session'],

  // Cron — scheduled task definitions
  [/(^|\/)(cron|schedules?)\//i, 'cron'],
  [/(^|\/)tasks\/(scheduled|cron)\//i, 'cron'],

  // Canvas — agent-generated artifacts
  [/(^|\/)(canvas|outputs)\//i, 'canvas'],

  // Memory — agent identity files (root or any subdirectory) + memory/bank/identity/db dirs
  [/(^|\/)(SOUL|AGENTS|IDENTITY|USER|HEARTBEAT|BOOTSTRAP|TOOLS)\.\w+$/i, 'memory'],
  [/(^|\/)(memory|bank|identity|db)\//i, 'memory'],

  // Config — known runtime configs at root + config-flavored dirs
  [/(^|\/)(openclaw|hermes|vessel|claude|mcp)\.json$/i, 'config'],
  [/(^|\/)(config|settings|privacy|\.openclaw|\.hermes)\//i, 'config'],
];

export class VaultIndexer {
  private adapter: RuntimeAdapter;
  private agentId: string;
  private fts: VaultFts;
  private index: VaultIndex | null = null;
  private indexedAt = 0;
  private staleMs: number;

  constructor(adapter: RuntimeAdapter, agentId: string, opts: { staleMs?: number } = {}) {
    this.adapter = adapter;
    this.agentId = agentId;
    this.staleMs = opts.staleMs ?? 5 * 60 * 1000;
    this.fts = new VaultFts();
  }

  async getIndex(force = false): Promise<VaultIndex> {
    if (!force && this.index && Date.now() - this.indexedAt < this.staleMs) {
      return this.index;
    }
    return this.rebuild();
  }

  async rebuild(): Promise<VaultIndex> {
    const files = (await this.adapter.listFiles()).filter((f) => !isReadBlocked(f.relPath));
    const entries: VaultEntry[] = files.map(f => this.toEntry(f.relPath, f.absPath, f.sizeBytes, f.modifiedAt));

    this.fts.rebuild(entries, relPath => this.readText(relPath));

    this.index = {
      agentId: this.agentId,
      runtime: this.adapter.runtimeId,
      workspaceRoot: this.adapter.workspaceRoot,
      indexedAt: new Date().toISOString(),
      entries,
    };
    this.indexedAt = Date.now();
    return this.index;
  }

  search(query: string, types?: string[]): SearchResult[] {
    const results = this.fts.search(query);
    if (!types?.length) return results;
    const typeSet = new Set(types);
    const entryMap = new Map(this.index?.entries.map(e => [e.path, e]) ?? []);
    return results.filter(r => {
      const entry = entryMap.get(r.path);
      return entry && typeSet.has(entry.type);
    });
  }

  readText(relPath: string): string | null {
    const abs = path.join(this.adapter.workspaceRoot, relPath);
    // Synthetic SQLite entries start with __sqlite__:
    if (abs.startsWith('__sqlite__:')) return null;
    try {
      return fs.readFileSync(abs, 'utf8');
    } catch {
      return null;
    }
  }

  // Read text plus the scheme-tagged content hash in one shot, so the server
  // can hand the client the baseHash it needs for a later conditional write
  // without re-reading the file. Returns null for unreadable/synthetic entries.
  readWithHash(relPath: string): { content: string; hash: string } | null {
    const content = this.readText(relPath);
    if (content === null) return null;
    return { content, hash: hashContent(content) };
  }

  readBinary(relPath: string): Buffer | null {
    const abs = path.join(this.adapter.workspaceRoot, relPath);
    try {
      return fs.readFileSync(abs);
    } catch {
      return null;
    }
  }

  getTree(depth = 0): TreeNode {
    const entries = this.index?.entries ?? [];
    return buildTree(entries, depth);
  }

  // Invalidate the cache so the next getIndex() rebuilds. Called by VaultWriter
  // after a successful write to satisfy the freshness invariant (#6) without
  // eager-rebuilding on every write — a burst of writes pays for one rebuild on
  // the next read, not N.
  markStale(): void {
    this.indexedAt = 0;
  }

  dispose(): void {
    this.fts.close();
  }

  private toEntry(relPath: string, absPath: string, sizeBytes: number, modifiedAt: Date): VaultEntry {
    const ext = path.extname(relPath).toLowerCase();
    const mimeType = MIME[ext] ?? 'application/octet-stream';
    const type = inferType(relPath);
    const entry: VaultEntry = {
      path: relPath,
      type,
      mimeType,
      sizeBytes,
      modifiedAt: modifiedAt.toISOString(),
    };

    if (mimeType === 'text/markdown' && !absPath.startsWith('__sqlite__:')) {
      try {
        const content = fs.readFileSync(absPath, 'utf8');
        const fm = parseFrontmatter(content);
        if (Object.keys(fm).length) entry.frontmatter = fm;
        const desc = extractDescription(content);
        if (desc) entry.description = desc;
      } catch {
        // skip unreadable files
      }
    }
    return entry;
  }
}

export function inferType(relPath: string): FileType {
  const p = relPath.replace(/\\/g, '/');
  for (const [pattern, type] of PATH_TYPE_MAP) {
    if (pattern.test(p)) return type;
  }
  return 'other';
}

export interface TreeNode {
  name: string;
  path: string;
  children?: TreeNode[];
  entry?: VaultEntry;
}

function buildTree(entries: VaultEntry[], maxDepth: number): TreeNode {
  const root: TreeNode = { name: '', path: '' };
  for (const entry of entries) {
    const parts = entry.path.split('/');
    let node = root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      const isLeaf = i === parts.length - 1;
      const childPath = parts.slice(0, i + 1).join('/');
      if (maxDepth > 0 && i >= maxDepth && !isLeaf) break;
      node.children ??= [];
      let child = node.children.find(c => c.name === part);
      if (!child) {
        child = { name: part, path: childPath };
        node.children.push(child);
      }
      if (isLeaf) child.entry = entry;
      else node = child;
    }
  }
  return root;
}
