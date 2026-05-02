// Ported from vessel-docs/scripts/vault-index.js — no external YAML dep needed for this subset.

export function parseFrontmatter(content: string): Record<string, unknown> {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const fm: Record<string, unknown> = {};
  for (const line of match[1]!.split('\n')) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    let raw: unknown = line.slice(colon + 1).trim();
    if (typeof raw === 'string' && raw.startsWith('[') && raw.endsWith(']')) {
      raw = raw
        .slice(1, -1)
        .split(',')
        .map(v => v.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    }
    fm[key] = raw;
  }
  return fm;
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

export function mergeFrontmatter(content: string, additions: Record<string, unknown>): string {
  const hasBlock = /^---\r?\n[\s\S]*?\r?\n---/.test(content);
  if (!hasBlock) {
    const block = serializeFrontmatter(additions);
    return `${block}\n${content}`;
  }
  const existing = parseFrontmatter(content);
  const merged = { ...existing, ...additions };
  const block = serializeFrontmatter(merged);
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---/, block);
}

function serializeFrontmatter(fm: Record<string, unknown>): string {
  const lines = ['---'];
  for (const [k, v] of Object.entries(fm)) {
    if (Array.isArray(v)) {
      lines.push(`${k}: [${v.map(i => `"${i}"`).join(', ')}]`);
    } else {
      lines.push(`${k}: ${String(v)}`);
    }
  }
  lines.push('---');
  return lines.join('\n');
}
