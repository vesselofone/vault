import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { hashContent, hashesEqual } from './hash.js';

describe('hashContent', () => {
  it('is deterministic and scheme-tagged', () => {
    const a = hashContent('hello');
    const b = hashContent('hello');
    expect(a).toBe(b);
    expect(a).toBe(`sha256:${createHash('sha256').update('hello').digest('hex')}`);
  });

  it('hashes Buffer and equivalent utf8 string identically', () => {
    expect(hashContent(Buffer.from('café', 'utf8'))).toBe(hashContent('café'));
  });

  it('produces different hashes for different content', () => {
    expect(hashContent('a')).not.toBe(hashContent('b'));
  });
});

describe('hashesEqual', () => {
  it('matches identical tagged hashes', () => {
    expect(hashesEqual(hashContent('x'), hashContent('x'))).toBe(true);
  });

  it('is case/whitespace tolerant', () => {
    const h = hashContent('x');
    expect(hashesEqual(`  ${h.toUpperCase()}  `, h)).toBe(true);
  });

  it('returns false when either side is missing', () => {
    expect(hashesEqual(undefined, hashContent('x'))).toBe(false);
    expect(hashesEqual(hashContent('x'), undefined)).toBe(false);
    expect(hashesEqual(undefined, undefined)).toBe(false);
  });

  it('returns false for different content', () => {
    expect(hashesEqual(hashContent('a'), hashContent('b'))).toBe(false);
  });
});
