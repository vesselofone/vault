import { describe, it, expect } from 'vitest';
import { VaultFts } from './fts.js';
import type { VaultEntry } from './types.js';

function makeFts(files: Record<string, string>): VaultFts {
  const fts = new VaultFts(':memory:');
  const entries: VaultEntry[] = Object.keys(files).map(p => ({
    path: p,
    type: 'other',
    mimeType: 'text/markdown',
    sizeBytes: files[p]!.length,
    modifiedAt: new Date(0).toISOString(),
  }));
  fts.rebuild(entries, p => files[p] ?? null);
  return fts;
}

describe('VaultFts search', () => {
  it('matches normal BM25 queries', () => {
    const fts = makeFts({ 'MEMORY.md': 'loopback sidecar with BM25 search' });
    const hits = fts.search('loopback');
    expect(hits).toHaveLength(1);
    expect(hits[0]!.path).toBe('MEMORY.md');
    fts.close();
  });

  it('handles hyphenated, colon, and malformed FTS5 queries without throwing', () => {
    const fts = makeFts({ 'skills/code-review.md': 'code-review checklist for did:key verification' });
    expect(fts.search('code-review').map(h => h.path)).toEqual(['skills/code-review.md']);
    expect(fts.search('must-not-leak')).toEqual([]);
    expect(fts.search('did:key').map(h => h.path)).toEqual(['skills/code-review.md']);
    expect(fts.search('"unclosed')).toEqual([]);
    expect(fts.search('   ')).toEqual([]);
    fts.close();
  });
});
