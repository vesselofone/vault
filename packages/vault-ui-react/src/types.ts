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
