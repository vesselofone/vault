import type {
  VaultEntry,
  VaultTreeNode,
  SearchHit,
  VaultFileResponse,
} from './types.js';

export class VaultHttpError extends Error {
  readonly status: number;
  constructor(status: number, path: string) {
    super(`vault ${path} → ${status}`);
    this.name = 'VaultHttpError';
    this.status = status;
  }
}

export interface VaultClient {
  tree(signal?: AbortSignal): Promise<VaultEntry[]>;
  file(path: string, signal?: AbortSignal): Promise<VaultFileResponse>;
  search(query: string, signal?: AbortSignal): Promise<SearchHit[]>;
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
  const headers: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : {};

  async function get(path: string, signal?: AbortSignal): Promise<Response> {
    const init: RequestInit = signal ? { headers, signal } : { headers };
    const res = await fetch(base + path, init);
    if (!res.ok) throw new VaultHttpError(res.status, path);
    return res;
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
  };
}
