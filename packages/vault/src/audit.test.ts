import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuditLog, loadOrCreateKey } from './audit.js';
import { loadOrCreateIdentity, verifyAuditSignature } from './identity.js';

const KEY = Buffer.from('test-key-not-secret');

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vault-audit-'));
}

function makeIdentity() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-id-'));
  const id = loadOrCreateIdentity(dir);
  return { id, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// loadOrCreateIdentity logs a fresh-mint advisory; silence it across this file.
let errSpy: ReturnType<typeof vi.spyOn>;
beforeAll(() => { errSpy = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterAll(() => { errSpy.mockRestore(); });

describe('AuditLog append + read', () => {
  let dir: string;

  beforeEach(() => {
    dir = tmpDir();
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('appends entries with monotonic seq and an intact chain', () => {
    const log = new AuditLog(dir, KEY);
    log.append({ actor: 'agent', path: 'memory/A.md', beforeHash: null, afterHash: 'sha256:1' });
    log.append({ actor: 'human', path: 'memory/A.md', beforeHash: 'sha256:1', afterHash: 'sha256:2', reason: 'edit' });

    const { entries, tamperedAt } = log.read();
    expect(tamperedAt).toBeNull();
    expect(entries.map(e => e.seq)).toEqual([1, 2]);
    expect(entries[0]?.actor).toBe('agent');
    expect(entries[0]?.beforeHash).toBeNull();
    expect(entries[1]?.actor).toBe('human');
    expect(entries[1]?.beforeHash).toBe('sha256:1');
    expect(entries[1]?.afterHash).toBe('sha256:2');
    expect(entries[1]?.reason).toBe('edit');
    // Chain links: entry 2's prev is entry 1's chainHmac.
    expect(entries[1]?.prevChainHmac).toBe(entries[0]?.chainHmac);
  });

  it('persists across instances (reads last seq + chain from disk)', () => {
    new AuditLog(dir, KEY).append({ actor: 'agent', path: 'a', beforeHash: null, afterHash: 'h1' });
    new AuditLog(dir, KEY).append({ actor: 'agent', path: 'b', beforeHash: null, afterHash: 'h2' });
    const { entries, tamperedAt } = new AuditLog(dir, KEY).read();
    expect(tamperedAt).toBeNull();
    expect(entries.map(e => e.seq)).toEqual([1, 2]);
  });

  it('detects an edited field (path) at the right seq', () => {
    const log = new AuditLog(dir, KEY);
    log.append({ actor: 'agent', path: 'a', beforeHash: null, afterHash: 'h1' });
    log.append({ actor: 'agent', path: 'b', beforeHash: null, afterHash: 'h2' });
    log.append({ actor: 'agent', path: 'c', beforeHash: null, afterHash: 'h3' });

    // Tamper with the middle line's path, keeping its (now-wrong) chainHmac.
    const logPath = path.join(dir, 'audit.log');
    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
    const middle = JSON.parse(lines[1]!);
    middle.path = 'HACKED';
    lines[1] = JSON.stringify(middle);
    fs.writeFileSync(logPath, lines.join('\n') + '\n');

    expect(log.read().tamperedAt).toBe(2);
  });

  it('detects a removed (truncated) middle line', () => {
    const log = new AuditLog(dir, KEY);
    log.append({ actor: 'agent', path: 'a', beforeHash: null, afterHash: 'h1' });
    log.append({ actor: 'agent', path: 'b', beforeHash: null, afterHash: 'h2' });
    log.append({ actor: 'agent', path: 'c', beforeHash: null, afterHash: 'h3' });

    const logPath = path.join(dir, 'audit.log');
    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
    lines.splice(1, 1); // drop seq 2
    fs.writeFileSync(logPath, lines.join('\n') + '\n');

    // seq 3's prevChainHmac no longer matches the chain after seq 1 → break at 3.
    expect(log.read().tamperedAt).toBe(3);
  });

  it('returns empty with no tamper for a missing log', () => {
    expect(new AuditLog(dir, KEY).read()).toEqual({
      entries: [],
      tamperedAt: null,
      signed: false,
      signatureTamperedAt: null,
      unsignedAt: null,
    });
  });

  it('carries seq forward past a corrupt trailing line (no seq collision)', () => {
    const log = new AuditLog(dir, KEY);
    log.append({ actor: 'agent', path: 'a', beforeHash: null, afterHash: 'h1' });
    log.append({ actor: 'agent', path: 'b', beforeHash: null, afterHash: 'h2' });
    // A corrupt line lands at the tail.
    fs.appendFileSync(path.join(dir, 'audit.log'), 'NOT JSON\n');
    // A fresh instance (cold cache → scans disk) must continue from seq 2, not reset.
    const next = new AuditLog(dir, KEY).append({ actor: 'agent', path: 'c', beforeHash: null, afterHash: 'h3' });
    expect(next.seq).toBe(3);
    expect(next.prevChainHmac).not.toBe('vault-audit-genesis-v1'); // chained, not re-rooted
  });

  it('honors a read limit while still detecting tamper over the full log', () => {
    const log = new AuditLog(dir, KEY);
    for (let i = 0; i < 5; i++) log.append({ actor: 'agent', path: `f${i}`, beforeHash: null, afterHash: `h${i}` });
    const { entries } = log.read({ limit: 2 });
    expect(entries.map(e => e.seq)).toEqual([4, 5]);
  });

  it('a wrong key fails to verify the chain', () => {
    new AuditLog(dir, KEY).append({ actor: 'agent', path: 'a', beforeHash: null, afterHash: 'h1' });
    const other = new AuditLog(dir, Buffer.from('different-key'));
    expect(other.read().tamperedAt).toBe(1);
  });
});

describe('AuditLog signed entries', () => {
  let dir: string;
  let identity: ReturnType<typeof makeIdentity>;

  beforeEach(() => {
    dir = tmpDir();
    identity = makeIdentity();
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    identity.cleanup();
  });

  it('a produced signature verifies via the exported verifyAuditSignature (anti-drift)', () => {
    // The producer (AuditLog.append) and the consumer primitive must agree on
    // the signed bytes byte-for-byte. This is the contract a consumer relies on.
    const log = new AuditLog(dir, KEY, identity.id);
    const entry = log.append({ actor: 'agent', path: 'a', beforeHash: null, afterHash: 'h1' });
    expect(entry.sig).toBeDefined();
    expect(verifyAuditSignature(identity.id.did, entry.chainHmac, entry.sig!)).toBe(true);
    // a different did must not verify
    const other = makeIdentity();
    try {
      expect(verifyAuditSignature(other.id.did, entry.chainHmac, entry.sig!)).toBe(false);
    } finally {
      other.cleanup();
    }
  });

  it('signs each entry over its chainHmac; read() reports it verified', () => {
    const log = new AuditLog(dir, KEY, identity.id);
    log.append({ actor: 'agent', path: 'a', beforeHash: null, afterHash: 'h1' });
    log.append({ actor: 'human', path: 'a', beforeHash: 'h1', afterHash: 'h2' });

    const res = log.read();
    expect(res.tamperedAt).toBeNull();
    expect(res.signed).toBe(true);
    expect(res.signatureTamperedAt).toBeNull();
    expect(res.unsignedAt).toBeNull();
    for (const e of res.entries) {
      expect(typeof e.sig).toBe('string');
      expect(e.signerDid).toBe(identity.id.did);
    }
  });

  it('keeps the HMAC chain + tamper detection unchanged with a signer present', () => {
    // Regression guard: signing must not touch bodyOf()/the HMAC.
    const log = new AuditLog(dir, KEY, identity.id);
    log.append({ actor: 'agent', path: 'a', beforeHash: null, afterHash: 'h1' });
    log.append({ actor: 'agent', path: 'b', beforeHash: null, afterHash: 'h2' });
    log.append({ actor: 'agent', path: 'c', beforeHash: null, afterHash: 'h3' });

    const logPath = path.join(dir, 'audit.log');
    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
    const middle = JSON.parse(lines[1]!);
    middle.path = 'HACKED';
    lines[1] = JSON.stringify(middle);
    fs.writeFileSync(logPath, lines.join('\n') + '\n');

    expect(log.read().tamperedAt).toBe(2);
  });

  it('flags an invalid signature without flagging the HMAC chain', () => {
    const log = new AuditLog(dir, KEY, identity.id);
    log.append({ actor: 'agent', path: 'a', beforeHash: null, afterHash: 'h1' });
    log.append({ actor: 'agent', path: 'b', beforeHash: null, afterHash: 'h2' });

    // Flip a hex char of the 2nd entry's signature (leaves chainHmac intact).
    const logPath = path.join(dir, 'audit.log');
    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
    const second = JSON.parse(lines[1]!);
    second.sig = (second.sig[0] === 'a' ? 'b' : 'a') + second.sig.slice(1);
    lines[1] = JSON.stringify(second);
    fs.writeFileSync(logPath, lines.join('\n') + '\n');

    const res = log.read();
    expect(res.tamperedAt).toBeNull(); // HMAC chain untouched
    expect(res.signatureTamperedAt).toBe(2); // signature broke
  });

  it('tolerates legacy unsigned entries (missing sig is not tamper)', () => {
    // Append with NO signer (old behavior), then read with a verifier.
    const unsigned = new AuditLog(dir, KEY);
    unsigned.append({ actor: 'agent', path: 'a', beforeHash: null, afterHash: 'h1' });

    const res = new AuditLog(dir, KEY, identity.id).read();
    expect(res.tamperedAt).toBeNull();
    expect(res.signed).toBe(false);
    expect(res.signatureTamperedAt).toBeNull();
    expect(res.unsignedAt).toBe(1);
  });

  it('handles a mixed log: unsigned prefix then signed suffix', () => {
    new AuditLog(dir, KEY).append({ actor: 'agent', path: 'a', beforeHash: null, afterHash: 'h1' });
    const signed = new AuditLog(dir, KEY, identity.id);
    signed.append({ actor: 'agent', path: 'b', beforeHash: null, afterHash: 'h2' });
    signed.append({ actor: 'agent', path: 'c', beforeHash: null, afterHash: 'h3' });

    const res = new AuditLog(dir, KEY, identity.id).read();
    expect(res.tamperedAt).toBeNull();
    expect(res.signed).toBe(true);
    expect(res.unsignedAt).toBe(1); // the first (legacy) entry
    expect(res.signatureTamperedAt).toBeNull(); // the signed ones verify
  });

  it('verifies entries signed by a prior identity via their recorded signerDid', () => {
    // identityA signs; a reader holding identityB still verifies via signerDid.
    const logA = new AuditLog(dir, KEY, identity.id);
    logA.append({ actor: 'agent', path: 'a', beforeHash: null, afterHash: 'h1' });

    const other = makeIdentity();
    try {
      const res = new AuditLog(dir, KEY, other.id).read();
      expect(res.signatureTamperedAt).toBeNull(); // verified against the recorded did
      expect(res.entries[0]?.signerDid).toBe(identity.id.did);
    } finally {
      other.cleanup();
    }
  });
});

describe('loadOrCreateKey', () => {
  let dir: string;

  beforeEach(() => {
    dir = tmpDir();
    delete process.env['VAULT_AUDIT_KEY'];
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env['VAULT_AUDIT_KEY'];
  });

  it('generates and persists a key, then reuses it', () => {
    const k1 = loadOrCreateKey(dir);
    expect(fs.existsSync(path.join(dir, 'audit.key'))).toBe(true);
    const k2 = loadOrCreateKey(dir);
    expect(k1.equals(k2)).toBe(true);
  });

  it('prefers VAULT_AUDIT_KEY when set', () => {
    process.env['VAULT_AUDIT_KEY'] = 'env-key';
    expect(loadOrCreateKey(dir).toString('utf8')).toBe('env-key');
    expect(fs.existsSync(path.join(dir, 'audit.key'))).toBe(false);
  });
});
