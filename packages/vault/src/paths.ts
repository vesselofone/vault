import path from 'node:path';
import { VaultWriteError } from './errors.js';

// Shared path-resolution + blocklist module used by BOTH read and write on BOTH
// transports, so there is one implementation of "is this path safe / allowed".
// Invariants #2 (no secrets) and #4 (path-traversal safety) live here.

// Read blocklist — checks every normalized path segment (case-insensitive) so
// secrets tucked inside nested directories are blocked too.
const SAFE_ENV_FILES = new Set(['.env.example', '.env.sample', '.env.template']);
const READ_BLOCKED_NAMES = new Set(['credentials', 'secrets', 'id_rsa', 'id_ed25519', '.vault-state']);
const READ_BLOCKED_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx'];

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

function normalize(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.?\//, '');
}

/**
 * Read blocklist checked against every path segment (case-insensitive):
 * - `.env` and `.env.*`, except safe templates (`.env.example`, `.env.sample`, `.env.template`)
 * - segments named `credentials`, `secrets`, or `.vault-state`
 * - filenames ending in `.pem`, `.key`, `.p12`, `.pfx`, or named `id_rsa` / `id_ed25519`
 */
export function isReadBlocked(relPath: string): boolean {
  const segments = normalize(relPath).split('/').filter(Boolean);
  for (const segment of segments) {
    const lower = segment.toLowerCase();
    if (READ_BLOCKED_NAMES.has(lower)) return true;
    if (lower === '.env' || (lower.startsWith('.env.') && !SAFE_ENV_FILES.has(lower))) {
      return true;
    }
    if (READ_BLOCKED_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
      return true;
    }
  }
  return false;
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
