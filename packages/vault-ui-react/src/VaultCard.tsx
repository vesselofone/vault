import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { createVaultClient, VaultHttpError } from './client.js';
import type { FileType, SearchHit, VaultEntry } from './types.js';

export interface VaultCardProps {
  /** Origin the vault server is reachable at, e.g. "http://localhost:18791". */
  endpoint: string;
  /** Bearer token for /vault/* routes. */
  token?: string;
  /** If set, poll the tree at this cadence (ms) for live updates. Off by default. */
  pollMs?: number;
  className?: string;
  style?: CSSProperties;
}

const TYPE_ORDER: FileType[] = ['memory', 'skill', 'cron', 'config', 'canvas', 'session', 'other'];
const TYPE_LABEL: Record<FileType, string> = {
  memory: 'Memory', skill: 'Skills', cron: 'Scheduled', config: 'Config',
  canvas: 'Canvas', session: 'Sessions', other: 'Other',
};

// Neutral palette via CSS custom properties so a host can theme the card
// without forking it. No brand colors hard-coded.
const vars = {
  fg: 'var(--vault-fg, #1c2024)',
  muted: 'var(--vault-muted, #6b7280)',
  bg: 'var(--vault-bg, #ffffff)',
  panel: 'var(--vault-panel, #f6f7f9)',
  border: 'var(--vault-border, #e3e6ea)',
  accent: 'var(--vault-accent, #3b82f6)',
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

export function VaultCard(props: VaultCardProps): ReactElement {
  const { endpoint, token, pollMs, className, style } = props;
  const client = useMemo(() => createVaultClient(endpoint, token), [endpoint, token]);

  const [entries, setEntries] = useState<VaultEntry[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState<string>('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sigRef = useRef('');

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

  // Initial load + reload when endpoint/token change.
  useEffect(() => {
    const ctrl = new AbortController();
    sigRef.current = '';
    void loadTree(ctrl.signal);
    return () => ctrl.abort();
  }, [loadTree]);

  // Optional live polling.
  useEffect(() => {
    if (!pollMs || pollMs <= 0) return;
    const id = setInterval(() => void loadTree(), pollMs);
    return () => clearInterval(id);
  }, [pollMs, loadTree]);

  // Debounced search.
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
      try {
        const data = await client.file(path);
        setContent(data.content ?? `(binary or non-text — ${data.mimeType ?? 'unknown'})`);
      } catch (e) {
        const msg = e instanceof VaultHttpError && e.status === 403
          ? 'Access denied (blocked path).'
          : (e as Error).message;
        setContent(msg);
      }
    },
    [client],
  );

  const grouped = useMemo(() => {
    const g: Record<FileType, VaultEntry[]> = {
      memory: [], skill: [], cron: [], config: [], canvas: [], session: [], other: [],
    };
    for (const e of entries) (g[e.type] ?? g.other).push(e);
    return g;
  }, [entries]);

  return (
    <div className={className} style={{ ...styles.root, ...style }}>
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
            <div style={styles.breadcrumb}>{selected}</div>
            <pre style={styles.pre}>{content}</pre>
          </>
        ) : (
          <div style={styles.placeholder}>Select a file to view it.</div>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  root: {
    display: 'flex', height: '100%', minHeight: 320, color: vars.fg,
    background: vars.bg, font: `14px ${vars.font}`,
    border: `1px solid ${vars.border}`, borderRadius: vars.radius, overflow: 'hidden',
  },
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
  breadcrumb: { fontFamily: vars.mono, fontSize: 12, color: vars.muted, marginBottom: 10, wordBreak: 'break-all' },
  pre: { margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: vars.mono, fontSize: 13, lineHeight: 1.5 },
  placeholder: { color: vars.muted },
  error: { color: '#b91c1c', fontSize: 12, padding: '0 12px 8px' },
};
