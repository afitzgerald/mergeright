// State the detail pane's sections share. detail.js (the legacy imperative renderer) reads and
// writes these fields; the Vue sections read them. Plain JS so Node tests can build one without
// Vue: ui/detail-store.js wraps the same shape in shallowReactive for the app.
export function createDetailState() {
  return {
    // Pull request id open in the pane.
    selected: undefined,
    // The inbox row that opened it, and the engine's loaded detail ({ pr, ranked, checks, ... }).
    summary: undefined,
    data: undefined,
    error: undefined,
    loading: false,
    // Active tab: ticket, conversation, files, checks, stack (reviewers/mobile pages too).
    tab: "ticket",
    // Layout flags, fixed at startup from the body class.
    mobile: false,
    mac: false,
    // Desktop focus mode shows only a strip until it is unfolded.
    focusFolded: true,
    // Collections the legacy code mutates in place. Components read them under `paints`.
    toggledFailures: new Set(),
    expandedCheckDetails: new Set(),
    diagnostics: new Map(),
    // The file indicators' failure report ({ loading, value }), republished on every change.
    failures: undefined,
    // Asks detail.js whether a check annotation maps onto a line of the loaded diff.
    canJumpAnnotation: () => false,
    // Bumped after each legacy repaint and in-place change so components re-read the above.
    paints: 0,
    // Date.now() of the last duration tick; running checks show time elapsed since start.
    clock: 0,
    // Merge: the confirmation sheet's request, the engine's merge-later options, the merge queue
    // position, whether a command is running, and the logins the viewer signs in as.
    mergeVisible: false,
    mergeLater: undefined,
    queueDetail: undefined,
    busy: false,
    viewerLogins: [],
    // Published by detail.js at each paint for the action bar and merge sheet: the status line,
    // the queued line-comment count and the preferred merge method.
    message: "",
    queuedCount: 0,
    defaultMergeMethod: undefined,
    // Empty state copy shown while nothing is selected: { noAccount }.
    empty: { noAccount: false },
  };
}
