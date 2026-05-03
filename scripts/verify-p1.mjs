#!/usr/bin/env node
// End-to-end MCP transport verification for vault-mcp P1.
// Spawns the server, drives the full JSON-RPC handshake, calls all 5 tools,
// and prints PASS / FAIL for each assertion.

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import os from 'node:os';

const WORKSPACE = path.join(os.homedir(), '.openclaw/workspace');
const SERVER = path.resolve('packages/vault-mcp/dist/cli.js');
const NODE = process.execPath;

// ── MCP framing — SDK v1.29 uses newline-delimited JSON ──────────────────────

function encode(obj) {
  return JSON.stringify(obj) + '\n';
}

function createParser(onMessage) {
  let buf = '';
  return chunk => {
    buf += chunk;
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      try { onMessage(JSON.parse(t)); } catch {}
    }
  };
}

// ── Test runner ───────────────────────────────────────────────────────────────

let id = 1;
const pending = new Map();
const results = [];

function assert(label, actual, check) {
  const ok = check(actual);
  results.push({ label, ok, detail: ok ? '' : JSON.stringify(actual).slice(0, 120) });
  console.log(`  ${ok ? '✓' : '✗'} ${label}`);
}

async function call(proc, method, params = {}) {
  return new Promise((resolve, reject) => {
    const msgId = id++;
    pending.set(msgId, { resolve, reject });
    proc.stdin.write(encode({ jsonrpc: '2.0', id: msgId, method, params }));
    setTimeout(() => reject(new Error(`timeout: ${method}`)), 8000);
  });
}

function notify(proc, method, params = {}) {
  proc.stdin.write(encode({ jsonrpc: '2.0', method, params }));
}

async function main() {
  console.log('\nvessel-vault P1 — MCP end-to-end verification');
  console.log(`workspace: ${WORKSPACE}\n`);

  const proc = spawn(NODE, [SERVER, 'serve', '--workspace', WORKSPACE, '--agent-id', 'workspace'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  proc.stderr.on('data', d => {
    const msg = d.toString().trim();
    if (msg) console.error('  [stderr]', msg);
  });

  const parse = createParser(msg => {
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  proc.stdout.on('data', chunk => parse(chunk.toString()));

  // ── 1. Initialize ──────────────────────────────────────────────────────────
  console.log('1. Handshake');
  const init = await call(proc, 'initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'verify-p1', version: '0.0.1' },
  });
  assert('server name is vault-mcp', init.result?.serverInfo?.name, v => v === 'vault-mcp');
  assert('protocol version returned', init.result?.protocolVersion, v => typeof v === 'string' && v.length > 0);
  notify(proc, 'notifications/initialized');

  // ── 2. Tools list ─────────────────────────────────────────────────────────
  console.log('\n2. Tools list');
  const toolsRes = await call(proc, 'tools/list');
  const toolNames = (toolsRes.result?.tools ?? []).map(t => t.name);
  for (const name of ['get_vault_tree', 'browse_vault', 'read_vault_file', 'search_vault', 'refresh_index']) {
    assert(`tool registered: ${name}`, toolNames, v => v.includes(name));
  }

  // ── 3. get_vault_tree ─────────────────────────────────────────────────────
  console.log('\n3. get_vault_tree');
  const treeRes = await call(proc, 'tools/call', { name: 'get_vault_tree', arguments: { depth: 0 } });
  const treeText = treeRes.result?.content?.[0]?.text ?? '';
  const tree = JSON.parse(treeText);
  assert('totalFiles > 0', tree.totalFiles, v => v > 0);
  assert('agentId is workspace', tree.agentId, v => v === 'workspace');
  assert('SOUL.md in tree', treeText, v => v.includes('SOUL.md'));

  // ── 4. browse_vault ───────────────────────────────────────────────────────
  console.log('\n4. browse_vault (root)');
  const browseRes = await call(proc, 'tools/call', { name: 'browse_vault', arguments: { path: '' } });
  const browseText = browseRes.result?.content?.[0]?.text ?? '';
  const browse = JSON.parse(browseText);
  assert('browse returns entries array', browse.entries, v => Array.isArray(v));
  assert('SOUL.md listed at root', browseText, v => v.includes('SOUL.md'));

  // ── 5. read_vault_file ────────────────────────────────────────────────────
  console.log('\n5. read_vault_file (SOUL.md)');
  const readRes = await call(proc, 'tools/call', { name: 'read_vault_file', arguments: { path: 'SOUL.md' } });
  const content = readRes.result?.content?.[0]?.text ?? '';
  assert('SOUL.md content non-empty', content, v => v.length > 10);
  assert('not an error response', readRes.result?.isError, v => !v);

  // ── 6. read blocked path ──────────────────────────────────────────────────
  console.log('\n6. read_vault_file (.env — must be blocked)');
  const blockedRes = await call(proc, 'tools/call', { name: 'read_vault_file', arguments: { path: '.env' } });
  assert('blocked path returns isError', blockedRes.result?.isError, v => v === true);

  // ── 7. search_vault ───────────────────────────────────────────────────────
  console.log('\n7. search_vault');
  const searchRes = await call(proc, 'tools/call', { name: 'search_vault', arguments: { query: 'identity' } });
  const hits = JSON.parse(searchRes.result?.content?.[0]?.text ?? '[]');
  assert('search returns array', hits, v => Array.isArray(v));
  assert('search has results', hits, v => v.length > 0);
  assert('each result has path+score+excerpt', hits[0], v => v?.path && v?.score >= 0 && v?.excerpt);

  // ── 8. refresh_index ──────────────────────────────────────────────────────
  console.log('\n8. refresh_index');
  const refreshRes = await call(proc, 'tools/call', { name: 'refresh_index', arguments: {} });
  const refreshData = JSON.parse(refreshRes.result?.content?.[0]?.text ?? '{}');
  assert('refresh returns indexedAt', refreshData.indexedAt, v => typeof v === 'string');
  assert('refresh totalFiles > 0', refreshData.totalFiles, v => v > 0);

  // ── Summary ───────────────────────────────────────────────────────────────
  proc.kill();
  const passed = results.filter(r => r.ok).length;
  const failed = results.filter(r => !r.ok);
  console.log(`\n${'─'.repeat(48)}`);
  console.log(`${passed}/${results.length} assertions passed`);
  if (failed.length) {
    console.log('\nFailed:');
    for (const f of failed) console.log(`  ✗ ${f.label}: ${f.detail}`);
    process.exit(1);
  } else {
    console.log('All assertions passed. P1 verified.\n');
  }
}

main().catch(err => {
  console.error('\nFatal:', err.message);
  process.exit(1);
});
