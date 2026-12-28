# Vision

> **Update (Dec 2026):** The optional Vessel-hosted storage service described below is paused. Vault stands on its own as an independent MIT-licensed sidecar focused on two jobs — **memory ownership** (plain Markdown/Git you control) and **interoperability across agent types** (MCP + HTTP + signed audit logs) — supporting multiple stacked, scoped Vault instances (e.g., private writable internal Vault vs. read-only `public-export/` Vault vs. company/tenant Vault).

## The problem

An AI agent's behavior is shaped by a small set of files on disk: an identity prompt, a memory bank, a skills folder, schedules, configuration. Together these are the agent — change them and the agent changes.

Today those files are invisible to the user, illegible without runtime knowledge, locked into one runtime's filesystem conventions, and impossible to move. The agent a user "owns" is the agent the runtime decides to render. Switching runtimes means starting over. Backing up an agent means tarring an opaque directory. Letting a non-technical user inspect what's actually in their agent is not on the table.

## The thesis

The file system *is* the agent. Make it a first-class product surface.

That means three things, in order:

1. **Observable** — anyone who owns an agent can see, in human terms, the files that govern its behavior.
2. **Editable** — the same person can change those files and have the agent reflect the change, without learning the runtime.
3. **Portable** — the agent's identity can be exported, archived, and brought into a fresh runtime, with a clear story for what carries cleanly and what needs a translator.

These map cleanly onto three product surfaces vault provides: the embedded UI, the structured editors, and the export/import bundle. They map onto three audiences vault serves: end users, runtime authors, tool builders.

## The Vessel Vault service

The thesis becomes a product through one arc: **capture → portability → optional hosted storage.** This is the single most important framing in this repo — everything else serves it.

1. **Capture** — vault reads an agent's live workspace and classifies it into typed identity artifacts (`memory`, `skill`, `cron`, `config`). You can finally *see* what your agent is made of.
2. **Portability** — vault snapshots that identity into a single open `.agent` file you own. Rename it to `.zip`, keep it on a USB stick, hand it to a colleague. The format is public; the local download is free forever.
3. **Optional hosted storage** — Vessel offers a hosted layer that stores your `.agent` bundles securely, versions them over time, and lets you restore or move them across agents and devices.

That arc has **two parts**, and the split is deliberate:

```
workspace on disk      ← the runtime owns this; the source of truth
   └─ vault (OSS)      ← CAPTURE + FORMAT. Sees, classifies, exports .agent. Stores nothing.
        └─ Vessel      ← HOSTED SERVICE. Secure storage, versioning, cross-agent import, console.
```

- **The open-source sidecar** (this repository, MIT). Anyone can run it next to any agent to capture and export. No account, no Vessel, no network calls. This is the part that guarantees the user is never locked in.
- **The Vessel-hosted layer** (storage + UI on `vesselofone.com`). A logged-in user can connect any agent, **export** its `.agent` bundle into Vessel's managed, secure storage, and **import** a bundle into a *different* agent — spin up a fresh agent anywhere, add vault, and pull your identity back in. One console manages many agents across machines.

The **round trip is the payoff**: export from one vault, import into another. Your agent's identity becomes a file you carry between runtimes, machines, and tools — not a tenant you rent from whoever hosts it this week.

Moving between self-hosted and Vessel-hosted is a user *option* in both directions, never a requirement. You can run vault entirely on your own and stay there; you can migrate a self-hosted agent into Vessel hosting later; you can connect a self-hosted vault to Vessel's console without moving it; and you can always export back out. The same open `.agent` format powers the way in and the way out — the door out is the same size as the door in.

### Open by default

The format is open and the local `.agent` download is always free — vault is never a lock-in. The optional Vessel-hosted layer adds convenience (sync, versioning, restore-from-any-device, cross-agent import, and a single UI for every agent you own); it is a paid service *alongside* the free, self-owned path, not a gate in front of it. This is plain open-core: the protocol and the sidecar are MIT and free; the managed hosting is the paid product.

The self-owned export options widen over the phases — the local folder download first, then **GitHub** and **Google Drive** as destinations you can send an `.agent` bundle to directly — so the free path keeps improving over time, not just the paid one. You can always walk away with your bundle.

### Untrusted by default

Hosted import accepts files uploaded by anyone, which means hostile files *will* arrive: malformed zips, path-traversal payloads, decompression bombs, malware embedded in bundles. Every imported `.agent` is treated as untrusted — validated, scanned, and expanded in a sandbox before it is allowed near a workspace. See the [bundle-import threat model](architecture.md#security-model).

## What vault is

A small, removable, open-source sidecar that turns any agent's workspace directory into a stable, queryable, schema-typed view. Vault does not own the files — the runtime does. Vault sees them, classifies them, indexes them for search, exposes them over MCP and HTTP, and provides a UI for humans to interact with them.

Vault has opinions:

- **The workspace is the source of truth.** Vault is a view over it, not a layer above it.
- **Types matter.** A SOUL.md is not a session log is not a cron entry. The same file type means the same thing in every runtime.
- **Frontmatter is the contract.** Files declare what they are in YAML at the top; runtimes honor it; vault validates it.
- **Removability is non-negotiable.** A developer who installs vault must be able to uninstall it cleanly and trust no state lingers outside the dir they pointed it at.

## Who this is for

| Audience | What vault gives them |
|---|---|
| **End users** who own an agent | A way to see, search, edit, export, and move the agent they paid for or built. No filesystem literacy required. |
| **Runtime authors** (OpenClaw, Hermes, anyone new) | A drop-in identity layer they can ship next to their runtime, plus a schema their users will recognize. |
| **Tool builders** (memory managers, backup services, CI linters, agent marketplaces) | A stable interchange format and a wire protocol they can target without per-runtime work. |
| **Vessel** (the project's sponsor) | A way to render every managed agent's files in Studio, and a universal console at `vesselofone.com/vault` that connects to managed and self-hosted agents alike. |

For the concrete, step-by-step journey each of these audiences takes — and what works today versus what's still on the roadmap — see [getting-started.md](getting-started.md).

## What success looks like

- A user can install vault next to their OpenClaw agent in one command and immediately see what files shape it.
- A user can edit SOUL.md in the browser and the agent's next response reflects the change.
- A user can click Export, get a `.agent` file, hand it to someone else, and they can load it into a fresh agent of the same runtime in one click.
- A third party can write an adapter for a runtime we've never heard of and end users of that runtime get the full vault experience without any change to vault itself.
- Vault is uninstalled from a project as cleanly as it was installed — no orphan state, no orphan ports, no surprise network calls.

## What vault is not

- A general-purpose file manager. It is opinionated about agent identity files; everything else is `type: other`.
- A multi-user system. One vault instance serves one agent's workspace.
- A storage layer. The open-source sidecar indexes what the agent already has; it does not host anything. (Hosted storage is the *separate, optional, paid* Vessel layer described in [The Vessel Vault service](#the-vessel-vault-service) — not a function of the sidecar.)
- A coordination layer between agents. Agent-to-agent contracts live elsewhere.

## Future seams for multi-worker & team deployments (planned, not built yet)

As Vault hardens as a local sidecar, three architectural seams are worth keeping clean so multi-worker and team deployments remain additive rather than requiring a rewrite:

1. **Generic `vault.yaml` `RuntimeAdapter`.** Drive classification, ignores, and immutable paths from a declarative workspace contract rather than OpenClaw- or Hermes-specific assumptions.
2. **Remote HTTP / Streamable-HTTP MCP transport with pluggable per-role actor identity.** Extend beyond the local `stdio = agent` / `http = human` convention so remote callers and scoped service roles carry distinct, auditable actor identities.
3. **Optimistic-concurrency / Git-serialized writes for concurrent ephemeral workers.** Preserve safe conflict detection and serialized write commits when multiple short-lived workers operate against a shared workspace.

## The long bet

If vault is right, the question "what agent do you use?" becomes separable from "what runtime are you on this week?" Identity becomes a file you carry, not a tenant you rent. The ecosystem of agent-aware tools — backup, audit, migration, marketplaces, evaluation — has a single interchange to build against. The same opening that container images created for application portability, vault wants to create for agent portability.

That is a long bet. V1 starts by making one agent's files legible. The rest follows from there.
