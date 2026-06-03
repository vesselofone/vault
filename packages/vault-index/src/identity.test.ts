import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// loadOrCreateIdentity logs an advisory on every fresh mint; silence it here and
// expose the spy so the ephemeral test can assert on it.
let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { errSpy = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { errSpy.mockRestore(); });
import {
  loadOrCreateIdentity,
  base58btcEncode,
  base58btcDecode,
  verifyAuditSignature,
  verifyAuditEntry,
  verifyAuditTrail,
} from './identity.js';

// A fixed PKCS8 Ed25519 key and its expected did:key — a known-answer regression
// guard on the multicodec + base58btc encoding. (Every Ed25519 did:key begins
// `z6Mk`; a wrong multicodec or alphabet would change this string.)
const FIXED_PEM = `-----BEGIN PRIVATE KEY-----
MC4CAQAwBQYDK2VwBCIEIJemJIruS3IOkcQ7PJAfeDO4gL/ifSkCJlmDb/ZCbz21
-----END PRIVATE KEY-----
`;
const FIXED_DID = 'did:key:z6MkhqtuadWfVyqY2Rk86jjsNPpBG7bR13hvVo1ec5Zbg1Bz';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vault-id-'));
}

describe('base58btc', () => {
  it('encodes the leading-zero vector', () => {
    expect(base58btcEncode(Buffer.from([0, 0, 1]))).toBe('112');
    expect(base58btcEncode(Buffer.from([0]))).toBe('1');
    expect(base58btcEncode(Buffer.from([]))).toBe('');
  });

  it('round-trips arbitrary bytes (including leading zeros)', () => {
    for (const v of [[1, 2, 3, 255, 0, 7], [0, 0, 0, 9], [42], [255, 255, 255]]) {
      const buf = Buffer.from(v);
      expect(base58btcDecode(base58btcEncode(buf)).equals(buf)).toBe(true);
    }
  });

  it('rejects an invalid base58 character', () => {
    expect(() => base58btcDecode('0OIl')).toThrow();
  });
});

describe('loadOrCreateIdentity', () => {
  let dir: string;

  beforeEach(() => {
    dir = tmpDir();
    delete process.env['VAULT_IDENTITY_KEY'];
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env['VAULT_IDENTITY_KEY'];
  });

  it('derives the expected did:key from a fixed PEM (known-answer)', () => {
    process.env['VAULT_IDENTITY_KEY'] = FIXED_PEM;
    const id = loadOrCreateIdentity(dir);
    expect(id.did).toBe(FIXED_DID);
    expect(id.did).toBe(`did:key:${id.publicKeyMultibase}`);
    // VAULT_IDENTITY_KEY wins → no file written.
    expect(fs.existsSync(path.join(dir, 'identity.key'))).toBe(false);
  });

  it('did:key decodes to the 0xed01 multicodec + 32 raw bytes', () => {
    process.env['VAULT_IDENTITY_KEY'] = FIXED_PEM;
    const id = loadOrCreateIdentity(dir);
    const decoded = base58btcDecode(id.publicKeyMultibase.slice(1)); // strip 'z'
    expect(decoded.length).toBe(34);
    expect(decoded[0]).toBe(0xed);
    expect(decoded[1]).toBe(0x01);
  });

  it('generates and persists identity.key (0600), then reuses it', () => {
    const a = loadOrCreateIdentity(dir);
    const keyPath = path.join(dir, 'identity.key');
    expect(fs.existsSync(keyPath)).toBe(true);
    // 0600 perms (skip the assertion on platforms without POSIX modes).
    if (process.platform !== 'win32') {
      expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
    }
    const b = loadOrCreateIdentity(dir);
    expect(b.did).toBe(a.did); // stable across reloads
  });

  it('signs and verifies; a flipped bit fails', () => {
    const id = loadOrCreateIdentity(dir);
    const msg = Buffer.from('audit-chain-head');
    const sig = id.sign(msg);
    expect(sig.length).toBe(64);
    expect(id.verify(msg, sig)).toBe(true);
    expect(id.verify(Buffer.from('audit-chain-heaD'), sig)).toBe(false);
    const bad = Buffer.from(sig);
    bad[0] = (bad[0] ?? 0) ^ 0xff;
    expect(id.verify(msg, bad)).toBe(false);
  });

  it('verifies a signature made by a different identity via its did', () => {
    const a = loadOrCreateIdentity(dir);
    const dirB = tmpDir();
    try {
      const b = loadOrCreateIdentity(dirB);
      expect(a.did).not.toBe(b.did);
      const msg = Buffer.from('signed-by-A');
      const sig = a.sign(msg);
      // B verifies A's signature when told A's did; rejects when told its own.
      expect(b.verify(msg, sig, a.did)).toBe(true);
      expect(b.verify(msg, sig, b.did)).toBe(false);
    } finally {
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('throws a clear error for a malformed VAULT_IDENTITY_KEY', () => {
    process.env['VAULT_IDENTITY_KEY'] = 'deadbeef-not-a-pem';
    expect(() => loadOrCreateIdentity(dir)).toThrow(/PKCS8 PEM/);
  });

  it('falls back to an ephemeral identity (no crash) when state cannot be persisted', () => {
    // A FILE where the state dir should be → mkdir/write throws (read-only-FS proxy).
    const blocker = path.join(dir, 'blocker');
    fs.writeFileSync(blocker, 'x');
    const id = loadOrCreateIdentity(blocker);
    expect(id.did.startsWith('did:key:z')).toBe(true); // usable did this process
    const sig = id.sign(Buffer.from('m'));
    expect(id.verify(Buffer.from('m'), sig)).toBe(true); // signs/verifies in-process
    expect(fs.existsSync(path.join(blocker, 'identity.key'))).toBe(false); // nothing persisted
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('EPHEMERAL')); // warned
  });
});

describe('verifyAuditEntry / verifyAuditTrail (consumer zero-trust)', () => {
  let dir: string;
  let id: ReturnType<typeof loadOrCreateIdentity>;

  beforeEach(() => {
    dir = tmpDir();
    id = loadOrCreateIdentity(dir);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const signed = (seq: number, chainHmac: string) => ({
    seq,
    chainHmac,
    sig: id.sign(Buffer.from(chainHmac)).toString('hex'),
  });

  it('verifies a correctly signed entry against the did', () => {
    expect(verifyAuditEntry(id.did, signed(1, 'chainhmac-1'))).toBe(true);
  });

  it('verifyAuditSignature (the consumer primitive) verifies / rejects correctly', () => {
    const e = signed(1, 'chainhmac-1');
    expect(verifyAuditSignature(id.did, e.chainHmac, e.sig)).toBe(true);
    expect(verifyAuditSignature(id.did, 'chainhmac-2', e.sig)).toBe(false); // wrong message
    expect(verifyAuditSignature('did:key:zNOTVALID0', e.chainHmac, e.sig)).toBe(false); // bad did
  });

  it('rejects a tampered chainHmac, an unsigned entry, and a foreign did', () => {
    const e = signed(1, 'chainhmac-1');
    expect(verifyAuditEntry(id.did, { ...e, chainHmac: 'chainhmac-X' })).toBe(false);
    expect(verifyAuditEntry(id.did, { chainHmac: 'chainhmac-1' })).toBe(false); // no sig
    const dirB = tmpDir();
    try {
      const idB = loadOrCreateIdentity(dirB);
      expect(verifyAuditEntry(idB.did, e)).toBe(false); // signed by id, not idB
    } finally {
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('verifyAuditTrail reports clean for an all-signed, valid trail', () => {
    const entries = [signed(1, 'h1'), signed(2, 'h2'), signed(3, 'h3')];
    expect(verifyAuditTrail(id.did, entries)).toEqual({
      signed: true,
      signatureValid: true,
      signatureTamperedAt: null,
      unsignedAt: null,
    });
  });

  it('verifyAuditTrail flags first bad signature and first unsigned entry', () => {
    const bad = signed(2, 'h2');
    bad.sig = (bad.sig[0] === 'a' ? 'b' : 'a') + bad.sig.slice(1);
    const r = verifyAuditTrail(id.did, [signed(1, 'h1'), bad, { seq: 3, chainHmac: 'h3' }]);
    expect(r).toEqual({ signed: true, signatureValid: false, signatureTamperedAt: 2, unsignedAt: 3 });
  });

  it('verifyAuditTrail treats an undecodable did as all-invalid', () => {
    const r = verifyAuditTrail('did:key:zNOTVALID0', [signed(1, 'h1')]);
    expect(r.signatureValid).toBe(false);
    expect(r.signatureTamperedAt).toBe(1);
  });
});
