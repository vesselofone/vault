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
let lastWrite: { method: string; url: string; body: unknown } | null = null;

const FILE_BODY = '---\ntype: memory\ndescription: i am the soul\n---\nbody text\n';
const DID = 'did:key:z6MkfakeCardAbcdEfghJklmNopqRstuv';

interface FetchOpts {
  writable?: boolean;
  putStatus?: number;
  putBody?: unknown;
  postStatus?: number;
  postBody?: unknown;
  noIdentity?: boolean;
  signed?: boolean;
  signatureValid?: boolean;
}

function mockFetch(opts: FetchOpts = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    lastAuth = headers['Authorization'] ?? null;
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'PUT' || method === 'POST') {
      lastWrite = { method, url, body: init?.body ? JSON.parse(init.body as string) : null };
      if (method === 'PUT') return new Response(JSON.stringify(opts.putBody ?? { path: 'memory/SOUL.md', hash: 'sha256:new' }), { status: opts.putStatus ?? 200 });
      return new Response(JSON.stringify(opts.postBody ?? { path: 'memory/SOUL.md', hash: 'sha256:new' }), { status: opts.postStatus ?? 200 });
    }
    if (url.includes('/health')) {
      return new Response(JSON.stringify({ ok: true, writable: opts.writable ?? false }), { status: 200 });
    }
    if (url.includes('/vault/tree')) {
      return new Response(JSON.stringify(TREE), { status: 200 });
    }
    if (url.includes('/vault/file')) {
      return new Response(JSON.stringify({ path: 'memory/SOUL.md', content: FILE_BODY, mimeType: 'text/markdown', hash: 'sha256:abc' }), { status: 200 });
    }
    if (url.includes('/vault/search')) {
      return new Response(JSON.stringify([{ path: 'memory/SOUL.md', excerpt: 'soul match' }]), { status: 200 });
    }
    if (url.includes('/vault/identity')) {
      if (opts.noIdentity) return new Response('not found', { status: 404 });
      return new Response(JSON.stringify({ did: DID, publicKeyMultibase: DID.replace('did:key:', '') }), { status: 200 });
    }
    if (url.includes('/vault/audit')) {
      return new Response(JSON.stringify({
        entries: [], tampered: false, tamperedAt: null,
        signed: opts.signed ?? true, signatureValid: opts.signatureValid ?? true,
        signatureTamperedAt: null, unsignedAt: null, signerDid: DID,
      }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  });
}

describe('VaultCard', () => {
  beforeEach(() => { lastAuth = null; lastWrite = null; vi.stubGlobal('fetch', mockFetch()); });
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
    await waitFor(() => expect(screen.getByText('body text', { exact: false })).toBeTruthy());
  });

  it('sends the bearer token on requests', async () => {
    render(<VaultCard endpoint="http://vault.test" token="secret-123" />);
    await waitFor(() => expect(screen.getByText('SOUL.md')).toBeTruthy());
    expect(lastAuth).toBe('Bearer secret-123');
  });

  it('hides Edit when the server is read-only', async () => {
    vi.stubGlobal('fetch', mockFetch({ writable: false }));
    render(<VaultCard endpoint="http://vault.test" token="t" />);
    await waitFor(() => expect(screen.getByText('SOUL.md')).toBeTruthy());
    fireEvent.click(screen.getByText('SOUL.md'));
    await waitFor(() => expect(screen.getByText('body text', { exact: false })).toBeTruthy());
    expect(screen.queryByText('Edit')).toBeNull();
  });

  it('shows Edit when writable, and Save issues a PUT/POST with the baseHash', async () => {
    vi.stubGlobal('fetch', mockFetch({ writable: true }));
    render(<VaultCard endpoint="http://vault.test" token="t" />);
    await waitFor(() => expect(screen.getByText('SOUL.md')).toBeTruthy());
    fireEvent.click(screen.getByText('SOUL.md'));
    await waitFor(() => expect(screen.getByText('Edit')).toBeTruthy());

    fireEvent.click(screen.getByText('Edit')); // structured editor
    const desc = await screen.findByLabelText('field-value-description');
    fireEvent.change(desc, { target: { value: 'updated soul' } });
    fireEvent.click(screen.getByText('Save'));

    await waitFor(() => expect(lastWrite).toBeTruthy());
    expect(lastWrite?.url).toContain('/vault/frontmatter');
    const body = lastWrite?.body as { fields: Record<string, string>; baseHash: string };
    expect(body.baseHash).toBe('sha256:abc');
    expect(body.fields.description).toBe('updated soul');
  });

  it('raw editor Save issues a PUT of full content', async () => {
    vi.stubGlobal('fetch', mockFetch({ writable: true }));
    render(<VaultCard endpoint="http://vault.test" token="t" />);
    await waitFor(() => expect(screen.getByText('SOUL.md')).toBeTruthy());
    fireEvent.click(screen.getByText('SOUL.md'));
    await waitFor(() => expect(screen.getByText('Edit raw')).toBeTruthy());
    fireEvent.click(screen.getByText('Edit raw'));
    const ta = await screen.findByLabelText('raw-editor');
    fireEvent.change(ta, { target: { value: 'totally new content' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(lastWrite).toBeTruthy());
    expect(lastWrite?.method).toBe('PUT');
    expect((lastWrite?.body as { content: string }).content).toBe('totally new content');
  });

  it('shows the conflict message on a 409', async () => {
    vi.stubGlobal('fetch', mockFetch({ writable: true, postStatus: 409, postBody: { error: 'precondition_failed' } }));
    render(<VaultCard endpoint="http://vault.test" token="t" />);
    await waitFor(() => expect(screen.getByText('SOUL.md')).toBeTruthy());
    fireEvent.click(screen.getByText('SOUL.md'));
    await waitFor(() => expect(screen.getByText('Edit')).toBeTruthy());
    fireEvent.click(screen.getByText('Edit'));
    fireEvent.click(await screen.findByText('Save'));
    await waitFor(() => expect(screen.getByText('Reload')).toBeTruthy());
    expect(screen.getByText(/changed since you opened it/)).toBeTruthy();
  });

  it('shows the field error inline on a 422', async () => {
    vi.stubGlobal('fetch', mockFetch({
      writable: true,
      postStatus: 422,
      postBody: { error: 'validation_failed', issues: [{ field: 'description', message: 'description is required' }] },
    }));
    render(<VaultCard endpoint="http://vault.test" token="t" />);
    await waitFor(() => expect(screen.getByText('SOUL.md')).toBeTruthy());
    fireEvent.click(screen.getByText('SOUL.md'));
    await waitFor(() => expect(screen.getByText('Edit')).toBeTruthy());
    fireEvent.click(screen.getByText('Edit'));
    fireEvent.click(await screen.findByText('Save'));
    await waitFor(() => expect(screen.getByText('description is required', { exact: false })).toBeTruthy());
  });

  it('shows the friendly error code on a non-409/422 failure (e.g. 403)', async () => {
    vi.stubGlobal('fetch', mockFetch({ writable: true, postStatus: 403, postBody: { error: 'not_writable' } }));
    render(<VaultCard endpoint="http://vault.test" token="t" />);
    await waitFor(() => expect(screen.getByText('SOUL.md')).toBeTruthy());
    fireEvent.click(screen.getByText('SOUL.md'));
    await waitFor(() => expect(screen.getByText('Edit')).toBeTruthy());
    fireEvent.click(screen.getByText('Edit'));
    fireEvent.click(await screen.findByText('Save'));
    // Reads body.error (matching the server), not the raw "vault … → 403" message.
    await waitFor(() => expect(screen.getByText('not_writable (403)')).toBeTruthy());
  });

  it('shows the agent did:key and a verified badge in the footer', async () => {
    vi.stubGlobal('fetch', mockFetch({ signed: true, signatureValid: true }));
    render(<VaultCard endpoint="http://vault.test" token="t" />);
    await waitFor(() => expect(screen.getByTitle(DID)).toBeTruthy());
    expect(screen.getByText('✓ audit signed & verified')).toBeTruthy();
  });

  it('shows a signature-invalid badge when the server reports it', async () => {
    vi.stubGlobal('fetch', mockFetch({ signed: true, signatureValid: false }));
    render(<VaultCard endpoint="http://vault.test" token="t" />);
    await waitFor(() => expect(screen.getByText('⚠ signature invalid')).toBeTruthy());
  });

  it('omits the identity footer for an older server with no /vault/identity', async () => {
    vi.stubGlobal('fetch', mockFetch({ noIdentity: true }));
    render(<VaultCard endpoint="http://vault.test" token="t" />);
    await waitFor(() => expect(screen.getByText('SOUL.md')).toBeTruthy());
    expect(screen.queryByTitle(DID)).toBeNull();
  });

  it('readOnly prop hides Edit even when the server is writable', async () => {
    vi.stubGlobal('fetch', mockFetch({ writable: true }));
    render(<VaultCard endpoint="http://vault.test" token="t" readOnly />);
    await waitFor(() => expect(screen.getByText('SOUL.md')).toBeTruthy());
    fireEvent.click(screen.getByText('SOUL.md'));
    await waitFor(() => expect(screen.getByText('body text', { exact: false })).toBeTruthy());
    expect(screen.queryByText('Edit')).toBeNull();
  });
});
