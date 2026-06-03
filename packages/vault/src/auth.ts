// Auth-token resolution for HTTP mode.
//
// Vault never starts the HTTP server with auth disabled — the loopback bind
// case still requires a token, because local-host trust is a project-level
// decision the user should make explicitly (by setting VAULT_AUTH_TOKEN=local
// or similar), not a default.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';

const LOG_PREFIX = '[vault]';

export function stateDirForAgent(agentId: string): string {
  const root = process.env['VAULT_STATE_DIR'] ?? path.join(os.homedir(), '.vault');
  return path.join(root, agentId);
}

// Precedence:
//   1. VAULT_AUTH_TOKEN env var (preferred — explicit, easy to rotate)
//   2. OPENCLAW_GATEWAY_TOKEN env var (Vessel sidecar compatibility)
//   3. A previously auto-generated token persisted in VAULT_STATE_DIR
//   4. A freshly generated token, persisted to VAULT_STATE_DIR
export function resolveAuthToken(agentId: string): string {
  const fromEnv =
    process.env['VAULT_AUTH_TOKEN'] ??
    process.env['OPENCLAW_GATEWAY_TOKEN'];
  if (fromEnv) return fromEnv;

  const dir = stateDirForAgent(agentId);
  const tokenPath = path.join(dir, 'token');

  if (fs.existsSync(tokenPath)) {
    const existing = fs.readFileSync(tokenPath, 'utf8').trim();
    if (existing) {
      console.error(`${LOG_PREFIX} Reusing auto-generated token from ${tokenPath}`);
      return existing;
    }
  }

  fs.mkdirSync(dir, { recursive: true });
  const token = randomBytes(32).toString('hex');
  fs.writeFileSync(tokenPath, token + '\n', { mode: 0o600 });

  const banner = '━'.repeat(64);
  console.error('');
  console.error(`${LOG_PREFIX} ${banner}`);
  console.error(`${LOG_PREFIX}  AUTH TOKEN (generated)`);
  console.error(`${LOG_PREFIX}    ${token}`);
  console.error(`${LOG_PREFIX}  Persisted to: ${tokenPath}`);
  console.error(`${LOG_PREFIX}  Set VAULT_AUTH_TOKEN to override or rotate.`);
  console.error(`${LOG_PREFIX} ${banner}`);
  console.error('');

  return token;
}
