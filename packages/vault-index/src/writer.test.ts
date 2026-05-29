import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { VaultIndexer } from './index.js';
import { VaultWriter } from './writer.js';
import { VaultWriteError } from './errors.js';
import { AuditLog } from './audit.js';
import { OpenClawAdapter } from './adapters/openclaw.js';

function tmpWorkspace(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vault-writer-'));
}

function makeWriter(root: string, writable: boolean): { writer: VaultWriter; indexer: VaultIndexer } {
  const adapter = new OpenClawAdapter(root);
  // Short stale window so freshness assertions don't depend on wall-clock.
  const indexer = new VaultIndexer(adapter, 'test', { staleMs: 60_000 });
  const writer = new VaultWriter(indexer, adapter, { writable });
  return { writer, indexer };
}

describe('VaultWriter.write', () => {
  let root: string;

  beforeEach(() => {
    root = tmpWorkspace();
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('writes the file to disk and returns a matching scheme-tagged afterHash', async () => {
    const { writer, indexer } = makeWriter(root, true);
    const content = '---\ntype: memory\ndescription: hi\n---\nhello\n';

    const result = await writer.write('memory/SOUL.md', content, { actor: 'human' });

    const onDisk = fs.readFileSync(path.join(root, 'memory/SOUL.md'), 'utf8');
    expect(onDisk).toBe(content);
    expect(result.bytesWritten).toBe(Buffer.byteLength(content));
    expect(result.afterHash).toBe(`sha256:${createHash('sha256').update(content).digest('hex')}`);
    indexer.dispose();
  });

  it('refuses with not_writable when writable is false and leaves disk untouched', async () => {
    const { writer, indexer } = makeWriter(root, false);
    await expect(writer.write('memory/SOUL.md', 'x', { actor: 'human' })).rejects.toMatchObject({
      code: 'not_writable',
    });
    expect(fs.existsSync(path.join(root, 'memory/SOUL.md'))).toBe(false);
    indexer.dispose();
  });

  it('rejects a blocked path and creates no file', async () => {
    const { writer, indexer } = makeWriter(root, true);
    await expect(writer.write('.env', 'SECRET=1', { actor: 'human' })).rejects.toMatchObject({
      code: 'blocked',
    });
    expect(fs.existsSync(path.join(root, '.env'))).toBe(false);
    // Adapter-declared immutable path is also blocked.
    await expect(writer.write('.openclaw/state', 'x', { actor: 'agent' })).rejects.toMatchObject({
      code: 'blocked',
    });
    indexer.dispose();
  });

  it('rejects a traversal path before touching disk', async () => {
    const { writer, indexer } = makeWriter(root, true);
    const escapeTarget = path.join(path.dirname(root), 'escaped.txt');
    await expect(writer.write('../escaped.txt', 'pwned', { actor: 'human' })).rejects.toMatchObject(
      { code: 'path_traversal' },
    );
    expect(fs.existsSync(escapeTarget)).toBe(false);
    indexer.dispose();
  });

  it('throws VaultWriteError instances (typed)', async () => {
    const { writer, indexer } = makeWriter(root, false);
    await expect(writer.write('memory/SOUL.md', 'x', { actor: 'human' })).rejects.toBeInstanceOf(
      VaultWriteError,
    );
    indexer.dispose();
  });

  it('reflects the write on the next read within the stale window (freshness)', async () => {
    const { writer, indexer } = makeWriter(root, true);

    // Prime the cache with an empty workspace.
    const before = await indexer.getIndex();
    expect(before.entries.find(e => e.path === 'memory/NOTES.md')).toBeUndefined();

    await writer.write('memory/NOTES.md', '---\ntype: memory\ndescription: n\n---\nbody\n', {
      actor: 'human',
    });

    // Still inside the 60s stale window — markStale() must force a rebuild.
    const after = await indexer.getIndex();
    expect(after.entries.find(e => e.path === 'memory/NOTES.md')).toBeDefined();
    indexer.dispose();
  });
});

describe('VaultWriter conditional writes (optimistic concurrency)', () => {
  let root: string;

  // These tests exercise hashing/concurrency, not frontmatter. They write to
  // `notes/*` (an `other`-type path) so schema validation — covered separately
  // below — doesn't enter the picture and obscure what's under test.
  beforeEach(() => {
    root = tmpWorkspace();
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('creates a new file when baseHash is omitted', async () => {
    const { writer, indexer } = makeWriter(root, true);
    const res = await writer.write('notes/new.md', 'fresh', { actor: 'human' });
    expect(fs.readFileSync(path.join(root, 'notes/new.md'), 'utf8')).toBe('fresh');
    expect(res.afterHash.startsWith('sha256:')).toBe(true);
    indexer.dispose();
  });

  it('succeeds when baseHash matches the current file', async () => {
    const { writer, indexer } = makeWriter(root, true);
    const first = await writer.write('notes/a.md', 'v1', { actor: 'human' });
    const second = await writer.write('notes/a.md', 'v2', { actor: 'human', baseHash: first.afterHash });
    expect(fs.readFileSync(path.join(root, 'notes/a.md'), 'utf8')).toBe('v2');
    expect(second.afterHash).not.toBe(first.afterHash);
    indexer.dispose();
  });

  it('rejects a stale baseHash with precondition_failed and leaves the file unchanged', async () => {
    const { writer, indexer } = makeWriter(root, true);
    const first = await writer.write('notes/a.md', 'v1', { actor: 'human' });
    // Someone else writes v2 underneath us.
    await writer.write('notes/a.md', 'v2', { actor: 'agent', baseHash: first.afterHash });
    // Our edit still pinned the v1 hash → reject.
    await expect(
      writer.write('notes/a.md', 'clobber', { actor: 'human', baseHash: first.afterHash }),
    ).rejects.toMatchObject({ code: 'precondition_failed' });
    expect(fs.readFileSync(path.join(root, 'notes/a.md'), 'utf8')).toBe('v2');
    indexer.dispose();
  });

  it('surfaces the current hash in the precondition_failed details', async () => {
    const { writer, indexer } = makeWriter(root, true);
    const first = await writer.write('notes/a.md', 'v1', { actor: 'human' });
    const current = await writer.write('notes/a.md', 'v2', { actor: 'human', baseHash: first.afterHash });
    try {
      await writer.write('notes/a.md', 'x', { actor: 'human', baseHash: first.afterHash });
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as { details?: { currentHash?: string } }).details?.currentHash).toBe(current.afterHash);
    }
    indexer.dispose();
  });

  it('rejects a baseHash for a file that does not exist', async () => {
    const { writer, indexer } = makeWriter(root, true);
    await expect(
      writer.write('notes/gone.md', 'x', { actor: 'human', baseHash: 'sha256:deadbeef' }),
    ).rejects.toMatchObject({ code: 'precondition_failed' });
    expect(fs.existsSync(path.join(root, 'notes/gone.md'))).toBe(false);
    indexer.dispose();
  });
});

describe('VaultWriter schema validation (M3)', () => {
  let root: string;

  beforeEach(() => {
    root = tmpWorkspace();
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('rejects a memory file with no frontmatter and writes nothing', async () => {
    const { writer, indexer } = makeWriter(root, true);
    await expect(writer.write('memory/SOUL.md', 'just prose, no frontmatter', { actor: 'human' }))
      .rejects.toMatchObject({ code: 'validation_failed' });
    expect(fs.existsSync(path.join(root, 'memory/SOUL.md'))).toBe(false);
    indexer.dispose();
  });

  it('rejects a SKILL.md missing the nested install field, pointing at it', async () => {
    const { writer, indexer } = makeWriter(root, true);
    const content =
      '---\ntype: skill\ndescription: a skill\nname: web-search\nmetadata:\n  openclaw:\n    requires: {}\n---\nbody\n';
    try {
      await writer.write('skills/web-search/SKILL.md', content, { actor: 'human' });
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as { code?: string }).code).toBe('validation_failed');
      const issues = (e as { details?: { issues?: Array<{ field: string }> } }).details?.issues ?? [];
      expect(issues.some(i => i.field === 'metadata.openclaw.install')).toBe(true);
    }
    expect(fs.existsSync(path.join(root, 'skills/web-search/SKILL.md'))).toBe(false);
    indexer.dispose();
  });

  it('accepts a valid skill write', async () => {
    const { writer, indexer } = makeWriter(root, true);
    const content =
      '---\ntype: skill\ndescription: a skill\nname: web-search\nmetadata:\n  openclaw:\n    requires: {}\n    install: ["npm i"]\n---\nbody\n';
    const res = await writer.write('skills/web-search/SKILL.md', content, { actor: 'human' });
    expect(res.afterHash.startsWith('sha256:')).toBe(true);
    expect(fs.existsSync(path.join(root, 'skills/web-search/SKILL.md'))).toBe(true);
    indexer.dispose();
  });

  it('flags a frontmatter type that disagrees with the classifier', async () => {
    const { writer, indexer } = makeWriter(root, true);
    // Path classifies as memory; frontmatter claims cron.
    const content = '---\ntype: cron\ndescription: x\n---\nbody\n';
    try {
      await writer.write('memory/USER.md', content, { actor: 'human' });
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as { code?: string }).code).toBe('validation_failed');
      const issues = (e as { details?: { issues?: Array<{ field: string }> } }).details?.issues ?? [];
      expect(issues.some(i => i.field === 'type')).toBe(true);
    }
    indexer.dispose();
  });

  it('does not validate other-type files (byte round-trip)', async () => {
    const { writer, indexer } = makeWriter(root, true);
    // No frontmatter, but `logs/` is `other` → allowed.
    const res = await writer.write('logs/run.txt', 'anything goes', { actor: 'human' });
    expect(res.bytesWritten).toBeGreaterThan(0);
    expect(fs.readFileSync(path.join(root, 'logs/run.txt'), 'utf8')).toBe('anything goes');
    indexer.dispose();
  });
});

describe('VaultWriter audit (M4)', () => {
  let root: string;
  let auditDir: string;

  beforeEach(() => {
    root = tmpWorkspace();
    auditDir = tmpWorkspace(); // separate from the workspace so it isn't indexed
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(auditDir, { recursive: true, force: true });
  });

  function auditWriter(): { writer: VaultWriter; indexer: VaultIndexer } {
    const adapter = new OpenClawAdapter(root);
    const indexer = new VaultIndexer(adapter, 'test', { staleMs: 60_000 });
    const writer = new VaultWriter(indexer, adapter, { writable: true, auditDir });
    return { writer, indexer };
  }

  it('records exactly one entry per successful write with actor, hashes, reason', async () => {
    const { writer, indexer } = auditWriter();
    const r = await writer.write('notes/a.md', 'v1', { actor: 'human', reason: 'first' });

    const { entries, tamperedAt } = new AuditLog(auditDir).read();
    expect(tamperedAt).toBeNull();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      seq: 1,
      actor: 'human',
      path: 'notes/a.md',
      beforeHash: null,
      afterHash: r.afterHash,
      reason: 'first',
    });
    indexer.dispose();
  });

  it('chains beforeHash to the prior afterHash on overwrite', async () => {
    const { writer, indexer } = auditWriter();
    const first = await writer.write('notes/a.md', 'v1', { actor: 'agent' });
    const second = await writer.write('notes/a.md', 'v2', { actor: 'agent', baseHash: first.afterHash });

    const { entries } = new AuditLog(auditDir).read();
    expect(entries).toHaveLength(2);
    expect(entries[1]?.beforeHash).toBe(first.afterHash);
    expect(entries[1]?.afterHash).toBe(second.afterHash);
    indexer.dispose();
  });

  it('writes no audit entry for a rejected write (blocked/validation/precondition)', async () => {
    const { writer, indexer } = auditWriter();
    await expect(writer.write('.env', 'x', { actor: 'human' })).rejects.toMatchObject({ code: 'blocked' });
    await expect(writer.write('memory/SOUL.md', 'no frontmatter', { actor: 'human' }))
      .rejects.toMatchObject({ code: 'validation_failed' });
    // One legitimate write, then a stale conditional write that must be rejected.
    await writer.write('notes/a.md', 'v1', { actor: 'human' });
    await expect(writer.write('notes/a.md', 'v2', { actor: 'human', baseHash: 'sha256:stale' }))
      .rejects.toMatchObject({ code: 'precondition_failed' });

    const { entries } = new AuditLog(auditDir).read();
    expect(entries.map(e => e.path)).toEqual(['notes/a.md']); // only the successful one
    indexer.dispose();
  });
});
