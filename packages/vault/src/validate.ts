import { inferType } from './index.js';
import { parseFrontmatter } from './frontmatter.js';
import { validateFrontmatter, hasContract, type FieldIssue } from './schemas.js';
import type { FileType } from './types.js';

export interface ValidationReport {
  valid: boolean;
  type: FileType;
  issues: FieldIssue[];
}

/**
 * Validate a vault file's frontmatter against its inferred type's contract.
 *
 * Only the identity types with a contract (memory/skill/cron) are checked;
 * config/other/session round-trip bytes and always validate. Two things are
 * flagged: a `type` frontmatter field that disagrees with the classifier
 * (agent-format rule 1 — a warning in V1, a structured error on write in V2),
 * and any missing/ill-typed required field (first offending path).
 */
export function validateVaultFile(relPath: string, content: string): ValidationReport {
  const type = inferType(relPath);
  if (!hasContract(type)) return { valid: true, type, issues: [] };

  const fm = parseFrontmatter(content);
  const issues: FieldIssue[] = [];

  if (typeof fm['type'] === 'string' && fm['type'] !== type) {
    issues.push({
      field: 'type',
      message: `frontmatter declares type "${fm['type']}" but the path classifies as "${type}"; the classifier wins (agent-format rule 1)`,
    });
  }

  const result = validateFrontmatter(type, fm);
  if (!result.ok) issues.push({ field: result.field, message: result.message });

  return { valid: issues.length === 0, type, issues };
}
