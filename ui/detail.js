import {createRebuiltPatch} from "./rebuilt-patch.js";
import { createFilePreview, filePreviewKind, renderFilePreview } from "./file-preview.js";
import { escape, externalLink, markdown, dateLabel, label, login, quoteReply } from "./markup.js";
import { icon, stackBadge, tierIcon } from "./icons.js";
import { createDetailLabelPicker, prLabelChip } from "./pr-labels.js";
import { confirmWithControls, loadControls } from "./controls.js";
import {
  changeGroups, commentAnchor, contextColumns, contextSections, createDiffContext, createDiffSearch,
  createDiffStream, edgeStep, fileOrder, filesConflictingWithBase, fileTreeRows, headerKey,
  highlightFile, lineAnchor, observePreviewImages, patchColumns, patchRows, patchState,
  renderPatch, revealLabel, rowsPerChunk, stepFile, walkChange,
} from "./vendor/hunkwork/index.js";
import { createMentionSuggestions } from "./mentions.js";
import { createFileIndicators } from "./file-indicators.js";
import { createReviewerPicker, reviewerAvatar, reviewerRoster, reviewerStatuses, reviewerSummary, statusBadge } from "./reviewer-picker.js";
import { countFileThreads, fileScopes, filesNamedByChecks, filterFileList, newFileListMemory } from "./file-tree.js";
import { observeAttachments } from "./attachment.js";
import { createReadingZoom, zoomKeyStep } from "./reading-zoom.js";
import { fileListDivider, installFileListResizing } from "./pane-resize.js";
import { mountSplitScroll, splitScrollbars } from "./split-scroll.js";

import {lineTarget, lineLabel, macInlineComposer} from "./diff-comment.js";
import {captureIphoneInlineSheet, iphoneInlineComposer, openIphoneInlineSheet} from "./iphone-inline.js";
import { bindSheetHandle } from "./sheet-handle.js";

const tierIcons = ["merge", "conflict", "cross", "history", "bubble", "personPlus", "overdue", "clock", "eye", "more"];
const tierNames = [
  "Ready to merge", "Merge conflicts", "Checks failing", "Re-review requested",
  "Unresolved comments", "Needs a reviewer", "Review overdue", "Overdue",
  "Awaiting review", "Everything else",
];
const failingCheck = /failure|failed|error|action_required|timed_out/i;
const runningCheck = /running|pending|queued|in_progress|waiting|requested|expected/i;
const checkState = (item) => item.state ?? item.conclusion ?? item.status ?? "";

function formatCheckDuration(milliseconds, compact = false) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return "";
  const seconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  if (minutes) return compact ? `${minutes}m` : `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

function elapsedCheckDuration(started, now) {
  return `${formatCheckDuration(Math.max(0, now - started))} elapsed`;
}

function checkDuration(item, compact = false) {
  // Legacy commit statuses only report when the status was posted.
  if (String(item.id).startsWith("status:")) return {};
  const started = Date.parse(item.startedAt);
  if (!Number.isFinite(started)) return {};
  if (item.completedAt) return { text: formatCheckDuration(Date.parse(item.completedAt) - started, compact) };
  if (!runningCheck.test(checkState(item))) return {};
  return { text: elapsedCheckDuration(started, Date.now()), clock: ` data-check-started-at="${started}"` };
}

// Matches github::REVISION_CHANGED: the pull request moved while it was loading.
const revisionChanged = "The pull request revision changed. Sync the inbox and try again.";
const failureTitles = {
  testFailure: "Test failure", compileError: "Build error", typeError: "Type error",
  lintError: "Lint", dependency: "Dependency", timeout: "Timeout",
  infrastructure: "Infrastructure", unknown: "Failure",
};

function failureChip({ category }) {
  return `<span class="failure-category" data-category="${escape(category)}">${failureTitles[category] ?? "Failure"}</span>`;
}

function reviewButton(title, action, glyph, { kind = "", value = "", hiddenTitle = false, disabled = false, pressed, symbol, label = title } = {}) {
  return `<button class="review-control ${kind}" type="button" aria-label="${escape(title)}" title="${escape(title)}"
    data-detail="${action}" data-value="${escape(value)}"${pressed === undefined ? "" : ` aria-pressed="${pressed}"`} ${disabled ? "disabled" : ""}>${glyph ? icon(glyph, "", symbol) : ""}<span ${hiddenTitle ? 'class="sr-only"' : ""}>${escape(label)}</span></button>`;
}

// The GitHub avatar over the monogram, which shows while it
// loads and stays when there is no image (the demo) or it fails (app.js hides a failed <img>).
function avatar(name, initials, url) {
  const monogram = (initials ?? String(name ?? "").split(/[\s_-]+/).slice(0, 2)
    .map((word) => word[0] ?? "").join("").toUpperCase()) || "?";
  let image = "";
  try {
    const href = new URL(url);
    if (href.protocol === "https:" && !href.username && !href.password) image = `<img src="${escape(href.href)}" alt="" decoding="sync">`;
  } catch {
    // No avatar URL.
  }
  return `<span class="review-avatar" title="${escape(name)}" aria-hidden="true">${escape(monogram)}${image}</span>`;
}

function commentAuthor(item, displayNames) {
  return (displayNames && (item.authorName || item.author?.displayName || item.author?.name)) || login(item.author);
}

function authorMonogram(name) {
  return name.split(/[ _-]+/).filter(Boolean).slice(0, 2)
    .map(word => graphemes.segment(word).containing(0).segment).join("").toUpperCase() || "?";
}

function button(title, action, value = "", kind = "secondary") {
  return `<button class="${kind}" type="button" data-detail="${action}" data-value="${escape(value)}">${escape(title)}</button>`;
}

function form(kind, title, attributes = "", placeholder = "Write a comment…", body = "") {
  return `<form data-write="${kind}" ${attributes}>
    <label><span class="sr-only">${escape(placeholder)}</span><textarea name="body" placeholder="${escape(placeholder)}" required>${escape(body)}</textarea></label>
    <div class="activity-actions"><button class="primary">${escape(title)}</button></div>
  </form>`;
}

function threadPageControl(thread) {
  const page = thread.commentsPage;
  if (!page || page.complete) return "";
  return page.cursor ? button("Load more replies", "threadComments", thread.id)
    : '<small class="muted">Some replies are unavailable.</small>';
}

function canResolveThread(thread) {
  return (thread.resolved ? thread.viewerCanUnresolve : thread.viewerCanResolve) !== false;
}

function threadMarkup(thread, { reply = true, inDiff = false, inSheet = false, showOutdated = true, expanded = false, fixed = false, anchor, draftReply, inlineReply = false, formatTime, displayNames = false } = {}) {
  reply &&= thread.viewerCanReply !== false;
  const first = thread.comments?.[0];
  const resolvedSummary = first ? `Resolved — ${commentAuthor(first, displayNames)}: ${Array.from((first.body ?? "").replace(/\s+/g, " ")).slice(0,80).join("")}` : "Resolved thread";
  const pathLabel = `${thread.path || "Review thread"}${thread.line ? `:${lineLabel(thread)}` : ""}`;
  const fixedCard = fixed || inDiff && (!thread.resolved || inSheet);
  const card = fixedCard ? "article" : "details";
  const heading = fixedCard ? "header" : "summary";
  const resolve = canResolveThread(thread) ? button(thread.resolved ? inDiff ? "Unresolve" : "Reopen thread" : inDiff ? "Resolve" : "Resolve thread",
    thread.resolved ? "unresolveThread" : "resolveThread", thread.id) : "";
  const replyControl = reply ? button("Reply", "replyForm", thread.id) : "";
  const inlineComposer = `<form class="diff-thread-reply" data-write="reply" data-thread="${escape(thread.id)}">
    <textarea name="body" rows="1" aria-label="Reply" placeholder="Reply…" required>${escape(draftReply?.body ?? "")}</textarea>
    <button class="secondary" type="submit" ${draftReply?.body?.trim() ? "" : "disabled"}>Reply</button>${resolve}</form>`;
  return `<${card} ${anchor ? `data-thread-anchor="${escape(anchor)}"` : ""} class="thread ${inDiff ? "diff-thread " : ""}${thread.resolved ? "resolved" : "unresolved"}" ${inDiff && !fixedCard ? `data-resolved-thread="${escape(thread.id)}"` : ""} ${!fixedCard && (!thread.resolved || expanded) ? "open" : ""}>
    <${heading}>${inDiff ? icon(thread.resolved ? "done" : "bubble", "", thread.resolved ? "checkmark.circle.fill" : "bubble.left.fill") : ""}
      ${inDiff && !fixedCard ? `<span class="resolved-summary">${escape(resolvedSummary)}</span>` : ""}
      ${inDiff ? "" : `<span>${escape(pathLabel)}</span>`}
      ${inDiff && thread.subjectType === "FILE" ? '<span>File comment</span>' : ""}
      <span class="thread-status">${thread.resolved ? "Resolved" : "Unresolved"}</span>${showOutdated && thread.outdated ? ' <span class="muted">Outdated</span>' : ""}</${heading}>
    <div class="thread-body">${(thread.comments ?? []).map(item => activity(item, {inline: inDiff, formatTime, displayNames})).join("")}${threadPageControl(thread)}
      ${inlineReply && reply ? inlineComposer : `<div class="activity-actions">${inDiff ? replyControl + resolve : resolve + replyControl}</div>
        ${reply ? `<div data-reply="${escape(thread.id)}" ${draftReply?.open ? "" : "hidden"}>
          ${form("reply", "Reply", `data-thread="${escape(thread.id)}"`, "Write a reply…", draftReply?.body)}</div>` : ""}`}
    </div>
  </${card}>`;
}

function activity(item, {inline = false, canQuote = false, formatTime, displayNames = false} = {}) {
  const author = commentAuthor(item, displayNames);
  const quote = canQuote && item.body?.trim() ? reviewButton("Quote reply", "quoteComment", "back", {
    value: item.body, kind: "activity-quote", hiddenTitle: true,
  }) : "";
  return `<article class="activity">
    <header>${inline ? avatar(author, displayNames ? authorMonogram(author) : undefined, item.authorAvatar ?? item.author?.avatarUrl) : ""}<strong>${escape(author)}</strong>
      ${item.state ? `<span class="tag">${escape(label(item.state))}</span>` : ""}
      <small>${formatTime ? formatTime(item) : externalLink(dateLabel(item.createdAt), item.url)}</small>${quote}
    </header><div class="markdown">${markdown(item.body)}</div>
  </article>`;
}

const graphemes = new Intl.Segmenter();

function isLongDescription(body) {
  if (body.split("\n").filter(Boolean).length > 6) return true;
  if (body.length <= 320) return false;
  let count = 0;
  for (const _ of graphemes.segment(body)) {
    if (++count > 320) return true;
  }
  return false;
}

const activityDate = item => Date.parse(item?.createdAt) || 0;

function pinnedReplies(review, comments) {
  const plain = text => (text ?? "").replace(/[*_`]/g, "").trim().replace(/\s+/g, " ");
  const answers = [plain(review.body)];
  if (!answers[0]) return [];
  return comments.filter(comment => {
    if (activityDate(comment) <= activityDate(review)) return false;
    const quote = (comment.body ?? "").match(/^>[^\r\n]*(?:\r?\n>[^\r\n]*)*/m)?.[0];
    const quoted = plain(quote?.replace(/^[> ]+/gm, ""));
    if (!quoted || !answers.some(answer => answer.includes(quoted))) return false;
    answers.push(plain(comment.body));
    return true;
  });
}

function fileMark(file) {
  if (file.status === "removed" || file.status === "deleted") return "D";
  if (file.status === "changed") return "M";
  return String(file.status ?? "M").charAt(0).toUpperCase();
}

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

function annotationText(item) {
  const range = item.startLine === item.endLine ? item.startLine : `${item.startLine}–${item.endLine}`;
  return `${item.path}:${range}`;
}

function patchView(file, threads, split, wrap, highlightsSyntax, hideWhitespace, {target, queued, mobile, allowsComments, inlineError, expandedThreads, rows, context, renderThread, annotations}) {
  const byLine = new Map();
  for (const thread of threads) {
    if (thread.path !== file.path || !thread.line || thread.outdated || thread.subjectType === "FILE") continue;
    const key = `${thread.side ?? "RIGHT"}:${thread.line}`;
    const list = byLine.get(key) ?? [];
    list.push(thread);
    byLine.set(key, list);
  }
  const pendingByLine = new Map();
  queued.forEach((comment, index) => {
    if (comment.subjectType === "FILE") return;
    if (comment.path !== file.path) return;
    const key = `${comment.side}:${comment.line}`;
    const list = pendingByLine.get(key) ?? [];
    list.push({comment, index});
    pendingByLine.set(key, list);
  });
  function inline(line) {
    const anchor = commentAnchor(line);
    if (!allowsComments || !anchor?.line || line.id < 0) return "";
    return `<button type="button" data-detail="inlineForm" data-value="${anchor.side}:${anchor.line}" class="diff-comment" aria-label="Comment on ${anchor.side === "LEFT" ? "deleted " : ""}line ${anchor.line}">+</button>`;
  }
  function selection(line) {
    const anchor = commentAnchor(line);
    return !mobile && target && target.side === anchor?.side && anchor.line >= (target.startLine ?? target.line) && anchor.line <= target.line ? " comment-selected" : "";
  }
  function attached(...locations) {
    if (!allowsComments) return "";
    let existing = "";
    let pending = "";
    let composingLine;
    for (const [line, side] of locations) {
      const number = lineAnchor(line, side)?.line;
      if (!number) continue;
      const key = `${side}:${number}`;
      existing += (byLine.get(key) ?? []).map((thread, index) => renderThread(thread, {
        inDiff: true, showOutdated: !mobile, expanded: expandedThreads.has(thread.id),
        anchor: index === 0 ? key : undefined,
      })).join("");
      if (side === "RIGHT") existing += (annotations?.get(number) ?? []).map(item =>
        `<aside class="check-annotation"><strong>${escape(label(item.level))} · ${escape(item.checkName)}</strong>
          <p>${escape(item.message)}</p></aside>`).join("");
      pending += (pendingByLine.get(key) ?? []).map(({comment, index}) =>
        `<article class="pending-line"><strong>Pending</strong> ${comment.startLine ? `Lines ${escape(lineLabel(comment))}` : ""}
          <p>${escape(comment.body)}</p>${button("Remove", "removeLine", index)}</article>`).join("");
      if (target?.line === number && target.side === side) composingLine = line;
    }
    const inlineThreads = existing || pending ? `<div class="diff-thread-stack">${existing}${pending}</div>` : "";
    if (!composingLine) return inlineThreads;
    // Threads, queued comments and the composer share one block.
    if (!mobile) return `<div class="diff-thread-stack">${existing}${pending}${macInlineComposer(target, queued.length)}</div>`;
    const sheetThreads = mobile ? (byLine.get(`${target.side}:${target.line}`) ?? [])
      .map(thread => renderThread(thread, {inDiff:true, inSheet:true})).join("") : "";
    const composer = mobile ? iphoneInlineComposer({...target, code: composingLine.text, kind: composingLine.type,
      threadsMarkup: sheetThreads, queuedMarkup: pending, error: inlineError}) : macInlineComposer(target, queued.length);
    return inlineThreads + composer;
  }
  return renderPatch(file, {
    split, wrap, highlightsSyntax, hideWhitespace, rows, context, maxLines: Infinity,
    emptyMessage: "GitHub did not provide a patch for this file.",
    rowClass: selection, renderAccessory: inline, renderAttachment: attached,
  });
}

export function createDetail({ element, engine, onClose, onUpdate, onSelect, onSwipePR, rowFor, onApprovalHeld, onApprovalUndone,
  loadPilot = loadControls, getDesktopMenu,
  loadTicketView = () => import("./vendor/row-menu/ticket-view.js") }) {
  let selected;
  let summary;
  let loadedSummary;
  let data;
  let error;
  let loading = false;
  let loadTimer;
  let retryRoute;
  let request = 0;
  let resynced;
  let tab = "ticket";
  let path;
  let fileListState = newFileListMemory();
  const fileListMemories = new Map();
  const fileFolds = new Map();
  let split;
  let wrap = true;
  let hideWhitespace = false;
  let queued = [];
  let inlineTarget;
  const inlineDrafts = new Map();
  const expandedThreads = new Set();
  const outdatedExpanded = new Map();
  let outdatedSheetPath;
  let lastCommentAnchor;
  let bookmarkFilter = false;
  let message = "";
  let busy = false;
  let mergeVisible = false;
  let mergeLater;
  let queueDetail;
  let mergeInfoRequest = 0;
  const diagnostics = new Map();
  const expandedCheckDetails = new Set();
  const annotationRows = new WeakMap();
  let commit;
  let commitFiles;
  let scopeRequest = 0;
  let scopeNotice = "";
  const reviewScopeTitle = "Changes since my last review";

  function reviewRange() {
    const {lastReviewedSha, updatedSha} = source();
    return lastReviewedSha && updatedSha && lastReviewedSha !== updatedSha
      ? `${lastReviewedSha}...${updatedSha}` : undefined;
  }

  function reviewingChanges() { return Boolean(commit?.includes("...")); }
  function followsComparison(route) { return Boolean(route?.followRevision && route.commit?.includes("...")); }
  function fileRef() { return reviewingChanges() ? source().updatedSha : commit ?? source().updatedSha; }
  let selectedChecks;
  let fileContents;
  const renderedMarkdown = new Set();
  let settings = {};
  const toggledFailures = new Set();
  let failureRevision;
  let composer;
  let draftQuote = "";
  let diffFind = false;
  let diffMenuVisible = false;
  const diffSearch = createDiffSearch();
  let changePosition;
  let changeLanding;
  const changeGroupCache = new Map();
  let diffPreferences;
  let descriptionExpanded = false;
  let showingResolved = false;
  let quietStatus = false;
  let focusFolded = true;
  let previousPage = "conversation";
  const rememberedTabs = new Map();
  const scrollPages = new Map();
  const scopePaths = new Map();
  const mobile = document.body.classList.contains("mobile");
  const mac = document.body.classList.contains("mac");
  const syncFileDivider = mobile ? undefined : installFileListResizing(element, {
    getWidth: () => settings.fileListWidth,
    saveWidth: width => saveReadingPreference("fileListWidth", width),
    reportError: error => showMessage(String(error)),
  });
  const readingPreferences = {};
  const confirmedReadingPreferences = {};
  const readingSaves = new Map();
  let readingSaveQueue = Promise.resolve();
  const readingZoom = createReadingZoom(element, { mobile, save: saveReadingZoom });
  const drafts = new Map();
  const empty = element.innerHTML;
  let streamTimer;
  let streamItems = [];
  let splitScroll;
  let splitScope;
  let contextRenderPending = false;
  const contextInteraction = "form :focus, dialog[open], .pull-diff-options[open]";
  let detailMenu;
  let suppressedFileSwipe;
  const copiedTimers = new WeakMap();
  let viewerLogins = [];
  const mentions = createMentionSuggestions({
    context: () => ({id: selected, viewers: viewerLogins, people: [
      {login: source().author, name: source().authorDisplayName},
      ...data?.assignees ?? [],
      ...[...data?.reviews ?? [], ...data?.comments ?? [], ...(data?.threads ?? []).flatMap(thread => thread.comments ?? [])]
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
      if (element.querySelector(contextInteraction)) contextRenderPending = true;
      else render();
    },
  });
  const fileIndicators = createFileIndicators({engine, onChange: refreshFailureAndFileIndicators});
  const rebuilt = createRebuiltPatch({ engine, onChange() {
    if (changeLanding?.path === path && tab === "files") {
      const { direction, arriving } = changeLanding;
      changeLanding = undefined;
      if (stepChange(direction, arriving)) return;
    }
    const position = scrollPosition();
    render();
    restoreScroll(position);
  } });
  const filePreview = createFilePreview({ engine, onChange({id, path: filePath, headSha, baseRef}) {
    const pr = source();
    if (id !== selected || pr.updatedSha !== headSha || pr.baseRef !== baseRef || tab !== "files" || commit) return;
    if (stream.refreshItem(JSON.stringify([filePath, "body"]))) return;
    if (filePath !== path) return;
    const position = scrollPosition();
    render();
    restoreScroll(position);
  } });
  observePreviewImages(element);
  observeAttachments(element, engine, () => selected);
  const labelPicker = createDetailLabelPicker({
    mobile, native: mac, engine,
    selected: () => selected,
    trigger: () => element.querySelector('[data-detail="manageLabels"]'),
    refresh: (id) => Promise.all([onUpdate?.(), selected === id ? load() : undefined]),
  });
  const reviewerPicker = createReviewerPicker({
    mobile,
    search: (id, query) => engine("write", {id, kind:"searchReviewers", query}),
    submit: requestReviewer,
    trigger: reviewerTrigger,
  });

  let ticketHost, ticketView, ticketMount;
  const ticketSlot = '<div class="ticket-view" data-ticket-view></div>';
  const currentTicket = () => data?.linear?.issue ?? data?.linear;

  function updateTicketView(visible) {
    const snapshot = {
      visible, issue: currentTicket(), error: data?.linearError ?? (!data ? error : undefined),
      pending: Boolean(data?.ticketPending ?? (!data && loading)),
      url: source().ticketUrl ?? source().ticket?.url,
    };
    if (ticketView) return ticketView.update(snapshot);
    if (!visible || ticketMount) return;
    const host = ticketHost;
    ticketMount = Promise.resolve().then(loadTicketView).then(({ mountTicketView }) => {
      if (ticketHost !== host) return;
      ticketView = mountTicketView(host, {
        mac, mobile, loadPilot,
        getIssue: currentTicket,
        getPullRequest: () => selected,
        write: (kind, payload) => engine("write", { ...payload, kind }),
        reload: () => load(undefined, true),
      });
      updateTicketView(host.isConnected);
    }).catch(error => {
      if (ticketHost !== host) return;
      host.textContent = "Could not load the Linear ticket view.";
      console.warn(host.textContent, error);
    }).finally(() => {
      if (ticketHost === host) ticketMount = undefined;
    });
  }

  // Leave the already mounted ticket and its scroll container connected while
  // refreshing the surrounding PR chrome. Moving a focused textarea through a
  // detached fragment dismisses the keyboard on WebKit.
  function paintDetail(markup, showingTicket) {
    if (showingTicket && ticketHost?.parentElement && element.contains(ticketHost)) {
      const next = document.createElement("template");
      next.innerHTML = markup;
      let old = ticketHost;
      let replacement = next.content.querySelector("[data-ticket-view]");
      while (old !== element) {
        while (old.previousSibling) old.previousSibling.remove();
        while (old.nextSibling) old.nextSibling.remove();
        while (replacement.previousSibling) old.before(replacement.parentNode.firstChild);
        while (replacement.nextSibling) old.parentNode.append(replacement.nextSibling);
        old = old.parentElement;
        replacement = replacement.parentNode;
        if (old !== element && replacement.nodeType === 1) {
          for (const { name, value } of replacement.attributes) old.setAttribute(name, value);
        }
      }
    } else {
      element.innerHTML = markup;
      const slot = showingTicket ? element.querySelector("[data-ticket-view]") : null;
      if (slot && ticketHost) slot.replaceWith(ticketHost);
      else if (slot) ticketHost = slot;
    }
    updateTicketView(Boolean(showingTicket && ticketHost));
  }

  async function open(id, row, route) {
    if (id === selected) {
      const current = summary ?? data?.pr;
      const changedHead = row?.updatedSha && current?.updatedSha && row.updatedSha !== current.updatedSha;
      const changedBase = row?.baseRef && current?.baseRef && row.baseRef !== current.baseRef;
      if (!id) return;
      if (!changedHead && !changedBase) {
        if (route?.ticket) {
          changeTab("ticket");
          render();
        }
        const changedTicket = row && row.ticketUrl !== loadedSummary?.ticketUrl;
        const changedBucket = mobile && row?.bucket && row.bucket !== loadedSummary?.bucket;
        const changedConflict = typeof row?.conflicted === "boolean" && row.conflicted !== current?.conflicted;
        if (data && typeof row?.inMergeQueue === "boolean" &&
            (row.inMergeQueue || row.inMergeQueue !== current?.inMergeQueue)) {
          summary = row;
          data.pr = {...data.pr, inMergeQueue: row.inMergeQueue, mergeRequest: row.mergeRequest, mergeStatus: row.mergeStatus};
          void loadMergeInfo({queueOnly: true});
        }
        if (changedConflict) {
          if (!row.conflicted && message === finalMergeBlock(source())) message = "";
          summary = row;
          syncInboxConflict();
        }
        if ((changedTicket || changedBucket) && data && !busy && !loading &&
            !element.querySelector("form :focus, dialog[open]")) {
          summary = row;
          await load();
        } else if (changedConflict) renderStatusUpdate();
        return;
      }
      if (mobile && !route) {
        if (followsComparison(retryRoute)) route = retryRoute;
        else if (data) route = { ...phoneRoute(), followRevision: true, diffPosition: commit ? undefined : stream.capturePosition() };
      }
    }
    labelPicker.close();
    reviewerPicker.close();
    stream.suspend();
    clearTimeout(streamTimer);
    clearTimeout(loadTimer);
    diffContext.select();
    fileIndicators.select();
    inlineDrafts.clear();
    rebuilt.clear();
    filePreview.clear();
    renderedMarkdown.clear();
    ticketView?.unmount();
    ticketHost = ticketView = ticketMount = undefined;
    if (selected !== id) resynced = undefined;
    selected = id;
    summary = row;
    data = undefined;
    error = undefined;
    retryRoute = undefined;
    message = "";
    tab = "ticket";
    path = undefined;
    fileListState = (mobile ? undefined : fileListMemories.get(id)) ?? newFileListMemory();
    if (id && !mobile) {
      fileListMemories.delete(id);
      fileListMemories.set(id, fileListState);
      if (fileListMemories.size > 48) fileListMemories.delete(fileListMemories.keys().next().value);
    }
    fileFolds.clear();
    changePosition = undefined;
    changeLanding = undefined;
    changeGroupCache.clear();
    expandedThreads.clear();
    lastCommentAnchor = undefined;
    outdatedExpanded.clear();
    outdatedSheetPath = undefined;
    if (id && !drafts.has(id)) drafts.set(id, { lines: [], summary: "", comment: "", replies: new Map() });
    queued = drafts.get(id)?.lines ?? [];
    inlineTarget = undefined;
    mergeVisible = false;
    mergeLater = queueDetail = undefined;
    mergeInfoRequest++;
    diagnostics.clear();
    expandedCheckDetails.clear();
    composer = undefined;
    draftQuote = "";
    diffFind = false;
    diffMenuVisible = false;
    diffSearch.setQuery("");
    quietStatus = false;
    descriptionExpanded = false;
    showingResolved = false;
    focusFolded = true;
    previousPage = "conversation";
    scrollPages.clear();
    scopePaths.clear();
    commit = undefined;
    commitFiles = undefined;
    scopeRequest++;
    scopeNotice = "";
    selectedChecks = undefined;
    bookmarkFilter = false;
    toggledFailures.clear();
    failureRevision = undefined;
    element.scrollTop = 0;
    if (id) {
      // Known before the detail arrives, so the loading header is drawn at the reading zoom.
      settings = {...diffPreferences, ...readingPreferences};
      split = undefined;
      wrap = undefined;
      await load(route);
    } else {
      request++;
      render();
    }
  }

  function displayData(next, route) {
    const firstLoad = !data;
    data = next;
    mergeSelectedChecks();
    syncInboxConflict();
    settings = {...next.preferences, ...diffPreferences, ...readingPreferences};
    applyReadingPreferences();
    if (firstLoad && !route?.ticket) {
      const initial = document.body.classList.contains("focus-mode") ? "files"
        : rememberedTabs.get(selected) ?? settings.firstDetailTab;
      if (!mobile && ["conversation", "files", "checks", "ticket", "stack"].includes(initial)) {
        tab = initial === "stack" && !stackItems().length ? "conversation" : initial;
      }
    }
    if (!mobile && tab === "files" && !path) path = initialStreamPath();
    const pr = source();
    if (firstLoad && mobile && route?.id === selected && !route.overview) {
      const sameRevision = route.head === pr.updatedSha && route.base === pr.baseRef &&
        (!summary?.updatedSha || route.head === summary.updatedSha) && (!summary?.baseRef || route.base === summary.baseRef);
      if (!sameRevision && !route.followRevision) return false;
      tab = route.tab;
      previousPage = route.previousPage;
      bookmarkFilter = route.bookmarkFilter;
      descriptionExpanded = route.descriptionExpanded;
      quietStatus = route.quietStatus;
      if (sameRevision) {
        commit = route.commit;
        commitFiles = route.commitFiles;
        path = route.path;
        for (const [key, position] of route.pages) scrollPages.set(key, position);
        for (const [file, folded] of route.folds) fileFolds.set(file, folded);
      } else if (!followsComparison(route)) {
        path = scopedFiles().some(file => file.path === route.path) ? route.path : undefined;
        if (path && route.diffPosition?.path === path) {
          stream.storePosition(streamScope(), route.diffPosition);
        }
      }
      return sameRevision;
    }
    return false;
  }

  function mergeSelectedChecks() {
    if (!data?.pr || !selectedChecks) return false;
    const { update, row } = selectedChecks;
    if (update.id !== data.pr.id || update.headSha !== data.pr.updatedSha ||
        update.baseRef !== data.pr.baseRef || (data.checkRevision ?? 0) > update.revision) return false;
    if ((data.checkRevision ?? 0) < update.revision) {
      data.checks = update.checks;
      data.checkCount = update.count;
      data.checkRevision = update.revision;
      data.state = update.state;
      data.pr = { ...data.pr, checks: update.rollup, state: update.state, mergeStatus: row?.mergeStatus ?? data.pr.mergeStatus };
      delete data.errors?.checks;
    }
    if (row) data.ranked = row;
    return true;
  }

  function applyChecks(update, row) {
    if (!update || update.id !== selected || update.revision <= (selectedChecks?.update.revision ?? 0)) return;
    selectedChecks = { update, row };
    if (mergeSelectedChecks()) renderStatusUpdate();
  }

  function syncInboxConflict() {
    if (!data?.pr || typeof summary?.conflicted !== "boolean") return;
    if (summary.conflicted === data.pr.conflicted && summary.conflicted === data.ranked?.conflicted) return;
    data.ranked = summary;
    data.pr = { ...data.pr, conflicted: summary.conflicted, mergeStatus: summary.mergeStatus };
  }

  function renderStatusUpdate() {
    // Replacing a focused WebKit form would interrupt its keyboard and text selection.
    if (element.querySelector(contextInteraction) && !(mergeVisible && mergeConfirmationBlock(source()))) {
      contextRenderPending = true;
      if (!mobile && data && tab === "files") {
        selectCheckIndicators();
        refreshMacFileIndicators();
      }
      return;
    }
    const scroll = scrollPosition();
    render();
    restoreScroll(scroll);
  }

  async function load(route = data ? undefined : retryRoute, waitForTicket = false) {
    const generation = ++request;
    const id = selected;
    // Swiping through the inbox keeps the overview available even on PRs awaiting re-review.
    const initialOpen = !data && !route;
    const initialScopeRequest = scopeRequest;
    loadedSummary = summary;
    let scroll = route?.followRevision ? 0 : scrollPosition();
    clearTimeout(loadTimer);
    loading = true;
    error = undefined;
    retryRoute = route;
    render();
    if (mobile && !data) {
      loadTimer = setTimeout(() => {
        if (generation !== request || data) return;
        error = "The request did not come back.";
        loading = false;
        render();
      }, 10_000);
    }
    if (!data) {
      engine("cachedDetail", { id }).then((cached) => {
        if (!cached || generation !== request || !loading || data) return;
        const resumed = displayData(cached, route);
        render();
        if (resumed) restoreScroll(route.position);
      }).catch(() => {}); // The network request handles cache misses and read failures.
    }
    // Files and the ticket don't depend on the conversation, so all three start together.
    // The early files request answers null when this revision's files are cached: the
    // conversation then carries them. An unknown head waits for the conversation's.
    const {updatedSha: head, baseRef: base} = source();
    const early = { head, base,
      files: head && base ? settle(engine("detailFiles", {...filesRevision(id, head, base), onlyMissing: true})) : undefined,
      ticket: settle(engine("detailTicket", { id })) };
    try {
      const next = await engine("detail", { id });
      if (generation !== request) return;
      if (next === null) {
        await onUpdate();
        return;
      }
      if (next?.errors?.detail === revisionChanged && await resync(id)) return;
      // The engine moved the row to GitHub's newer head or base. Keep the view on it, and let
      // the list pick up the row from local state (no request).
      const moved = next?.pr?.updatedSha && summary?.updatedSha && (next.pr.updatedSha !== summary.updatedSha || next.pr.baseRef !== summary.baseRef);
      if (moved) summary = {...summary, updatedSha: next.pr.updatedSha, baseRef: next.pr.baseRef};
      if (moved) {
        queueDetail = mergeLater = undefined;
        diagnostics.clear();
        expandedCheckDetails.clear();
      }
      if (data) scroll = scrollPosition();
      // A refresh keeps the ticket on screen while `detailTicket` fetches it again.
      if (next?.ticketPending && data?.pr?.id === id && data.linear) next.linear ??= data.linear;
      if (displayData(next, route)) scroll = route.position;
      error = undefined;
      const ticketRefresh = loadPending(id, next, early, generation);
      void loadMergeInfo();
      if (moved) void onUpdate();
      const pr = source();
      const followComparison = mobile && followsComparison(route) &&
        (route.head !== pr.updatedSha || route.base !== pr.baseRef) && initialScopeRequest === scopeRequest;
      if (followComparison) {
        if (reviewRange()) {
          await selectDiffScope(reviewRange(), route.path);
        } else {
          await selectDiffScope("", route.path);
          scopeNotice = pr.lastReviewedSha === pr.updatedSha
            ? "You have reviewed the current revision. Showing the full diff."
            : "The reviewed commit is unavailable. Showing the full diff.";
        }
      } else if (reviewingChanges() && commit !== reviewRange()) {
        await selectDiffScope("");
      } else if (initialOpen && initialScopeRequest === scopeRequest && isOpen(pr) && !pr.mine &&
          pr.updatedSha && pr.updatedSha !== pr.lastReviewedSha &&
          (pr.tier === 3 || pr.rerequested || (pr.bucket === "needsMyReview" && pr.lastReviewedSha))) {
        tab = "files";
        if (reviewRange()) {
          await selectDiffScope(reviewRange());
        } else if (!pr.lastReviewedSha) {
          scopeNotice = "The reviewed commit is unavailable. Showing the full diff.";
        }
      }
      if (waitForTicket) await ticketRefresh;
      if (generation === request) retryRoute = undefined;
    } catch (cause) {
      if (generation !== request) return;
      error = String(cause);
    } finally {
      if (generation === request) {
        clearTimeout(loadTimer);
        loading = false;
        const latestScroll = waitForTicket && visibleTab() === "ticket" ? scrollPosition() : scroll;
        render();
        restoreScroll(latestScroll);
      }
    }
  }

  async function loadMergeInfo({queueOnly = false} = {}) {
    const pr = source();
    if (!data || !isOpen(pr) || !pr.updatedSha || !pr.baseRef) return;
    const context = {id: pr.id, head: pr.updatedSha, base: pr.baseRef};
    const generation = ++mergeInfoRequest;
    const current = () => generation === mergeInfoRequest && selected === context.id &&
      source().updatedSha === context.head && source().baseRef === context.base;
    const queue = (pr.inMergeQueue || queueDetail?.inQueue)
      ? engine("queueDetail", context).then(result => {
          if (current() && result) {
            queueDetail = result;
            renderStatusUpdate();
          }
        }).catch(() => {}) : Promise.resolve();
    if (queueOnly || pr.inMergeQueue || pr.draft ||
        !(data.canUpdate || pr.canUpdate || pr.mine || mergeLater)) return queue;
    const options = engine("mergeLaterOptions", context).then(result => {
      if (current() && result) {
        mergeLater = {...result, ...context};
        renderStatusUpdate();
      }
    }).catch(() => {});
    await Promise.all([queue, options]);
  }

  function queueStatus() {
    if (!queueDetail?.inQueue) {
      return queueDetail?.exitReason ? `Left the merge queue: ${label(queueDetail.exitReason)}` : "";
    }
    const wait = Number(queueDetail.estimatedTimeToMerge);
    return [
      Number.isInteger(queueDetail.position) ? `Queue position ${queueDetail.position}` : "In the merge queue",
      queueDetail.state && label(queueDetail.state),
      wait > 0 && `About ${Math.ceil(wait / 60)} min`,
      "GitHub checks the combined merge revision",
    ].filter(Boolean).join(" · ");
  }

  // The pull request moved between two requests (say, a push between the conversation and
  // the file list). Load once more per revision: the engine moves the row from that same
  // response. A row that fails twice shows the error. Returns false when it did nothing.
  async function resync(id) {
    const {updatedSha: head, baseRef: base} = source();
    const key = JSON.stringify([id, head, base]);
    if (resynced === key) return false;
    resynced = key;
    await onUpdate(); // Local state only: a sync may already hold a newer row, which re-opens.
    if (selected === id && source().updatedSha === head && source().baseRef === base) await load();
    return true;
  }

  // The revision the view shows, so the engine can catch the inbox up before loading files.
  function filesRevision(id, headSha, baseRef) {
    return headSha && baseRef ? {id, headSha, baseRef} : {id};
  }

  // Resolves to {value} or {error}, so a result nobody reads never rejects unhandled.
  function settle(promise) {
    return promise.then(value => ({value}), error => ({error}));
  }

  // The engine returns the conversation first; files and the Linear ticket follow on their own.
  function loadPending(id, loaded, early, generation) {
    const sameDetail = () => selected === id && generation === request && data === loaded;
    const fill = (apply) => {
      if (!sameDetail()) return;
      apply();
      const scroll = scrollPosition();
      render();
      restoreScroll(scroll);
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
        if (cause === undefined) return fill(() => { data.files = files; delete data.filesPending; if (!mobile && tab === "files" && !path) path = initialStreamPath(); });
        if (String(cause) === revisionChanged && sameDetail() && await resync(id)) return;
        fill(() => { delete data.filesPending; data.errors = {...data.errors, files: String(cause)}; });
      });
    }
    if (loaded.ticketPending) return (early?.ticket ?? settle(engine("detailTicket", { id }))).then(({value: ticket, error: cause}) =>
      fill(() => {
        if (cause === undefined) {
          data.linear = ticket;
          delete data.linearError;
        }
        else data.linearError = String(cause);
        delete data.ticketPending;
      }));
  }

  function source() {
    return { ...summary, ...data?.ranked, ...data?.pr };
  }

  // iPhone gates review on viewerCanReview (open, not draft, not yours); Mac only on
  // !viewerDidAuthor and disables the buttons when the PR is not open.
  function isOpen(pr) {
    return !pr.state || String(pr.state).toLowerCase() === "open";
  }

  function canReview(pr) {
    return mobile ? pr.viewerCanReview === true : !pr.viewerDidAuthor;
  }

  function renderThread(thread, options) {
    return threadMarkup(thread, {...options, inlineReply: !mobile && options?.inDiff,
      draftReply: drafts.get(selected)?.replies.get(thread.id),
      formatTime: options?.inDiff ? inlineCommentTime : undefined,
      displayNames: !mobile && options?.inDiff});
  }

  // Mac thread card: a disclosure row ("Line 12", status, comment count, and the first
  // comment while closed) over the diff hunk, the comments and an inline Reply/Resolve row.
  function threadCard(thread, expanded) {
    const comments = thread.comments ?? [];
    const first = comments[0];
    const count = `${comments.length} ${comments.length === 1 ? "comment" : "comments"}`;
    const status = thread.resolved
      ? `<span class="thread-card-status resolved">${icon("done", "", "checkmark.circle.fill")}Resolved</span>`
      : `<span class="thread-card-status">${icon("bubble", "", "bubble.left.fill")}Unresolved</span>`;
    const draft = drafts.get(selected)?.replies.get(thread.id);
    const hunk = first?.diffHunk ? `<pre class="thread-card-hunk">${escape(first.diffHunk)}</pre>` : "";
    const comment = item => `<div class="thread-card-comment"><header>
      ${avatar(login(item.author), undefined, item.authorAvatar ?? item.author?.avatarUrl)}
      <strong>${escape(login(item.author))}</strong><small>${relativeAge(item.createdAt)}</small></header>
      <div class="markdown">${markdown(item.body)}</div></div>`;
    return `<details class="thread-card ${thread.resolved ? "resolved" : "unresolved"}" ${expanded ? "open" : ""}>
      <summary>${icon("chevron", "", "chevron.right")}<span class="thread-card-line">${thread.subjectType === "FILE" ? "File comment" : thread.line ? `Line ${escape(lineLabel(thread))}` : "Thread"}</span>
        ${status}${thread.outdated ? '<span class="muted thread-card-outdated">Outdated</span>' : ""}<small>${count}</small>
        ${first ? `<span class="thread-card-preview">${escape((first.body ?? "").replace(/[*_`]/g, "").replace(/\s+/g, " "))}</span>` : ""}</summary>
      <div class="thread-card-body">${hunk}${comments.map(comment).join("")}${threadPageControl(thread)}
        ${thread.viewerCanReply !== false ? `<form class="diff-thread-reply thread-card-reply" data-write="reply" data-thread="${escape(thread.id)}">
          <textarea name="body" rows="1" aria-label="Reply" placeholder="Reply…" required>${escape(draft?.body ?? "")}</textarea>
          <button class="secondary" type="submit" ${draft?.body?.trim() ? "" : "disabled"}>Reply</button>
          </form>` : ""}
        ${canResolveThread(thread) ? button(thread.resolved ? "Unresolve" : "Resolve", thread.resolved ? "unresolveThread" : "resolveThread", thread.id) : ""}</div>
    </details>`;
  }

  // Unresolved threads: pinned above the timeline, grouped by file in path order.
  function unresolvedSection(threads) {
    const files = new Map();
    for (const thread of threads) {
      const file = thread.path || "General";
      files.set(file, [...files.get(file) ?? [], thread]);
    }
    const groups = [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([file, list]) =>
      `<div class="thread-group"><p class="thread-group-path">${escape(file)}</p>
        ${list.sort((a, b) => (a.line ?? 0) - (b.line ?? 0)).map(thread => threadCard(thread, threads.length === 1 || expandedThreads.has(thread.id))).join("")}</div>`).join("");
    return `<section class="unresolved-threads"><h3>${icon("bubble", "", "exclamationmark.bubble.fill")}
      ${threads.length} unresolved ${threads.length === 1 ? "thread" : "threads"}</h3>${groups}</section>`;
  }

  function hasTicket() {
    // Until the lookup lands, a likely ticket (a known link, or an issue key in the title or
    // branch) keeps the Linear tab in place instead of popping it in later.
    const expected = data ? data.ticketPending && data.ticketExpected : summary?.ticketExpected;
    return Boolean(data?.linear || data?.linearError || expected || source().ticket || source().ticketUrl);
  }

  function visibleTab() {
    return tab === "ticket" && !hasTicket() ? "conversation" : tab;
  }

  function stackItems() {
    return Array.isArray(data?.stack) ? data.stack : data?.stack?.pullRequests ?? [];
  }

  function rankBadge(pr) {
    if (pr.tier === 0 && (pr.mergeStatus?.showInVerdict || hasRunningChecks(pr))) return "";
    const text = tierNames[pr.tier] ?? (pr.mine ? "Mine" : "Pull request");
    const neutral = [3, 6, 8].includes(pr.tier) && pr.bucket !== "needsMyReview";
    return `<span class="review-rank" data-tier="${escape(pr.tier)}" data-neutral="${neutral}">${tierIcon(pr.tier, tierIcons[pr.tier])}${escape(text)}</span>`;
  }

  function labelChips(pr) {
    const labels = data?.labels ?? pr.labels ?? [];
    const chips = labels.slice(0, mobile ? undefined : 3).map(prLabelChip).join("");
    const more = !mobile && labels.length > 3
      ? `<span class="review-label-count" title="${escape(labels.slice(3).map((item) => item.name ?? item).join(", "))}">+${labels.length - 3}</span>` : "";
    return chips + more;
  }

  function relativeAge(value, calendar = false) {
    const stamp = typeof value === "number" ? value : Date.parse(value) / 1000;
    if (!Number.isFinite(stamp)) return "";
    const now = Date.now() / 1000;
    const seconds = Math.floor(calendar ? Math.abs(now - stamp) : Math.max(0, now - stamp));
    const minutes = Math.floor(seconds / 60);
    if (calendar) {
      const earlier = new Date(Math.min(now, stamp) * 1000);
      const later = new Date(Math.max(now, stamp) * 1000);
      const days = Math.floor((seconds + (earlier.getTimezoneOffset() - later.getTimezoneOffset()) * 60) / 86400);
      if (days >= 7) {
        let months = (later.getFullYear() - earlier.getFullYear()) * 12 + later.getMonth() - earlier.getMonth();
        const lastDay = new Date(later.getFullYear(), later.getMonth() + 1, 0).getDate();
        earlier.setFullYear(later.getFullYear(), later.getMonth(), Math.min(earlier.getDate(), lastDay));
        if (earlier > later) months--;
        return months >= 12 ? `${Math.floor(months / 12)}y` : months > 0 ? `${months}mo` : `${Math.floor(days / 7)}w`;
      }
      if (days > 0) return `${days}d`;
    }
    if (!mobile && minutes >= 10080) return `${Math.floor(minutes / 10080)}w`;
    return !calendar && minutes >= 1440 ? `${Math.floor(minutes / 1440)}d` : minutes >= 60 ? `${Math.floor(minutes / 60)}h` :
      minutes ? `${minutes}m` : calendar || !mobile ? `${seconds}s` : "";
  }

  function inlineCommentTime({ createdAt, url }) {
    if (!createdAt && createdAt !== 0) return "";
    const date = new Date(typeof createdAt === "number" ? createdAt * 1000 : createdAt);
    if (!Number.isFinite(date.valueOf())) return "";
    const age = relativeAge(date.getTime() / 1000, true);
    const full = date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    return `<time datetime="${date.toISOString()}" title="${escape(full)}">${externalLink(age, url)}</time>`;
  }

  function pullTitle(pr) {
    const age = relativeAge(pr.updated);
    return `${escape(pr.title ?? data?.title ?? "Pull request")}${age ? ` <small>${age}</small>` : ""}`;
  }

  function branch(pr) {
    const head = data?.headRef ?? pr.headRef;
    const base = data?.baseRef ?? pr.baseRef;
    return head && base ? `<button type="button" class="branch-pill" data-detail="copyBranch"
      title="Copy ${escape(head)}" aria-label="Copy branch name ${escape(head)}">${escape(base)} ← ${escape(head)}</button>` : "";
  }

  function currentRoster() {
    return reviewerRoster(source().author ?? data?.author, data?.reviewers, data?.reviews);
  }

  function reviewersWithNames(pr) {
    const author = pr.authorDisplayName || data?.authorName || login(data?.author ?? pr.author);
    const initials = author.split(/[\s_-]+/).filter(Boolean).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
    return `<span class="header-person">${avatar(author, initials, pr.authorAvatarUrl ?? data?.authorAvatar)}${escape(author)}</span><span class="action-divider"></span>` +
      currentRoster().map((person) => {
        const status = reviewerStatuses[person.status];
        const title = escape(`${person.name} · ${status.label}${person.asCodeOwner ? " · Code owner" : ""}`);
        const contents = `<span class="reviewer-chip-avatar">${reviewerAvatar(person)}
          <span class="reviewer-chip-status ${status.tone}">${statusBadge(person.status)}</span>
        </span>${escape(person.name)}`;
        return status.ask ?
          `<button type="button" class="header-person reviewer-chip" data-detail="askReviewer" data-value="${escape(person.login)}"
            title="${title}" aria-label="Ask ${escape(person.name)} again">${contents}</button>` :
          `<span class="header-person reviewer-chip" title="${title}">${contents}</span>`;
      }).join("");
  }

  function rankInfo(pr) {
    const lines = pr.rankExplanation ?? (pr.reason ? [pr.reason] : []);
    if (!lines.length) return "";
    const label = "Why is this ranked here?";
    return `<details class="rank-info"><summary title="${label}" aria-label="${label}">${icon("info") || "ⓘ"}</summary>
      <div class="rank-info-panel mac-popover">
        <strong>Why this rank</strong>
        <ul>${lines.map(line => `<li>${escape(line)}</li>`).join("")}</ul>
      </div></details>`;
  }

  function teamApproval() {
    const approval = data?.teamApproval;
    return approval?.required ? `<span class="team-approval" title="Required team approvals">
      ${icon("people", "", "person.2.fill")} ${escape(approval.approvals)}/${escape(approval.required)} ${escape(approval.team)}</span>` : "";
  }

  function titleMarkup(pr, phone = false) {
    const number = pr.number ?? data?.number;
    const repo = (pr.repo ?? data?.repo ?? "").replace("/", " / ");
    const title = `<h2 tabindex="0" aria-haspopup="menu">${pullTitle(pr)}</h2>`;
    const author = login(data?.author ?? pr.author);
    const prNumber = number ? reviewButton(`#${number}`, "copyLink", "", { kind:"pr-number" }) : "";
    const browser = reviewButton("Open in browser", "browse", "compass", { kind:"header-icon", hiddenTitle:true });
    const stats = diffStats({ additions:data?.additions ?? pr.additions, deletions:data?.deletions ?? pr.deletions });
    const top = `${rankBadge(pr)}${pr.draft ? '<span class="review-rank draft-rank">Draft</span>' : ""}`;
    const stack = phone ? "" : stackBadge(pr.stackPosition, pr.stack);
    const labels = reviewButton("Manage labels", "manageLabels", "tag", {
      kind: phone ? "phone-label-trigger" : "header-icon", hiddenTitle: !phone,
    });
    return phone ? `<header class="review-header phone-header">
      <div class="header-line">${top}${rankInfo(pr)}</div>
      <div class="header-title">${avatar(author, undefined, pr.authorAvatarUrl ?? data?.authorAvatar)}${title}</div>
      <div class="header-line phone-repo">${prNumber}${stackBadge(pr.stackPosition, pr.stack)}<span>${escape(repo)}</span><span class="header-spacer"></span>${stats}</div>
      ${branch(pr)}
      <div class="phone-labels">${labels}<div class="review-labels">${labelChips(pr)}</div></div>
    </header>` : `<header class="review-header desktop-header">
      <div class="header-line">${top}${stack}<span class="header-spacer"></span><span class="header-repo">${escape(repo)}</span>${branch(pr)}${prNumber}${browser}</div>
      <div class="header-title">${title}<div class="review-labels">${labelChips(pr)}</div>${labels}${rankInfo(pr)}</div>
      <div class="header-line header-reviewers"><span class="review-faces reviewer-roster">${reviewersWithNames(pr)}
        ${reviewButton("Add reviewer", "openReviewerPicker", "personPlus", {kind:"header-icon",hiddenTitle:true})}${teamApproval()}</span><span class="header-spacer"></span>${stats}</div>
    </header>`;
  }

  function desktopTabs(pr) {
    const entries = [];
    if (hasTicket()) entries.push(["ticket", "Linear", ""]);
    const threads = (data?.threads ?? []).filter((thread) => !thread.resolved).length;
    const hasRequests = outstandingChangeRequests(data?.reviews ?? []).length > 0 ||
      !data?.reviews?.length && /^changes_requested$/i.test(data?.reviewDecision ?? pr.reviewDecision ?? "");
    entries.push(["conversation", hasRequests ? '<span class="negative">Conversation</span>' : "Conversation",
      threads > 0 ? `<span class="tab-indicator">${icon("bubble")} ${threads}</span>` : "",
      hasRequests ? `<span class="negative" title="Changes requested">${icon("bubble", "", "exclamationmark.bubble.fill")}</span>` : ""]);
    entries.push(["files", `Files (${pr.changedFiles ?? data?.files?.length ?? 0})`, ""]);
    const checks = hasFailingChecks(pr) ? `<span class="negative">${icon("cross", "", "xmark.octagon.fill")}</span>` :
      hasRunningChecks(pr) ? `<span class="merge-reason">${icon("clock", "", "clock.fill")}</span>` :
      pr.checks === "success" ? `<span class="positive">${icon("done", "", "checkmark.circle.fill")}</span>` : "";
    entries.push(["checks", "Checks", checks]);
    if (stackItems().length) entries.push(["stack", `Stack (${pr.nativeStack?.size ?? stackItems().length})`, ""]);
    return `<div class="desktop-tabs-wrap"><div class="review-tabs desktop-tabs" role="tablist" aria-label="Pull request">
      ${entries.map(([id, title, indicator, leading = ""]) => `<button type="button" role="tab" aria-selected="${visibleTab() === id}" data-detail="tab" data-value="${id}">${id === "checks" ? indicator : leading}${title}${id === "conversation" ? indicator : ""}</button>`).join("")}
    </div></div>`;
  }

  function verdict(pr) {
    const checks = data?.checks ?? [];
    const pass = checks.filter((item) => /^(success|passed)$/i.test(checkState(item))).length;
    const running = checks.filter((item) => runningCheck.test(checkState(item))).length;
    const fails = checks.filter((item) => failingCheck.test(checkState(item))).length;
    const failed = hasFailingChecks(pr);
    const pending = hasRunningChecks(pr);
    const cancelled = /cancelled|canceled/i.test(pr.checks ?? "");
    const truncated = data?.checkCount > checks.length || data?.checksTruncated;
    const counts = [fails && `${fails} failing`, running && `${running} running`, pass && `${pass} passed`].filter(Boolean);
    if (!counts.length) counts.push(checks.length ? `${checks.length} finished` :
      failed ? "Failing" : pending ? "Running" : cancelled ? "Cancelled" : pr.checks === "success" ? "Passed" : "No checks");
    if (truncated) counts.push("more not fetched");
    const result = counts.join(", ");
    const decision = data?.reviewDecision || pr.reviewDecision || "";
    const roster = currentRoster();
    const reviews = reviewerSummary(roster, pr.draft);
    const waitingFaces = roster.filter(person => ["pending", "re_review_requested"].includes(person.status))
      .slice(0, 3).map(reviewerAvatar).join("");
    const needsApproval = pr.mergeStatus?.needsApproval;
    const canApprove = pr.bucket === "needsMyReview" && pr.viewerCanReview === true;
    // Stuck = a dismissed review, or a changes-requested decision with no
    // outstanding request card to carry the words.
    const carded = outstandingChangeRequests(data?.reviews ?? []).length > 0;
    const stuck = roster.some(person => person.status === "dismissed") ||
      !carded && (/changes_requested/i.test(decision) || roster.some(person => person.status === "changes_requested"));
    const loudReviews = stuck || needsApproval && !canApprove && !pr.draft;
    const loudChecks = pending && !failed || cancelled || truncated;
    const stackBlock = stackMergeBlock(pr);
    const stackLink = stackMergeLink(pr, true);
    const waitingOnStack = stackBlock || !pr.nativeStack && pr.stackPosition > 1 && !pr.mergeStatus?.reasons?.length;
    const merge = pr.mergeRequest?.status === "failed" ? `Merge failed — ${pr.mergeRequest.message}` : mergeBlock(pr);
    const loudMerge = pr.mergeRequest?.status === "failed" || pr.mergeStatus?.showInVerdict || waitingOnStack || pending;
    const row = (name, value, glyph, action, tail = "") => `<button class="verdict-row" type="button" data-detail="tab" data-value="${action}">
      ${glyph}<span>${name}</span><small>${escape(value)}</small>${tail}${icon("chevron")}</button>`;
    // Check and merge state icons: filled symbols, tinted by state.
    const checkIcon = failed ? icon("cross", "negative", "xmark.octagon.fill")
      : pending ? icon("clock", "merge-verdict-wait", "clock.fill")
      : cancelled ? icon("cross", "muted", "minus.circle.fill")
      : checks.length || pr.checks === "success" ? icon("done", "positive", "checkmark.circle.fill")
      : icon("done", "muted", "circle.dashed");
    const checkRow = row("Checks", result, checkIcon, "checks");
    const reviewRow = row("Reviews", reviews, icon("eyeCircle"), "reviewers", `<span class="review-faces">${waitingFaces}</span>`) + teamApproval();
    const mergeIcon = waitingOnStack ? "lock"
      : pending && !pr.mergeStatus?.reasons?.length ? "clock" : pr.mergeStatus?.verdictIcon ?? "merge";
    const mergeTone = ({merge: "positive", conflict: "negative", lock: "merge-verdict-wait", clock: "merge-verdict-wait", downCircle: "merge-verdict-wait"})[mergeIcon] ?? "muted";
    const mergeSymbol = {lock: "lock.fill", clock: "clock.fill", merge: "arrow.triangle.merge", conflict: "exclamationmark.triangle.fill", downCircle: "arrow.down.circle"}[mergeIcon];
    const mergeRow = stackBlock && stackLink ||
      `<div class="verdict-row">${icon(mergeIcon, mergeTone, mergeSymbol)}<span>Merge</span><small>${escape(merge || "Ready to merge")}</small></div>`;
    const rows = [[loudReviews, reviewRow], [loudChecks, checkRow], [loudMerge, mergeRow]];
    const quietLine = [!loudChecks && !failed && `Checks ${result}`, !loudReviews && `Reviews ${reviews.toLowerCase()}`,
      !loudMerge && !merge && "Ready to merge"].filter(Boolean).join(" · ");
    return `<div class="phone-verdict">
      ${needsRereview(pr) && !finishedMergeState(pr) ? `<div class="verdict-row phone-rerequested">${icon("refresh", "", "arrow.clockwise.circle.fill")}<span>Re-review requested</span></div>` : ""}
      ${!stackBlock ? stackLink : ""}
      ${rows.filter(([loud]) => loud).map(([, markup]) => markup).join("")}
      ${rows.some(([loud]) => !loud) ? `<button class="verdict-row quiet-verdict" type="button" data-detail="quiet" aria-expanded="${quietStatus}">
        ${icon("done")}<span>${escape(quietLine || "Status details")}</span>${icon("down")}
      </button>` : ""}
      ${quietStatus ? rows.filter(([loud]) => !loud).map(([, markup]) => markup).join("") : ""}
    </div>`;
  }

  function canJumpToThread() {
    return tab === "files" && path && !commit && !isFolded(path) && fileContents === undefined && !visiblePreviewKind() &&
      data?.threads?.some(thread => thread.path === path && thread.line);
  }

  function commentTargets(file, unresolvedOnly = false) {
    if (!file?.patch) return [];
    const known = new Set((data.threads ?? []).filter(thread =>
      thread.path === file.path && thread.line && (!unresolvedOnly || !thread.resolved))
      .map(thread => `${thread.side ?? "RIGHT"}:${thread.line}`));
    const anchors = new Map();
    for (const pair of patchRows(file, split, hideWhitespace)) {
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

  function needsRereview(pr) {
    return pr.rerequested || pr.tier === 3;
  }

  function phoneNavigation(pr, onDetail) {
    let name = pr.title || "Pull request";
    if (tab === "files") name = path ? path.split("/").at(-1) :
      `${fileList().length} ${bookmarkFilter ? "bookmarked" : fileList().length === 1 ? "file" : "files"}`;
    if (tab === "reviewers") name = "Reviewers";
    if (tab === "checks") name = "Checks";
    const controls = path && tab === "files" ? `${reviewButton("Find in diff", "find", "search", {kind:"nav-circle",hiddenTitle:true})}
      ${canJumpToThread() ? reviewButton("Next comment", "nextComment", "bubble", {kind:"nav-circle",hiddenTitle:true}) : ""}
      ${reviewButton("Diff options", "diffMenu", "more", {kind:"nav-circle",hiddenTitle:true,pressed:diffMenuVisible})}` :
      onDetail ? reviewButton("Open in browser", "browse", "compass", {kind:"nav-circle",hiddenTitle:true}) : "";
    return `<nav class="phone-navigation ${onDetail ? "phone-root-navigation" : path && tab === "files" ? "phone-diff-navigation" : ""}" aria-label="Pull request navigation">
      ${reviewButton(onDetail ? "Inbox" : path && tab === "files" ? "Files" : "Pull request", onDetail ? "back" : path && tab === "files" ? "backFiles" : "backDetail", "back", {kind:"nav-circle",hiddenTitle:true})}
      <span>${escape(name)}</span><div>${controls}</div>
    </nav>`;
  }

  function securityBanner() {
    const alerts = data?.securityAlerts ?? [];
    if (data?.errors?.securityAlerts) {
      return `<p class="muted" role="status">Dependabot alerts unavailable. ${escape(data.errors.securityAlerts)}</p>`;
    }
    if (!alerts.length) return "";
    const severities = ["low", "moderate", "high", "critical"];
    const severity = severities[Math.max(...alerts.map(alert => severities.indexOf(alert.severity)))];
    if (!severity) return "";
    const packages = [...new Set(alerts.map(alert => alert.package))];
    const names = new Intl.ListFormat(undefined, { style: "long", type: "conjunction" }).format(packages);
    const single = alerts.length === 1;
    const sentence = single
      ? `a <strong>${severity}</strong> severity Dependabot alert on`
      : `${alerts.length} Dependabot alerts, up to <strong>${severity}</strong> severity, on`;
    let url;
    try { url = new URL(alerts[0].url); } catch { return ""; }
    if (url.protocol !== "https:" || url.username || url.password) return "";
    if (!single) url.pathname = url.pathname.replace(/\/[^/]+$/, "");
    return `<a class="security-alert ${severity}" href="${escape(url.href)}" data-external>
      ${icon("shieldWarning")}<span>Merging this pull request will resolve ${sentence} ${escape(names)}</span></a>`;
  }

  function phoneOverview(pr) {
    const changed = Math.max(pr.changedFiles ?? 0, data?.files?.length ?? 0);
    const marked = (data?.bookmarks ?? []).length;
    return `
      ${titleMarkup(pr, true)}
      ${securityBanner()}
      <button class="phone-files-link" type="button" data-detail="tab" data-value="files">${icon("files")}<strong>Files</strong>
        <small>${changed} changed${marked ? ` · ${marked} bookmarked` : ""}</small>${icon("chevron")}</button>
      ${verdict(pr)}
      ${hasTicket() ? `<div class="review-tabs phone-tabs" role="tablist" aria-label="Pull request">
        ${[["ticket","Linear"],["conversation","Conversation"]].map(([id,title]) => `<button type="button" role="tab" aria-selected="${visibleTab() === id}" data-detail="tab" data-value="${id}">${title}</button>`).join("")}
      </div>` : ""}`;
  }

  function detailLoadStatus() {
    // Keep the header and overview up and spin only where the conversation goes. The overview sits
    // in .reading-content, at the reading zoom, so it does not grow when the detail lands.
    if (loading) return `${mobile && ["conversation", "ticket"].includes(tab)
      ? `<div class="reading-content">${phoneOverview(source())}</div>` : ""}
      <p class="muted detail-loading" role="status">Loading conversation…</p>`;
    if (!error) return "";
    if (!mobile) return `<p class="error">${escape(error)}</p>${button("Retry", "reload")}`;
    return `<div class="phone-load-error"><div role="alert">${icon("warning")}
      <h3>Could not load</h3><p>${escape(error)}</p></div>${button("Try again", "reload", "", "primary")}</div>`;
  }

  function render() {
    if (data && (tab === "checks" || !mobile && tab === "files" || mobile && hasFailingChecks(source()) && visibleTab() === "conversation")) {
      selectCheckIndicators(tab === "files");
    } else fileIndicators.select();
    contextRenderPending = false;
    const menu = detailMenu;
    const restoreMenuOrigin = menu?.id === selected && menu?.generation === request && menu?.tab === tab;
    closeDetailMenu();
    mentions.clear();
    const splitOffsets = splitScroll?.offsets();
    splitScroll = undefined;
    stream.suspend();
    streamItems = [];
    if (!selected || tab !== "files" || !path) {
      clearTimeout(streamTimer);
      diffContext.select();
    }
    if (!selected || tab !== "files" || !path || fileContents !== undefined || isFolded(path)) rebuilt.select(null);
    if (!selected || tab !== "files" || !path || fileContents !== undefined || isFolded(path) || !visiblePreviewKind()) filePreview.select(null);
    const focusedField = document.activeElement?.matches?.("[data-diff-find], [data-file-filter]") ? document.activeElement : undefined;
    const expandedReview = element.querySelector(".phone-review-composer.expanded")?.getAttribute("aria-label");
    const focusedDivider = document.activeElement?.matches?.(fileListDivider);
    const focusedDiff = document.activeElement?.matches?.(".diff-stream-scroll") &&
      element.contains(document.activeElement);
    const inlineSheet = mobile ? captureIphoneInlineSheet(element) : undefined;
    element.classList.toggle("files-view", Boolean(selected) && tab === "files");
    element.classList.toggle("diff-view", Boolean(selected && path) && tab === "files");
    element.classList.toggle("has-selection", Boolean(selected));
    document.body.classList.toggle("detail-open", Boolean(selected));
    if (!selected) {
      document.body.classList.remove("detail-destination");
      paintDetail(empty, false);
      syncFileDivider?.();
      readingZoom.mount();
      return;
    }
    const pr = source();
    const finalBlock = mergeVisible && mergeConfirmationBlock(pr);
    if (finalBlock) {
      mergeVisible = undefined;
      message = finalBlock;
    }
    const onDetail = tab === "conversation" || tab === "ticket";
    document.body.classList.toggle("detail-destination", mobile && !onDetail);
    const focused = !mobile && document.body.classList.contains("focus-mode");
    const visible = Boolean(data);
    const phoneDiff = mobile && tab === "files" && path && visible;
    const diffMenuFile = phoneDiff && diffMenuVisible && scopedFiles().find(file => file.path === path);
    const showingTicket = visibleTab() === "ticket";
    const readingKey = (visible || mobile && loading || showingTicket) && onDetail
      ? mobile || visibleTab() === "conversation" ? "conversationZoom" : "ticketZoom"
      : undefined;
    paintDetail(`
      ${mobile ? phoneNavigation(pr, onDetail) : `
        ${focused ? reviewButton(`#${pr.number ?? ""} ${pr.title ?? ""}`, "focusFold", focusFolded ? "down" : "chevron", {kind:"focus-strip"}) : ""}
        ${!focused || !focusFolded ? `${titleMarkup(pr)}${securityBanner()}${actionBar(pr)}${composer && !mergeVisible ? reviewComposer(false) : ""}${desktopTabs(pr)}` : ""}
      `}
      ${phoneDiff && commit && !reviewingChanges() ? `<div class="phone-commit-banner">${icon("merge", "", "arrow.triangle.branch")}
        <span>Commit ${escape(commit.slice(0, 7))} only · comment on all commits</span></div>` : ""}
      ${phoneDiff && diffFind ? diffFindBar() : ""}
      ${phoneDiff && !commit && outdatedThreads(path).length ?
        `<div class="phone-outdated-slot">${outdatedPanel(path)}</div>` : ""}
      ${diffMenuFile ? `<div class="phone-diff-menu">
        <button type="button" class="phone-diff-menu-scrim" data-detail="diffMenu" tabindex="-1" aria-label="Close diff options"></button>
        <div class="diff-menu-panel" role="group" aria-label="Diff options">${fileDiffTools(diffMenuFile)}</div></div>` : ""}
      <p class="review-message" role="status" ${message ? "" : "hidden"}>${escape(message)}</p>
      <div class="review-content ${mobile && !onDetail ? "phone-destination" : ""}" aria-busy="${loading}">
        ${visible ? `${error ? `<p class="error">${escape(error)} ${button("Retry", "reload")}</p>` : ""}
          ${readingKey ? '<div class="reading-content">' : ""}${mobile && onDetail ? phoneOverview(pr) : ""}${panel()}${readingKey ? "</div>" : ""}` :
          showingTicket ? `<div class="reading-content">${mobile ? phoneOverview(pr) : ""}${ticketSlot}</div>` : detailLoadStatus()}
      </div>
      ${mobile && onDetail ? actionBar(pr) : ""}
      ${mobile && visible && tab === "files" ? fileStepper() : ""}
      ${!mobile && visible && visibleTab() === "conversation" && !/merged|closed/i.test(data.state ?? pr.state ?? "") ? desktopComment() : ""}
      ${mergeVisible ? mergeConfirmation(pr) : mobile && composer ? reviewComposer(true) : ""}
      ${mobile && tab === "files" && path === outdatedSheetPath && outdatedSheetPath ? outdatedSheet() : ""}
    `, showingTicket);
    syncFileDivider?.();
    if (focusedDivider) element.querySelector(fileListDivider)?.focus({ preventScroll: true });
    readingZoom.mount(element.querySelector(".review-content"), readingKey, settings[readingKey]);
    const dialog = element.querySelector("dialog.review-sheet");
    if (dialog) {
      if (dialog.matches(".phone-review-composer")) mountPhoneReviewDetent(dialog, expandedReview === dialog.getAttribute("aria-label"));
      dialog.showModal();
    }
    const host = element.querySelector(".diff-stream-scroll");
    if (host) {
      const fontSize = Number(settings.diffFontSize ?? 12);
      const scope = streamScope();
      if (!wrap && split) {
        splitScroll = mountSplitScroll(host, splitScope === scope ? splitOffsets : undefined);
        splitScope = scope;
      } else if (!wrap) {
        const columns = searchableFiles().reduce((widest, file) =>
          Math.max(widest, patchColumns(file, hideWhitespace), contextColumns(diffContext.state(scope, file, hideWhitespace)?.expansion)), 0);
        const paneWidth = (columns + (mobile ? 6 : 10)) * fontSize * 0.61 + 32;
        if (columns) host.style.setProperty("--diff-page-width", `${paneWidth}px`);
      }
      stream.attach(host, scope, streamItems, path, JSON.stringify([host.clientWidth, split, wrap, hideWhitespace, settings.diffFontSize]));
      updateStreamFile(path, host.scrollLeft > 0);
      if (focusedDiff) host.focus({ preventScroll: true });
    }
    if (mobile && inlineTarget) openIphoneInlineSheet(element, inlineSheet);
    labelPicker.position();
    reviewerPicker.position();
    const fileRows = element.querySelector(".mac-file-rows");
    if (fileRows) fileRows.scrollTop = fileListState.scroll;
    applyDiffFind();
    paintChangeWalk();
    if (focusedField) {
      const field = element.querySelector(focusedField.matches("[data-file-filter]") ? "[data-file-filter]" : "[data-diff-find]");
      field?.focus({ preventScroll: true });
      if (focusedField.selectionStart != null) {
        field?.setSelectionRange(focusedField.selectionStart, focusedField.selectionEnd, focusedField.selectionDirection);
      }
    }
    if (restoreMenuOrigin && document.activeElement === document.body) {
      const origin = menu.value ? fileListButton(menu.value) : element.querySelector(".header-title h2");
      origin?.focus({preventScroll:true});
    }
  }

  // File status badge: nothing for a modified file.
  function fileStatusBadge(status) {
    const badge = {removed: ["Deleted", "--danger"], added: ["Added", "--good"], renamed: ["Renamed", "--warning"], copied: ["Copied", "--warning"]}[status];
    return badge ? `<span class="file-status-badge" style="--badge:var(${badge[1]})">${badge[0]}</span>` : "";
  }

  function diffStats(item, showZero = false) {
    const added = Number(item.additions ?? 0);
    const removed = Number(item.deletions ?? 0);
    const size = added + removed;
    if (!size && !showZero) return "";
    // Diff stat bar: rounded share of five, no floor or cap.
    const greens = size ? Math.round(added / size * 5) : 0;
    return `<span class="diff-stat"><span class="positive">+${added.toLocaleString("en-US")}</span> <span class="negative">−${removed.toLocaleString("en-US")}</span>
      <span class="diff-bars" aria-hidden="true">${Array.from({length:5}, (_,index) => `<i class="${!size ? "empty" : index < greens ? "up" : "down"}"></i>`).join("")}</span></span>`;
  }

  function stackSection() {
    const chain = stackItems().map(item => ({...item, ...rowFor?.(item.id)}));
    const pr = source();
    const native = pr.nativeStack;
    const own = authoredByViewer(pr);
    if (chain.length < 2 && !native) return `<section class="review-block review-stack"><h3>Not part of a stack</h3></section>`;
    const current = chain.findIndex(item => item.id === selected);
    const next = chain[(current + 1) % chain.length];
    const first = next === chain[0];
    const base = native?.baseRef ?? chain[0]?.baseRef ?? "the trunk";
    const sentence = current < 0 ? `${chain.length} pull requests in this stack` : `This PR is #${native?.position ?? current + 1} of ${native?.size ?? chain.length} in a stack based on ${base}`;
    const decision = (item) => item.draft ? ["pencil", "draft", "pencil.circle.fill"]
      : item.reviewDecision === "approved" ? ["approveSeal", "good", "checkmark.seal.fill"]
      : item.reviewDecision === "changes_requested" ? ["bubble", "orange", "exclamationmark.bubble.fill"]
      : item.reviewDecision === "review_required" ? ["eyeCircle", "accent", "eye.circle.fill"] : ["circle", "neutral", "circle"];
    const checks = (item) => ({success:["doneFilled", "good", "checkmark.circle.fill"], failure:["failureCheck", "danger", "xmark.octagon.fill"],
      pending:["clock", "orange", "clock.fill"]})[item.checks] ?? ["dottedCircle", "neutral", "circle.dashed"];
    const merge = (item) => item.conflicted ? ["conflict", "danger", "exclamationmark.triangle.fill"]
      : item.looksReadyToMerge ? ["merge", "good", "arrow.triangle.merge"] : ["lock", "neutral", "lock"];
    const glyph = ([name, tone, symbol]) => `<span class="stack-glyph tone-${tone}">${icon(name, "", symbol)}</span>`;
    const cards = chain.map((item, offset) => {
      const mine = item.id === selected;
      const author = item.author ?? "";
      return `<div class="stack-connector"><i></i></div>
        <div class="stack-card${mine ? " current" : ""}" data-detail="openPR" data-value="${escape(item.id)}" role="button" tabindex="0">
        <span class="stack-index">${item.position ?? offset + 1}</span>
        <div class="stack-body">
          <div class="stack-title"><b>${escape(item.title)}</b><span class="stack-number">#${escape(item.number)}</span>${mine ? '<span class="stack-current">current</span>' : ""}</div>
          <div class="stack-meta">${avatar(author, author.slice(0, 1), item.authorAvatarUrl)}<span>${escape(author)}</span>${glyph(decision(item))}${glyph(checks(item))}${glyph(merge(item))}</div>
          <div class="stack-branch">${escape(item.baseRef ?? "")} ← ${escape(item.headRef ?? "")}</div>
        </div></div>`;
    }).join("");
    const instructions = own
      ? native
        ? "Merge from the base up, or select a higher PR and confirm which pull requests GitHub will merge together."
        : "Merge from the base up. Before merging the next pull request, check that it targets the intended branch."
      : "Review from the base up. Each pull request shows what changed relative to its own base.";
    return `<section class="review-block review-stack">
      <div class="stack-headline"><div><h3>${escape(sentence)}</h3>
        <p>${instructions}</p></div>
        ${!own && chain.length > 1 ? button(first ? `Start at #${next.number}` : `Review #${next.number} next`, "walkStack") : ""}</div>
      ${native && native.size > chain.length ? `<p>${chain.length} of ${native.size} stack members appear in this inbox.</p>` : ""}
      <div class="stack-chain"><div class="stack-trunk">${icon("branch", "", "arrow.triangle.branch")}<code>${escape(base)}</code></div>${cards}</div></section>`;
  }

  function finishedMergeState(pr) {
    const state = (data?.state ?? pr.state ?? "").toLowerCase();
    return state === "closed" || state === "merged" ? state : "";
  }

  function finalMergeBlock(pr) {
    const finished = finishedMergeState(pr);
    if (finished) return `Already ${finished}`;
    if (queueDetail?.inQueue) return "In the merge queue";
    if (mergeLater?.updatingBranch && mergeLater.head === pr.updatedSha && mergeLater.base === pr.baseRef) {
      return "GitHub accepted the branch update. Waiting for the new revision.";
    }
    if (pr.mergeStatus?.final) return pr.mergeStatus.reasons?.[0] || "This can’t be merged";
    return "";
  }

  function stackMergeBlock(pr) {
    if (finishedMergeState(pr) || !authoredByViewer(pr) || pr.nativeStack || !(pr.stackPosition > 1)) return "";
    return pr.stackBase ? `Merge #${pr.stackBase.number} first` : "Merge its base first";
  }

  function stackMergeLink(pr, phone = false) {
    if (finishedMergeState(pr) || !pr.stackBase) return "";
    const label = pr.nativeStack ? `Open base PR #${pr.stackBase.number}`
      : phone ? `Merge #${pr.stackBase.number} first` : `Open #${pr.stackBase.number} to merge first`;
    if (phone) return `<button class="verdict-row" type="button" data-detail="openPR" data-value="${escape(pr.stackBase.id)}">
      ${icon(pr.nativeStack ? "stack" : "lock")}<span>Merge order</span><small>${escape(label)}</small>${icon("chevron")}</button>`;
    return reviewButton(label, "openPR", pr.nativeStack ? "stack" : "lock", {value:pr.stackBase.id});
  }

  function mergeBlock(pr) {
    const finalBlock = finalMergeBlock(pr);
    if (finalBlock) return finalBlock;
    return stackMergeBlock(pr) || pr.mergeStatus?.reasons?.[0] ||
      (!pr.nativeStack && pr.stackPosition > 1 ? "Merge its base first" : "") ||
      (hasRunningChecks(pr) ? "Checks still running" : "");
  }

  function hasRunningChecks(pr) {
    return pr.mergeStatus?.checksRunning || runningCheck.test(pr.checks ?? "") ||
      data?.checks?.some(check => runningCheck.test(checkState(check)));
  }

  function mergeConfirmationBlock(pr) {
    const blocker = finalMergeBlock(pr) || stackMergeBlock(pr);
    if (blocker || !mergeVisible) return blocker;
    const {checksOverride, bypassReasons} = mergeVisible;
    const status = pr.mergeStatus;
    if (hasRunningChecks(pr) || checksOverride) {
      if (!checksOverride || !status?.canOverrideChecks ||
          Boolean(bypassReasons) !== Boolean(status.requiresBypass) ||
          JSON.stringify(checksOverride) !== JSON.stringify(status.reasons)) {
        return "The checks or merge requirements changed. Open the merge confirmation again.";
      }
    }
    return "";
  }

  // The action bar draws from the inbox PR, so it is up before the detail arrives.
  function actionBar(pr) {
    const stackBlock = stackMergeBlock(pr);
    const blocker = pr.mergeRequest?.status === "failed" ? `Merge failed — ${pr.mergeRequest.message}` : mergeBlock(pr);
    if (finishedMergeState(pr)) return mobile ? "" : `<div class="review-actions desktop-actions"><div class="review-actions-row">
      ${reviewButton("Merge…", "mergeForm", "merge", {disabled:true})}<small class="merge-reason">${escape(blocker)}</small>
      </div></div>`;
    const canApprove = canReview(pr);
    const canSetDraft = isOpen(pr) && (pr.viewerDidAuthor === true || (data?.canUpdate ?? pr.canUpdate) === true);
    const draftAction = pr.draft ? "ready" : "draft";
    const draftTitle = pr.draft ? "Ready for review" : "Convert to draft";
    const mergeAvailable = mergeMethods().length > 0 && !finalMergeBlock(pr) && !stackBlock;
    const waiting = hasRunningChecks(pr);
    const canMerge = mergeAvailable && !waiting;
    const bypass = !stackBlock && pr.mergeStatus?.requiresBypass;
    const mergeLabel = !waiting && bypass ? "Merge, bypassing rules…" : pr.mergeQueueEnabled ? "Add to merge queue…" : "Merge…";
    const mergeChoices = canMerge ? mergeMethodMenu(mergeLabel, bypass) : "";
    const overrideLabel = `${pr.mergeQueueEnabled ? "Queue" : "Merge"} with unfinished checks${bypass ? ", bypassing rules" : ""}`;
    const overrideChecks = mergeAvailable && pr.mergeStatus?.canOverrideChecks
      ? reviewButton(`${overrideLabel}…`, "mergeWithUnfinishedChecks", bypass ? "shieldWarning" : "clock")
      : "";
    const queuedLabel = queued.length ? `${queued.length} line ${queued.length === 1 ? "comment" : "comments"} queued · Review` : "";
    const rerequested = !mobile && needsRereview(pr)
      ? `<span class="review-rerequested" title="Your re-review was requested" role="img" aria-label="Your re-review was requested">${icon("refresh", "", "arrow.clockwise.circle.fill")}</span>` : "";
    const approved = !mobile && pr.viewerReviewState === "approved";
    const approve = (prominent = false) => reviewButton("Approve", "approve",
      mobile ? prominent ? "approveSeal" : "approveSealOutline" : approved ? "doneFilled" : "done", {
      kind: approved ? "approve-action approved" : prominent ? "approve-prominent" : "approve-action",
      hiddenTitle: mobile && !prominent,
    });
    let main = reviewButton(mobile ? "Comment" : "Submit review", "compose", "bubble", {
      value: mobile && !queued.length ? "comment" : "review", kind:"phone-primary", symbol: mobile ? "bubble.left" : undefined,
    });
    if (mobile) {
      switch (pr.phonePrimary) {
        case "merge":
          if (canMerge) main = reviewButton("Merge", "mergeForm", "merge", {kind:"phone-primary merge-prominent"});
          break;
        case "approve": main = approve(true); break;
        case "whyItFailed":
          if (pr.conflicted || hasFailingChecks(pr)) {
            main = reviewButton(pr.conflicted ? "Open in browser" : "See the failing build",
              pr.conflicted ? "browse" : "failingRun", pr.conflicted ? "external" : "cross", {kind:"phone-primary failure-prominent"});
          }
          break;
        case "askForReview":
          main = reviewButton("Ask for a review", "tab", "personPlus", {value:"reviewers",kind:"phone-primary merge-prominent"}); break;
      }
    }
    const draftLabel = draftTitle + (authoredByViewer(pr) ? "" : "…");
    const mergeLaterActions = [
      ...(mergeLater?.autoMerge ? (mergeLater.queue ? ["queue"] : mergeLater.methods ?? []).map(method =>
        reviewButton(mergeLater.methods?.length > 1 ? `Merge when ready (${label(method)})…` : "Merge when ready…",
          "autoMerge", "clock", {value:method})) : []),
    ].join("");
    const moreMenu = mobile ? `
      ${reviewButton("Close pull request", "close", "cross", {kind:"negative"})}
      <hr>
      ${reviewButton("Copy link", "copyLink", "link")}
      ${reviewButton("Open in browser", "browse", "compass")}
      <hr>
      ${canSetDraft ? reviewButton(draftLabel, draftAction, pr.draft ? "paperPlane" : "pencil", {symbol:pr.draft ? "paperplane" : "pencil.and.outline"}) : ""}
      ${mergeChoices}
      ${overrideChecks}
      ${mergeLaterActions}
      ${canApprove ? reviewButton("Approve with comment…", "compose", "check", {value:"APPROVE",symbol:"checkmark.bubble"}) : ""}
      ${reviewButton("Comment", "compose", "bubble", {value:"comment",symbol:"bubble.left"})}` : `
        ${reviewButton("Comment", "compose", "bubble", {value:"comment"})}
        ${canApprove ? reviewButton("Approve with comment…", "compose", "check", {value:"APPROVE"}) : ""}
        ${canApprove ? reviewButton("Request changes", "compose", "", {value:"REQUEST_CHANGES"}) : ""}
        ${canSetDraft ? reviewButton(draftLabel, draftAction, "") : ""}
        ${overrideChecks}
        ${mergeLaterActions}
        ${reviewButton("Open in browser", "browse", "external")}
        ${reviewButton("Copy link", "copyLink", "")}
        ${reviewButton("Copy Title", "copyTitle", "")}
        ${reviewButton("Reload", "reload", "")}
        ${reviewButton("Mute repository", "muteRepo", "bell")}
        ${reviewButton("Mute author", "muteAuthor", "bell")}
        ${reviewButton("Close pull request", "close", "", {kind:"negative"})}`;
    const more = `<details class="review-more pr-action-menu"><summary aria-label="More actions" title="More actions">${icon("more")}</summary>
      <div class="review-menu phone-menu-surface">${moreMenu}</div></details>`;
    return `<div class="review-actions ${mobile ? "phone-actions" : "desktop-actions"}">
      ${queueStatus() || mergeLater?.autoMergeEnabled ? `<p class="muted merge-progress" role="status">${escape(queueStatus() || "GitHub auto-merge is enabled.")}</p>` : ""}
      ${mobile && queuedLabel ? reviewButton(queuedLabel, "compose", "", {value:"review",kind:"queue-action"}) : ""}
      <div class="review-actions-row">
        ${rerequested}
        ${mobile ? main : canApprove ? approve() : ""}
        ${mobile && canApprove && !main.includes("approve-prominent") ? approve() : ""}
        ${mobile && canApprove ? reviewButton("Request changes", "compose", "bubble", {value:"REQUEST_CHANGES",hiddenTitle:true,symbol:"exclamationmark.bubble"}) : ""}
        ${mobile ? "" : `${main}<span class="action-divider"></span>${reviewButton(mergeLabel, "mergeForm", "merge",
          {disabled:!canMerge, label:bypass ? "Merge…" : "Merge", symbol:bypass ? "exclamationmark.shield" : "arrow.triangle.merge"})}${mergeChoices}
          ${stackMergeLink(pr)}
          ${blocker && !(pr.stackBase && blocker === stackBlock) ? `<small class="merge-reason">${escape(blocker)}</small>` : ""}`}
        ${mergeLater?.updateBranch ? reviewButton("Update branch…", "updateBranch", "refresh") : ""}
        ${more}
        ${!mobile && queuedLabel ? reviewButton(`Draft · ${queued.length}`, "compose", "", {value:"review",kind:"queue-action"}) : ""}
      </div>
    </div>`;
  }

  function reviewComposer(sheet) {
    if (sheet) return phoneReviewComposer();
    if (composer !== "comment") return macReviewComposer();
    const heading = "Comment";
    const block = `<div class="composer-header"><h3>${heading}</h3>${button("Cancel", "cancelCompose")}</div>
      <form data-write="comment">
        <label><span class="sr-only">${heading}</span><textarea name="body" placeholder="Write a comment…" required>${escape(draftQuote)}</textarea></label>
        <div class="activity-actions"><button class="primary" name="event" value="COMMENT">${heading}</button></div>
      </form>`;
    return `<section class="review-composer" aria-label="${heading}">${block}
      <p class="composer-message" role="status" ${message ? "" : "hidden"}>${escape(message)}</p></section>`;
  }

  // Review composer: header, summary editor, queued inline comments, footer.
  function macReviewComposer() {
    const kind = composer === "APPROVE" || composer === "REQUEST_CHANGES" ? composer : "COMMENT";
    const canReact = canReview(source());
    const open = isOpen(source());
    const choose = (label, value, disabled) =>
      `<button type="submit" class="${kind === value ? "primary" : "secondary"}" name="event" value="${value}"${disabled ? " disabled" : ""}>${label}</button>`;
    const repo = source().repo?.fullName ?? source().repo ?? "";
    return `<section class="review-composer mac-review-composer" aria-label="Submit review">
      <div class="composer-header"><h3>Review</h3><span class="composer-ref">${escape(repo)}#${escape(source().number ?? "")}</span>
        <label class="composer-preview">Preview<input type="checkbox" data-detail-input="preview" role="switch"></label></div>
      <form data-write="review">
        <div class="composer-editor"><textarea name="body" placeholder="Add a review summary…">${escape(drafts.get(selected)?.summary)}</textarea>
          <div class="markdown composer-preview-body" hidden></div></div>
        ${queued.length ? `<ul class="queue">${queued.map((item,i) => `<li><span>${escape(item.path)}:${escape(lineLabel(item))} · ${escape(item.body)}</span>${button("Remove", "removeLine", i)}</li>`).join("")}</ul>` : ""}
        <p class="composer-message" role="status" ${message ? "" : "hidden"}>${escape(message)}</p>
        <div class="composer-footer"><small>${mac ? "⌘↵" : "Ctrl+Enter"} to submit</small><span></span>
          ${button("Cancel", "cancelCompose")}
          ${choose("Comment", "COMMENT")}
          ${canReact ? `${choose("Request changes", "REQUEST_CHANGES", !open)}${choose("Approve", "APPROVE", !open)}` : ""}
        </div>
      </form></section>`;
  }

  function phoneReviewComposer() {
    const comment = composer === "comment";
    const draft = comment ? draftQuote : drafts.get(selected)?.summary;
    const reviewLines = comment ? [] : queued;
    const requestChanges = composer === "REQUEST_CHANGES";
    const approve = composer === "APPROVE";
    const heading = requestChanges ? "Request changes" : approve ? "Approve" : "Comment";
    const submit = requestChanges ? "Request" : approve ? "Approve" : "Post";
    const prompt = requestChanges ? "What needs to change?" : approve ? "Anything to add? Optional." : "Say something useful.";
    const disabled = !approve && !draft?.trim() && !reviewLines.length;
    return `<dialog class="review-composer review-sheet phone-review-composer" aria-label="${heading}">
      <button class="phone-review-detent" type="button" aria-label="Expand review sheet" aria-expanded="false"></button>
      <form data-write="${comment ? "comment" : "review"}">
        <header class="composer-header">${button("Cancel", "cancelCompose")}<h3>${heading}</h3>
          <button type="submit" name="event" value="${requestChanges || approve ? composer : "COMMENT"}"${disabled ? " disabled" : ""}>${submit}</button></header>
        <textarea name="body" aria-label="${heading}" placeholder="${prompt}"${comment ? " required" : ""} autofocus>${escape(draft)}</textarea>
        ${reviewLines.length ? `<section class="phone-review-queue"><strong>${reviewLines.length} line ${reviewLines.length === 1 ? "comment" : "comments"} will be posted with this review</strong>
          <ul class="queue">${reviewLines.map((item, i) => `<li><div><code>${escape(item.path)}:${escape(lineLabel(item))}</code>
            <div class="markdown">${markdown(item.body)}</div></div>${reviewButton("Remove queued comment", "removeLine", "trash",
              {kind:"negative", value:i, hiddenTitle:true})}</li>`).join("")}</ul></section>` : ""}
      </form>
      <p class="composer-message" role="status" ${message ? "" : "hidden"}>${escape(message)}</p>
    </dialog>`;
  }

  function mountPhoneReviewDetent(dialog, expanded) {
    const handle = dialog.querySelector(".phone-review-detent");
    function setExpanded(next) {
      expanded = next;
      dialog.classList.toggle("expanded", next);
      handle.setAttribute("aria-expanded", String(next));
      handle.setAttribute("aria-label", next ? "Minimize review sheet" : "Expand review sheet");
    }
    setExpanded(expanded);
    // The keyboard shrinks only the visual viewport; keep the sheet inside it.
    const viewport = dialog.ownerDocument.defaultView.visualViewport;
    function fit() {
      if (!dialog.isConnected) return ["resize", "scroll"].forEach(name => viewport.removeEventListener(name, fit));
      const inset = Math.max(0, Math.round(innerHeight - viewport.height - viewport.offsetTop));
      dialog.style.setProperty("--review-viewport-height", `${Math.round(viewport.height)}px`);
      if (inset > 70) dialog.style.setProperty("--review-bottom", `${inset + 8}px`);
      else dialog.style.removeProperty("--review-bottom");
    }
    if (viewport) { ["resize", "scroll"].forEach(name => viewport.addEventListener(name, fit)); fit(); }
    bindSheetHandle(handle, {
      isSwipe: (distance) => Math.abs(distance) >= 26,
      onTap: () => setExpanded(!expanded),
      onSwipeUp: () => setExpanded(true),
      onSwipeDown: () => setExpanded(false),
    });
  }

  function desktopComment() {
    const value = drafts.get(selected)?.comment ?? "";
    return `<form class="desktop-comment" data-write="comment">
      <label><span class="sr-only">Leave a comment</span><textarea name="body" placeholder="Leave a comment…" required>${escape(value)}</textarea></label>
      <div><small>${mac ? "⌥⌘↵" : "Ctrl+Alt+Enter"} to send</small><button ${value.trim() ? "" : "disabled"}>Comment</button></div></form>`;
  }

  // Mac draws the gutter symbol on an opaque disc; the icon's own background is its mask.
  const glyph = name => mobile ? icon(name) : `<span class="timeline-glyph">${icon(name)}</span>`;

  function timelineEvent(item) {
    const actor = mobile ? login(item.actor) : item.actor?.name || login(item.actor);
    const age = relativeAge(item.createdAt);
    const kind = item.__typename ?? item.kind ?? item.type ?? "";
    if (/ReadyForReview/i.test(kind)) {
      return `<div class="timeline-event">${glyph("eye")}${avatar(actor, undefined, item.actor?.avatarUrl)}<strong>${escape(actor)}</strong><span>marked this pull request as ready for review</span><small>${age}</small></div>`;
    }
    if (kind === "ConvertToDraftEvent") {
      return `<div class="timeline-event">${glyph("pencil")}${avatar(actor, undefined, item.actor?.avatarUrl)}<strong>${escape(actor)}</strong><span>converted this pull request to draft</span><small>${age}</small></div>`;
    }
    if (/LabeledEvent|UnlabeledEvent/i.test(kind) && item.label?.name) {
      return `<div class="timeline-event">${glyph("tag")}${avatar(actor, undefined, item.actor?.avatarUrl)}<strong>${escape(actor)}</strong><span>${/Unlabeled/i.test(kind) ? "removed" : "added"}</span>
        ${prLabelChip(item.label)}${mobile ? "" : "<span>label</span>"}<small>${age}</small></div>`;
    }
    return "";
  }

  function commitEvent(commits) {
    const first = commits[0];
    const author = typeof first.author === "string" ? first.author
      : (!mobile && first.author?.name) || first.author?.user?.login || first.author?.login || first.author?.name;
    const byline = author ? `${avatar(author, undefined, first.author?.avatarUrl ?? first.author?.user?.avatarUrl)}<strong>${escape(author)}</strong>` : "";
    const age = `<small>${relativeAge(first.createdAt)}</small>`;
    const shortSha = commit => escape((commit.sha ?? commit.oid ?? "").slice(0, 7));
    const subject = commit => escape(String(commit.messageHeadline ?? commit.message ?? "").split("\n")[0]);
    if (commits.length === 1) {
      return `<div class="timeline-event commit-line">${glyph("branch")}${byline}<span>pushed <code>${shortSha(first)}</code></span>${mobile ? age : ""}
        <p>${subject(first)}</p>${mobile ? "" : age}</div>`;
    }
    return `<details class="timeline-event commit-line"><summary>${glyph("branch")}${byline}<span>pushed ${commits.length} commits</span>${age}</summary>
      ${commits.map(commit => `<p><code>${shortSha(commit)}</code> ${subject(commit)}</p>`).join("")}</details>`;
  }

  // Mac review event: a review with no text is one timeline line,
  // a tinted state symbol, avatar, name and a sentence, not a comment card.
  function reviewEventRow(item) {
    const state = String(item.state ?? "").toLowerCase();
    const [name, symbol, tone, sentence] = {
      approved: ["doneFilled", "checkmark.circle.fill", "good", "approved these changes"],
      changes_requested: ["cross", "xmark.circle.fill", "danger", "requested changes"],
      dismissed: ["back", "arrow.uturn.backward.circle", "neutral", "had a review dismissed"],
      pending: ["clock", "clock", "orange", "has a pending review"],
    }[state] ?? ["bubble", "bubble.left", "neutral", "reviewed"];
    const author = login(item.author);
    const shown = item.authorName || author.charAt(0).toUpperCase() + author.slice(1);
    return `<div class="timeline-event review-event"><span class="timeline-glyph tone-${tone}">${icon(name, "", symbol)}</span>${avatar(author, undefined, item.authorAvatar)}<strong>${escape(shown)}</strong><span>${sentence}</span><small>${relativeAge(item.createdAt)}</small></div>`;
  }

  // iPhone timeline comment: comments, reviews, pinned requests and quote replies.
  function timelineComment(item, { canQuote = false, reply = false } = {}) {
    const author = login(item.author);
    const state = String(item.state ?? "").toLowerCase();
    const verdict = {approved:"approved", changes_requested:"requested changes", commented:"reviewed", dismissed:"review dismissed"}[state];
    const bot = item.authorIsBot || item.author?.isBot || author.endsWith("[bot]");
    const quote = canQuote && item.body?.trim() ? reviewButton("Quote reply", "quoteComment", "reply", {
      value: item.body, kind: "activity-quote", hiddenTitle: true, symbol: "arrowshape.turn.up.left",
    }) : "";
    return `<article class="timeline-comment${reply ? " quote-reply" : ""}">
      <header>${avatar(author, undefined, item.authorAvatar)}<strong>${escape(author)}</strong>${bot ? '<span class="bot-tag">bot</span>' : ""}${verdict
        ? `<span class="verdict${state === "changes_requested" ? " negative" : ""}">${verdict}</span>` : ""}<small>${relativeAge(item.createdAt)}</small>${quote}</header>
      ${item.body?.trim() ? `<div class="markdown">${markdown(item.body)}</div>` : ""}
    </article>`;
  }

  // iPhone thread: path link, status label, plain comment rows, Reply and Resolve.
  function phoneThread(thread) {
    const draft = drafts.get(selected)?.replies.get(thread.id);
    const path = thread.path ? `<button type="button" class="thread-path" data-detail="file" data-value="${escape(thread.path)}">
      <span>${escape(thread.path)}${thread.line ? `:${escape(lineLabel(thread))}` : ""}</span>${icon("chevron")}</button>` : "";
    const status = thread.resolved
      ? `<span class="thread-label resolved">${icon("doneFilled", "", "checkmark.circle.fill")}<span class="thread-status">Resolved</span></span>`
      : `<span class="thread-label unresolved">${icon("bubble", "", "bubble.left.fill")}<span class="thread-status">Unresolved</span></span>`;
    const outdated = thread.outdated ? '<span class="muted">Outdated</span>' : "";
    const comments = (thread.comments ?? []).map(item => `<div class="thread-comment">
      <header>${avatar(login(item.author), undefined, item.authorAvatar)}<strong>${escape(login(item.author))}</strong><small>${relativeAge(item.createdAt)}</small></header>
      <div class="markdown">${markdown(item.body)}</div></div>`).join("");
    return `<article class="thread phone-thread ${thread.resolved ? "resolved" : "unresolved"}">
      ${path}<div class="thread-labels">${status}${outdated}</div>
      <div class="thread-comments">${comments}${threadPageControl(thread)}</div>
      <div class="thread-actions">${thread.viewerCanReply !== false ? button("Reply", "replyForm", thread.id) : ""}
        ${canResolveThread(thread) ? button(thread.resolved ? "Unresolve" : "Resolve",
          thread.resolved ? "unresolveThread" : "resolveThread", thread.id) : ""}</div>
      ${thread.viewerCanReply !== false ? `<div data-reply="${escape(thread.id)}" ${draft?.open ? "" : "hidden"}>
        ${form("reply", "Reply", `data-thread="${escape(thread.id)}"`, "Write a reply…", draft?.body)}</div>` : ""}
    </article>`;
  }

  function outstandingChangeRequests(reviews) {
    const latestReviews = new Map();
    for (const review of reviews) {
      const person = login(review.author).toLowerCase();
      if (review.authorIsBot || review.author?.isBot || person.endsWith("[bot]")) continue;
      const previous = latestReviews.get(person);
      if (/^(approved|changes_requested|dismissed)$/i.test(review.state) &&
          (!previous || activityDate(review) >= activityDate(previous))) latestReviews.set(person, review);
    }
    return [...latestReviews.values()].filter(review => /^changes_requested$/i.test(review.state))
      .sort((a,b) => activityDate(a) - activityDate(b));
  }

  function conversation() {
    const pr = source();
    const reviews = [...(data.reviews ?? [])].sort((a,b) => activityDate(a) - activityDate(b));
    const comments = [...(data.comments ?? [])].sort((a,b) => activityDate(a) - activityDate(b));
    const requests = outstandingChangeRequests(reviews);
    const requestIds = new Set(requests.map(review => review.id).filter(Boolean));
    const threads = data.threads ?? [];
    const unpinned = threads.filter(thread => !requestIds.has(thread.comments?.[0]?.reviewId));
    const pending = unpinned.filter(thread => !thread.resolved).sort(mobile
      ? (a,b) => activityDate(a.comments?.[0]) - activityDate(b.comments?.[0])
      : (a,b) => String(a.path ?? "General").localeCompare(b.path ?? "General") || (a.line ?? 0) - (b.line ?? 0));
    const settled = unpinned.filter(thread => thread.resolved);
    const commits = data.commits ?? [];
    const canQuote = mobile || !/merged|closed/i.test(data.state ?? pr.state ?? "");
    const renderedReplies = new Set();
    const pinned = requests.map(review => {
      const own = review.id ? threads.filter(thread => thread.comments?.[0]?.reviewId === review.id) : [];
      const submittedAt = activityDate(review);
      const answered = (submittedAt && pr.headCommittedAt > submittedAt / 1000)
        || (own.length && own.every(thread => thread.resolved));
      const note = answered ? `<p class="muted">Answered since — stands until ${escape(login(review.author))} reviews again</p>` : "";
      const summary = !review.body?.trim() && !own.length ? '<p class="muted">No summary.</p>' : "";
      const replies = pinnedReplies(review, comments).filter(reply => {
        if (renderedReplies.has(reply)) return false;
        renderedReplies.add(reply);
        return true;
      });
      if (mobile) return note + timelineComment(review, {canQuote}) + summary
        + own.map(phoneThread).join("") + replies.map(reply => timelineComment(reply, {canQuote, reply: true})).join("");
      return note + activity(review, {canQuote}) + summary
        + own.map(thread => threadCard(thread, true)).join("")
        + replies.map(reply => activity(reply, {canQuote})).join("");
    }).join("");
    const failed = (data.checks ?? []).filter((item) => failingCheck.test(checkState(item)));
    const section = (title, contents, extra = "") => `<section class="review-block conversation-card ${extra}"><h3>${title}</h3>${contents}</section>`;
    const blockers =
      (mobile && hasFailingChecks(pr) ? phoneFailureCard() : failed.length ? section("Checks failing", failed.map((item) => reviewButton(item.name, "tab", "check", {value:"checks",kind:"negative"})).join("")) : "") +
      (requests.length ? section("Changes requested", pinned) : "") +
      (pending.length ? mobile ? section(`Unresolved threads (${pending.length})`, pending.map(phoneThread).join("")) : unresolvedSection(pending) : "") +
      (pr.conflicted ? section("Conflicts", `<p class="muted">Conflicts with ${escape(pr.baseRef ?? "the base branch")}</p>`) : "");
    const author = login(data.author ?? pr.author);
    const displayAuthor = mobile ? author : pr.authorDisplayName || author.charAt(0).toUpperCase() + author.slice(1);
    // Mac timeline row: the author's 24pt avatar in the gutter beside each comment card.
    const timelineEntry = item => mobile ? timelineComment(item, {canQuote})
      : item.state && !item.body?.trim() ? reviewEventRow(item)
      : `<div class="opening-event">${avatar(login(item.author), undefined, item.authorAvatar)}${activity(item, {canQuote})}</div>`;
    const timelineReviews = reviews.filter(review => !requests.includes(review) && !requestIds.has(review.id)
      && (review.body?.trim() || /^(approved|changes_requested)$/i.test(review.state)));
    const entries = [
      ...comments.filter(comment => !renderedReplies.has(comment)).map(comment => ({date: activityDate(comment), html: timelineEntry(comment)})),
      ...timelineReviews.map(review => ({date: activityDate(review), html: timelineEntry(review)})),
      ...(data.timeline ?? []).map(event => ({date: activityDate(event), html: timelineEvent(event)})),
      ...commits.map(commit => ({date: activityDate(commit), commits: [commit]})),
    ].filter(entry => entry.html || entry.commits).sort((a,b) => a.date - b.date);
    const chronological = [];
    for (const entry of entries) {
      const previous = chronological.at(-1);
      if (entry.commits && previous?.commits) previous.commits.push(...entry.commits);
      else chronological.push(entry);
    }
    const timeline = chronological.map(entry => entry.html ?? commitEvent(entry.commits)).join("");
    const resolvedLabel = `${settled.length} resolved ${settled.length === 1 ? "thread" : "threads"}`;
    const resolved = settled.length ? (mobile
      ? `<button type="button" class="description-toggle" data-detail="resolvedConversation" aria-expanded="${showingResolved}">${showingResolved ? "Hide resolved threads" : resolvedLabel}</button>
        ${showingResolved ? settled.map(phoneThread).join("") : ""}`
      : `<details class="settled-threads"><summary>${resolvedLabel}</summary>
      ${settled.map(thread => renderThread(thread)).join("")}</details>`) : "";
    const body = data.body || pr.body;
    const bodyMarkup = markdown(body);
    const count = chronological.length;
    const pages = Object.keys(data.conversationPages ?? {}).map(section => conversationControl(section)).join("");
    const pageControls = pages ? `<div class="activity-actions conversation-pages">${pages}</div>` : "";
    const panelErrors = Object.entries(data.errors ?? {}).filter(([section]) => section !== "securityAlerts").map(([, error]) => error);
    if (data.linearError && !hasTicket()) panelErrors.push(data.linearError);
    const errors = panelErrors.map((item) => `<p class="muted">${escape(item.message ?? item)}</p>`).join("");
    if (mobile) {
      const history = count || settled.length ? section(`Conversation (${count})`, timeline + resolved, "conversation-history") : "";
      const longBody = body && isLongDescription(body);
      const toggle = longBody ? `<button type="button" class="description-toggle" data-detail="description" aria-expanded="${descriptionExpanded}">${descriptionExpanded ? "Less" : "More"}</button>` : "";
      const description = body ? section("Description", `<div class="markdown${longBody && !descriptionExpanded ? " truncated" : ""}">${bodyMarkup}</div>${toggle}`, "description-card") : "";
      return blockers + history + pageControls + description + errors;
    }
    const opening = `<div class="opening-event">${avatar(displayAuthor, undefined, pr.authorAvatarUrl ?? data?.authorAvatar)}<article><header><strong>${escape(displayAuthor)}</strong> opened this pull request <small>${relativeAge(pr.created)}</small></header>
      ${body ? `<div class="markdown">${bodyMarkup}</div>` : ""}</article></div>`;
    return `${blockers}<section class="timeline-panel">${opening}${timeline}${resolved}${pageControls}</section>${errors}`;
  }

  function conversationControl(section) {
    const page = data?.conversationPages?.[section];
    if (!page || page.complete) return "";
    const name = section === "timeline" ? "timeline events" : section === "threads" ? "review threads" : section;
    return page.cursor ? button(`Load more ${name}`, "conversationPage", section)
      : `<small class="muted">Some ${escape(name)} are unavailable.</small>`;
  }

  async function loadConversationPage(section, threadId) {
    const active = data;
    const thread = threadId && active.threads?.find(item => item.id === threadId);
    const page = threadId ? thread?.commentsPage : active.conversationPages?.[section];
    if (!page?.cursor) return;
    const {updatedSha: head, baseRef: base} = source();
    const result = await engine("conversationPage", {id: selected, section, threadId, cursor: page.cursor, head, base});
    if (data !== active || result.section !== section || result.threadId !== threadId) return;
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

  function mergeMethods() {
    if (source().mergeQueueEnabled) return ["queue"];
    return (data?.mergeMethods ?? ["merge", "squash", "rebase"]).map((item) =>
      typeof item === "string" ? item.toLowerCase() : item.id);
  }

  function mergeMethodTitle(method) {
    return {queue:"Add to merge queue", merge:"Create a merge commit", squash:"Squash and merge", rebase:"Rebase and merge"}[method] ?? label(method);
  }

  function mergeMethodMenu(title, bypass) {
    const methods = mergeMethods();
    const preferred = settings.defaultMergeMethod;
    const ordered = methods.includes(preferred) ? [preferred, ...methods.filter(method => method !== preferred)] : methods;
    if (mobile) ordered.reverse();
    const choices = ordered.map(method =>
      reviewButton(mergeMethodTitle(method) + (bypass ? ", Bypassing Rules…" : ""), "mergeForm", "", {value:method})).join("");
    const label = mobile ? `${icon(bypass ? "shieldWarning" : "merge", "", bypass ? "exclamationmark.shield" : undefined)}
      <span>${bypass ? "Merge, Bypassing Rules" : "Merge"}</span>${icon("chevron", "merge-submenu-chevron")}` : icon("down");
    const reason = bypass && source().mergeStatus?.reasons?.join(" · ");
    return `<details class="review-more merge-methods${mobile ? " phone-menu-surface" : ""}" aria-label="${escape(title)}">
      <summary aria-label="${escape(mobile ? title : "Merge methods")}">${label}</summary>
      <div class="${mobile ? "phone-merge-methods" : "review-menu"}">${mobile && reason ? `<p>${escape(reason)}</p>` : ""}${choices}</div>
    </details>`;
  }

  function mergeConfirmation(pr) {
    const {method, bypassReasons, checksOverride, stack, queue} = mergeVisible;
    const blockedStack = bypassReasons?.length && stack?.pulls.length > 1;
    const title = checksOverride ? `${queue ? "Queue" : "Merge"} with unfinished checks${bypassReasons ? " and bypass GitHub rules" : ""}?`
      : bypassReasons ? "Merge, bypassing the rules?" : `Merge ${pr.repo ?? data.repo ?? ""} #${pr.number ?? data.number ?? ""}?`;
    const lines = Number(data.additions ?? pr.additions ?? 0) + Number(data.deletions ?? pr.deletions ?? 0);
    const fileCount = pr.changedFiles ?? data.files?.length ?? 0;
    const confirm = (queue ? "Add to merge queue" : mergeMethodTitle(method)) +
      (checksOverride ? " with unfinished checks" : "") + (bypassReasons ? ", Bypassing Rules" : "");
    const warning = bypassReasons || checksOverride;
    return `<dialog class="review-sheet merge-confirmation${mobile ? " phone-material-surface" : ""}${warning ? " merge-bypass-confirmation" : ""}" aria-labelledby="merge-confirmation-title">
      <h3 id="merge-confirmation-title" ${mobile ? 'tabindex="-1" autofocus' : ""}>${escape(title)}</h3>
      ${warning ? `<p>${bypassReasons ? (blockedStack ? "Merge requirements: " : "Skips: ") : ""}${escape((bypassReasons ?? checksOverride).join(" · "))}.</p>` :
        `<p>${escape(pr.title)}<br>${lines.toLocaleString()} lines across ${fileCount.toLocaleString()} files.</p>`}
      ${checksOverride && !bypassReasons ? "<p>MergeRight will stop waiting. GitHub’s merge rules still apply.</p>" : ""}
      ${pr.mergeStatus?.testMergeSha ? `<p class="muted">GitHub evaluated merge checks on test revision <code>${escape(pr.mergeStatus.testMergeSha.slice(0, 7))}</code>.</p>` : ""}
      ${stack ? `<p>GitHub will ${queue ? "queue" : "merge"} these open pull requests into <strong>${escape(stack.base)}</strong>:</p>
        <ol>${stack.pulls.map(pull => `<li>#${escape(pull.number)} ${escape(pull.title)}</li>`).join("")}</ol>` : ""}
      ${blockedStack ? "<p>Resolve the listed requirements before merging this stack. A rule bypass applies to every included pull request.</p>" : ""}
      <form data-write="merge">
        <button type="submit" class="${warning ? "negative" : "primary"}" ${blockedStack ? "disabled" : ""}>${escape(confirm)}</button>
        <button type="button" class="secondary" data-detail="cancelCompose" ${mobile ? "" : "autofocus"}>Cancel</button>
      </form>
      <p class="composer-message" role="status" ${message ? "" : "hidden"}>${escape(message)}</p>
    </dialog>`;
  }

  function startsFolded(file) {
    return file?.status === "removed" || Number(file?.additions ?? 0) + Number(file?.deletions ?? 0) > 1500;
  }

  function isFolded(path) {
    return fileFolds.get(path) ?? startsFolded((commitFiles ?? data?.files ?? []).find(file => file.path === path));
  }

  function scopedFiles() {
    return fileOrder(commitFiles ?? data?.files ?? []);
  }

  function fileListInfo(files) {
    const unresolved = countFileThreads(data?.threads);
    const reports = fileIndicators.state();
    const inferred = filesNamedByChecks(files, reports.failures.filter(report =>
      !diagnosticFor(report.checkId)?.value?.annotations?.length));
    const exact = new Set((data?.checks ?? []).filter(check => failingCheck.test(checkState(check)))
      .flatMap(check => diagnosticFor(check.id)?.value?.annotations?.map(item => item.path) ?? []));
    const failing = new Set([...exact, ...inferred]);
    const conflicts = filesConflictingWithBase(data?.files ?? files, reports.basePaths);
    const bookmarks = new Set(data?.bookmarks ?? []);
    return {bookmarks, unresolved, failing, conflicts, exact};
  }

  function diagnosticFor(id) {
    const pr = source();
    const check = data?.checks?.find(item => item.id === id);
    const entry = diagnostics.get(id);
    if (entry && check && entry.key === diagnosticKey(pr, check)) return entry;
  }

  function diagnosticKey(pr, check) {
    return JSON.stringify([pr.id, pr.updatedSha, pr.baseRef, check.id, check.state, check.completedAt]);
  }

  async function loadCheckDiagnostics(checkId) {
    const pr = source();
    const check = data?.checks?.find(item => item.id === checkId);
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
    const file = data?.files?.find(file => file.path === item.path);
    if (!file) return;
    const patch = effectiveFile(file, rebuilt.state(source(), file, {commit: undefined}));
    return annotationLine(annotationLines(patch), item);
  }

  function annotationLines(file) {
    const cached = annotationRows.get(file);
    if (cached && cached.hideWhitespace === hideWhitespace) return cached.lines;
    const lines = patchRows(file, false, hideWhitespace).flat().filter(line => Number.isInteger(line?.right));
    annotationRows.set(file, {hideWhitespace, lines});
    return lines;
  }

  function annotationsFor(file) {
    if (commit || !diagnostics.size) return undefined;
    const byLine = new Map();
    for (const check of data.checks ?? []) {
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
    const checks = data.checks ?? pr.checkRuns ?? [];
    const revision = JSON.stringify([pr.id, pr.updatedSha, pr.baseRef, data.checkRevision ?? 0]);
    if (revision !== failureRevision) {
      failureRevision = revision;
      toggledFailures.clear();
    }
    fileIndicators.select({...pr, conflicted: includeBase && pr.conflicted},
      checks.filter(check => failingCheck.test(checkState(check))));
  }

  function refreshFailureAndFileIndicators() {
    refreshMacFileIndicators();
    const rows = element.querySelector("[data-phone-failure-rows]");
    if (rows) rows.innerHTML = phoneFailureRows();
    const checks = element.querySelector("[data-check-panel]");
    if (checks) {
      const active = checks.querySelector("button[data-detail]:focus")?.dataset;
      checks.innerHTML = checkRows();
      if (active) {
        const buttons = [...checks.querySelectorAll("button[data-detail]")].filter(button => button.dataset.value === active.value);
        const target = buttons.find(button => button.dataset.detail === active.detail) ??
          (active.detail === "checkDiagnostics" ? buttons.find(button => button.dataset.detail === "toggleCheckDetails") : null);
        target?.focus({preventScroll:true});
      }
    }
  }

  function fileList(files = scopedFiles(), info = fileListInfo(files)) {
    if (!mobile) return filterFileList(files, fileListState, info);
    const marked = data?.bookmarks ?? [];
    return files.filter((file) => !bookmarkFilter || marked.includes(file.path));
  }

  // The diff stream follows the file list's filter and scope, but keeps the open file.
  function streamFiles(files = scopedFiles()) {
    if (mobile) return files;
    const listed = new Set(fileList(files).map(file => file.path));
    return files.filter(file => listed.has(file.path) || file.path === path);
  }

  function fileListButton(filePath) {
    return [...element.querySelectorAll(".mac-file-row [data-detail=file]")].find(row => row.dataset.value === filePath);
  }

  function showTitleMenu(origin, x, y, keyboard = false) {
    void showDetailMenu("Pull request title actions", [["copyTitle", "Copy Title", "link"]], origin, x, y, keyboard);
  }

  function showFileMenu(row, x, y, keyboard) {
    const value = row.dataset.fileRow;
    const marked = (data.bookmarks ?? []).includes(value);
    void showDetailMenu("Changed file actions", [
      ["copyFilePath", "Copy path"],
      ["bookmark", marked ? "Remove bookmark" : "Bookmark"],
      ["browseFiles", "Open in browser"],
    ], row.querySelector("[data-detail=file]"), x, y, keyboard, value);
  }

  function closeDetailMenu(restoreFocus = false) {
    detailMenu?.close(restoreFocus);
  }

  async function showDetailMenu(label, entries, origin, x, y, keyboard, value) {
    if (!origin || !selected || (mobile && detailMenu?.origin === origin)) return;
    closeDetailMenu();
    const id = selected;
    const generation = request;
    const listeners = new AbortController();
    let host;
    let unmount;
    const menu = detailMenu = { id, generation, tab, origin, value, close: finish };
    function finish(restoreFocus) {
      if (detailMenu !== menu) return;
      detailMenu = undefined;
      listeners.abort();
      unmount?.();
      host?.remove();
      if (restoreFocus && origin.isConnected) origin.focus({preventScroll:true});
    }
    const isCurrent = () => detailMenu === menu && selected === id && request === generation && origin.isConnected;
    const items = entries.map(([action, label, glyph]) => ({
      label,
      ...(mobile && { glyph: icon(glyph) }),
      onSelect() {
        if (!isCurrent()) return menu.close(false);
        menu.close(true);
        void run(undefined, async () => {
          await command(action, value);
          // Bookmark reloads the file list; restore the row if focus was lost during that reload.
          if (action === "bookmark" && selected === id && request === generation + 1 && document.activeElement === document.body) {
            fileListButton(value)?.focus({preventScroll:true});
          }
        });
      },
    }));
    // Reka owns desktop dismissal after it mounts. The phone host also accepts
    // outside taps without blocking the underlying detail controls.
    const capture = { capture: true, signal: listeners.signal };
    document.addEventListener("pointerdown", event => {
      if (!host?.contains(event.target)) menu.close(false);
    }, capture);
    window.addEventListener("keydown", event => {
      if (event.key !== "Escape" || host?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      menu.close(true);
    }, capture);
    window.addEventListener("blur", () => menu.close(false), { signal: listeners.signal });
    try {
      if (mobile) {
        const pilot = await loadPilot();
        if (!isCurrent()) return finish(false);
        host = document.createElement("div");
        host.className = "row-menu phone-menu-surface detail-phone-menu";
        host.classList.toggle("keyboard-navigation", keyboard);
        host.addEventListener("keydown", event => {
          if (event.key === "Tab" && !event.defaultPrevented) finish(true);
        });
        host.style.setProperty("--menu-x", `${x}px`);
        host.style.setProperty("--menu-y", `${y}px`);
        document.body.append(host);
        unmount = pilot.mountPhoneRowMenu(host, {
          label, items,
          onClose: () => finish(true),
          onReady() {
            if (!isCurrent()) return finish(false);
            host.style.setProperty("--menu-width", `${host.offsetWidth}px`);
            host.style.setProperty("--menu-height", `${host.offsetHeight}px`);
          },
        });
        return;
      }
      const desktopMenu = await getDesktopMenu();
      if (!isCurrent()) return finish(false);
      listeners.abort();
      desktopMenu.open({ label, items: [items], anchor: () => new DOMRect(x, y, 0, 0), keyboard,
        collisionPadding: 6, onClose: finish });
      menu.close = restore => {
        if (detailMenu === menu) desktopMenu.close(restore);
      };
    } catch (cause) {
      finish(true);
      console.warn("Could not open the detail context menu", cause);
    }
  }

  function openDetailContext(event, keyboard = false) {
    const title = event.target.closest(".header-title h2");
    const row = !mobile && event.target.closest(".mac-file-row");
    if (!row && !title) return false;
    event.preventDefault();
    keyboard ||= !event.clientX && !event.clientY;
    const box = keyboard && (title ?? event.target).getBoundingClientRect();
    const x = keyboard ? box.left : event.clientX;
    const y = keyboard ? box.bottom : event.clientY;
    if (title) showTitleMenu(title, x, y, keyboard);
    else showFileMenu(row, x, y, keyboard);
    return true;
  }

  function updateCodeSize() {
    const size = Number(settings.diffFontSize ?? 12);
    element.style.setProperty("--diff-font-size", `${size >= 8 && size <= 32 ? size : 12}px`);
  }

  function applyReadingPreferences() {
    split = !mobile && settings.diffLayout === "split";
    wrap = settings.wrapLongLines === true;
    const previousWhitespace = hideWhitespace;
    hideWhitespace = settings.showWhitespaceChanges === false;
    if (hideWhitespace !== previousWhitespace && changePosition?.ids && changePosition.path === path) {
      const file = searchableFiles().find(item => item.path === path);
      const groups = changeGroups(file?.patch, hideWhitespace);
      const selected = new Set(changePosition.ids);
      const index = groups.findIndex(group => group.some(id => selected.has(id)));
      changePosition = index < 0 ? undefined : { path, ids: groups[index], index, count: groups.length, edge: 0 };
    }
    updateCodeSize();
  }

  function setDiffPreferences(next) {
    if (!next) return;
    const changed = Object.keys(next).some(key => key !== "fileListWidth" && settings[key] !== next[key]);
    const resize = next.fileListWidth !== undefined && next.fileListWidth !== settings.fileListWidth;
    diffPreferences = { ...next };
    if (!changed && !resize) return;
    // A zoom pinched this session wins over the stored one until its save comes back.
    settings = {...settings, ...next, ...readingPreferences};
    if (resize) syncFileDivider?.();
    if (!changed) return;
    applyReadingPreferences();
    if (selected && data && tab === "files") {
      const position = scrollPosition();
      render();
      restoreScroll(position);
    }
  }

  async function saveReadingPreference(key, value) {
    const updated = await engine("saveSettings", {preferences: {[key]: value}});
    setDiffPreferences({...diffPreferences, [key]: updated?.preferences?.[key] ?? value});
    await onUpdate?.();
  }

  function saveReadingZoom(key, value) {
    const id = selected;
    const save = Symbol();
    confirmedReadingPreferences[key] ??= settings[key] ?? 1;
    readingSaves.set(key, save);
    readingPreferences[key] = settings[key] = value;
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
      readingPreferences[key] = settings[key] = confirmed;
      if (confirmed !== value) readingZoom.restore(key, confirmed);
      if (failure && selected === id) showMessage(String(failure));
    });
  }

  function macFileRows(listed, info) {
    const {bookmarks, unresolved, failing, conflicts, exact} = info;
    const memory = fileListState;
    const baseChanged = escape(`${source().baseRef} also changed this file. A conflict is likely here.`);
    return fileTreeRows(listed, memory).map(row => {
      if (row.directory) {
        return `<button type="button" class="file-directory" data-detail="fileFolder" data-value="${escape(row.directory)}"
          aria-expanded="${!row.collapsed}" style="--file-depth:${row.depth}">${icon(row.collapsed ? "chevron" : "down")}${icon("files", "", "folder")}${escape(row.name)}</button>`;
      }
      const {file, depth} = row;
      const fullPath = escape(file.path);
      const isMarked = bookmarks.has(file.path);
      const threadCount = unresolved.get(file.path) ?? 0;
      return `<div class="mac-file-row" data-file-row="${fullPath}" data-status="${escape(file.status)}" style="--file-depth:${depth}">
        ${reviewButton(isMarked ? "Remove bookmark" : "Bookmark", "bookmark", "bookmark",
          {kind: `file-row-bookmark${isMarked ? " marked" : ""}`, value:file.path, hiddenTitle:true, symbol:isMarked ? "bookmark.fill" : "bookmark"})}
        <button type="button" data-detail="file" data-value="${fullPath}" title="${fullPath}" aria-current="${file.path === path}">
          <span class="file-status" aria-label="${escape(file.status)}">${escape(fileMark(file))}</span>
          <span class="file-file-name"><span class="file-name">${escape(memory.flat ? file.path : file.path.split("/").at(-1))}</span>
            ${file.previousPath && file.status === "renamed" ? `<small class="old-file-name" title="${escape(file.previousPath)}">was ${escape(file.previousPath)}</small>` : ""}</span>
        </button>
        ${threadCount ? `<button type="button" class="file-comment-count" data-detail="fileComments" data-value="${fullPath}"
          aria-label="Show ${threadCount} unresolved review thread${threadCount === 1 ? "" : "s"} in ${fullPath}"
          title="Jump to the first unresolved review thread">${icon("bubble", "", "bubble.left.fill")}${threadCount}</button>` : ""}
        ${failing.has(file.path) ? `<span class="file-check-warning" role="img"
          aria-label="${exact.has(file.path) ? "CI annotation" : "Inferred from a failing check's log"}"
          title="${exact.has(file.path) ? "CI annotation" : "Inferred from a failing check's log"}">${icon("warning", "", "exclamationmark.triangle.fill")}</span>` : ""}
        ${conflicts.has(file.path) ? `<span class="file-conflict-warning" role="img" aria-label="${baseChanged}" title="${baseChanged}">${icon("merge")}</span>` : ""}
        ${diffStats(file, true)}</div>`;
    }).join("") || emptyFileList();
  }

  function refreshMacFileIndicators() {
    const pane = element.querySelector(".mac-file-rows");
    if (!pane) return;
    if (detailMenu?.value) closeDetailMenu(true);
    const files = scopedFiles();
    const info = fileListInfo(files);
    const control = pane.querySelector("button:focus")?.dataset;
    const position = pane.scrollTop;
    pane.innerHTML = macFileRows(fileList(files, info), info);
    pane.scrollTop = position;
    if (control) {
      [...pane.querySelectorAll("button[data-detail]")].find(button =>
        button.dataset.detail === control.detail && button.dataset.value === control.value)?.focus({preventScroll:true});
    }
  }

  function macFilesList(files, listed, info) {
    const count = files.length;
    const stats = files.reduce((total, file) => ({
      additions: total.additions + (Number(file.additions) || 0),
      deletions: total.deletions + (Number(file.deletions) || 0),
    }), {additions: 0, deletions: 0});
    const marked = files.filter(file => info.bookmarks.has(file.path)).length;
    const memory = fileListState;
    const menu = [...fileScopes].map(([scope, title]) =>
      `<button type="button" data-detail="fileScope" data-value="${scope}" aria-pressed="${scope === memory.scope}">
        ${scope === memory.scope ? icon("check") : ""}${title}</button>`).join("");
    const folderTitle = memory.collapsed.size ? "Expand all folders" : "Collapse all folders";
    return `<nav id="mac-files-pane" class="file-list mac-file-list" data-file-list-pr="${escape(selected)}" aria-label="Changed files">
      <div class="file-tools"><small>${count} ${count === 1 ? "file" : "files"} · +${stats.additions} −${stats.deletions}${marked ? ` · ${marked} bookmarked` : ""}</small>
        <details class="review-more file-scope"><summary aria-label="Filter which files are listed" class="${memory.scope === "all" ? "" : "active"}">${icon("scope", "", memory.scope === "all" ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")}</summary>
          <div class="review-menu">${menu}
            <button type="button" data-detail="flatFiles" aria-pressed="${memory.flat}">${memory.flat ? icon("check") : ""}Flat list</button>
            <button type="button" data-detail="allFolders" ${memory.flat ? "disabled" : ""}>${folderTitle}</button>
          </div></details></div>
      <div class="file-filter">${icon("search")}<input type="search" aria-label="Filter path" data-file-filter
        value="${escape(memory.filter)}" placeholder="Filter path">${memory.filter ? reviewButton("Clear filter", "clearFileFilter", "cross", {hiddenTitle:true}) : ""}</div>
      <div class="mac-file-rows">${macFileRows(listed, info)}</div></nav>`;
  }

  function emptyFileList() {
    if (bookmarkFilter) return '<p class="muted">No bookmarks. Bookmark a file from its header in the diff.</p>';
    if (reviewingChanges() && !commitFiles?.length) return '<p class="muted">No file changes since your last review.</p>';
    const fileError = commit ? null : data.errors?.files;
    const total = reportedFileCount();
    if (!commit && data.filesPending) return '<p class="muted detail-loading" role="status">Loading files…</p>';
    if (!(commitFiles ?? data.files)?.length) {
      if (fileError) return `<p class="error">Couldn’t load the file list. ${escape(fileError.message ?? fileError)} ${button("Retry", "reload")}</p>`;
      if (total > 0) return `<p class="muted">GitHub hasn’t produced this diff yet. ${button("Retry", "reload")}</p>`;
      if (total === 0) return '<p class="muted">No file changes.</p>';
    }
    const hasFilter = !mobile && (fileListState.scope !== "all" || fileListState.filter.trim());
    if (hasFilter) return `<p class="muted file-list-empty"><strong>No files match</strong><br>${fileListState.filter.trim() ?
      `Nothing matches “${escape(fileListState.filter)}”.` : "This filter hides every changed file."}</p>`;
    return '<p class="muted">No files to show.</p>';
  }

  function reportedFileCount() {
    return Number(data.pr?.changedFiles ?? data.changedFiles ?? source().changedFiles);
  }

  function filesNotice(shown, chosen) {
    if (commit || !shown || mobile && (chosen || bookmarkFilter)) return "";
    const fileError = data.errors?.files;
    if (fileError) {
      const label = `Showing ${shown} previously loaded file${shown === 1 ? "" : "s"}.`;
      return `<p class="diff-file-cap">${icon("warning")} <span>Couldn’t refresh the file list. ${label}
        ${escape(fileError.message ?? fileError)}</span> ${button("Retry", "reload")}</p>`;
    }
    const total = reportedFileCount();
    return total > shown ? `<p class="diff-file-cap">${icon("warning")} <span>Showing ${shown} of ${total} changed files.</span>
      ${reviewButton("Open in browser", "browse", "")}</p>` : "";
  }

  function filesPanel() {
    if (loading && followsComparison(retryRoute) && !commit && !scopeNotice) {
      return '<p class="muted detail-loading" role="status">Loading changes since your last review…</p>';
    }
    const files = scopedFiles();
    const info = fileListInfo(files);
    const visibleFiles = fileList(files, info);
    const bookmarks = data.bookmarks ?? [];
    const chosen = files.find((file) => file.path === path);
    const commits = (data.commits ?? []).map(item => {
      const sha = item.oid ?? item.sha ?? "";
      const subject = item.messageHeadline ?? item.message?.split("\n", 1)[0] ?? sha;
      // Mac and iPhone pickers both read "<short sha>  <subject>".
      return {sha, title: `${sha.slice(0, 7)}${mobile ? " " : "\u00a0"} ${subject}`};
    });
    const allCommits = `All ${commits.length} commits`;
    const range = reviewRange();
    const commitPicker = (commits.length > 1 || range) && !(mobile && bookmarkFilter) ? `<select aria-label="Commit" data-detail-input="commit">
      <option value="">${allCommits}</option>${range ? `<option value="${escape(range)}" ${commit === range ? "selected" : ""}>${reviewScopeTitle}</option>` : ""}${commits.map(({sha, title}) =>
      `<option value="${escape(sha)}" ${commit === sha ? "selected" : ""}>${escape(title)}</option>`).join("")}</select>` : "";
    const phoneFileRow = (file) => {
      const count = info.unresolved.get(file.path);
      const isMarked = bookmarks.includes(file.path);
      const fullPath = escape(file.path);
      return `<div class="phone-file-row">${reviewButton(isMarked ? "Remove bookmark" : "Bookmark", "bookmark", "bookmark",
        {kind:"phone-file-bookmark", value:file.path})}
        <button type="button" data-detail="file" data-value="${fullPath}" title="${fullPath}" aria-current="${file.path === path}"${isMarked ? ' class="marked"' : ""}>
          ${isMarked ? icon("bookmark", "file-row-mark", "bookmark.fill") : ""}<span class="file-file-name"><span class="file-name">${fullPath}</span>
            <small>${escape(label(file.status))} ${diffStats(file, true)}${file.binary ? " <span>binary</span>" : ""}${count ? ` <span class="thread-unresolved">${icon("bubble", "", "bubble.left.fill")} ${count}</span>` : ""}</small></span>
          ${icon("chevron")}
        </button></div>`;
    };
    const continuous = chosen && typeof document.createElement === "function";
    if (continuous) {
      prepareStreamFile(chosen, 400);
      streamItems = buildStreamItems(streamFiles(files), bookmarks);
    }
    const diffTools = !mobile && chosen ? `<div data-change-walk-slot>${changeWalkBar()}</div>${diffFind ? diffFindBar() : ""}` : "";
    return `${reviewingChanges() ? `<div class="diff-file-cap"><span>${reviewScopeTitle}</span> ${button("Show full diff", "fullDiff")}</div>` :
      scopeNotice ? `<p class="diff-file-cap" role="status">${escape(scopeNotice)}</p>` : ""}${!mobile && commitPicker ? `<label class="file-commit-picker">${icon("merge", "", "arrow.triangle.branch")} ${commitPicker}</label>` : ""}
      ${filesNotice(files.length, chosen)}<div class="files-layout ${chosen ? "file-selected" : ""}${continuous ? " continuous-files" : ""}">
      ${mobile ? chosen ? "" : `<nav class="file-list" aria-label="Changed files">${commitPicker ?
        `<label class="phone-commit-picker">${icon("merge", "", "arrow.triangle.branch")}
          <span aria-hidden="true">${escape(reviewingChanges() ? reviewScopeTitle : commits.find(item => item.sha === commit)?.title ?? allCommits)}</span>
          ${icon("selector")}${commitPicker}</label>` : ""}${visibleFiles.map(phoneFileRow).join("") || emptyFileList()}</nav>` :
        macFilesList(files, visibleFiles, info)}
      ${!mobile && chosen ? '<div class="pane-resize file-list-divider" data-pane-resize="files" role="separator" aria-label="File list width" aria-orientation="vertical" aria-controls="mac-files-pane" tabindex="0"></div>' : ""}
      ${continuous ? `<section class="diff-stream" aria-label="Changed file diffs">
        ${diffTools}
        <div class="diff-stream-body"><div class="diff-stream-sticky" hidden></div>
          <div class="diff-stream-scroll${split ? " split-stream" : ""}" tabindex="0" aria-label="Scroll through file diffs">
            <div class="diff-stream-canvas"></div>${split && !wrap ? splitScrollbars() : ""}
          </div></div></section>`
        : chosen ? `<section>${diffTools}${filePanel(chosen, bookmarks)}</section>` : files.length ? '<p class="muted file-hint">Select a file to see its diff.</p>' : ""}
    </div>`;
  }

  function hasBookmarksToReview() {
    const bookmarks = data.bookmarks ?? [];
    return !bookmarkFilter && bookmarks.length > 0 &&
      (commitFiles ?? data.files ?? []).some(file => bookmarks.includes(file.path));
  }

  function fileStepper() {
    const done = `<button class="review-control" type="button" data-detail="finishFiles"
      title="${hasBookmarksToReview() ? "Opens bookmarked files" : "Back to the pull request"}">Done</button>`;
    if (!path) return `<div class="file-stepper">${done}</div>`;
    const files = scopedFiles();
    const index = files.findIndex((file) => file.path === path);
    if (index < 0) return "";
    const stepping = fileList();
    const marked = new Set(stepping.map((file) => file.path));
    const previous = files.slice(0, index).findLast((file) => marked.has(file.path));
    const next = files.slice(index + 1).find((file) => marked.has(file.path));
    const place = stepping.findIndex((file) => file.path === path);
    const jump = (title, glyph, target) => target ? reviewButton(title,"file",glyph,{value:target.path,hiddenTitle:true}) :
      `<button class="review-control" type="button" aria-label="${title}" disabled>${icon(glyph)}</button>`;
    return `<nav class="file-stepper" aria-label="Changed file navigation">
      ${jump("Previous file","up",previous)}<small>${place < 0 ? "–" : place + 1} of ${stepping.length}</small>${jump("Next file","down",next)}
      <span class="action-divider"></span>${done}</nav>`;
  }

  function outdatedPanel(filePath) {
    if (commit) return "";
    const threads = outdatedThreads(filePath);
    if (!threads.length) return "";
    const unresolved = threads.filter(thread => !thread.resolved).length;
    const count = threads.length;
    const title = `${count} comment${count === 1 ? "" : "s"} on ${mobile ? "changed code" : "code that has since changed"}`;
    const label = escape(title) + (unresolved ? ` <span class="thread-unresolved">· ${unresolved} unresolved</span>` : "");
    if (mobile) {
      return `<button type="button" class="outdated-bar" data-detail="outdated">${icon("bubble")}${label}${icon("chevron")}</button>`;
    }
    if (!outdatedExpanded.has(filePath)) outdatedExpanded.set(filePath, unresolved > 0);
    return `<details class="outdated-strip" data-outdated-path="${escape(filePath)}" ${outdatedExpanded.get(filePath) ? "open" : ""}>
      <summary>${icon("chevron", "", "chevron.right")}${label}</summary>${outdatedCards(threads)}</details>`;
  }

  function outdatedThreads(filePath) {
    return (data?.threads ?? []).filter(thread => thread.path === filePath &&
      thread.subjectType !== "FILE" && (thread.outdated || !thread.line));
  }

  function fileConversation(filePath, draft) {
    if (commit) return "";
    const threads = (data.threads ?? []).filter(thread => thread.path === filePath && thread.subjectType === "FILE");
    const pending = queued.map((comment, index) => comment.path === filePath && comment.subjectType === "FILE"
      ? `<article class="pending-line"><strong>Pending file comment</strong><p>${escape(comment.body)}</p>${button("Remove", "removeLine", index)}</article>` : "");
    const cards = threads.map(thread => renderThread(thread, {inDiff: true, expanded: expandedThreads.has(thread.id)}));
    const controls = draft?.subjectType === "FILE" ? macInlineComposer(draft, queued.length) : "";
    return [...cards, ...pending, controls].join("");
  }

  function outdatedCards(threads, inSheet = false) {
    return threads.map(thread => {
      const hunk = thread.comments?.[0]?.diffHunk;
      return (hunk ? `<pre class="outdated-hunk">${escape(hunk)}</pre>` : "") +
        renderThread(thread, {inDiff: true, inSheet, showOutdated: false, expanded: expandedThreads.has(thread.id)});
    }).join("");
  }

  function outdatedSheet() {
    const threads = commit ? [] : outdatedThreads(outdatedSheetPath);
    if (!threads.length) return "";
    return `<dialog class="review-sheet outdated-sheet" aria-label="Changed since commented">
      <button class="iphone-inline-handle" type="button" tabindex="-1" aria-hidden="true"><span></span></button>
      <header class="iphone-inline-header"><h3>Changed since commented</h3>${button("Done", "outdatedDone")}</header>
      <div class="iphone-inline-scroll"><p class="review-message" role="status" ${message ? "" : "hidden"}>${escape(message)}</p>${outdatedCards(threads, true)}</div></dialog>`;
  }

  const renderedPatches = new WeakMap();
  function effectiveFile(file, result) {
    if (result.status !== "ready") return file;
    let cached = renderedPatches.get(result);
    if (cached?.source !== file) {
      cached = {source: file, shown: {...file, patch: result.patch}};
      renderedPatches.set(result, cached);
    }
    return cached.shown;
  }

  function searchableFiles() {
    return streamFiles().map(file => {
      if (file.patch) return file;
      const result = rebuilt.state(source(), file, {commit});
      return effectiveFile(file, result);
    });
  }

  function streamScope() {
    const pr = source();
    return JSON.stringify([selected, pr.updatedSha, pr.baseRef, commit]);
  }

  function initialStreamPath() {
    const files = streamFiles();
    const remembered = stream.pathFor(streamScope());
    return files.some(item => item.path === remembered) ? remembered : files[0]?.path;
  }

  function prepareStreamFile(file, contextDelay) {
    const folded = isFolded(file.path);
    const kind = filePreviewKind(file, commit);
    const preview = kind === "image" || kind === "markdown" && renderedMarkdown.has(file.path);
    if (!folded && fileContents === undefined && preview) filePreview.select(source(), file);
    else filePreview.select(null);
    if (!folded && fileContents === undefined && !preview) rebuilt.select(source(), file, {commit}, contextDelay);
    else rebuilt.select(null);
    if (contextDelay !== undefined) {
      const readable = !folded && !file.binary && fileContents === undefined && !preview;
      const shown = readable ? effectiveFile(file, rebuilt.state(source(), file, {commit})) : undefined;
      const pr = source();
      const revision = {id: selected, headSha: pr.updatedSha, baseRef: pr.baseRef};
      if (commit && !reviewingChanges()) revision.commit = commit;
      const canRead = revision.id && revision.headSha && revision.baseRef;
      diffContext.select(streamScope(), shown, canRead ? revision : undefined, contextDelay, hideWhitespace);
    }
  }

  function gapMarkup({index, hidden, live, blank, above, below}) {
    if (blank) return '<div class="diff-context-gap" aria-hidden="true"></div>';
    const button = (title, edge, glyph, hiddenTitle = false, symbol) =>
      reviewButton(title, "revealContext", glyph, {value:`${index}:${edge}`, hiddenTitle, disabled: !live, symbol});
    return `<div class="diff-context-gap">${hidden > edgeStep && below ? button(`Show ${edgeStep} more lines below`, "top", "down", true, "arrow.down") : ""}
      ${hidden > edgeStep && above ? button(`Show ${edgeStep} more lines above`, "bottom", "up", true, "arrow.up") : ""}
      ${button(revealLabel(hidden), "", "selector", false, "arrow.up.and.down")}</div>`;
  }

  function buildStreamItems(files, bookmarks) {
    const items = [];
    const scope = streamScope();
    const fontSize = Number(settings.diffFontSize ?? 12);
    const estimate = fontSize * (mobile ? 1.2 : 1.25) + 2;
    for (const file of files) {
      const {path: filePath} = file;
      const kind = filePreviewKind(file, commit);
      const preview = kind === "image" || kind === "markdown" && renderedMarkdown.has(filePath);
      const full = filePath === path && fileContents !== undefined;
      const recovered = effectiveFile(file, rebuilt.state(source(), file, {commit}));
      const folded = isFolded(filePath);
      items.push({key:headerKey(filePath), path:filePath, height:mobile ? 40 : 31, render:() => filePanel(file, bookmarks, "header")});
      const fileNotes = !commit && (data.threads?.some(thread => thread.path === filePath && thread.subjectType === "FILE") ||
        queued.some(comment => comment.path === filePath && comment.subjectType === "FILE") ||
        filePath === path && inlineTarget?.subjectType === "FILE");
      if (folded || full || preview || file.binary || !recovered.patch || onlyWhitespace(recovered)) {
        const previewHeight = kind === "image" ? (mobile ? 360 : 420) : (mobile ? 480 : 560);
        if (!folded || startsFolded(file) || fileNotes) items.push({key:JSON.stringify([filePath,"body"]), path:filePath,
          height:folded ? 34 : preview ? previewHeight : 75,
          image:!folded && !full && kind === "image" ? file : undefined,
          render:() => filePanel(file, bookmarks, "body")});
        continue;
      }
      if (file.previousPath || fileNotes || (!mobile && !commit && outdatedThreads(filePath).length)) {
        items.push({key:JSON.stringify([filePath,"intro"]), path:filePath, height:36, render:() => filePanel(file, bookmarks, "intro")});
      }
      const context = diffContext.state(scope, recovered, hideWhitespace);
      const rows = patchRows(recovered, split, hideWhitespace);
      const gapKey = index => JSON.stringify([filePath, "gap", index]);
      for (const section of contextSections(recovered, rows, context, hideWhitespace)) {
        if (section.gap) {
          items.push({key:gapKey(section.gap.index), path:filePath, height:mobile ? 22 : fontSize + 10, render:() => gapMarkup(section.gap)});
          continue;
        }
        for (let start = 0; start < section.rows.length; start += rowsPerChunk) {
          const chunk = section.rows.slice(start, start + rowsPerChunk);
          const ids = new Set(chunk.flatMap(pair => pair.filter(Boolean).map(line => line.id)));
          const key = start === 0 && section.anchor != null ? gapKey(section.anchor) :
            JSON.stringify([filePath, "rows", chunk[0].find(Boolean).id]);
          items.push({key, path:filePath, rows:ids,
            height:chunk.length * estimate, render:() => filePanel(file, bookmarks, "rows", chunk, context?.expansion?.lines)});
        }
      }
    }
    return items;
  }

  function revealFileRow() {
    const fileRow = !mobile && fileListButton(path);
    const rows = fileRow && fileRow.closest(".mac-file-rows");
    if (!rows) return;
    const row = fileRow.getBoundingClientRect();
    const list = rows.getBoundingClientRect();
    rows.scrollTop += row.top - list.top - (list.height - row.height) / 2;
    fileListState.scroll = rows.scrollTop;
  }

  function updateStreamFile(next, sticky) {
    if (tab !== "files" || !next) return;
    const changed = next !== path;
    if (changed) {
      switchFile(next);
      element.querySelectorAll(".file-list [data-detail=file]").forEach(row => {
        row.setAttribute("aria-current", String(row.dataset.value === path));
      });
      revealFileRow();
      const navigation = element.querySelector(".phone-navigation");
      if (navigation) navigation.outerHTML = phoneNavigation(source(), false);
      element.querySelector(".phone-diff-menu")?.remove();
      const outdated = element.querySelector(".phone-outdated-slot");
      if (outdated) outdated.innerHTML = outdatedPanel(path);
      const stepper = element.querySelector(".file-stepper");
      if (stepper) stepper.outerHTML = fileStepper();
      const changes = element.querySelector("[data-change-walk-slot]");
      if (changes) changes.innerHTML = changeWalkBar();
      const scope = streamScope();
      streamTimer = setTimeout(() => {
        const file = tab === "files" && path === next && streamScope() === scope &&
          scopedFiles().find(item => item.path === next);
        if (!file) return;
        const beforeRebuild = rebuilt.state(source(), file, {commit});
        const beforePreview = filePreview.state(source(), file);
        prepareStreamFile(file, 0);
        if (beforeRebuild !== rebuilt.state(source(), file, {commit}) ||
            beforePreview !== filePreview.state(source(), file)) render();
      }, 400);
    }
    const overlay = element.querySelector(".diff-stream-sticky");
    if (overlay) {
      if (overlay.dataset.streamFile !== next || !overlay.innerHTML) {
        const file = scopedFiles().find(item => item.path === next);
        overlay.dataset.streamFile = next;
        overlay.innerHTML = file ? filePanel(file, data.bookmarks ?? [], "header") : "";
      }
      overlay.hidden = !sticky;
    }
  }

  function onlyWhitespace(file) {
    return patchState(file, hideWhitespace) === "whitespace";
  }

  function fileDiffTools(file) {
    const folded = isFolded(file.path);
    const contents = file.path === path ? fileContents : undefined;
    const kind = filePreviewKind(file, commit);
    const showingPreview = !folded && contents === undefined && (kind === "image" || kind === "markdown" && renderedMarkdown.has(file.path));
    const highlightsSyntax = settings.syntaxHighlightingEnabled !== false;
    return `
      ${mobile && !folded && kind === "markdown" ? markdownPreviewButton(showingPreview) : ""}
      ${!mobile ? reviewButton(split ? "Unified" : "Split", "split", split ? "unified" : "split") : ""}
      ${!mobile && kind !== "image" ? reviewButton("Find in diff", "find", "search") : ""}
      ${reviewButton(`${wrap ? "✓ " : ""}Wrap long lines`, "wrap", "")}
      ${reviewButton(`${hideWhitespace ? "" : "✓ "}${mobile ? "Show whitespace-only changes" : "Show whitespace changes"}`, "whitespace", "")}
      ${!mobile ? reviewButton("Syntax highlighting", "syntaxHighlighting", highlightsSyntax ? "done" : "", {pressed:highlightsSyntax}) : ""}
      ${reviewButton("Larger", "codeSize", "", {value:"1"})}
      ${reviewButton("Smaller", "codeSize", "", {value:"-1"})}
      ${!file.binary && kind !== "image" && !showingPreview ? reviewButton(contents === undefined ? "Full file" : "Show diff", "fileContents", "files", {value:file.path}) : ""}
      ${reviewButton("Open in browser", "browse", "external")}`;
  }

  function markdownPreviewButton(rendered) {
    const title = rendered ? "Show the diff" : mobile ? "Show rendered, before and after" : "Rendered markdown";
    return reviewButton(title, "toggleMarkdownPreview", "files", {hiddenTitle: !mobile, symbol: rendered ? "doc.plaintext" : "doc.richtext"});
  }

  function filePanel(file, bookmarks, part = "all", rows, context) {
    const highlightsSyntax = settings.syntaxHighlightingEnabled !== false;
    const folded = isFolded(file.path);
    const contents = file.path === path ? fileContents : undefined;
    const kind = filePreviewKind(file, commit);
    const showingPreview = !folded && contents === undefined && (kind === "image" || kind === "markdown" && renderedMarkdown.has(file.path));
    if (part === "all") prepareStreamFile(file);
    const preview = showingPreview && (part === "body" || part === "all")
      ? renderFilePreview(source(), file, kind, filePreview.state(source(), file)) : null;
    const result = rebuilt.state(source(), file, {commit});
    const shown = effectiveFile(file, result);
    let unavailable;
    if (file.binary) {
      unavailable = `<div class="binary-diff">
        <h4>${mobile ? "No diff to show" : "Binary file"}</h4>
        <p class="muted">${mobile ? "This file is binary, or too large to diff here." : "MergeRight can’t render this file inline — the web view can."}</p>
        ${reviewButton("Open in browser", mobile ? "browse" : "browseFiles", "external")}
      </div>`;
    } else if (onlyWhitespace(shown)) {
      unavailable = '<div class="diff-placeholder"><h4>Only whitespace changed</h4><p class="muted">Every change in this file is whitespace, which is hidden.</p></div>';
    } else if (!shown.patch) {
      if (result.status === "loading") unavailable = '<p class="muted" role="status">Loading diff…</p>';
      else if (result.status === "error") unavailable = `<p class="error">${escape(result.error)} ${button("Retry", "retryPatch", file.path)}</p>`;
      else {
        const reason = file.status === "renamed" && !(file.additions || file.deletions)
          ? "Renamed with no content change" : file.additions || file.deletions ? "Diff unavailable" : "No diff available";
        unavailable = `<p class="muted">${reason}</p>`;
      }
    }
    const marked = bookmarks.includes(file.path);
    const header = `<header class="file-heading"${file.status === "removed" ? ' data-removed' : ""}>${reviewButton(folded ? "Expand file" : "Collapse file","foldFile",folded ? "chevron" : "down",{hiddenTitle:true})}
        <h3 title="${escape(file.path)}">${mobile ? `<bdi>${escape(file.path)}</bdi>` : escape(file.path)}</h3>${mobile ? "" : fileStatusBadge(file.status)}${diffStats(file, true)}
        ${!commit ? reviewButton("Comment on file", "fileComment", "bubble", {value:file.path, hiddenTitle:true}) : ""}
        ${!mobile && !folded && kind === "markdown" ? markdownPreviewButton(showingPreview) : ""}
        ${reviewButton(marked ? "Remove bookmark" : "Bookmark", "bookmark", "bookmark", {kind:"file-bookmark",value:file.path,hiddenTitle:true,pressed:marked,symbol:marked ? "bookmark.fill" : "bookmark"})}</header>`;
    if (part === "header") return header;
    const draft = file.path === path ? inlineTarget : !mobile ? inlineDrafts.get(inlineKey(file.path)) : undefined;
    const intro = `${file.previousPath ? `<p class="muted">Renamed from ${escape(file.previousPath)}</p>` : ""}${fileConversation(file.path, draft)}
      ${!mobile && !folded && contents === undefined && !showingPreview ? outdatedPanel(file.path) : ""}`;
    if (part === "intro") return `<section class="file-panel">${intro}</section>`;
    const size = Number(file.additions ?? 0) + Number(file.deletions ?? 0);
    const body = folded ? startsFolded(file) ? `<div class="folded-note"><span>${file.status === "removed" ? "Deleted file" : mobile ?
        `Large diff · ${size} lines` : `Large diff — ${size.toLocaleString("en-US")} changed lines`}</span>${button("Show diff", "foldFile")}</div>` : ""
      : contents === undefined ? preview ?? unavailable ?? patchView(shown, data.threads ?? [], split, wrap, highlightsSyntax, hideWhitespace, {
        target: draft?.subjectType === "FILE" ? undefined : draft, queued, mobile, allowsComments: !commit, inlineError: message, expandedThreads, rows, context, renderThread, annotations: annotationsFor(shown),
      }) : `<pre class="patch full-file"><code>${highlightsSyntax ? highlightFile(contents, file.path) : escape(contents)}</code></pre>`;
    return `<section class="file-panel">${part === "all" ? header : ""}${part === "all" || part === "body" ? intro : ""}${body}</section>`;
  }

  function visiblePreviewKind() {
    const file = scopedFiles().find(item => item.path === path);
    const kind = filePreviewKind(file, commit);
    return kind === "markdown" && !renderedMarkdown.has(path) ? null : kind;
  }

  function diffFindBar() {
    const title = mobile ? "Find in changes" : "Find in diff";
    return `<div class="diff-find" role="search" aria-label="Search changed lines">${icon("search")}
      <input type="search" aria-label="Find in diff" data-diff-find value="${escape(diffSearch.query)}" placeholder="${title}" autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="search">
      <span class="diff-find-count" role="status"></span>
      ${reviewButton("Previous match", "diffStep", "up", { value: -1, hiddenTitle: true })}
      ${reviewButton("Next match", "diffStep", "down", { value: 1, hiddenTitle: true })}
      ${mobile ? reviewButton("Close find", "closeFind", "cross", { hiddenTitle: true, symbol:"xmark.circle.fill" }) : reviewButton("Done", "closeFind", "")}</div>`;
  }

  function changeWalkBar() {
    const current = changePosition?.path === path && fileContents === undefined ? changePosition : undefined;
    const where = reviewingChanges() ? "comparison" : commit ? "commit" : "pull request";
    const index = current?.ids ? `${current.index + 1} of ${current.count}` : "";
    const edge = current?.edge ? `${current.edge > 0 ? "Last" : "First"} change in this ${where}` : "";
    const status = current?.waiting ? "Loading changes…" : [index, edge].filter(Boolean).join(" · ");
    const files = streamFiles();
    const count = files.length;
    const currentFile = files.find(file => file.path === path);
    return `<div class="diff-change-walk" aria-label="Change navigation" role="group">
      <span class="diff-file-count">${count} ${count === 1 ? "file" : "files"}</span>
      <span role="status" class="diff-change-status">${status ? escape(status) : ""}</span>
      ${canJumpToThread() ? reviewButton("Next comment", "nextComment", "bubble", {hiddenTitle:true, symbol:"arrow.down.message"}) : ""}
      ${reviewButton("Previous change", "previousChange", "up", {hiddenTitle:true, symbol:"arrow.up.to.line"})}
      ${reviewButton("Next change", "nextChange", "down", {hiddenTitle:true, symbol:"arrow.down.to.line"})}
      ${currentFile ? `<details class="review-more pull-diff-options"><summary aria-label="Diff options">${icon("more", "", "textformat.size")}</summary><div class="review-menu">${fileDiffTools(currentFile)}</div></details>` : ""}</div>`;
  }

  function paintChangeWalk(scroll = false) {
    if (mobile || tab !== "files" || changePosition?.path !== path || !changePosition?.ids) return;
    const ids = new Set(changePosition.ids);
    let anchor;
    for (const node of element.querySelectorAll("[data-diff-line], [data-change-line]")) {
      if (node.closest("[data-stream-file]") && node.closest("[data-stream-file]").dataset.streamFile !== path) continue;
      const id = Number(node.dataset.diffLine ?? node.dataset.changeLine);
      if (!ids.has(id)) continue;
      const row = node.closest(".diff-row") ?? node;
      row.classList.add("current-change");
      if (id === changePosition.ids[0]) anchor ??= row;
    }
    if (scroll && !stream.jump(path, changePosition.ids[0])) anchor?.scrollIntoView({ block: "center", inline: "nearest" });
  }

  function stepChange(direction, arriving = false) {
    if (mobile || tab !== "files" || !path || visiblePreviewKind()) return false;
    const files = new Map(streamFiles().map(file => [file.path, file]));
    const pr = source();
    const position = walkChange([...files.keys()], path, direction, filePath => {
      const file = files.get(filePath);
      if (!file || file.binary || isFolded(filePath)) return;
      const preview = filePreviewKind(file, commit);
      if (preview === "image" || (preview === "markdown" && renderedMarkdown.has(filePath))) return;
      const recovered = rebuilt.state(pr, file, {commit});
      const patch = file.patch || recovered.patch;
      if (patch) {
        const cached = changeGroupCache.get(filePath);
        if (cached?.patch === patch && cached.hideWhitespace === hideWhitespace) return cached;
        const ready = { patch, hideWhitespace, groups: changeGroups(patch, hideWhitespace) };
        changeGroupCache.set(filePath, ready);
        return ready;
      }
      if (recovered.status === "loading" || (recovered.status === "idle" && !commit && pr.updatedSha && pr.baseRef && (file.additions > 0 || file.deletions > 0))) {
        return { waiting: true };
      }
    }, { selected: changePosition, arriving });
    if (!position) return false;
    const crossed = position.path !== path;
    const scroll = scrollPosition();
    if (crossed) {
      switchFile(position.path);
      diffSearch.clearPosition();
    } else if (position.ids || position.waiting) fileContents = undefined;
    changePosition = position;
    changeLanding = position.waiting ? { path, direction, arriving: crossed || arriving } : undefined;
    render();
    restoreScroll(crossed ? scrollPages.get(scrollKey()) ?? 0 : scroll);
    if (crossed) revealFileRow();
    paintChangeWalk(true);
    return true;
  }

  function applyDiffFind() {
    if (!diffFind || tab !== "files" || !path) return;
    diffSearch.update(searchableFiles(), hideWhitespace);
    if (element.querySelector(".diff-stream-scroll")) {
      for (const node of element.querySelectorAll(".diff-stream-item")) diffSearch.paint(node, node.dataset.streamFile);
    } else diffSearch.paint(element, path);
    const count = element.querySelector(".diff-find-count");
    if (count) count.textContent = diffSearch.summary();
  }

  function stepDiffFind(direction) {
    if (!diffFind || tab !== "files" || !path) return false;
    if (!diffSearch.query) return true;
    diffSearch.update(searchableFiles(), hideWhitespace);
    const match = diffSearch.step(path, direction);
    if (!match) return true;
    const previewed = !commit && renderedMarkdown.delete(match.path);
    if (match.path !== path || isFolded(path) || fileContents !== undefined || previewed) {
      switchFile(match.path);
      fileFolds.set(match.path, false);
      render();
      restoreScroll(scrollPages.get(scrollKey()) ?? 0);
      revealFileRow();
    } else applyDiffFind();
    if (!stream.jump(match.path, match.row)) element.querySelector(".diff-match.current-match")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    return true;
  }

  function closeDiffFind() {
    if (!diffFind || tab !== "files" || !path) return false;
    command("closeFind");
    return true;
  }

  function hasFailingChecks(pr) {
    return failingCheck.test(pr.checks ?? "") || data?.checks?.some(check => failingCheck.test(checkState(check)));
  }

  function checkCounts(checks) {
    const counts = [
      ["failing", failingCheck], ["passing", /^(success|passed)$/i],
      ["running", runningCheck], ["cancelled", /^(cancelled|canceled)$/i],
      ["skipped", /^(skipped|stale|neutral)$/i],
    ];
    return counts.map(([name, pattern]) => [checks.filter(check => pattern.test(checkState(check))).length, name])
      .filter(([count]) => count).map(([count, name]) => `${count} ${name}`).join(" · ");
  }

  function phoneFailureCard() {
    const checks = data.checks ?? [];
    const counts = [
      ["failing", failingCheck], ["running", runningCheck], ["passed", /^(success|passed)$/i],
    ].map(([name, pattern]) => [checks.filter(check => pattern.test(checkState(check))).length, name])
      .filter(([count]) => count).map(([count, name]) => `${count} ${name}`);
    if (!counts.length) counts.push(checks.length ? `${checks.length} finished` : "Failing");
    if (data.checkCount > checks.length) counts.push("more not fetched");
    return `<section class="review-block conversation-card phone-failures"><h3>Why it failed</h3>
      <div data-phone-failure-rows>${phoneFailureRows()}</div>
      <button class="verdict-row" type="button" data-detail="tab" data-value="checks">
        <span>All checks · ${escape(counts.join(", "))}</span>${icon("chevron")}</button>
    </section>`;
  }

  function failureText(report) {
    return report?.excerpt?.join("\n") ?? "";
  }

  function failureExcerpt(report) {
    const text = failureText(report);
    return text ? `<pre class="check-log">
${escape(text)}</pre>` : "";
  }

  function phoneFailureRows() {
    const failures = fileIndicators.failureState();
    if (!failures || failures.loading) {
      if ((data?.checks ?? []).some(check => failingCheck.test(checkState(check)))) {
        return '<p class="muted">Reading logs…</p>';
      }
    }
    return failures?.value.map(report => {
      const opened = toggledFailures.has(`phone:${report.checkId}`);
      const link = report.logUrl ? externalLink("Open run", report.logUrl) : "";
      return `<article class="phone-failure">
        <strong>${escape(report.headline)}</strong>
        <div class="failure-meta"><small class="muted">${icon("failureCheck", "", "xmark.octagon.fill")} ${escape(report.checkName)}</small>${failureChip(report)}</div>
        ${opened ? failureExcerpt(report) : ""}
        ${failureText(report) || link ? `<div class="failure-actions">
          ${failureText(report) ? `${failureToggle(opened ? "Hide log" : "Show log", report.checkId, opened)}
            <button class="secondary" type="button" data-detail="copyFailure" data-value="${escape(report.checkId)}">${icon("relatedIssues", "", "doc.on.doc")}Copy</button>` : ""}
          ${link}</div>` : ""}
        </article>`;
    }).join("") || '<p class="muted">No log excerpts are available.</p>';
  }

  function failureToggle(title, id, expanded) {
    return `<button type="button" class="secondary" data-detail="toggleFailure" data-value="${escape(id)}" aria-expanded="${expanded}">${title}</button>`;
  }

  function checksPanel() {
    return `<p class="muted check-provenance">CI on the pull request head. GitHub may check a separate test merge revision.</p>
      <div data-check-panel>${checkRows()}</div>`;
  }

  function refreshCheckDurations() {
    if (visibleTab() !== "checks") return;
    const now = Date.now();
    for (const duration of element.querySelectorAll("[data-check-started-at]")) {
      const text = elapsedCheckDuration(Number(duration.dataset.checkStartedAt), now);
      if (duration.textContent !== text) duration.textContent = text;
    }
  }

  function checkRunLink(item, className, symbol) {
    try {
      const url = new URL(item.url || item.detailsUrl);
      if (url.protocol === "https:" && !url.username && !url.password) {
        return `<a class="${className}" href="${escape(url.href)}" data-external aria-label="Open ${escape(item.name)} in browser">
          ${icon("external", "", symbol)}</a>`;
      }
    } catch { /* Some reported checks have no provider page. */ }
    return "";
  }

  function checkProvenance(item) {
    if (!item.kind) return "";
    return [item.kind === "statusContext" ? "Commit status" : "Check run",
      item.producer, item.required === true ? "Required" : item.required === false ? "Optional" : ""]
      .filter(Boolean).join(" · ");
  }

  function checkDetailsToggle(check, className, content) {
    if (check.kind !== "checkRun" && !check.databaseId) return `<div class="${className}">${content}</div>`;
    const expanded = expandedCheckDetails.has(diagnosticKey(source(), check));
    return `<button type="button" class="${className} check-details-toggle" data-detail="toggleCheckDetails"
      data-value="${escape(check.id)}" aria-expanded="${expanded}"
      aria-label="Check details for ${escape(check.name)}: ${escape(label(checkState(check)))}">
      ${content}${icon(expanded ? "down" : "chevron", "check-disclosure")}</button>`;
  }

  function diagnosticsPanel(check) {
    if (!expandedCheckDetails.has(diagnosticKey(source(), check))) return "";
    const state = diagnosticFor(check.id);
    const load = button(state?.error ? "Retry" : "Refresh", "checkDiagnostics", check.id, "check-details-action");
    if (!state?.value) return `<section class="check-diagnostics" aria-label="Check details">
      ${state?.loading ? '<p class="muted" role="status">Loading check details…</p>' :
        state?.error ? `<p class="muted">${escape(state.error)}</p>${load}` :
        '<p class="muted">Check details are unavailable for this revision.</p>'}</section>`;
    const result = state.value;
    const annotations = result.annotations ?? [];
    const list = annotations.map((item, index) => {
      const where = annotationText(item);
      const destination = annotationTarget(item)
        ? button(where, "jumpAnnotation", JSON.stringify([check.id, index]))
        : `<span>${escape(where)} <small class="muted">· Outside the loaded diff</small></span>`;
      return `<li>${destination}<small>${escape(label(item.level))}</small><p>${escape(item.message)}</p></li>`;
    }).join("");
    return `<section class="check-diagnostics" aria-label="Check details">
      ${list ? `<ul>${list}</ul>` : result.annotationError ? "" : '<p class="muted">GitHub returned no annotations.</p>'}
      ${result.annotationError ? `<p class="muted">${escape(result.annotationError)}</p>` : ""}
      ${result.annotationsTruncated ? '<p class="muted">More annotations are available on GitHub.</p>' : ""}
      ${result.rerunError ? `<p class="muted">${escape(result.rerunError)}</p>` : ""}
      <div class="activity-actions">${result.canRerun ? button("Re-run job and dependents…", "rerunVerifiedJob", check.id) : ""}
        ${load}</div>
    </section>`;
  }

  function phoneCheckRow(item) {
    const state = checkState(item);
    const appearance = failingCheck.test(state) ? ["negative", "failureCheck", "xmark.octagon.fill"]
      : runningCheck.test(state) ? ["pending", "clock", "clock"]
      : /^(success|passed)$/i.test(state) ? ["positive", "successCheck", "checkmark.circle.fill"]
      : /^(cancelled|canceled|stale)$/i.test(state) ? ["muted", "slashCircle", "slash.circle"]
      : /^(skipped|neutral)$/i.test(state) ? ["muted", "minusCircle", "minus.circle"]
      : ["muted", "circle", "circle"];
    const [tone, glyph, symbol] = appearance;
    const { text: duration, clock = "" } = checkDuration(item, true);
    const workflow = item.workflow && item.workflow !== item.name ? item.workflow :
      item.appName || (item.producer === "github-actions" ? "GitHub Actions" : item.producer) ||
      (!item.kind && item.actionsJob ? "GitHub Actions" : "");
    const provenance = item.kind === "checkRun" && item.producer === "github-actions" &&
      item.required == null && workflow ? "" : checkProvenance(item);
    const heading = `<span class="phone-check-status ${tone}" role="img" aria-label="${escape(label(state))}">${icon(glyph, "", symbol)}</span>
      <span class="phone-check-text"><span>${escape(item.name)}</span>
        ${workflow || duration ? `<small>${workflow ? `<span>${escape(workflow)}</span>` : ""}${duration ? `<span${clock}>${duration}</span>` : ""}</small>` : ""}
        ${provenance ? `<small>${escape(provenance)}</small>` : ""}</span>`;
    return `<article class="phone-check-row">
      <div class="check-row-header">${checkDetailsToggle(item, "phone-check-heading", heading)}
        ${checkRunLink(item, "phone-check-link", "arrow.up.forward.app")}</div>
      ${diagnosticsPanel(item)}</article>`;
  }

  function phoneChecks(checks, truncated) {
    const groups = new Map([["Failing", []], ["Running", []], ["Finished", []]]);
    for (const item of checks) {
      const state = checkState(item);
      groups.get(failingCheck.test(state) ? "Failing" : runningCheck.test(state) ? "Running" : "Finished").push(item);
    }
    return `<div class="phone-checks">${truncated}${[...groups].filter(([, items]) => items.length).map(([title, items]) =>
      `<section class="phone-check-group"><h3>${title}</h3><div class="phone-check-list">${items.map(phoneCheckRow).join("")}</div></section>`
    ).join("")}</div>`;
  }

  function checkRows() {
    const checks = data.checks ?? [];
    const truncated = data.checkCount > checks.length
      ? `<p class="muted">Showing ${checks.length} of ${data.checkCount} checks.</p>` : "";
    if (!checks.length) {
      const noResults = mobile && source().checks && source().checks !== "none"
        ? "No check runs were returned for this commit." : "This repository runs no checks on pull requests.";
      return truncated || `<p class="muted">${escape(data.errors?.checks ?? noResults)}</p>`;
    }
    if (mobile) return phoneChecks(checks, truncated);
    const failures = fileIndicators.failureState();
    const reports = new Map(failures?.value.map(report => [String(report.checkId), report]));
    const stateWeight = state => failingCheck.test(state) ? 0 : runningCheck.test(state) ? 1 :
      /^(cancelled|canceled|stale)$/i.test(state) ? 2 : /^(skipped|neutral)$/i.test(state) ? 3 : 4;
    const groups = new Map();
    for (const check of checks) {
      const group = check.workflow || check.appName || "Checks";
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(check);
    }
    const groupWeight = items => Number(!items.some(item => failingCheck.test(checkState(item))));
    const groupOrder = [...groups].sort(([a, left], [b, right]) =>
      groupWeight(left) - groupWeight(right) || a.localeCompare(b));
    const checkRow = (item) => {
      const state = checkState(item);
      const failed = failingCheck.test(state);
      const running = runningCheck.test(state);
      const report = reports.get(String(item.id));
      const expandable = failed || report;
      const shown = expandable && !toggledFailures.has(`checks:${item.id}`);
      const { text: duration = "", clock = "" } = checkDuration(item);
      const url = report?.logUrl ?? item.url ?? item.detailsUrl;
      const logLink = url ? externalLink("Open full log", url) : "";
      const passed = /^(success|passed)$/i.test(state);
      const appearance = failed ? ["negative", "failureCheck", "xmark.octagon.fill"]
        : running ? ["pending", "dottedCircle", "circle.dotted"]
        : passed ? ["positive", "successCheck", "checkmark.circle.fill"]
        : /^(cancelled|canceled)$/i.test(state) ? ["muted", "slashCircle", "slash.circle"]
        : ["muted", "minusCircle", "minus.circle"];
      const [tone, glyph, symbol] = appearance;
      const heading = `<span class="check-status ${tone}" role="img" aria-label="${escape(label(state))}">${icon(glyph, "", symbol)}</span>
        <span class="check-name">${escape(item.name)}</span>${report?.stepName ? `<small class="check-step">${escape(report.stepName)}</small>` : ""}
        ${checkProvenance(item) ? `<small class="check-provenance">${escape(checkProvenance(item))}</small>` : ""}
        <small class="check-duration"${clock}>${duration}</small>`;
      return `<article class="check-record">
        <div class="check-row-header">${expandable ? `<button type="button" class="check-heading" data-detail="toggleFailure" data-value="${escape(item.id)}"
          aria-expanded="${Boolean(shown)}" aria-label="${shown ? "Hide" : "View"} log for ${escape(item.name)}">
          ${heading}${icon(shown ? "down" : "chevron", "check-disclosure")}</button>
          ${item.kind === "checkRun" || item.databaseId ? checkDetailsToggle(item, "check-details-action", "Details") : ""}` :
          checkDetailsToggle(item, "check-heading", heading)}
          ${checkRunLink(item, "check-run-link", "arrow.up.forward.square")}</div>
        ${shown ? `<div class="check-report">${report ? `<div class="check-report-title"><strong>${escape(report.headline)}</strong>
          ${failureChip(report)}</div>${failureExcerpt(report)}
          <div class="failure-actions">${failureText(report) ? `<button type="button" class="check-copy" data-detail="copyFailure"
            data-value="${escape(item.id)}">${icon("files", "", "doc.on.doc")}Copy excerpt</button>` : ""}
          ${logLink}</div>` : `<small class="muted">${!failures || failures.loading ? "Reading logs…" : "No log excerpt could be extracted for this check."}</small>
          ${logLink}`}</div>` : ""}${diagnosticsPanel(item)}</article>`;
    };
    const suspect = [...reports.values()].filter(({category}) => category === "timeout" || category === "infrastructure").length;
    const hint = !suspect ? "" : suspect === reports.size ? "All failures look like infrastructure or timeouts — a re-run may be enough"
      : `${suspect} of ${reports.size} failures look infrastructural`;
    const pr = source();
    const failedRollup = hasFailingChecks(pr);
    const runningRollup = hasRunningChecks(pr);
    return truncated + `<p class="check-summary">
      <span class="${failedRollup ? "negative" : runningRollup ? "pending" : "positive"}">${failedRollup ? icon("failureCheck", "", "xmark.octagon.fill")
        : runningRollup ? icon("clock") : icon("successCheck", "", "checkmark.circle.fill")}</span>
      ${checkCounts(checks) || "No results yet"}${hint ? `<small>${escape(hint)}</small>` : ""}</p>` + groupOrder.map(([title, items]) => {
      const ordered = [...items].sort((a, b) => stateWeight(checkState(a)) - stateWeight(checkState(b)) || (a.name ?? "").localeCompare(b.name ?? ""));
      return `<section class="review-block check-group"><h3>${escape(title)}</h3><div class="check-list">${ordered.map(checkRow).join("")}</div></section>`;
    }).join("");
  }

  function reviewersPanel() {
    const roster = currentRoster();
    return `<section class="reviewer-list">
      <div class="reviewer-list-group">${roster.map(person => {
        const status = reviewerStatuses[person.status];
        return `<div class="reviewer-list-row">${reviewerAvatar(person)}<div><span>${escape(person.name)}</span>
          <small class="${status.tone}">${status.label}${person.asCodeOwner ? " · Code owner" : ""}</small></div>
          ${status.ask ? button("Ask again", "askReviewer", person.login) : ""}</div>`;
      }).join("") || '<p class="muted">Nobody has been asked yet.</p>'}</div>
      ${roster.length ? `<p class="reviewer-list-footer">${escape(reviewerSummary(roster, source().draft))}</p>` : ""}
      ${conversationControl("reviewers")}
      <div class="reviewer-list-group">${reviewButton("Add reviewer", "openReviewerPicker", "personPlus")}</div></section>`;
  }

  function reviewerTrigger(target) {
    if (!target) return element.querySelector('[data-detail="openReviewerPicker"]');
    return [...element.querySelectorAll('[data-detail="askReviewer"]')].find(control => control.dataset.value === target);
  }

  async function requestReviewer(id, fields, target) {
    if (id !== selected || busy) return;
    busy = true;
    showMessage("");
    try {
      await write("requestReview", fields);
    } catch (cause) {
      if (id === selected) showMessage(String(cause));
    } finally {
      busy = false;
      if (id === selected && document.activeElement === document.body) {
        (reviewerTrigger(target) ?? reviewerTrigger())?.focus({preventScroll:true});
      }
    }
  }

  function panel() {
    if (!data) return "";
    switch (visibleTab()) {
      case "files": return filesPanel();
      case "checks": return checksPanel();
      case "reviewers": return reviewersPanel();
      case "ticket": return ticketSlot;
      case "stack": return stackSection();
      default: return conversation();
    }
  }

  async function write(kind, fields, { reload = true } = {}) {
    const id = selected;
    if (kind === "review" && fields.comments) {
      const pr = source();
      if (fields.comments.some(({ revision }) => revision &&
        (revision.head !== pr.updatedSha || revision.base !== pr.baseRef))) {
        throw new Error("The pull request revision changed. Remove and re-add any queued comments on the previous diff.");
      }
      fields = { ...fields, comments: fields.comments.map(({ revision, ...comment }) => comment) };
    }
    if (kind === "review" || kind === "inlineComment") {
      const pr = source();
      if (pr.updatedSha) fields = { ...fields, head: pr.updatedSha, base: pr.baseRef };
    }
    const result = await engine("write", { id, kind, ...fields });
    if (id !== selected) return result;
    if (reload) {
      await onUpdate();
      // Held approvals haven't changed the pull request yet; move on while Undo is available.
      if (id === selected && !result?.approval) await load();
    }
    return result;
  }

  function authoredByViewer(pr) {
    const author = login(pr.author).toLowerCase();
    return pr.mine || data?.ranked?.mine || viewerLogins.some(viewer => viewer.toLowerCase() === author);
  }

  async function confirmPullRequestAction(options, trigger) {
    const id = selected;
    const generation = request;
    const pr = source();
    const isCurrent = () => {
      const current = source();
      return id === selected && generation === request && trigger?.isConnected !== false &&
        current.updatedSha === pr.updatedSha && current.baseRef === pr.baseRef &&
        current.state === pr.state && current.draft === pr.draft;
    };
    if (!mobile) return confirmWithControls(loadPilot, { ...options, trigger }, isCurrent);

    const anchor = element.querySelector(options.destructive ? ".pr-action-menu > summary" : ".phone-actions .review-actions-row")
      ?? trigger;
    const bounds = anchor?.getBoundingClientRect?.();
    const phoneOptions = { ...options, trigger, presentation: "mobile", dismissOnOutside: true };
    if (!bounds?.height) return confirmWithControls(loadPilot, phoneOptions, isCurrent);

    // More actions has room to its left; other actions anchor above the action row.
    const beside = options.destructive && bounds.left > 210;
    const container = document.createElement("div");
    container.className = beside ? "phone-pr-prompt phone-pr-prompt-beside" : "phone-pr-prompt";
    container.style.setProperty("--pr-prompt-x", `${bounds.left}px`);
    container.style.setProperty("--pr-prompt-y", `${beside ? bounds.top + bounds.height / 2 : bounds.top}px`);
    document.body.append(container);
    try {
      return await confirmWithControls(loadPilot, { ...phoneOptions, container }, isCurrent);
    } finally {
      container.remove();
    }
  }

  function showMessage(text) {
    message = text;
    const target = element.querySelector(".iphone-inline-sheet .iphone-inline-error")
      ?? element.querySelector(".outdated-sheet[open] .review-message")
      ?? element.querySelector(":is(.review-composer, .merge-confirmation) .composer-message")
      ?? element.querySelector(".review-message");
    if (target) {
      target.textContent = text;
      target.hidden = !text;
    }
  }

  async function run(control, operation, restoreFocus = false) {
    if (busy) return;
    busy = true;
    if (control) control.disabled = true;
    showMessage("");
    try {
      await operation();
    } catch (cause) {
      showMessage(String(cause));
    } finally {
      if (control) control.disabled = false;
      busy = false;
      if (restoreFocus && control.isConnected && document.activeElement === document.body) {
        control.focus({preventScroll:true});
      }
    }
  }

  function scrollPosition() { return element.querySelector(".review-content")?.scrollTop ?? 0; }
  function restoreScroll(position) {
    const content = element.querySelector(".review-content");
    if (content) content.scrollTop = position;
  }
  function scrollKey() { return tab === "files" ? JSON.stringify(["files", commit, path, bookmarkFilter]) : visibleTab(); }

  function phoneRoute() {
    if (!mobile || !selected || !data) return;
    const {updatedSha: head, baseRef: base} = source();
    return {id: selected, head, base, tab, previousPage, commit, commitFiles, path, bookmarkFilter,
      descriptionExpanded, quietStatus, position: scrollPosition(), pages: [...scrollPages], folds: [...fileFolds]};
  }

  function inlineKey(filePath) { return JSON.stringify([commit, filePath]); }

  function switchFile(next) {
    if (next !== path) {
      clearTimeout(streamTimer);
      diffContext.select();
      rebuilt.select(null);
    }
    scrollPages.set(scrollKey(), scrollPosition());
    if (path) {
      if (inlineTarget?.path === path) inlineDrafts.set(inlineKey(path), inlineTarget);
      else inlineDrafts.delete(inlineKey(path));
    }
    path = next;
    changePosition = undefined;
    changeLanding = undefined;
    lastCommentAnchor = undefined;
    outdatedSheetPath = undefined;
    if (path) scopePaths.set(commit ?? "", path);
    inlineTarget = next ? inlineDrafts.get(inlineKey(next)) : undefined;
    fileContents = undefined;
    diffMenuVisible = false;
  }

  function changeTab(next) {
    if (next !== tab) reviewerPicker.close();
    if (loading) scopeRequest++;
    scrollPages.set(scrollKey(), scrollPosition());
    if (tab === "conversation" || tab === "ticket") previousPage = tab;
    tab = next;
    if (!mobile) {
      rememberedTabs.set(selected, tab);
      if (tab === "files" && !path) path = initialStreamPath();
    }
  }

  async function approve(summary = drafts.get(selected)?.summary) {
    if (!canReview(source()) || !isOpen(source())) return;
    const id = selected;
    const sent = { summary, lines: [...queued] };
    const result = await write("review", { event:"APPROVE", body:sent.summary, comments:sent.lines, head:source().updatedSha });
    composer = undefined;
    if (!result?.approval) resetDraft(id);
    if (id === selected) render();
    // The approval waits behind Undo. Keep the draft until it is really sent, so Undo or a
    // failed send leaves the summary and line comments in place.
    // Move on while Undo shows; Undo brings the pull request back.
    if (result?.approval) void onApprovalHeld?.(id);
    if (result?.approval) void engine("awaitApproval", { approval: result.approval }).then(outcome => {
      if (outcome === "cancelled") void onApprovalUndone?.(id);
      if (outcome !== "sent") return;
      clearSentDraft(id, sent);
      if (id === selected) render();
    }, () => {});
  }

  async function command(action, value, extend = false, trigger) {
    const id = selected;
    const generation = request;
    const position = scrollPosition();
    let moved = false;
    let jumpFile;
    switch (action) {
      case "back": return onClose();
      case "reload":
        resynced = undefined;
        return load();
      case "fullDiff": return selectDiffScope("", path);
      case "failingRun": {
        const failed = data?.checks?.find(item => failingCheck.test(checkState(item)));
        const url = failed?.url || failed?.detailsUrl;
        return url ? engine("openURL", {url}) : engine("openBrowser", {id});
      }
      case "browse": return engine("openBrowser", {id});
      case "browseFiles": {
        if (!source().url) return;
        const url = new URL(source().url);
        url.pathname = url.pathname.replace(/\/$/, "") + "/files";
        return engine("openURL", {url: url.href});
      }
      case "copyFilePath": return engine("copyText", {text:value});
      case "copyLink":
        if (source().url) return engine("copyText", {text:source().url});
        return;
      case "copyBranch": {
        const head = data?.headRef ?? source().headRef;
        if (head) return engine("copyText", {text:head});
        return;
      }
      case "copyTitle": {
        const title = source().title ?? data?.title;
        if (title) return engine("copyText", {text:title});
        return;
      }
      case "approve": return approve();
      case "quoteComment": {
        const draft = drafts.get(id);
        const text = quoteReply(value, mobile ? "" : draft?.comment);
        if (!text || !draft) return;
        if (mobile) {
          composer = "comment";
          draftQuote = text;
          mergeVisible = false;
        } else {
          draft.comment = text;
        }
        break;
      }
      case "compose":
        composer = value || "review";
        draftQuote = "";
        mergeVisible = false;
        break;
      case "cancelCompose":
        composer = undefined;
        mergeVisible = false;
        break;
      case "description": descriptionExpanded = !descriptionExpanded; break;
      case "resolvedConversation": showingResolved = !showingResolved; break;
      case "quiet": quietStatus = !quietStatus; break;
      case "focusFold": focusFolded = !focusFolded; break;
      case "tab":
        changeTab(value);
        if (mobile && value === "files") bookmarkFilter = false;
        moved = true;
        break;
      case "backDetail":
        changeTab(previousPage);
        if (mobile) bookmarkFilter = false;
        moved = true;
        break;
      case "file":
        switchFile(value);
        diffSearch.clearPosition();
        moved = true;
        jumpFile = value;
        break;
      case "backFiles":
        switchFile(undefined);
        diffSearch.clearPosition();
        moved = true;
        break;
      case "finishFiles": {
        const reviewBookmarks = hasBookmarksToReview();
        switchFile(undefined);
        if (!reviewBookmarks) tab = previousPage;
        bookmarkFilter = reviewBookmarks;
        diffFind = false;
        diffSearch.setQuery("");
        moved = true;
        break;
      }
      case "openPR": return onSelect(value);
      case "walkStack": {
        if (mobile || tab !== "stack") return;
        const chain = stackItems().map(item => item.id ?? item);
        if (chain.length < 2) return;
        const next = (chain.indexOf(id) + 1) % chain.length;
        return onSelect(chain[next]);
      }
      case "split": return mobile ? undefined : saveReadingPreference("diffLayout", split ? "unified" : "split");
      case "wrap": return saveReadingPreference("wrapLongLines", !wrap);
      case "whitespace": return saveReadingPreference("showWhitespaceChanges", hideWhitespace);
      case "syntaxHighlighting": return saveReadingPreference("syntaxHighlightingEnabled", settings.syntaxHighlightingEnabled === false);
      case "codeSize": {
        const step = Number(value);
        const size = step ? Number(settings.diffFontSize ?? 12) + step : 12;
        return saveReadingPreference("diffFontSize", Math.max(mobile ? 8 : 9, Math.min(mobile ? 18 : 20, size)));
      }
      case "foldFile":
        if (!isFolded(path) && (inlineTarget?.path === path || data.threads?.some(thread =>
          thread.path === path && drafts.get(id)?.replies.get(thread.id)?.body.trim()))) return;
        fileFolds.set(path, !isFolded(path));
        changePosition = undefined;
        changeLanding = undefined;
        break;
      case "diffMenu": diffMenuVisible = !diffMenuVisible; break;
      case "toggleMarkdownPreview": {
        const file = scopedFiles().find(item => item.path === path);
        if (isFolded(path) || filePreviewKind(file, commit) !== "markdown") return;
        if (renderedMarkdown.has(path) && fileContents === undefined) renderedMarkdown.delete(path);
        else renderedMarkdown.add(path);
        fileContents = undefined;
        diffMenuVisible = false;
        diffFind = false;
        diffSearch.clearPosition();
        break;
      }
      case "retryFilePreview": {
        const file = scopedFiles().find(item => item.path === value);
        const pr = source();
        if (tab !== "files" || !filePreviewKind(file, commit) || isFolded(file.path)
            || filePreview.state(pr, file).status !== "error") return;
        if (file.path !== path) {
          switchFile(file.path);
          moved = true;
          jumpFile = file.path;
        }
        filePreview.retry(pr, file);
        break;
      }
      case "find":
        if (!commit && !mobile) renderedMarkdown.clear();
        diffFind = true;
        diffMenuVisible = false;
        break;
      case "closeFind":
        diffFind = false;
        diffSearch.clearPosition();
        break;
      case "diffStep": return stepDiffFind(Number(value));
      case "previousChange": return stepChange(-1);
      case "nextChange": return stepChange(1);
      case "fileScope":
        if (!fileScopes.has(value)) return;
        fileListState.scope = value;
        fileListState.scroll = 0;
        break;
      case "flatFiles":
        fileListState.flat = !fileListState.flat;
        fileListState.scroll = 0;
        break;
      case "fileFolder":
        if (!fileListState.collapsed.delete(value)) fileListState.collapsed.add(value);
        break;
      case "allFolders": {
        if (fileListState.collapsed.size) fileListState.collapsed.clear();
        else for (const row of fileTreeRows(fileList(), fileListState)) {
          if (row.directory) fileListState.collapsed.add(row.directory);
        }
        break;
      }
      case "clearFileFilter":
        fileListState.filter = "";
        fileListState.scroll = 0;
        break;
      case "fileComments": {
        if (mobile || !scopedFiles().some(file => file.path === value)) return;
        switchFile(value);
        fileFolds.set(path, false);
        renderedMarkdown.delete(path);
        diffSearch.clearPosition();
        const target = !commit && commentTargets(searchableFiles().find(file => file.path === path), true)[0];
        if (!commit && !target && outdatedThreads(path).some(thread => !thread.resolved)) outdatedExpanded.set(path, true);
        if (target) lastCommentAnchor = target.key;
        render();
        stream.jump(path, target?.row, target?.side);
        return;
      }
      case "nextComment": {
        if (element.querySelector(".diff-stream-scroll")) {
          const anchors = commentTargets(searchableFiles().find(file => file.path === path));
          if (!anchors.length) return;
          const target = anchors[(anchors.findIndex(anchor => anchor.key === lastCommentAnchor) + 1) % anchors.length];
          lastCommentAnchor = target.key;
          stream.jump(path, target.row, target.side);
          return;
        }
        const anchors = [...element.querySelectorAll(".file-panel .patch > [data-thread-anchor]")];
        if (!anchors.length) return;
        const previous = anchors.findIndex(item => item.dataset.threadAnchor === lastCommentAnchor);
        const next = anchors[(previous + 1) % anchors.length];
        lastCommentAnchor = next.dataset.threadAnchor;
        next.scrollIntoView({block:"center", inline:"nearest"});
        return;
      }
      case "outdated": outdatedSheetPath = path; break;
      case "outdatedDone": outdatedSheetPath = undefined; break;
      case "conversationPage": await loadConversationPage(value); break;
      case "threadComments": await loadConversationPage("threadComments", value); break;
      case "fileComment":
        if (commit || !value) return;
        if (value !== path) switchFile(value);
        scopeRequest++;
        inlineTarget = {path, subjectType: "FILE", body: ""};
        break;
      case "toggleCheckDetails": {
        const check = data?.checks?.find(item => item.id === value);
        if (!check) return;
        const key = diagnosticKey(source(), check);
        if (!expandedCheckDetails.delete(key)) {
          expandedCheckDetails.add(key);
          if (!diagnosticFor(value)) await loadCheckDiagnostics(value);
        }
        refreshFailureAndFileIndicators();
        return;
      }
      case "checkDiagnostics":
        await loadCheckDiagnostics(value);
        refreshFailureAndFileIndicators();
        return;
      case "jumpAnnotation": {
        const [checkId, index] = JSON.parse(value);
        const item = diagnosticFor(checkId)?.value?.annotations?.[index];
        const line = annotationTarget(item);
        if (!line) return;
        if (commit) await selectDiffScope("");
        if (selected !== id || diagnosticFor(checkId)?.value?.annotations?.[index] !== item) return;
        changeTab("files");
        fileListState.scope = "all";
        fileListState.filter = "";
        bookmarkFilter = false;
        switchFile(item.path);
        fileFolds.set(path, false);
        renderedMarkdown.delete(path);
        render();
        stream.jump(path, line.id, "RIGHT");
        return;
      }
      case "rerunVerifiedJob": {
        const entry = diagnosticFor(value);
        if (!entry?.value?.canRerun) return;
        const pr = source();
        const check = data.checks.find(item => item.id === value);
        if (!await confirmPullRequestAction({title: "Re-run job and dependents?", confirmLabel: "Re-run job",
          description: `${check.name ?? ""}\nGitHub will start another attempt for this job and jobs that depend on it.`}, trigger) ||
          generation !== request || diagnosticFor(value) !== entry) return;
        await write("rerunVerifiedJob", {checkId: value, head: pr.updatedSha, base: pr.baseRef}, {reload: false});
        if (diagnosticFor(value) === entry) {
          entry.value.canRerun = false;
          showMessage("GitHub accepted the re-run request.");
          await onUpdate();
        }
        break;
      }
      case "inlineForm": {
        if (!value) inlineTarget = undefined;
        else if (!commit && fileContents === undefined) {
          const [side, number] = value.split(":");
          const next = lineTarget(inlineTarget, path, side, Number(number), extend && !mobile);
          if (next === inlineTarget) return;
          // A cached diff can be edited while its automatic re-review comparison is loading.
          scopeRequest++;
          inlineTarget = next;
        }
        break;
      }
      case "replyForm": {
        const root = element.querySelector(".iphone-inline-sheet[open]") ?? element;
        const composer = root.querySelector(`[data-reply="${CSS.escape(value)}"]`);
        if (composer) {
          composer.hidden = !composer.hidden;
          const replies = drafts.get(id)?.replies;
          replies?.set(value, {open:!composer.hidden, body:replies.get(value)?.body ?? ""});
          if (!composer.hidden) composer.querySelector("textarea")?.focus();
        }
        return;
      }
      case "removeLine": queued.splice(Number(value), 1); break;
      case "updateBranch":
      case "autoMerge": {
        const pr = source();
        const revision = {head: pr.updatedSha, base: pr.baseRef};
        const update = action === "updateBranch";
        const title = update ? "Update the pull request branch?" : "Merge when ready?";
        const confirmation = update ? "Update branch" : "Enable auto-merge";
        const description = update ? `GitHub will merge ${pr.baseRef} into ${pr.headRef}.` :
          `GitHub will merge only #${pr.number} once its requirements pass.`;
        if (!await confirmPullRequestAction({title, confirmLabel: confirmation, description}, trigger) ||
            generation !== request || id !== selected || source().updatedSha !== revision.head || source().baseRef !== revision.base) return;
        const result = await write(action, {...revision, method: value}, {reload: false});
        if (id !== selected || source().updatedSha !== revision.head || source().baseRef !== revision.base) return;
        mergeLater = {...mergeLater, ...revision, ...result, [action]:false};
        await onUpdate();
        if (id === selected) await load();
        return;
      }
      case "mergeForm":
      case "mergeWithUnfinishedChecks": {
        const pr = source();
        const override = action === "mergeWithUnfinishedChecks";
        const blocker = finalMergeBlock(pr) || stackMergeBlock(pr) ||
          (!override && hasRunningChecks(pr) ? mergeBlock(pr) : "");
        if (blocker) {
          showMessage(blocker);
          return;
        }
        const preferences = (await engine("settings"))?.preferences;
        if (selected !== id || source().updatedSha !== pr.updatedSha || source().baseRef !== pr.baseRef) return;
        const revision = { head: pr.updatedSha, base: pr.baseRef };
        const checkRevision = data?.checkRevision;
        const preview = await engine("mergePreview", {id});
        if (preview?.merged) {
          await onUpdate();
          return;
        }
        if (selected !== id || source().updatedSha !== revision.head || source().baseRef !== revision.base) return;
        if (checkRevision !== data?.checkRevision) {
          showMessage("The checks changed. Open the merge confirmation again.");
          return;
        }
        const changedBlock = finalMergeBlock(source()) || stackMergeBlock(source());
        if (changedBlock) { showMessage(changedBlock); return; }
        if (preview?.mergeStatus) {
          if (data) data.pr = { ...data.pr, mergeStatus: preview.mergeStatus };
          else summary = { ...summary, mergeStatus: preview.mergeStatus };
        }
        const current = source();
        const status = current.mergeStatus;
        if (finalMergeBlock(current) || status?.computing || (!override && hasRunningChecks(current)) ||
            (override && !status?.canOverrideChecks)) {
          message = mergeBlock(current) || "The checks changed. Open the merge confirmation again.";
          render();
          restoreScroll(position);
          return;
        }
        const methods = mergeMethods();
        if (!methods.length) {
          showMessage("No merge methods are available in this repository.");
          return;
        }
        if (value && !methods.includes(value)) return;
        const preferred = preferences?.defaultMergeMethod;
        const method = value || (methods.includes(preferred) ? preferred : methods[0]);
        const bypassReasons = status?.requiresBypass ? status.reasons : undefined;
        const checksOverride = override ? status.reasons : undefined;
        if (!preview?.queue && method === "queue") { showMessage("Merge queue settings changed. Reload the pull request."); return; }
        if (preview?.stack) revision.stack = preview.stack;
        if (preview?.queue) revision.queue = true;
        if (!revision.stack && !revision.queue && !bypassReasons && !checksOverride && preferences?.confirmBeforeMerge === false) {
          await write("merge", {method, ...revision});
          return;
        }
        mergeVisible = { ...revision, method, bypassReasons, ...(checksOverride && {checksOverride}) };
        composer = undefined;
        break;
      }
      case "bookmark":
        await engine("bookmark", { id, path: value });
        if (selected === id && request === generation) await load();
        return;
      case "muteRepo":
      case "muteAuthor":
        await engine(action, { id });
        await onUpdate();
        return;
      case "retryPatch": {
        const file = scopedFiles().find(item => item.path === value);
        const pr = source();
        if (rebuilt.state(pr, file, {commit}).status !== "error") return;
        if (file.path !== path) {
          switchFile(file.path);
          moved = true;
          jumpFile = file.path;
        }
        rebuilt.retry(pr, file, {commit});
        break;
      }
      case "revealContext": {
        const file = searchableFiles().find(item => item.path === path);
        const [index, edge] = value.split(":");
        if (!diffContext.reveal(streamScope(), file, Number(index), edge, hideWhitespace)) return;
        break;
      }
      case "fileContents": {
        if (fileContents !== undefined) { fileContents = undefined; break; }
        const ref = fileRef();
        const output = await write("fileContents", { path: value, ref }, { reload: false });
        if (id !== selected || value !== path || ref !== fileRef()) return;
        fileContents = output?.content ?? output?.text ?? "No text preview is available for this file.";
        break;
      }
      case "toggleFailure": {
        const key = `${tab === "checks" ? "checks" : "phone"}:${value}`;
        if (toggledFailures.has(key)) toggledFailures.delete(key);
        else toggledFailures.add(key);
        break;
      }
      case "copyFailure": {
        const report = fileIndicators.failureState()?.value.find(item => String(item.checkId) === value);
        if (failureText(report)) {
          await engine("copyText", {text: failureText(report)});
          return true;
        }
        return false;
      }
      case "resolveThread":
      case "unresolveThread": return write(action, { threadId: value });
      case "close": {
        const pr = source();
        const confirmed = await confirmPullRequestAction({
          title:`Close ${pr.repo} #${pr.number}?`, confirmLabel:"Close pull request", destructive:true,
          description:`${pr.title ?? ""}\nIt can be reopened on GitHub.`,
        }, trigger);
        if (confirmed && id === selected && generation === request) return write(action, {});
        return;
      }
      case "draft":
      case "ready": {
        const pr = source();
        const ref = `${pr.repo} #${pr.number}`;
        const toDraft = action === "draft";
        const confirmed = authoredByViewer(pr) || await confirmPullRequestAction({
          title:toDraft ? `Convert ${ref} to a draft?` : `Mark ${ref} ready for review?`,
          confirmLabel:toDraft ? "Convert to draft" : "Ready for review",
          description:`${pr.title ?? ""}\nOpened by ${login(pr.author)}.`,
        }, trigger);
        if (confirmed && id === selected && generation === request) return write(action, {});
        return;
      }
    }
    if (selected === id) {
      render();
      restoreScroll(moved ? scrollPages.get(scrollKey()) ?? 0 : position);
      if (jumpFile) stream.jump(jumpFile);
      if (action === "find" && diffFind) element.querySelector("[data-diff-find]")?.focus();
      if (action === "closeFind") element.querySelector('[data-detail="find"]')?.focus({ preventScroll: true });
      if (action === "diffMenu") {
        element.querySelector(diffMenuVisible ? ".diff-menu-panel button" : ".phone-diff-navigation [data-detail=diffMenu]")
          ?.focus({preventScroll:true});
      }
      if (action === "clearFileFilter") element.querySelector("[data-file-filter]")?.focus();
      if (["fileScope", "flatFiles", "allFolders"].includes(action)) {
        element.querySelector(".file-scope summary")?.focus({preventScroll:true});
      }
      if (action === "fileFolder") {
        [...element.querySelectorAll("[data-detail=fileFolder]")].find(folder =>
          folder.dataset.value === value)?.focus({preventScroll:true});
      }
      if (action === "revealContext") {
        const item = [...element.querySelectorAll('[data-detail="revealContext"]')].find(control =>
          control.dataset.value === value && control.closest("[data-stream-file]")?.dataset.streamFile === path);
        item?.focus({preventScroll: true});
      }
      if (action === "quoteComment") {
        const field = element.querySelector(mobile ? '.review-composer [data-write="comment"] textarea' : ".desktop-comment textarea");
        field?.focus();
        if (field) field.setSelectionRange(field.value.length, field.value.length);
      }
      if ((action === "fileComment" || !mobile && action === "inlineForm") && inlineTarget) {
        const current = [...element.querySelectorAll(".mac-inline-composer")].find(form =>
          (form.closest("[data-stream-file]")?.dataset.streamFile ?? path) === inlineTarget.path);
        current?.scrollIntoView({ block: "nearest", inline: "nearest" });
        current?.querySelector("textarea")?.focus({ preventScroll: true });
      }
    }
  }

  element.addEventListener("click", (event) => {
    if (mobile && event.target.matches?.(".pr-action-menu[open]")) {
      event.target.open = false;
      event.target.querySelector("summary")?.focus({preventScroll:true});
      return;
    }
    if (event.target.matches?.("dialog.merge-confirmation")) {
      const bounds = event.target.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) {
        void command("cancelCompose");
        return;
      }
    }
    const control = event.target.closest("button[data-detail]");
    const commentLine = !control && (mobile || event.target.closest(".diff-number"))
      ? event.target.closest(".diff-row")?.querySelector(".diff-comment") : undefined;
    if (mobile && suppressedFileSwipe && performance.now() < suppressedFileSwipe.until &&
        control?.dataset.detail === "file" && event.target.closest(".phone-file-row") === suppressedFileSwipe.row) return;
    const section = event.target.closest("[data-stream-file]");
    if (section?.dataset.streamFile && section.dataset.streamFile !== path && (control || commentLine)) {
      switchFile(section.dataset.streamFile);
    }
    if (control?.dataset.detail === "back") onClose().catch((cause) => showMessage(String(cause)));
    else if (control?.dataset.detail === "manageLabels") {
      if (selected && !busy) labelPicker.open(selected);
    }
    else if (control?.dataset.detail === "openReviewerPicker") {
      if (selected && data && !busy) reviewerPicker.open(selected);
    }
    else if (control?.dataset.detail === "askReviewer") {
      if (!selected || busy) return;
      const person = currentRoster().find(person => person.login === control.dataset.value);
      if (person && reviewerStatuses[person.status].ask) reviewerPicker.open(selected, person.login, person);
    }
    else if (control) run(control, async () => {
      const menu = (mobile && control.closest?.(".pr-action-menu")) || control.closest?.(".pr-action-menu, .merge-methods");
      const trigger = menu?.querySelector("summary") ?? control;
      if (menu) {
        menu.open = false;
        trigger.focus({preventScroll:true});
      }
      const result = await command(control.dataset.detail, control.dataset.value, false, trigger);
      if (control.dataset.detail === "toggleFailure") {
        const next = [...element.querySelectorAll?.('[data-detail="toggleFailure"]') ?? []]
          .find(button => button.dataset.value === control.dataset.value);
        next?.focus({preventScroll:true});
      }
      if (control.dataset.detail === "copyFailure" && result) {
        clearTimeout(copiedTimers.get(control));
        const title = control.dataset.originalTitle ?? control.textContent;
        control.dataset.originalTitle = title;
        control.textContent = "Copied";
        copiedTimers.set(control, setTimeout(() => { control.textContent = title; }, 1200));
      }
      if (!control.matches?.(".branch-pill, .pr-number")) return;
      clearTimeout(copiedTimers.get(control));
      control.dataset.copied = "";
      copiedTimers.set(control, setTimeout(() => delete control.dataset.copied, 1200));
    }, ["updateBranch", "rerunVerifiedJob"].includes(control.dataset.detail));
    else if (!mobile && event.target.closest(".mac-file-row")) {
      const row = event.target.closest(".mac-file-row");
      return run(row.querySelector('[data-detail="file"]'), () => command("file", row.dataset.fileRow));
    } else if (commentLine) run(commentLine, () => command("inlineForm", commentLine.dataset.value, event.shiftKey));
  });
  element.addEventListener("contextmenu", event => openDetailContext(event));
  if (!mobile) {
    element.addEventListener("scroll", event => {
      if (!event.target.matches?.(".mac-file-rows")) return;
      if (event.target.closest(".mac-file-list")?.dataset.fileListPr !== selected) return;
      fileListState.scroll = event.target.scrollTop;
      if (detailMenu?.value) closeDetailMenu();
    }, true);
    document.addEventListener?.("pointerdown", event => {
      if (!event.target.closest(".file-scope")) element.querySelector(".file-scope[open]")?.removeAttribute("open");
      if (!event.target.closest(".pull-diff-options")) element.querySelector(".pull-diff-options[open]")?.removeAttribute("open");
      if (!event.target.closest(".merge-methods")) element.querySelector(".merge-methods[open]")?.removeAttribute("open");
    }, true);
  }
  element.addEventListener("toggle", (event) => {
    const disclosure = event.target;
    if (!disclosure.isConnected) return;
    if (mobile && !disclosure.open && disclosure.matches(".pr-action-menu")) {
      disclosure.querySelector(".merge-methods[open]")?.removeAttribute("open");
    }
    if (disclosure.dataset.outdatedPath) outdatedExpanded.set(disclosure.dataset.outdatedPath, disclosure.open);
    if (disclosure.dataset.resolvedThread) {
      if (disclosure.open) expandedThreads.add(disclosure.dataset.resolvedThread);
      else expandedThreads.delete(disclosure.dataset.resolvedThread);
    }
    if (contextRenderPending && !disclosure.open && disclosure.matches(".pull-diff-options")) applyPendingContext();
  }, true);
  element.addEventListener("cancel", (event) => {
    if (event.target.matches(".iphone-inline-sheet")) {
      event.preventDefault();
      showMessage("");
      void command("inlineForm");
      return;
    }
    if (event.target.matches(".outdated-sheet")) {
      outdatedSheetPath = undefined;
      return;
    }
    if (!event.target.matches(".review-sheet")) return;
    composer = undefined;
    mergeVisible = false;
  }, true);
  element.addEventListener("input", (event) => {
    if (!event.isComposing) mentions.update(event.target);
    if (event.target.matches("[data-write=reply] textarea")) {
      const form = event.target.form;
      const {thread} = form.dataset;
      drafts.get(selected)?.replies.set(thread, {open:true, body:event.target.value});
      if (form.matches(".diff-thread-reply")) {
        form.querySelector('button[type="submit"]').disabled = !event.target.value.trim();
      }
    }
    if (event.target.matches("[data-write=line] textarea")) {
      const file = event.target.closest?.("[data-stream-file]")?.dataset.streamFile;
      const target = file && file !== path ? inlineDrafts.get(inlineKey(file)) : inlineTarget;
      if (target) {
        target.body = event.target.value;
        for (const submit of event.target.form.querySelectorAll("[name=mode]")) submit.disabled = !target.body.trim();
      }
    }
    if (event.target.matches("[data-file-filter]")) {
      fileListState.filter = event.target.value;
      fileListState.scroll = 0;
      const position = scrollPosition();
      render();
      restoreScroll(position);
      return;
    }
    if (event.target.matches("[data-diff-find]")) {
      diffSearch.setQuery(event.target.value);
      applyDiffFind();
    }
    if (event.target.matches(".review-composer [data-write=comment] textarea")) draftQuote = event.target.value;
    if (event.target.matches(".desktop-comment textarea")) {
      const draft = drafts.get(selected);
      if (draft) draft.comment = event.target.value;
      event.target.form.querySelector("button").disabled = !event.target.value.trim();
    }
    if (event.target.matches("[data-write=review] textarea")) {
      const draft = drafts.get(selected);
      if (draft) draft.summary = event.target.value;
    }
    if (event.target.matches(".phone-review-composer textarea")) {
      const form = event.target.form;
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = submit.value !== "APPROVE" && !event.target.value.trim() &&
        (form.dataset.write === "comment" || !queued.length);
    }
  });
  element.addEventListener("focusout", mentions.blur);
  function applyPendingContext() {
    if (contextRenderPending && !element.querySelector(contextInteraction)) render();
  }
  element.addEventListener("focusout", () => {
    if (contextRenderPending) queueMicrotask(applyPendingContext);
  });
  element.addEventListener("keydown", (event) => {
    if (!event.defaultPrevented && !event.isComposing &&
        (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") &&
        openDetailContext(event, true)) return;
    if (mobile && event.key === "Escape") {
      if (diffMenuVisible) {
        event.preventDefault();
        command("diffMenu");
        return;
      }
      const menu = event.target.closest(".merge-methods[open], .pr-action-menu[open]");
      if (menu) {
        event.preventDefault();
        menu.open = false;
        menu.querySelector("summary")?.focus({preventScroll:true});
        return;
      }
    }
    if (event.key === "Escape" && mentions.dismiss()) {
      event.preventDefault();
      return;
    }
    if (!mobile && event.target.matches(".mac-inline-composer textarea")) {
      if (event.key === "Escape") {
        event.preventDefault();
        const file = event.target.closest("[data-stream-file]")?.dataset.streamFile;
        if (file && file !== path) switchFile(file);
        command("inlineForm");
      } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        const queue = event.target.form.querySelector("[value=queue]");
        if (!queue.disabled) event.target.form.requestSubmit(queue);
      }
    }
    if (event.key === "Enter" && (mac ? event.metaKey : event.ctrlKey) && event.altKey && event.target.matches(".desktop-comment textarea")) {
      event.preventDefault();
      event.target.form.requestSubmit();
    }
    if (!mobile && !mac && !event.isComposing && event.key === "Enter" && event.ctrlKey &&
        !event.altKey && event.target.matches('.mac-review-composer textarea')) {
      const form = event.target.form;
      const submit = form.querySelector('button[type="submit"].primary:not(:disabled)');
      if (submit) {
        event.preventDefault();
        form.requestSubmit(submit);
      }
    }
    if (event.key === "Enter" && !event.isComposing && event.target.matches("[data-diff-find]")) {
      event.preventDefault();
      stepDiffFind(event.shiftKey ? -1 : 1);
    }
  });
  element.addEventListener("change", (event) => {
    if (event.target.dataset.detailInput === "preview") {
      const editor = event.target.closest(".review-composer").querySelector(".composer-editor");
      const [field, preview] = editor.children;
      const text = field.value.trim();
      preview.innerHTML = text ? markdown(field.value) : '<span class="composer-empty">Nothing to preview.</span>';
      field.hidden = event.target.checked;
      preview.hidden = !event.target.checked;
      return;
    }
    if (event.target.dataset.detailInput !== "commit") return;
    const control = event.target;
    run(control, () => selectDiffScope(control.value));
  });

  async function selectDiffScope(ref, preferredPath) {
    const generation = ++scopeRequest;
    const range = reviewRange();
    let output;
    scopeNotice = "";
    if (ref && ref === range) {
      const {lastReviewedSha, updatedSha} = source();
      try {
        output = await write("reviewChanges", {reviewed: lastReviewedSha, head: updatedSha}, {reload:false});
      } catch (error) {
        if (generation !== scopeRequest || range !== reviewRange()) return;
        scopeNotice = `Couldn’t compare with your last review. Showing the full diff. ${String(error)}`;
        ref = "";
      }
      if (range !== reviewRange()) return;
    } else if (ref) {
      output = await write("commitFiles", {sha:ref}, {reload:false});
    }
    if (generation !== scopeRequest) return;
    scrollPages.set(scrollKey(), scrollPosition());
    if (path) scopePaths.set(commit ?? "", path);
    inlineTarget = undefined;
    fileContents = undefined;
    commit = ref || undefined;
    changePosition = undefined;
    changeLanding = undefined;
    changeGroupCache.clear();
    commitFiles = Array.isArray(output) ? output : output?.files;
    const files = scopedFiles();
    const remembered = preferredPath ?? scopePaths.get(commit ?? "");
    const matchingPath = files.find(file => file.path === remembered)?.path;
    path = mobile ? (preferredPath && matchingPath) : matchingPath ?? initialStreamPath();
    diffSearch.clearPosition();
    render();
    restoreScroll(scrollPages.get(scrollKey()) ?? 0);
  }
  element.addEventListener("submit", (event) => {
    const form = event.target.closest("form[data-write]");
    if (!form) return;
    const targetFile = form.closest?.("[data-stream-file]")?.dataset.streamFile;
    if (targetFile && targetFile !== path) switchFile(targetFile);
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(form, event.submitter));
    const control = event.submitter ?? form.querySelector("button");
    run(control, async () => {
      const id = selected;
      switch (form.dataset.write) {
        case "line": {
          const target = inlineTarget;
          if (!target || commit || target.path !== path || !fields.body?.trim()) return;
          const {side, line, startLine, subjectType} = target;
          const anchor = subjectType === "FILE" ? {subjectType} : {side, line, ...(startLine ? {startLine} : {})};
          const item = {path, ...anchor, body: fields.body.trim()};
          if (fields.mode === "queue") {
            queued.push({ ...item, revision: { head: source().updatedSha, base: source().baseRef } });
          }
          else await write("inlineComment", item, { reload: false });
          if (id !== selected || target !== inlineTarget) return;
          if (mobile && fields.mode === "send" && subjectType !== "FILE") target.body = "";
          else inlineTarget = undefined;
          if (fields.mode === "send") await load();
          else render();
          break;
        }
        case "review":
          if (fields.event === "APPROVE") return approve(fields.body);
          if (fields.event === "REQUEST_CHANGES" && !fields.body?.trim() && (!mobile || !queued.length)) {
            throw new Error(mobile ? "Add a summary or an inline comment to request changes." : "Add a summary to request changes.");
          }
          if (fields.event === "COMMENT" && !fields.body?.trim() && !queued.length) throw new Error("Write a comment first.");
          await write("review", { ...fields, comments: queued, head: source().updatedSha });
          resetDraft(id);
          if (id === selected) {
            composer = undefined;
            render();
          }
          break;
        case "reply": {
          const body = fields.body?.trim();
          if (!body) return;
          const thread = form.dataset.thread;
          const replies = drafts.get(id)?.replies;
          const sending = replies?.get(thread);
          await write("reply", {body, threadId:thread}, {reload:false});
          if (replies?.get(thread) === sending) replies?.delete(thread);
          if (id === selected) {
            await onUpdate();
            if (id === selected) await load();
          }
          break;
        }
        case "merge":
          if (!mergeVisible || !mergeMethods().includes(mergeVisible.method)) return;
          if (mergeConfirmationBlock(source())) {
            render();
            return;
          }
          await write("merge", mergeVisible);
          if (id === selected) { mergeVisible = false; render(); }
          break;
        case "comment":
          await write("comment", fields);
          if (form.classList.contains("desktop-comment")) drafts.get(id).comment = "";
          if (id === selected) {
            composer = undefined;
            draftQuote = "";
            render();
          }
          break;
        default: await write(form.dataset.write, fields);
      }
    });
  });
  /** Removes only what an approval sent; text or comments added during the hold stay. */
  function clearSentDraft(id, sent) {
    const draft = drafts.get(id);
    if (!draft) return;
    if (draft.summary === sent.summary) draft.summary = "";
    for (const line of sent.lines) {
      const index = draft.lines.indexOf(line);
      if (index >= 0) draft.lines.splice(index, 1);
    }
  }

  function resetDraft(id) {
    const draft = drafts.get(id);
    if (!draft) return;
    draft.lines.length = 0;
    draft.summary = "";
  }

  async function shortcut(action) {
    if (!selected || !data || busy) return;
    switch (action) {
      case "approve": return approve();
      case "requestChanges": return command("compose", "REQUEST_CHANGES");
      case "merge": return command("mergeForm");
      case "muteRepo": return command("muteRepo");
      case "nextComment": return canJumpToThread() ? command("nextComment") : undefined;
      case "previousChange": return stepChange(-1);
      case "nextChange": return stepChange(1);
      case "foldFile": return tab === "files" && path ? command("foldFile") : undefined;
      case "bookmarkFile": return tab === "files" && path ? command("bookmark", path) : undefined;
      case "previousFile":
      case "nextFile": {
        if (tab !== "files") return;
        const delta = action === "nextFile" ? 1 : -1;
        const next = stepFile(fileList(), path, delta).path;
        if (next && next !== path) {
          await command("file", next);
          revealFileRow();
        }
        return;
      }
      case "toggleMarkdownPreview": return tab === "files" ? command("toggleMarkdownPreview") : undefined;
      case "diffLayout":
        if (mobile) return;
        await command("tab", "files");
        return command("split");
      case "stack":
        if (mobile || !stackItems().length) return;
        if (tab !== "stack") return command("tab", "stack");
        if (authoredByViewer(source())) {
          const base = source().stackBase;
          if (base) return command("openPR", base.id);
          return;
        }
        return command("walkStack");
      case "focusMode":
        focusFolded = true;
        if (document.body.classList.contains("focus-mode")) return command("tab", "files");
        render();
        break;
    }
  }


  function search() {
    if (tab !== "files" || !path) return false;
    if (diffFind) element.querySelector("[data-diff-find]")?.focus();
    else command("find");
    return true;
  }

  if (!mobile) {
    let diffZoomQueue = Promise.resolve();
    document.addEventListener?.("keydown", (event) => {
      const step = zoomKeyStep(event);
      if (step !== undefined && selected && data && !busy && !document.querySelector("dialog[open]:not([hidden])")) {
        if (readingZoom.shortcut(step)) {
          event.preventDefault();
          return;
        }
        if (tab === "files" && path) {
          event.preventDefault();
          const id = selected;
          diffZoomQueue = diffZoomQueue.then(() => {
            if (selected === id && tab === "files" && path) return command("codeSize", step);
          }).catch(cause => {
            if (selected === id) showMessage(String(cause));
          });
          return;
        }
      }
      if (event.defaultPrevented || !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) ||
          !event.shiftKey || event.altKey || event.key.toLowerCase() !== "p") return;
      if (tab !== "files" || !path || isFolded(path) || filePreviewKind(scopedFiles().find(item => item.path === path), commit) !== "markdown") return;
      event.preventDefault();
      shortcut("toggleMarkdownPreview");
    });
  }

  function hasQueuedDraft(id) {
    return Boolean(drafts.get(id)?.lines.length);
  }

  if (mobile) {
    let navigationSwipe;
    let fileSwipe;
    let revealedFile;
    let titleHold;
    const revealWidth = 76;

    function cancelTitleHold() {
      clearTimeout(titleHold?.timer);
      titleHold?.heading.classList.remove("title-touch-hold");
      titleHold = undefined;
    }
    element.addEventListener("pointerdown", event => {
      const heading = event.target.closest(".header-title h2");
      if (!heading || event.pointerType !== "touch" || !event.isPrimary) return;
      const {clientX: x, clientY: y, pointerId} = event;
      cancelTitleHold();
      heading.classList.add("title-touch-hold");
      titleHold = {heading, x, y, pointerId, timer:setTimeout(() => {
        if (heading.isConnected) showTitleMenu(heading, x, y);
      }, 500)};
    });
    element.addEventListener("pointermove", event => {
      if (titleHold?.pointerId === event.pointerId &&
          Math.hypot(event.clientX - titleHold.x, event.clientY - titleHold.y) > 10) cancelTitleHold();
    });
    for (const event of ["pointerup", "pointercancel"]) element.addEventListener(event, cancelTitleHold);
    element.addEventListener("scroll", event => {
      if (!event.target.matches?.(".review-content")) return;
      cancelTitleHold();
      closeDetailMenu();
    }, true);

    function showFileAction(row, offset) {
      row.style.setProperty("--bookmark-offset", `${offset}px`);
      const action = row.querySelector(".phone-file-bookmark");
      action.tabIndex = offset ? 0 : -1;
      action.setAttribute("aria-hidden", String(!offset));
    }
    element.addEventListener("pointerdown", event => {
      if (event.pointerType !== "touch" || !event.isPrimary) return;
      const row = event.target.closest(".phone-file-row");
      if (revealedFile && revealedFile !== row) {
        showFileAction(revealedFile, 0);
        revealedFile = undefined;
      }
      if (!row || !event.target.closest('[data-detail="file"]')) return;
      fileSwipe = {row, pointer: event.pointerId, x: event.clientX, y: event.clientY,
        initial: row === revealedFile ? revealWidth : 0};
    });
    element.addEventListener("pointermove", event => {
      if (fileSwipe?.pointer !== event.pointerId) return;
      const dx = event.clientX - fileSwipe.x;
      const dy = event.clientY - fileSwipe.y;
      if (!fileSwipe.active) {
        if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) { fileSwipe = undefined; return; }
        if (Math.abs(dx) < 12 || dx < 0 && !fileSwipe.initial) return;
        fileSwipe.active = true;
        fileSwipe.row.setPointerCapture(event.pointerId);
      }
      fileSwipe.offset = Math.max(0, fileSwipe.initial + dx);
      showFileAction(fileSwipe.row, Math.min(revealWidth, fileSwipe.offset));
    });
    function settleFileSwipe(event) {
      if (fileSwipe?.pointer !== event.pointerId) return;
      const swipe = fileSwipe;
      fileSwipe = undefined;
      if (!swipe.active) return;
      const cancelled = event.type === "pointercancel";
      const open = cancelled ? Boolean(swipe.initial) : swipe.offset >= revealWidth / 2;
      revealedFile = open ? swipe.row : undefined;
      showFileAction(swipe.row, open ? revealWidth : 0);
      suppressedFileSwipe = {row: swipe.row, until: performance.now() + 400};
      if (cancelled || swipe.offset < 144) return;
      const action = swipe.row.querySelector(".phone-file-bookmark");
      void run(action, () => command("bookmark", action.dataset.value));
    }
    element.addEventListener("pointerup", settleFileSwipe);
    element.addEventListener("pointercancel", settleFileSwipe);

    function resetNavigationSwipe() {
      navigationSwipe = undefined;
      element.style.removeProperty("--back-swipe-offset");
      element.classList.remove("back-swiping");
    }
    const swipeOverlay = "dialog[open], .review-more[open]";
    element.addEventListener("touchstart", event => {
      if (navigationSwipe) resetNavigationSwipe();
      const horizontalDiff = event.target.closest(".diff-stream-scroll");
      if (!selected || event.defaultPrevented || event.touches.length !== 1 || detailMenu || element.querySelector(swipeOverlay) ||
          event.target.closest("button, input, textarea, select, a, summary, [contenteditable]") ||
          (horizontalDiff && horizontalDiff.scrollWidth > horizontalDiff.clientWidth)) return;
      const {clientX: x, clientY: y} = event.touches[0];
      const back = x - element.getBoundingClientRect().left <= 22;
      if (!back) {
        if (!onSwipePR || (tab !== "conversation" && tab !== "ticket")) return;
        // Let wide code blocks, tables and other carousels keep their own horizontal scroll.
        for (let target = event.target; target && target !== element; target = target.parentElement) {
          if (target.scrollWidth > target.clientWidth && /^(auto|scroll)$/.test(getComputedStyle(target).overflowX)) return;
        }
      }
      navigationSwipe = {x, y, back, route: tab, file: path, id: selected};
    }, {passive: true});
    element.addEventListener("touchmove", event => {
      const swipe = navigationSwipe;
      if (!swipe) return;
      if (detailMenu) return resetNavigationSwipe();
      if (event.defaultPrevented || !event.cancelable || event.touches.length !== 1) return resetNavigationSwipe();
      const dx = event.touches[0].clientX - swipe.x;
      const dy = event.touches[0].clientY - swipe.y;
      if (!swipe.active) {
        if (swipe.back ? Math.abs(dy) > 12 || dx < -10 : Math.abs(dy) >= 12 && Math.abs(dy) >= Math.abs(dx)) {
          return resetNavigationSwipe();
        }
        if (Math.abs(dx) < 12 || (!swipe.back && Math.abs(dx) < 1.5 * Math.abs(dy))) return;
        swipe.active = true;
        if (swipe.back) element.classList.add("back-swiping");
      }
      event.preventDefault();
      if (swipe.back) element.style.setProperty("--back-swipe-offset", `${Math.max(0, dx)}px`);
    }, {passive: false});
    element.addEventListener("touchend", event => {
      const swipe = navigationSwipe;
      if (!swipe) return;
      resetNavigationSwipe();
      if (!swipe.active || event.defaultPrevented || event.touches.length) return;
      event.preventDefault();
      if (swipe.id !== selected || swipe.route !== tab || swipe.file !== path || detailMenu || element.querySelector(swipeOverlay)) return;
      const {clientX: x, clientY: y} = event.changedTouches[0];
      const dx = x - swipe.x;
      const distance = Math.min(96, element.clientWidth / 4);
      const report = cause => showMessage(String(cause));
      if (!swipe.back) {
        if (Math.abs(dx) >= distance && Math.abs(dx) >= 1.5 * Math.abs(y - swipe.y)) {
          onSwipePR(selected, dx < 0 ? 1 : -1).catch(report);
        }
        return;
      }
      if (dx < distance) return;
      if (tab === "conversation" || tab === "ticket") onClose().catch(report);
      else command(tab === "files" && path ? "backFiles" : "backDetail").catch(report);
    }, {passive: false});
    element.addEventListener("touchcancel", () => {
      if (navigationSwipe) resetNavigationSwipe();
    }, {passive: true});
  }

  return { open, applyChecks, refreshCheckDurations, shortcut, setDiffPreferences, search, stepDiffFind, closeDiffFind, hasQueuedDraft, phoneRoute,
    setViewerLogins(logins) { viewerLogins = logins; } };
}
