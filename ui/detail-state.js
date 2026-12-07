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
    // Phone verdict: the quiet rows are expanded.
    quiet: false,
    // Closure-owned inputs for the phone chrome, stack and reviewers, republished before each
    // paint by detail.js (publishPhone): { onDetail, path, menu, bookmarked, files, canJump,
    // merge, stackBlock, own, chain }.
    phone: { onDetail: false, path: undefined, menu: false, bookmarked: false, files: 0, canJump: false,
      merge: "", stackBlock: "", own: false, chain: [] },
    // Bumped after each legacy repaint and in-place change so components re-read the above.
    paints: 0,
    // Date.now() of the last duration tick; running checks show time elapsed since start.
    clock: 0,
    // Empty state copy shown while nothing is selected: { noAccount }.
    empty: { noAccount: false },
  };
}
