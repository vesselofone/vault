import { describe, it, expect } from 'vitest';
import { validateVaultFile } from './validate.js';
import { validateFrontmatter } from './schemas.js';

const fm = (lines: string, body = 'body\n') => `---\n${lines}\n---\n${body}`;

describe('validateVaultFile — memory', () => {
  it('passes a valid memory file', () => {
    const r = validateVaultFile('memory/SOUL.md', fm('type: memory\ndescription: who I am'));
    expect(r).toEqual({ valid: true, type: 'memory', issues: [] });
  });

  it('fails when description is missing, pointing at description', () => {
    const r = validateVaultFile('memory/SOUL.md', fm('type: memory'));
    expect(r.valid).toBe(false);
    expect(r.issues.some(i => i.field === 'description')).toBe(true);
  });

  it('fails a memory file with no frontmatter at all', () => {
    const r = validateVaultFile('memory/SOUL.md', 'just prose');
    expect(r.valid).toBe(false);
  });

  it('does not require type to be restated — the classifier owns it', () => {
    // No `type:` field, but a valid description → accepted (rule 1: type is
    // inferred from path; it only needs to MATCH when present).
    const r = validateVaultFile('memory/SOUL.md', fm('description: who I am'));
    expect(r).toEqual({ valid: true, type: 'memory', issues: [] });
  });
});

describe('validateVaultFile — skill', () => {
  const valid = fm(
    'type: skill\ndescription: search the web\nname: web-search\nmetadata:\n  openclaw:\n    requires: {}\n    install: ["npm i"]',
  );

  it('passes a complete skill', () => {
    const r = validateVaultFile('skills/web-search/SKILL.md', valid);
    expect(r.valid).toBe(true);
  });

  it('flags a missing name', () => {
    const r = validateVaultFile(
      'skills/web-search/SKILL.md',
      fm('type: skill\ndescription: x\nmetadata:\n  openclaw:\n    requires: {}\n    install: []'),
    );
    expect(r.valid).toBe(false);
    expect(r.issues[0]?.field).toBe('name');
  });

  it('flags a missing nested metadata.openclaw.install at the exact path', () => {
    const r = validateVaultFile(
      'skills/web-search/SKILL.md',
      fm('type: skill\ndescription: x\nname: web-search\nmetadata:\n  openclaw:\n    requires: {}'),
    );
    expect(r.valid).toBe(false);
    expect(r.issues.some(i => i.field === 'metadata.openclaw.install')).toBe(true);
  });

  it('flags a skill with no runtime metadata block', () => {
    const r = validateVaultFile('skills/web-search/SKILL.md', fm('type: skill\ndescription: x\nname: web-search'));
    expect(r.valid).toBe(false);
    expect(r.issues.some(i => i.field === 'metadata')).toBe(true);
  });
});

describe('validateVaultFile — cron', () => {
  it('passes with a schedule', () => {
    const r = validateVaultFile('cron/daily.md', fm('type: cron\ndescription: daily\nschedule: "0 9 * * *"'));
    expect(r.valid).toBe(true);
  });

  it('fails without a schedule, pointing at schedule', () => {
    const r = validateVaultFile('cron/daily.md', fm('type: cron\ndescription: daily'));
    expect(r.valid).toBe(false);
    expect(r.issues.some(i => i.field === 'schedule')).toBe(true);
  });
});

describe('validateVaultFile — classifier mismatch + lenient types', () => {
  it('flags a frontmatter type that disagrees with the inferred type', () => {
    const r = validateVaultFile('memory/USER.md', fm('type: cron\ndescription: x'));
    expect(r.valid).toBe(false);
    expect(r.issues.some(i => i.field === 'type')).toBe(true);
  });

  it('preserves unknown top-level fields (not an issue)', () => {
    const r = validateVaultFile('memory/SOUL.md', fm('type: memory\ndescription: x\ncustomField: keepme'));
    expect(r.valid).toBe(true);
  });

  it('does not validate other/config/session types', () => {
    expect(validateVaultFile('logs/run.txt', 'no frontmatter').valid).toBe(true);
    expect(validateVaultFile('openclaw.json', '{"k":1}').valid).toBe(true);
    expect(validateVaultFile('sessions/run.jsonl', '{}').valid).toBe(true);
  });
});

describe('validateFrontmatter (direct)', () => {
  it('passes lenient types regardless of content', () => {
    expect(validateFrontmatter('other', {})).toEqual({ ok: true });
    expect(validateFrontmatter('config', {})).toEqual({ ok: true });
  });

  it('returns the first offending field for a contract type', () => {
    const r = validateFrontmatter('memory', {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(['type', 'description']).toContain(r.field);
  });
});
