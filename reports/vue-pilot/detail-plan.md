# Detail pane to Vue: final state

`ui/detail.js` once drew the whole pull-request detail pane as one markup string in a 4,419-line closure. The pane is now Vue. `DetailPane.vue` renders every section from the detail state. `ui/detail.js` is the load layer (1,188 lines). The only strings left are the ones hunkwork needs.

## How the pane renders

```
App.vue
 └─ DetailPane.vue          <section id="detail">; paneLayout(state) says which sections, in what wrappers
     ├─ phone: DetailPhoneNavigation
     ├─ Mac:   focus strip, DetailHeader, DetailBanners, DetailActionBar, DetailReviewComposer, DetailTabs
     ├─ phone diff: DetailDiffFind, DetailOutdated, DetailDiffMenu
     ├─ .review-content
     │    └─ Reading (zoomable column: conversation and ticket only)
     │         ├─ phone overview: DetailHeader, DetailBanners, DetailPhoneOverview
     │         ├─ DetailTicket        (KeepAlive; lazy TicketView; its editing state lives in state.ticketStates per pull request)
     │         ├─ DetailFiles + DetailFileList + DetailDiff   (files)
     │         ├─ DetailChecks · DetailReviewers · DetailStack · DetailConversation
     │         └─ DetailLoadStatus    (loading and errors)
     └─ footer: DetailActionBar (phone), DetailFileStepper, DetailCommentForm, DetailMergeConfirmation,
                DetailReviewComposer (phone sheet), DetailOutdatedSheet
```

| File | Role |
|---|---|
| `ui/detail-state.js`, `detail-store.js` | `createDetailState()` (plain JS) and the `shallowReactive` store. Assigning a field repaints what reads it. |
| `ui/detail-model-layout.js` | `paneLayout(state)`: which sections draw. Pure, so Node tests assert on it. |
| `ui/detail-model*.js` | Pure views of the state: header, tabs, checks, merge, files, diff, phone, drafts, conversation. |
| `ui/components/Detail*.vue` | The sections. `detail-computed.js` wraps `computed` so every view also reads `state.paints`. |
| `ui/detail.js` | Load and route (`open`, `load`, `displayData`, `resync`), diff stream and navigation, reading preferences, `repaint()`. |
| `ui/detail-commands.js` | `command()` (every `data-detail` action), `write`, `run`, `approve`, `selectDiffScope`, form submit, shortcuts. |
| `ui/detail-events.js` | The delegated listeners on `#detail` and the Mac document shortcuts. |
| `ui/detail-menu.js`, `detail-gestures.js` | Context menus; iPhone touch gestures. |
| `ui/detail-thread-markup.js` | `threadMarkup()`: the thread card string drawn inside diffs and the outdated sheet. |

### Repainting

`repaint(scroll?)` runs `prepare()` (file indicators, the diff's stream items, closing the context menu), bumps `state.paints`, and returns a promise that resolves after Vue patches (`flush` is Vue's `nextTick`; Node tests use a resolved promise). After each patch `DetailPane` calls `state.afterPaint({ diff })`, and detail.js does the DOM work that needs the new markup, in the old order: file divider, reading zoom, modal sheets, hunkwork `stream.attach` into DetailDiff's scroller, phone line-comment sheet, picker positions, find highlights, menu focus, scroll.

Components persist across repaints. Three things the old remount did are now explicit:

| Was a side effect of remounting | Now |
|---|---|
| A command closed the `<details>` menu it came from | The click handler closes `.pr-action-menu`, `.merge-methods`, `.file-scope` and `.pull-diff-options` before it runs the command. |
| Focus in the filter and find fields, and in the diff scroller, was captured and restored | The elements persist, so focus and selection stay. The capture code is gone. |
| A fresh diff scroller, sticky heading and split scrollbars on every paint | `attachStream` resets the sticky heading and page width, and `mountSplitScroll` takes an `AbortSignal` so listeners do not stack. |
| Composer sheet reset (`expandedReview`), "Copied" text on a log button, bookmark swipe row | `DetailPane` keys the composer by kind; `state.copied` drives "Copied"; the swipe handler closes the row. |
| Status line written into the DOM | `state.message`, shown under the header, in the composers and in the sheets (`paneLayout().messageHere` picks the one under the header). Only the phone line-comment sheet, drawn inside the diff stream, is still written by hand. |
| `aria-busy` and `disabled` on the clicked control | `run()` sets `aria-busy` (CSS dims it) and leaves `disabled` to Vue. |

Kept as they were: the `contextRenderPending` guard (a repaint waits while a diff form has focus, a dialog is open or the options menu is open, because hunkwork rebuilds the diff's own forms), the phone inline-sheet capture and restore around the stream rebuild, scroll restore per page, and the delegated `data-detail` click handling.

### Still strings, and why

- Diff stream items (`detail-diff-stream.js`): file headings, intros, patch rows, context gaps. hunkwork sets `innerHTML` and virtualises them.
- Thread cards inside diffs and the outdated sheet (`detail-thread-markup.js`), and the Mac and phone inline comment composers: they are drawn inside those items.
- `state.diffHtml` (Node only): the diff drawn as one string when there is no browser, so Node tests see its side effects.

## Tests

- Node: `detail-tabs`, `review-gates` and the other detail tests read what a section shows from the models. Section presence is read from `paneLayout()` (`open.sections()` in `detail-tabs.test.mjs`); the Linear tab from `ticketSnapshot()`; the status line from `state.message`.
- Browser contracts: `web/contracts/detail-*.spec.js` mount `DetailPane` and `createDetail({ flush: nextTick })`; `ticket-view.spec.js` does the same. New: a repaint keeps the diff scroller and closes the options menu; choosing a scope closes the scope menu.
- Contract flakiness (`ECONNRESET`, a random few tests failing under load) had two causes, both fixed: Vite found `reka-ui` late, re-bundled it and reloaded every page (`optimizeDeps.include`); and Node closes idle keep-alive sockets after 5 s while Playwright reuses them (`keepAliveTimeout` in `web/vite.config.js`, plus `maxRetries` on `route.fetch`). No `workers` cap is needed.

## Numbers

| | Before the conversion | Now |
|---|---|---|
| `ui/detail.js` | 4,419 lines | 1,188 lines |
| Detail modules | `detail.js` only | + `detail-commands` 777, `detail-events` 252, `detail-gestures` 152, `detail-menu` 129, `detail-thread-markup` 78, `detail-model-layout` 47 |
| Vue | none | 36 detail SFCs (`Detail*`, `Check*`, `Conversation*`, `ReviewButton`, ...), `DetailPane` is 107 lines |
| Removed | | `detail-islands.js`, `render()`, `paintDetail`, `syncIslands`, `data-island` placeholders, the imperative ticket mount |
| Tests | 222 Node, 52 browser at the start of this step | 222 Node, 56 browser (28 contracts, Chromium and WebKit) |
