import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { RuntimeAdapter } from './types.js';
import type { VaultIndexer } from './index.js';
import { VaultWriteError } from './errors.js';
import { resolveWorkspacePath, isWriteBlocked } from './paths.js';

export interface WriterOptions {
  writable: boolean;
  immutablePaths?: readonly string[];
  // audit/hmac fields are unused until M4; declared now so the seam is stable.
  auditDir?: string;
  hmacKey?: Buffer;
}

export interface WriteContext {
  actor: 'human' | 'agent';
  reason?: string;
  // baseHash drives optimistic concurrency in M2; ignored in M1.
  baseHash?: string;
}

export interface WriteResult {
  path: string;
  afterHash: string;
  bytesWritten: number;
}

// M1 hash: plain sha256 hex of the bytes. M2 introduces the scheme-tagged
// "sha256:<hex>" wire form (hash.ts) and the conditional-write comparison.
function sha256Hex(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * The write core. Lives in @vessel/vault-index so both transports (MCP stdio and
 * HTTP REST) invoke the same function — exactly as they share the read indexer.
 * The server files are thin adapters that map errors to status codes.
 *
 * M1 scope: resolve safely, enforce the write blocklist, refuse when not
 * writable, persist the file, refresh the index. Conditional writes (M2),
 * validation (M3), and audit (M4) hook in here later.
 */
export class VaultWriter {
  private readonly indexer: VaultIndexer;
  private readonly adapter: RuntimeAdapter;
  private readonly opts: WriterOptions;

  constructor(indexer: VaultIndexer, adapter: RuntimeAdapter, opts: WriterOptions) {
    this.indexer = indexer;
    this.adapter = adapter;
    this.opts = opts;
  }

  async write(relPath: string, content: string, _ctx: WriteContext): Promise<WriteResult> {
    // 1. Fail fast when writes are disabled — before resolving the path, so a
    //    read-only server leaks nothing about the filesystem (invariant #3).
    if (!this.opts.writable) {
      throw new VaultWriteError(
        'not_writable',
        'Writes are disabled. Start the server with --writable (or VAULT_WRITABLE=true).',
      );
    }

    // 2. Blocklist — never write secrets or runtime-internal control files
    //    (invariant #2). Checked before traversal-resolution is irrelevant;
    //    both run before any I/O.
    const immutablePaths = this.opts.immutablePaths ?? this.adapter.immutablePaths ?? [];
    if (isWriteBlocked(relPath, immutablePaths)) {
      throw new VaultWriteError('blocked', `Path is not writable: ${relPath}`);
    }

    // 3. Path-traversal safety — reject escapes BEFORE touching disk (invariant #4).
    const abs = resolveWorkspacePath(this.adapter.workspaceRoot, relPath);

    // Guard synthetic non-file entries (e.g. Hermes' __sqlite__: memories).
    if (abs.startsWith('__sqlite__:')) {
      throw new VaultWriteError('blocked', `Synthetic entry is not writable: ${relPath}`);
    }

    // 4. Persist. Create parent dirs as needed. EACCES (e.g. a :ro Docker mount)
    //    surfaces as a clear io_error rather than a raw stack trace.
    const buf = Buffer.from(content, 'utf8');
    try {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, buf);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const hint =
        code === 'EACCES' || code === 'EROFS'
          ? ' — workspace appears read-only; mount it :rw to enable writes'
          : '';
      throw new VaultWriteError('io_error', `Failed to write ${relPath}${hint}`, { cause: code });
    }

    // 5. Freshness (invariant #6): invalidate so the next read rebuilds and
    //    reflects this write. Cheaper than eager rebuild under write bursts.
    this.indexer.markStale();

    return {
      path: relPath,
      afterHash: sha256Hex(buf),
      bytesWritten: buf.byteLength,
    };
  }
}
