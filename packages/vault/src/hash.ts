import { createHash } from 'node:crypto';

// Content hashing for optimistic concurrency (conditional writes). The wire form
// is scheme-tagged — "sha256:<hex>" — so the value is self-describing and the
// algorithm can evolve without a flag day. Reads surface it; writes carry it
// back as `baseHash`. See docs/plans/v2-editable-identity.md §M2.

const SCHEME = 'sha256';

export function hashContent(buf: Buffer | string): string {
  const hex = createHash(SCHEME).update(buf).digest('hex');
  return `${SCHEME}:${hex}`;
}

// Constant-ish equality on the tagged strings. Hashes are not secrets (they're
// returned on every read), so a plain compare is fine; we normalize first so a
// caller can't trip on casing/whitespace.
export function hashesEqual(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}
