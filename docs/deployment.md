# Deployment

Vault is one binary, three deployment shapes, three product patterns. Pick the combination that matches what you want.

## Three deployment shapes

### Same-machine, loopback

You run vault and the only thing that talks to it is something else on the same machine (an MCP-aware tool, a local browser, a sibling sidecar).

```bash
docker run \
  -p 127.0.0.1:18791:18791 \
  -v ~/.openclaw:/workspace:ro \
  ghcr.io/vesselofone/vault:0.2.0-rc.1
```

- Open `http://localhost:18791/` in your browser.
- Vault auto-generates a token on first run and prints it to the container logs. Read it: `docker logs <container> | head -20`.
- The token is persisted in `~/.vault/<agent-id>/token` inside the container. Mount that path if you want the token to survive `docker rm`.
- The same directory holds the agent's `did:key` private key (`~/.vault/<agent-id>/identity.key`, 0600). Mount `~/.vault/<agent-id>` to keep a **stable agent identity** across `docker rm` — otherwise the container mints a fresh `did:key` (and a new signing key for the audit log) on each recreate.

This is the right choice for: a single developer running vault next to Claude Desktop, Cursor, a personal OpenClaw, or any agent you're hacking on locally.

### LAN / private network, behind a reverse proxy

You run vault on a Mac/server/Raspberry Pi at home and want to access it from your phone or another machine on the same network. Reverse-proxy in front and terminate TLS there.

**Caddyfile:**

```caddy
vault.lan {
    reverse_proxy 127.0.0.1:18791
}
```

That's it. Caddy issues an internal cert via your private CA (or use `tls internal` for self-signed). Then access `https://vault.lan/` from anywhere on your network.

**With a custom port instead of DNS:**

```caddy
:8443 {
    reverse_proxy 127.0.0.1:18791
    tls /etc/caddy/cert.pem /etc/caddy/key.pem
}
```

### Public Internet, behind a tunnel or reverse proxy

You want vault accessible from anywhere — your phone on cellular, a teammate, a hosted console like `vesselofone.com/vault`.

You have three reasonable options. Pick whichever you already have:

**Cloudflare Tunnel** (recommended if you don't already have public infra):

```bash
# One-time, on the box running vault
cloudflared tunnel create my-vault
cloudflared tunnel route dns my-vault vault.example.com
cat > ~/.cloudflared/config.yml <<EOF
tunnel: my-vault
ingress:
  - hostname: vault.example.com
    service: http://localhost:18791
  - service: http_status:404
EOF
cloudflared tunnel run my-vault
```

No port forwarding. No public IP. Cloudflare handles TLS.

**nginx with a real domain + Let's Encrypt:**

```nginx
server {
    listen 443 ssl http2;
    server_name vault.example.com;

    ssl_certificate     /etc/letsencrypt/live/vault.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/vault.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:18791;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

**ngrok** (for quick demos — not for long-running production):

```bash
ngrok http 18791
# → https://abc-123-xyz.ngrok-free.app
```

Whatever you pick: vault speaks HTTP, your reverse-proxy / tunnel terminates TLS. Vault never tries to manage certs itself, and that is by design.

## Enabling writes (V2 — editable identity)

Vault is read-only by default. The write surface (`PUT /vault/file`, `POST /vault/frontmatter`, the `write_vault_file`/`add_frontmatter` MCP tools, and the embedded editor) is off until you opt in. Enabling it is a deliberate **two-part** act — neither half alone is enough:

1. **Mount the workspace read-write** — drop the `:ro` on the volume (use `:rw`).
2. **Set `VAULT_WRITABLE=true`.**

```bash
docker run \
  -p 127.0.0.1:18791:18791 \
  -v ~/.openclaw:/workspace:rw \
  -e VAULT_WRITABLE=true \
  -e VAULT_AUTH_TOKEN=$TOKEN \
  ghcr.io/vesselofone/vault:0.2.0-rc.1
```

If `VAULT_WRITABLE=true` but the mount is still `:ro`, the write lands an `io_error` with a clear hint (`workspace appears read-only; mount it :rw to enable writes`) — the file is never silently dropped. If `VAULT_WRITABLE` is unset, every write returns `not_writable` (403) before any path resolution, so a read-only deployment leaks nothing.

What stays enforced even with writes on: the `.env*`/`credentials/`/`.openclaw/`/`.hermes/` blocklist, path-traversal rejection, frontmatter validation for identity types, optimistic-concurrency (`baseHash`) conflict detection, and a tamper-evident audit entry per write (`GET /vault/audit`, `~/.vault/<agent-id>/audit.log`). Each audit entry is also signed by the agent's `did:key` (V2.x), so `GET /vault/audit` reports `signed`/`signatureValid` and the trail can be verified with the public key alone. See [getting-started.md](getting-started.md#editing-identity-v2) for the edit journey and curl examples.

### Provision a fresh vessel for the V2 test

The one-page path to exercise V2 against a live agent. The image is a **private** ghcr package, so the host authenticates once, then runs the writable sidecar.

1. **Authenticate to ghcr** (one-time on the host — the package is private):
   ```bash
   echo "$GHCR_READ_TOKEN" | docker login ghcr.io -u <user> --password-stdin   # token needs read:packages
   ```
2. **Run the writable sidecar** — directly, or by merging the [compose fragment](../docker/docker-compose-fragment.yaml) with `:rw` + `VAULT_WRITABLE`:
   ```bash
   docker run -d \
     -p 127.0.0.1:18791:18791 \
     -v <workspace>:/workspace:rw \
     -e VAULT_WRITABLE=true \
     -e VAULT_AUTH_TOKEN=$TOKEN \
     ghcr.io/vesselofone/vault:0.2.0-rc.1
   ```
3. **Verify the deploy took** before testing:
   ```bash
   curl https://<vessel>/health
   # → {"ok":true,...,"vault":"0.2.0","writable":true}
   ```
   `vault:"0.2.0"` confirms it's the V2 image (not the old `0.1.0`); `writable:true` confirms writes are on. Then open `https://<vessel>/vault/ui`, edit a **scratch** file (e.g. `notes/v2-test.md`), and confirm the change + the audit entry — don't edit real identity files.

## Three product patterns

The deployment shape above is *how* you run vault. The patterns below are *who* hosts it and how Vessel fits in. For these patterns framed as end-to-end user journeys (with what works today vs. what's coming), see [getting-started.md](getting-started.md).

### Pattern A — Vessel hosted

You sign up at [vesselofone.com](https://vesselofone.com), provision a vessel, and Vessel manages the VM, vault sidecar, Cloudflare tunnel, DNS, certs, and the agent runtime. You access everything through Studio.

URL: `https://vesselofone.com/vault/<vessel-slug>`

You pay (or use a free tier) and get the lowest-friction experience.

### Pattern B — Self-hosted, registered with Vessel

You run vault on your own hardware (Mac, VPS, NAS) using one of the deployment shapes above, expose it publicly behind TLS, and *register* the URL + auth token with Vessel. Your vault then appears in your Vessel account's hosted console at `vesselofone.com/vault`.

URL: `https://vesselofone.com/vault/<assigned-uuid>`

Behind the scenes, Vessel makes server-side authenticated requests to your vault URL and renders the responses. You opted in to letting Vessel see your data when you registered — your token is stored encrypted at rest and you can revoke at any time by removing the vault from your account.

This pattern is free. The data path is short: browser ↔ Vessel ↔ your vault. The control is yours: you can disconnect at any time and your vault keeps working locally.

### Pattern C — Pure self-hosted, no Vessel

You run vault and never tell Vessel about it. Access via the embedded UI at `http://localhost:18791/`, your reverse proxy hostname, or any MCP-aware client.

URL: whatever your reverse proxy serves.

Maximum privacy. Zero dependence on Vessel. The MIT license guarantees this path will always exist.

## Pattern decision matrix

| Use case | Pattern |
|---|---|
| Just want it to work, willing to pay | A |
| Want to own the box but use Vessel's UI for cross-agent management | B |
| Privacy-first, never want third parties in the data path | C |
| Multiple agents across machines, want one console | A or B |
| Demoing vault to a friend over a hosted URL | A or B |
| MCP integration with Claude Desktop / Cursor on a single machine | C (loopback) |

## Token UX cheatsheet

| Scenario | Token source |
|---|---|
| Auto-generated by vault on first run | Read from container logs or `~/.vault/<agent-id>/token` |
| Explicit, you want to set it yourself | `VAULT_AUTH_TOKEN=$(vault gen-token) docker run ...` |
| Vessel sidecar | Vault reads `OPENCLAW_GATEWAY_TOKEN` automatically |
| One-click handoff into the embedded UI | Append `#token=<token>` to the UI URL — vault stores it in `localStorage` and strips the fragment from the address bar |

## CORS

When the UI lives on a different origin from the vault server (Pattern B's hosted console at `vesselofone.com/vault` calling `vault.example.com/vault/tree`), set `VAULT_ALLOWED_ORIGINS` to include that origin:

```bash
docker run \
  -e VAULT_ALLOWED_ORIGINS=https://vesselofone.com,http://localhost:3000 \
  ghcr.io/vesselofone/vault:0.2.0-rc.1
```

`*` is accepted for fully-local installs but logged as a warning if combined with a short token. Empty (the default) means "deny browsers" — the safest failure mode for misconfigured deploys.

## What vault does NOT do (and never will)

- **Terminate TLS.** That's the reverse proxy's job and every existing tutorial covers it better.
- **Manage its own certificates.** Same reason.
- **Run as root by default.** The Docker image runs as a non-root user inside the container — bind-mount your workspace with appropriate permissions.
- **Open outbound connections unless asked.** No telemetry. No phone-home. The "relay back to Vessel" connection in future Pattern B work is opt-in via an explicit `--relay` flag and only contacts an address you configure.
