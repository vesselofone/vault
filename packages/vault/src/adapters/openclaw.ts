import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeAdapter, AdapterFile } from '../types.js';

const SKIP_DIRS = new Set(['.memory', 'browser', 'node_modules', '.git', '.vault-state']);
const SKIP_FILES = new Set(['.env', '.env.local', '.env.production']);

export class OpenClawAdapter implements RuntimeAdapter {
  readonly runtimeId = 'openclaw' as const;
  readonly workspaceRoot: string;
  // OpenClaw control dir + session/run history are runtime-owned: vault reads
  // them but must never write them (editing history is not a V2 use case).
  readonly immutablePaths = ['.openclaw', 'tasks/runs'] as const;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = path.resolve(workspaceRoot);
  }

  async listFiles(): Promise<AdapterFile[]> {
    const results: AdapterFile[] = [];
    this.walk(this.workspaceRoot, results);
    return results;
  }

  private walk(dir: string, out: AdapterFile[]): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        this.walk(path.join(dir, entry.name), out);
      } else if (entry.isFile()) {
        if (SKIP_FILES.has(entry.name)) continue;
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
}
