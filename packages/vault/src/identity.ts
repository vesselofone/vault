import fs from 'node:fs';
import path from 'node:path';
import {
  generateKeyPairSync,
  createPrivateKey,
  createPublicKey,
  sign as edSign,
  verify as edVerify,
  type KeyObject,
} from 'node:crypto';

// Self-owned agent identity: one locally-minted Ed25519 keypair per agent. The
// public key encodes as a W3C did:key (registry-less, offline, self-certifying —
// no account, no central authority); the private key signs the audit log so a
// third party can verify it with the public key alone, no shared secret.
//
// The private key lives at <stateDir>/identity.key (0600) and is NEVER written
// to an export bundle — a shareable .agent carries only the public did:key. See
// docs/agent-format.md "Agent identity". Signing gives PUBLIC VERIFIABILITY, not
// forge-resistance against the key-holder; true operator non-repudiation needs
// external anchoring (deferred — see audit.ts).

// Bitcoin/IPFS base58 alphabet. Pinned as a constant: a typo here silently
// corrupts every did, so it is covered by a known-answer test in identity.test.ts.
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

// Multicodec prefix for an Ed25519 public key is the unsigned-varint of 0xed,
// which is the TWO bytes 0xed 0x01 (0xed > 0x7f, so it needs a continuation
// byte). This is the classic did:key footgun — it is NOT a single 0xed byte.
const ED25519_PUB_MULTICODEC = Buffer.from([0xed, 0x01]);

const DID_KEY_PREFIX = 'did:key:';

export function base58btcEncode(buf: Buffer): string {
  // Each leading zero byte maps to a literal '1' (spec leading-zero handling).
  let zeros = 0;
  while (zeros < buf.length && buf[zeros] === 0) zeros++;

  // base-256 → base-58 via repeated division over a little-endian digit array.
  const digits: number[] = [];
  for (let i = zeros; i < buf.length; i++) {
    let carry = buf[i]!;
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j]! << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }

  let out = '1'.repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += BASE58_ALPHABET[digits[i]!];
  return out;
}

export function base58btcDecode(str: string): Buffer {
  let zeros = 0;
  while (zeros < str.length && str[zeros] === '1') zeros++;

  const bytes: number[] = []; // little-endian
  for (let i = zeros; i < str.length; i++) {
    const val = BASE58_ALPHABET.indexOf(str[i]!);
    if (val < 0) throw new Error(`invalid base58 character: ${str[i]}`);
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j]! * 58;
      bytes[j] = carry & 0xff;
      carry = carry >> 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry = carry >> 8;
    }
  }

  return Buffer.from([...new Array<number>(zeros).fill(0), ...bytes.reverse()]);
}

// SPKI DER for an Ed25519 public key is a fixed 44 bytes: a 12-byte prefix then
// the 32 raw key bytes. Slice the prefix to get the raw key (copied, since
// subarray shares the underlying memory).
function rawEd25519Pub(pub: KeyObject): Buffer {
  const der = pub.export({ type: 'spki', format: 'der' }) as Buffer;
  return Buffer.from(der.subarray(der.length - 32));
}

function encodeDidKey(rawPub: Buffer): { did: string; publicKeyMultibase: string } {
  const publicKeyMultibase = 'z' + base58btcEncode(Buffer.concat([ED25519_PUB_MULTICODEC, rawPub]));
  return { did: `${DID_KEY_PREFIX}${publicKeyMultibase}`, publicKeyMultibase };
}

// Reverse a did:key string back to a verifying public key. Only Ed25519
// (multicodec 0xed01, multibase base58btc 'z') is supported. Exported so a
// consumer (e.g. a console verifying an agent's audit trail) can decode the
// public key from the did alone — no shared secret, no server trust.
export function publicKeyFromDid(did: string): KeyObject {
  const mb = did.startsWith(DID_KEY_PREFIX) ? did.slice(DID_KEY_PREFIX.length) : did;
  if (!mb.startsWith('z')) throw new Error(`unsupported did:key multibase: ${did}`);
  const decoded = base58btcDecode(mb.slice(1));
  if (decoded.length !== ED25519_PUB_MULTICODEC.length + 32 || decoded[0] !== 0xed || decoded[1] !== 0x01) {
    throw new Error(`not an Ed25519 did:key: ${did}`);
  }
  const raw = decoded.subarray(2);
  return createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') },
    format: 'jwk',
  });
}

// Signs audit entries. Declared in this module so audit.ts can depend on the
// interface without a circular import (audit ← identity, never the reverse).
export interface AuditSigner {
  readonly did: string;
  sign(data: Buffer): Buffer;
}

// Verifies audit signatures, optionally against a foreign did (for logs signed
// by a prior identity after a re-mint).
export interface AuditVerifier {
  verify(data: Buffer, sig: Buffer, did?: string): boolean;
}

export interface AgentIdentity extends AuditSigner, AuditVerifier {
  readonly did: string;
  readonly publicKeyMultibase: string;
}

/**
 * Load the agent's Ed25519 identity, minting one on first use. Precedence mirrors
 * loadOrCreateKey (audit.ts):
 *   VAULT_IDENTITY_KEY env (PKCS8 PEM) > <stateDir>/identity.key (PEM, 0600) > generate.
 *
 * Note VAULT_IDENTITY_KEY is a PKCS8 PEM — different semantics from
 * VAULT_AUDIT_KEY (raw UTF-8 bytes). Losing identity.key re-mints a new did
 * (identity discontinuity); back up ~/.vault/<agentId>/identity.key to keep it.
 */
export function loadOrCreateIdentity(stateDir: string): AgentIdentity {
  const { key: priv, source } = loadOrCreatePrivateKey(stateDir);
  const pub = createPublicKey(priv);
  const { did, publicKeyMultibase } = encodeDidKey(rawEd25519Pub(pub));

  // Surface a freshly-minted or ephemeral identity at boot — both signal that
  // the did (and the audit chain) will reset on container recreate unless the
  // operator persists the state dir or sets VAULT_IDENTITY_KEY.
  if (source === 'ephemeral') {
    console.error(
      `[vault] WARNING: could not persist the agent identity key (read-only filesystem and no VAULT_IDENTITY_KEY). ` +
        `Using an EPHEMERAL identity ${did} for this process — it WILL change on restart. ` +
        `Set VAULT_IDENTITY_KEY (a PKCS8 PEM) for a stable identity.`,
    );
  } else if (source === 'minted') {
    console.error(
      `[vault] minted a new agent identity ${did} at ${path.join(stateDir, 'identity.key')}. ` +
        `Persist this directory (e.g. a mounted volume) or set VAULT_IDENTITY_KEY, ` +
        `or the did and audit chain reset on every container recreate/redeploy.`,
    );
  }

  const verifierCache = new Map<string, KeyObject>();

  return {
    did,
    publicKeyMultibase,
    sign(data: Buffer): Buffer {
      return edSign(null, data, priv);
    },
    verify(data: Buffer, sig: Buffer, vDid?: string): boolean {
      try {
        let key: KeyObject;
        if (vDid && vDid !== did) {
          const cached = verifierCache.get(vDid);
          key = cached ?? publicKeyFromDid(vDid);
          if (!cached) verifierCache.set(vDid, key);
        } else {
          key = pub;
        }
        return edVerify(null, data, key, sig);
      } catch {
        return false;
      }
    },
  };
}

// ── Consumer-side verification (zero-trust) ─────────────────────────────────
// These let any consumer independently verify an agent's audit trail using only
// the public did — NOT trusting the server's self-reported signatureValid. They
// are pure (node:crypto only); a consumer can import just these without running
// a vault. The signature covers the entry's chainHmac (see audit.ts).

function verifyWithKey(pub: KeyObject, chainHmac: string, sigHex: string): boolean {
  try {
    // Buffer.from(chainHmac) defaults to utf8 — this MUST mirror append() in
    // audit.ts (sign(Buffer.from(chainHmac))) byte-for-byte or signatures drift.
    return edVerify(null, Buffer.from(chainHmac), pub, Buffer.from(sigHex, 'hex'));
  } catch {
    return false;
  }
}

/**
 * The low-level primitive. Verify a hex Ed25519 signature over a `chainHmac`
 * string against a `did:key`. Contract (from audit.ts, kept here so it can't
 * drift in a consumer): `sig = hex(Ed25519_sign(Buffer.from(chainHmac, 'utf8')))`.
 * Pure node:crypto — no fs, no SQLite. Importable via `@vesselofone/vault/verify`.
 */
export function verifyAuditSignature(did: string, chainHmac: string, sigHex: string): boolean {
  let pub: KeyObject;
  try {
    pub = publicKeyFromDid(did);
  } catch {
    return false;
  }
  return verifyWithKey(pub, chainHmac, sigHex);
}

/** Verify one entry's signature against `did`. False if unsigned/invalid. */
export function verifyAuditEntry(did: string, entry: { chainHmac: string; sig?: string }): boolean {
  return entry.sig !== undefined && verifyAuditSignature(did, entry.chainHmac, entry.sig);
}

export interface AuditTrailVerification {
  signed: boolean; // any entry carried a signature
  signatureValid: boolean; // every signature present verifies against `did`
  signatureTamperedAt: number | null; // first seq whose signature does not verify
  unsignedAt: number | null; // first seq lacking a signature (legacy/unsigned)
}

/**
 * Verify a whole audit trail against a PINNED `did` (the zero-trust posture: the
 * consumer pins the agent's registered did and re-checks every signature itself,
 * rather than trusting the server's reported fields). An entry signed by a
 * different key than `did` fails — that's intended.
 */
export function verifyAuditTrail(
  did: string,
  entries: ReadonlyArray<{ seq: number; chainHmac: string; sig?: string }>,
): AuditTrailVerification {
  let pub: KeyObject | null = null;
  try {
    pub = publicKeyFromDid(did);
  } catch {
    pub = null; // undecodable did → no signature can verify
  }

  let signed = false;
  let signatureTamperedAt: number | null = null;
  let unsignedAt: number | null = null;
  for (const e of entries) {
    if (e.sig !== undefined) {
      signed = true;
      if (signatureTamperedAt === null && !(pub && verifyWithKey(pub, e.chainHmac, e.sig))) {
        signatureTamperedAt = e.seq;
      }
    } else if (unsignedAt === null) {
      unsignedAt = e.seq;
    }
  }
  return { signed, signatureValid: signatureTamperedAt === null, signatureTamperedAt, unsignedAt };
}

// Where the identity key came from — drives the boot log in loadOrCreateIdentity.
//   env       — VAULT_IDENTITY_KEY (stable, no disk)
//   file      — loaded from <stateDir>/identity.key (stable)
//   minted    — freshly generated AND persisted (stable iff the dir persists)
//   ephemeral — freshly generated but could NOT be persisted (changes on restart)
type KeySource = 'env' | 'file' | 'minted' | 'ephemeral';

function loadOrCreatePrivateKey(stateDir: string): { key: KeyObject; source: KeySource } {
  const fromEnv = process.env['VAULT_IDENTITY_KEY'];
  if (fromEnv) {
    try {
      return { key: createPrivateKey(fromEnv), source: 'env' };
    } catch (err) {
      throw new Error(
        'VAULT_IDENTITY_KEY must be a PKCS8 PEM Ed25519 private key (unlike VAULT_AUDIT_KEY, this is a PEM, not raw bytes): ' +
          (err as Error).message,
      );
    }
  }

  const keyPath = path.join(stateDir, 'identity.key');
  if (fs.existsSync(keyPath)) {
    const pem = fs.readFileSync(keyPath, 'utf8');
    if (pem.trim()) return { key: createPrivateKey(pem), source: 'file' };
  }

  const { privateKey } = generateKeyPairSync('ed25519');
  try {
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(keyPath, pem, { mode: 0o600 });
    return { key: privateKey, source: 'minted' };
  } catch {
    // Read-only / immutable filesystem and no VAULT_IDENTITY_KEY: keep eager but
    // don't crash the boot. Serve with this in-process keypair — the did is valid
    // for this run but changes on restart. The fix is a writable state dir or
    // VAULT_IDENTITY_KEY (loadOrCreateIdentity warns).
    return { key: privateKey, source: 'ephemeral' };
  }
}
