import fs from 'node:fs';
import path from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';

// Append-only, HMAC-chained audit log (invariant #7: tamper-evident). One JSONL
// line per successful write, under ~/.vault/<agentId>/audit.log. Each entry's
// chainHmac signs (prevChainHmac + the entry's content), so altering, removing,
// or reordering any line breaks the chain from that point on — detected on read.
//
// The key never leaves the host. Without it, tampering by anyone who can't
// forge HMAC-SHA256 is detectable; it is not an access-control mechanism.

const GENESIS = 'vault-audit-genesis-v1';
const LOG_PREFIX = '[vault]';

export interface AuditEntry {
  seq: number;
  actor: 'human' | 'agent';
  when: string; // ISO8601
  path: string;
  beforeHash: string | null; // null when the file did not exist (creation)
  afterHash: string;
  reason?: string;
  prevChainHmac: string;
  chainHmac: string;
}

export interface AuditReadResult {
  entries: AuditEntry[];
  // seq of the first entry whose chain does not verify, or null if intact.
  tamperedAt: number | null;
}

export interface AuditAppendInput {
  actor: 'human' | 'agent';
  path: string;
  beforeHash: string | null;
  afterHash: string;
  reason?: string;
}

// The content fields an entry's HMAC covers, in a FIXED key order so the
// serialization is identical on append and on re-verification at read time.
type AuditBody = Omit<AuditEntry, 'prevChainHmac' | 'chainHmac'>;

function bodyOf(e: AuditBody): AuditBody {
  // Reconstruct in canonical order; include reason only when present so the
  // serialized form matches what append() signed.
  const body: AuditBody = {
    seq: e.seq,
    actor: e.actor,
    when: e.when,
    path: e.path,
    beforeHash: e.beforeHash,
    afterHash: e.afterHash,
  };
  if (e.reason !== undefined) body.reason = e.reason;
  return body;
}

/**
 * Resolve the audit HMAC key: VAULT_AUDIT_KEY env wins; otherwise a per-agent
 * key persisted (hex, 0600) at <auditDir>/audit.key, generated on first use.
 * Mirrors auth.ts's token persistence.
 */
export function loadOrCreateKey(auditDir: string): Buffer {
  // VAULT_AUDIT_KEY is taken as raw UTF-8 bytes — any opaque string works and is
  // stable per deployment. Note it is NOT hex-decoded (unlike the persisted
  // audit.key file), so setting it to a hex string uses the bytes of that string,
  // not the decoded value. That's fine; just don't expect it to equal a file key.
  const fromEnv = process.env['VAULT_AUDIT_KEY'];
  if (fromEnv) return Buffer.from(fromEnv, 'utf8');

  const keyPath = path.join(auditDir, 'audit.key');
  if (fs.existsSync(keyPath)) {
    const hex = fs.readFileSync(keyPath, 'utf8').trim();
    if (hex) return Buffer.from(hex, 'hex');
  }
  fs.mkdirSync(auditDir, { recursive: true });
  const key = randomBytes(32);
  fs.writeFileSync(keyPath, key.toString('hex') + '\n', { mode: 0o600 });
  return key;
}

export class AuditLog {
  private readonly dir: string;
  private readonly logPath: string;
  private readonly providedKey: Buffer | undefined;
  private keyCache: Buffer | null = null;
  // Cached after the first read so subsequent appends are O(1) — this instance
  // is the sole appender (one process owns the log), so the in-memory tail stays
  // authoritative. Reset to null only if we ever needed to re-read externally.
  private tailCache: { lastSeq: number; lastChainHmac: string } | null = null;

  // providedKey overrides the persisted key (used in tests / explicit config).
  // When omitted, the key is loaded/created lazily on first append or read, so a
  // read-only server never touches the audit dir.
  constructor(auditDir: string, providedKey?: Buffer) {
    this.dir = auditDir;
    this.logPath = path.join(auditDir, 'audit.log');
    this.providedKey = providedKey;
  }

  private key(): Buffer {
    if (this.keyCache) return this.keyCache;
    this.keyCache = this.providedKey ?? loadOrCreateKey(this.dir);
    return this.keyCache;
  }

  private hmac(prevChainHmac: string, body: AuditBody): string {
    return createHmac('sha256', this.key())
      .update(prevChainHmac + JSON.stringify(bodyOf(body)))
      .digest('hex');
  }

  // Last seq + chainHmac for chaining the next entry. Read from disk once (O(n)),
  // then cached; append() updates the cache so steady-state appends are O(1).
  private tail(): { lastSeq: number; lastChainHmac: string } {
    if (this.tailCache) return this.tailCache;
    this.tailCache = this.scanTailFromDisk();
    return this.tailCache;
  }

  // Find the LAST PARSEABLE entry, scanning from the end. Carrying forward its
  // seq (rather than resetting to genesis on a corrupt trailing line) keeps
  // numbering collision-free; read() still surfaces the corrupt line via
  // tamperedAt. An empty/missing log starts at genesis.
  private scanTailFromDisk(): { lastSeq: number; lastChainHmac: string } {
    let raw: string;
    try {
      raw = fs.readFileSync(this.logPath, 'utf8');
    } catch {
      return { lastSeq: 0, lastChainHmac: GENESIS };
    }
    const lines = raw.split('\n').filter(l => l.trim());
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const e = JSON.parse(lines[i]!) as AuditEntry;
        return { lastSeq: e.seq, lastChainHmac: e.chainHmac };
      } catch {
        // skip a corrupt line and keep scanning backward for the last good one
      }
    }
    return { lastSeq: 0, lastChainHmac: GENESIS };
  }

  append(input: AuditAppendInput): AuditEntry {
    fs.mkdirSync(this.dir, { recursive: true });
    const { lastSeq, lastChainHmac } = this.tail();
    const body: AuditBody = {
      seq: lastSeq + 1,
      actor: input.actor,
      when: new Date().toISOString(),
      path: input.path,
      beforeHash: input.beforeHash,
      afterHash: input.afterHash,
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
    };
    const chainHmac = this.hmac(lastChainHmac, body);
    const entry: AuditEntry = { ...body, prevChainHmac: lastChainHmac, chainHmac };
    // `mode` applies only when this call creates the file; the first append makes
    // it 0600, later appends inherit it.
    fs.appendFileSync(this.logPath, JSON.stringify(entry) + '\n', { mode: 0o600 });
    // Advance the cached tail so the next append is O(1).
    this.tailCache = { lastSeq: entry.seq, lastChainHmac: entry.chainHmac };
    return entry;
  }

  read(opts: { limit?: number } = {}): AuditReadResult {
    let raw: string;
    try {
      raw = fs.readFileSync(this.logPath, 'utf8');
    } catch {
      return { entries: [], tamperedAt: null };
    }
    const lines = raw.split('\n').filter(l => l.trim());
    const entries: AuditEntry[] = [];
    let tamperedAt: number | null = null;
    let prev = GENESIS;

    for (const line of lines) {
      let e: AuditEntry;
      try {
        e = JSON.parse(line) as AuditEntry;
      } catch {
        // A line we can't even parse is tampering; we can't know its seq.
        if (tamperedAt === null) tamperedAt = -1;
        continue;
      }
      const expected = this.hmac(prev, e);
      if (tamperedAt === null && (e.prevChainHmac !== prev || e.chainHmac !== expected)) {
        tamperedAt = e.seq;
      }
      entries.push(e);
      // Advance using the recorded chainHmac so a single edit flags exactly the
      // first broken link rather than cascading to every later entry.
      prev = e.chainHmac;
    }

    const out = opts.limit !== undefined ? entries.slice(-opts.limit) : entries;
    return { entries: out, tamperedAt };
  }
}
