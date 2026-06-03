import { z } from 'zod';
import { FILE_TYPES, RUNTIME_IDS, type FileType } from './types.js';

// Per-type frontmatter contracts, derived from docs/agent-format.md
// "Per-type contracts". Only memory/skill/cron carry enforced requirements;
// canvas/config/session/other are lenient (no frontmatter requirement), so a
// write of those types is never blocked on frontmatter.
//
// Unknown top-level fields are NOT errors (agent-format rule 5): a default zod
// object ignores extra keys, so passthrough isn't needed for validation. We
// never use the parsed output — only its issues — so stripping is irrelevant.

export interface FieldIssue {
  field: string;
  message: string;
}

// `type` is inferred from path by the classifier (agent-format rule 1), so it
// need NOT appear in frontmatter — restating it would be redundant. When it IS
// present it must be a valid type; the classifier-mismatch check lives in
// validate.ts. `description` is required on write: it powers the looking-glass
// cards and search, and an explicit description beats the read-time auto-derive.
const typeField = z.enum(FILE_TYPES).optional();
const description = z.string({ message: 'description is required' }).min(1, 'description is required');

const memorySchema = z.object({
  type: typeField,
  description,
});

const cronSchema = z.object({
  type: typeField,
  description,
  schedule: z.string({ message: 'schedule is required' }).min(1, 'schedule (cron expression) is required'),
});

// Skill: flat fields via zod; the nested metadata.<runtime>.requires/install
// contract via superRefine so issues point at the exact nested path
// (e.g. metadata.openclaw.install) per the plan.
const skillSchema = z
  .object({
    type: typeField,
    description,
    name: z.string({ message: 'name is required' }).min(1, 'name is required'),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((val, ctx) => {
    const meta = val.metadata;
    const runtimeKeys = meta ? RUNTIME_IDS.filter(rt => rt in meta) : [];
    if (!meta || runtimeKeys.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['metadata'],
        message:
          'skill must declare metadata.<runtime>.requires (object) and metadata.<runtime>.install (array) for at least one runtime (openclaw|hermes)',
      });
      return;
    }
    for (const rt of runtimeKeys) {
      const block = meta[rt];
      if (typeof block !== 'object' || block === null || Array.isArray(block)) {
        ctx.addIssue({ code: 'custom', path: ['metadata', rt], message: `metadata.${rt} must be an object` });
        continue;
      }
      const b = block as Record<string, unknown>;
      if (typeof b['requires'] !== 'object' || b['requires'] === null || Array.isArray(b['requires'])) {
        ctx.addIssue({ code: 'custom', path: ['metadata', rt, 'requires'], message: `metadata.${rt}.requires must be an object` });
      }
      if (!Array.isArray(b['install'])) {
        ctx.addIssue({ code: 'custom', path: ['metadata', rt, 'install'], message: `metadata.${rt}.install must be an array` });
      }
    }
  });

// Types that carry an enforced contract. Others validate trivially.
const SCHEMAS: Partial<Record<FileType, z.ZodType>> = {
  memory: memorySchema,
  skill: skillSchema,
  cron: cronSchema,
};

export function hasContract(type: FileType): boolean {
  return type in SCHEMAS;
}

/**
 * Validate a frontmatter object against its type's contract. Returns the FIRST
 * offending field path (walking zod's first issue) so callers can point a user
 * at exactly what's wrong. Types without a contract always pass.
 */
export function validateFrontmatter(
  type: FileType,
  fm: Record<string, unknown>,
): { ok: true } | { ok: false; field: string; message: string } {
  const schema = SCHEMAS[type];
  if (!schema) return { ok: true };
  const result = schema.safeParse(fm);
  if (result.success) return { ok: true };
  const issue = result.error.issues[0]!;
  const field = issue.path.length ? issue.path.join('.') : '(root)';
  return { ok: false, field, message: issue.message };
}
