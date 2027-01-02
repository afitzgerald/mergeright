import { newFileListMemory } from "./file-tree.js";

// State the detail pane renders from. detail.js (the load and command layer) writes these fields;
// DetailPane.vue and its sections read them. Plain JS so Node tests can build one without Vue:
// ui/detail-store.js wraps the same shape in shallowReactive for the app. Assigning a field
// repaints what reads it; collections changed in place bump `paints` instead.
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
    // The file indicators' failure report ({ loading, value }), republished when it changes.
    failures: undefined,
    // Asks detail.js whether a check annotation maps onto a line of the loaded diff.
    canJumpAnnotation: () => false,
    // Phone verdict: the quiet rows are expanded.
    quiet: false,
    // Closure-owned inputs for the phone chrome, stack and reviewers, republished on each
    // repaint by detail.js (publishPhone): { onDetail, menu, files, canJump, merge, stackBlock,
    // own, chain }. The open file and bookmark filter are read from `path` and `bookmarkFilter`.
    phone: { onDetail: false, menu: false, files: 0, canJump: false, merge: "", stackBlock: "", own: false, chain: [] },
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
    hideTestFilesOverride: undefined,
    scopeNotice: "",
    // fileIndicators.state(): { failures, basePaths }, republished whenever it changes.
    indicators: { failures: [], basePaths: [] },
    // Bumped by every repaint and in-place change; every section's computeds read it.
    paints: 0,
    // Date.now() of the last duration tick; running checks show time elapsed since start.
    clock: 0,
    // Review drafts, kept per pull request id: { lines, summary, comment, replies } so a typed
    // review survives repaints and switching away. `queued` is the open pull request's draft
    // lines (the same array); `composer` is the open review composer ("review", "APPROVE",
    // "REQUEST_CHANGES", "comment"); `draftQuote` seeds the phone comment sheet.
    drafts: new Map(),
    queued: [],
    composer: undefined,
    draftQuote: "",
    // The line the diff is composing a comment on, and the unsent ones of other files (by key).
    inlineTarget: undefined,
    inlineDrafts: new Map(),
    // Conversation tab. Threads the user opened, and the phone's folded sections.
    expandedThreads: new Set(),
    showingResolved: false,
    descriptionExpanded: false,
    // Hooks detail.js fills for what it still owns: the reply and comment drafts (review drafts).
    replyDraft: () => undefined,
    commentDraft: () => "",
    // Merge: the confirmation sheet's request, the engine's merge-later options, the merge queue
    // position, whether a command is running, and the logins the viewer signs in as.
    mergeVisible: false,
    mergeLater: undefined,
    queueDetail: undefined,
    busy: false,
    viewerAccounts: [],
    viewerLogins: [],
    // The diff. Layout (split is Mac only), wrapping, whether whitespace-only changes are hidden,
    // the open search bar and its match count, the phone options sheet, and the Mac change walk's
    // position ({ path, ids, index, count, edge, waiting }). `settings` is the stored reading
    // preferences (diffLayout, diffFontSize, zoom, ...); `diffQuery` reads the search text.
    split: undefined,
    wrap: true,
    hideWhitespace: false,
    diffFind: false,
    diffFindCount: "",
    diffQuery: () => "",
    diffMenuVisible: false,
    changePosition: undefined,
    settings: {},
    // Markdown files shown rendered, and the outdated-comment strips (per path) and phone sheet.
    renderedMarkdown: new Set(),
    outdatedExpanded: new Map(),
    outdatedSheetPath: undefined,
    // The status line under the header, in the composers and in the sheets.
    message: "",
    // A load that follows a review comparison shows "Loading changes since your last review".
    comparing: false,
    // The failure whose log was just copied ("Copied" shows for a moment).
    copied: undefined,
    // Called by DetailPane.vue after each patch: detail.js does the DOM work that needs the new
    // markup (reading zoom, the diff stream, scroll, modal sheets). `diff` is DetailDiff's scroller.
    afterPaint: () => {},
    // Set by DetailPane.vue: mounts Vue into diff stream items ({ slots(node, slots), gap(node, gap) },
    // each returning its cleanup). Node has no Vue, so there it stays unset.
    mountDiff: undefined,
    // The Linear ticket tab's services (detail.js owns the engine): { mac, mobile, loadPilot,
    // getIssue, getPullRequest, write, reload }.
    ticket: undefined,
    // The ticket view's editing state per pull request id, so drafts survive tab and pull request switches.
    ticketStates: new Map(),
    // Empty state copy shown while nothing is selected: { noAccount }.
    empty: { noAccount: false },
  };
}
