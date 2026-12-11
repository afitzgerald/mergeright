import { shallowReactive } from "vue";

// App state shared by app.js and the Vue regions replacing its renderers.
// Shallow: each engine refresh replaces `snapshot` whole, which is what re-renders.
export const store = shallowReactive({
  snapshot: undefined,
  // Epoch seconds, moved by app.js when a shown age can have changed. Age labels read it.
  clock: 0,
  bucket: "needsMyReview",
  ownerScope: "all",
  focusMode: false,
  // The search box text; the toolbar input reads and writes it.
  query: "",
  // { syncing, error } for the toolbar status and Refresh button, published by app.js renderStatus().
  sync: { syncing: false, error: undefined },
  // Rows opened since their last update: { [pullRequestId]: epoch seconds }. Replace, do not mutate.
  readMarks: {},
  // app.js error text shown in the list while no snapshot has loaded yet.
  loadError: undefined,
  // createInboxActions() result (canApprove, refresh, close), set by app.js.
  rowActions: undefined,
  // app.js's action handler, set once it starts; regions call store.dispatch("action").
  dispatch: undefined,
  // Last error app.js reported (a failed command, not the engine's sync error).
  reportedError: undefined,
  // { message, epoch } of the sync error the user dismissed.
  dismissedSyncError: undefined,
  // Phone "moved to" notice: { text, previous, expired }. Replaced, never mutated.
  phoneMoveToast: undefined,
  // True while the Settings sheet is the active phone tab.
  settingsTabVisible: false,
  // Shortcut list markup, fetched once; `shortcutsOpen` shows the dialog.
  shortcutsHtml: "",
  shortcutsOpen: false,
});

// The sync error to show, unless the user dismissed this one.
export function visibleSyncError() {
  const { snapshot, reportedError, dismissedSyncError } = store;
  const error = reportedError || (!snapshot?.storageError && snapshot?.syncError);
  const dismissed = dismissedSyncError?.message === error
    && (snapshot?.syncing || dismissedSyncError?.epoch === snapshot?.syncEpoch);
  return dismissed ? undefined : error;
}
