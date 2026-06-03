import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeAdapter } from './types.js';
import type { VaultIndexer } from './index.js';
import { VaultWriteError } from './errors.js';
import { resolveWorkspacePath, isWriteBlocked } from './paths.js';
import { hashContent, hashesEqual } from './hash.js';
import { validateVaultFile } from './validate.js';
import { AuditLog, type AuditReadResult } from './audit.js';
import type { AuditSigner, AuditVerifier } from './identity.js';

export interface WriterOptions {
  writable: boolean;
  immutablePaths?: readonly string[];
  // When set, every successful write appends a tamper-evident audit entry under
  // this dir (HMAC key persisted there, or VAULT_AUDIT_KEY). Omit to disable.
  auditDir?: string;
  // Overrides the persisted/env HMAC key (mainly for tests).
  hmacKey?: Buffer;
  // The agent's did:key identity. When set, audit entries are additionally
  // signed for public verifiability (verify with the public did, no shared key).
  signer?: AuditSigner & AuditVerifier;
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
 * concurrency (conditional writes via baseHash), schema validation, index
 * freshness, and a tamper-evident audit entry per successful write.
 */
export class VaultWriter {
  private readonly indexer: VaultIndexer;
  private readonly adapter: RuntimeAdapter;
  private readonly opts: WriterOptions;
  private readonly audit?: AuditLog;

  constructor(indexer: VaultIndexer, adapter: RuntimeAdapter, opts: WriterOptions) {
    this.indexer = indexer;
    this.adapter = adapter;
    this.opts = opts;
    // The key is loaded/created lazily on first append, so constructing the log
    // for a read-only or never-written server touches no disk.
    if (opts.auditDir) this.audit = new AuditLog(opts.auditDir, opts.hmacKey, opts.signer);
  }

  // Read the audit trail (for GET /vault/audit). Returns an empty, untampered
  // result when auditing is disabled so callers need no special-casing.
  readAudit(opts: { limit?: number } = {}): AuditReadResult {
    if (!this.audit) {
      return { entries: [], tamperedAt: null, signed: false, signatureTamperedAt: null, unsignedAt: null };
    }
    return this.audit.read(opts);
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

    // 4. Read the current bytes once — reused for the precondition check below
    //    and as the audit beforeHash (null when the file does not yet exist).
    let current: Buffer | null;
    try {
      current = fs.readFileSync(abs);
    } catch {
      current = null;
    }
    const beforeHash = current ? hashContent(current) : null;

    // Optimistic concurrency. If the caller pinned the hash it edited from, the
    // file must still match it. A missing file with a baseHash present means it
    // was deleted (or never existed) underneath the editor — also a precondition
    // failure. Omitting baseHash = unconditional write/create.
    if (ctx.baseHash && !hashesEqual(ctx.baseHash, beforeHash ?? '')) {
      throw new VaultWriteError(
        'precondition_failed',
        'File changed since it was read; re-read and retry.',
        { currentHash: beforeHash },
      );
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
    //    Note: the read-current-bytes (step 4) → writeFileSync sequence has no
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

    const afterHash = hashContent(buf);

    // 8. Audit (invariant #7). The file is the source of truth, not the log:
    //    the bytes already landed, so an audit failure is logged loudly but does
    //    NOT fail the write. A rejected write never reaches here, so it leaves
    //    no entry. Actor comes from WriteContext (server seam: stdio→agent,
    //    bearer-HTTP→human); V2.5 can pass a richer actor without touching this.
    if (this.audit) {
      try {
        this.audit.append({
          actor: ctx.actor,
          path: relPath,
          beforeHash,
          afterHash,
          ...(ctx.reason !== undefined ? { reason: ctx.reason } : {}),
        });
      } catch (err) {
        console.error(`[vault] audit append failed (write already persisted): ${relPath}`, err);
      }
    }

    return {
      path: relPath,
      afterHash,
      bytesWritten: buf.byteLength,
    };
  }
}
