# Vue conversion and glass-controls: current state

## Where the work is

| Repo | Branch / tag | State |
|---|---|---|
| glass-controls | `afitzgerald/glass-controls` (public), tag `v0.4.0` | Shared Vue controls (row menus, inline menus, confirmations, Refresh button) and `tokens.css`. 72 contracts (Chromium + WebKit) and `catalog.html` |
| MergeRight | `research-liquid-glass-ui` | Vue owns every region, including the detail pane. 3 behind and 37 ahead of `main` |
| Moomux | `glass-controls` | Vue owns every region, including the Changes sheet and desktop Changes window. Up to date with `main` (0 behind) |
| Hunkwork | `afitzgerald/hunkwork`, release `v0.2.0` | Diff stream items may supply `mount(node)` (optionally returning a cleanup) instead of `render()`. Both apps use 0.2.0 |

Both apps depend on `glass-controls@github:afitzgerald/glass-controls#vX.Y.Z`. The repo is public, so CI installs it with `npm ci` and no credentials (npm fetches public GitHub packages over https even though the lockfile records `git+ssh`).

## Approach

- Vue 3 SFCs on Reka UI directly; plain `<button>`/`<dialog>`/popover where native suffices. No Nuxt UI, no Tailwind: plain CSS with shared tokens.
- Vue owns the page root: `App.vue` holds the markup, `main.js` mounts it, then imports `app.js` for the remaining imperative code. Regions read a `shallowReactive` store (`ui/store.js`) and call back through it.
- MergeRight's detail pane keeps its own state (`detail-state.js`, `detail-store.js`, `shared.*`). Diff items with notes mount Vue through Hunkwork's `mount()` (`ui/diff-mount.js`); plain patch rows stay strings for speed. Moomux renders whole patches with `renderPatch` and teleports `DiffContext` into them; its markdown preview keeps an allowlist DOM builder for untrusted content.
- `tokens.css` roles: popover, control-group, sheet. State tokens: `--chrome-focus-width`, `--chrome-focus-offset`, `--chrome-disabled-opacity`. Motion tokens: `--chrome-duration-fast`, `--chrome-duration`, `--chrome-spin-duration`, `--chrome-ease`, `--chrome-ease-spring`, zeroed under reduced motion or `data-motion="reduce"`. v0.4 adds `--chrome-pressed`, `--chrome-hairline`, `--chrome-toolbar-height` (36px), `--chrome-hit-target` (44px), chrome type (`--chrome-font-caption`/`-label`/`-nav`: 11/13/17px) and a `.chrome-scroll-edge` role for a scroller's one sticky header (Moomux sheets use it; MergeRight's inbox has per-group sticky headings, so it does not).
- Solid fallback under reduced transparency, more contrast, forced colors or `:root[data-chrome="solid"]`. `chromePreference(key)` and the classic `chrome-boot.js` set the attribute before first paint. Work surfaces (diffs, terminal, forms content) never read chrome tokens.
- No raw `backdrop-filter` values remain in either app; all read role tokens.
- Shared behavior is tested once in glass-controls; each app tests its own commands and native integration.

## Results

| Check | Result |
|---|---|
| glass-controls contracts | 72/72 |
| MergeRight `node --test 'tests/*.test.mjs'` / `npm --prefix web test` / desktop smoke | 222/222 / 64/64 / 6/6 |
| Moomux `npm run test:ui` | 643/643 after merging `main` (runs reduced motion; `tests/ui-motion.test.mjs` covers the animated path) |
| Vendor JS after dropping Nuxt UI | MergeRight 143,393 → 78,143 gzip; Moomux 135,537 → 70,238 gzip |

## What still builds DOM by hand, and why

- MergeRight: static Hunkwork rows and file headings (hot path), body-level hosts that glass-controls mounts into, inbox search and mention suggestion lists, the attachment viewer, the sandboxed mermaid frame.
- Moomux: the Ghostty/xterm surface and canvases, the iPhone swipe tray (measured mid-gesture, before Vue would render), "Unchanged lines" hosts inside `renderPatch` markup, markdown builders for untrusted content, SFC mount roots.

## Open items

- Still per app on purpose: row radii (5–16px, no common value), selected-row tint (grey vs `Highlight`), focus colour (MergeRight accent vs system accent).
- Native Mac sidebar material: piloted in MergeRight behind the opt-in `native-glass` feature (`cargo tauri build --features native-glass --config src-tauri/tauri.native-glass.conf.json`). It needs `macOSPrivateApi`, which the sandboxed Mac App Store/TestFlight build cannot use, so shipping it means a separate Developer ID/Homebrew build. Not yet verified by eye: screen capture is blocked in the agent sandbox. A shared `--sidebar-fill` token could replace the local `--glass` variable once Moomux tries it.
- Native iPhone tab bar: not built. Tauri has no `UITabBar` API; a pilot would add one through `objc2-ui-kit` (already used in `platform.rs`), send selection to JS and badges to native, hand off the bottom safe area, and hide it in the detail push.
- Moomux flake: `tests/ui-mac-remaining-commands.test.mjs` (“Session menu targets the selected Watch row”) fails about 1 in 16 under load: the delete confirmation sometimes closes before the session row is removed, so a following Archive is accepted (line 74). It passes alone. Not focus-outside dismissal (tried). Repro: copy the file 8 times and run with `--test-concurrency=8`.
- Dependencies: both apps hold every crate, npm package and action for 72 hours (`.npmrc` `min-release-age=3` plus `dependency_age.sh` in CI) and run `audit.sh` (`cargo audit` + `npm audit`) on every change and weekly. `serde_json` 1.0.157 (two advisories) is held until 2026-12-10, then `cargo update -p serde_json` in both and drop its `.cargo/audit.toml` entries. Slimming candidate: MergeRight's 5.5 MB vendored `mermaid.min.js` → `@mermaid-js/tiny` from npm as Moomux does (3.1 MB; no mindmap, architecture or KaTeX).
- Android keyboard/Back behavior is native host work, unrelated to Vue.
- Tauri 2.13 (both apps on 2.12.3): waiting for a stable `tauri-plugin-wdio-webdriver` 2.0. Every 1.5.x pins pre-2.13 Tauri (GTK 0.18 / `tauri-utils` 2.10); only `2.0.0-next.1` supports 2.13. With it, move `gtk` 0.18 → 0.19 (and MergeRight's `libsecret` 0.4 → 0.5), rename MergeRight's tray `icon_as_template` to the `_templated` API (CI denies the deprecation warning), add `TrayIconBuilder::autosave_name`, and bump `@tauri-apps/cli` in the Ubuntu Dockerfiles. Check the Linux code in the `mergeright-release` Colima VM. Gains: wry 0.58.2 macOS/iOS custom-scheme and IPC leak fixes, iOS launch-URL fix, Android predictive back.

## Quick start

```sh
gh repo clone afitzgerald/glass-controls .build/glass-controls
npm --prefix .build/glass-controls ci && npm --prefix .build/glass-controls test
npm --prefix web ci && npm --prefix web run build
(cd web && npx playwright install chromium webkit && CONTRACT_PORT=4250 npm test)
node --test 'tests/*.test.mjs'
cargo tauri build --debug --no-bundle --features desktop-webdriver \
  --config '{"identifier":"com.fitzgeraldweb.mergeright.smoke"}' -- --locked
python3 tests/desktop-smoke.py src-tauri/target/debug/mergeright
```
