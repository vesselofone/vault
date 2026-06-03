import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { createVaultClient, VaultHttpError } from './client.js';
import type { FileType, SearchHit, VaultEntry, IdentityResponse } from './types.js';

export interface VaultCardProps {
  /** Origin the vault server is reachable at, e.g. "http://localhost:18791". */
  endpoint: string;
  /** Bearer token for /vault/* routes. */
  token?: string;
  /** If set, poll the tree at this cadence (ms) for live updates. Off by default. */
  pollMs?: number;
  /** Force-disable editing even when the server reports writable. */
  readOnly?: boolean;
  className?: string;
  style?: CSSProperties;
}

const TYPE_ORDER: FileType[] = ['memory', 'skill', 'cron', 'config', 'canvas', 'session', 'other'];
const TYPE_LABEL: Record<FileType, string> = {
  memory: 'Memory', skill: 'Skills', cron: 'Scheduled', config: 'Config',
  canvas: 'Canvas', session: 'Sessions', other: 'Other',
};
// Types that open a structured (frontmatter-cards) editor by default; others
// open the raw full-content editor.
const STRUCTURED_TYPES = new Set<FileType>(['memory', 'skill']);

const vars = {
  fg: 'var(--vault-fg, #1c2024)',
  muted: 'var(--vault-muted, #6b7280)',
  bg: 'var(--vault-bg, #ffffff)',
  panel: 'var(--vault-panel, #f6f7f9)',
  border: 'var(--vault-border, #e3e6ea)',
  accent: 'var(--vault-accent, #3b82f6)',
  danger: 'var(--vault-danger, #b91c1c)',
  radius: 'var(--vault-radius, 8px)',
  font: 'var(--vault-font, system-ui, -apple-system, Segoe UI, Roboto, sans-serif)',
  mono: 'var(--vault-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
};

function formatBytes(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

function signature(entries: VaultEntry[]): string {
  return entries.map((e) => `${e.path}:${e.sizeBytes}:${e.modifiedAt}`).join('|');
}

interface Field { key: string; value: string }

// Parse TOP-LEVEL scalar frontmatter lines into editable cards. Indented
// (nested) lines and unknown structure are intentionally left untouched — they
// round-trip through the server's frontmatter merge, which preserves them.
function parseScalars(content: string): Field[] {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return [];
  const out: Field[] = [];
  for (const line of m[1]!.split('\n')) {
    if (/^\s/.test(line)) continue; // skip nested lines
    const mm = line.match(/^([A-Za-z0-9_-]+):\s?(.*)$/);
    if (mm) out.push({ key: mm[1]!, value: mm[2] ?? '' });
  }
  return out;
}

function isTextMime(mime: string | undefined): boolean {
  if (!mime) return true;
  return !mime.startsWith('image/') && !mime.startsWith('video/');
}

// did:key:z6Mk…<last4> for the footer; full value goes in a title tooltip.
function shortDid(did: string): string {
  const mb = did.replace(/^did:key:/, '');
  return mb.length > 16 ? `did:key:${mb.slice(0, 9)}…${mb.slice(-4)}` : did;
}

export function VaultCard(props: VaultCardProps): ReactElement {
  const { endpoint, token, pollMs, readOnly, className, style } = props;
  const client = useMemo(() => createVaultClient(endpoint, token), [endpoint, token]);

  const [entries, setEntries] = useState<VaultEntry[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState<string>('');
  const [fileHash, setFileHash] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [writable, setWritable] = useState(false);
  const [identity, setIdentity] = useState<IdentityResponse | null>(null);
  const [trust, setTrust] = useState<{ signed: boolean; signatureValid: boolean } | null>(null);

  // Edit state.
  const [editMode, setEditMode] = useState<null | 'structured' | 'raw'>(null);
  const [draftFields, setDraftFields] = useState<Field[]>([]);
  const [draftRaw, setDraftRaw] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Array<{ field: string; message: string }>>([]);
  const [conflict, setConflict] = useState(false);
  const sigRef = useRef('');

  const selectedEntry = useMemo(
    () => entries.find((e) => e.path === selected) ?? null,
    [entries, selected],
  );
  const editing = editMode !== null;

  const loadTree = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const next = await client.tree(signal);
        const sig = signature(next);
        if (sig !== sigRef.current) {
          sigRef.current = sig;
          setEntries(next);
        }
        setError(null);
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setError((e as Error).message);
      }
    },
    [client],
  );

  useEffect(() => {
    const ctrl = new AbortController();
    sigRef.current = '';
    void loadTree(ctrl.signal);
    return () => ctrl.abort();
  }, [loadTree]);

  // Capability probe — only show Edit when the server is writable (and the host
  // didn't force readOnly).
  useEffect(() => {
    if (readOnly) { setWritable(false); return; }
    const ctrl = new AbortController();
    client.health(ctrl.signal).then((h) => setWritable(!!h.writable)).catch(() => { /* read-only */ });
    return () => ctrl.abort();
  }, [client, readOnly]);

  // Identity + audit-trust probe. /vault/identity is public; /vault/audit needs
  // the token, so the trust badge only appears when the caller can read the
  // trail. The badge reflects the server's SELF-REPORTED signature state — a
  // browser can't run node:crypto, so zero-trust re-verification is a
  // server-side consumer's job (see `@vessel/vault-index/verify`), not this
  // component's.
  useEffect(() => {
    const ctrl = new AbortController();
    client.identity(ctrl.signal).then(setIdentity).catch(() => { /* older server */ });
    client
      .audit({ limit: 1 }, ctrl.signal)
      .then((a) => setTrust({ signed: a.signed, signatureValid: a.signatureValid }))
      .catch(() => { /* no token / older server */ });
    return () => ctrl.abort();
  }, [client]);

  // Live polling. The open editor keeps its own draft state, so a tree refresh
  // never clobbers an in-progress edit — we only re-fetch the file on demand.
  useEffect(() => {
    if (!pollMs || pollMs <= 0) return;
    const id = setInterval(() => void loadTree(), pollMs);
    return () => clearInterval(id);
  }, [pollMs, loadTree]);

  useEffect(() => {
    const q = query.trim();
    if (!q) { setHits(null); return; }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      client.search(q, ctrl.signal).then(setHits).catch((e: Error) => {
        if (e.name !== 'AbortError') setError(e.message);
      });
    }, 300);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [query, client]);

  const openFile = useCallback(
    async (path: string) => {
      setSelected(path);
      setContent('Loading…');
      setEditMode(null);
      setSaveError(null);
      setIssues([]);
      setConflict(false);
      try {
        const data = await client.file(path);
        setContent(data.content ?? `(binary or non-text — ${data.mimeType ?? 'unknown'})`);
        setFileHash(data.hash ?? null);
      } catch (e) {
        const msg = e instanceof VaultHttpError && e.status === 403
          ? 'Access denied (blocked path).'
          : (e as Error).message;
        setContent(msg);
        setFileHash(null);
      }
    },
    [client],
  );

  const startEdit = useCallback(
    (mode: 'structured' | 'raw') => {
      setSaveError(null);
      setIssues([]);
      setConflict(false);
      if (mode === 'structured') setDraftFields(parseScalars(content));
      else setDraftRaw(content);
      setEditMode(mode);
    },
    [content],
  );

  const afterSave = useCallback(
    (path: string) => {
      setEditMode(null);
      void openFile(path); // re-fetch fresh content + hash
    },
    [openFile],
  );

  const handleSaveError = useCallback((e: unknown) => {
    if (e instanceof VaultHttpError) {
      if (e.status === 409) { setConflict(true); return; }
      if (e.status === 422 && e.body?.issues) { setIssues(e.body.issues); return; }
      setSaveError(e.body?.error ? `${e.body.error} (${e.status})` : e.message);
      return;
    }
    setSaveError((e as Error).message);
  }, []);

  const save = useCallback(async () => {
    if (!selected) return;
    setSaving(true);
    setSaveError(null);
    setIssues([]);
    try {
      if (editMode === 'structured') {
        const fields: Record<string, unknown> = {};
        for (const f of draftFields) if (f.key.trim()) fields[f.key.trim()] = f.value;
        await client.putFrontmatter(selected, fields, fileHash ?? undefined);
      } else {
        await client.writeFile(selected, draftRaw, fileHash ?? undefined);
      }
      afterSave(selected);
    } catch (e) {
      handleSaveError(e);
    } finally {
      setSaving(false);
    }
  }, [selected, editMode, draftFields, draftRaw, fileHash, client, afterSave, handleSaveError]);

  const reload = useCallback(async () => {
    if (!selected) return;
    const data = await client.file(selected);
    const fresh = data.content ?? '';
    setContent(fresh);
    setFileHash(data.hash ?? null);
    if (editMode === 'raw') setDraftRaw(fresh);
    else setDraftFields(parseScalars(fresh));
    setConflict(false);
    setSaveError(null);
    setIssues([]);
  }, [selected, client, editMode]);

  const grouped = useMemo(() => {
    const g: Record<FileType, VaultEntry[]> = {
      memory: [], skill: [], cron: [], config: [], canvas: [], session: [], other: [],
    };
    for (const e of entries) (g[e.type] ?? g.other).push(e);
    return g;
  }, [entries]);

  const canEdit =
    writable && !!selected && !!selectedEntry && isTextMime(selectedEntry.mimeType);

  return (
    <div className={className} style={{ ...styles.rootWrap, ...style }}>
      <div style={styles.root}>
      <div style={styles.sidebar}>
        <input
          style={styles.search}
          placeholder="Search…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {error && <div style={styles.error}>{error}</div>}
        <div style={styles.list}>
          {hits !== null ? (
            hits.length === 0 ? (
              <div style={styles.empty}>No matches.</div>
            ) : (
              hits.map((h) => (
                <div key={h.path} style={styles.hit} onClick={() => void openFile(h.path)}>
                  <div style={styles.hitPath}>{h.path}</div>
                  {h.excerpt && <div style={styles.excerpt}>{h.excerpt.slice(0, 160)}</div>}
                </div>
              ))
            )
          ) : entries.length === 0 ? (
            <div style={styles.empty}>No files indexed.</div>
          ) : (
            TYPE_ORDER.filter((t) => grouped[t].length > 0).map((t) => (
              <div key={t} style={styles.group}>
                <div style={styles.groupLabel}>
                  {TYPE_LABEL[t]} <span style={styles.badge}>{grouped[t].length}</span>
                </div>
                {[...grouped[t]].sort((a, b) => a.path.localeCompare(b.path)).map((e) => (
                  <div
                    key={e.path}
                    style={{ ...styles.item, ...(e.path === selected ? styles.itemSelected : null) }}
                    onClick={() => void openFile(e.path)}
                  >
                    <span>{e.path.split('/').pop() || e.path}</span>
                    <span style={styles.size}>{formatBytes(e.sizeBytes)}</span>
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      </div>
      <div style={styles.viewer}>
        {selected ? (
          <>
            <div style={styles.viewerHead}>
              <div style={styles.breadcrumb}>{selected}</div>
              {canEdit && !editing && (
                <div style={styles.actions}>
                  {STRUCTURED_TYPES.has(selectedEntry!.type) && (
                    <button style={styles.btn} onClick={() => startEdit('structured')}>Edit</button>
                  )}
                  <button style={styles.btnGhost} onClick={() => startEdit('raw')}>Edit raw</button>
                </div>
              )}
            </div>

            {editing ? (
              <div style={styles.editor}>
                {conflict && (
                  <div style={styles.conflict}>
                    This file changed since you opened it. Reload to get the latest, then re-apply your edit.
                    <button style={styles.btn} onClick={() => void reload()}>Reload</button>
                  </div>
                )}
                {issues.length > 0 && (
                  <div style={styles.issues}>
                    {issues.map((i, n) => (
                      <div key={n}>
                        <strong>{i.field}</strong>: {i.message}
                      </div>
                    ))}
                  </div>
                )}
                {saveError && <div style={styles.error}>{saveError}</div>}

                {editMode === 'structured' ? (
                  <div>
                    {draftFields.map((f, idx) => {
                      const hasIssue = issues.some((i) => i.field === f.key);
                      return (
                        <div key={idx} style={styles.card}>
                          <input
                            aria-label={`field-key-${idx}`}
                            style={styles.fieldKey}
                            value={f.key}
                            onChange={(e) =>
                              setDraftFields((d) => d.map((x, i) => (i === idx ? { ...x, key: e.target.value } : x)))
                            }
                          />
                          <input
                            aria-label={`field-value-${f.key}`}
                            style={{ ...styles.fieldValue, ...(hasIssue ? styles.fieldError : null) }}
                            value={f.value}
                            onChange={(e) =>
                              setDraftFields((d) => d.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)))
                            }
                          />
                          <button
                            style={styles.btnGhost}
                            aria-label={`remove-${f.key}`}
                            onClick={() => setDraftFields((d) => d.filter((_, i) => i !== idx))}
                          >✕</button>
                        </div>
                      );
                    })}
                    <button
                      style={styles.btnGhost}
                      onClick={() => setDraftFields((d) => [...d, { key: '', value: '' }])}
                    >+ Add field</button>
                    <div style={styles.hint}>
                      Edits the file&apos;s frontmatter fields; the body and any nested fields are preserved.
                    </div>
                  </div>
                ) : (
                  <textarea
                    aria-label="raw-editor"
                    style={styles.textarea}
                    value={draftRaw}
                    onChange={(e) => setDraftRaw(e.target.value)}
                  />
                )}

                <div style={styles.actions}>
                  <button style={styles.btn} disabled={saving} onClick={() => void save()}>
                    {saving ? 'Saving…' : 'Save'}
                  </button>
                  <button style={styles.btnGhost} disabled={saving} onClick={() => setEditMode(null)}>Cancel</button>
                </div>
              </div>
            ) : (
              <pre style={styles.pre}>{content}</pre>
            )}
          </>
        ) : (
          <div style={styles.placeholder}>Select a file to view it.</div>
        )}
      </div>
      </div>
      {identity && (
        <div style={styles.footer}>
          <span title={identity.did} style={styles.didText}>🔑 {shortDid(identity.did)}</span>
          {trust &&
            (trust.signed ? (
              <span style={trust.signatureValid ? styles.badgeOk : styles.badgeBad}>
                {trust.signatureValid ? '✓ audit signed & verified' : '⚠ signature invalid'}
              </span>
            ) : (
              <span style={styles.badgeMuted}>audit: unsigned</span>
            ))}
        </div>
      )}
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  rootWrap: {
    display: 'flex', flexDirection: 'column', height: '100%', minHeight: 320, color: vars.fg,
    background: vars.bg, font: `14px ${vars.font}`,
    border: `1px solid ${vars.border}`, borderRadius: vars.radius, overflow: 'hidden',
  },
  root: { display: 'flex', flex: 1, minHeight: 0, overflow: 'hidden' },
  footer: {
    display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px',
    borderTop: `1px solid ${vars.border}`, background: vars.panel, fontSize: 11, color: vars.muted,
  },
  didText: { fontFamily: vars.mono, cursor: 'default' },
  badgeOk: { color: '#15803d', fontWeight: 600 },
  badgeBad: { color: vars.danger, fontWeight: 600 },
  badgeMuted: { color: vars.muted },
  sidebar: { width: 280, flex: '0 0 280px', borderRight: `1px solid ${vars.border}`, display: 'flex', flexDirection: 'column', background: vars.panel },
  search: { margin: 10, padding: '7px 10px', border: `1px solid ${vars.border}`, borderRadius: 6, font: 'inherit', background: vars.bg, color: vars.fg },
  list: { overflowY: 'auto', padding: '0 6px 8px' },
  group: { marginBottom: 8 },
  groupLabel: { fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.4, color: vars.muted, padding: '6px 6px 4px' },
  badge: { color: vars.muted, fontWeight: 400 },
  item: { display: 'flex', justifyContent: 'space-between', gap: 8, padding: '5px 8px', borderRadius: 6, cursor: 'pointer' },
  itemSelected: { background: vars.accent, color: '#fff' },
  size: { color: vars.muted, fontSize: 12 },
  hit: { padding: '6px 8px', borderRadius: 6, cursor: 'pointer' },
  hitPath: { fontWeight: 600 },
  excerpt: { color: vars.muted, fontSize: 12 },
  empty: { color: vars.muted, padding: 12 },
  viewer: { flex: 1, overflow: 'auto', padding: 14 },
  viewerHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 },
  breadcrumb: { fontFamily: vars.mono, fontSize: 12, color: vars.muted, wordBreak: 'break-all' },
  actions: { display: 'flex', gap: 8, marginTop: 10 },
  btn: { padding: '6px 12px', border: 'none', borderRadius: 6, background: vars.accent, color: '#fff', cursor: 'pointer', font: 'inherit' },
  btnGhost: { padding: '6px 10px', border: `1px solid ${vars.border}`, borderRadius: 6, background: vars.bg, color: vars.fg, cursor: 'pointer', font: 'inherit' },
  pre: { margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: vars.mono, fontSize: 13, lineHeight: 1.5 },
  placeholder: { color: vars.muted },
  error: { color: vars.danger, fontSize: 12, padding: '0 0 8px' },
  editor: { display: 'flex', flexDirection: 'column' },
  card: { display: 'flex', gap: 8, marginBottom: 6, alignItems: 'center' },
  fieldKey: { width: 140, padding: '6px 8px', border: `1px solid ${vars.border}`, borderRadius: 6, font: vars.mono, color: vars.muted, background: vars.panel },
  fieldValue: { flex: 1, padding: '6px 8px', border: `1px solid ${vars.border}`, borderRadius: 6, font: 'inherit', background: vars.bg, color: vars.fg },
  fieldError: { border: `1px solid ${vars.danger}` },
  textarea: { width: '100%', minHeight: 280, padding: 10, border: `1px solid ${vars.border}`, borderRadius: 6, fontFamily: vars.mono, fontSize: 13, lineHeight: 1.5, boxSizing: 'border-box' },
  hint: { color: vars.muted, fontSize: 12, marginTop: 6 },
  conflict: { background: '#fff7ed', border: '1px solid #fed7aa', color: '#9a3412', padding: 10, borderRadius: 6, marginBottom: 10, display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between' },
  issues: { background: '#fef2f2', border: `1px solid #fecaca`, color: vars.danger, padding: 10, borderRadius: 6, marginBottom: 10, fontSize: 13 },
};
