#!/usr/bin/env node
import path from 'node:path';
import os from 'node:os';
import { VaultIndexer, OpenClawAdapter, HermesAdapter } from '@vessel/vault-index';
import { startStdioServer } from './server.js';

const args = process.argv.slice(2);
const command = args[0];

function usage(): void {
  console.error(`vessel-vault CLI

Commands:
  serve  --workspace <path> [--runtime openclaw|hermes] [--agent-id <id>]
           Start the MCP server on stdio (for Claude Desktop / agent use)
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

async function main(): Promise<void> {
  if (!command || command === '--help' || command === '-h') usage();
  const flags = parseArgs(args.slice(1));

  if (command === 'serve') {
    const runtime = (flags['runtime'] ?? 'openclaw') as 'openclaw' | 'hermes';
    const defaultRoot =
      runtime === 'hermes'
        ? '/opt/data'
        : path.join(os.homedir(), '.openclaw', 'workspace', 'default');
    const workspaceRoot = flags['workspace'] ?? defaultRoot;
    const agentId = flags['agent-id'] ?? path.basename(workspaceRoot);
    await startStdioServer({ agentId, workspaceRoot, runtime });
    return;
  }

  const indexer = makeIndexer(flags);

  if (command === 'tree') {
    const idx = await indexer.getIndex();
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
