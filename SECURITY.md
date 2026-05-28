# Security Policy

## Supported versions

| Version | Supported |
|---|---|
| `0.x` (alpha) | Latest minor only |
| `1.x` (when released) | Latest two minor versions |

Vault is pre-1.0. The supported surface is whichever release we are currently building toward.

## Reporting a vulnerability

Please report security vulnerabilities privately, not as a public GitHub issue.

- **Preferred**: open a [private vulnerability report](https://github.com/vesselofone/vault/security/advisories/new) on GitHub. This routes directly to maintainers and avoids public disclosure.
- **Alternative**: email `security@vesselofone.com` with subject `vault: <short description>`.

Include:

- A description of the vulnerability and its impact.
- Steps to reproduce, or a minimal proof-of-concept.
- Vault version (`GET /vault/version` or the Docker tag).
- Whether you have already disclosed this elsewhere.

## What to expect

- We acknowledge reports within **48 hours**.
- We aim to ship a fix within **7 days** for critical issues, **30 days** for everything else.
- We will credit you in the release notes once a fix is public, unless you prefer to remain anonymous.

## Scope

In scope:

- Authentication and authorization bugs in the HTTP REST server.
- Path traversal or sandbox escape in any read/write tool.
- Bugs that cause vault to leak content outside its configured allowed origins or audit log.
- Bugs in adapter classification that surface restricted files (`.env`, `credentials/`) as readable.

Out of scope:

- Vulnerabilities in dependencies that do not affect vault's exposed surface — please report those upstream.
- Issues that require an attacker to already have full filesystem access to the agent's workspace (vault's threat model assumes a trusted workspace).
- Denial-of-service via large workspaces — vault makes no high-availability claims at this stage.

## Disclosure policy

We follow coordinated disclosure. Once a fix is released, we publish a GitHub Security Advisory with credit and CVE assignment where applicable.
