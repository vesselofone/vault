import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeAdapter, AdapterFile } from '../types.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'tmp', '.vault-state']);
const SKIP_FILES = new Set(['.env', '.env.local']);

export class HermesAdapter implements RuntimeAdapter {
  readonly runtimeId = 'hermes' as const;
  readonly workspaceRoot: string;
  // Hermes control dir is runtime-owned. The synthetic db/memories.jsonl is
  // additionally guarded in the writer (its absPath is __sqlite__:, never a
  // real file), so the SQLite store can't be written through the file API.
  readonly immutablePaths = ['.hermes', 'db/memories.jsonl'] as const;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = path.resolve(workspaceRoot);
  }

  async listFiles(): Promise<AdapterFile[]> {
    const results: AdapterFile[] = [];
    this.walkFiles(this.workspaceRoot, results);
    await this.ingestSqliteMemories(results);
    return results;
  }

  private walkFiles(dir: string, out: AdapterFile[]): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        this.walkFiles(path.join(dir, entry.name), out);
      } else if (entry.isFile()) {
        if (SKIP_FILES.has(entry.name)) continue;
        if (entry.name.endsWith('.db') || entry.name.endsWith('.sqlite')) continue;
        const abs = path.join(dir, entry.name);
        let stat: fs.Stats;
        try {
          stat = fs.statSync(abs);
        } catch {
          continue;
        }
        out.push({
          relPath: path.relative(this.workspaceRoot, abs),
          absPath: abs,
          sizeBytes: stat.size,
          modifiedAt: stat.mtime,
        });
      }
    }
  }

  // Expose Hermes SQLite memory rows as synthetic JSONL file entries.
  private async ingestSqliteMemories(out: AdapterFile[]): Promise<void> {
    const dbPath = path.join(this.workspaceRoot, 'memories.db');
    if (!fs.existsSync(dbPath)) return;
    try {
      const { default: Database } = await import('better-sqlite3');
      const db = new Database(dbPath, { readonly: true });
      const rows = db.prepare('SELECT * FROM memories ORDER BY created_at').all() as Record<string, unknown>[];
      db.close();
      if (rows.length === 0) return;
      const content = rows.map(r => JSON.stringify(r)).join('\n');
      const syntheticPath = path.join(this.workspaceRoot, 'db', 'memories.jsonl');
      out.push({
        relPath: path.relative(this.workspaceRoot, syntheticPath),
        absPath: '__sqlite__:' + dbPath,
        sizeBytes: Buffer.byteLength(content),
        modifiedAt: fs.statSync(dbPath).mtime,
      });
    } catch {
      // SQLite table schema may vary; skip silently
    }
  }
}
