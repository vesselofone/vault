import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import type http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createHttpServer, createVaultServer, SCHEMA_VERSION, VAULT_VERSION } from './server.js';
import type { VaultServerConfig } from './server.js';

const TEST_TOKEN = 'a'.repeat(32);
const OTHER_TOKEN = 'b'.repeat(32);

function makeWorkspace(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vault-test-'));
  writeFileSync(
    path.join(dir, 'SOUL.md'),
    '---\ntype: memory\ndescription: Test agent\n---\n\nHello world.\n',
  );
  writeFileSync(path.join(dir, '.env'), 'SECRET=do-not-leak\n');
  mkdirSync(path.join(dir, 'memory'));
  writeFileSync(
    path.join(dir, 'memory', 'USER.md'),
    '---\ntype: memory\ndescription: User profile\n---\n\nThe user is named test.\n',
  );
  return dir;
}

async function listenOnRandomPort(server: http.Server): Promise<number> {
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  return (server.address() as AddressInfo).port;
}

async function closeServer(server: http.Server): Promise<void> {
  await new Promise<void>(r => server.close(() => r()));
}

describe('createHttpServer — auth', () => {
  let workspaceDir: string;
  let server: http.Server;
  let port: number;
  let baseUrl: string;

  beforeEach(async () => {
    workspaceDir = makeWorkspace();
    server = createHttpServer(
      { agentId: 'test-agent', workspaceRoot: workspaceDir, runtime: 'openclaw' },
      { port: 0, authToken: TEST_TOKEN, allowedOrigins: ['https://vesselofone.com'] },
    );
    port = await listenOnRandomPort(server);
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await closeServer(server);
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('rejects authenticated routes without a token', async () => {
    const res = await fetch(`${baseUrl}/vault/tree`);
    expect(res.status).toBe(401);
  });

  it('rejects requests with the wrong token', async () => {
    const res = await fetch(`${baseUrl}/vault/tree`, {
      headers: { Authorization: `Bearer ${OTHER_TOKEN}` },
    });
    expect(res.status).toBe(401);
  });

  it('accepts requests with the correct token', async () => {
    const res = await fetch(`${baseUrl}/vault/tree`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { totalFiles: number };
    expect(body.totalFiles).toBeGreaterThan(0);
  });
});

describe('createHttpServer — public routes (no auth)', () => {
  let workspaceDir: string;
  let server: http.Server;
  let port: number;
  let baseUrl: string;

  beforeEach(async () => {
    workspaceDir = makeWorkspace();
    server = createHttpServer(
      { agentId: 'test-agent', workspaceRoot: workspaceDir, runtime: 'openclaw' },
      { port: 0, authToken: TEST_TOKEN, allowedOrigins: ['https://vesselofone.com'] },
    );
    port = await listenOnRandomPort(server);
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await closeServer(server);
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('serves /health without auth', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; runtime: string; vault: string };
    expect(body.ok).toBe(true);
    expect(body.runtime).toBe('openclaw');
    expect(body.vault).toBe(VAULT_VERSION);
  });

  it('serves /vault/version without auth', async () => {
    const res = await fetch(`${baseUrl}/vault/version`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { vault: string; schema: string; runtime: string };
    expect(body).toEqual({
      vault: VAULT_VERSION,
      schema: SCHEMA_VERSION,
      runtime: 'openclaw',
    });
  });
});

describe('createHttpServer — embedded UI', () => {
  let workspaceDir: string;
  let server: http.Server;
  let port: number;
  let baseUrl: string;

  beforeEach(async () => {
    workspaceDir = makeWorkspace();
    server = createHttpServer(
      { agentId: 'test-agent', workspaceRoot: workspaceDir, runtime: 'openclaw' },
      { port: 0, authToken: TEST_TOKEN, allowedOrigins: ['*'] },
    );
    port = await listenOnRandomPort(server);
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await closeServer(server);
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('serves the HTML UI at GET / without auth', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const body = await res.text();
    expect(body).toContain('<title>Vault');
    expect(body).toContain(VAULT_VERSION);
    expect(body).toContain(SCHEMA_VERSION);
  });

  it('embedded UI script reads #token= fragment and strips it from the URL', async () => {
    // Contract test on the script body — the actual DOM behavior depends on
    // a browser, but we can assert the script contains the fragment-handling
    // logic so a refactor doesn't silently drop it.
    const res = await fetch(`${baseUrl}/`);
    const body = await res.text();
    expect(body).toContain('token=');
    expect(body).toContain('history.replaceState');
    expect(body).toContain('vault_auth_token');
  });

  it('embedded UI includes the settings panel + type-filter contract', async () => {
    const res = await fetch(`${baseUrl}/`);
    const body = await res.text();
    expect(body).toContain('id="settings"');
    expect(body).toContain('id="settings-panel"');
    expect(body).toContain('vault_enabled_types');
    // All 7 types should be addressable by the settings UI.
    for (const t of ['memory', 'skill', 'session', 'canvas', 'cron', 'config', 'other']) {
      expect(body).toContain(`'${t}'`);
    }
  });

  it('serves the same UI at /index.html', async () => {
    const res = await fetch(`${baseUrl}/index.html`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
  });

  it('serves the UI at /vault/ui for proxied deployments', async () => {
    const res = await fetch(`${baseUrl}/vault/ui`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
  });

  it('does NOT shadow the authed /vault/browse API with the UI', async () => {
    // Regression — /vault/browse used to be in UI_ROUTES and clobbered the JSON endpoint.
    const res = await fetch(`${baseUrl}/vault/browse`);
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).not.toContain('text/html');
  });

  it('does not match POST / to the UI', async () => {
    const res = await fetch(`${baseUrl}/`, { method: 'POST' });
    expect(res.status).toBe(401);
  });
});

describe('createHttpServer — UI disabled', () => {
  let workspaceDir: string;
  let server: http.Server;
  let port: number;
  let baseUrl: string;

  beforeEach(async () => {
    workspaceDir = makeWorkspace();
    server = createHttpServer(
      { agentId: 'test-agent', workspaceRoot: workspaceDir, runtime: 'openclaw' },
      { port: 0, authToken: TEST_TOKEN, allowedOrigins: ['*'], serveUi: false },
    );
    port = await listenOnRandomPort(server);
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await closeServer(server);
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('returns 401 at GET / when serveUi is false', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(401);
  });
});

describe('createHttpServer — CORS', () => {
  let workspaceDir: string;
  let server: http.Server;
  let port: number;
  let baseUrl: string;

  beforeEach(async () => {
    workspaceDir = makeWorkspace();
    server = createHttpServer(
      { agentId: 'test-agent', workspaceRoot: workspaceDir, runtime: 'openclaw' },
      { port: 0, authToken: TEST_TOKEN, allowedOrigins: ['https://vesselofone.com'] },
    );
    port = await listenOnRandomPort(server);
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await closeServer(server);
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('returns 204 for OPTIONS preflight without auth', async () => {
    const res = await fetch(`${baseUrl}/vault/tree`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://vesselofone.com',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Authorization',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://vesselofone.com');
    expect(res.headers.get('access-control-allow-headers')).toContain('Authorization');
    expect(res.headers.get('access-control-allow-methods')).toContain('GET');
  });

  it('echoes allowed origin in ACAO header on real requests', async () => {
    const res = await fetch(`${baseUrl}/vault/version`, {
      headers: { Origin: 'https://vesselofone.com' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://vesselofone.com');
    expect(res.headers.get('vary')).toBe('Origin');
  });

  it('omits ACAO header for disallowed origin', async () => {
    const res = await fetch(`${baseUrl}/vault/version`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('omits ACAO when request has no Origin header (curl, agent)', async () => {
    const res = await fetch(`${baseUrl}/vault/version`);
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('createHttpServer — CORS wildcard', () => {
  let workspaceDir: string;
  let server: http.Server;
  let port: number;
  let baseUrl: string;

  beforeEach(async () => {
    workspaceDir = makeWorkspace();
    server = createHttpServer(
      { agentId: 'test-agent', workspaceRoot: workspaceDir, runtime: 'openclaw' },
      { port: 0, authToken: TEST_TOKEN, allowedOrigins: ['*'] },
    );
    port = await listenOnRandomPort(server);
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await closeServer(server);
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('responds with ACAO: * for any origin', async () => {
    const res = await fetch(`${baseUrl}/vault/version`, {
      headers: { Origin: 'https://any-host.example' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });
});

describe('createHttpServer — blocklist + path traversal', () => {
  let workspaceDir: string;
  let server: http.Server;
  let port: number;
  let baseUrl: string;

  beforeEach(async () => {
    workspaceDir = makeWorkspace();
    server = createHttpServer(
      { agentId: 'test-agent', workspaceRoot: workspaceDir, runtime: 'openclaw' },
      { port: 0, authToken: TEST_TOKEN, allowedOrigins: ['*'] },
    );
    port = await listenOnRandomPort(server);
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await closeServer(server);
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('returns 403 when reading .env', async () => {
    const res = await fetch(`${baseUrl}/vault/file?path=${encodeURIComponent('.env')}`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(res.status).toBe(403);
  });

  it('returns 403 when browsing credentials/', async () => {
    const res = await fetch(`${baseUrl}/vault/browse?path=credentials`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(res.status).toBe(403);
  });

  it('returns 404 (not 200) for path traversal attempts', async () => {
    const res = await fetch(`${baseUrl}/vault/file?path=${encodeURIComponent('../../etc/passwd')}`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(res.status).toBe(404);
  });

  it('GET /vault/file returns a scheme-tagged hash for the conditional-write flow', async () => {
    const res = await fetch(`${baseUrl}/vault/file?path=SOUL.md`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { hash: string; content: string };
    expect(body.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(body.content).toContain('Hello world');
  });
});

// MCP tool coverage over the in-memory transport. Guards the structuredContent
// contract (hash on read/write) so it can't silently regress if the SDK changes
// how it treats tools — outputSchema makes it validated, these assert it lands.
type ToolResult = {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
};

async function connectMcp(config: VaultServerConfig): Promise<{ client: Client; close: () => Promise<void> }> {
  const server = createVaultServer(config);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'mcp-test', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe('MCP read_vault_file — structuredContent.hash', () => {
  let workspaceDir: string;
  let mcp: { client: Client; close: () => Promise<void> };

  beforeEach(async () => {
    workspaceDir = makeWorkspace();
    mcp = await connectMcp({ agentId: 'test-agent', workspaceRoot: workspaceDir, runtime: 'openclaw' });
  });

  afterEach(async () => {
    await mcp.close();
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('exposes a scheme-tagged hash in structuredContent and keeps raw text in content', async () => {
    const res = (await mcp.client.callTool({ name: 'read_vault_file', arguments: { path: 'SOUL.md' } })) as ToolResult;
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent?.['hash']).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(res.content?.[0]?.text).toContain('Hello world');
  });
});

describe('MCP write_vault_file', () => {
  let workspaceDir: string;
  let stateDir: string;
  let prevStateDir: string | undefined;

  beforeEach(() => {
    workspaceDir = makeWorkspace();
    // Point the audit log (written by writable servers) at a throwaway dir so
    // the test never touches the real ~/.vault.
    stateDir = mkdtempSync(path.join(os.tmpdir(), 'vault-state-'));
    prevStateDir = process.env['VAULT_STATE_DIR'];
    process.env['VAULT_STATE_DIR'] = stateDir;
  });

  afterEach(() => {
    rmSync(workspaceDir, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
    if (prevStateDir === undefined) delete process.env['VAULT_STATE_DIR'];
    else process.env['VAULT_STATE_DIR'] = prevStateDir;
  });

  it('refuses with not_writable when the server is read-only (default)', async () => {
    const mcp = await connectMcp({ agentId: 'test-agent', workspaceRoot: workspaceDir, runtime: 'openclaw' });
    const res = (await mcp.client.callTool({
      name: 'write_vault_file',
      arguments: { path: 'memory/NEW.md', content: 'nope' },
    })) as ToolResult;
    expect(res.isError).toBe(true);
    expect(res.content?.[0]?.text).toContain('not_writable');
    await mcp.close();
  });

  it('writes when writable and returns a hash; rejects a stale baseHash with precondition_failed', async () => {
    const mcp = await connectMcp({ agentId: 'test-agent', workspaceRoot: workspaceDir, runtime: 'openclaw', writable: true });

    // `notes/*` is an `other`-type path → no frontmatter contract, so this case
    // stays focused on the hash/concurrency behavior (validation is covered in
    // vault-index's writer.test.ts).
    const first = (await mcp.client.callTool({
      name: 'write_vault_file',
      arguments: { path: 'notes/a.md', content: 'v1\n' },
    })) as ToolResult;
    expect(first.isError).toBeFalsy();
    const v1Hash = first.structuredContent?.['hash'] as string;
    expect(v1Hash).toMatch(/^sha256:/);

    // Change it underneath using the valid v1 hash.
    await mcp.client.callTool({
      name: 'write_vault_file',
      arguments: { path: 'notes/a.md', content: 'v2\n', baseHash: v1Hash },
    });

    // Retrying with the now-stale v1 hash must be rejected.
    const stale = (await mcp.client.callTool({
      name: 'write_vault_file',
      arguments: { path: 'notes/a.md', content: 'clobber\n', baseHash: v1Hash },
    })) as ToolResult;
    expect(stale.isError).toBe(true);
    expect(stale.content?.[0]?.text).toContain('precondition_failed');

    await mcp.close();
  });
});
