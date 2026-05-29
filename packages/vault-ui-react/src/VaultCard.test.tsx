// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { VaultCard } from './VaultCard.js';

const TREE = {
  tree: {
    children: [
      { entry: { path: 'memory/SOUL.md', type: 'memory', mimeType: 'text/markdown', sizeBytes: 12, modifiedAt: '2026-05-29T00:00:00Z' } },
      { entry: { path: 'config/openclaw.json', type: 'config', mimeType: 'application/json', sizeBytes: 40, modifiedAt: '2026-05-29T00:00:00Z' } },
    ],
  },
};

let lastAuth: string | null = null;

function mockFetch() {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    lastAuth = headers['Authorization'] ?? null;
    if (url.includes('/vault/tree')) {
      return new Response(JSON.stringify(TREE), { status: 200 });
    }
    if (url.includes('/vault/file')) {
      return new Response(JSON.stringify({ path: 'memory/SOUL.md', content: 'i am the soul', mimeType: 'text/markdown' }), { status: 200 });
    }
    if (url.includes('/vault/search')) {
      return new Response(JSON.stringify([{ path: 'memory/SOUL.md', excerpt: 'soul match' }]), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  });
}

describe('VaultCard', () => {
  beforeEach(() => { lastAuth = null; vi.stubGlobal('fetch', mockFetch()); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('loads and groups the tree by type', async () => {
    render(<VaultCard endpoint="http://vault.test" token="t" />);
    await waitFor(() => expect(screen.getByText('SOUL.md')).toBeTruthy());
    expect(screen.getByText('Memory')).toBeTruthy();
    expect(screen.getByText('Config')).toBeTruthy();
    expect(screen.getByText('openclaw.json')).toBeTruthy();
  });

  it('opens a file and shows its content', async () => {
    render(<VaultCard endpoint="http://vault.test" token="t" />);
    await waitFor(() => expect(screen.getByText('SOUL.md')).toBeTruthy());
    fireEvent.click(screen.getByText('SOUL.md'));
    await waitFor(() => expect(screen.getByText('i am the soul')).toBeTruthy());
  });

  it('sends the bearer token on requests', async () => {
    render(<VaultCard endpoint="http://vault.test" token="secret-123" />);
    await waitFor(() => expect(screen.getByText('SOUL.md')).toBeTruthy());
    expect(lastAuth).toBe('Bearer secret-123');
  });
});
