---
name: New runtime adapter
about: Add vault support for a new agent runtime
title: "adapter: <runtime-name>"
labels: adapter
assignees: ""
---

## Runtime

- Name:
- Version:
- Link / repo:
- License:

## Workspace layout

How does this runtime organize files on disk?

```
/path/to/workspace/
├── ...
```

## Mapping onto vault-schema-v1

See [docs/schema-v1.md](../../docs/schema-v1.md) for the full type and frontmatter contract.

| Runtime path or structure | Vault path | Vault type |
|---|---|---|
| ... | ... | ... |

## Quirks

Anything non-obvious — SQLite-backed memory, encrypted files at rest, multi-process state, etc.

## Implementation plan

- [ ] Implement `RuntimeAdapter` interface from `@vessel/vault-index`
- [ ] Add classification rules for runtime-specific path patterns
- [ ] Cover frontmatter mapping per file type
- [ ] Test against a real workspace
- [ ] Document the mapping in `docs/schema-v1.md`
- [ ] Add example workspace to `examples/`
