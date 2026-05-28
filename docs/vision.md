# Vision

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

## What success looks like

- A user can install vault next to their OpenClaw agent in one command and immediately see what files shape it.
- A user can edit SOUL.md in the browser and the agent's next response reflects the change.
- A user can click Export, get a `.vault` file, hand it to someone else, and they can load it into a fresh agent of the same runtime in one click.
- A third party can write an adapter for a runtime we've never heard of and end users of that runtime get the full vault experience without any change to vault itself.
- Vault is uninstalled from a project as cleanly as it was installed — no orphan state, no orphan ports, no surprise network calls.

## What vault is not

- A general-purpose file manager. It is opinionated about agent identity files; everything else is `type: other`.
- A multi-user system. One vault instance serves one agent's workspace.
- A storage layer. It indexes what the agent already has; it does not host anything.
- A coordination layer between agents. Agent-to-agent contracts live elsewhere.

## The long bet

If vault is right, the question "what agent do you use?" becomes separable from "what runtime are you on this week?" Identity becomes a file you carry, not a tenant you rent. The ecosystem of agent-aware tools — backup, audit, migration, marketplaces, evaluation — has a single interchange to build against. The same opening that container images created for application portability, vault wants to create for agent portability.

That is a long bet. V1 starts by making one agent's files legible. The rest follows from there.
