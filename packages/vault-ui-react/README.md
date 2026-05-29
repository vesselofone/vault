# @vessel/vault-ui-react

A React component for browsing an agent's [vault](https://github.com/vesselofone/vault) over its HTTP REST API. One component, one prop API — drop it into any React app (Studio, a dashboard, your own host) and point it at a running vault.

No Vessel-monorepo dependencies. No hard-coded brand colors — theme it with CSS variables.

## Install

```bash
npm install @vessel/vault-ui-react react react-dom
```

## Usage

```tsx
import { VaultCard } from '@vessel/vault-ui-react';

export function Agent() {
  return (
    <VaultCard
      endpoint="http://localhost:18791"
      token={myBearerToken}
      pollMs={5000}      // optional: live-update the tree every 5s
    />
  );
}
```

### Props

| Prop | Type | Description |
|---|---|---|
| `endpoint` | `string` | Origin the vault server is reachable at |
| `token` | `string?` | Bearer token for `/vault/*` routes |
| `pollMs` | `number?` | If set, poll the tree at this cadence for live updates (off by default) |
| `className` / `style` | — | Passed to the root element |

### Theming

Override any of these CSS custom properties on a parent element:

```css
.my-host {
  --vault-fg: #1c2024;
  --vault-bg: #ffffff;
  --vault-panel: #f6f7f9;
  --vault-border: #e3e6ea;
  --vault-accent: #3b82f6;
  --vault-radius: 8px;
  --vault-font: system-ui, sans-serif;
  --vault-mono: ui-monospace, monospace;
}
```

### Lower-level client

If you want the data without the UI:

```ts
import { createVaultClient } from '@vessel/vault-ui-react';

const vault = createVaultClient('http://localhost:18791', token);
const entries = await vault.tree();
const file = await vault.file('memory/SOUL.md');
const hits = await vault.search('deployment');
```

## License

MIT.
