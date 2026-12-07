# Nuxt UI adoption pilot

## What is being evaluated

The next wave targets two larger workflows: **MergeRight’s Linear ticket tab** and **Moomux’s Computers management screen**. For the ticket tab, verify that a draft survives a refresh and an edit never goes to a ticket that replaced it. For Computers, verify that duplicate display names still resolve to the correct endpoint and a rejected switch leaves the current connection usable. Measure both against the four-view SFC checkpoint; distinguish installed Android Back/keyboard results from browser emulation.

The first waves tested **Nuxt UI as a component dependency in vanilla-JavaScript screens**. Vue render functions instantiated Nuxt controls, but those results do not tell us what it is like to author a screen in Vue. The source counts and test results below should be read in that context.

The Vue authoring experiment has a different boundary: convert the shared controls to `.vue` files and replace two complete existing workflows, MergeRight's Saved Filters manager and Moomux's snippet editor, with single-file components. Each screen should own its template, editable state, events, and feedback. The host should provide application data, persistence and commands. Count both new SFCs and remaining host code against the screens they replace; separately compare the same shared controls written with templates versus render functions. The SFC pilot has not passed until the packaged app entry points exercise those screens.

**Pre-SFC verification baseline:** a fresh Moomux [replay](vue-pilot/replay.md) at `c0fb2e1` plus the pilot patches passed **357/357** UI tests after fixing the phone row layout check and restoring session Details in wide layouts with an attached terminal. This verifies the JavaScript-hosted pilot, not the forthcoming SFC screens.

The four shared controls now have project-authored templates: [RowMenu.vue](vue-pilot/RowMenu.vue), [PhoneRowMenu.vue](vue-pilot/PhoneRowMenu.vue), [ConfirmAction.vue](vue-pilot/ConfirmAction.vue), and [ToolbarRefresh.vue](vue-pilot/ToolbarRefresh.vue). They passed the same 28 Chromium/WebKit contract runs as the render-function versions.

In the first [SFC source audit](vue-pilot/vue-cost.md), the screen logic itself got shorter: Saved Filters had **49 fewer script lines**, SnippetEditor **61 fewer**. Including templates, styles and remaining host adapters, the two screens measured **+47** and **+8** net nonblank production lines, respectively. The shared controls measured **+152**, and build configuration **+38**, for **+245** across this authoring iteration. These counts include SFC markup and retain compatibility with the other JavaScript-hosted screens; they are not a measure of development time.

The normal builds load the compiled [Saved Filters](../ui/screens/SavedFilters.vue) and [Snippet Editor](../.build/moomux/ui/screens/SnippetEditor.vue) entries. Each app ships only its own screen and one Vue runtime. Relative to the pre-SFC build, frontend assets grew **9,580 gzip bytes** in MergeRight and **3,303 gzip bytes** in Moomux. MergeRight's Tauri setup embeds all of `ui/`, including the SFC source; the runtime-only increase is 5,401 gzip bytes. See the [asset audit](vue-pilot/vue-assets.md) and [portable Moomux screen patch](vue-pilot/moomux-vue-snippets.patch). A clean Moomux replay reproduced all eight packaged frontend assets byte for byte.

**Saved Filters passed in the macOS app and iPhone simulator** using fixture accounts. The list and editor supported create, edit, delete, keyboard reorder, focus restoration, and errors on rejected saves and moves. Browser fixtures also verified mouse/touch reordering, scrolling near the edge and cancelling a drag. The legacy screen renderer is gone; query suggestions, search syntax and persistence are host integrations. [Desktop capture](../.build/filters.png).

**Snippet Editor passed in packaged macOS WKWebView and the iPhone simulator.** With disposable data, both flows edited and reordered snippets, cancelled Restore Defaults, saved and reopened with the same order. On Mac, focus returned to the Snippets button; on iPhone, typing immediately after Done or swipe dismissal reached the same terminal without an extra tap or reattachment during editing. [Mac prompt editor](../.build/snips-mac.png) · [iPhone terminal editor](../.build/snips-ios.png).

The next two Vue views test different responsibilities. MergeRight’s **PR label picker** needs search, pending writes, error recovery, and correct behavior when the selected PR changes. Moomux’s **Recent Messages** needs reactive history, expiry of transient notices, and coordination with the native terminal. Evaluate both through their existing entry points, including phone paths, and compare with the first SFC build rather than charging either view for the original Vue runtime.

Both [PrLabelPicker.vue](../ui/screens/PrLabelPicker.vue) and [RecentMessages.vue](../.build/moomux/ui/screens/RecentMessages.vue) are included in their respective production frontend builds. The two-view wave measured **+66 net nonblank production lines**. Packaged frontend size increased by **4,504 gzip bytes in MergeRight** and **1,278 in Moomux**; neither app ships the other's view or an additional Vue runtime. Clean replay matched Moomux's working build byte for byte. The build verification run passed 28 shared contract runs, 218 MergeRight unit tests, and 15 focused Moomux browser tests. See the [asset audit](vue-pilot/vue-assets.md) for the measurement scope.

**Recent Messages** preserves the 50-message session history, pending notices and six-second expiry. The view passed a packaged macOS WKWebView/Ghostty smoke check under CSP, including native notice mirroring and pane restoration. The [Moomux patch](vue-pilot/moomux-vue-notices.patch) measured **+15 net nonblank source lines**, excluding tests; 360 Moomux tests passed across resumed runs and targeted reruns. [History capture](../.build/msgs.png).

**PR Label Picker** uses the same SFC for the desktop popover, standalone Mac label window and mobile sheet. The old renderer is gone. Packaged macOS and iOS demo runs exercised label creation/application, Escape and focus restoration on Mac, and drag-to-collapse/dismiss on iPhone. The picker passed twelve Chromium/WebKit checks as well as the MergeRight unit suite. The screen and adapters went from 287 to 333 nonblank source lines (**+46**); no live PR was modified. [Mac](../.build/labels.png) · [iOS](../.build/labels-ios.png).

**Scope from the first experiment:** row actions, toolbar Refresh, and confirmations across desktop, iOS, and Android in both apps. The initial desktop results below are a baseline; they do not establish mobile adoption or final code savings.

**Cutover criterion:** each covered flow must use the shared component as its sole renderer. Remove the pilot opt-out switches, old rendering branches and unused styles, then count the actual source diff. Preserve accessible solid materials, platform-specific gestures, validation and cancellation. A failed confirmation must never authorize an action. Compare against the original repository revisions rather than shipping both versions to enable A/B testing.

**First post-deletion measurement:** the [source audit](vue-pilot/code-cost.md) found 1,193 nonblank handwritten production lines added and 542 deleted, for **+651 net** across three controls and both apps. Of that net, 84 lines are in MergeRight, 27 in Moomux, and 540 in shared components, styles and build integration. This snapshot covers desktop and phone together; subsequent fixes may change it. The tables under “Initial desktop results” and “Second-control decision” describe the earlier, narrower experiment.

| Decision | Experiment | Evidence to keep |
|---|---|---|
| Can MergeRight adopt one Vue control? | Package a Nuxt UI menu locally. Invoke actions from a desktop inbox row and through the existing phone row gesture. | Packaged builds, asset sizes, keyboard selection, touch selection and dismissal. |
| Can it look like our apps? | Theme the panel and highlighted item for pointer and touch; retain the phone row preview and an opaque variant. | Light/dark and reduced-transparency examples, edge placement, safe-area clearance and focus after dismissal. |
| Can Moomux reuse it? | Use the same built controls for session actions and Refresh via each device’s normal UI. Keep terminal and native-pane coordination in Moomux. | Compare with existing desktop and phone behavior; exercise xterm and native Ghostty where supported. |
| Is it worth adopting? | Measure per-app code removed/added, shared implementation and shipped bytes, including the phone paths. | Count shared code once. Identify which original desktop **and phone** renderers could actually be retired, and which gesture or native handling must remain. |

## What the pilot changes

The pilot uses [Nuxt UI’s dropdown](https://ui.nuxt.com/docs/components/dropdown-menu) with a virtual anchor at the row’s context-menu point. A keyboard invocation anchors to the row instead. Vue mounts the menu only; each app still owns its rows, commands and shortcuts. The menu runs locally without a Nuxt server or CDN. It is a WebView rendition of the material, not an AppKit menu.

The two apps put different constraints on the same component. MergeRight must check that the PR is still eligible before approving. Moomux must resolve commands against the latest session after a Watch update; a session moving is fine, a changed command or removed session is not. A folder submenu also introduces a second rectangle where the native terminal must yield mouse input. These are reasons to keep an app-specific adapter even if the component is shared.

## Reproduce the comparison

1. In `pilots/row-menu`, run `npm ci` and `npm run build`. Vite emits `ui/vendor/row-menu/menu.js`; MergeRight’s usual Tauri build embeds that directory. It does not rebundle the rest of the app.
2. The working Moomux trial lives in `.build/moomux`, a separate worktree at `c0fb2e1`. In a fresh Moomux worktree at that revision, use `git apply` on [`moomux.patch`](vue-pilot/moomux.patch) and then [`ghostty-rounded-occlusion.patch`](vue-pilot/ghostty-rounded-occlusion.patch). Copy `menu.js` and `LICENSE.md` from MergeRight’s `ui/vendor/row-menu/` into the same path in Moomux. Then run `npm ci` and `npm run build`. Rebuild the native Ghostty library before bundling the macOS app.
3. In each desktop app, right-click a PR or session row. Also focus a row and press Shift+F10. Use the arrow keys and Enter; reopen and press Escape. Confirm a selection acts on the correct row and Escape returns to it. Try a row near the bottom of the window and compare light, dark and reduced-transparency appearances.

## Initial desktop results

**MergeRight passed in the rebuilt macOS demo.** In WKWebView, keyboard invocation focused the first item, arrows and Enter selected a command, and Escape returned focus to the row without also closing Find in Diff. The menu stayed inside a 1280 × 820 window when anchored one pixel from the bottom-right corner. Disabling the component or making it unavailable left the existing menu usable. All 217 UI tests and the desktop smoke suite passed. The macOS driver dispatched `contextmenu` directly for the pointer path; it drove the keyboard path with WebDriver actions. Captures: [light](../.build/sol-mr/mr-light.png) and [dark](../.build/sol-mr/mr-dark.png).

**Moomux passed the browser interaction checks.** The existing suite passed 346 tests during integration. Targeted tests on the shared component covered a moved or removed session, Escape from the Folder submenu, both native-occlusion rectangles via a mock bridge, and the opaque fallback. Captures: [glass](../.build/sol-menu/moomux-glass.png) and [reduced transparency](../.build/sol-menu/moomux-reduced.png).

**Cost:** the shared module is approximately 358 KB before compression and includes its own Vue runtime. MergeRight loads it separately from inbox startup; Moomux’s pilot includes it in the esbuild bundle. Reusing the same module for more controls would amortize the runtime cost. The pilot favors scoped menu styles over a global Tailwind reset.

**Moomux passed native hit testing with both renderers.** In the packaged macOS frontend, the menu and Folder submenu stayed within the window. An AppKit click on **New Folder…** reached the submenu over Ghostty; terminal input resumed after dismissal in both Ghostty and xterm. Native testing also exposed two differences the mock could not show: after opening Folder with the mouse, Escape lost focus; and Ghostty's rectangular cutout left small dark squares outside the rounded corners. Captures: [Ghostty](../.build/sol-mx/native-folder.png) and [xterm](../.build/sol-mx/web-folder.png).

The mouse-opened submenu focus fix passed an actual macOS retest over both renderers. The first Escape closes Folder and focuses its parent menu item; the second closes the menu and focuses the invoking row. The shared layer owns this correction.

**Rounded Ghostty cutouts:** The shared row menu now reports its computed radius for each panel. Ghostty rounds the cutout before intersecting it with the terminal, so an overlap at the sidebar edge does not create a new corner. In the locally installed macOS bundle, all four sampled outside-corner pixels matched the unobstructed Ghostty pane and **New Folder…** remained clickable. The radius came from the normal menu code. This adds **15 net custom source lines**: 3 shared JavaScript and 12 Moomux Swift. [Installed Ghostty capture](../.build/sol-mx/radius-installed.png).

**Combined Moomux build:** AppKit Space on the pilot Refresh button issued a core configuration request. Ghostty became first responder again, and the next key reached its attached terminal without a click. In the same app, the header beside Refresh handled a left mouse-down as a drag-region event; the Refresh button did not. Injected drags did not move the 1040 × 680 window, so actual window movement remains unverified.

**Combined MergeRight build:** Clicking Refresh in the macOS demo issued one sync, updated the timestamp and returned the button to its ready state. The adjacent title remained a drag region. Refresh had a visible keyboard focus ring, but trusted Space/Enter activation was not verified in this app: macOS denied native key injection, and synthetic keys activated neither the original nor the replacement button. [Native Refresh capture](../.build/sol-mr/mr-refresh.png).

## Second-control decision

The one-menu build measured **358,303 bytes** before compression. Use it as a reference rather than counting the Vue runtime twice. For a second control, compare the candidate build against a menu-only build from the same dependencies and minifier. Record the incremental bytes, which interactions the component supplies, and what each host still owns. A shared style alone does not justify a shared JavaScript component. A successful second control should have a single implementation, work on a normal user path in each app, and preserve the apps’ keyboard and window behavior.

**Refresh bundle result:** both desktop toolbars consumed Nuxt UI’s `UButton` from the existing menu artifact. Matched builds put the second control at **+660 bytes raw / +276 bytes gzip** for the shared module. Including host wiring, Moomux’s shipped JS and CSS grew **1,232 bytes raw / 365 bytes gzip**. The browser fixtures exercised mouse and keyboard activation, duplicate-click prevention, dispatch and fallback under both apps’ content-security policies. The separate [Refresh patch](vue-pilot/moomux-toolbar-refresh.patch) applies to Moomux after its menu patch. Captures: [MergeRight](../.build/sol-second/mr-refresh.png) and [Moomux](../.build/sol-second/mx-refresh.png).

**Count the custom code we'd still maintain.** Show each app's command wiring and integration code separately from shared component, theme, and build code. Compare two outcomes: the actual pilot with the original controls available as fallbacks, and a separately labelled cutover estimate that removes only code no other path uses. For example, MergeRight’s phone gestures remain necessary even if its desktop menu moves to Nuxt UI. Count the shared source once; report generated bundle bytes separately. Alongside the line counts, identify who owns keyboard navigation, focus restoration, positioning and native hit testing after adoption.

### Does adoption reduce the code we maintain?

**No, for these two controls in the existing vanilla-JS apps.** The menu could shrink the *consumer apps* by an estimated 76 lines combined, but would increase the total production source we own by 139 lines. The final Refresh button adds another 56 lines even in the cutover estimate, without retiring any demonstrated interaction logic.

| Net nonblank handwritten production lines vs. the original apps | Pilot with fallbacks | Estimated after retiring redundant paths |
|---|---:|---:|
| MergeRight menu integration | +55 | +47 |
| Moomux menu integration, including native mask | +86 | −123 |
| Shared menu, CSS and build code; Moomux license packaging | +215 | +215 |
| **Menu, both apps and shared code** | **+356** | **+139** |
| Refresh button, incremental | +58 | +56 |
| **Both controls** | **+414** | **+195** |

These figures are from the final combined pilot, not a claim that a cutover has shipped. The estimate retires Moomux’s old session menu, retains MergeRight’s phone and detail menus, and counts the shared implementation once. Tests, generated JS, licenses and lockfiles are excluded. The menu adds 121 Moomux test lines; Refresh adds 57. The [counting notes and reproducible script](vue-pilot/code-cost.md) document paths and assumptions.

**Why the controls differ.** The menu transfers keyboard traversal, item rendering and placement to Nuxt UI/Reka. The apps still own command validation and dispatch; the shared layer handles focus corrections and reports visible bounds to Ghostty. For Refresh, a native HTML button already handles keyboard activation. Replacing it kept the existing command, shortcuts, busy state and layout, and added Vue integration. On custom-code reduction alone, keep Refresh as plain HTML and share its styling. Consider a complex menu on its accessibility or consistency merits rather than projected line savings.

## Third control: confirmations on desktop and phone

This experiment asks whether repeated dialog flows can retire more consumer code than a button. The component owns presentation, keyboard focus, dismissal and reporting a decision. The caller owns the target, explanatory text, permission checks and side effect. A cancelled dialog must never run the command; accepting a dialog must not run it twice. An async worktree hazard check, a change in account identity or a protected session is product behavior, not a line-saving opportunity.

Moomux's [confirmation patch](vue-pilot/moomux-confirmations.patch) uses the shared decision UI for Delete Session and Delete Folder on desktop and phone, and Stop Agent on iPhone and Android. Pending, error and worktree-check states remain with the host. The delete fixtures sent no mutation when the shared export was unavailable.

In the packaged macOS WKWebView, Escape and Cancel sent no request to the disposable core. Confirm sent exactly one request; the fixture error appeared, and Ghostty accepted keyboard input after dismissal. [Native capture](../.build/confirm/mx/wk-session.png).

### Expansion: Forget Computer and Batch Delete

Use the three-control build as the baseline. At the start of this expansion it measured **+695 handwritten production lines** versus the original repos, including mobile changes since the first +651 snapshot. Forget Computer is the simple reuse case: ask once for the named computer, remove it only after acceptance, and keep Rename as an editable form. Batch Delete is the complex case: list the selected sessions and their worktree risks, identify skipped protected sessions, recheck before the first write, and report partial failures by session. The existing batch filing form and actions that do not ask for confirmation need no new destructive prompt.

For each migration, record host source added and removed and any change in shared source or bundle size. Attribute an extension for batch risk lists to Batch Delete rather than charging both flows for it.

**Forget Computer:** the iPhone and Android actions now use the existing shared confirmation, with no shared adapter or component changes. Desktop has no Forget command. Rename still uses its text-entry form. The [Forget patch](vue-pilot/moomux-forget.patch) added 58 and deleted 28 production lines in the standalone count. The old Forget prompt reused much of Rename’s form; the new call site handles focus when a row disappears, duplicate activation, stale endpoints, and pending disconnect/switch. Thirteen targeted fixture cases passed; native Android system Back was not exercised in that run.

The [Batch Delete patch](vue-pilot/moomux-batch-confirm.patch) follows the Forget patch. It removed **14 net Moomux host lines** (118 added, 132 deleted) and added **54 net shared lines** (62 added, 8 deleted), or **+40 production lines** overall. The shared additions support the scrollable worktree hazard list and pending-state behavior; the bundle grew 543 bytes gzipped. Eight batch fixture scenarios passed across desktop and phone, plus 27 related Moomux and 127 MergeRight checks. Cancel has initial focus, stale and protected targets are rechecked before mutation, and a partial failure is reported while the other deletes continue. The [macOS](../.build/expansion/batch/mac.png), [iPhone](../.build/expansion/batch/iphone.png), and [Android](../.build/expansion/batch/android.png) captures are fixture evidence.

Replaying Forget and Batch in order adds 238 production lines and removes 168: **+70 combined**, bringing this isolated patch stack to **+765 vs. original Git**. This excludes subsequent PR-detail and snippet changes.

### Further reuse: PR details and snippets

MergeRight's PR-title and changed-file menus now reuse the shared menus without a fallback. Desktop exposes Copy Title, Copy path, Bookmark / Remove bookmark, and Open in browser; phones retain their title actions. No shared component change was required. The host diff was 158 physical lines added and 110 removed (**+48**, including blanks; unlike the audit's nonblank counts). The 223 Node UI tests and three platform fixture flows passed, including rejection of stale targets and touch selection after release. Mobile validation used Safari on an iOS simulator and an Android app WebView with a stubbed engine. [Desktop file menu](../.build/reuse/mr/desktop-file.png) · [iOS title](../.build/reuse/mr/ios-touch.png) · [Android title](../.build/reuse/mr/android-title.png).

Moomux's [snippet patch](vue-pilot/moomux-snippets.patch) migrated the prompt action menu and both Restore Defaults confirmations. Prompt restore clears only prompt snippets; terminal restore reinstates the nine terminal defaults. Single-item deletion remains immediate. The terminal accessory continues to own its keyboard-aware paste and submit flow. Seventeen Chromium and twelve WebKit tests passed against the packed entry point; installed mobile keyboards were not tested. No shared component extension was needed for the conversions. The host grew 68 production lines and 496 gzip bytes across its packed JS, CSS and HTML. Repeated opens in WebKit surfaced a caught error during this testing; it is a candidate for a **single shared regression test**.

### What we can test once

**Moomux phone computer selector:** the [chooser patch](vue-pilot/moomux-computer-menu.patch) moved the iPhone and Android quick-switch menu to the existing shared component. No shared JS or CSS was added. Host source changed by **+75 / −46 nonblank lines (+29)**; the integration checks cover endpoint identity, selected state, pending-switch rejection, Manage Computers, focus return and the Back bridge. Thirty-four Moomux browser tests passed. Installed Android Back and hardware safe areas were not verified for this picker. [Phone capture](../.build/hosts.png).

**Moomux Inspector Copy Link** is a case where reuse reduced both implementation and test scope. The [Inspector patch](vue-pilot/moomux-inspector-menu.patch) uses the sidebar's existing menu instance; the shared bundle is unchanged. Removing the Inspector's old menu and CSS saved **27 net handwritten production lines** and **1,065 raw / 81 gzip bytes** in packed JS and CSS. Fifteen targeted checks passed. Host checks cover copying the invoked Ticket or PR, stale Watch updates, focus restoration, and clearing Ghostty occlusion on navigation. WebKit exercised the Mac flow under the app CSP and the existing iPhone link flow. The full Moomux UI suite finished at **355 passed, 2 failed**. Both failures reproduced before the Inspector patch: iPhone portrait row width and opening session Details at 844 px.

The unit of reuse is a behavior, not a screen. Write the mouse-opened submenu Escape regression once against the shipped component and run it on the supported browser engines. Adding a new menu consumer should not require another copy of that traversal test.

| Shared component tests | App integration tests |
|---|---|
| Opening a menu, traversing its items, closing its submenu first, and restoring focus | Copy Link copies the Inspector link that was invoked; a reordered or removed session does not receive another session’s action. |
| Cancel is the safe initial focus, a nested confirmation consumes Escape, and a decision resolves once | Cancelling Delete sends no RPC; accepting sends the correct request for the still-eligible target. |
| The enabled Refresh button activates its handler; the disabled button does not | Moomux refreshes its watch once and hands input back to Ghostty. MergeRight updates its sync state and leaves title-bar dragging usable. |

Keep installed-app coverage for what the browser fixture cannot observe: native overlays, the software keyboard, system Back, and terminal input. Track unique component scenarios separately from the number of engine and device runs. No test-maintenance savings are claimed merely because both apps import the same bundle.

The [shared browser contract suite](https://github.com/afitzgerald/glass-controls#contracts) builds the production component entry and runs **14 scenarios** in Chromium and WebKit (**28 runs**). It checks uncaught page errors and `console.error` as well as final UI state. That distinction caught the menu reference error that snippet action tests missed even though their commands completed. It now lives in glass-controls; run `npm test` there.

**Integrated result: 28/28 passed.** Both menu adapters now wait for Vue to finish updating before looking up the panel. The inline adapter initializes focus once per panel. The two host artifacts were byte-identical, and a native WKWebView fixture opened the menus 24 times across the artifacts without a logged or uncaught error. This fix covers all consumers of the corresponding adapters.

Compare the expanded build with the **menu + Refresh** baseline, then compare the shared dialog with a native HTML `<dialog>` implementing the same interaction. Separate measured changes in the two apps from reference-only code. Exercise dialogs opened from within another modal as well as the main window: rendering above a page does not guarantee rendering above a native dialog in the top layer.

**MergeRight confirmation cutover:** Close PR, draft/ready transitions, Update branch, auto-merge, verified job reruns and account removal use the shared decision UI on desktop and phone. Legacy confirmation renderers were removed. This change added 116 and deleted 126 production lines in MergeRight (**−10 net host lines**), separately from the cost of implementing the shared component. Close PR and account removal passed in the macOS demo and iPhone simulator, including keyboard/backdrop dismissal, focus restoration and the Settings safe area. All 222 UI tests passed in that run. [Mac Close PR](../.build/confirm/mr/mac-close.png) · [iPhone Close PR](../.build/confirm/mr/phone-close.png) · [iPhone sign-out](../.build/confirm/mr/phone-signout.png).

### Mobile extension: exercise all three controls

| Control | Phone acceptance check |
|---|---|
| Row actions | Open through the phone's usual gesture or action button; show actions for the intended row, retain any row preview, and dismiss without triggering a row action. Check reachability near both screen edges. |
| Refresh | Invoke the same refresh command from the phone UI; preserve busy state, existing gestures, and terminal input. Do not add a second command just to expose the shared button. |
| Confirmation | Verify Cancel, Back/Escape where supported, and explicit acceptance against disposable fixtures. Keep the safe default, readable text at larger sizes, touch targets, and access to every action with the keyboard visible. |

Record iOS and Android results separately. A touch-enabled browser fixture can verify dispatch and layout, but it does not verify iOS native terminal stacking, Android system Back, or the installed WebView. The earlier cost table describes the desktop wave only; count newly shared phone behavior once across platforms.

| Installed-app evidence | iPhone Simulator | Android |
|---|---|---|
| MergeRight inbox row menu and Refresh | Long-press preview, Copy URL, swipes, Refresh tap and pull-to-refresh passed. [Menu](../.build/mobile-pilot/mr/ios-menu2.png) | APK built. Emulator package-service failures prevented installation in this run. |
| Moomux session row menu and Refresh | Pinned the intended session, refreshed through List options and pull-to-refresh, then echoed input in native Ghostty. [Menu](../.build/mobile-pilot/mx/ios-native-menu.png) · [Ghostty](../.build/mobile-pilot/mx/ios-native-ghostty.png) | APK built and installed. Browser checks passed; recurring emulator system failures prevented installed-app verification of system Back. |
