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

  // Last seq + chainHmac on disk, for chaining the next entry.
  private tail(): { lastSeq: number; lastChainHmac: string } {
    let raw: string;
    try {
      raw = fs.readFileSync(this.logPath, 'utf8');
    } catch {
      return { lastSeq: 0, lastChainHmac: GENESIS };
    }
    const lines = raw.split('\n').filter(l => l.trim());
    const last = lines[lines.length - 1];
    if (!last) return { lastSeq: 0, lastChainHmac: GENESIS };
    try {
      const e = JSON.parse(last) as AuditEntry;
      return { lastSeq: e.seq, lastChainHmac: e.chainHmac };
    } catch {
      // Unparseable tail — start a fresh link from genesis; read() will still
      // surface the corruption via tamperedAt.
      return { lastSeq: 0, lastChainHmac: GENESIS };
    }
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
    fs.appendFileSync(this.logPath, JSON.stringify(entry) + '\n', { mode: 0o600 });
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
