#!/usr/bin/env node
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { VaultIndexer, OpenClawAdapter, HermesAdapter } from '@vessel/vault-index';
import { startStdioServer, startHttpServer, VAULT_VERSION, SCHEMA_VERSION } from './server.js';
import { resolveAuthToken } from './auth.js';

const args = process.argv.slice(2);
const command = args[0];
const LOG_PREFIX = '[vault]';

if (command === '--version' || command === '-v') {
  console.log(`vault ${VAULT_VERSION} (schema ${SCHEMA_VERSION})`);
  process.exit(0);
}

if (command === 'gen-token') {
  console.log(randomBytes(32).toString('hex'));
  process.exit(0);
}

function usage(): void {
  console.error(`vault CLI (v${VAULT_VERSION})

Commands:
  serve  --workspace <path> [--runtime openclaw|hermes] [--agent-id <id>]
         [--http-port <port>] [--no-ui] [--writable]
           Start the MCP server on stdio (default) or HTTP (when --http-port is set).

           Writes are OFF by default. Pass --writable (or VAULT_WRITABLE=true)
           to enable the write surface. Under Docker also mount the workspace
           :rw — otherwise writes fail with a read-only hint.

           Each flag falls back to an env var, then a default — so the Docker
           image runs from -e alone with no command override:
             --workspace  → VAULT_WORKSPACE   (default per runtime)
             --runtime    → VAULT_RUNTIME      (default openclaw)
             --agent-id   → VAULT_AGENT_ID     (default: workspace dir name)
             --http-port  → VAULT_HTTP_PORT    (unset → stdio transport)

           HTTP mode also reads:
             VAULT_AUTH_TOKEN         bearer token required for /vault/* routes
                                      (or OPENCLAW_GATEWAY_TOKEN as a fallback)
                                      If unset, vault generates one on first run
                                      and persists it to VAULT_STATE_DIR.
             VAULT_ALLOWED_ORIGINS    comma-separated CORS origins; default deny
                                      Use * for fully-local installs (token alone
                                      becomes the perimeter — warned in logs).
             VAULT_BIND               interface to bind; default 127.0.0.1.
                                      Set to 0.0.0.0 inside Docker so the host
                                      port forward can reach the listener.
             VAULT_STATE_DIR          where vault keeps generated tokens and
                                      indexes; default ~/.vault.

           In HTTP mode an embedded file browser is served at GET / unless
           --no-ui is set.

  gen-token
           Generate a random 32-byte hex token and print it. Use to populate
           VAULT_AUTH_TOKEN explicitly in scripts, compose files, or CI.

  --version, -v
           Print version and exit.

  tree   --workspace <path> [--runtime openclaw|hermes] [--depth N]
           Print the workspace file tree
  search --workspace <path> <query> [--runtime openclaw|hermes]
           Full-text search across workspace files
  read   --workspace <path> <file-path> [--runtime openclaw|hermes]
           Print file contents

Defaults:
  --workspace  ~/.openclaw/workspace/<agent-id>  (if --runtime openclaw)
  --runtime    openclaw
  --agent-id   derived from workspace directory name
`);
  process.exit(1);
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        out[key] = next;
        i++;
      } else {
        out[key] = 'true';
      }
    } else {
      out['_'] = a;
    }
  }
  return out;
}

function makeIndexer(flags: Record<string, string>): VaultIndexer {
  const runtime = (flags['runtime'] ?? 'openclaw') as 'openclaw' | 'hermes';
  const defaultRoot =
    runtime === 'openclaw'
      ? path.join(os.homedir(), '.openclaw', 'workspace', 'default')
      : '/opt/data';
  const workspaceRoot = flags['workspace'] ?? defaultRoot;
  const agentId = flags['agent-id'] ?? path.basename(workspaceRoot);
  const adapter = runtime === 'hermes' ? new HermesAdapter(workspaceRoot) : new OpenClawAdapter(workspaceRoot);
  return new VaultIndexer(adapter, agentId);
}

function readAllowedOrigins(): string[] {
  const env = process.env['VAULT_ALLOWED_ORIGINS'] ?? '';
  return env.split(',').map(s => s.trim()).filter(Boolean);
}

async function main(): Promise<void> {
  if (!command || command === '--help' || command === '-h') usage();
  const flags = parseArgs(args.slice(1));

  if (command === 'serve') {
    // CLI flags win; env vars are the fallback (so the Docker image can be
    // driven entirely by -e VAULT_* with no command override); then defaults.
    const runtime = (flags['runtime'] ?? process.env['VAULT_RUNTIME'] ?? 'openclaw') as 'openclaw' | 'hermes';
    const defaultRoot =
      runtime === 'hermes'
        ? '/opt/data'
        : path.join(os.homedir(), '.openclaw', 'workspace', 'default');
    const workspaceRoot = flags['workspace'] ?? process.env['VAULT_WORKSPACE'] ?? defaultRoot;
    const agentId = flags['agent-id'] ?? process.env['VAULT_AGENT_ID'] ?? path.basename(workspaceRoot);
    // In HTTP mode the UI polls every few seconds; keep the indexer's
    // stale window short so a poll-triggered request sees recent changes.
    // VAULT_STALE_MS overrides; default 5s for HTTP, longer for stdio
    // (set further below when we know which transport we're starting).
    // Writes are opt-in and OFF by default (invariant #3). Enabling them is a
    // deliberate act: this flag/env AND (under Docker) a :rw mount.
    const writable =
      flags['writable'] === 'true' ||
      process.env['VAULT_WRITABLE'] === 'true' ||
      process.env['VAULT_WRITABLE'] === '1';

    const config: { agentId: string; workspaceRoot: string; runtime: 'openclaw' | 'hermes'; staleMs?: number; writable?: boolean } = { agentId, workspaceRoot, runtime, writable };

    const httpPortStr = flags['http-port'] ?? process.env['VAULT_HTTP_PORT'];
    if (httpPortStr) {
      const port = parseInt(httpPortStr, 10);
      if (isNaN(port) || port < 1 || port > 65535) {
        console.error(`${LOG_PREFIX} Invalid --http-port: ${httpPortStr}`);
        process.exit(1);
      }

      const authToken = resolveAuthToken(agentId);

      const allowedOrigins = readAllowedOrigins();
      if (allowedOrigins.includes('*') && authToken.length < 32) {
        console.error(`${LOG_PREFIX} WARNING: VAULT_ALLOWED_ORIGINS=* combined with auth token shorter than 32 chars is insecure.`);
      }

      const bind = process.env['VAULT_BIND'] ?? '127.0.0.1';
      const serveUi = !flags['no-ui'];

      const staleMsEnv = process.env['VAULT_STALE_MS'];
      const staleMs = staleMsEnv ? Math.max(1000, parseInt(staleMsEnv, 10)) : 5000;
      config.staleMs = staleMs;

      await startHttpServer(config, { port, authToken, allowedOrigins, bind, serveUi });
      return;
    }

    await startStdioServer(config);
    return;
  }

  const indexer = makeIndexer(flags);

  if (command === 'tree') {
    await indexer.getIndex();
    const depth = flags['depth'] ? parseInt(flags['depth'], 10) : 0;
    const tree = indexer.getTree(depth);
    console.log(JSON.stringify(tree, null, 2));
    indexer.dispose();
    return;
  }

  if (command === 'search') {
    const query = flags['_'];
    if (!query) { console.error('search requires a query argument'); process.exit(1); }
    await indexer.getIndex();
    const results = indexer.search(query);
    console.log(JSON.stringify(results, null, 2));
    indexer.dispose();
    return;
  }

  if (command === 'read') {
    const filePath = flags['_'];
    if (!filePath) { console.error('read requires a file path argument'); process.exit(1); }
    await indexer.getIndex();
    const text = indexer.readText(filePath);
    if (text === null) { console.error(`Cannot read: ${filePath}`); process.exit(1); }
    process.stdout.write(text);
    indexer.dispose();
    return;
  }

  usage();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
