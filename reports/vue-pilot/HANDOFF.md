# Vue conversion: current state

## Where the work is

| Repo | Location | State |
|---|---|---|
| glass-controls | `afitzgerald/glass-controls` (private), local clone `.build/glass-controls` | `v0.1.0`. Shared row menus, inline menus, confirmations, Refresh button and `tokens.css`; contracts in CI |
| MergeRight | branch `research-liquid-glass-ui` | `web/` builds `ui/vendor/row-menu/` (committed) from glass-controls and `ui/screens/*.vue` |
| Moomux | branch `glass-controls` at `3867ccb`, based on `c0fb2e1` (behind main) | `npm run build` runs Vite (`vite.config.js`, gitignored `ui/vendor/row-menu/`) then esbuild |

Both apps link the package with a `file:` dependency (MergeRight `file:../.build/glass-controls`, Moomux `file:../glass-controls`, so clone it beside the Moomux checkout). When glass-controls goes public, switch both to `github:afitzgerald/glass-controls#vX.Y.Z` and add a MergeRight CI step that rebuilds `web/` and runs `git diff --exit-code ui/vendor/row-menu`.

## Approach

- Vue SFCs on Reka UI directly; plain `<button>` where native suffices. No Nuxt UI, no Tailwind: plain CSS with shared tokens.
- `tokens.css`: popover and control-group roles; solid fallback under reduced transparency, more contrast, forced colors or `:root[data-chrome="solid"]`. Work surfaces (diffs, terminal, forms) never read it.
- Convert top-down: Vue owns the app root and mounts remaining legacy views through one wrapper, instead of adding one adapter per screen.
- Shared behavior is tested once in glass-controls; each app tests its own commands and native integration.

## Results at the checkpoint

| Check | Result |
|---|---|
| glass-controls contracts | 30/30 (15 scenarios × Chromium/WebKit) |
| MergeRight `node --test 'tests/*.test.mjs'` / `npm --prefix web test` | 213/213 / 26/26 |
| Moomux `npm run test:ui` | 362/362 |
| Vendor JS after dropping Nuxt UI | MergeRight 143,393 → 78,143 gzip; Moomux 135,537 → 70,238 gzip |

## Open items

- Nothing sets `data-chrome="solid"` yet; WebViews that do not expose `prefers-reduced-transparency` need a setting or bridge.
- Moomux CSS still on raw blur values: `mac-create.css`, `iphone-sheets.css`, `iphone-editing.css`, `iphone-terminal-type.css`, `iphone-reader-parity.css`, `snippet-reorder.css`.
- Android keyboard/Back behavior from the earlier waves is native host work, unrelated to Vue.
- The Moomux branch must be brought up to Moomux `main` before a PR.

## Quick start

```sh
gh repo clone afitzgerald/glass-controls .build/glass-controls
npm --prefix .build/glass-controls ci && npm --prefix .build/glass-controls test
npm --prefix web ci && npm --prefix web run build
(cd web && npx playwright install chromium webkit && npm test)
node --test 'tests/*.test.mjs'
```
