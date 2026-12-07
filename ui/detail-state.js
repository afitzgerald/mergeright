import { newFileListMemory } from "./file-tree.js";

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
    // Files tab. The open file's path, the commit or review range the list is scoped to (and the
    // files that scope changed), the "Full file" text, the list's filter and folder memory, folded
    // diffs, the bookmarks-only phone filter, and the note shown when a comparison fell back.
    path: undefined,
    commit: undefined,
    commitFiles: undefined,
    fileContents: undefined,
    fileListState: newFileListMemory(),
    fileFolds: new Map(),
    bookmarkFilter: false,
    scopeNotice: "",
    // fileIndicators.state(): { failures, basePaths }, republished whenever it changes.
    indicators: { failures: [], basePaths: [] },
    // Bumped after each legacy repaint and in-place change so components re-read the above.
    paints: 0,
    // Date.now() of the last duration tick; running checks show time elapsed since start.
    clock: 0,
    // Empty state copy shown while nothing is selected: { noAccount }.
    empty: { noAccount: false },
  };
}
