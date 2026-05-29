import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { VaultIndexer } from './index.js';
import { VaultWriter } from './writer.js';
import { VaultWriteError } from './errors.js';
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

  it('writes the file to disk and returns a matching sha256 afterHash', async () => {
    const { writer, indexer } = makeWriter(root, true);
    const content = '---\ntype: memory\ndescription: hi\n---\nhello\n';

    const result = await writer.write('memory/SOUL.md', content, { actor: 'human' });

    const onDisk = fs.readFileSync(path.join(root, 'memory/SOUL.md'), 'utf8');
    expect(onDisk).toBe(content);
    expect(result.bytesWritten).toBe(Buffer.byteLength(content));
    expect(result.afterHash).toBe(createHash('sha256').update(content).digest('hex'));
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
