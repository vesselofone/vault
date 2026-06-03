#!/usr/bin/env node
// End-to-end MCP transport verification for vault-mcp V2 (write path).
// Seeds a throwaway workspace, spawns `serve --writable`, drives the JSON-RPC
// handshake, and exercises write_vault_file + the conditional-write / blocklist
// / freshness guarantees. Then re-spawns WITHOUT --writable to prove the
// read-only default refuses writes. Prints PASS / FAIL per assertion.
//
// Mirrors scripts/verify-p1.mjs. Not part of `vitest run` — a manual/CI gate.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  results.push({ label, ok, detail: ok ? '' : JSON.stringify(actual).slice(0, 160) });
  console.log(`  ${ok ? '✓' : '✗'} ${label}`);
}

function call(proc, method, params = {}) {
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

function startServer(workspace, { writable, stateDir }) {
  const args = [SERVER, 'serve', '--workspace', workspace, '--agent-id', 'verify-v2'];
  if (writable) args.push('--writable');
  // Keep generated tokens + the audit log out of the real ~/.vault.
  const env = { ...process.env, VAULT_STATE_DIR: stateDir };
  const proc = spawn(NODE, args, { stdio: ['pipe', 'pipe', 'pipe'], env });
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
  return proc;
}

async function handshake(proc, name) {
  const init = await call(proc, 'initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name, version: '0.0.1' },
  });
  notify(proc, 'notifications/initialized');
  return init;
}

const toolText = res => res.result?.content?.[0]?.text ?? '';
const structured = res => res.result?.structuredContent ?? {};

async function main() {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-verify-v2-'));
  fs.mkdirSync(path.join(workspace, 'memory'), { recursive: true });
  fs.writeFileSync(
    path.join(workspace, 'memory', 'SOUL.md'),
    '---\ntype: memory\ndescription: seed identity\n---\nI am a test agent.\n',
  );
  // A skill on disk missing its required `name` — seeded directly (the writer
  // would reject it) so validate_vault_file has something invalid to report.
  fs.mkdirSync(path.join(workspace, 'skills', 'bad'), { recursive: true });
  fs.writeFileSync(
    path.join(workspace, 'skills', 'bad', 'SKILL.md'),
    '---\ntype: skill\ndescription: incomplete skill\n---\nbody\n',
  );

  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-verify-v2-state-'));

  console.log('\nvessel-vault V2 — MCP write-path verification');
  console.log(`workspace: ${workspace}\n`);

  // ── Phase A: writable server ────────────────────────────────────────────────
  const proc = startServer(workspace, { writable: true, stateDir });

  console.log('1. Handshake (--writable)');
  const init = await handshake(proc, 'verify-v2');
  assert('server name is vault-mcp', init.result?.serverInfo?.name, v => v === 'vault-mcp');

  console.log('\n2. write tools registered');
  const tools = (await call(proc, 'tools/list')).result?.tools ?? [];
  const toolNames = tools.map(t => t.name);
  assert('tool registered: write_vault_file', toolNames, v => v.includes('write_vault_file'));
  assert('tool registered: validate_vault_file', toolNames, v => v.includes('validate_vault_file'));
  assert('tool registered: add_frontmatter', toolNames, v => v.includes('add_frontmatter'));
  assert('tool registered: get_vault_identity', toolNames, v => v.includes('get_vault_identity'));

  console.log('\n2b. Agent identity (self-owned did:key)');
  const idRes = await call(proc, 'tools/call', { name: 'get_vault_identity', arguments: {} });
  const agentDid = structured(idRes).did;
  assert('identity is a did:key', agentDid, v => typeof v === 'string' && v.startsWith('did:key:z'));
  assert('exposes a public key multibase', structured(idRes).publicKeyMultibase, v => typeof v === 'string' && v.startsWith('z'));

  console.log('\n3. Create a new file');
  const created = await call(proc, 'tools/call', {
    name: 'write_vault_file',
    arguments: { path: 'memory/NOTES.md', content: '---\ntype: memory\ndescription: notes\n---\nhello\n', reason: 'seed notes' },
  });
  assert('write succeeded (not error)', created.result?.isError, v => !v);
  assert('write returned a scheme-tagged hash', structured(created).hash, v => typeof v === 'string' && v.startsWith('sha256:'));

  console.log('\n4. Read it back — content changed, hash round-trips');
  const read1 = await call(proc, 'tools/call', { name: 'read_vault_file', arguments: { path: 'memory/NOTES.md' } });
  assert('content reflects the write', toolText(read1), v => v.includes('hello'));
  assert('read exposes a hash', structured(read1).hash, v => typeof v === 'string' && v.startsWith('sha256:'));
  assert('read hash equals write hash', structured(read1).hash, v => v === structured(created).hash);

  console.log('\n5. Freshness — new file appears in the tree');
  const tree = JSON.parse(toolText(await call(proc, 'tools/call', { name: 'get_vault_tree', arguments: {} })));
  assert('NOTES.md present in tree', JSON.stringify(tree), v => v.includes('NOTES.md'));

  console.log('\n6. Conditional write — stale baseHash is rejected');
  const staleHash = structured(read1).hash;
  const fm = body => `---\ntype: memory\ndescription: notes\n---\n${body}\n`;
  // Overwrite underneath (valid frontmatter, currently-valid hash), then retry
  // with the now-stale hash.
  await call(proc, 'tools/call', { name: 'write_vault_file', arguments: { path: 'memory/NOTES.md', content: fm('changed underneath'), baseHash: staleHash } });
  const conflict = await call(proc, 'tools/call', { name: 'write_vault_file', arguments: { path: 'memory/NOTES.md', content: fm('clobber'), baseHash: staleHash } });
  assert('stale write returns isError', conflict.result?.isError, v => v === true);
  assert('error code is precondition_failed', toolText(conflict), v => v.includes('precondition_failed'));

  console.log('\n7. Blocklist holds on stdio');
  const env = await call(proc, 'tools/call', { name: 'write_vault_file', arguments: { path: '.env', content: 'SECRET=1' } });
  assert('.env write is blocked', toolText(env), v => v.includes('blocked') && env.result?.isError);
  const oc = await call(proc, 'tools/call', { name: 'write_vault_file', arguments: { path: '.openclaw/state.json', content: '{}' } });
  assert('.openclaw write is blocked', toolText(oc), v => v.includes('blocked') && oc.result?.isError);

  console.log('\n8. Traversal rejected');
  const trav = await call(proc, 'tools/call', { name: 'write_vault_file', arguments: { path: '../escaped.txt', content: 'x' } });
  assert('traversal returns path_traversal', toolText(trav), v => v.includes('path_traversal') && trav.result?.isError);
  assert('nothing written outside root', fs.existsSync(path.join(path.dirname(workspace), 'escaped.txt')), v => v === false);

  console.log('\n9. Schema validation');
  // Writing an invalid skill is rejected with the offending field.
  const badWrite = await call(proc, 'tools/call', {
    name: 'write_vault_file',
    arguments: { path: 'skills/web/SKILL.md', content: '---\ntype: skill\ndescription: x\nname: web\nmetadata:\n  openclaw:\n    requires: {}\n---\nbody\n' },
  });
  assert('invalid skill write returns validation_failed', toolText(badWrite), v => v.includes('validation_failed') && badWrite.result?.isError);
  assert('error names the offending nested field', toolText(badWrite), v => v.includes('metadata.openclaw.install'));
  // validate_vault_file reports the on-disk bad skill as invalid…
  const vbad = await call(proc, 'tools/call', { name: 'validate_vault_file', arguments: { path: 'skills/bad/SKILL.md' } });
  assert('validate_vault_file flags the bad skill', structured(vbad), v => v.valid === false && Array.isArray(v.issues) && v.issues.length > 0);
  // …and the seeded SOUL.md as valid.
  const vgood = await call(proc, 'tools/call', { name: 'validate_vault_file', arguments: { path: 'memory/SOUL.md' } });
  assert('validate_vault_file passes a valid memory file', structured(vgood), v => v.valid === true);

  console.log('\n9b. add_frontmatter merges into a file');
  const af = await call(proc, 'tools/call', { name: 'add_frontmatter', arguments: { path: 'memory/SOUL.md', fields: { description: 'merged in' } } });
  assert('add_frontmatter succeeded', af.result?.isError, v => !v);
  const afRead = await call(proc, 'tools/call', { name: 'read_vault_file', arguments: { path: 'memory/SOUL.md' } });
  assert('merged field is present', toolText(afRead), v => v.includes('merged in'));

  console.log('\n10. Audit log (tamper-evident, actor-aware)');
  // stdio writes are actor=agent. The log lives under <stateDir>/<agentId>/.
  const auditPath = path.join(stateDir, 'verify-v2', 'audit.log');
  const auditLines = fs.existsSync(auditPath)
    ? fs.readFileSync(auditPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))
    : [];
  assert('audit log was written', auditLines, v => v.length > 0);
  assert('records the NOTES.md write with actor=agent', auditLines, v => v.some(e => e.path === 'memory/NOTES.md' && e.actor === 'agent'));
  assert('seq is monotonic from 1', auditLines, v => v.every((e, i) => e.seq === i + 1));
  assert('chain links (prev = previous chainHmac)', auditLines, v => v.every((e, i) => i === 0 || e.prevChainHmac === v[i - 1].chainHmac));
  assert('no entry for the rejected blocked write', auditLines, v => v.every(e => e.path !== '.env'));
  // Signed audit: every entry carries an Ed25519 signature by the agent identity.
  assert('every entry is signed (sig present)', auditLines, v => v.every(e => typeof e.sig === 'string' && e.sig.length > 0));
  assert('signerDid matches the agent identity', auditLines, v => v.every(e => e.signerDid === agentDid));

  proc.kill();

  // ── Phase B: read-only default refuses writes ────────────────────────────────
  console.log('\n11. Read-only default (no --writable) refuses writes');
  const ro = startServer(workspace, { writable: false, stateDir });
  await handshake(ro, 'verify-v2-ro');
  const refused = await call(ro, 'tools/call', { name: 'write_vault_file', arguments: { path: 'memory/X.md', content: 'nope' } });
  assert('write returns not_writable', toolText(refused), v => v.includes('not_writable') && refused.result?.isError);
  assert('file was not created', fs.existsSync(path.join(workspace, 'memory', 'X.md')), v => v === false);
  ro.kill();

  // ── Summary ───────────────────────────────────────────────────────────────
  fs.rmSync(workspace, { recursive: true, force: true });
  fs.rmSync(stateDir, { recursive: true, force: true });
  const passed = results.filter(r => r.ok).length;
  const failed = results.filter(r => !r.ok);
  console.log(`\n${'─'.repeat(48)}`);
  console.log(`${passed}/${results.length} assertions passed`);
  if (failed.length) {
    console.log('\nFailed:');
    for (const f of failed) console.log(`  ✗ ${f.label}: ${f.detail}`);
    process.exit(1);
  } else {
    console.log('All assertions passed. V2 write path verified.\n');
  }
}

main().catch(err => {
  console.error('\nFatal:', err.message);
  process.exit(1);
});
