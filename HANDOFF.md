# vessel-vault — Session Handoff

**Date:** 2026-05-03  
**Picking up in:** `/Users/mehulbhardwaj/repos/vessel` (switch from vessel-docs)  
**Why switching:** vessel repo settings.json has `Bash(gcloud:*)` allow — needed for fleet SSH/deploy.

---

## What was built

New repo at `/Users/mehulbhardwaj/repos/vessel-vault` — P1 complete, committed, 20/20 tests passing.

### Architecture decision

vault-vault is a **platform primitive, not an optional preset**. Unlike avatar (which is opt-in), vault-mcp ships baked into every vessel's Docker image and auto-starts as a sidecar alongside the agent.

- **MCP server is the primary interface.** Studio cards, the agent itself, and Claude Desktop all call vault tools over MCP. One server per VM, started by docker-compose.
- **CLI is a thin wrapper** over the same indexer — `vault tree`, `vault search`, `vault read` for SSH/terminal use.
- **No approved/distilled boundary** (unlike avatar). Owner gets full read access to the entire workspace.

### Repo structure

```
# NOTE (v0.3.1): the original vault-index + vault-mcp packages were consolidated
# into one published package, packages/vault (@vesselofone/vault). The tree below
# is the historical P1 layout; see docs/architecture.md for the current structure.
/Users/mehulbhardwaj/repos/vessel-vault/
  packages/
    vault/                @vesselofone/vault — scanner+adapters+FTS5+frontmatter, MCP+HTTP server, CLI, embedded UI, ./verify
    vault-ui/             @vesselofone/vault-ui — React component (private/unpublished)
  docker/
    Dockerfile            Node 22 slim image, runs vault serve
    docker-compose-fragment.yaml  sidecar definition — merge into vessel docker-compose.yml
  scripts/
    verify-p1.mjs         end-to-end MCP verification script (20/20 passing)
```

### vault-index package

- `VaultIndexer` class — wraps adapter + FTS5 index, 5-min stale window auto-refresh
- `OpenClawAdapter` — walks `~/.openclaw/workspace/{id}/`, skips `.env`, `credentials/`, `.memory/`, `browser/`
- `HermesAdapter` — same + reads Hermes SQLite `memories` table as synthetic `db/memories.jsonl` entries
- `VaultFts` — SQLite FTS5 with Porter stemmer + unicode61, BM25 search, excerpt snippets
- `parseFrontmatter` / `extractDescription` / `mergeFrontmatter` — ported from vessel-docs/scripts/vault-index.js

Key types:
```typescript
interface VaultEntry {
  path: string;
  type: 'memory' | 'skill' | 'session' | 'canvas' | 'cron' | 'config' | 'other';
  mimeType: string;
  sizeBytes: number;
  modifiedAt: string;  // ISO8601
  frontmatter?: Record<string, unknown>;
  description?: string;
}
```

SOUL.md → type `memory`. `.openclaw/` → type `config`. `skills/` → type `skill`. etc.

### vault-mcp package

MCP server using `@modelcontextprotocol/sdk` v1.29.0 (newline-delimited JSON transport — NOT Content-Length/LSP framing).

**5 tools (all P1):**
- `get_vault_tree(depth?)` — hierarchical file tree
- `browse_vault(path)` — directory listing
- `read_vault_file(path)` — text content or base64 image; `.env`/`credentials/` blocked
- `search_vault(query, types?, limit?)` — BM25 FTS5 search with excerpts
- `refresh_index()` — force re-scan

**CLI entry:**
```bash
vault serve --workspace ~/.openclaw/workspace --agent-id myagent  # starts MCP on stdio
vault tree  --workspace ~/.openclaw/workspace
vault search --workspace ~/.openclaw/workspace "client onboarding"
vault read  --workspace ~/.openclaw/workspace SOUL.md
```

**Security:** every `read_vault_file` / `browse_vault` call checks path against blocklist (`{'.env', '.env.local', '.env.production', 'credentials'}`). Returns `isError: true` on blocked paths.

### Verification

`node scripts/verify-p1.mjs` — drives the full MCP JSON-RPC handshake as a child process, asserts all 20 conditions. Run against live OpenClaw workspace at `~/.openclaw/workspace` (has SOUL.md, AGENTS.md, IDENTITY.md, TOOLS.md, USER.md, BOOTSTRAP.md, HEARTBEAT.md + `.openclaw/workspace-state.json`).

All 20/20 pass locally. Not yet run on a GCP vessel.

### Docker sidecar

`docker/docker-compose-fragment.yaml`:
```yaml
services:
  vault-mcp:
    image: ghcr.io/vessel-vault/vault-mcp:${VAULT_VERSION:-latest}
    restart: unless-stopped
    ports:
      - "127.0.0.1:18791:18791"
    volumes:
      - ${OPENCLAW_WORKSPACE_DIR:-/home/node/.openclaw/workspace}:/workspace:ro
    environment:
      VAULT_WORKSPACE: /workspace
      VAULT_RUNTIME: openclaw
      VAULT_AGENT_ID: ${VESSEL_AGENT_ID:-agent}
    mem_limit: 256m
    depends_on:
      - openclaw
```

Port 18791 — next after RPC bridge's 18790.

---

## Product decisions made after P1 (important — shapes all future work)

### vesselofone.com/vault is a universal agent console

Not just a Studio tab for Vessel customers. Any user with a vesselofone.com login can connect any OpenClaw instance — managed or self-hosted — and all their agents show up in one unified console at `/vault`.

**The relay mechanism:**
```bash
vault serve --relay
# → "Connect at vesselofone.com/vault/connect with code: vault-abc123"
```
User pastes code while logged in → relay handshake → agent appears in their console. Next run: `vault serve --relay --vault-id {uuid}` to reconnect the same named slot. The relay is the traffic and account acquisition surface for self-hosters.

**URL structure:**
```
/vault                        org overview — all agents (managed + relay-connected)
/vault/{vesselId}             single managed vessel's vault
/vault/remote/{uuid}          self-hosted relay vault
/vault/connect                short-lived code exchange page
/vault/{vesselId}/search      search within one agent
```

### vaultId construct

- For **Vessel customers**: `vaultId === vesselId`. No new construct, auto-appears from `VesselInstance` table.
- For **self-hosters via relay**: UUID generated on first relay connection. Stored in `~/.vault-id` locally + `connected_vaults` table in Supabase.
- No separate `vault` table needed for managed vessels — `VesselInstance.memorySummary` already carries the aggregate stats.

**New DB table needed:** `connected_vaults` (id UUID, userId, displayName, type: 'relay', lastConnectedAt, memorySummary JSON cached from last connection).

### File upload into vault

Vault is read-write, not read-only inspection. Users drag files/folders into their agent's vault and the agent can immediately search across them via `search_vault`. Mechanism: new MCP tool `write_vault_file(path, content)` — drops files into `docs/` or `bank/` subdirectory, triggers re-index. PDFs, markdown, text, JSON all supported.

### UI paradigm

**NOT** raw Google Drive or Obsidian. Closest reference: **Linear sidebar + Notion content area**.

Left sidebar: folder tree grouped by **type**, not raw filesystem:
- Memory (SOUL.md, memory.md, bank/)
- Documents (uploaded files)
- Sessions (conversation logs)
- Skills
- Cron

Center pane adapts to content:
- Markdown → rendered prose, not raw. Edit on click.
- JSON → auto-rendered as table. Collapsible if nested.
- Session logs → timeline view, not raw JSON.
- SOUL.md / memory.md → structured sections editor, key-value facts as cards.
- PDF/image → inline viewer.

Top: persistent CMD+K search across everything.

No graph view in MVP. Service professionals (lawyers, consultants, accountants) think in documents and folders, not graph nodes.

Mental model: **a smart document folder that knows what's in it.** Not a developer tool.

### Multi-agent org view

`/vault` shows a card grid of all your agents. Each card: agent name, runtime badge (OpenClaw/Hermes), memory file count, last active, online/offline dot. Online = relay currently live or vessel running. Offline = cached last-seen state. Click any card → drill into that agent's FileBrowser.

### Revised phasing

**P2** — vault-skills-openclaw (SKILL.md bundles, auto-install at boot)

**P2.5 (NEW — moved up)** — `/vault` universal console + relay  
*Why moved up:* the relay + console page is the conversion surface for self-hosters and the off-vessel UI that drives traffic. Should exist before full Studio cards.  
- `vault serve --relay` flag in vault-mcp  
- `relay.vesselofone.com` WebSocket relay server (mirrors RPC bridge pattern)  
- `connected_vaults` Supabase table + Prisma model  
- `/vault` console page in packages/web (unified managed + relay grid)  
- `/vault/connect` page (code exchange)

**P3** — `get_task_outcomes`, `get_org_overview`, `suggest_frontmatter`, `add_frontmatter` MCP tools + TaskOutcomeTree, OrgAdminView, FrontmatterEditor Studio cards + `write_vault_file` (upload)

**P4** — Binary files, Hermes SQLite deep integration, image viewer

---

## What the new session needs to do next

### Immediate: live vessel test (P1 on GCP)

The vessel repo has `Bash(gcloud:*)` in its allow list. Use the existing **fleet-patch IAP SSH pattern** (`packages/infra/scripts/fleet-patch-*.cjs`) to copy vault-mcp to one vessel and run `verify-p1.mjs` there.

Running vessels (as of 2026-05-03):
```
vessel-hardy-fjord-1e94-495410e46d1b199d     us-central1-a  RUNNING
vessel-open-nautilus-9500-23edbd695efddb98   us-central1-a  RUNNING
vessel-prime-meridian-1065-6c45b3addaa8dd58  us-central1-a  RUNNING
vessel-grand-wake-8b3b-5ef985ef15ac830a      asia-south1-a  RUNNING
vessel-quick-beacon-52df-a95e8ba5e8530e7d    asia-south1-a  RUNNING
```

Workspace path on VM: `/home/node/.openclaw/workspace` (mounted volume, accessible on host).

**Deployment approach for quick test:**
1. Bundle vault-mcp dist into a tarball (local)
2. `gcloud compute scp` tarball to `/tmp/` on a vessel VM
3. SSH in, extract, `node dist/cli.js serve --workspace /home/node/.openclaw/workspace`
4. Run `verify-p1.mjs` on the VM

**Watch out:** `better-sqlite3` is a native Node module. The local macOS build won't run on Linux. On the VM you need to either: (a) `npm install` from source on the VM, or (b) run inside the `openclaw` Docker container which has Node 22 Linux already.

The cleanest path: `docker exec openclaw` — the container already has Node 22, just copy the source + `npm ci` inside it.

### After live test: wire into Docker image (P1 production)

Files to touch in vessel monorepo:
- `packages/infra/vessel/docker-compose.yml` — merge vault-mcp sidecar fragment
- `cloudbuild-openclaw.yaml` or new `cloudbuild-vault.yaml` — build vault-mcp Docker image into Artifact Registry
- `packages/platform/vault/version.txt` — fleet version pin (same pattern as `packages/infra/hermes-version.txt`)

The image goes into `us-central1-docker.pkg.dev/vessel-488717/vessel/vault-mcp:vX.Y.Z`.

### Then: P2

**vault-skills-openclaw** — two SKILL.md files in AgentSkills format:
- `vault-self-inspect` — system prompt fragment: agent can call vault MCP tools to inspect its own memory
- `vault-memory-suggest` — exposes `suggest_frontmatter` as clawhub-discoverable tool

Real SKILL.md format (confirmed from `.openclaw-temp/skills/openai-whisper/SKILL.md`):
```yaml
---
name: vault-self-inspect
description: Gives the agent tools to inspect its own workspace memory files.
metadata:
  openclaw:
    emoji: "🔍"
    requires: {}
    install: []
---

# Vault — Self Inspection

You have access to vault MCP tools for reading your own workspace...
```

Skills auto-installed at vessel first boot via seed config (no manual `skill install`).
Publish to `vesselofone/openclaw-skills` catalog so bare OpenClaw instances can install them too.

**vault-studio** — React components:
- `FileBrowser` — tree sidebar + content pane (markdown + JSON for P2; images/video P4)
- `MemoryTree` — collapsible grouped by type with file count badges

These mount on the vessel detail page for ALL vessels (no per-vessel toggle). Reach vault-mcp via the existing WebSocket RPC bridge on port 18790.

### P3 (after P2)

New MCP tools: `get_task_outcomes`, `get_org_overview`, `suggest_frontmatter`, `add_frontmatter`  
New Studio cards: `TaskOutcomeTree`, `OrgAdminView`, `FrontmatterEditor`  
`get_org_overview` reads from `VesselInstance.memorySummary` (already in Prisma schema — heartbeat field).

### P4

Binary files (images base64, video metadata-only), Hermes SQLite deep integration.

---

## Key decisions made

1. **vault is a platform primitive, not a preset** — baked into every vessel image
2. **MCP server (not CLI) is the primary interface** — Studio cards and agents call MCP tools
3. **No boundary enforcement** (unlike avatar's approved/distilled split) — vault gives full workspace read
4. **Port 18791** for vault-mcp sidecar (18789 = gateway, 18790 = RPC bridge)
5. **`packages/platform/vault/`** in vessel monorepo (not `packages/presets/vault/`) — reflects platform-primitive status
6. **npm + openclaw-skills catalog** for self-hosted OpenClaw distribution

---

## Relevant vessel infra patterns to reuse

- Fleet SSH: `packages/infra/scripts/fleet-patch-*.cjs` — IAP SSH pattern
- Docker image build: `packages/infra/build-openclaw.sh` — Cloud Build + AR promotion pattern
- Version pin: `packages/infra/hermes-version.txt` + promote-via-git
- Debug without SSH: `packages/infra/scripts/vessel-debug.cjs`, `rpc-admin.js`, `rpc-health.js`
- Vessel startup: `packages/infra/scripts/vessel-startup.sh` — reads GCP metadata, starts docker-compose
- Workspace volume: `${OPENCLAW_WORKSPACE_DIR:-/home/node/.openclaw/workspace}` mounted into container

---

## Stack

TypeScript / Node 22 LTS / ESM / strict mode  
`@modelcontextprotocol/sdk` v1.29.0 — MCP server (newline-delimited JSON, not LSP framing)  
`better-sqlite3` — FTS5 (native module, needs platform-specific compile)  
`js-yaml`, `zod` — frontmatter + schema  
`vitest` — tests
