import { createRequire } from 'node:module';
import type Database from 'better-sqlite3';
import type { VaultEntry } from './types.js';

// better-sqlite3 is an optionalDependency and is loaded lazily (only when an FTS
// index is actually constructed). This keeps the package importable — including
// the pure-crypto `@vesselofone/vault/verify` entry — in environments where the
// native module isn't built (e.g. a crypto-only consumer with no compiler).
const require = createRequire(import.meta.url);

export interface SearchResult {
  path: string;
  score: number;
  excerpt: string;
}

const EXCERPT_LEN = 200;

export class VaultFts {
  private db: InstanceType<typeof Database>;

  constructor(dbPath: string = ':memory:') {
    const DatabaseCtor = require('better-sqlite3') as typeof Database;
    this.db = new DatabaseCtor(dbPath);
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS vault_fts USING fts5(
        path UNINDEXED,
        content,
        tokenize='porter unicode61'
      );
    `);
  }

  rebuild(entries: VaultEntry[], readContent: (path: string) => string | null): void {
    this.db.exec('DELETE FROM vault_fts');
    const insert = this.db.prepare('INSERT INTO vault_fts(path, content) VALUES (?, ?)');
    const tx = this.db.transaction(() => {
      for (const entry of entries) {
        if (!isText(entry.mimeType)) continue;
        const text = readContent(entry.path);
        if (text) insert.run(entry.path, text);
      }
    });
    tx();
  }

  search(query: string, limit = 20): SearchResult[] {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const stmt = this.db.prepare(
      `SELECT path, rank, snippet(vault_fts, 1, '[', ']', '...', 20) AS excerpt
       FROM vault_fts
       WHERE vault_fts MATCH ?
       ORDER BY rank
       LIMIT ?`
    );

    let rows: { path: string; rank: number; excerpt: string }[];
    try {
      rows = stmt.all(trimmed, limit) as { path: string; rank: number; excerpt: string }[];
    } catch (err) {
      // Raw user input like `code-review`, `must-not-leak`, or `did:key` is not
      // valid FTS5 MATCH syntax. Fall back to quoted literal tokens instead of
      // failing the request with a 500 error.
      const msg = err instanceof Error ? err.message : '';
      if (!/fts5:|no such column|unterminated string/i.test(msg)) throw err;
      const safe = toQuotedFtsQuery(trimmed);
      if (!safe) return [];
      rows = stmt.all(safe, limit) as { path: string; rank: number; excerpt: string }[];
    }

    return rows.map(r => ({
      path: r.path,
      score: -r.rank,
      excerpt: r.excerpt.slice(0, EXCERPT_LEN),
    }));
  }

  close(): void {
    this.db.close();
  }
}

function toQuotedFtsQuery(raw: string): string {
  return raw
    .split(/\s+/)
    .filter(Boolean)
    .map(token => `"${token.replace(/"/g, '""')}"`)
    .join(' ');
}

function isText(mimeType: string): boolean {
  return (
    mimeType.startsWith('text/') ||
    mimeType === 'application/json' ||
    mimeType === 'application/yaml'
  );
}
