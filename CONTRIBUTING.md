# Contributing to Vault

Thanks for your interest. Vault is a small, opinionated codebase — read [docs/vision.md](docs/vision.md) and [docs/architecture.md](docs/architecture.md) before sending non-trivial changes. The opinions are load-bearing.

## Before you start

| Want to | Read first |
|---|---|
| Add support for a new runtime | [docs/architecture.md](docs/architecture.md) — Adapter contract; [docs/agent-format.md](docs/agent-format.md) |
| Add a new MCP tool or HTTP route | [docs/prd.md](docs/prd.md) — see which phase it belongs to |
| Change the schema | [docs/agent-format.md](docs/agent-format.md) — versioning rules |
| File a bug | Use the bug template |

## Local development

```bash
# Requirements: Node 22 LTS, npm
git clone https://github.com/vesselofone/vault.git
cd vault
npm install
npm run build
npm test
```

The repo is an npm workspace with two packages: **`@vesselofone/vault`** (`packages/vault/` — the published library + MCP/HTTP servers + CLI + embedded UI + `./verify`) and **`@vesselofone/vault-ui`** (`packages/vault-ui/` — a React component, **private/unpublished**; the shipped UI is the embedded one served at `/vault/ui`).

### Running vault against a real workspace

```bash
# Build
npm run build

# Stdio mode (MCP over stdin/stdout — what Claude Desktop / Cursor speak)
node packages/vault/dist/cli.js serve --workspace ~/.openclaw/workspace --runtime openclaw

# HTTP mode (if shipped)
VAULT_AUTH_TOKEN=$(openssl rand -hex 32) \
  node packages/vault/dist/cli.js serve --workspace ~/.openclaw/workspace --runtime openclaw --http-port 18791
```

## Code style

- TypeScript, strict mode, ESM (`"type": "module"`).
- No code comments unless the *why* is non-obvious. Identifiers explain the *what*.
- Match existing patterns in `packages/vault/` before reaching for a new abstraction.
- No emoji or exclamation marks in code, commits, docs, or PR descriptions.

## Commits

Conventional-commit-flavored prefix, lowercase, descriptive subject:

- `feat: add HTTP REST transport on port 18791`
- `fix: handle missing frontmatter on read_vault_file`
- `docs: add Hermes adapter mapping examples`
- `test: cover BM25 ranking edge cases`
- `chore: bump better-sqlite3 to v11`

Squash on merge to keep history readable, except for substantive multi-step features.

## Pull requests

1. Open an issue first for anything bigger than a typo fix or one-line bug. We will save you time.
2. Branch from `main`. Name the branch `<type>/<short-description>` — `feat/cors`, `fix/path-traversal`.
3. Fill out the PR template. The compatibility checklist matters.
4. CI must be green before review.
5. One approving review is required. Schema changes require review by `@mehulbhardwaj` until a wider maintainer group exists.

## Adding a runtime adapter

This is the most common substantive contribution. The shape:

1. File a `New runtime adapter` issue first. Describe the runtime's workspace layout and where each file type maps onto agent-schema-v1.
2. Implement `RuntimeAdapter` in `packages/vault/src/adapters/<runtime>.ts`.
3. Register the new `RuntimeId` in `packages/vault/src/types.ts`.
4. Add classification rules if the runtime uses non-standard paths.
5. Add a test workspace under `packages/vault/test-fixtures/<runtime>/`.
6. Update [docs/agent-format.md](docs/agent-format.md) with the mapping table for the new runtime.

Adapters do not validate frontmatter or classify file types — that is the indexer's job. Keep adapters thin.

## Changing the schema

`agent-schema-v1` is the contract every runtime and tool depends on. Changes have outsized blast radius.

- **Additive within v1** (new optional frontmatter field, new file type): PR with the change + updated docs. No coordinated review required across adapters.
- **Breaking change** (renames, required-field additions, type semantics shift): bump to `agent-schema-v2`. Requires explicit sign-off from every runtime adapter owner and a migration path documented in `docs/agent-format-v2.md`.

## Security

Do not file vulnerabilities as public issues. See [SECURITY.md](SECURITY.md).

## License

By contributing, you agree your contribution is licensed under MIT (see [LICENSE](LICENSE)).
