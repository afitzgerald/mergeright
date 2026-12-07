# Detail pane to Vue: map and plan

`ui/detail.js` renders the pull-request detail pane. It had 4,419 lines and one `createDetail()` closure of about 3,800 lines. This wave lays the Vue foundation and converts the header, the desktop tab strip and the Checks list. Line numbers below are for `ui/detail.js` after this wave (4,028 lines).

## How the pane renders now

```
App.vue
 └─ DetailPane.vue           owns <section id="detail">
     ├─ .empty-detail         Vue (reads detailStore.empty)
     └─ .detail-legacy        display: contents; detail.js paints its markup here
         ├─ <div data-island="header">   ─┐
         ├─ <div data-island="tabs">      ├─ Vue sections, mounted after every paint
         └─ <div data-island="checks">   ─┘   (ui/detail-islands.js)
```

| File | Role |
|---|---|
| `ui/detail-state.js` | `createDetailState()`: the shared fields, plain JS so Node tests can build one. |
| `ui/detail-store.js` | `detailStore = shallowReactive(createDetailState())`. app.js passes it to `createDetail({state})`. |
| `ui/detail-model.js` | Pure helpers taking the state: `source`, `hasTicket`, `visibleTab`, `tabEntries`, `checksView`, `rankBadge`, `relativeAge`, `diffStats`, `avatar`. Used by detail.js and by the SFCs. |
| `ui/detail-islands.js` | Browser-only. `import.meta.glob("./components/Detail*.vue")` registers every section by file name (`DetailHeader.vue` is `header`). A new section needs no edit here. |
| `ui/components/Detail*.vue`, `Check*.vue`, `ReviewButton.vue` | The converted sections. |

`render()` still builds one markup string and sets `host.innerHTML`. After the paint, `syncIslands()` unmounts islands whose placeholder left the DOM and mounts one into each new `[data-island]`. `Vue.render()` is synchronous on first mount, so scroll restore and focus code after `render()` see the DOM, as before. In-place changes (a check log toggled, diagnostics loaded, the duration clock) bump `state.paints` or `state.clock`; the island re-reads and patches without a remount.

Node cannot load `.vue`. detail.js takes `mountIslands` and `state` as options, so the Node tests run it with no islands and read what a section would show from `ui/detail-model.js` through `view.state`. The browser contract `web/contracts/detail-pane.spec.js` renders the real components.

### Shared state (`detail-state.js`)

| Field | Meaning | Written by |
|---|---|---|
| `selected`, `summary`, `data`, `error`, `loading` | The open PR id, the inbox row, the engine detail, load error and flag. | `open`, `load`, `displayData`, `applyChecks` |
| `tab` | Active tab. | `changeTab`, `open`, `command("tab")` |
| `mobile`, `mac` | Layout flags, fixed at startup. | `createDetail` |
| `focusFolded` | Desktop focus-mode strip folded. | `command("focusFold")` |
| `toggledFailures`, `expandedCheckDetails`, `diagnostics` | Check log and details disclosure; mutated in place. | `command`, `loadCheckDiagnostics` |
| `failures` | `fileIndicators.failureState()`, republished at each paint and change. | `syncIslands`, `refreshFailureAndFileIndicators` |
| `canJumpAnnotation` | Callback: does an annotation map onto a loaded diff line. | `createDetail` |
| `paints`, `clock` | Re-read tickers for in-place changes and running-check durations. | `refreshFailureAndFileIndicators`, `refreshCheckDurations` |
| `empty` | `{ noAccount, ready }` copy for "No pull request selected". | app.js |

### Closure state still private to detail.js

Grouped by who reads it. Each task below moves its group into `detail-state.js` before converting.

| Group | Names |
|---|---|
| Load and route | `loadedSummary`, `loadTimer`, `retryRoute`, `request`, `resynced`, `rememberedTabs`, `scrollPages`, `previousPage`, `selectedChecks` |
| Merge | `mergeVisible`, `mergeLater`, `queueDetail`, `mergeInfoRequest`, `busy`, `message`, `quietStatus` |
| Review and drafts | `composer`, `queued`, `drafts`, `inlineTarget`, `inlineDrafts`, `draftQuote`, `lastCommentAnchor`, `outdatedSheetPath`, `outdatedExpanded`, `expandedThreads`, `showingResolved`, `descriptionExpanded` |
| Files and scope | `path`, `commit`, `commitFiles`, `fileContents`, `fileListState`, `fileListMemories`, `fileFolds`, `bookmarkFilter`, `scopeRequest`, `scopeNotice`, `scopePaths`, `renderedMarkdown` |
| Diff | `split`, `wrap`, `hideWhitespace`, `diffFind`, `diffMenuVisible`, `changePosition`, `changeLanding`, `changeGroupCache`, `diffPreferences`, `settings`, `streamItems`, `streamTimer`, `splitScroll`, `splitScope`, `contextRenderPending` |
| Menus and misc | `detailMenu`, `suppressedFileSwipe`, `viewerLogins`, `copiedTimers`, readingPreferences and saves |

## Map of detail.js

### Module level (above `createDetail`, lines 1 to 220)
`failureChip`, `reviewButton`, `button`, `form`, `commentAuthor`, `authorMonogram` (small string helpers). `threadMarkup`, `threadPageControl`, `canResolveThread`, `activity`, `pinnedReplies`, `isLongDescription` (conversation and diff threads). `fileMark`, `annotationLine`, `patchView` (diff body strings for hunkwork).

### Sections inside `createDetail`

| Section | Functions (line) | DOM | Status |
|---|---|---|---|
| Load, route, lifecycle | `open` 452, `displayData` 566, `load` 653, `loadMergeInfo` 754, `queueStatus` 779, `resync` 795, `loadPending` 816, `applyChecks` 625, `applyPendingContext` 3590 | none | Stays JS. Writes the store. |
| Painting | `render` 1101, `paintDetail` 425, `syncIslands` 408, `updateTicketView` 377 | the whole pane | Goes away in the last step. |
| Header: rank, repo, number, title, labels, reviewers, team approval | was `titleMarkup`, `rankBadge`, `labelChips`, `reviewersWithNames`, `rankInfo` | `.review-header` | **Converted** (`DetailHeader.vue`, desktop and phone). |
| Desktop tab strip | was `desktopTabs` | `.desktop-tabs` | **Converted** (`DetailTabs.vue`). |
| Checks list | was `checkRows`, `phoneChecks`, `phoneCheckRow`, `diagnosticsPanel`, `checkDetailsToggle`, `checkRunLink` | `[data-check-panel]` | **Converted** (`DetailChecks.vue`, `CheckHeading`, `CheckToggle`, `CheckDiagnostics`). |
| Security banner | `securityBanner` 1052 | `.security-alert` | Legacy. |
| Action bar: approve, review, merge, close, menus | `actionBar` 1331, `mergeBlock` 1305, `finalMergeBlock` 1280, `stackMergeBlock` 1291, `mergeMethodMenu` 1747, `mergeMethods` 1737 | `.pr-actions`, `.phone-actions` | Legacy. |
| Merge confirmation sheet | `mergeConfirmation` 1763, `mergeConfirmationBlock` 1315 | `.merge-confirmation` | Legacy. |
| Review composer: Mac inline, phone detent sheet | `reviewComposer` 1431, `macReviewComposer` 1445, `phoneReviewComposer` 1468, `mountPhoneReviewDetent` 1493, `approve` 2933, `clearSentDraft`, `resetDraft` | `.review-composer`, `dialog.review-sheet` | Legacy. |
| Conversation timeline | `conversation` 1618, `timelineEvent` 1530, `commitEvent` 1547, `reviewEventRow` 1565, `timelineComment` 1579, `phoneThread` 1595, `threadCard` 871, `unresolvedSection` 898, `renderThread` 862, `conversationControl` 1705, `loadConversationPage` 1713, `desktopComment` 1520 | `.timeline-panel`, `.desktop-comment` | Legacy. |
| Phone chrome | `phoneNavigation` 1036, `phoneOverview` 1075, `verdict` 946, `detailLoadStatus` 1089, `stackSection` 1230 | `.phone-navigation`, `.phone-files-link`, `.verdict-row`, `.phone-tabs` | Legacy (phone header is already an island). |
| Files list and scope | `filesPanel` 2196, `macFilesList` 2138, `macFileRows` 2090, `emptyFileList` 2162, `filesNotice` 2183, `fileList` 1890, `fileListInfo` 1802, `fileStepper` 2259, `refreshMacFileIndicators` 2122, file scope select in `filesPanel`, `selectDiffScope` 3663 | `.files-view` list and scope select | Legacy; `file-tree.js`, `pane-resize.js` logic stays JS. |
| Diff view and tools | `filePanel` 2511, `fileDiffTools` 2487, `buildStreamItems` 2384, `updateStreamFile` 2442, `prepareStreamFile` 2356, `outdatedPanel` 2278, `outdatedSheet` 2317, `patchView` (module) | `.diff-stream-scroll` and hunkwork rows | Legacy; stays imperative (hunkwork), mounted via a ref. |
| Diff find and change walk | `diffFindBar` 2566, `changeWalkBar` 2576, `paintChangeWalk` 2594, `stepChange` 2609, `applyDiffFind` 2647, `stepDiffFind` 2657, `closeDiffFind` 2675 | `.diff-find`, `.change-walk` | Legacy. |
| Reviewers page (phone) | `reviewersPanel` 2745, `reviewerTrigger` 2759, `requestReviewer` 2764 | `.reviewer-list` | Legacy. |
| Phone failure card | `phoneFailureCard` 2684, `phoneFailureRows` 2709, `failureExcerpt`, `failureToggle` | `.phone-failures` | Legacy; shares `failures` with `DetailChecks`. |
| Ticket tab host | `updateTicketView` 377 (lazy `TicketView` island with its own scroll container) | `[data-ticket-view]` | Already Vue (`ui/screens`), mounted by hand. |
| Menus and context | `showDetailMenu` 1925, `openDetailContext` 2009, `showTitleMenu`, `showFileMenu` | popovers | Legacy; uses glass-controls. |
| Reading and diff preferences | `applyReadingPreferences` 2028, `setDiffPreferences` 2043, `saveReadingZoom` 2067 | CSS variables | Stays JS. |
| Commands | `command` 2953 to 3590 (one switch, about 90 cases), `run` 2865, `write` 2792, `shortcut` 3794, `search` 3840 | none | Stays JS; final step splits it into `detail-commands.js`. |

## Proposed split into parallel tasks

Each task: move its closure state to `detail-state.js` under its own comment block, put pure logic in a new `ui/detail-model-<area>.js` (not in `detail-model.js`, which other tasks also read), add `ui/components/Detail<Name>.vue` (auto-registered as an island), replace the legacy markup with a `<div data-island="name">` placeholder, delete the replaced functions, and change only the `command()` cases and test blocks for its area. Gate for every task: `npm --prefix web run build`, `node --test 'tests/*.test.mjs'` (213), `CONTRACT_PORT=<free> npm --prefix web test`, and the desktop smoke suite.

| # | Task | Owns (functions and files) | Shares with |
|---|---|---|---|
| 1 | Conversation timeline | `conversation`, `timelineEvent`, `commitEvent`, `reviewEventRow`, `timelineComment`, `phoneThread`, `threadCard`, `unresolvedSection`, `conversationControl`, `loadConversationPage`, `desktopComment`, module `activity`, `pinnedReplies`, `isLongDescription`. Files: `DetailConversation.vue`, `DetailThread.vue`, `detail-model-conversation.js`. | `threadMarkup` (also drawn inside diffs): keep the string function for task 5 until it converts. |
| 2 | Action bar, merge and security banner | `actionBar`, `mergeBlock`, `finalMergeBlock`, `stackMergeBlock`/`Link`, `mergeMethodMenu`, `mergeMethods`, `mergeConfirmation`, `mergeConfirmationBlock`, `securityBanner`, `teamApproval`, close/queue menus. State: `mergeVisible`, `mergeLater`, `queueDetail`, `busy`, `message`. Files: `DetailActionBar.vue`, `DetailMergeConfirmation.vue`, `DetailBanners.vue`, `detail-model-merge.js`. | Native `<details>` menus and `confirmWithControls`; `verdict` (task 6) reads the same merge status. |
| 3 | Review composer and drafts | `reviewComposer`, `macReviewComposer`, `phoneReviewComposer`, `mountPhoneReviewDetent`, `approve`, `clearSentDraft`, `resetDraft`, mention suggestions, phone inline sheet (`iphone-inline.js`), `outdatedSheet`. State: `composer`, `queued`, `drafts`, `inlineTarget`, `inlineDrafts`, `draftQuote`. Files: `DetailReviewComposer.vue`, `DetailInlineSheet.vue`, `detail-model-drafts.js`. | `queued` and `inlineTarget` are read by the diff (task 5): migrate them first and merge early. `hasQueuedDraft` API stays. |
| 4 | Files list and scope | `filesPanel`, `macFilesList`, `macFileRows`, `emptyFileList`, `filesNotice`, `fileList`, `fileListInfo`, `fileStepper`, `refreshMacFileIndicators`, scope select, `selectDiffScope`, `showFileMenu`. State: `path`, `commit`, `commitFiles`, `fileContents`, `fileListState`, `fileFolds`, `bookmarkFilter`, `scopeNotice`. Files: `DetailFiles.vue`, `DetailFileList.vue`, `detail-model-files.js`. | `path` and `commit` are read by tasks 3 and 5: this task owns their migration and merges before 5. |
| 5 | Diff view, find and change walk | `filePanel`, `fileDiffTools`, `buildStreamItems`, `updateStreamFile`, `prepareStreamFile`, `patchView`, `outdatedPanel`, `diffFindBar`, `changeWalkBar`, `paintChangeWalk`, `stepChange`, `applyDiffFind`, `stepDiffFind`, `closeDiffFind`, `applyPendingContext`. State: `split`, `wrap`, `hideWhitespace`, `diffFind`, `diffMenuVisible`, `changePosition`, `settings` slice. Files: `DetailDiff.vue` (hunkwork stays imperative, mounted from a ref), `DetailDiffFind.vue`, `detail-model-diff.js`. | Needs tasks 3 and 4 state. Owns `ui/vendor/hunkwork` call sites only; do not edit the vendored library. |
| 6 | Phone chrome, stack, reviewers, failures | `phoneNavigation`, `phoneOverview`, `verdict`, `detailLoadStatus`, `stackSection`, phone tabs, `reviewersPanel`, `reviewerTrigger`, `requestReviewer`, `phoneFailureCard`, `phoneFailureRows`, `failureExcerpt`, `failureToggle`. Files: `DetailPhoneOverview.vue`, `DetailVerdict.vue`, `DetailStack.vue`, `DetailReviewers.vue`, `DetailFailures.vue`, `detail-model-phone.js`. | `verdict` shows merge status (task 2) and checks counts (`detail-model.js`); `phoneFailureRows` shares `state.failures` with `DetailChecks`. |

Task 6 can split in two (phone chrome and verdict; stack, reviewers, failures) if one agent is too slow. Nothing in tasks 1 to 6 touches the same function, so conflicts are limited to: the `command()` switch (different cases), the placeholder lines in `render()`/`panel()`, the import block, `detail-state.js` (separate comment blocks) and `tests/detail-tabs.test.mjs` (separate tests).

### Merge order

1. **2 Action bar and merge.** Top of the pane; no state other tasks need.
2. **3 Review composer and drafts.** Migrates `queued`, `inlineTarget`, `drafts`.
3. **1 Conversation.** Independent; merge here to keep the diff small for the next tasks.
4. **4 Files list.** Migrates `path`, `commit`, `commitFiles`, scope.
5. **5 Diff view.** Needs 3 and 4.
6. **6 Phone chrome and the rest.** Embeds `verdict` (2), the header island and the conversation (1).
7. **Integration (one agent, after all merge).** Replace the legacy host and islands with a `DetailPane.vue` template that renders the sections directly (`v-if` on `tab` and `mobile`), delete `render()`, `paintDetail`, `syncIslands` and the placeholders, mount the Ticket tab as a child, and split `command()` into `detail-commands.js`. Then `createDetail` is the load and command layer only, and `ui/detail.js` should be under 1,500 lines.

## Rules each agent must follow

- Rebase on the last merged task before starting; run the full gate before handing back.
- Keep logic testable in plain JS. Node tests cannot import `.vue`: expose what a section shows through a model function and assert on it with `view.state`. Add a browser assertion for markup to `web/contracts/detail-pane.spec.js` (or a new spec).
- Components render the same ids, classes, aria and `data-detail` attributes as the string they replace. Click handling stays delegated on `#detail` through `data-detail`.
- Delete the legacy builder in the same change. Do not keep both.
- Islands remount on every legacy paint, as `innerHTML` did, so DOM state (focus, an open `<details>`) is as lost as before. Anything that must survive a paint belongs in the state, not the DOM.
- Parallel agents get their own scratch directory and their own files. Never `git stash`.

## This wave: numbers

| | Before | After |
|---|---|---|
| `ui/detail.js` | 4,419 lines | 4,028 lines |
| New plain JS | none | `detail-model.js` 307, `detail-state.js` 35, `detail-store.js` 5, `detail-islands.js` 24 |
| New SFCs | none | `DetailPane` 22, `DetailHeader` 91, `DetailTabs` 22, `DetailChecks` 79, `CheckHeading` 21, `CheckToggle` 24, `CheckDiagnostics` 46, `ReviewButton` 20 (325 in all) |
| Tests | 213 Node, 26 browser | 213 Node (24 rewritten to read `ui/detail-model.js`), 28 browser (the new `detail-pane.spec.js` runs in Chromium and WebKit) |
