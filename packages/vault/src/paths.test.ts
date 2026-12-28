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
    expect(isReadBlocked('.env.staging')).toBe(true);
    expect(isReadBlocked('nested/.env.secret')).toBe(true);
    expect(isReadBlocked('nested/.ENV.PROD')).toBe(true);
    expect(isReadBlocked('credentials/key.pem')).toBe(true);
    expect(isReadBlocked('credentials/token.json')).toBe(true);
    expect(isReadBlocked('nested/Credentials/token.json')).toBe(true);
    expect(isReadBlocked('memory/SOUL.md')).toBe(false);
    expect(isReadBlocked('skills/x/SKILL.md')).toBe(false);
  });

  it('allows safe .env template files', () => {
    expect(isReadBlocked('.env.example')).toBe(false);
    expect(isReadBlocked('.env.sample')).toBe(false);
    expect(isReadBlocked('.env.template')).toBe(false);
    expect(isReadBlocked('config/.ENV.EXAMPLE')).toBe(false);
  });

  it('blocks secrets dirs, key/cert extensions, and ssh private keys', () => {
    expect(isReadBlocked('secrets/api.json')).toBe(true);
    expect(isReadBlocked('app/SECRETS/config.yaml')).toBe(true);
    expect(isReadBlocked('keys/server.pem')).toBe(true);
    expect(isReadBlocked('nested/foo.key')).toBe(true);
    expect(isReadBlocked('certs/client.p12')).toBe(true);
    expect(isReadBlocked('certs/client.PFX')).toBe(true);
    expect(isReadBlocked('id_rsa')).toBe(true);
    expect(isReadBlocked('id_ed25519')).toBe(true);
    expect(isReadBlocked('.ssh/ID_ED25519')).toBe(true);
    expect(isReadBlocked('.ssh/id_rsa.pub')).toBe(false);
  });

  it('blocks .vault-state across read and write (root, nested, any case)', () => {
    expect(isReadBlocked('.vault-state')).toBe(true);
    expect(isReadBlocked('.vault-state/internal.token')).toBe(true);
    expect(isReadBlocked('.vault-state/pids.json')).toBe(true);
    expect(isReadBlocked('.VAULT-STATE/internal/audit.key')).toBe(true);
    expect(isReadBlocked('nested/.vault-state/secret.txt')).toBe(true);
    expect(isWriteBlocked('.vault-state')).toBe(true);
    expect(isWriteBlocked('.vault-state/internal.token')).toBe(true);
    expect(isWriteBlocked('.vault-state/pids.json')).toBe(true);
    expect(isWriteBlocked('.VAULT-STATE/internal/audit.key')).toBe(true);
    expect(isWriteBlocked('nested/.vault-state/secret.txt')).toBe(true);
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
