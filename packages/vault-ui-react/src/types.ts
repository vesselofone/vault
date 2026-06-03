// Wire types for the vault HTTP REST surface. Kept local (not imported from
// @vessel/vault-index) so this package has zero runtime dependency on the
// server — it targets the HTTP contract, not the implementation.

export type FileType =
  | 'memory'
  | 'skill'
  | 'session'
  | 'canvas'
  | 'cron'
  | 'config'
  | 'other';

export interface VaultEntry {
  path: string;
  type: FileType;
  mimeType: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface VaultTreeNode {
  entry?: VaultEntry;
  children?: VaultTreeNode[];
}

export interface SearchHit {
  path: string;
  excerpt?: string;
}

export interface VaultFileResponse {
  path?: string;
  content?: string;
  mimeType?: string;
  /** Scheme-tagged content hash ("sha256:…"); used as baseHash for a write. */
  hash?: string | null;
}

export interface HealthResponse {
  ok?: boolean;
  writable?: boolean;
  runtime?: string;
  vault?: string;
  /** The agent's self-owned did:key (V2.x+). */
  identity?: string;
}

/** GET /vault/identity — the agent's self-owned verifiable identity (public). */
export interface IdentityResponse {
  did: string;
  publicKeyMultibase: string;
}

export interface AuditEntry {
  seq: number;
  actor: 'human' | 'agent';
  when: string;
  path: string;
  beforeHash: string | null;
  afterHash: string;
  reason?: string;
  prevChainHmac: string;
  chainHmac: string;
  /** Ed25519 signature (hex) over chainHmac, and the signer's did:key (V2.x+). */
  sig?: string;
  signerDid?: string;
}

/**
 * GET /vault/audit. `signatureValid` is the server's self-report; for a
 * zero-trust signal a consumer should re-verify each `sig` against `signerDid`
 * (or a pinned did) using `verifyAuditSignature` from `@vessel/vault-index/verify`.
 */
export interface AuditResponse {
  entries: AuditEntry[];
  tampered: boolean;
  tamperedAt: number | null;
  signed: boolean;
  signatureValid: boolean;
  signatureTamperedAt: number | null;
  unsignedAt: number | null;
  signerDid: string;
}

export interface WriteResponse {
  path: string;
  hash: string;
  bytesWritten?: number;
}

/**
 * Body of a failed write. Matches the server's wire shape exactly
 * (VaultWriteError.toJSON → `{ error: <code>, ...details }`): `error` is the
 * WriteErrorCode, `issues` accompanies a 422, `currentHash` a 409.
 */
export interface WriteErrorBody {
  error: string;
  issues?: Array<{ field: string; message: string }>;
  currentHash?: string | null;
}
