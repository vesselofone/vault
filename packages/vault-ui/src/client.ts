import type {
  VaultEntry,
  VaultTreeNode,
  SearchHit,
  VaultFileResponse,
  HealthResponse,
  WriteResponse,
  WriteErrorBody,
  IdentityResponse,
  AuditResponse,
} from './types.js';

export class VaultHttpError extends Error {
  readonly status: number;
  // Parsed JSON error body when present — carries `code` (WriteErrorCode) and,
  // for a 422, `issues` pointing at the offending field(s).
  readonly body: WriteErrorBody | undefined;
  constructor(status: number, path: string, body?: WriteErrorBody) {
    super(`vault ${path} → ${status}`);
    this.name = 'VaultHttpError';
    this.status = status;
    this.body = body;
  }
}

export interface VaultClient {
  tree(signal?: AbortSignal): Promise<VaultEntry[]>;
  file(path: string, signal?: AbortSignal): Promise<VaultFileResponse>;
  search(query: string, signal?: AbortSignal): Promise<SearchHit[]>;
  health(signal?: AbortSignal): Promise<HealthResponse>;
  /** GET /vault/identity — the agent's self-owned did:key (public, no token). */
  identity(signal?: AbortSignal): Promise<IdentityResponse>;
  /** GET /vault/audit — the signed, tamper-evident write trail. */
  audit(opts?: { limit?: number }, signal?: AbortSignal): Promise<AuditResponse>;
  /** PUT full content. Throws VaultHttpError (with body) on 4xx/5xx. */
  writeFile(path: string, content: string, baseHash?: string, reason?: string): Promise<WriteResponse>;
  /** POST frontmatter field merge (server-side, preserves body/nested/unknown). */
  putFrontmatter(path: string, fields: Record<string, unknown>, baseHash?: string): Promise<WriteResponse>;
}

function flatten(node: VaultTreeNode, out: VaultEntry[]): VaultEntry[] {
  if (node.entry) out.push(node.entry);
  for (const child of node.children ?? []) flatten(child, out);
  return out;
}

/**
 * A thin typed client for the vault HTTP REST API. `endpoint` is the origin the
 * server is reachable at (e.g. "http://localhost:18791" or a reverse-proxied
 * host); `token` is the bearer token for `/vault/*` routes.
 */
export function createVaultClient(endpoint: string, token?: string): VaultClient {
  const base = endpoint.replace(/\/+$/, '');
  const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

  async function get(path: string, signal?: AbortSignal): Promise<Response> {
    const init: RequestInit = signal ? { headers: authHeaders, signal } : { headers: authHeaders };
    const res = await fetch(base + path, init);
    if (!res.ok) throw new VaultHttpError(res.status, path);
    return res;
  }

  // Parse the JSON error body (best-effort) so callers can read code/issues.
  async function errorBody(res: Response): Promise<WriteErrorBody | undefined> {
    try {
      return (await res.json()) as WriteErrorBody;
    } catch {
      return undefined;
    }
  }

  async function send(method: 'PUT' | 'POST', path: string, payload: unknown): Promise<WriteResponse> {
    const res = await fetch(base + path, {
      method,
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new VaultHttpError(res.status, path, await errorBody(res));
    return (await res.json()) as WriteResponse;
  }

  return {
    async tree(signal) {
      const res = await get('/vault/tree', signal);
      const data = (await res.json()) as { tree: VaultTreeNode };
      return flatten(data.tree, []);
    },
    async file(path, signal) {
      const res = await get(`/vault/file?path=${encodeURIComponent(path)}`, signal);
      return (await res.json()) as VaultFileResponse;
    },
    async search(query, signal) {
      const res = await get(`/vault/search?q=${encodeURIComponent(query)}`, signal);
      return (await res.json()) as SearchHit[];
    },
    async health(signal) {
      // /health is public (no auth needed) but sending the header is harmless.
      const res = await get('/health', signal);
      return (await res.json()) as HealthResponse;
    },
    async identity(signal) {
      // /vault/identity is public (the did is public); token is harmless.
      const res = await get('/vault/identity', signal);
      return (await res.json()) as IdentityResponse;
    },
    async audit(opts, signal) {
      const q = opts?.limit !== undefined ? `?limit=${opts.limit}` : '';
      const res = await get('/vault/audit' + q, signal);
      return (await res.json()) as AuditResponse;
    },
    writeFile(path, content, baseHash, reason) {
      return send('PUT', '/vault/file', {
        path,
        content,
        ...(baseHash !== undefined ? { baseHash } : {}),
        ...(reason !== undefined ? { reason } : {}),
      });
    },
    putFrontmatter(path, fields, baseHash) {
      return send('POST', '/vault/frontmatter', {
        path,
        fields,
        ...(baseHash !== undefined ? { baseHash } : {}),
      });
    },
  };
}
