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
}
