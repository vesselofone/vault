# Getting started

Vault serves three audiences, and each one reaches it differently. Find yourself below and follow the journey end to end.

Every step here is grounded in what ships **today (v0.3.1 — observability, the embedded UI, opt-in editing, and signed audit)**. Anything not yet built is labelled **Coming** with the phase that delivers it, so you always know the difference between the product and the roadmap. For the phase definitions, see [prd.md](prd.md).

| You are… | Your journey | How you reach vault |
|---|---|---|
| A **non-technical user** who owns an agent | [Journey 1](#journey-1--non-technical-user) | Through Vessel — nothing to install |
| A **developer** self-hosting OpenClaw or Hermes | [Journey 2](#journey-2--developer-self-hosting) | Run it yourself (Docker, npx, or MCP) |
| A **Vessel customer** running a hosted vessel | [Journey 3](#journey-3--vessel-user) | Through Studio — provisioned for you |

---

## How you consume vault

Before the journeys, the one idea that ties them together: **vault is a sidecar you run, not a library you install into your app.** Your code (or your browser, or your agent) talks to a vault *process* over a wire protocol — so the consumer can be in any language. Only vault itself is Node.

That means you reach it one of these ways, never by compiling it into your codebase:

- **Run the process** — `docker run … ghcr.io/vesselofone/vault` or `npx @vesselofone/vault serve …`.
- **Let an MCP client spawn it** — Claude Desktop / Cursor launch it on demand over stdio (no server to babysit, no token).
- **Call it over HTTP from any language** — e.g. Python:
  ```python
  import requests
  r = requests.get("http://localhost:18791/vault/tree",
                   headers={"Authorization": f"Bearer {token}"})
  ```
- **`npm install` only if** you're a Node host embedding the raw indexer (`@vesselofone/vault`) — the rare case, not the norm.

Full detail — the two surfaces, the polyglot story, and why runtime adapters are the one TypeScript-only part — is in [architecture.md](architecture.md#distribution-and-consumption-model).

---

## Journey 1 — Non-technical user

**Who you are:** you own an agent and want to see what shapes it — its memory, skills, schedules, settings — without touching a terminal, a token, or a config file.

**How you get there:** you never install vault. You only ever meet it through a **Vessel-hosted vessel** ([Pattern A](deployment.md#pattern-a--vessel-hosted)). Vessel runs the vault sidecar, the tunnel, the TLS, and the auth token for you.

### Today (v0.3.1)

1. Log in at [vesselofone.com](https://vesselofone.com) and open your vessel.
2. Open the vault view from Studio (or go straight to `vesselofone.com/vault/<your-vessel>`). Studio hands your browser an authenticated one-click link — you never see or paste a token.
3. Browse your agent's files grouped in plain terms: **memory**, **skill**, **config**, **cron**, **session**, **canvas**.
4. Use the type filter in the settings panel to focus (e.g. hide `session` noise, show only `memory`).
5. Search across everything with full-text search, and open any file to read it.

That is the baseline journey today: **see and search the files that govern your agent.** When the host enables vault's writable mode, the same browser UI can edit text files with validation, conflict detection, and a signed audit trail.

### Coming

- **Export your agent** — click Export, get a portable `.agent` file you own and can move anywhere. *(V3)*
- **Hosted backups** — save and restore `.agent` bundles across devices. *(V3.5a)*
- **One console for many agents** — manage every agent you own from one page. *(V5)*

> Most of this journey's surface is delivered by Vessel/Studio, not by vault directly — vault provides the file view and the API; Vessel provides the login, the hosting, and the UI you click. See [architecture.md](architecture.md#boundary-what-lives-here-vs-in-a-consumer).

---

## Journey 2 — Developer self-hosting

**Who you are:** you run OpenClaw or Hermes yourself — on your Mac, a VPS, a NAS, a Raspberry Pi — and you want to inspect, edit, and eventually export your agent's files, from a browser or an MCP client.

**How you get there:** you run the vault binary yourself. Three shapes, same data model. Full deployment detail — reverse proxies, TLS, LAN and public access — lives in [deployment.md](deployment.md); this is the fast path.

### Today (v0.3.1)

**On your Mac (loopback — the simplest start):**

```bash
docker run -d \
  -p 127.0.0.1:18791:18791 \
  -v ~/.openclaw/workspace:/workspace:ro \
  -v vault-state:/data -e VAULT_STATE_DIR=/data \
  ghcr.io/vesselofone/vault:0.3.0
```

The `vault-state` volume holds the agent's small durable state — its `did:key` identity, the audit signing key, and the audit log. **Keep it:** without it, the agent re-mints a new identity (and a fresh audit chain) every time the container is recreated. (Only that state needs to persist; the search index regenerates from the workspace and the auth token regenerates.) For a stateless deployment, inject a stable `VAULT_IDENTITY_KEY` instead — see [deployment.md](deployment.md).

or without Docker:

```bash
npx @vesselofone/vault serve --workspace ~/.openclaw/workspace/default --runtime openclaw
```

(Use `--runtime hermes` for Hermes. OpenClaw and Hermes are the runtimes that ship today; new runtimes plug in via the `RuntimeAdapter` interface — see [architecture.md](architecture.md#adapter-contract).)

1. Vault auto-generates an auth token on first run and prints it in a log banner. Read it from `docker logs <container>` or from `~/.vault/<agent-id>/token`. (Set your own with `VAULT_AUTH_TOKEN=$(vault gen-token)` if you prefer.)
2. Open `http://localhost:18791/`.
3. Paste the token once (it persists in `localStorage`), and browse/search your agent's files by type.

**From an MCP client (Claude Desktop, Cursor, any MCP-aware tool):**

```json
{
  "mcpServers": {
    "vault": {
      "command": "npx",
      "args": ["@vesselofone/vault", "serve", "--workspace", "/path/to/agent"]
    }
  }
}
```

You get read tools: `get_vault_tree`, `browse_vault`, `read_vault_file`, `search_vault`, `refresh_index`, and `get_vault_identity`. No token needed — the transport is process-local. Adding `--writable` registers three more (`write_vault_file`, `add_frontmatter`, `validate_vault_file`) — see [Editing identity (V2)](#editing-identity-v2).

**On a VPS, reachable remotely:** run the same container, then put a reverse proxy or tunnel in front to terminate TLS — Caddy, nginx, or Cloudflare Tunnel. Copy-pasteable configs for each are in [deployment.md](deployment.md#public-internet-behind-a-tunnel-or-reverse-proxy). Vault speaks plain HTTP by design and never manages its own certs.

### Editing identity (V2)

Vault is read-only until you opt in. Start it `--writable` (and, under Docker, mount the workspace `:rw` — see [deployment.md](deployment.md#enabling-writes-v2--editable-identity)):

```bash
npx @vesselofone/vault serve --workspace ~/.openclaw/workspace/default --http-port 18791 --writable
```

Now the MCP client gains `write_vault_file`, `add_frontmatter`, and `validate_vault_file` alongside the read tools, and the HTTP surface gains write routes. The edit flow is **read the hash, then write it back** so a concurrent change can't be silently clobbered:

```bash
TOKEN=...  # from the startup banner or ~/.vault/<agent-id>/token

# 1. Read the file; note its scheme-tagged hash.
curl -s -H "Authorization: Bearer $TOKEN" \
  "http://localhost:18791/vault/file?path=memory/SOUL.md"
# → {"path":"memory/SOUL.md","mimeType":"text/markdown","content":"...","hash":"sha256:abc…"}

# 2. Write it back, pinning baseHash. A 409 means it changed underneath you — re-read and retry.
curl -s -X PUT -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"path":"memory/SOUL.md","content":"---\ntype: memory\ndescription: who I am\n---\nI help with X.\n","baseHash":"sha256:abc…","reason":"tighten identity"}' \
  "http://localhost:18791/vault/file"
# → {"path":"memory/SOUL.md","hash":"sha256:def…","bytesWritten":52}

# Merge just a few frontmatter fields without rewriting the whole file:
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"path":"memory/SOUL.md","fields":{"description":"updated"}}' \
  "http://localhost:18791/vault/frontmatter"

# 3. Every write is recorded in a tamper-evident audit log.
curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:18791/vault/audit"
# → {"entries":[{"seq":1,"actor":"human","path":"memory/SOUL.md","beforeHash":...,"afterHash":...,...}],"tampered":false,"tamperedAt":null}
```

Guardrails apply on every write: secrets/control dirs are blocked, path traversal is rejected, identity files (`memory`/`skill`/`cron`) must satisfy their frontmatter contract (a bad write returns `422` naming the offending field), and tampering with `~/.vault/<agent-id>/audit.log` is detected on the next `GET /vault/audit` (`tampered: true`).

### Coming

- **Export / import** the `.agent` bundle from the CLI and UI. *(V3)*
- **Git workspace integration** — commit/push from the settings panel, git status in the UI. *(V3.5b)*
- **Register with Vessel** — expose your self-hosted vault publicly and see it in the Vessel console alongside hosted vessels ([Pattern B](deployment.md#pattern-b--self-hosted-registered-with-vessel)). *(V5)*

---

## Journey 3 — Vessel user

**Who you are:** a Vessel customer (technical or not) running one or more hosted vessels, who wants the lowest-friction path and is happy for Vessel to manage the box.

**How you get there:** [Pattern A](deployment.md#pattern-a--vessel-hosted). Vessel provisions the VM, the vault sidecar, the Cloudflare tunnel, DNS, certs, and the agent runtime. You access everything through Studio.

### Today (v0.3.1)

1. Sign up at [vesselofone.com](https://vesselofone.com) and provision a vessel. Vault is deployed as a sidecar automatically — there is no separate install step.
2. Open your vessel's detail page in Studio, where the vault view renders your agent's files inline, or go to `vesselofone.com/vault/<vessel-slug>`.
3. Browse and search exactly as in [Journey 1](#journey-1--non-technical-user) — type-grouped tree, type filter, full-text search, read any file. Auth is handled for you via a Studio-generated one-click link.

### Coming

- **Export and back up** from Studio. *(V3 / V3.5a)*
- **Multi-agent console** at `vesselofone.com/vault` — every vessel and every registered self-hosted vault in one grid. *(V5)*

> The Vessel-side experience (Studio's vault card, the `/vault` console) lives in the Vessel monorepo, not in this repo. Vault's responsibility is the HTTP REST contract and the file view; Vessel builds the hosting and the UI on top. See [architecture.md](architecture.md#boundary-what-lives-here-vs-in-a-consumer).

---

## Which pattern am I?

These journeys map onto the three product patterns in [deployment.md](deployment.md#three-product-patterns):

| Journey | Pattern | Who hosts |
|---|---|---|
| 1 — Non-technical user | A | Vessel |
| 2 — Developer self-hosting | C (or B, once registration ships) | You |
| 3 — Vessel user | A | Vessel |

If you want to own the box *and* use Vessel's console to manage agents across machines, that's [Pattern B](deployment.md#pattern-b--self-hosted-registered-with-vessel) — a developer journey (2) that opts into the Vessel console (3). Registration is a V5 capability.
