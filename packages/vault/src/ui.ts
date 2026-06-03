// Embedded UI served at GET / (and /index.html, /vault/ui). Vanilla HTML + CSS +
// JS, no build step, no external dependencies. Baked into @vesselofone/vault and
// the Docker image, so `npx @vesselofone/vault serve …` gives a working file
// browser at http://localhost:18791/ with zero extra install — the shipped UI.
//
// (The repo also has a React component under packages/vault-ui for embedding the
// browser in a host React app, but it is private/unpublished — embed by iframing
// this UI, or build against the wire.)

import { VAULT_VERSION, SCHEMA_VERSION } from './server.js';

export function renderUi(): string {
  return UI_HTML.replace(/__VAULT_VERSION__/g, VAULT_VERSION).replace(
    /__SCHEMA_VERSION__/g,
    SCHEMA_VERSION,
  );
}

const UI_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vault · Vessel</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='%230a0f1e'/><circle cx='16' cy='16' r='10' fill='none' stroke='%23a78bfa' stroke-width='2.5'/><circle cx='16' cy='16' r='2.5' fill='%23a78bfa'/></svg>">
<style>
  :root {
    /* Vessel brand palette
     * aether       — deep navy, surfaces
     * vessel-silver — warm silver, body text
     * vessel-iris   — lavender, accent + identity color
     * emerald / amber / red — semantic */
    --aether: #0a0f1e;
    --aether-800: #131a2e;
    --aether-700: #1a2240;
    --silver-100: #e8edf5;
    --silver-300: #b3bbc9;
    --silver-400: #8a93a5;
    --iris-300: #c4b5fd;
    --iris-400: #a78bfa;
    --iris-500: #8b5cf6;
    --emerald: #34d399;
    --amber: #fbbf24;
    --red: #f87171;

    --bg: var(--aether);
    --panel: var(--aether-800);
    --panel-2: var(--aether-700);
    --border: #252e4a;
    --fg: var(--silver-100);
    --fg-dim: var(--silver-400);
    --accent: var(--iris-400);
    --ok: var(--emerald);
    --warn: var(--amber);
    --err: var(--red);

    --memory: var(--iris-400);
    --skill: var(--iris-300);
    --session: var(--amber);
    --canvas: var(--emerald);
    --cron: var(--red);
    --config: #fb923c;
    --other: var(--silver-400);
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; height: 100%; background: var(--bg); color: var(--fg); font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  header {
    display: flex; align-items: center; gap: 16px;
    padding: 10px 16px; background: var(--panel);
    border-bottom: 1px solid var(--border);
    height: 48px;
  }
  header h1 { margin: 0; font-size: 14px; font-weight: 600; letter-spacing: 0.02em; }
  header .meta { font-size: 12px; color: var(--fg-dim); }
  #identity { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  #identity .sig-ok { color: var(--ok); font-weight: 600; }
  #identity .sig-bad { color: var(--err); font-weight: 600; }
  header .status { margin-left: auto; display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--fg-dim); }
  header .status .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--fg-dim); }
  header .status .dot.ok { background: var(--ok); }
  header .status .dot.err { background: var(--err); }
  header input[type="text"] {
    background: var(--bg); border: 1px solid var(--border); color: var(--fg);
    padding: 5px 10px; border-radius: 4px; width: 240px; font-size: 13px;
  }
  header input[type="text"]:focus { outline: none; border-color: var(--accent); }
  header button {
    background: var(--bg); border: 1px solid var(--border); color: var(--fg-dim);
    padding: 5px 10px; border-radius: 4px; cursor: pointer; font-size: 12px;
  }
  header button:hover { color: var(--fg); border-color: var(--fg-dim); }
  main { display: grid; grid-template-columns: 280px 1fr; height: calc(100% - 49px); }
  aside { background: var(--panel); border-right: 1px solid var(--border); overflow-y: auto; padding: 8px; }
  aside .type-group { margin-bottom: 12px; }
  aside .type-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--fg-dim); padding: 4px 8px; display: flex; align-items: center; gap: 6px; }
  aside .type-label .badge { background: var(--panel-2); padding: 1px 6px; border-radius: 8px; font-size: 10px; color: var(--fg-dim); margin-left: auto; }
  aside .type-label .swatch { width: 6px; height: 6px; border-radius: 50%; }
  aside .file-item {
    padding: 4px 8px 4px 22px; cursor: pointer; border-radius: 4px;
    display: flex; align-items: center; gap: 8px;
    font-size: 13px; color: var(--fg);
  }
  aside .file-item:hover { background: var(--panel-2); }
  aside .file-item.selected { background: var(--panel-2); color: var(--accent); }
  aside .file-item .size { font-size: 10px; color: var(--fg-dim); margin-left: auto; }
  aside .empty, aside .loading, aside .err { padding: 8px; color: var(--fg-dim); font-size: 12px; }
  aside .err { color: var(--err); }
  section { padding: 16px; overflow-y: auto; }
  section .breadcrumb { font-size: 12px; color: var(--fg-dim); margin-bottom: 12px; font-family: ui-monospace, "SF Mono", monospace; }
  section pre {
    background: var(--panel); border: 1px solid var(--border);
    padding: 12px 16px; border-radius: 6px;
    font: 13px/1.5 ui-monospace, "SF Mono", monospace;
    color: var(--fg); white-space: pre-wrap; word-break: break-word;
    margin: 0;
  }
  section .empty {
    color: var(--fg-dim); text-align: center; padding: 80px 24px;
    font-size: 13px;
  }
  section .empty code { background: var(--panel); padding: 2px 6px; border-radius: 3px; font-size: 12px; }
  section .badge {
    display: inline-block; padding: 1px 8px; border-radius: 8px;
    font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em;
    margin-right: 8px; vertical-align: middle;
  }
  .auth-screen {
    display: flex; align-items: center; justify-content: center;
    height: 100%; flex-direction: column; gap: 16px;
  }
  .auth-screen h2 { margin: 0; font-size: 18px; font-weight: 600; }
  .auth-screen p { margin: 0; color: var(--fg-dim); max-width: 360px; text-align: center; font-size: 13px; }
  .auth-screen input {
    background: var(--panel); border: 1px solid var(--border); color: var(--fg);
    padding: 8px 12px; border-radius: 4px; width: 360px; font-family: ui-monospace, monospace; font-size: 13px;
  }
  .auth-screen input:focus { outline: none; border-color: var(--accent); }
  .auth-screen button {
    background: var(--accent); color: var(--aether); border: none;
    padding: 8px 20px; border-radius: 4px; cursor: pointer; font-weight: 600; font-size: 13px;
  }
  .auth-screen button:hover { background: var(--iris-300); }
  .auth-screen .err { color: var(--err); font-size: 12px; min-height: 1em; }
  .search-hits { padding: 4px 0; }
  .search-hit {
    padding: 8px; cursor: pointer; border-radius: 4px;
    border-bottom: 1px solid var(--border);
  }
  .search-hit:hover { background: var(--panel-2); }
  .search-hit .path { font-size: 12px; font-family: ui-monospace, monospace; color: var(--accent); }
  .search-hit .excerpt { font-size: 11px; color: var(--fg-dim); margin-top: 4px; overflow: hidden; }
  .swatch.memory { background: var(--memory); }
  .swatch.skill { background: var(--skill); }
  .swatch.session { background: var(--session); }
  .swatch.canvas { background: var(--canvas); }
  .swatch.cron { background: var(--cron); }
  .swatch.config { background: var(--config); }
  .swatch.other { background: var(--other); }
  .badge.memory { background: var(--memory); color: var(--aether); }
  .badge.skill { background: var(--skill); color: var(--aether); }
  .badge.session { background: var(--session); color: var(--aether); }
  .badge.canvas { background: var(--canvas); color: var(--aether); }
  .badge.cron { background: var(--cron); color: var(--aether); }
  .badge.config { background: var(--config); color: var(--aether); }
  .badge.other { background: var(--other); color: var(--aether); }
  /* Settings popover — anchored to the gear button in the header. */
  .settings-panel {
    position: absolute;
    top: 44px; right: 12px;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 12px 14px;
    min-width: 220px;
    z-index: 20;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.5);
  }
  .settings-panel.hidden { display: none; }
  .settings-section { display: flex; flex-direction: column; gap: 4px; }
  .settings-label {
    font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em;
    color: var(--fg-dim); padding-bottom: 4px;
  }
  .settings-row {
    display: flex; align-items: center; gap: 8px;
    font-size: 12px; cursor: pointer; padding: 3px 0;
    user-select: none;
  }
  .settings-row input[type="checkbox"] {
    accent-color: var(--accent);
    margin: 0;
  }
  .settings-row .swatch { width: 8px; height: 8px; border-radius: 50%; }
  .settings-row span:last-child { color: var(--fg); }
  .settings-actions {
    display: flex; justify-content: flex-end;
    margin-top: 10px; padding-top: 8px;
    border-top: 1px solid var(--border);
  }
  .settings-actions button {
    background: transparent; border: 1px solid var(--border); color: var(--fg-dim);
    padding: 4px 10px; border-radius: 4px; cursor: pointer; font-size: 11px;
  }
  .settings-actions button:hover { color: var(--fg); border-color: var(--fg-dim); }
  /* Editor (V2 — writable). */
  section .actions { display: flex; gap: 8px; margin: 10px 0; }
  section button.edit-btn { background: var(--accent); color: var(--aether); border: none; padding: 5px 12px; border-radius: 4px; cursor: pointer; font-size: 12px; font-weight: 600; }
  section button.edit-btn:disabled { opacity: 0.6; cursor: default; }
  section button.ghost-btn { background: transparent; border: 1px solid var(--border); color: var(--fg-dim); padding: 5px 10px; border-radius: 4px; cursor: pointer; font-size: 12px; }
  section button.ghost-btn:hover { color: var(--fg); border-color: var(--fg-dim); }
  section textarea.raw-edit { width: 100%; min-height: 320px; background: var(--panel); border: 1px solid var(--border); color: var(--fg); border-radius: 6px; padding: 12px; font: 13px/1.5 ui-monospace, "SF Mono", monospace; box-sizing: border-box; }
  section .fm-card { display: flex; gap: 8px; margin-bottom: 6px; align-items: center; }
  section .fm-card input.k { width: 150px; background: var(--panel-2); border: 1px solid var(--border); color: var(--fg-dim); border-radius: 4px; padding: 6px 8px; font-family: ui-monospace, monospace; }
  section .fm-card input.v { flex: 1; background: var(--panel); border: 1px solid var(--border); color: var(--fg); border-radius: 4px; padding: 6px 8px; }
  section .fm-card input.v.bad { border-color: var(--err); }
  section .editor-issues { background: rgba(248,113,113,0.1); border: 1px solid var(--err); color: var(--err); padding: 8px 10px; border-radius: 6px; margin-bottom: 10px; font-size: 12px; }
  section .editor-conflict { background: rgba(251,191,36,0.1); border: 1px solid var(--warn); color: var(--warn); padding: 8px 10px; border-radius: 6px; margin-bottom: 10px; font-size: 12px; display: flex; gap: 10px; align-items: center; justify-content: space-between; }
  section .editor-hint { color: var(--fg-dim); font-size: 11px; margin-top: 6px; }
</style>
</head>
<body>
<header>
  <h1>Vault</h1>
  <span class="meta" id="meta">v__VAULT_VERSION__ · __SCHEMA_VERSION__</span>
  <span class="meta" id="identity" title="The agent's self-owned did:key"></span>
  <input type="text" id="search" placeholder="Search files...">
  <button id="refresh" title="Re-index workspace">↻ Refresh</button>
  <button id="settings" title="Settings">⚙</button>
  <button id="logout" title="Forget token">Log out</button>
  <span class="status">
    <span class="dot" id="status-dot"></span>
    <span id="status-text">connecting…</span>
  </span>
</header>
<div id="settings-panel" class="settings-panel hidden"></div>
<main>
  <aside id="sidebar"><div class="loading">Loading…</div></aside>
  <section id="viewer">
    <div class="empty">Select a file from the sidebar.</div>
  </section>
</main>

<script>
(() => {
  const TYPE_ORDER = ['memory', 'skill', 'session', 'canvas', 'cron', 'config', 'other'];
  const TYPE_LABEL = {
    memory: 'Memory', skill: 'Skills', session: 'Sessions',
    canvas: 'Canvas', cron: 'Scheduled', config: 'Config', other: 'Other',
  };

  const $ = (id) => document.getElementById(id);
  const sidebar = $('sidebar');
  const viewer = $('viewer');
  const searchInput = $('search');
  const statusDot = $('status-dot');
  const statusText = $('status-text');

  // Token can arrive three ways, in order of precedence:
  //   1. URL fragment #token=... (one-click link from Studio, OpenClaw, etc.)
  //   2. localStorage (a previous paste — survives reload)
  //   3. Auth prompt (first-time setup)
  // After we consume a fragment we strip it from the URL so the token does
  // not sit in the address bar, browser history, or referrer headers.
  const fragMatch = location.hash.match(/[#&]token=([^&]+)/);
  if (fragMatch) {
    localStorage.setItem('vault_auth_token', decodeURIComponent(fragMatch[1]));
    history.replaceState({}, '', location.pathname + location.search);
  }

  let token = localStorage.getItem('vault_auth_token') || '';
  let selectedPath = null;
  let searchTimer = null;
  let allEntries = [];

  // Edit state (V2). writable is probed from /health; the Edit affordance is
  // hidden when false. currentContent/currentHash back the open editor; editing
  // + editMode suspend the live poll so it can't redraw under an open editor.
  let writable = false;
  let currentContent = '';
  let currentHash = null;
  let editing = false;
  let editMode = null; // 'structured' | 'raw'
  let editFields = [];

  // Live updates: poll the tree on an interval so the file list reflects what
  // the agent just touched, without a manual refresh. The server keeps a short
  // index stale window in HTTP mode (VAULT_STALE_MS, default 5s), so polling at
  // this cadence is cheap — most polls hit the cached index. We only redraw when
  // the data actually changed (path/size/mtime signature), so the poll never
  // disturbs hover, scroll, or selection when nothing moved.
  const LIVE_POLL_MS = 5000;
  let livePollTimer = null;
  let lastTreeSig = '';

  // Settings — type filter. Defaults to all enabled. Persists in localStorage
  // so a user's preferred view survives reloads.
  const ENABLED_TYPES_KEY = 'vault_enabled_types';
  const storedTypes = localStorage.getItem(ENABLED_TYPES_KEY);
  let enabledTypes = new Set(storedTypes ? storedTypes.split(',').filter(Boolean) : TYPE_ORDER);

  function saveEnabledTypes() {
    localStorage.setItem(ENABLED_TYPES_KEY, Array.from(enabledTypes).join(','));
  }

  function toggleType(type) {
    if (enabledTypes.has(type)) enabledTypes.delete(type);
    else enabledTypes.add(type);
    saveEnabledTypes();
    renderTree(allEntries);
    renderSettings();
  }

  function resetTypes() {
    enabledTypes = new Set(TYPE_ORDER);
    saveEnabledTypes();
    renderTree(allEntries);
    renderSettings();
  }

  function renderSettings() {
    const panel = $('settings-panel');
    if (!panel) return;
    panel.innerHTML =
      '<div class="settings-section">'
      + '<div class="settings-label">File types shown</div>'
      + TYPE_ORDER.map((t) =>
          '<label class="settings-row">'
          + '<input type="checkbox" data-type="' + t + '"'
          + (enabledTypes.has(t) ? ' checked' : '') + '>'
          + '<span class="swatch ' + t + '"></span>'
          + '<span>' + TYPE_LABEL[t] + '</span>'
          + '</label>'
        ).join('')
      + '</div>'
      + '<div class="settings-actions">'
      + '<button id="settings-reset">Reset</button>'
      + '</div>';
    panel.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.addEventListener('change', () => toggleType(cb.dataset.type));
    });
    panel.querySelector('#settings-reset').addEventListener('click', resetTypes);
  }

  function authHeaders() {
    return token ? { Authorization: 'Bearer ' + token } : {};
  }

  function setStatus(state, text) {
    statusDot.className = 'dot ' + (state || '');
    statusText.textContent = text;
  }

  function formatBytes(n) {
    if (n < 1024) return n + 'B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + 'KB';
    return (n / 1024 / 1024).toFixed(1) + 'MB';
  }

  function flattenTree(node, out) {
    if (node.entry) out.push(node.entry);
    (node.children || []).forEach((c) => flattenTree(c, out));
    return out;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  async function checkConnection() {
    try {
      const res = await fetch('/vault/version');
      if (!res.ok) throw new Error(res.status);
      const v = await res.json();
      setStatus('ok', v.runtime + ' · vault ' + v.vault);
      return true;
    } catch (err) {
      setStatus('err', 'unreachable');
      return false;
    }
  }

  function renderTree(entries) {
    const grouped = {};
    TYPE_ORDER.forEach((t) => grouped[t] = []);
    entries.forEach((e) => {
      const t = grouped[e.type] ? e.type : 'other';
      grouped[t].push(e);
    });

    const html = TYPE_ORDER
      .filter((t) => enabledTypes.has(t) && grouped[t].length)
      .map((t) => {
        const items = grouped[t]
          .sort((a, b) => a.path.localeCompare(b.path))
          .map((e) => {
            const name = e.path.split('/').pop() || e.path;
            const sel = e.path === selectedPath ? ' selected' : '';
            return '<div class="file-item' + sel + '" data-path="' + escapeHtml(e.path) + '">'
              + '<span>' + escapeHtml(name) + '</span>'
              + '<span class="size">' + formatBytes(e.sizeBytes) + '</span>'
              + '</div>';
          }).join('');
        return '<div class="type-group">'
          + '<div class="type-label"><span class="swatch ' + t + '"></span>' + TYPE_LABEL[t]
          + '<span class="badge">' + grouped[t].length + '</span></div>'
          + items + '</div>';
      }).join('');

    sidebar.innerHTML = html || '<div class="empty">No files indexed.</div>';
    sidebar.querySelectorAll('.file-item').forEach((el) => {
      el.addEventListener('click', () => showFile(el.dataset.path));
    });
  }

  function treeSignature(entries) {
    // Cheap change-detector: path + size + mtime per entry. Catches creates,
    // deletes, and edits (mtime moves even when size is unchanged).
    return entries.map((e) => e.path + ':' + e.sizeBytes + ':' + e.modifiedAt).join('|');
  }

  async function loadTree() {
    sidebar.innerHTML = '<div class="loading">Loading…</div>';
    try {
      const res = await fetch('/vault/tree', { headers: authHeaders() });
      if (res.status === 401) { promptAuth('Token rejected.'); return; }
      if (!res.ok) throw new Error('tree ' + res.status);
      const d = await res.json();
      allEntries = flattenTree(d.tree, []);
      lastTreeSig = treeSignature(allEntries);
      renderTree(allEntries);
    } catch (err) {
      sidebar.innerHTML = '<div class="err">Failed to load tree: ' + escapeHtml(err.message) + '</div>';
    }
  }

  // Quiet background poll. Never shows a spinner, never touches the DOM unless
  // the tree actually changed, and yields to an in-progress search so it can't
  // clobber search results. Transient errors are swallowed — the manual Refresh
  // button and the next poll are the recovery path.
  async function pollTree() {
    if (document.hidden) return;
    if (editing) return; // don't redraw under an open editor
    try {
      const res = await fetch('/vault/tree', { headers: authHeaders() });
      if (!res.ok) return;
      const d = await res.json();
      const entries = flattenTree(d.tree, []);
      const sig = treeSignature(entries);
      if (sig === lastTreeSig) return;
      lastTreeSig = sig;
      allEntries = entries;
      // Update data always; only redraw the list when not mid-search, so a
      // cleared search immediately shows fresh data.
      if (!searchInput.value.trim()) renderTree(allEntries);
    } catch (e) { /* transient — ignore */ }
  }

  function startLivePolling() {
    if (livePollTimer) clearInterval(livePollTimer);
    livePollTimer = setInterval(pollTree, LIVE_POLL_MS);
  }

  async function showFile(path) {
    selectedPath = path;
    sidebar.querySelectorAll('.file-item').forEach((el) => {
      el.classList.toggle('selected', el.dataset.path === path);
    });
    viewer.innerHTML = '<div class="breadcrumb">' + escapeHtml(path) + '</div>'
      + '<pre>Loading…</pre>';
    try {
      const url = '/vault/file?path=' + encodeURIComponent(path);
      const res = await fetch(url, { headers: authHeaders() });
      if (res.status === 401) { promptAuth('Token rejected.'); return; }
      if (res.status === 403) {
        viewer.innerHTML = '<div class="breadcrumb">' + escapeHtml(path) + '</div>'
          + '<pre>Access denied (blocked path).</pre>';
        return;
      }
      if (!res.ok) throw new Error('file ' + res.status);
      const data = await res.json();
      editing = false;
      editMode = null;
      currentContent = data.content !== undefined ? data.content : null;
      currentHash = data.hash || null;
      const entry = allEntries.find((e) => e.path === path);
      const badge = entry ? '<span class="badge ' + entry.type + '">' + entry.type + '</span>' : '';
      const canEdit = writable && data.content !== undefined;
      const structured = entry && (entry.type === 'memory' || entry.type === 'skill');
      const actions = canEdit
        ? '<div class="actions">'
          + (structured ? '<button class="edit-btn" id="edit-structured">Edit</button>' : '')
          + '<button class="ghost-btn" id="edit-raw">Edit raw</button>'
          + '</div>'
        : '';
      const body = data.content !== undefined
        ? '<pre>' + escapeHtml(data.content) + '</pre>'
        : '<pre>(binary or non-text content — ' + escapeHtml(data.mimeType || 'unknown') + ')</pre>';
      viewer.innerHTML = '<div class="breadcrumb">' + badge + escapeHtml(path) + '</div>' + actions + body;
      const es = document.getElementById('edit-structured');
      if (es) es.addEventListener('click', () => openEditor('structured'));
      const er = document.getElementById('edit-raw');
      if (er) er.addEventListener('click', () => openEditor('raw'));
    } catch (err) {
      viewer.innerHTML = '<div class="breadcrumb">' + escapeHtml(path) + '</div>'
        + '<pre>Failed: ' + escapeHtml(err.message) + '</pre>';
    }
  }

  // ── Editor (V2) ───────────────────────────────────────────────────────────
  // Top-level scalar frontmatter lines → editable cards. Nested/indented lines
  // are left to the server's frontmatter merge, which preserves them.
  function parseScalars(content) {
    const m = (content || '').match(/^---\\r?\\n([\\s\\S]*?)\\r?\\n---/);
    if (!m) return [];
    const out = [];
    m[1].split('\\n').forEach((line) => {
      if (/^\\s/.test(line)) return;
      const mm = line.match(/^([A-Za-z0-9_-]+):\\s?(.*)$/);
      if (mm) out.push({ key: mm[1], value: mm[2] || '' });
    });
    return out;
  }

  function crumb(path) {
    return '<div class="breadcrumb">' + escapeHtml(path) + '</div>';
  }

  function openEditor(mode) {
    editing = true;
    editMode = mode;
    if (mode === 'structured') { editFields = parseScalars(currentContent); renderStructuredEditor(); }
    else renderRawEditor();
  }

  function editorChrome(inner) {
    return crumb(selectedPath)
      + '<div id="editor-msg"></div>'
      + inner
      + '<div class="actions">'
      + '<button class="edit-btn" id="ed-save">Save</button>'
      + '<button class="ghost-btn" id="ed-cancel">Cancel</button>'
      + '</div>';
  }

  function wireSaveCancel(onSave) {
    document.getElementById('ed-save').addEventListener('click', onSave);
    document.getElementById('ed-cancel').addEventListener('click', () => showFile(selectedPath));
  }

  function cardHtml(f, idx) {
    return '<div class="fm-card">'
      + '<input class="k" data-i="' + idx + '" value="' + escapeHtml(f.key) + '">'
      + '<input class="v" data-key="' + escapeHtml(f.key) + '" data-i="' + idx + '" value="' + escapeHtml(f.value) + '">'
      + '<button class="ghost-btn rm" data-i="' + idx + '">✕</button>'
      + '</div>';
  }

  function renderStructuredEditor() {
    const cards = '<div id="fm-cards">' + editFields.map(cardHtml).join('') + '</div>'
      + '<button class="ghost-btn" id="ed-add">+ Add field</button>'
      + '<div class="editor-hint">Edits frontmatter fields; the body and any nested fields are preserved.</div>';
    viewer.innerHTML = editorChrome(cards);
    bindCardInputs();
    document.getElementById('ed-add').addEventListener('click', () => {
      editFields.push({ key: '', value: '' });
      renderStructuredEditor();
    });
    wireSaveCancel(saveStructured);
  }

  function bindCardInputs() {
    viewer.querySelectorAll('.fm-card input.k').forEach((el) => {
      el.addEventListener('input', () => { editFields[+el.dataset.i].key = el.value; });
    });
    viewer.querySelectorAll('.fm-card input.v').forEach((el) => {
      el.addEventListener('input', () => { editFields[+el.dataset.i].value = el.value; });
    });
    viewer.querySelectorAll('.fm-card .rm').forEach((el) => {
      el.addEventListener('click', () => { editFields.splice(+el.dataset.i, 1); renderStructuredEditor(); });
    });
  }

  function renderRawEditor() {
    viewer.innerHTML = editorChrome('<textarea class="raw-edit" id="raw-edit"></textarea>');
    document.getElementById('raw-edit').value = currentContent || '';
    wireSaveCancel(saveRaw);
  }

  function saveStructured() {
    const fields = {};
    editFields.forEach((f) => { if (f.key.trim()) fields[f.key.trim()] = f.value; });
    const payload = { path: selectedPath, fields };
    if (currentHash) payload.baseHash = currentHash;
    doWrite('POST', '/vault/frontmatter', payload);
  }

  function saveRaw() {
    const content = document.getElementById('raw-edit').value;
    const payload = { path: selectedPath, content };
    if (currentHash) payload.baseHash = currentHash;
    doWrite('PUT', '/vault/file', payload);
  }

  async function doWrite(method, url, payload) {
    const msg = document.getElementById('editor-msg');
    const saveBtn = document.getElementById('ed-save');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving…'; }
    try {
      const res = await fetch(url, {
        method,
        headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders()),
        body: JSON.stringify(payload),
      });
      if (res.status === 401) { promptAuth('Token rejected.'); return; }
      if (res.ok) { editing = false; await showFile(selectedPath); await loadTree(); return; }
      let body = {};
      try { body = await res.json(); } catch (e) {}
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save'; }
      if (res.status === 409) {
        msg.innerHTML = '<div class="editor-conflict">'
          + '<span>This file changed since you opened it. Reload to get the latest, then re-apply your edit.</span>'
          + '<button class="edit-btn" id="ed-reload">Reload</button></div>';
        document.getElementById('ed-reload').addEventListener('click', reloadEditor);
        return;
      }
      if (res.status === 422 && body.issues) {
        msg.innerHTML = '<div class="editor-issues">' + body.issues.map((i) =>
          '<div><strong>' + escapeHtml(i.field) + '</strong>: ' + escapeHtml(i.message) + '</div>').join('') + '</div>';
        body.issues.forEach((i) => {
          const el = viewer.querySelector('input.v[data-key="' + i.field + '"]');
          if (el) el.classList.add('bad');
        });
        return;
      }
      msg.innerHTML = '<div class="editor-issues">' + escapeHtml(body.error || ('error ' + res.status)) + '</div>';
    } catch (e) {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save'; }
      msg.innerHTML = '<div class="editor-issues">' + escapeHtml(e.message) + '</div>';
    }
  }

  // Re-fetch the file (fresh content + hash) then re-open the same editor mode.
  async function reloadEditor() {
    try {
      const res = await fetch('/vault/file?path=' + encodeURIComponent(selectedPath), { headers: authHeaders() });
      if (!res.ok) return;
      const data = await res.json();
      currentContent = data.content !== undefined ? data.content : '';
      currentHash = data.hash || null;
      openEditor(editMode);
    } catch (e) { /* ignore */ }
  }

  async function runSearch(q) {
    if (!q) { renderTree(allEntries); return; }
    sidebar.innerHTML = '<div class="loading">Searching…</div>';
    try {
      const url = '/vault/search?q=' + encodeURIComponent(q);
      const res = await fetch(url, { headers: authHeaders() });
      if (res.status === 401) { promptAuth('Token rejected.'); return; }
      if (!res.ok) throw new Error('search ' + res.status);
      const hits = await res.json();
      if (!hits.length) { sidebar.innerHTML = '<div class="empty">No matches.</div>'; return; }
      sidebar.innerHTML = '<div class="search-hits">' + hits.map((h) =>
        '<div class="search-hit" data-path="' + escapeHtml(h.path) + '">'
        + '<div class="path">' + escapeHtml(h.path) + '</div>'
        + '<div class="excerpt">' + escapeHtml((h.excerpt || '').slice(0, 200)) + '</div>'
        + '</div>'
      ).join('') + '</div>';
      sidebar.querySelectorAll('.search-hit').forEach((el) => {
        el.addEventListener('click', () => showFile(el.dataset.path));
      });
    } catch (err) {
      sidebar.innerHTML = '<div class="err">Search failed: ' + escapeHtml(err.message) + '</div>';
    }
  }

  searchInput.addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    searchTimer = setTimeout(() => runSearch(q), 300);
  });

  $('refresh').addEventListener('click', async () => {
    try {
      await fetch('/vault/refresh', { method: 'POST', headers: authHeaders() });
      await loadTree();
    } catch {}
  });

  $('settings').addEventListener('click', (e) => {
    e.stopPropagation();
    const panel = $('settings-panel');
    if (panel.classList.contains('hidden')) {
      renderSettings();
      panel.classList.remove('hidden');
    } else {
      panel.classList.add('hidden');
    }
  });

  document.addEventListener('click', (e) => {
    const panel = $('settings-panel');
    const btn = $('settings');
    if (panel && !panel.classList.contains('hidden') && !panel.contains(e.target) && e.target !== btn) {
      panel.classList.add('hidden');
    }
  });

  $('logout').addEventListener('click', () => {
    localStorage.removeItem('vault_auth_token');
    token = '';
    promptAuth();
  });

  function promptAuth(errMsg) {
    document.body.innerHTML = ''
      + '<div class="auth-screen">'
      + '<h2>Vault</h2>'
      + '<p>Paste the bearer token configured as <code>VAULT_AUTH_TOKEN</code> on the vault server.</p>'
      + '<input type="password" id="token-input" placeholder="Paste token..." autofocus>'
      + '<button id="token-submit">Continue</button>'
      + '<div class="err">' + (errMsg ? escapeHtml(errMsg) : '') + '</div>'
      + '</div>';
    const submit = () => {
      const v = document.getElementById('token-input').value.trim();
      if (!v) return;
      localStorage.setItem('vault_auth_token', v);
      location.reload();
    };
    document.getElementById('token-submit').addEventListener('click', submit);
    document.getElementById('token-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
  }

  async function checkWritable() {
    try {
      const res = await fetch('/health');
      if (res.ok) { const h = await res.json(); writable = !!h.writable; }
    } catch (e) { /* default read-only */ }
  }

  // Show the agent's self-owned did:key + an audit trust badge. /vault/identity
  // is public; the badge reflects the server's SELF-REPORTED signature state
  // (a browser can't run node:crypto — zero-trust re-verification is a
  // server-side consumer's job via @vesselofone/vault/verify).
  async function loadIdentity() {
    const el = $('identity');
    if (!el) return;
    try {
      const r = await fetch('/vault/identity');
      if (!r.ok) return;
      const id = await r.json();
      const mb = String(id.did).replace(/^did:key:/, '');
      const short = mb.length > 16 ? 'did:key:' + mb.slice(0, 9) + '…' + mb.slice(-4) : id.did;
      let badge = '';
      try {
        const ar = await fetch('/vault/audit?limit=1', { headers: authHeaders() });
        if (ar.ok) {
          const a = await ar.json();
          badge = !a.signed ? ' · audit unsigned'
            : a.signatureValid ? ' · <span class="sig-ok">✓ audit verified</span>'
            : ' · <span class="sig-bad">⚠ signature invalid</span>';
        }
      } catch (e) { /* no token / older server */ }
      el.innerHTML = '🔑 <span title="' + escapeHtml(id.did) + '">' + escapeHtml(short) + '</span>' + badge;
    } catch (e) { /* older server without /vault/identity */ }
  }

  (async () => {
    const ok = await checkConnection();
    if (!ok) return;
    if (!token) { promptAuth(); return; }
    await checkWritable();
    await loadIdentity();
    await loadTree();
    startLivePolling();
  })();
})();
</script>
</body>
</html>`;
