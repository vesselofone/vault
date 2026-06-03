import yaml from 'js-yaml';

// YAML-backed frontmatter parse/serialize/merge. Backed by js-yaml so nested
// structures (e.g. metadata.<runtime>.install arrays) parse correctly and
// unknown fields round-trip — the line-based parser this replaced could neither
// read nested maps nor preserve them on merge (agent-format rule 5). Exported
// signatures are unchanged so downstream callers don't move.
//
// We use JSON_SCHEMA (not the default) on both load and dump: it covers
// null/bool/int/float/string + maps + sequences — everything frontmatter needs
// — while refusing YAML's implicit timestamp type, so an ISO date stays a
// string instead of silently becoming a Date.

const FENCE = /^---\r?\n([\s\S]*?)\r?\n---/;

export function parseFrontmatter(content: string): Record<string, unknown> {
  const match = content.match(FENCE);
  if (!match) return {};
  let data: unknown;
  try {
    data = yaml.load(match[1]!, { schema: yaml.JSON_SCHEMA });
  } catch {
    return {};
  }
  // Only a YAML mapping counts as frontmatter; scalars/sequences are ignored.
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return {};
  return data as Record<string, unknown>;
}

export function extractDescription(content: string): string {
  const body = content.replace(/^---[\s\S]*?---\r?\n/, '');
  for (const line of body.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#') || /^(last.updated|status|date):/i.test(t)) continue;
    const clean = t
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/^>\s*/, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[_`]/g, '')
      .trim();
    if (clean.length > 8) return clean.slice(0, 130);
  }
  return '';
}

// Merge additions into the frontmatter block and return the full file.
//
// Byte-identity caveat: the frontmatter block is re-serialized as canonical YAML,
// so untouched fields may come back re-quoted/re-spaced. The BODY is preserved
// verbatim. This only affects deliberate edits (add_frontmatter / structured
// editors) — export/import copies files byte-for-byte and never routes through
// here, so the agent-format round-trip guarantee is unaffected.
export function mergeFrontmatter(content: string, additions: Record<string, unknown>): string {
  const hasBlock = FENCE.test(content);
  if (!hasBlock) {
    const block = serializeFrontmatter(additions);
    return `${block}\n${content}`;
  }
  const existing = parseFrontmatter(content);
  const merged = { ...existing, ...additions };
  const block = serializeFrontmatter(merged);
  // Function replacer so YAML content containing `$&`/`$1` is inserted literally.
  return content.replace(FENCE, () => block);
}

function serializeFrontmatter(fm: Record<string, unknown>): string {
  const body = yaml
    .dump(fm, { schema: yaml.JSON_SCHEMA, lineWidth: -1, noRefs: true, sortKeys: false })
    .replace(/\n$/, '');
  return `---\n${body}\n---`;
}
