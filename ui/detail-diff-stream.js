// The strings hunkwork draws into the diff stream: file headings, intros, the patch rows and the
// context gaps, plus the stream's item list. hunkwork sets `innerHTML` from these, so they stay
// strings; the chrome around the stream (search bar, change walk, options) is Vue (DetailDiff).
import { escape, label } from "./markup.js";
import { icon } from "./icons.js";
import { filePreviewKind, renderFilePreview } from "./file-preview.js";
import { diffStats, source as sourceOf } from "./detail-model.js";
import { isFolded, reviewingChanges, startsFolded } from "./detail-model-files.js";
import { markdownPreviewTool, outdatedSummary, outdatedThreads, previewShown } from "./detail-model-diff.js";
import {
  commentAnchor, contextSections, edgeStep, headerKey, highlightFile, lineAnchor, patchRows, patchState,
  renderPatch, revealLabel, rowsPerChunk,
} from "./vendor/hunkwork/index.js";
import { lineLabel, macInlineComposer } from "./diff-comment.js";
import { iphoneInlineComposer } from "./iphone-inline.js";

export function reviewButton(title, action, glyph, { kind = "", value = "", hiddenTitle = false, disabled = false, pressed, symbol, label = title } = {}) {
  return `<button class="review-control ${kind}" type="button" aria-label="${escape(title)}" title="${escape(title)}"
    data-detail="${action}" data-value="${escape(value)}"${pressed === undefined ? "" : ` aria-pressed="${pressed}"`} ${disabled ? "disabled" : ""}>${glyph ? icon(glyph, "", symbol) : ""}<span ${hiddenTitle ? 'class="sr-only"' : ""}>${escape(label)}</span></button>`;
}

export function button(title, action, value = "", kind = "secondary") {
  return `<button class="${kind}" type="button" data-detail="${action}" data-value="${escape(value)}">${escape(title)}</button>`;
}

// File status badge: nothing for a modified file.
export function fileStatusBadge(status) {
  const badge = {removed: ["Deleted", "--danger"], added: ["Added", "--good"], renamed: ["Renamed", "--warning"], copied: ["Copied", "--warning"]}[status];
  return badge ? `<span class="file-status-badge" style="--badge:var(${badge[1]})">${badge[0]}</span>` : "";
}

export function patchView(file, threads, split, wrap, highlightsSyntax, hideWhitespace, {target, queued, mobile, allowsComments, inlineError, expandedThreads, rows, context, renderThread, annotations}) {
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
    const sheetThreads = (byLine.get(`${target.side}:${target.line}`) ?? [])
      .map(thread => renderThread(thread, {inDiff:true, inSheet:true})).join("");
    const composer = iphoneInlineComposer({...target, code: composingLine.text, kind: composingLine.type,
      threadsMarkup: sheetThreads, queuedMarkup: pending, error: inlineError});
    return inlineThreads + composer;
  }
  return renderPatch(file, {
    split, wrap, highlightsSyntax, hideWhitespace, rows, context, maxLines: Infinity,
    emptyMessage: "GitHub did not provide a patch for this file.",
    rowClass: selection, renderAccessory: inline, renderAttachment: attached,
  });
}

// `ctx`: { state, streamFiles(files), rebuilt, filePreview, diffContext, renderThread, annotationsFor, message(), streamScope(), inlineKey(path) }.
export function createDiffStreamMarkup(ctx) {
  const { state, rebuilt, filePreview, diffContext, renderThread, annotationsFor, streamScope, inlineKey } = ctx;
  const { mobile, inlineDrafts, expandedThreads } = state;
  const source = () => sourceOf(state);
  const folded = path => isFolded(state, path);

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

  const streamFiles = files => ctx.streamFiles(files);
  function searchableFiles() {
    return streamFiles().map(file => {
      if (file.patch) return file;
      const result = rebuilt.state(source(), file, {commit: state.commit});
      return effectiveFile(file, result);
    });
  }

  const onlyWhitespace = file => patchState(file, state.hideWhitespace) === "whitespace";

  function prepareStreamFile(file, contextDelay) {
    const isFoldedFile = folded(file.path);
    const preview = previewShown(state, file);
    if (!isFoldedFile && state.fileContents === undefined && preview) filePreview.select(source(), file);
    else filePreview.select(null);
    if (!isFoldedFile && state.fileContents === undefined && !preview) rebuilt.select(source(), file, {commit: state.commit}, contextDelay);
    else rebuilt.select(null);
    if (contextDelay !== undefined) {
      const readable = !isFoldedFile && !file.binary && state.fileContents === undefined && !preview;
      const shown = readable ? effectiveFile(file, rebuilt.state(source(), file, {commit: state.commit})) : undefined;
      const pr = source();
      const revision = {id: state.selected, headSha: pr.updatedSha, baseRef: pr.baseRef};
      if (state.commit && !reviewingChanges(state)) revision.commit = state.commit;
      const canRead = revision.id && revision.headSha && revision.baseRef;
      diffContext.select(streamScope(), shown, canRead ? revision : undefined, contextDelay, state.hideWhitespace);
    }
  }

  function gapMarkup({index, hidden, live, blank, above, below}) {
    if (blank) return '<div class="diff-context-gap" aria-hidden="true"></div>';
    const control = (title, edge, glyph, hiddenTitle = false, symbol) =>
      reviewButton(title, "revealContext", glyph, {value:`${index}:${edge}`, hiddenTitle, disabled: !live, symbol});
    return `<div class="diff-context-gap">${hidden > edgeStep && below ? control(`Show ${edgeStep} more lines below`, "top", "down", true, "arrow.down") : ""}
      ${hidden > edgeStep && above ? control(`Show ${edgeStep} more lines above`, "bottom", "up", true, "arrow.up") : ""}
      ${control(revealLabel(hidden), "", "selector", false, "arrow.up.and.down")}</div>`;
  }

  function outdatedCards(threads, inSheet = false) {
    return threads.map(thread => {
      const hunk = thread.comments?.[0]?.diffHunk;
      return (hunk ? `<pre class="outdated-hunk">${escape(hunk)}</pre>` : "") +
        renderThread(thread, {inDiff: true, inSheet, showOutdated: false, expanded: expandedThreads.has(thread.id)});
    }).join("");
  }

  // The Mac strip drawn in a file's intro; the phone bar and sheet are Vue (DetailOutdated).
  function outdatedStrip(filePath) {
    const summary = outdatedSummary(state, filePath);
    if (!summary || mobile) return "";
    const heading = escape(summary.title) + (summary.unresolved ? ` <span class="thread-unresolved">· ${summary.unresolved} unresolved</span>` : "");
    if (!state.outdatedExpanded.has(filePath)) state.outdatedExpanded.set(filePath, summary.unresolved > 0);
    return `<details class="outdated-strip" data-outdated-path="${escape(filePath)}" ${state.outdatedExpanded.get(filePath) ? "open" : ""}>
      <summary>${icon("chevron", "", "chevron.right")}${heading}</summary>${outdatedCards(summary.threads)}</details>`;
  }

  function fileConversation(filePath, draft) {
    if (state.commit) return "";
    const threads = (state.data.threads ?? []).filter(thread => thread.path === filePath && thread.subjectType === "FILE");
    const pending = state.queued.map((comment, index) => comment.path === filePath && comment.subjectType === "FILE"
      ? `<article class="pending-line"><strong>Pending file comment</strong><p>${escape(comment.body)}</p>${button("Remove", "removeLine", index)}</article>` : "");
    const cards = threads.map(thread => renderThread(thread, {inDiff: true, expanded: expandedThreads.has(thread.id)}));
    const controls = draft?.subjectType === "FILE" ? macInlineComposer(draft, state.queued.length) : "";
    return [...cards, ...pending, controls].join("");
  }

  function filePanel(file, bookmarks, part = "all", rows, context) {
    const highlightsSyntax = state.settings.syntaxHighlightingEnabled !== false;
    const isFoldedFile = folded(file.path);
    const contents = file.path === state.path ? state.fileContents : undefined;
    const kind = filePreviewKind(file, state.commit);
    const showingPreview = !isFoldedFile && contents === undefined && previewShown(state, file);
    if (part === "all") prepareStreamFile(file);
    const preview = showingPreview && (part === "body" || part === "all")
      ? renderFilePreview(source(), file, kind, filePreview.state(source(), file)) : null;
    const result = rebuilt.state(source(), file, {commit: state.commit});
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
    const previewTool = !mobile && !isFoldedFile && kind === "markdown" ? markdownPreviewTool(state, showingPreview) : undefined;
    const header = `<header class="file-heading"${file.status === "removed" ? ' data-removed' : ""}>${reviewButton(isFoldedFile ? "Expand file" : "Collapse file","foldFile",isFoldedFile ? "chevron" : "down",{hiddenTitle:true})}
        <h3 title="${escape(file.path)}">${mobile ? `<bdi>${escape(file.path)}</bdi>` : escape(file.path)}</h3>${mobile ? "" : fileStatusBadge(file.status)}${diffStats(file, true)}
        ${!state.commit ? reviewButton("Comment on file", "fileComment", "bubble", {value:file.path, hiddenTitle:true}) : ""}
        ${previewTool ? reviewButton(previewTool.title, previewTool.action, previewTool.glyph, previewTool) : ""}
        ${reviewButton(marked ? "Remove bookmark" : "Bookmark", "bookmark", "bookmark", {kind:"file-bookmark",value:file.path,hiddenTitle:true,pressed:marked,symbol:marked ? "bookmark.fill" : "bookmark"})}</header>`;
    if (part === "header") return header;
    const draft = file.path === state.path ? state.inlineTarget : !mobile ? inlineDrafts.get(inlineKey(file.path)) : undefined;
    const intro = `${file.previousPath ? `<p class="muted">Renamed from ${escape(file.previousPath)}</p>` : ""}${fileConversation(file.path, draft)}
      ${!mobile && !isFoldedFile && contents === undefined && !showingPreview ? outdatedStrip(file.path) : ""}`;
    if (part === "intro") return `<section class="file-panel">${intro}</section>`;
    const size = Number(file.additions ?? 0) + Number(file.deletions ?? 0);
    const body = isFoldedFile ? startsFolded(file) ? `<div class="folded-note"><span>${file.status === "removed" ? "Deleted file" : mobile ?
        `Large diff · ${size} lines` : `Large diff — ${size.toLocaleString("en-US")} changed lines`}</span>${button("Show diff", "foldFile")}</div>` : ""
      : contents === undefined ? preview ?? unavailable ?? patchView(shown, state.data.threads ?? [], state.split, state.wrap, highlightsSyntax, state.hideWhitespace, {
        target: draft?.subjectType === "FILE" ? undefined : draft, queued: state.queued, mobile, allowsComments: !state.commit, inlineError: ctx.message(), expandedThreads, rows, context, renderThread, annotations: annotationsFor(shown),
      }) : `<pre class="patch full-file"><code>${highlightsSyntax ? highlightFile(contents, file.path) : escape(contents)}</code></pre>`;
    return `<section class="file-panel">${part === "all" ? header : ""}${part === "all" || part === "body" ? intro : ""}${body}</section>`;
  }

  function buildStreamItems(files, bookmarks) {
    const items = [];
    const scope = streamScope();
    const fontSize = Number(state.settings.diffFontSize ?? 12);
    const estimate = fontSize * (mobile ? 1.2 : 1.25) + 2;
    for (const file of files) {
      const {path: filePath} = file;
      const kind = filePreviewKind(file, state.commit);
      const preview = previewShown(state, file);
      const full = filePath === state.path && state.fileContents !== undefined;
      const recovered = effectiveFile(file, rebuilt.state(source(), file, {commit: state.commit}));
      const isFoldedFile = folded(filePath);
      items.push({key:headerKey(filePath), path:filePath, height:mobile ? 40 : 31, render:() => filePanel(file, bookmarks, "header")});
      const fileNotes = !state.commit && (state.data.threads?.some(thread => thread.path === filePath && thread.subjectType === "FILE") ||
        state.queued.some(comment => comment.path === filePath && comment.subjectType === "FILE") ||
        filePath === state.path && state.inlineTarget?.subjectType === "FILE");
      if (isFoldedFile || full || preview || file.binary || !recovered.patch || onlyWhitespace(recovered)) {
        const previewHeight = kind === "image" ? (mobile ? 360 : 420) : (mobile ? 480 : 560);
        if (!isFoldedFile || startsFolded(file) || fileNotes) items.push({key:JSON.stringify([filePath,"body"]), path:filePath,
          height:isFoldedFile ? 34 : preview ? previewHeight : 75,
          image:!isFoldedFile && !full && kind === "image" ? file : undefined,
          render:() => filePanel(file, bookmarks, "body")});
        continue;
      }
      if (file.previousPath || fileNotes || (!mobile && !state.commit && outdatedThreads(state, filePath).length)) {
        items.push({key:JSON.stringify([filePath,"intro"]), path:filePath, height:36, render:() => filePanel(file, bookmarks, "intro")});
      }
      const context = diffContext.state(scope, recovered, state.hideWhitespace);
      const rows = patchRows(recovered, state.split, state.hideWhitespace);
      const gapKey = index => JSON.stringify([filePath, "gap", index]);
      for (const section of contextSections(recovered, rows, context, state.hideWhitespace)) {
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

  return { filePanel, buildStreamItems, prepareStreamFile, effectiveFile, searchableFiles, outdatedCards, onlyWhitespace };
}
