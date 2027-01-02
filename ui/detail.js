import {createRebuiltPatch} from "./rebuilt-patch.js";
import { createFilePreview, filePreviewKind } from "./file-preview.js";
import { createDetailLabelPicker } from "./pr-labels.js";
import { createAssigneePicker } from "./pr-assignees.js";
import { createDetailState } from "./detail-state.js";
import * as model from "./detail-model.js";
import * as fileModel from "./detail-model-files.js";
import * as mergeModel from "./detail-model-merge.js";
import { checkState, failingCheck } from "./detail-model.js";
import { paneLayout } from "./detail-model-layout.js";
import { loadControls } from "./controls.js";
import {
  changeGroups, contextColumns, createDiffContext, createDiffSearch, createDiffStream,
  observePreviewImages, patchColumns, patchRows, walkChange,
} from "./vendor/hunkwork/index.js";
import { createMentionSuggestions } from "./mentions.js";
import { canReview as canReviewPr, hasQueuedDraft as hasDraftLines, isOpen, selectDraft } from "./detail-model-drafts.js";
import { createFileIndicators } from "./file-indicators.js";
import { createReviewerPicker, reviewerRoster } from "./reviewer-picker.js";
import { newFileListMemory } from "./file-tree.js";
import { observeAttachments } from "./attachment.js";
import { createReadingZoom } from "./reading-zoom.js";
import { installFileListResizing } from "./pane-resize.js";
import { mountSplitScroll } from "./split-scroll.js";
import * as diffModel from "./detail-model-diff.js";
import { createDiffStreamMarkup } from "./detail-diff-stream.js";
import { captureIphoneInlineSheet, openIphoneInlineSheet } from "./iphone-inline.js";
import { createCommands } from "./detail-commands.js";
import { createDetailMenu } from "./detail-menu.js";
import { installEvents } from "./detail-events.js";
import { installPhoneGestures } from "./detail-gestures.js";
import { threadNeedsResolution } from "./review-thread.js";

// Matches github::REVISION_CHANGED: the pull request moved while it was loading.
const revisionChanged = "The pull request revision changed. Sync the inbox and try again.";

function annotationLine(lines, annotation) {
  let start = 0;
  let end = lines.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    if (lines[middle].right < annotation.startLine) start = middle + 1;
    else end = middle;
  }
  return lines[start]?.right <= annotation.endLine ? lines[start] : undefined;
}

// The load layer of the detail pane. DetailPane.vue draws whatever `state` holds; this opens a pull
// request, loads its detail, files and ticket, and publishes them into the state. Commands, the
// delegated listeners, the context menus and the phone gestures live in ./detail-*.js and share
// this closure through `ctx`. repaint() resolves once the pane has patched, so callers can focus
// or scroll the new DOM; `flush` (Vue's nextTick in the app) says when that is.
export function createDetail({ element, state: shared = createDetailState(), flush = () => Promise.resolve(), engine, onClose, onUpdate, onSelect, onSwipePR, rowFor, onApprovalHeld, onApprovalUndone,
  loadPilot = loadControls, getDesktopMenu }) {

  let loadedSummary;
  let loadTimer;
  let queueReadAt = 0;
  const fileListMemories = new Map();
  // What the load layer, the commands and the listeners share besides the state.
  const session = { request: 0, resynced: undefined, retryRoute: undefined, lastCommentAnchor: undefined,
    changeLanding: undefined, scopeRequest: 0, previousPage: "conversation", contextRenderPending: false,
    openPendingDiff: false, suppressedFileSwipe: undefined, copiedTimer: undefined };
  const { expandedThreads } = shared;
  let mergeInfoRequest = 0;
  const { diagnostics, expandedCheckDetails, toggledFailures, drafts, inlineDrafts } = shared;
  const annotationRows = new WeakMap();

  shared.canJumpAnnotation = item => Boolean(annotationTarget(item));
  shared.replyDraft = thread => drafts.get(shared.selected)?.replies.get(thread);
  shared.commentDraft = () => drafts.get(shared.selected)?.comment ?? "";

  const reviewRange = () => fileModel.reviewRange(shared);

  const reviewingChanges = () => fileModel.reviewingChanges(shared);
  function followsComparison(route) { return Boolean(route?.followRevision && route.commit?.includes("...")); }
  function fileRef() { return reviewingChanges() ? source().updatedSha : shared.commit ?? source().updatedSha; }
  let selectedChecks;
  let failureRevision;
  const diffSearch = createDiffSearch();
  const changeGroupCache = new Map();
  let diffPreferences;
  const rememberedTabs = new Map();
  const scrollPages = new Map();
  const scopePaths = new Map();
  const mobile = document.body.classList.contains("mobile");
  const mac = document.body.classList.contains("mac");
  Object.assign(shared, { mobile, mac });
  const syncFileDivider = mobile ? undefined : installFileListResizing(element, {
    getWidth: () => shared.settings.fileListWidth,
    saveWidth: width => saveReadingPreference("fileListWidth", width),
    reportError: cause => showMessage(String(cause)),
    loadControls: loadPilot,
  });
  const readingPreferences = {};
  const confirmedReadingPreferences = {};
  const readingSaves = new Map();
  let readingSaveQueue = Promise.resolve();
  const readingZoom = createReadingZoom(element, { mobile, save: saveReadingZoom });
  let streamTimer;
  let streamItems = [];
  let plainDiff = "";
  let plainSlots = [];
  let splitScroll;
  let splitScope;
  const formInteraction = "form :focus, .mention-suggestions :focus, dialog[open]";
  const contextInteraction = `${formInteraction}, .pull-diff-options[open]`;
  const mentions = createMentionSuggestions({
    context: () => ({id: shared.selected, viewers: shared.viewerLogins, people: [
      {login: source().author, name: source().authorDisplayName},
      ...shared.data?.assignees ?? [],
      ...[...shared.data?.reviews ?? [], ...shared.data?.comments ?? [], ...(shared.data?.threads ?? []).flatMap(thread => thread.comments ?? [])]
        .map(item => item.author),
    ]}),
    search: (id, query) => engine("searchUsers", {id, query}),
  });
  const stream = createDiffStream({
    updateCurrent: updateStreamFile,
    updateVisible(items) {
      filePreview.setVisible(source(), items.flatMap(item => item.image ? [item.image] : []));
    },
    didMount() { splitScroll?.measure(); applyDiffFind(); paintChangeWalk(); },
  });
  const diffContext = createDiffContext({
    readText: request => engine("fileText", request),
    onReady() {
      if (element.querySelector(contextInteraction)) session.contextRenderPending = true;
      else void repaint();
    },
  });
  const fileIndicators = createFileIndicators({engine, onChange: refreshFailureAndFileIndicators});
  const rebuilt = createRebuiltPatch({ engine, onChange() {
    if (session.changeLanding?.path === shared.path && shared.tab === "files") {
      const { direction, arriving } = session.changeLanding;
      session.changeLanding = undefined;
      if (stepChange(direction, arriving)) return;
    }
    void repaint(scrollPosition());
  } });
  const filePreview = createFilePreview({ engine, onChange({id, path: filePath, headSha, baseRef}) {
    const pr = source();
    if (id !== shared.selected || pr.updatedSha !== headSha || pr.baseRef !== baseRef || shared.tab !== "files" || shared.commit) return;
    if (stream.refreshItem(JSON.stringify([filePath, "body"]))) return;
    if (filePath !== shared.path) return;
    void repaint(scrollPosition());
  } });
  const diffMarkup = createDiffStreamMarkup({
    state: shared, rebuilt, filePreview, diffContext, annotationsFor, inlineKey,
    streamScope: () => streamScope(),
    streamFiles,
  });
  const { buildStreamItems, prepareStreamFile, effectiveFile, searchableFiles, filePanel } = diffMarkup;
  shared.diffQuery = () => diffSearch.query;
  function streamFiles(files) { publishIndicators(); return diffModel.streamFiles(shared, files); }
  const outdatedThreads = path => diffModel.outdatedThreads(shared, path);
  const visiblePreviewKind = () => diffModel.visiblePreviewKind(shared);
  const canJumpToThread = () => diffModel.canJumpToThread(shared);
  observePreviewImages(element);
  observeAttachments(element, engine, () => shared.selected);
  const labelPicker = createDetailLabelPicker({
    mobile, native: mac, engine,
    selected: () => shared.selected,
    trigger: () => element.querySelector('[data-detail="manageLabels"]'),
    refresh: (id) => Promise.all([onUpdate?.(), shared.selected === id ? load() : undefined]),
  });
  const assigneePicker = createAssigneePicker({
    mobile, engine,
    trigger: () => element.querySelector('[data-detail="manageAssignees"]'),
    getContext: (id) => {
      if (id !== shared.selected) return;
      const pr = source();
      const account = pr.accountId && shared.viewerAccounts.find(item => item.enabled && item.id === pr.accountId);
      return {
        assignees: shared.data?.assignees ?? pr.assignees ?? [],
        viewer: account && { login: account.login, name: account.displayName || account.login, avatarUrl: account.avatarUrl },
      };
    },
    refresh(id, assignees) {
      if (id === shared.selected && assignees) {
        if (shared.summary) shared.summary = { ...shared.summary, assignees };
        if (shared.data) shared.data = { ...shared.data, assignees };
      }
      return Promise.all([onUpdate?.(), shared.selected === id ? load() : undefined]);
    },
  });
  const reviewerPicker = createReviewerPicker({
    mobile,
    search: (id, query) => engine("write", {id, kind:"searchReviewers", query}),
    submit: requestReviewer,
    trigger: reviewerTrigger,
  });



  shared.ticket = {
    mac, mobile, loadPilot, memory: shared.ticketStates,
    getIssue: () => model.currentTicket(shared),
    getPullRequest: () => shared.selected,
    write: (kind, payload) => engine("write", { ...payload, kind }),
    reload: () => load(undefined, { waitForTicket: true }),
    copy: (text) => engine("copyText", { text }),
  };

  // Work that waits for the pane to patch: scroll to restore, the zoom key, the capture of the
  // phone line-comment sheet (rebuilt with the diff stream), the menu whose origin gets focus.
  const pending = { waiting: false, scroll: undefined, readingKey: undefined, inlineSheet: undefined, splitOffsets: undefined, restoreMenu: undefined };
  let splitScrollEvents;

  // What a repaint needs before the DOM patches: the file indicators and the diff's stream items.
  function prepare() {
    if (shared.data && (shared.tab === "checks" || !mobile && shared.tab === "files" || mobile && hasFailingChecks(source()) && visibleTab() === "conversation")) {
      selectCheckIndicators(shared.tab === "files");
    } else fileIndicators.select();
    publishIndicators();
    session.contextRenderPending = false;
    plainDiff = "";
    plainSlots = [];
    // A second prepare() in the same tick sees an already-suspended pane, so capture once per paint.
    if (!pending.waiting) {
      const open = menu.current();
      pending.restoreMenu = open?.id === shared.selected && open?.generation === session.request && open?.tab === shared.tab ? open : undefined;
      pending.splitOffsets = splitScroll?.offsets();
      // Before suspend: it unmounts the Teleported sheet, taking its detent, scroll and caret along.
      pending.inlineSheet = mobile ? captureIphoneInlineSheet(element) : undefined;
    }
    menu.close();
    mentions.clear();
    splitScroll = undefined;
    stream.suspend();
    streamItems = [];
    if (!shared.selected || shared.tab !== "files" || !shared.path) {
      clearTimeout(streamTimer);
      diffContext.select();
    }
    if (!shared.selected || shared.tab !== "files" || !shared.path || shared.fileContents !== undefined || isFolded(shared.path)) rebuilt.select(null);
    if (!shared.selected || shared.tab !== "files" || !shared.path || shared.fileContents !== undefined || isFolded(shared.path) || !visiblePreviewKind()) filePreview.select(null);
    document.body.classList.toggle("detail-open", Boolean(shared.selected));
    if (!shared.selected) {
      document.body.classList.remove("detail-destination");
      return;
    }
    const pr = source();
    const finalBlock = shared.mergeVisible && mergeConfirmationBlock(pr);
    if (finalBlock) {
      shared.mergeVisible = undefined;
      shared.message = finalBlock;
    }
    const onDetail = shared.tab === "conversation" || shared.tab === "ticket";
    publishPhone(pr, onDetail);
    document.body.classList.toggle("detail-destination", mobile && !onDetail);
    shared.comparing = shared.loading && followsComparison(session.retryRoute) && !shared.commit && !shared.scopeNotice;
    pending.readingKey = paneLayout(shared).readingKey;
    if (!shared.data || visibleTab() !== "files" || shared.comparing) return;
    const files = scopedFiles();
    const bookmarks = shared.data.bookmarks ?? [];
    const chosen = files.find((file) => file.path === shared.path);
    if (!chosen) return;
    if (typeof document.createElement === "function") {
      prepareStreamFile(chosen, 400);
      streamItems = buildStreamItems(streamFiles(files), bookmarks);
    } else {
      // No browser (Node tests): draw the file as one string so its side effects still run.
      plainDiff = diffMarkup.filePanel(chosen, bookmarks, "all", undefined, undefined, plainSlots);
    }
  }

  function repaint(scroll) {
    prepare();
    if (scroll !== undefined) pending.scroll = scroll;
    pending.waiting = true;
    shared.paints++;
    return flush();
  }

  // DetailPane calls this after each patch. `diff` is DetailDiff's scroller, when the pane has one.
  shared.afterPaint = ({ diff }) => {
    if (!pending.waiting) return;
    pending.waiting = false;
    const sheet = pending.inlineSheet;
    pending.inlineSheet = undefined;
    syncFileDivider?.();
    const key = pending.readingKey;
    readingZoom.mount(shared.selected ? element.querySelector(".review-content") : undefined, key, shared.settings[key]);
    if (!shared.selected) return;
    if (diff) attachStream(diff);
    if (mobile && shared.inlineTarget) openIphoneInlineSheet(element, sheet, loadPilot);
    labelPicker.position();
    assigneePicker.position();
    reviewerPicker.position();
    const fileRows = element.querySelector(".mac-file-rows");
    if (fileRows) fileRows.scrollTop = shared.fileListState.scroll;
    applyDiffFind();
    paintChangeWalk();
    const origin = pending.restoreMenu;
    pending.restoreMenu = undefined;
    if (origin && document.activeElement === document.body) {
      (origin.value ? menu.fileListButton(origin.value) : element.querySelector(".header-title h2"))?.focus({preventScroll:true});
    }
    if (pending.scroll !== undefined) restoreScroll(pending.scroll);
    pending.scroll = undefined;
  };

  // hunkwork draws into DetailDiff's scroller, which persists across patches: reset what a fresh
  // scroller started with (sticky heading, page width, split scrollbars) before attaching.
  function attachStream(host) {
    const fontSize = Number(shared.settings.diffFontSize ?? 12);
    const scope = streamScope();
    const sticky = element.querySelector(".diff-stream-sticky");
    if (sticky) {
      sticky.innerHTML = "";
      delete sticky.dataset.streamFile;
      sticky.hidden = true;
    }
    host.style.removeProperty("--diff-page-width");
    splitScrollEvents?.abort();
    splitScrollEvents = new AbortController();
    if (!shared.wrap && shared.split) {
      splitScroll = mountSplitScroll(host, splitScope === scope ? pending.splitOffsets : undefined, splitScrollEvents.signal);
      splitScope = scope;
    } else if (!shared.wrap) {
      const columns = searchableFiles().reduce((widest, file) =>
        Math.max(widest, patchColumns(file, shared.hideWhitespace), contextColumns(diffContext.state(scope, file, shared.hideWhitespace)?.expansion)), 0);
      const paneWidth = (columns + (mobile ? 6 : 10)) * fontSize * 0.61 + 32;
      if (columns) host.style.setProperty("--diff-page-width", `${paneWidth}px`);
    }
    stream.attach(host, scope, streamItems, shared.path, JSON.stringify([host.clientWidth, shared.split, shared.wrap, shared.hideWhitespace, shared.settings.diffFontSize]));
    updateStreamFile(shared.path, host.scrollLeft > 0);
  }

  function applyPendingContext() {
    if (session.contextRenderPending && !element.querySelector(contextInteraction)) void repaint();
  }

  async function open(id, row, route) {
    if (id === shared.selected) {
      const current = shared.summary ?? shared.data?.pr;
      const changedHead = row?.updatedSha && current?.updatedSha && row.updatedSha !== current.updatedSha;
      const changedBase = row?.baseRef && current?.baseRef && row.baseRef !== current.baseRef;
      if (!id) return;
      if (!changedHead && !changedBase) {
        if (route?.ticket) {
          changeTab("ticket");
          void repaint();
        }
        const changedTicket = row && row.ticketUrl !== loadedSummary?.ticketUrl;
        const changedBucket = mobile && row?.bucket && row.bucket !== loadedSummary?.bucket;
        // Another approval can leave both the commit and GitHub's overall decision unchanged.
        const changedReviews = row && ["reviewCount", "reviewerCount", "reviewDecision", "hasApprovedReview"]
          .some(key => row[key] !== loadedSummary?.[key]);
        const changedAssignees = row && JSON.stringify(row.assignees ?? []) !== JSON.stringify(loadedSummary?.assignees ?? []);
        const changedConflict = typeof row?.conflicted === "boolean" && row.conflicted !== current?.conflicted;
        const changedPathRules = row && JSON.stringify(row.pathRules ?? []) !== JSON.stringify(shared.summary?.pathRules ?? []);
        // The app calls this on every poll. A queued row takes the row's merge state when it
        // changes, and reads its queue from the network again every 30 s.
        if (shared.data && typeof row?.inMergeQueue === "boolean") {
          const changedQueue = row.inMergeQueue !== current?.inMergeQueue;
          const changedMerge = JSON.stringify([row.mergeStatus, row.mergeRequest]) !==
            JSON.stringify([shared.data.pr?.mergeStatus, shared.data.pr?.mergeRequest]);
          if (changedQueue || row.inMergeQueue && changedMerge) {
            shared.summary = row;
            shared.data.pr = {...shared.data.pr, inMergeQueue: row.inMergeQueue, mergeRequest: row.mergeRequest, mergeStatus: row.mergeStatus};
          }
          if (changedQueue || row.inMergeQueue && Date.now() - queueReadAt >= 30_000) {
            queueReadAt = Date.now();
            void loadMergeInfo({queueOnly: true});
          }
        }
        if (changedConflict) {
          if (!row.conflicted && shared.message === finalMergeBlock(source())) shared.message = "";
          shared.summary = row;
          syncInboxConflict();
        }
        if (changedPathRules) shared.summary = row;
        if ((changedTicket || changedBucket || changedReviews || changedAssignees) && shared.data && !shared.busy && !shared.loading &&
            !element.querySelector(formInteraction)) {
          shared.summary = row;
          await load();
        } else if (changedConflict || changedPathRules) renderStatusUpdate();
        return;
      }
      if (mobile && !route) {
        if (followsComparison(session.retryRoute)) route = session.retryRoute;
        else if (shared.data) route = { ...phoneRoute(), followRevision: true, diffPosition: shared.commit ? undefined : stream.capturePosition() };
      }
    }
    labelPicker.close();
    assigneePicker.close();
    reviewerPicker.close();
    stream.suspend();
    clearTimeout(streamTimer);
    clearTimeout(loadTimer);
    diffContext.select();
    fileIndicators.select();
    inlineDrafts.clear();
    rebuilt.clear();
    filePreview.clear();
    shared.renderedMarkdown.clear();
    if (shared.selected !== id) {
      session.resynced = undefined;
      shared.hideTestFilesOverride = undefined;
    }
    shared.selected = id;
    shared.summary = row;
    shared.data = undefined;
    shared.error = undefined;
    session.retryRoute = undefined;
    shared.message = "";
    shared.tab = "ticket";
    shared.path = undefined;
    session.openPendingDiff = false;
    shared.fileListState = (mobile ? undefined : fileListMemories.get(id)) ?? newFileListMemory();
    if (id && !mobile) {
      fileListMemories.delete(id);
      fileListMemories.set(id, shared.fileListState);
      if (fileListMemories.size > 48) fileListMemories.delete(fileListMemories.keys().next().value);
    }
    shared.fileFolds.clear();
    shared.changePosition = undefined;
    session.changeLanding = undefined;
    changeGroupCache.clear();
    expandedThreads.clear();
    session.lastCommentAnchor = undefined;
    shared.outdatedExpanded.clear();
    shared.outdatedSheetPath = undefined;
    selectDraft(shared, id);
    shared.mergeVisible = false;
    shared.mergeLater = shared.queueDetail = undefined;
    mergeInfoRequest++;
    diagnostics.clear();
    expandedCheckDetails.clear();
    shared.diffFind = false;
    shared.diffMenuVisible = false;
    diffSearch.setQuery("");
    shared.quiet = false;
    shared.descriptionExpanded = false;
    shared.showingResolved = false;
    shared.focusFolded = true;
    session.previousPage = "conversation";
    scrollPages.clear();
    scopePaths.clear();
    shared.commit = undefined;
    shared.commitFiles = undefined;
    session.scopeRequest++;
    shared.scopeNotice = "";
    selectedChecks = undefined;
    shared.bookmarkFilter = false;
    toggledFailures.clear();
    failureRevision = undefined;
    element.scrollTop = 0;
    if (id) {
      // Known before the detail arrives, so the loading header is drawn at the reading zoom.
      shared.settings = {...diffPreferences, ...readingPreferences};
      shared.split = undefined;
      shared.wrap = undefined;
      await load(route);
    } else {
      session.request++;
      void repaint();
    }
  }

  function displayData(next, route) {
    const firstLoad = !shared.data;
    // A saved conversation can predate an assignment that the inbox already confirmed.
    if (next.errors?.detail) {
      next.assignees = next.ranked?.assignees ?? next.pr?.assignees ?? next.assignees;
    }
    shared.data = next;
    mergeSelectedChecks();
    syncInboxConflict();
    shared.settings = {...next.preferences, ...diffPreferences, ...readingPreferences};
    applyReadingPreferences();
    if (firstLoad && !route?.ticket) {
      const initial = document.body.classList.contains("focus-mode") ? "files"
        : rememberedTabs.get(shared.selected) ?? shared.settings.firstDetailTab;
      if (!mobile && ["conversation", "files", "checks", "ticket", "stack"].includes(initial)) {
        shared.tab = initial === "stack" && !stackItems().length ? "conversation" : initial;
      }
    }
    syncTestFileSelection();
    if (session.openPendingDiff) openFirstPhoneDiff();
    const pr = source();
    if (firstLoad && mobile && route?.id === shared.selected && !route.overview) {
      const sameRevision = route.head === pr.updatedSha && route.base === pr.baseRef &&
        (!shared.summary?.updatedSha || route.head === shared.summary.updatedSha) && (!shared.summary?.baseRef || route.base === shared.summary.baseRef);
      if (!sameRevision && !route.followRevision) return false;
      shared.tab = route.tab;
      session.previousPage = route.previousPage;
      shared.bookmarkFilter = route.bookmarkFilter;
      shared.descriptionExpanded = route.descriptionExpanded;
      shared.quiet = route.quietStatus;
      if (sameRevision) {
        shared.commit = route.commit;
        shared.commitFiles = route.commitFiles;
        shared.path = route.path;
        syncTestFileSelection();
        for (const [key, position] of route.pages) scrollPages.set(key, position);
        for (const [file, folded] of route.folds) shared.fileFolds.set(file, folded);
      } else if (!followsComparison(route)) {
        shared.path = scopedFiles().some(file => file.path === route.path) ? route.path : undefined;
        if (shared.path && route.diffPosition?.path === shared.path) {
          stream.storePosition(streamScope(), route.diffPosition);
        }
      }
      return sameRevision;
    }
    return false;
  }

  function mergeSelectedChecks() {
    if (!shared.data?.pr || !selectedChecks) return false;
    const { update, row } = selectedChecks;
    if (update.id !== shared.data.pr.id || update.headSha !== shared.data.pr.updatedSha ||
        update.baseRef !== shared.data.pr.baseRef || (shared.data.checkRevision ?? 0) > update.revision) return false;
    if ((shared.data.checkRevision ?? 0) < update.revision) {
      shared.data.checks = update.checks;
      shared.data.checkCount = update.count;
      shared.data.checkRevision = update.revision;
      shared.data.state = update.state;
      shared.data.pr = { ...shared.data.pr, checks: update.rollup, state: update.state, mergeStatus: row?.mergeStatus ?? shared.data.pr.mergeStatus };
      delete shared.data.errors?.checks;
    }
    if (row) shared.data.ranked = row;
    return true;
  }

  function applyChecks(update, row) {
    if (!update || update.id !== shared.selected || update.revision <= (selectedChecks?.update.revision ?? 0)) return;
    selectedChecks = { update, row };
    if (mergeSelectedChecks()) renderStatusUpdate();
  }

  function syncInboxConflict() {
    if (!shared.data?.pr || typeof shared.summary?.conflicted !== "boolean") return;
    if (shared.summary.conflicted === shared.data.pr.conflicted && shared.summary.conflicted === shared.data.ranked?.conflicted) return;
    shared.data.ranked = shared.summary;
    shared.data.pr = { ...shared.data.pr, conflicted: shared.summary.conflicted, mergeStatus: shared.summary.mergeStatus };
  }

  function renderStatusUpdate() {
    // Replacing a focused WebKit form would interrupt its keyboard and text selection.
    if (element.querySelector(contextInteraction) && !(shared.mergeVisible && mergeConfirmationBlock(source()))) {
      session.contextRenderPending = true;
      if (!mobile && shared.data && shared.tab === "files") {
        selectCheckIndicators();
        refreshMacFileIndicators();
      }
      return;
    }
    void repaint(scrollPosition());
  }

  async function load(route = shared.data ? undefined : session.retryRoute, { waitForTicket = false, retry = false } = {}) {
    const generation = ++session.request;
    const id = shared.selected;
    // Swiping through the inbox keeps the overview available even on PRs awaiting re-review.
    const initialOpen = !shared.data && !route;
    const initialScopeRequest = session.scopeRequest;
    loadedSummary = shared.summary;
    let scroll = route?.followRevision ? 0 : scrollPosition();
    clearTimeout(loadTimer);
    shared.loading = true;
    shared.error = undefined;
    session.retryRoute = route;
    void repaint();
    if (mobile && !shared.data) {
      loadTimer = setTimeout(() => {
        if (generation !== session.request || shared.data) return;
        shared.error = "The request did not come back.";
        shared.loading = false;
        void repaint();
      }, 10_000);
    }
    if (!shared.data) {
      engine("cachedDetail", { id }).then((cached) => {
        if (!cached || generation !== session.request || !shared.loading || shared.data) return;
        const resumed = displayData(cached, route);
        void repaint(resumed ? route.position : undefined);
      }).catch(() => {}); // The network request handles cache misses and read failures.
    }
    try {
      if (retry) {
        await engine("retryRateLimit", { id });
        if (generation !== session.request) return;
      }
      // Files and the ticket load alongside the conversation. An unknown head waits
      // for the conversation's, and an early cache hit leaves the files to that reply.
      const {updatedSha: head, baseRef: base} = source();
      const early = { head, base,
        files: head && base ? settle(engine("detailFiles", {...filesRevision(id, head, base), onlyMissing: true})) : undefined,
        ticket: settle(engine("detailTicket", { id })) };
      const next = await engine("detail", { id });
      if (generation !== session.request) return;
      if (next === null) {
        await onUpdate();
        return;
      }
      if (next?.errors?.detail === revisionChanged && await resync(id)) return;
      // The engine moved the row to GitHub's newer head or base. Keep the view on it, and let
      // the list pick up the row from local state (no request).
      const moved = next?.pr?.updatedSha && shared.summary?.updatedSha && (next.pr.updatedSha !== shared.summary.updatedSha || next.pr.baseRef !== shared.summary.baseRef);
      if (moved) shared.summary = {...shared.summary, updatedSha: next.pr.updatedSha, baseRef: next.pr.baseRef};
      if (moved) {
        shared.queueDetail = shared.mergeLater = undefined;
        diagnostics.clear();
        expandedCheckDetails.clear();
      }
      if (shared.data) scroll = scrollPosition();
      // A refresh keeps the ticket on screen while `detailTicket` fetches it again.
      if (next?.ticketPending && shared.data?.pr?.id === id && shared.data.linear) next.linear ??= shared.data.linear;
      if (displayData(next, route)) scroll = route.position;
      shared.error = undefined;
      const ticketRefresh = loadPending(id, next, early, generation);
      void loadMergeInfo();
      if (moved) void onUpdate();
      const pr = source();
      const followComparison = mobile && followsComparison(route) &&
        (route.head !== pr.updatedSha || route.base !== pr.baseRef) && initialScopeRequest === session.scopeRequest;
      if (followComparison) {
        if (reviewRange()) {
          await selectDiffScope(reviewRange(), route.path);
        } else {
          await selectDiffScope("", route.path);
          shared.scopeNotice = pr.lastReviewedSha === pr.updatedSha
            ? "You have reviewed the current revision. Showing the full diff."
            : "The reviewed commit is unavailable. Showing the full diff.";
        }
      } else if (reviewingChanges() && shared.commit !== reviewRange()) {
        await selectDiffScope("");
      } else if (initialOpen && initialScopeRequest === session.scopeRequest && isOpen(pr) && !pr.mine &&
          pr.updatedSha && pr.updatedSha !== pr.lastReviewedSha &&
          (pr.tier === 3 || pr.rerequested || (pr.bucket === "needsMyReview" && pr.lastReviewedSha))) {
        shared.tab = "files";
        if (reviewRange()) {
          await selectDiffScope(reviewRange());
        } else if (!pr.lastReviewedSha) {
          shared.scopeNotice = "The reviewed commit is unavailable. Showing the full diff.";
        }
      }
      if (waitForTicket) await ticketRefresh;
      if (generation === session.request) session.retryRoute = undefined;
    } catch (cause) {
      if (generation !== session.request) return;
      shared.error = String(cause);
    } finally {
      if (generation === session.request) {
        clearTimeout(loadTimer);
        shared.loading = false;
        const latestScroll = waitForTicket && visibleTab() === "ticket" ? scrollPosition() : scroll;
        void repaint(latestScroll);
      }
    }
  }

  async function loadMergeInfo({queueOnly = false} = {}) {
    const pr = source();
    if (!shared.data || !isOpen(pr) || !pr.updatedSha || !pr.baseRef) return;
    const context = {id: pr.id, head: pr.updatedSha, base: pr.baseRef};
    const generation = ++mergeInfoRequest;
    const current = () => generation === mergeInfoRequest && shared.selected === context.id &&
      source().updatedSha === context.head && source().baseRef === context.base;
    const queue = (pr.inMergeQueue || shared.queueDetail?.inQueue)
      ? engine("queueDetail", context).then(result => {
          if (current() && result) {
            shared.queueDetail = result;
            renderStatusUpdate();
          }
        }).catch(() => {}) : Promise.resolve();
    if (queueOnly || pr.inMergeQueue || pr.draft ||
        !(shared.data.canUpdate || pr.canUpdate || pr.mine || shared.mergeLater)) return queue;
    const options = engine("mergeLaterOptions", context).then(result => {
      if (current() && result) {
        shared.mergeLater = {...result, ...context};
        renderStatusUpdate();
      }
    }).catch(() => {});
    await Promise.all([queue, options]);
  }

  // The pull request moved between two requests (say, a push between the conversation and
  // the file list). Load once more per revision: the engine moves the row from that same
  // response. A row that fails twice shows the error. Returns false when it did nothing.
  async function resync(id) {
    const {updatedSha: head, baseRef: base} = source();
    const key = JSON.stringify([id, head, base]);
    if (session.resynced === key) return false;
    session.resynced = key;
    await onUpdate(); // Local state only: a sync may already hold a newer row, which re-opens.
    if (shared.selected === id && source().updatedSha === head && source().baseRef === base) await load();
    return true;
  }

  // The revision the view shows, so the engine can catch the inbox up before loading files.
  function filesRevision(id, headSha, baseRef) {
    return headSha && baseRef ? {id, headSha, baseRef} : {id};
  }

  // Resolves to {value} or {error}, so a result nobody reads never rejects unhandled.
  function settle(promise) {
    return promise.then(value => ({value}), cause => ({error: cause}));
  }

  // The engine returns the conversation first; files and the Linear ticket follow on their own.
  function loadPending(id, loaded, early, generation) {
    const sameDetail = () => shared.selected === id && generation === session.request && shared.data === loaded;
    const fill = (apply) => {
      if (!sameDetail()) return;
      const key = scrollKey();
      apply();
      void repaint(key === scrollKey() ? scrollPosition() : scrollPages.get(scrollKey()) ?? 0);
    };
    // The early file request ran against the old row when the conversation moved it.
    // The early request is reused only for exactly the revision the conversation came back
    // with: a newer one (the engine synced the inbox first) or an unknown early head asks again.
    const sameRevision = early?.files && early.head === loaded.pr?.updatedSha && early.base === loaded.pr?.baseRef;
    if (loaded.filesPending) {
      const ask = () => settle(engine("detailFiles", filesRevision(id, loaded.pr?.updatedSha, loaded.pr?.baseRef)));
      // A null early answer means the files were cached then; they are not in this reply.
      const request = sameRevision ? early.files.then(result => result.value === null ? ask() : result) : ask();
      request.then(async ({value: files, error: cause}) => {
        if (cause === undefined) return fill(() => {
          shared.data.files = files;
          delete shared.data.filesPending;
          if (session.openPendingDiff) openFirstPhoneDiff();
          if (!mobile && shared.tab === "files" && !shared.path) shared.path = initialStreamPath();
        });
        if (String(cause) === revisionChanged && sameDetail() && await resync(id)) return;
        fill(() => {
          session.openPendingDiff = false;
          delete shared.data.filesPending;
          shared.data.errors = {...shared.data.errors, files: String(cause)};
        });
      });
    }
    if (loaded.ticketPending) return (early?.ticket ?? settle(engine("detailTicket", { id }))).then(({value: ticket, error: cause}) =>
      fill(() => {
        if (cause === undefined) {
          shared.data.linear = ticket;
          delete shared.data.linearError;
        }
        else shared.data.linearError = String(cause);
        delete shared.data.ticketPending;
      }));
  }

  const source = () => model.source(shared);

  // iPhone gates review on viewerCanReview (open, not draft, not yours); Mac only on
  // !viewerDidAuthor and disables the buttons when the PR is not open.
  function canReview(pr) {
    return canReviewPr(shared, pr);
  }

  const hasTicket = () => model.hasTicket(shared);

  const visibleTab = () => model.visibleTab(shared);

  const stackItems = () => model.stackItems(shared);





  function currentRoster() {
    return reviewerRoster(source().author ?? shared.data?.author, shared.data?.reviewers, shared.data?.reviews);
  }






  function commentTargets(file, unresolvedOnly = false) {
    if (!file?.patch) return [];
    const known = new Set((shared.data.threads ?? []).filter(thread =>
      thread.path === file.path && thread.line && (!unresolvedOnly || threadNeedsResolution(thread, shared.data?.author ?? source().author)))
      .map(thread => `${thread.side ?? "RIGHT"}:${thread.line}`));
    const anchors = new Map();
    for (const pair of patchRows(file, shared.split, shared.hideWhitespace)) {
      for (const line of new Set(pair)) {
        if (!line) continue;
        for (const [side, number] of [["LEFT", line.left], ["RIGHT", line.right]]) {
          const key = `${side}:${number}`;
          if (known.has(key)) anchors.set(key, {key, row:line.id, side});
        }
      }
    }
    return [...anchors.values()];
  }

  // The closure-owned inputs the phone sections read through the shared state, published before
  // each paint: navigation context, merge status for the verdict, and the stack chain.
  function publishPhone(pr, onDetail) {
    shared.phone = {
      onDetail, menu: shared.diffMenuVisible,
      files: shared.tab === "files" && !shared.path ? fileList().length : 0,
      canJump: Boolean(canJumpToThread()),
      merge: mergeBlock(pr), stackBlock: stackMergeBlock(pr), own: Boolean(authoredByViewer(pr)),
      chain: stackItems().map(item => ({...item, ...rowFor?.(item.id)})),
    };
  }

  const hasRunningChecks = (pr) => model.hasRunningChecks(shared, pr);
  const finishedMergeState = (pr) => mergeModel.finishedMergeState(shared, pr);
  const finalMergeBlock = (pr) => mergeModel.finalMergeBlock(shared, pr);
  const stackMergeBlock = (pr) => mergeModel.stackMergeBlock(shared, pr);
  const mergeBlock = (pr) => mergeModel.mergeBlock(shared, pr);
  const mergeConfirmationBlock = (pr) => mergeModel.mergeConfirmationBlock(shared, pr);
  const mergeMethods = () => mergeModel.mergeMethods(shared);
  const authoredByViewer = (pr) => mergeModel.authoredByViewer(shared, pr);
  const needsRereview = mergeModel.needsRereview;

  async function loadConversationPage(section, threadId) {
    const active = shared.data;
    const thread = threadId && active.threads?.find(item => item.id === threadId);
    const page = threadId ? thread?.commentsPage : active.conversationPages?.[section];
    if (!page?.cursor) return;
    const {updatedSha: head, baseRef: base} = source();
    const result = await engine("conversationPage", {id: shared.selected, section, threadId, cursor: page.cursor, head, base});
    if (shared.data !== active || result.section !== section || result.threadId !== threadId) return;
    const target = thread ?? active;
    const field = thread ? "comments" : section;
    const old = target[field] ?? [];
    if ((thread ? thread.commentsPage : active.conversationPages[section]) !== page) return;
    const key = item => item.id ?? item.sha ?? item.login ?? item.name;
    const known = new Set(old.map(key).filter(Boolean));
    const added = result.items.filter(item => !known.has(key(item)));
    target[field] = page.direction === "before" ? [...added, ...old] : [...old, ...added];
    if (thread) {
      thread.commentsPage = result.page;
      expandedThreads.add(threadId);
    } else {
      active.conversationPages[section] = result.page;
    }
  }

  const isFolded = path => fileModel.isFolded(shared, path);

  const scopedFiles = () => fileModel.scopedFiles(shared);

  // Components and the legacy diff read the file indicators from the state; publish only changes.
  function publishIndicators() {
    const next = fileIndicators.state();
    if (next.failures !== shared.indicators.failures || next.basePaths !== shared.indicators.basePaths) shared.indicators = next;
    const failures = fileIndicators.failureState();
    if (failures !== shared.failures) shared.failures = failures;
  }
  const fileListInfo = fileFiles => { publishIndicators(); return fileModel.fileListInfo(shared, fileFiles); };

  const diagnosticFor = (id) => model.diagnosticFor(shared, id);
  const diagnosticKey = model.diagnosticKey;

  async function loadCheckDiagnostics(checkId) {
    const pr = source();
    const check = shared.data?.checks?.find(item => item.id === checkId);
    if (!check || !pr.updatedSha || !pr.baseRef || diagnosticFor(checkId)?.loading) return;
    const key = diagnosticKey(pr, check);
    const entry = {key, loading: true};
    diagnostics.set(checkId, entry);
    refreshFailureAndFileIndicators();
    try {
      const result = await engine("checkDiagnostics", {
        id: pr.id, head: pr.updatedSha, base: pr.baseRef, checkId,
      });
      if (diagnosticFor(checkId) !== entry) return;
      if (result?.headSha !== pr.updatedSha || result.checkId !== checkId) throw new Error(revisionChanged);
      entry.value = result;
    } catch (cause) {
      entry.error = String(cause);
    } finally {
      entry.loading = false;
    }
  }

  function annotationTarget(item) {
    if (!item) return;
    const file = shared.data?.files?.find(file => file.path === item.path);
    if (!file) return;
    const patch = effectiveFile(file, rebuilt.state(source(), file, {commit: undefined}));
    return annotationLine(annotationLines(patch), item);
  }

  function annotationLines(file) {
    const cached = annotationRows.get(file);
    if (cached && cached.hideWhitespace === shared.hideWhitespace) return cached.lines;
    const lines = patchRows(file, false, shared.hideWhitespace).flat().filter(line => Number.isInteger(line?.right));
    annotationRows.set(file, {hideWhitespace: shared.hideWhitespace, lines});
    return lines;
  }

  function annotationsFor(file) {
    if (shared.commit || !diagnostics.size) return undefined;
    const byLine = new Map();
    for (const check of shared.data.checks ?? []) {
      for (const item of diagnosticFor(check.id)?.value?.annotations ?? []) {
        if (item.path !== file.path) continue;
        const line = annotationLine(annotationLines(file), item);
        if (line) byLine.set(line.right, [...byLine.get(line.right) ?? [], {...item, checkName: check.name}]);
      }
    }
    return byLine;
  }

  function selectCheckIndicators(includeBase = true) {
    const pr = source();
    const checks = shared.data.checks ?? pr.checkRuns ?? [];
    const revision = JSON.stringify([pr.id, pr.updatedSha, pr.baseRef, shared.data.checkRevision ?? 0]);
    if (revision !== failureRevision) {
      failureRevision = revision;
      toggledFailures.clear();
    }
    fileIndicators.select({...pr, conflicted: includeBase && pr.conflicted},
      checks.filter(check => failingCheck.test(checkState(check))));
  }

  function refreshFailureAndFileIndicators() {
    refreshMacFileIndicators();
    // The Vue checks list re-reads the failure report and the in-place check collections.
    shared.failures = fileIndicators.failureState();
    shared.paints++;
  }

  const fileList = (fileFiles, info) => { publishIndicators(); return fileModel.fileList(shared, fileFiles, info); };


  function updateCodeSize() {
    const size = Number(shared.settings.diffFontSize ?? 12);
    element.style.setProperty("--diff-font-size", `${size >= 8 && size <= 32 ? size : 12}px`);
  }

  function applyReadingPreferences() {
    shared.split = !mobile && shared.settings.diffLayout === "split";
    shared.wrap = shared.settings.wrapLongLines === true;
    const previousWhitespace = shared.hideWhitespace;
    shared.hideWhitespace = shared.settings.showWhitespaceChanges === false;
    if (shared.hideWhitespace !== previousWhitespace && shared.changePosition?.ids) {
      shared.changePosition = diffModel.regroupedPosition(shared, searchableFiles().find(item => item.path === shared.path));
    }
    updateCodeSize();
  }

  function setDiffPreferences(next) {
    if (!next) return;
    const changed = Object.keys(next).some(key => key !== "fileListWidth" && shared.settings[key] !== next[key]);
    const resize = next.fileListWidth !== undefined && next.fileListWidth !== shared.settings.fileListWidth;
    diffPreferences = { ...next };
    if (!changed && !resize) return;
    const testDefaultChanged = "hideTestFiles" in next &&
      (next.hideTestFiles === true) !== (shared.settings.hideTestFiles === true);
    if (testDefaultChanged) shared.hideTestFilesOverride = undefined;
    // A zoom pinched this session wins over the stored one until its save comes back.
    shared.settings = {...shared.settings, ...next, ...readingPreferences};
    if (resize) syncFileDivider?.();
    if (!changed) return;
    applyReadingPreferences();
    if (shared.selected && shared.data) {
      const moved = testDefaultChanged && syncTestFileSelection();
      if (shared.tab === "files") void repaint(moved ? 0 : scrollPosition());
    }
  }

  async function saveReadingPreference(key, value) {
    const updated = await engine("saveSettings", {preferences: {[key]: value}});
    setDiffPreferences({...diffPreferences, [key]: updated?.preferences?.[key] ?? value});
    await onUpdate?.();
  }

  function saveReadingZoom(key, value) {
    const id = shared.selected;
    const save = Symbol();
    confirmedReadingPreferences[key] ??= shared.settings[key] ?? 1;
    readingSaves.set(key, save);
    readingPreferences[key] = shared.settings[key] = value;
    readingSaveQueue = readingSaveQueue.then(async () => {
      let failure;
      try {
        const updated = await engine("saveSettings", { preferences: { [key]: value } });
        confirmedReadingPreferences[key] = updated?.preferences?.[key] ?? value;
      } catch (cause) {
        failure = cause;
      }
      if (readingSaves.get(key) !== save) return;
      readingSaves.delete(key);
      const confirmed = confirmedReadingPreferences[key];
      readingPreferences[key] = shared.settings[key] = confirmed;
      if (confirmed !== value) readingZoom.restore(key, confirmed);
      if (failure && shared.selected === id) showMessage(String(failure));
    });
  }

  // The file list island reads `indicators`; republish them and let it patch the rows in place.
  function refreshMacFileIndicators() {
    if (menu.current()?.value) menu.close(true);
    publishIndicators();
    shared.paints++;
  }

  function streamScope() {
    const pr = source();
    return JSON.stringify([shared.selected, pr.updatedSha, pr.baseRef, shared.commit]);
  }

  function initialStreamPath() {
    const files = streamFiles();
    const remembered = stream.pathFor(streamScope());
    return files.some(item => item.path === remembered) ? remembered : files[0]?.path;
  }

  function syncTestFileSelection() {
    const hidden = shared.path && fileModel.hidesTestFiles(shared) && fileModel.isTestFile(shared.path);
    if (!hidden && (shared.path || mobile || shared.tab !== "files")) return false;
    const next = !mobile && shared.tab === "files" ? initialStreamPath() : undefined;
    if (next === shared.path) return false;
    switchFile(next);
    diffSearch.clearPosition();
    return true;
  }

  function revealFileRow() {
    const fileRow = !mobile && menu.fileListButton(shared.path);
    const rows = fileRow && fileRow.closest(".mac-file-rows");
    if (!rows) return;
    const row = fileRow.getBoundingClientRect();
    const list = rows.getBoundingClientRect();
    rows.scrollTop += row.top - list.top - (list.height - row.height) / 2;
    shared.fileListState.scroll = rows.scrollTop;
  }

  function updateStreamFile(next, sticky) {
    if (shared.tab !== "files" || !next) return;
    const changed = next !== shared.path;
    if (changed) {
      switchFile(next);
      revealFileRow();
      const navigation = element.querySelector(".phone-navigation");
      if (navigation) publishPhone(source(), false);
      const scope = streamScope();
      streamTimer = setTimeout(() => {
        const file = shared.tab === "files" && shared.path === next && streamScope() === scope &&
          scopedFiles().find(item => item.path === next);
        if (!file) return;
        const beforeRebuild = rebuilt.state(source(), file, {commit: shared.commit});
        const beforePreview = filePreview.state(source(), file);
        prepareStreamFile(file, 0);
        if (beforeRebuild !== rebuilt.state(source(), file, {commit: shared.commit}) ||
            beforePreview !== filePreview.state(source(), file)) void repaint();
      }, 400);
    }
    const overlay = element.querySelector(".diff-stream-sticky");
    if (overlay) {
      if (overlay.dataset.streamFile !== next || !overlay.innerHTML) {
        const file = scopedFiles().find(item => item.path === next);
        overlay.dataset.streamFile = next;
        overlay.innerHTML = file ? filePanel(file, shared.data.bookmarks ?? [], "header") : "";
      }
      overlay.hidden = !sticky;
    }
  }

  function paintChangeWalk(scroll = false) {
    if (mobile || shared.tab !== "files" || shared.changePosition?.path !== shared.path || !shared.changePosition?.ids) return;
    const ids = new Set(shared.changePosition.ids);
    let anchor;
    for (const node of element.querySelectorAll("[data-diff-line], [data-change-line]")) {
      if (node.closest("[data-stream-file]") && node.closest("[data-stream-file]").dataset.streamFile !== shared.path) continue;
      const id = Number(node.dataset.diffLine ?? node.dataset.changeLine);
      if (!ids.has(id)) continue;
      const row = node.closest(".diff-row") ?? node;
      row.classList.add("current-change");
      if (id === shared.changePosition.ids[0]) anchor ??= row;
    }
    if (scroll && !stream.jump(shared.path, shared.changePosition.ids[0])) anchor?.scrollIntoView({ block: "center", inline: "nearest" });
  }

  function stepChange(direction, arriving = false) {
    if (mobile || shared.tab !== "files" || !shared.path) return false;
    const files = new Map(streamFiles().map(file => [file.path, file]));
    const pr = source();
    const position = walkChange([...files.keys()], shared.path, direction, filePath => {
      const file = files.get(filePath);
      if (!file || file.binary || isFolded(filePath)) return;
      const preview = filePreviewKind(file, shared.commit);
      if (preview === "image" || (preview === "markdown" && shared.renderedMarkdown.has(filePath))) return;
      const recovered = rebuilt.state(pr, file, {commit: shared.commit});
      const patch = file.patch || recovered.patch;
      if (patch) {
        const cached = changeGroupCache.get(filePath);
        if (cached?.patch === patch && cached.hideWhitespace === shared.hideWhitespace) return cached;
        const ready = { patch, hideWhitespace: shared.hideWhitespace, groups: changeGroups(patch, shared.hideWhitespace) };
        changeGroupCache.set(filePath, ready);
        return ready;
      }
      if (recovered.status === "loading" || (recovered.status === "idle" && !shared.commit && pr.updatedSha && pr.baseRef && (file.additions > 0 || file.deletions > 0))) {
        return { waiting: true };
      }
    }, { selected: shared.changePosition, arriving });
    if (!position) return false;
    const crossed = position.path !== shared.path;
    const scroll = scrollPosition();
    if (crossed) {
      switchFile(position.path);
      diffSearch.clearPosition();
    } else if (position.ids || position.waiting) shared.fileContents = undefined;
    shared.changePosition = position;
    session.changeLanding = position.waiting ? { path: shared.path, direction, arriving: crossed || arriving } : undefined;
    void repaint(crossed ? scrollPages.get(scrollKey()) ?? 0 : scroll).then(() => {
      if (crossed) revealFileRow();
      paintChangeWalk(true);
    });
    return true;
  }

  function applyDiffFind() {
    if (!shared.diffFind || shared.tab !== "files" || !shared.path) return;
    diffSearch.update(searchableFiles(), shared.hideWhitespace);
    if (element.querySelector(".diff-stream-scroll")) {
      for (const node of element.querySelectorAll(".diff-stream-item")) diffSearch.paint(node, node.dataset.streamFile);
    } else diffSearch.paint(element, shared.path);
    shared.diffFindCount = diffSearch.summary();
  }

  function stepDiffFind(direction) {
    if (!shared.diffFind || shared.tab !== "files" || !shared.path) return false;
    if (!diffSearch.query) return true;
    diffSearch.update(searchableFiles(), shared.hideWhitespace);
    const match = diffSearch.step(shared.path, direction);
    if (!match) return true;
    const previewed = !shared.commit && shared.renderedMarkdown.delete(match.path);
    const reveal = () => {
      if (!stream.jump(match.path, match.row)) element.querySelector(".diff-match.current-match")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    if (match.path !== shared.path || isFolded(shared.path) || shared.fileContents !== undefined || previewed) {
      switchFile(match.path);
      shared.fileFolds.set(match.path, false);
      void repaint(scrollPages.get(scrollKey()) ?? 0).then(() => { revealFileRow(); reveal(); });
      return true;
    }
    applyDiffFind();
    reveal();
    return true;
  }

  function closeDiffFind() {
    if (!shared.diffFind || shared.tab !== "files" || !shared.path) return false;
    command("closeFind");
    return true;
  }

  const hasFailingChecks = (pr) => model.hasFailingChecks(shared, pr);

  function refreshCheckDurations() {
    if (visibleTab() !== "checks" || !shared.data || !model.hasRunningChecks(shared, source())) return;
    shared.clock = Date.now();
  }

  function reviewerTrigger(target) {
    if (!target) return element.querySelector('[data-detail="openReviewerPicker"]');
    return [...element.querySelectorAll('[data-detail="askReviewer"]')].find(control => control.dataset.value === target);
  }

  async function requestReviewer(id, fields, target) {
    if (id !== shared.selected || shared.busy) return;
    shared.busy = true;
    showMessage("");
    try {
      await write("requestReview", fields);
    } catch (cause) {
      if (id === shared.selected) showMessage(String(cause));
    } finally {
      shared.busy = false;
      if (id === shared.selected && document.activeElement === document.body) {
        (reviewerTrigger(target) ?? reviewerTrigger())?.focus({preventScroll:true});
      }
    }
  }

  function scrollPosition() { return element.querySelector(".review-content")?.scrollTop ?? 0; }
  function restoreScroll(position) {
    const content = element.querySelector(".review-content");
    if (content) content.scrollTop = position;
  }
  function scrollKey() { return shared.tab === "files" ? JSON.stringify(["files", shared.commit, shared.path, shared.bookmarkFilter]) : visibleTab(); }

  function phoneRoute() {
    if (!mobile || !shared.selected || !shared.data) return;
    const {updatedSha: head, baseRef: base} = source();
    return {id: shared.selected, head, base, tab: shared.tab, previousPage: session.previousPage, commit: shared.commit, commitFiles: shared.commitFiles, path: shared.path, bookmarkFilter: shared.bookmarkFilter,
      descriptionExpanded: shared.descriptionExpanded, quietStatus: shared.quiet, position: scrollPosition(), pages: [...scrollPages], folds: [...shared.fileFolds]};
  }

  function inlineKey(filePath) { return JSON.stringify([shared.commit, filePath]); }

  function switchFile(next) {
    session.openPendingDiff = false;
    if (next !== shared.path) {
      clearTimeout(streamTimer);
      diffContext.select();
      rebuilt.select(null);
    }
    scrollPages.set(scrollKey(), scrollPosition());
    if (shared.path) {
      if (shared.inlineTarget?.path === shared.path) inlineDrafts.set(inlineKey(shared.path), shared.inlineTarget);
      else inlineDrafts.delete(inlineKey(shared.path));
    }
    shared.path = next;
    shared.changePosition = undefined;
    session.changeLanding = undefined;
    session.lastCommentAnchor = undefined;
    shared.outdatedSheetPath = undefined;
    if (shared.path) scopePaths.set(shared.commit ?? "", shared.path);
    shared.inlineTarget = next ? inlineDrafts.get(inlineKey(next)) : undefined;
    shared.fileContents = undefined;
    shared.diffMenuVisible = false;
  }

  function openFirstPhoneDiff() {
    const first = scopedFiles()[0]?.path;
    if (first) switchFile(first);
    session.openPendingDiff = !first && !shared.commit && Boolean(shared.data?.filesPending);
  }

  function changeTab(next, {openDiff = false} = {}) {
    if (next !== shared.tab) {
      assigneePicker.close();
      reviewerPicker.close();
    }
    if (shared.loading) session.scopeRequest++;
    scrollPages.set(scrollKey(), scrollPosition());
    if (shared.tab === "conversation" || shared.tab === "ticket") session.previousPage = shared.tab;
    session.openPendingDiff = false;
    if (openDiff) {
      shared.bookmarkFilter = false;
      openFirstPhoneDiff();
    }
    shared.tab = next;
    if (!mobile) {
      rememberedTabs.set(shared.selected, shared.tab);
      if (shared.tab === "files" && !shared.path) shared.path = initialStreamPath();
    }
  }

  function hasQueuedDraft(id) {
    return hasDraftLines(shared, id);
  }

  // The commands, the context menus, the delegated listeners and the phone gestures share this
  // closure through `ctx`; each reads what it needs by name.
  const ctx = {
    shared, element, mobile, mac, session, engine, source, load, onUpdate, onClose, onSelect, onSwipePR, onApprovalHeld,
    onApprovalUndone, loadPilot, getDesktopMenu, drafts, inlineDrafts, expandedThreads, canReview, repaint, scrollPosition,
    changeTab, switchFile, diffSearch, stackItems, saveReadingPreference, isFolded, scopedFiles, filePreview,
    stepDiffFind, stepChange, fileList, commentTargets, searchableFiles, outdatedThreads, stream, loadConversationPage,
    diagnosticKey, expandedCheckDetails, diagnosticFor, loadCheckDiagnostics, refreshFailureAndFileIndicators,
    annotationTarget, finalMergeBlock, stackMergeBlock, hasRunningChecks, mergeBlock, mergeMethods, rebuilt,
    diffContext, streamScope, fileRef, toggledFailures, fileIndicators, authoredByViewer, scrollPages, scrollKey,
    reviewRange, scopePaths, changeGroupCache, initialStreamPath, mergeConfirmationBlock, canJumpToThread,
    revealFileRow, labelPicker, assigneePicker, reviewerPicker, currentRoster, mentions, inlineKey, applyDiffFind, readingZoom, syncTestFileSelection,
    applyPendingContext,
  };
  const commands = createCommands(ctx);
  Object.assign(ctx, commands);
  const { command, write, run, showMessage, shortcut, search, selectDiffScope } = commands;
  const menu = ctx.menu = createDetailMenu(ctx);
  installEvents(ctx);
  if (mobile) installPhoneGestures(ctx);

  return { state: shared, diffHtml: () => plainDiff, diffSlots: () => plainSlots, open, applyChecks, refreshCheckDurations, shortcut, setDiffPreferences, search, stepDiffFind, closeDiffFind, hasQueuedDraft, phoneRoute,
    setViewerAccounts(accounts) { shared.viewerAccounts = accounts; },
    setViewerLogins(logins) { if (String(logins) !== String(shared.viewerLogins)) shared.viewerLogins = logins; } };
}
