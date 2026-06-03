import { describe, it, expect } from 'vitest';
import { resolveWorkspacePath, isReadBlocked, isWriteBlocked } from './paths.js';
import { VaultWriteError } from './errors.js';

const ROOT = '/tmp/vault-paths-test';

describe('resolveWorkspacePath', () => {
  it('accepts normal nested paths and returns an absolute path inside root', () => {
    expect(resolveWorkspacePath(ROOT, 'memory/SOUL.md')).toBe(`${ROOT}/memory/SOUL.md`);
    expect(resolveWorkspacePath(ROOT, 'skills/a/SKILL.md')).toBe(`${ROOT}/skills/a/SKILL.md`);
  });

  it('rejects ../ traversal that escapes the root', () => {
    expect(() => resolveWorkspacePath(ROOT, '../secrets.txt')).toThrowError(VaultWriteError);
    expect(() => resolveWorkspacePath(ROOT, 'a/../../b')).toThrowError(VaultWriteError);
  });

  it('rejects absolute paths', () => {
    expect(() => resolveWorkspacePath(ROOT, '/etc/passwd')).toThrowError(VaultWriteError);
  });

  it('rejects a sibling dir sharing the root prefix (no false-positive prefix match)', () => {
    // /tmp/vault-paths-test-evil starts with the root string but is NOT inside it.
    expect(() => resolveWorkspacePath(ROOT, '../vault-paths-test-evil/x')).toThrowError(
      VaultWriteError,
    );
  });

  it('normalizes redundant ./ segments that stay within root', () => {
    expect(resolveWorkspacePath(ROOT, './memory/./SOUL.md')).toBe(`${ROOT}/memory/SOUL.md`);
  });

  it('throws with code path_traversal', () => {
    try {
      resolveWorkspacePath(ROOT, '../x');
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(VaultWriteError);
      expect((e as VaultWriteError).code).toBe('path_traversal');
      expect((e as VaultWriteError).httpStatus).toBe(400);
    }
  });
});

describe('isReadBlocked', () => {
  it('blocks .env* and credentials/, allows identity files', () => {
    expect(isReadBlocked('.env')).toBe(true);
    expect(isReadBlocked('.env.local')).toBe(true);
    expect(isReadBlocked('credentials/key.pem')).toBe(true);
    expect(isReadBlocked('memory/SOUL.md')).toBe(false);
    expect(isReadBlocked('skills/x/SKILL.md')).toBe(false);
  });
});

describe('isWriteBlocked', () => {
  it('blocks the read blocklist plus runtime control dirs', () => {
    expect(isWriteBlocked('.env')).toBe(true);
    expect(isWriteBlocked('credentials/x')).toBe(true);
    expect(isWriteBlocked('.openclaw/state.json')).toBe(true);
    expect(isWriteBlocked('.hermes/db')).toBe(true);
  });

  it('blocks adapter-declared immutable prefixes', () => {
    const immutable = ['tasks/runs', 'db/memories.jsonl'];
    expect(isWriteBlocked('tasks/runs/2026/log.md', immutable)).toBe(true);
    expect(isWriteBlocked('db/memories.jsonl', immutable)).toBe(true);
    // A path that merely shares a prefix segment but isn't beneath it is allowed.
    expect(isWriteBlocked('tasks/scheduled/job.md', immutable)).toBe(false);
  });

  it('allows ordinary identity/skill writes', () => {
    expect(isWriteBlocked('memory/SOUL.md')).toBe(false);
    expect(isWriteBlocked('skills/x/SKILL.md')).toBe(false);
  });
});
