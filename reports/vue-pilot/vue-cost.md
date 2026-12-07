# Vue SFC pilot: handwritten source cost

The starting point is the pilot after the Moomux phone computer chooser, frozen in `.build/vue/baseline/`. It already uses Vue and Nuxt UI for four shared controls. This audit has two comparisons:

- **Existing shared controls:** render functions versus `.vue` templates for the desktop row/submenu, inline phone row menu, confirmation/review sheet, and toolbar Refresh. Include their shared mounting code and styles once.
- **Newly migrated screens:** MergeRight Saved Filters and Moomux SnippetEditor, each versus its own pre-pilot screen in the frozen host UI. Include the `.vue` file and screen-specific host integration; exclude other consumers and unrelated host changes.

## Counting method

Count nonblank physical lines, including comments, configuration, and SFC block tags. Diff each file after dropping blank lines; preserve indentation and all other characters. Moves between files appear as a deletion and an addition. Before conversion, `h()` calls, HTML strings, and imperative DOM assembly are script; literal HTML is template. After conversion, `.vue` sections supply the script, template, and style categories. Host mounting, engine/storage callbacks, search integration, and other feature code outside the component are reported separately. Build config and tests have separate rows. Lockfiles, vendor files, patches, reports, notices, and generated files are outside handwritten totals.

These figures measure source size and churn at specific checkpoints. They do not measure implementation time or developer productivity.

## Existing shared controls

The menus use the same dropdown primitive with different host contracts: desktop reports portal geometry and submenu bounds; the inline menu supplies its mounted panel to the host and keeps its own branch inside a native popover/dialog. Confirmation already includes parent-modal containment, focus restoration, abort and overlap handling, and pending/error states. Refresh already hands a real button back to its host. A like-for-like count includes those pieces even if moved into the new component or a mounting adapter.

| Category | Before | After | Added | Deleted | Net |
|---|---:|---:|---:|---:|---:|
| Script and shared mounting adapters | 375 | 410 | 352 | 317 | +35 |
| Template | 0 | 117 | 117 | 0 | +117 |
| Styles | 192 | 192 | 0 | 0 | 0 |
| **Control source** | **567** | **719** | **469** | **317** | **+152** |

The templates declare the Nuxt UI components, props, slots and DOM event bindings. Positioning and focus timing, native-dialog containment, and mount/teardown still require code. The per-app host callers are outside this controls-only table; the shared `control-app.js` and `PilotControlRoot.vue` are included once.

The same frozen browser contracts passed **28/28 on both builds**, across Chromium and WebKit. The final suite also passed **28/28** with an added submenu corner-radius assertion for the bounds reported to the host.

## Newly migrated screens

| Screen and category | Before | After | Added | Deleted | Net |
|---|---:|---:|---:|---:|---:|
| Saved Filters — script | 230 | 181 | 181 | 230 | −49 |
| Saved Filters — template, including the host mount element | 36 | 95 | 95 | 36 | +59 |
| Saved Filters — styles | 66 | 66 | 0 | 0 | 0 |
| Saved Filters — host and mount adapter | 35 | 72 | 45 | 8 | +37 |
| **Saved Filters production** | **367** | **414** | **321** | **274** | **+47** |
| SnippetEditor — script | 236 | 175 | 175 | 236 | −61 |
| SnippetEditor — template | 10 | 47 | 47 | 10 | +37 |
| SnippetEditor — styles | 179 | 181 | 3 | 1 | +2 |
| SnippetEditor — host and mount adapter | 4 | 34 | 30 | 0 | +30 |
| **SnippetEditor production** | **429** | **437** | **255** | **247** | **+8** |

Saved Filters compares the original editor JS and inline dialog against `ui/screens/SavedFilters.vue`, its mount entry, and the remaining `ui/app.js` and icon wiring. The host owns engine commands, refresh and query integration; the dialog owns list/editor state and reordering. SnippetEditor compares the original `editSnippets` implementation and cloned HTML template against `ui/screens/SnippetEditor.vue` and its mount entry. Its host still owns storage, defaults, command formatting, native confirmation integration, and focus back to the invoker. The separate terminal and prompt menus and their unchanged consumers are outside the editor comparison. Styles count the screen selectors listed in the reproduction commands, including unchanged styles retained by each screen.

## Build and test changes

| Category | Before | After | Added | Deleted | Net |
|---|---:|---:|---:|---:|---:|
| Shared build configuration | 41 | 79 | 53 | 15 | +38 |
| Shared control contracts and fixture | 474 | 475 | 1 | 0 | +1 |
| MergeRight Saved Filters tests changed | — | — | 0 | 0 | 0 |
| Moomux SnippetEditor tests changed | 377 | 415 | 42 | 4 | +38 |

Build cost covers the controls-only test mode and both app entry points in one configuration, so it is charged once to the iteration. The iteration's production source totals are **1,098 added / 853 deleted (+245)** when the control, two screen, and build rows are combined. This excludes the concurrent Moomux wide-phone row-action fix and its two test adjustments.

## Advanced pilot versus original Git

The cumulative count includes the earlier desktop and phone waves and the final host trees, including the concurrent Moomux wide-phone regression fixes. Compare with the original Git revisions `29d6c2d07846ce781ff81d7b9c363eaea2e2f808` (MergeRight) and `c0fb2e132d483b94e3e36047a27bf1c0c180efd8` (Moomux).

| Category | Added | Deleted | Net |
|---|---:|---:|---:|
| MergeRight host and screen | 897 | 688 | +209 |
| Moomux host and screen | 1,011 | 877 | +134 |
| Shared control script and mounting adapters | 410 | 0 | +410 |
| Shared control templates | 117 | 0 | +117 |
| Shared styles | 192 | 0 | +192 |
| Shared and host build | 80 | 0 | +80 |
| **Handwritten production** | **2,707** | **1,565** | **+1,142** |
| Tests and fixtures | 1,876 | 170 | +1,706 |

This is a fresh comparison against Git. Its additions and deletions do not add up across intermediate patches because later waves edit the same lines.

## Generated JavaScript

Count every emitted JavaScript file per output, including chunks, in uncompressed bytes. The screen builds share Vue/Nuxt chunks with their own host's controls. An individual entry file is not the whole bundle, and the difference between a screen build and the controls-only build includes changes in chunking. The two rebuilt host outputs matched their installed copies byte for byte (Node 24.19.0, npm 11.17.0).

| Output | Bytes | Change vs. frozen shared entry |
|---|---:|---:|
| Frozen shared entry | 382,099 | — |
| SFC controls only | 385,888 | +3,789 |
| MergeRight controls and Saved Filters | 398,937 | +16,838 |
| Moomux controls and SnippetEditor | 395,091 | +12,992 |

Frozen entry SHA-256: `78365fed31d06ba64bf6948ca11ec2a53db9b06e5febb45cc699a8924cb3b0fa`.

## Reproduce

Run from the MergeRight root with the frozen checkpoint, final source, and Moomux worktree in place. The range syntax is inclusive. Ranges in mixed files select just the screen; if you use a later revision, locate the same functions, blocks and selectors before comparing.

```sh
base=.build/vue/baseline
pilot=pilots/row-menu
moomux=.build/moomux
audit=.build/vue/audit

# Existing shared controls
python3 "$pilot/vue-cost.py" \
  "script:$base/shared/menu.js:$pilot/menu.js" \
  "script:$base/shared/confirm-action.js:$pilot/confirm-action.js" \
  "script:$base/shared/phone-row-menu.js:$pilot/phone-row-menu.js" \
  "script:$base/shared/toolbar-refresh.js:$pilot/toolbar-refresh.js" \
  "script:-:$pilot/control-app.js" "script:-:$pilot/PilotControlRoot.vue" \
  "script:-:$pilot/menu-label.js" \
  "script:-:$pilot/RowMenu.vue" "script:-:$pilot/PhoneRowMenu.vue" \
  "script:-:$pilot/ConfirmAction.vue" "script:-:$pilot/ToolbarRefresh.vue" \
  "style:$base/shared/menu.css:$pilot/menu.css" \
  "style:$base/shared/confirm-action.css:$pilot/confirm-action.css"

# MergeRight Saved Filters
python3 "$pilot/vue-cost.py" \
  "script:$base/mr/saved-filters.js#1-1:-" \
  "script:$base/mr/saved-filters.js#27-271:-" \
  "host:$base/mr/saved-filters.js#2-25:ui/saved-filters.js" \
  "template:$base/mr/index.html#125-160:ui/index.html#125-125" \
  "script:-:ui/screens/SavedFilters.vue" \
  "host:-:ui/screens/saved-filters-entry.js" \
  "host:$base/mr/app.js#11-11:ui/app.js#11-12" \
  "host:$base/mr/app.js#102-109:ui/app.js#103-122" \
  "host:$base/mr/app.js#365-365:ui/app.js#378-378" \
  "host:$base/mr/app.js#908-910:ui/app.js#921-923" \
  "host:$base/mr/app.js#988-988:ui/app.js#1001-1001" \
  "style:$base/mr/app.css#298-359:ui/app.css#298-359" \
  "style:$base/mr/app.css#771-774:ui/app.css#771-774"

# Moomux SnippetEditor
python3 "$pilot/vue-cost.py" \
  "script:$base/mx/snippets.js#64-299:-" \
  "host:$base/mx/snippets.js#63-63:$moomux/ui/snippets.js#64-64" \
  "host:$base/mx/snippets.js#300-300:$moomux/ui/snippets.js#65-76" \
  "host:$base/mx/snippets.js#3-4:$moomux/ui/snippets.js#3-5" \
  "template:$base/mx/index.html#116-125:-" \
  "script:-:$moomux/ui/screens/SnippetEditor.vue" \
  "host:-:$moomux/ui/screens/snippet-editor-entry.js" \
  "style:$base/mx/snippet-reorder.css#1-13:$moomux/ui/snippet-reorder.css#1-13" \
  "style:$base/mx/snippet-reorder.css#40-128:$moomux/ui/snippet-reorder.css#40-130" \
  "style:$base/mx/prompt-snippets.css#41-100:$moomux/ui/prompt-snippets.css#41-100" \
  "style:$base/mx/style.css#184-189:$moomux/ui/style.css#184-189" \
  "style:$base/mx/mac-dialogs.css#22-32:$moomux/ui/mac-dialogs.css#22-32"
```

```sh
# Build configuration, shared browser contracts, and the changed screen tests
python3 "$pilot/vue-cost.py" \
  "build:$base/shared/vite.config.js:$pilot/vite.config.js" \
  "build:$base/shared/package.json:$pilot/package.json" \
  "build:$base/shared/.gitignore:$pilot/.gitignore" \
  "test:$base/shared/contracts/controls.spec.js:$pilot/contracts/controls.spec.js" \
  "test:$base/shared/contracts/fixture.html:$pilot/contracts/fixture.html" \
  "test:$base/shared/playwright.config.js:$pilot/playwright.config.js"
mx_tests="$audit/mx-tests-before"
python3 "$pilot/vue-cost.py" \
  "test:$mx_tests/ui-iphone-snippet-dismiss.test.mjs:$moomux/tests/ui-iphone-snippet-dismiss.test.mjs" \
  "test:$mx_tests/ui-prompt-snippets.test.mjs:$moomux/tests/ui-prompt-snippets.test.mjs"
diff -qr "$audit/mr-tests-before" tests

# Cumulative host/shared comparison against Git
python3 "$pilot/code-cost.py" "$moomux"
python3 "$pilot/vue-cost.py" \
  "test:-:$pilot/contracts/controls.spec.js" \
  "test:-:$pilot/playwright.config.js" \
  "test:-:$pilot/contracts/fixture.html"
```

The two pre-SFC test snapshots are in `.build/vue/audit/`; the Moomux test snapshot comes from the phone computer chooser replay in [replay.md](replay.md). In the cumulative output, transfer the `controls.spec.js` and `playwright.config.js` rows from historical **Shared adapter** to tests, then add the separately counted HTML fixture, which `code-cost.py` does not include.

```sh
# Build into scratch directories; requires Node and npm dependencies for the pilot.
npm --prefix "$pilot" ci
npm --prefix "$pilot" run build:contracts -- --outDir "$PWD/$audit/controls-only"
npm --prefix "$pilot" run build -- --outDir "$PWD/$audit/mergeright-dist"
MOOMUX_DIR="$moomux" npm --prefix "$pilot" run build:moomux -- --outDir "$PWD/$audit/moomux-dist"

python3 - <<'PY'
from pathlib import Path

root = Path(".build/vue")
baseline = (root / "baseline/artifact.js").stat().st_size
print("Frozen shared entry:", baseline)
for name in ("controls-only", "mergeright-dist", "moomux-dist"):
    size = sum(file.stat().st_size for file in (root / "audit" / name).rglob("*.js"))
    print(f"{name}: {size:,} ({size - baseline:+,})")
PY
```

To verify the same contract suite against both builds, use the frozen test source and swap only the served JavaScript. This assumes Playwright Chromium and WebKit are installed.

```sh
for bundle in "$base/artifact.js" "$audit/controls-only/menu.js"; do
  fixture=$(mktemp -d "$PWD/$audit/contracts.XXXXXX")
  mkdir "$fixture/.contract-build"
  cp "$bundle" "$fixture/.contract-build/menu.js"
  cp -R "$base/shared/contracts" "$fixture/"
  cp "$base/shared/package.json" "$base/shared/playwright.config.js" "$fixture/"
  ln -s "$PWD/$pilot/node_modules" "$fixture/node_modules"
  (cd "$fixture" && ./node_modules/.bin/playwright test --workers 2)
done
```

## Second SFC wave

The second wave starts at `.build/vue2/baseline`, after Saved Filters and Snippet Editor. Use the same nonblank-line method. The PR Label Picker count includes `pr-labels.js`, the native window's browser host `label-window.js`, the SFC, and its mount entry. The Recent Messages count includes `notices.js`, the changed host wiring in `app.js`, the replaced markup in `index.html`, the notice styles in `style.css`, the SFC, and its mount entry. Unchanged styles in other files, generated files, and native code are outside these totals.

| Category | Before | After | Added | Deleted | Net |
|---|---:|---:|---:|---:|---:|
| PR Label Picker production | 287 | 333 | 244 | 198 | +46 |
| Recent Messages production | 84 | 99 | 88 | 73 | +15 |
| Shared Vite configuration | 55 | 60 | 6 | 1 | +5 |
| **Wave production** | **426** | **492** | **338** | **272** | **+66** |

The PR Label Picker's script counts are equal across the two versions; its template adds 44 lines and host wiring adds two net. Recent Messages adds one net script line, ten net template lines and five net host lines, and removes one style line. For packaged bytes, see [asset sizes](vue-assets.md#second-sfc-wave-pr-label-picker-and-recent-messages).

## Third SFC wave: Ticket View and Computers

Compare the final source with `.build/vue3/baseline`, after the PR Label Picker and Recent Messages. The screen rows count the new SFCs and mount entries. The host rows count changes to existing browser files, including the old screen code that the SFC replaces. Use the same nonblank-line method. Tests, generated assets and lockfiles are excluded.

| Production source | Before | After | Added | Deleted | Net |
| --- | ---: | ---: | ---: | ---: | ---: |
| Ticket View SFCs and entry | 0 | 600 | 600 | 0 | +600 |
| MergeRight host, including retired ticket renderer | 4,885 | 4,406 | 86 | 565 | −479 |
| **Ticket View and host** | **4,885** | **5,006** | **686** | **565** | **+121** |
| Computers SFC and entry | 0 | 268 | 268 | 0 | +268 |
| Moomux host, including retired chooser markup and handlers | 3,677 | 3,534 | 121 | 264 | −143 |
| **Computers and host** | **3,677** | **3,802** | **389** | **264** | **+125** |
| Shared `vite.config.js` | 60 | 70 | 14 | 4 | +10 |
| **Wave production** | **8,622** | **8,878** | **1,089** | **833** | **+256** |

For MergeRight, pass the `Ticket*.vue` components and `ticket-view-entry.js` as new files to `vue-cost.py`. Compare `detail.js` and `ticket.css` with their frozen `mr/` copies, and count the frozen `mr/ticket.js` as deleted. For Moomux, count `ComputersView.vue` and `computers-entry.js` as new files. Compare `app.js`, `index.html`, `iphone-sheets.css`, `mac-dialogs.css` and `style.css` against their frozen `mx/` copies. The before and after host totals include the full changed files, so unchanged host code cancels out. For packaged bytes, see [asset sizes](vue-assets.md#third-sfc-wave-ticket-view-and-computers).
