import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeAdapter } from './types.js';
import type { VaultIndexer } from './index.js';
import { VaultWriteError } from './errors.js';
import { resolveWorkspacePath, isWriteBlocked } from './paths.js';
import { hashContent, hashesEqual } from './hash.js';
import { validateVaultFile } from './validate.js';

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
  // Scheme-tagged hash the edit was based on. When set, the write is conditional
  // (optimistic concurrency): it's rejected with precondition_failed if the file
  // no longer matches. Omit for an unconditional write/create.
  baseHash?: string;
}

export interface WriteResult {
  path: string;
  afterHash: string;
  bytesWritten: number;
}

/**
 * The write core. Lives in @vessel/vault-index so both transports (MCP stdio and
 * HTTP REST) invoke the same function — exactly as they share the read indexer.
 * The server files are thin adapters that map errors to status codes.
 *
 * Enforces: writable opt-in, write blocklist, path-traversal safety, optimistic
 * concurrency (conditional writes via baseHash), and index freshness after a
 * write. Schema validation (M3) and audit (M4) hook in here later.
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

  async write(relPath: string, content: string, ctx: WriteContext): Promise<WriteResult> {
    // 1. Fail fast when writes are disabled — before resolving the path, so a
    //    read-only server leaks nothing about the filesystem (invariant #3).
    if (!this.opts.writable) {
      throw new VaultWriteError(
        'not_writable',
        'Writes are disabled. Start the server with --writable (or VAULT_WRITABLE=true).',
      );
    }

    // 2. Blocklist — never write secrets or runtime-internal control files
    //    (invariant #2). Runs before path resolution; both precede any I/O, so
    //    their relative order doesn't matter for safety.
    const immutablePaths = this.opts.immutablePaths ?? this.adapter.immutablePaths ?? [];
    if (isWriteBlocked(relPath, immutablePaths)) {
      throw new VaultWriteError('blocked', `Path is not writable: ${relPath}`);
    }

    // 3. Path-traversal safety — reject escapes BEFORE touching disk (invariant #4).
    // Synthetic non-file entries (e.g. Hermes' __sqlite__: memories) are guarded
    // upstream by the adapter's immutablePaths (db/memories.jsonl), so they never
    // reach the resolve step — no separate check needed here.
    const abs = resolveWorkspacePath(this.adapter.workspaceRoot, relPath);

    // 4. Optimistic concurrency. If the caller pinned the hash it edited from,
    //    the file must still match it. A missing file with a baseHash present
    //    means it was deleted (or never existed) underneath the editor — also a
    //    precondition failure. Omitting baseHash = unconditional write/create.
    if (ctx.baseHash) {
      let current: Buffer | null;
      try {
        current = fs.readFileSync(abs);
      } catch {
        current = null;
      }
      const currentHash = current ? hashContent(current) : null;
      if (!currentHash || !hashesEqual(ctx.baseHash, currentHash)) {
        throw new VaultWriteError(
          'precondition_failed',
          'File changed since it was read; re-read and retry.',
          { currentHash },
        );
      }
    }

    // 5. Schema validation (M3). Identity types (memory/skill/cron) must satisfy
    //    their frontmatter contract before we persist; config/other/session
    //    round-trip bytes and are never blocked here. The error carries the
    //    offending field(s) so a UI can point at exactly what's wrong.
    const report = validateVaultFile(relPath, content);
    if (!report.valid) {
      throw new VaultWriteError('validation_failed', `Invalid ${report.type} frontmatter`, {
        issues: report.issues,
      });
    }

    // 6. Persist. Create parent dirs as needed. EACCES (e.g. a :ro Docker mount)
    //    surfaces as a clear io_error rather than a raw stack trace.
    //    Note: the read-current-hash (step 4) → writeFileSync sequence has no
    //    await between them, so it's atomic within Node's single-threaded model.
    //    The optimistic-concurrency guarantee depends on keeping it that way —
    //    do NOT introduce an await between the hash check and the write.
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

    // 7. Freshness (invariant #6): invalidate so the next read rebuilds and
    //    reflects this write. Cheaper than eager rebuild under write bursts.
    this.indexer.markStale();

    return {
      path: relPath,
      afterHash: hashContent(buf),
      bytesWritten: buf.byteLength,
    };
  }
}
