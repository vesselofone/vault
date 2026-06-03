import { describe, it, expect } from 'vitest';
import { VaultIndexer } from './index.js';
import type { RuntimeAdapter, AdapterFile } from './types.js';

// A no-files adapter that counts how many times the indexer scans the
// workspace. listFiles() returning [] keeps the test independent of disk —
// the stale-window logic is what's under test, not classification.
function countingAdapter(): RuntimeAdapter & { scans: number } {
  return {
    runtimeId: 'openclaw',
    workspaceRoot: '/tmp/vault-stale-test',
    scans: 0,
    async listFiles(): Promise<AdapterFile[]> {
      this.scans++;
      return [];
    },
  };
}

describe('VaultIndexer stale window', () => {
  it('serves the cached index within the window, rebuilds after it', async () => {
    const adapter = countingAdapter();
    const ix = new VaultIndexer(adapter, 'test', { staleMs: 40 });

    await ix.getIndex(); // first call always builds
    await ix.getIndex(); // within window → cached
    expect(adapter.scans).toBe(1);

    await new Promise((r) => setTimeout(r, 60)); // exceed the window
    await ix.getIndex(); // stale → rebuild
    expect(adapter.scans).toBe(2);

    ix.dispose();
  });

  it('force rebuilds regardless of the window', async () => {
    const adapter = countingAdapter();
    const ix = new VaultIndexer(adapter, 'test', { staleMs: 60_000 });

    await ix.getIndex();
    await ix.getIndex(true); // force
    expect(adapter.scans).toBe(2);

    ix.dispose();
  });

  it('defaults to a long window when staleMs is omitted', async () => {
    const adapter = countingAdapter();
    const ix = new VaultIndexer(adapter, 'test');

    await ix.getIndex();
    await new Promise((r) => setTimeout(r, 40));
    await ix.getIndex(); // default window is minutes → still cached
    expect(adapter.scans).toBe(1);

    ix.dispose();
  });
});
