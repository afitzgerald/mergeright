# Interface

The interface is Vue 3 on [Reka UI](https://reka-ui.com) with plain CSS. Vite builds `ui/` into `web/dist/`, which Tauri embeds (`npm --prefix web run build`).

## Structure

- `ui/App.vue` holds the page. `ui/main.js` mounts it, then imports `ui/app.js` for startup, native bridges and the code that still builds DOM by hand.
- Regions are components in `ui/components/`. They read a `shallowReactive` store (`ui/store.js`) and call back through it.
- The pull request detail pane keeps its own state (`ui/detail-state.js`, `ui/detail-store.js`). `ui/detail.js` coordinates it, with commands, events, gestures, menus and models in `ui/detail-*.js`.
- Diffs are streamed by the vendored Hunkwork. Plain patch rows stay strings for speed. Rows with notes (thread cards, inline composers, file comments, outdated comments and context gaps) mount Vue through Hunkwork's `mount()` (`ui/diff-mount.js`), so drafts survive scrolling and repaints.
- Pure logic stays in plain JavaScript modules, so `node --test` can import it without Vue.

## Design system

Shared chrome comes from [glass-controls](https://github.com/afitzgerald/glass-controls), which Moomux also uses: row menus, confirmations, the toolbar Refresh button and `tokens.css`, plus the plain-JS behaviours: pane dividers, sheet grab handles, drawer dismissal, `v-modal-dialog`, pull to refresh, the iOS status-bar tap and the pointer mark on selects. On Android it also supplies Back (`MainActivity` asks `window.mergerightAndroidBack()` before the WebView history, which closes a menu or cancels the top sheet) and the select interception behind `SelectSheet.vue`, which replaces the native `<select>` popup. On desktop, `glass-selects` on the body turns on glass-controls `select.css`: where the engine has `appearance: base-select` (Chromium 135+, WebKit 27), a select opens the glass popover instead of the engine's popup. [liquid-glass.md](liquid-glass.md) explains the design rule behind it: glass for the controls that say where people can go and what they can do, and an opaque background for what they read or edit.

- **Roles:** popover (menus), control group (toolbars, tab bars) and sheet (dialogs, phone sheets). Each role is a set of `--popover-*`, `--control-group-*` and `--sheet-*` variables.
- **Shared values:** pressed fill, hairlines, toolbar and touch sizes, chrome type sizes, focus and disabled states, and motion durations and easing (`--chrome-*`).
- **Phone pieces:** grouped lists, the search field, the floating tab bar (`.chrome-tab-bar`, minimized while the inbox scrolls down), toolbar buttons (`.chrome-glass-button`) and sheet grabbers (`.chrome-grabber`).
- **Transparency levels:** Settings offers Default, More opaque (`tinted`) and Solid (`<html data-chrome>`, set before first paint by `chrome-boot.js`). Solid also applies under Reduce Transparency, more contrast and forced colours, and Linux starts solid because WebKitGTK blurs slowly. `chromePreference` in `ui/settings.js` and every `chrome-boot.js` tag pass the same fallback.
- **System Reduce Transparency:** while it is on, the chrome is solid whatever the Transparency level, the saved level stays as it is, and Settings says so under the picker (`ui/system-transparency.js`).

  | Mac, iPhone | Windows | Android | Linux |
  | --- | --- | --- | --- |
  | WebKit has no `prefers-reduced-transparency`, so `src-tauri/src/reduce_transparency.m` sets `<html data-transparency="reduce">` in every web view and updates it when the setting changes | Chromium reads Windows' Transparency effects through the media query | None: Android has no Reduce Transparency setting | None: GNOME has no such setting. Linux starts solid anyway |
- **Dynamic Type:** on iOS, `ui/public/type-boot.js` sets `<html data-chrome-type="dynamic">` before first paint, so chrome text and touch sizes follow the system text size up to the largest standard size, where system bars stop growing too (`ui/app.css` caps the tokens). The body keeps 13px at the default size.
- **Reduced motion:** durations become `0s` under Reduce Motion.
- Content that people read or edit (diffs, conversations, forms) keeps its own opaque surfaces and never reads chrome tokens. Use a role variable rather than a raw `backdrop-filter`.
- glass-controls tests its controls and behaviours itself. MergeRight tests its own commands and native integration.

To change a shared value, release glass-controls and move the tag in `web/package.json`.

## Still built by hand, and why

- Static Hunkwork rows and file headings, the hot path.
- Hosts on `document.body` that glass-controls mounts into.
- Inbox search and mention suggestions, which are positioned against a text field.
- The attachment viewer.
- The sandboxed Mermaid frame (`ui/mermaid-frame.html`), which runs the npm "tiny" Mermaid build: no mindmap or architecture diagrams and no KaTeX.

## Opt-in pilots

Both are off by default.

- **Native Mac sidebar material.** Build with `cargo tauri build --features native-glass --config src-tauri/tauri.native-glass.conf.json`. The window turns transparent and the sidebar shows the system material. The solid fallback turns it opaque. It needs macOS private API, so App Store and TestFlight builds must leave it off.
- **Native iPhone tab bar.** Launch with `--native-tabs` (Edit Scheme → Run → Arguments, like `--demo`). `BottomTabs.vue` sends the tabs, badges and selection to a `mergeright_tabs` message handler, and `Platform.swift` draws a system `UITabBar`. Before shipping, it still needs a full-width layout, updates on rotation and Dynamic Type, hiding for keyboards and sheets, VoiceOver labels and tests.

## Testing

See [Build and test](../CONTRIBUTING.md#build-and-test) for setup, a focused run and
the full checks. Set `CONTRACT_PORT` to a free port when running multiple worktrees.

CI runs one Ubuntu job per Playwright project. Chromium covers the rendering engine used by WebView2 and Android WebView. WebKit covers WKWebView and WebKitGTK. Within each engine, [platform profiles](../web/contracts/platforms.js) select the Mac, Windows, Ubuntu, iPhone and Android layouts through the user agent, viewport and touch settings.

The [inbox smoke test](../web/contracts/built-app.spec.js) serves the same `web/dist/` files that Tauri embeds. It stubs the Tauri bridge and switches buckets on all five profiles. The component contracts load individual Vue files from the Vite development server.

To check a shared case on all five profiles in both engines, run the file against
the current build. Add `--project=webkit` or `--project=chromium` to isolate a rendering issue.

```sh
CONTRACT_PORT=4250 npm --prefix web run test:contracts -- built-app.spec.js
```

Screenshots for review come from local runs. See [CONTRIBUTING.md](../CONTRIBUTING.md#screenshots-for-ui-changes).

The desktop smoke suite in [development.md](development.md#desktop-ui-smoke-tests) drives the built app.
