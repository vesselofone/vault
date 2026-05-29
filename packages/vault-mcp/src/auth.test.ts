import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { resolveAuthToken } from './auth.js';

describe('resolveAuthToken', () => {
  let stateDir: string;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    stateDir = mkdtempSync(path.join(os.tmpdir(), 'vault-cli-test-'));
    originalEnv = { ...process.env };
    delete process.env['VAULT_AUTH_TOKEN'];
    delete process.env['OPENCLAW_GATEWAY_TOKEN'];
    process.env['VAULT_STATE_DIR'] = stateDir;
    // Suppress the generated-token banner in test output
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = originalEnv;
    rmSync(stateDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('prefers VAULT_AUTH_TOKEN over everything', () => {
    process.env['VAULT_AUTH_TOKEN'] = 'explicit-token';
    process.env['OPENCLAW_GATEWAY_TOKEN'] = 'should-be-ignored';
    expect(resolveAuthToken('test-agent')).toBe('explicit-token');
    expect(existsSync(path.join(stateDir, 'test-agent', 'token'))).toBe(false);
  });

  it('falls back to OPENCLAW_GATEWAY_TOKEN when VAULT_AUTH_TOKEN is unset', () => {
    process.env['OPENCLAW_GATEWAY_TOKEN'] = 'vessel-gateway-token';
    expect(resolveAuthToken('test-agent')).toBe('vessel-gateway-token');
    expect(existsSync(path.join(stateDir, 'test-agent', 'token'))).toBe(false);
  });

  it('generates and persists a token when no env vars are set', () => {
    const token = resolveAuthToken('test-agent');
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const tokenPath = path.join(stateDir, 'test-agent', 'token');
    expect(existsSync(tokenPath)).toBe(true);
    expect(readFileSync(tokenPath, 'utf8').trim()).toBe(token);
  });

  it('reuses an existing token across runs (idempotent)', () => {
    const first = resolveAuthToken('test-agent');
    const second = resolveAuthToken('test-agent');
    expect(second).toBe(first);
  });

  it('reads an existing token file even if no env vars are set', () => {
    const existing = 'a'.repeat(64);
    const dir = path.join(stateDir, 'test-agent');
    require('node:fs').mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'token'), existing + '\n');
    expect(resolveAuthToken('test-agent')).toBe(existing);
  });

  it('isolates tokens per agent-id', () => {
    const a = resolveAuthToken('agent-a');
    const b = resolveAuthToken('agent-b');
    expect(a).not.toBe(b);
    expect(existsSync(path.join(stateDir, 'agent-a', 'token'))).toBe(true);
    expect(existsSync(path.join(stateDir, 'agent-b', 'token'))).toBe(true);
  });
});
