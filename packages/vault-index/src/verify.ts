// Pure verification entry point — node:crypto only, no SQLite, no indexer, no
// agent-side key minting. Lets a consumer (e.g. a console rendering a zero-trust
// trust badge) verify an agent's audit trail from the public did alone:
//
//   import { verifyAuditSignature } from '@vessel/vault-index/verify';
//   const ok = verifyAuditSignature(did, entry.chainHmac, entry.sig);
//
// Re-exports only the verification helpers (not loadOrCreateIdentity, which
// touches the filesystem) so the consumer's surface stays minimal and decoupled
// from the rest of the package.
export {
  publicKeyFromDid,
  verifyAuditSignature,
  verifyAuditEntry,
  verifyAuditTrail,
  base58btcDecode,
} from './identity.js';
export type { AuditTrailVerification } from './identity.js';
