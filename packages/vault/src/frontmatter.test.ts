import { describe, it, expect } from 'vitest';
import { parseFrontmatter, mergeFrontmatter, extractDescription } from './frontmatter.js';

describe('parseFrontmatter (js-yaml)', () => {
  it('parses flat fields', () => {
    const fm = parseFrontmatter('---\ntype: memory\ndescription: hi\n---\nbody\n');
    expect(fm).toEqual({ type: 'memory', description: 'hi' });
  });

  it('parses nested maps and arrays', () => {
    const fm = parseFrontmatter(
      '---\ntype: skill\nname: web\nmetadata:\n  openclaw:\n    requires: {}\n    install: ["a", "b"]\n---\nbody\n',
    );
    expect(fm['metadata']).toEqual({ openclaw: { requires: {}, install: ['a', 'b'] } });
  });

  it('returns {} when there is no frontmatter block', () => {
    expect(parseFrontmatter('just a body\n')).toEqual({});
  });

  it('keeps ISO dates as strings (no Date coercion)', () => {
    const fm = parseFrontmatter('---\ntype: memory\ndescription: x\nat: 2026-05-28T10:30:00Z\n---\n');
    expect(typeof fm['at']).toBe('string');
  });

  it('ignores a non-map frontmatter body', () => {
    expect(parseFrontmatter('---\n- just\n- a list\n---\n')).toEqual({});
  });
});

describe('round-trip stability (parse → merge → parse)', () => {
  it('preserves nested + unknown fields through a merge', () => {
    const original =
      '---\n' +
      'type: skill\n' +
      'description: search\n' +
      'name: web-search\n' +
      'customUnknown: keep-me\n' +
      'metadata:\n' +
      '  openclaw:\n' +
      '    requires: {}\n' +
      '    install:\n' +
      '      - npm i\n' +
      '      - build\n' +
      '---\n' +
      'body text\n';

    const merged = mergeFrontmatter(original, { description: 'updated' });
    const fm = parseFrontmatter(merged);

    // Updated field changed; everything else (incl. unknown + nested) preserved.
    expect(fm['description']).toBe('updated');
    expect(fm['customUnknown']).toBe('keep-me');
    expect(fm['name']).toBe('web-search');
    expect(fm['metadata']).toEqual({ openclaw: { requires: {}, install: ['npm i', 'build'] } });
    // Body is preserved verbatim.
    expect(merged.endsWith('body text\n')).toBe(true);
  });

  it('is idempotent on the parsed object across a second merge', () => {
    const content = '---\ntype: memory\ndescription: a\ntags: ["x", "y"]\n---\nbody\n';
    const once = parseFrontmatter(mergeFrontmatter(content, {}));
    const twice = parseFrontmatter(mergeFrontmatter(mergeFrontmatter(content, {}), {}));
    expect(twice).toEqual(once);
    expect(once['tags']).toEqual(['x', 'y']);
  });

  it('adds a frontmatter block when none exists', () => {
    const out = mergeFrontmatter('plain body\n', { type: 'memory', description: 'd' });
    expect(out.startsWith('---\n')).toBe(true);
    expect(parseFrontmatter(out)).toEqual({ type: 'memory', description: 'd' });
    expect(out.endsWith('plain body\n')).toBe(true);
  });
});

describe('extractDescription (unchanged behavior)', () => {
  it('pulls the first prose line past the frontmatter', () => {
    const d = extractDescription('---\ntype: memory\n---\n# Heading\n\nThis is the description line.\n');
    expect(d).toBe('This is the description line.');
  });
});
