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
    // Phone verdict: the quiet rows are expanded.
    quiet: false,
    // Closure-owned inputs for the phone chrome, stack and reviewers, republished before each
    // paint by detail.js (publishPhone): { onDetail, menu, files, canJump, merge, stackBlock,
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
    scopeNotice: "",
    // fileIndicators.state(): { failures, basePaths }, republished whenever it changes.
    indicators: { failures: [], basePaths: [] },
    // Bumped after each legacy repaint and in-place change so components re-read the above.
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
    // aria-label of the phone review sheet that was expanded before a repaint.
    expandedReview: undefined,
    // Conversation tab. Threads the user opened, and the phone's folded sections.
    expandedThreads: new Set(),
    showingResolved: false,
    descriptionExpanded: false,
    // Hooks detail.js fills for what it still owns: the reply and comment drafts (review drafts),
    // and a diff-style thread card (diff).
    replyDraft: () => undefined,
    commentDraft: () => "",
    threadMarkup: () => "",
    // Merge: the confirmation sheet's request, the engine's merge-later options, the merge queue
    // position, whether a command is running, and the logins the viewer signs in as.
    mergeVisible: false,
    mergeLater: undefined,
    queueDetail: undefined,
    busy: false,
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
    // Hook detail.js fills: the cards of the outdated threads, drawn as diff-style strings.
    outdatedCards: () => "",
    // Published by detail.js at each paint for the action bar and merge sheet: the status line
    // and the preferred merge method.
    message: "",
    defaultMergeMethod: undefined,
    // Empty state copy shown while nothing is selected: { noAccount }.
    empty: { noAccount: false },
  };
}
