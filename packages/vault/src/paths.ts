import path from 'node:path';
import { VaultWriteError } from './errors.js';

// Shared path-resolution + blocklist module used by BOTH read and write on BOTH
// transports, so there is one implementation of "is this path safe / allowed".
// Invariants #2 (no secrets) and #4 (path-traversal safety) live here.

// Read blocklist — moved verbatim from server.ts's isBlocked. First-segment or
// whole-path match against these names.
const READ_BLOCKED = new Set(['.env', '.env.local', '.env.production', 'credentials']);

// Write blocklist adds runtime-internal control dirs on top of the read list.
// Adapter-declared immutable prefixes are layered in via isWriteBlocked's arg.
const WRITE_BLOCKED_EXTRA = ['.openclaw', '.hermes'];

/**
 * Resolve a workspace-relative path to an absolute path, rejecting any path
 * that escapes the workspace root BEFORE any I/O happens. This is stricter than
 * the read path (which merely 404s on a missing entry): a write must never
 * touch disk outside the root.
 *
 * Throws VaultWriteError('path_traversal') on escape (including absolute paths
 * and `..` traversal that resolves outside the root).
 */
export function resolveWorkspacePath(workspaceRoot: string, relPath: string): string {
  const root = path.resolve(workspaceRoot);
  // Reject absolute inputs outright — a write target is always relative.
  if (path.isAbsolute(relPath)) {
    throw new VaultWriteError('path_traversal', `Absolute paths are not allowed: ${relPath}`);
  }
  const resolved = path.resolve(root, relPath);
  // String-prefix check against root + separator. Allow the root itself only as
  // a directory boundary; a write target is always a file strictly inside it.
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new VaultWriteError('path_traversal', `Path escapes workspace root: ${relPath}`);
  }
  return resolved;
}

function firstSegment(p: string): string {
  return normalize(p).split('/')[0] ?? '';
}

function normalize(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.?\//, '');
}

/** The existing read blocklist: .env*, credentials/. */
export function isReadBlocked(relPath: string): boolean {
  const p = normalize(relPath);
  const first = firstSegment(p);
  return READ_BLOCKED.has(first) || READ_BLOCKED.has(p);
}

/**
 * Write blocklist: the read blocklist PLUS runtime control dirs (.openclaw,
 * .hermes) PLUS any adapter-declared immutable prefixes (e.g. session/run dirs).
 * A prefix matches when the target equals it or sits beneath it.
 */
export function isWriteBlocked(relPath: string, immutablePaths: readonly string[] = []): boolean {
  if (isReadBlocked(relPath)) return true;
  const p = normalize(relPath);
  const prefixes = [...WRITE_BLOCKED_EXTRA, ...immutablePaths].map(normalize).filter(Boolean);
  for (const prefix of prefixes) {
    if (p === prefix || p.startsWith(prefix + '/')) return true;
  }
  return false;
}
