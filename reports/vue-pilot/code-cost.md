# Nuxt UI pilot: custom code cost

## Historical desktop measurements

The desktop menu + Refresh pilot added **414 nonblank production lines** with its original fallback paths in place. The old desktop-only cutover calculation projected **+195** versus the original apps. It covered only the menu and Refresh, and it was never applied or tested. The actual cutover also changes phone surfaces and confirmation, so the estimate is a historical comparator.

| Historical wave | Added | Deleted | Net with fallbacks | Estimated net after cutover |
|---|---:|---:|---:|---:|
| Desktop menu vs. original apps | 379 | 23 | +356 | +139 |
| Desktop Refresh vs. desktop menu | 63 | 5 | +58 | +56 |
| **Desktop menu + Refresh** | | | **+414** | **+195** |

Menu host changes were **+55 MergeRight / +86 Moomux**, including the rounded Ghostty mask. The menu cutover estimate put them at **+47 / −123**: MergeRight retained shared phone and detail paths, while Moomux was projected to retire its standalone desktop row-menu renderer. Refresh host changes were **+11 / +12**, with **+35** in shared code; the estimate only removed the two desktop opt-outs. Moomux added 121 menu test lines and 57 Refresh test lines, counted separately. Original menu/Refresh bundle sizes were **358,556 → 359,216 uncompressed bytes**.

## Measured desktop and phone cutover

These figures describe the post-deletion working trees audited for this report.

| Scope | Added vs. original Git | Deleted vs. original Git | Net vs. original Git | Net vs. desktop menu + Refresh |
|---|---:|---:|---:|---:|
| MergeRight host | 273 | 189 | +84 | +18 |
| Moomux host | 380 | 353 | +27 | −71 |
| Shared adapter | 338 | 0 | +338 | +192 |
| Shared theme | 168 | 0 | +168 | +98 |
| Shared and host build | 34 | 0 | +34 | 0 |
| **Handwritten production** | **1,193** | **542** | **+651** | **+237** |

The two-control snapshot to current delta is **844 added / 607 removed**. It combines confirmation, iPhone/Android support for all three controls, and fallback deletion. These changes overlap in `ui/app.js`, command handlers, and the shared modules. The archived desktop host checkpoint to current comparison is **449 added / 621 removed (−172)** including build; it also combines phone work, desktop refinements, and deletions. A phone-only incremental total is unavailable. The 46-line shared phone menu renderer and 17 shared CSS lines for the bottom sheet are identifiable phone-only subsets, already included in the combined total.

Examples of actual deletions: Moomux removed the 190-line Git-baseline `ui/mac-row-menu.js` and 19 lines of session-only styles; both nine-line desktop Refresh host adapters disappeared since the two-control snapshot as their remaining wiring moved into host code. Test changes vs. Git are **+209 MergeRight / +352 Moomux**; the notices add one nonblank line. The matching generated entry copies were **380,222 bytes** per host, up **21,006 uncompressed bytes** from the 359,216-byte desktop menu + Refresh bundle.

## Native HTML confirmation benchmark

The [scratch reference](../../.build/confirm/audit/vanilla/index.html) uses `showModal()`, a `method="dialog"` form, and scoped glass styles. The browser supplies the top layer, blocks the underlying page and parent modal, and handles button activation and Escape. The adapter gives Cancel initial focus, wraps Tab and Shift+Tab between two buttons, restores the trigger when it can still receive focus, and resolves and removes the temporary dialog once. It cancels if the mount is disconnected or its parent modal closes. Its default backdrop policy matches the original Settings account and Moomux confirmations: an outside press leaves the prompt open. The original MergeRight phone PR confirmation is a separate anchored surface that dismisses on outside taps.

The comparable Nuxt surface uses Vue to mount the Nuxt Modal and buttons, and Reka supplies focus trapping and dismissal. The Nuxt adapter handles mounting inside an existing native dialog, safe initial focus, focus restoration, teardown, and window-level Escape interception. The host owns button commands, target and permission rechecks, stale state, async worktree hazards, terminal-input coordination, and user-visible errors. The two dedicated Nuxt confirmation files total **141 JS + 98 CSS** in this audit. The native reference's **68 JS + 73 CSS** cover the exercised two-button surface; they exclude host responsibilities, Nuxt's abort/overlap API, host keyboard capture or terminal bridges, and the anchored presentation expected by MergeRight's phone PR flow.

The native Playwright fixture passed desktop Chromium and WebKit checks for Enter, both Tab directions, backdrop protection, nested Escape, focus return, duplicate activation, mounting failure and parent teardown. iPhone 13/WebKit and Pixel 7/Chromium emulations verified bottom-sheet placement, backdrop protection, touch targets of at least 48 CSS pixels, scrollable long details, cancel/confirm, and focus return. It uses safe-area CSS and dynamic viewport height; hardware safe areas, system Back, screen readers, and app webviews are outside the fixture.

## Moomux confirmation expansion: Forget Computer and Batch actions

**Forget Computer and Batch Delete together add 70 handwritten production lines**: 238 added and 168 removed. The isolated stack is **+765 versus original Git**, up from **+695** in the saved pre-expansion baseline. The earlier **+651** desktop/phone number above describes a different checkpoint.

| Scope | Forget Computer added / removed / net | Batch Delete added / removed / net |
|---|---:|---:|
| Moomux host | 58 / 28 / **+30** | 118 / 132 / **−14** |
| Shared adapter | 0 / 0 / 0 | 38 / 8 / **+30** |
| Shared theme | 0 / 0 / 0 | 24 / 0 / **+24** |
| Build | 0 / 0 / 0 | 0 / 0 / 0 |
| **Handwritten production** | **58 / 28 / +30** | **180 / 140 / +40** |
| Tests (separate) | 91 / 3 / **+88** | 146 / 30 / **+116** |
| Generated entry, uncompressed | 0 bytes | **+1,804 bytes** |

Forget uses the existing confirmation adapter and leaves Rename as a separate input form. Batch removes 46 lines of phone confirmation CSS and moves the review list, pending buttons, status, and error presentation into the shared adapter. Those shared additions are charged once to Batch; neither patch extracts production code used only in common by the two flows. The patch migrates batch Delete on desktop, iPhone, and Android. Batch File keeps its folder picker, and Park and flag actions keep their existing direct execution. The generated entry grows from **380,222 to 382,026 bytes** once across both hosts.

Counts come from replaying [`moomux-forget.patch`](moomux-forget.patch) and then [`moomux-batch-confirm.patch`](moomux-batch-confirm.patch) against the saved baseline. This order accounts for the two patches editing some of the same styles. Shared Batch changes come from the frozen sources and bundle immediately before the next reuse wave. The prior mobile controls, including Moomux’s Android row-menu Back bridge, are in the expansion baseline; Batch's use of that bridge is charged to Batch. The concurrent phone Pull Refresh busy-state cleanup (**8 added / 11 removed** in Moomux host code) and MergeRight inbox-menu test tweak (**2 added / 1 removed**) are excluded. The later MergeRight detail and Moomux snippets changes are a separate wave.

## Reproduce

From the MergeRight root, run:

```sh
python3 pilots/row-menu/code-cost.py .build/moomux
```

This compares the current MergeRight and Moomux worktrees against Git baselines `29d6c2d07846ce781ff81d7b9c363eaea2e2f808` and `c0fb2e132d483b94e3e36047a27bf1c0c180efd8`. It includes tracked additions and removals, pending edits, and untracked handwritten source. Missing live files count as zero; merging code into an existing module is measured by the actual per-file additions and deletions.

For archived wave comparisons and the old estimate:

```sh
python3 pilots/row-menu/code-cost.py .build/moomux \
  --pre-confirm .build/confirm/audit/pre-confirm \
  --desktop-hosts .build/confirm/audit/desktop-hosts \
  --historical
```

Each optional snapshot has sparse `mr/` and `mx/` overlays, with file paths relative to the app root. Unlisted paths read from the corresponding Git baseline; a `.deleted` file listing baseline paths one per line represents snapshot deletions. The earlier [`moomux.patch`](moomux.patch), [`ghostty-rounded-occlusion.patch`](ghostty-rounded-occlusion.patch), and [`moomux-toolbar-refresh.patch`](moomux-toolbar-refresh.patch) belong to the historical fallback-enabled tree.

For the isolated Moomux expansion:

```sh
python3 pilots/row-menu/code-cost.py .build/moomux \
  --expansion .build/expansion/baseline \
  --expansion-context .build/expansion/audit/prior \
  --expansion-patch-result .build/reuse/baseline
```

The patch audit verifies both host patches apply to their respective preimages and checks their nonblank net changes. It reads `confirm-action.js`, `confirm-action.css`, and `artifact.js` from the archived result directory. Host/test additions and deletions follow the patch hunks; the shared source counts compare the two snapshots. To inspect live edits instead, omit `--expansion-patch-result`; optionally add `--expansion-flows <file.json>` to assign file or edit IDs to a flow. Stale IDs cause an error.

Counts are nonblank physical lines, including comments and handwritten config. A changed line counts as one addition and one deletion; a move across files is counted in both files. Tests, notices, lockfiles, vendored/generated files, copied patches, reports, and the native fixture are excluded from production LOC. The script prints per-file source fingerprints and separate tests and notices totals.

To run the native reference, serve `.build/confirm/audit/vanilla` with `python3 -m http.server 8765 --bind 127.0.0.1 --directory .build/confirm/audit/vanilla`. Open `http://127.0.0.1:8765/` or run `node .build/confirm/audit/vanilla/check.cjs` with Playwright installed. Set `WEBKIT=1` to use WebKit and `PHONE=1` to emulate iPhone or Pixel for the selected engine.
