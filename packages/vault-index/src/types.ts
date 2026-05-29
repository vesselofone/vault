import { z } from 'zod';

export const RUNTIME_IDS = ['openclaw', 'hermes'] as const;
export type RuntimeId = (typeof RUNTIME_IDS)[number];

export const FILE_TYPES = ['memory', 'skill', 'session', 'canvas', 'cron', 'config', 'other'] as const;
export type FileType = (typeof FILE_TYPES)[number];

export const vaultEntrySchema = z.object({
  path: z.string(),
  type: z.enum(FILE_TYPES),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  modifiedAt: z.string().datetime({ offset: true }),
  frontmatter: z.record(z.string(), z.unknown()).optional(),
  description: z.string().optional(),
});

export type VaultEntry = z.infer<typeof vaultEntrySchema>;

export const vaultIndexSchema = z.object({
  agentId: z.string(),
  runtime: z.enum(RUNTIME_IDS),
  workspaceRoot: z.string(),
  indexedAt: z.string().datetime({ offset: true }),
  entries: z.array(vaultEntrySchema),
});

export type VaultIndex = z.infer<typeof vaultIndexSchema>;

export interface RuntimeAdapter {
  readonly runtimeId: RuntimeId;
  readonly workspaceRoot: string;
  // Workspace-relative path prefixes the adapter declares immutable — runtime
  // control/state dirs that vault must never write to (e.g. OpenClaw's session
  // run dirs, Hermes' .hermes). This is how "anywhere the adapter declares
  // immutable" is realized without per-runtime core changes: a per-adapter
  // constant layered into the write blocklist (see paths.ts isWriteBlocked).
  readonly immutablePaths?: readonly string[];
  listFiles(): Promise<AdapterFile[]>;
}

export interface AdapterFile {
  relPath: string;
  absPath: string;
  sizeBytes: number;
  modifiedAt: Date;
}
