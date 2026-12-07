// The diff stream's item list and the markup of its items. Patch rows, file headings and static
// notices are strings hunkwork sets with `innerHTML` (the hot path). An item with interactive
// content (threads, the comment composer, queued comments, context gaps) gives hunkwork a
// `mount(node)` instead: its markup carries a placeholder per Vue component (`slots`), and
// state.mountDiff renders them. The chrome around the stream (search bar, change walk, options) is
// Vue too (DetailDiff).
import { escape } from "./markup.js";
import { icon } from "./icons.js";
import { filePreviewKind, renderFilePreview } from "./file-preview.js";
import { diffStats, source as sourceOf } from "./detail-model.js";
import { isFolded, reviewingChanges, startsFolded } from "./detail-model-files.js";
import { markdownPreviewTool, outdatedSummary, outdatedThreads, previewShown } from "./detail-model-diff.js";
import {
  commentAnchor, contextSections, edgeStep, headerKey, highlightFile, lineAnchor, patchRows, patchState,
  renderPatch, revealLabel, rowsPerChunk,
} from "./vendor/hunkwork/index.js";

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

const slotMarkup = (slots, kind, props) => `<div class="diff-slot" data-diff-slot="${slots.push({kind, props}) - 1}"></div>`;

// What hangs under patch rows: threads, annotations, queued comments, the composer. `at(locations)`
// is the notes slot for a row's [line, side] locations (undefined when it has none).
export function lineNotes(file, threads, queued, {target, mobile, allowsComments, expandedThreads, annotations}) {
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
    if (comment.subjectType === "FILE" || comment.path !== file.path) return;
    const key = `${comment.side}:${comment.line}`;
    const list = pendingByLine.get(key) ?? [];
    list.push({comment, index});
    pendingByLine.set(key, list);
  });
  const any = allowsComments && (byLine.size > 0 || pendingByLine.size > 0 || annotations?.size > 0 || Boolean(target));
  function at(locations) {
    if (!any) return undefined;
    const slot = {existing: [], notes: [], pending: []};
    let composingLine;
    for (const [line, side] of locations) {
      const number = lineAnchor(line, side)?.line;
      if (!number) continue;
      const key = `${side}:${number}`;
      (byLine.get(key) ?? []).forEach((thread, index) => slot.existing.push({
        thread, expanded: expandedThreads.has(thread.id), anchor: index === 0 ? key : undefined,
      }));
      if (side === "RIGHT") slot.notes.push(...annotations?.get(number) ?? []);
      slot.pending.push(...pendingByLine.get(key) ?? []);
      if (target?.line === number && target.side === side) composingLine = line;
    }
    if (composingLine) {
      // Threads, queued comments and the composer share one block.
      if (!mobile) slot.composer = target;
      else slot.sheet = {target, code: composingLine.text, kind: composingLine.type, pending: slot.pending,
        threads: byLine.get(`${target.side}:${target.line}`) ?? []};
    }
    return slot.existing.length || slot.notes.length || slot.pending.length || composingLine ? slot : undefined;
  }
  return {any, at};
}

export function patchView(file, notes, split, wrap, highlightsSyntax, hideWhitespace, {target, mobile, allowsComments, rows, context, slots}) {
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
    const slot = notes.at(locations);
    return slot ? slotMarkup(slots, "notes", slot) : "";
  }
  return renderPatch(file, {
    split, wrap, highlightsSyntax, hideWhitespace, rows, context, maxLines: Infinity,
    emptyMessage: "GitHub did not provide a patch for this file.",
    rowClass: selection, renderAccessory: inline, renderAttachment: attached,
  });
}

// `ctx`: { state, streamFiles(files), rebuilt, filePreview, diffContext, annotationsFor, streamScope(), inlineKey(path) }.
export function createDiffStreamMarkup(ctx) {
  const { state, rebuilt, filePreview, diffContext, annotationsFor, streamScope, inlineKey } = ctx;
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

  // The Mac strip drawn in a file's intro; the phone bar and sheet are Vue (DetailOutdated).
  function outdatedStrip(filePath, slots) {
    const summary = outdatedSummary(state, filePath);
    if (!summary || mobile) return "";
    if (!state.outdatedExpanded.has(filePath)) state.outdatedExpanded.set(filePath, summary.unresolved > 0);
    return slotMarkup(slots, "outdated", {path: filePath, summary, open: state.outdatedExpanded.get(filePath)});
  }

  function fileConversation(filePath, draft, slots) {
    if (state.commit) return "";
    const threads = (state.data.threads ?? []).filter(thread => thread.path === filePath && thread.subjectType === "FILE");
    const pending = [];
    state.queued.forEach((comment, index) => {
      if (comment.path === filePath && comment.subjectType === "FILE") pending.push({comment, index});
    });
    const composer = draft?.subjectType === "FILE" ? draft : undefined;
    return threads.length || pending.length || composer ? slotMarkup(slots, "fileNotes", {threads, pending, composer}) : "";
  }

  // The [line, side] pairs renderPatch hangs notes from for one row.
  const locationsOf = pair => state.split ? [[pair[0], "LEFT"], [pair[1], "RIGHT"]] : [[pair[0], "LEFT"], [pair[0], "RIGHT"]];

  const draftFor = file => file.path === state.path ? state.inlineTarget : !mobile ? inlineDrafts.get(inlineKey(file.path)) : undefined;

  function notesFor(file, draft) {
    return lineNotes(file, state.data.threads ?? [], state.queued, {
      target: draft?.subjectType === "FILE" ? undefined : draft, mobile, allowsComments: !state.commit,
      expandedThreads, annotations: annotationsFor(file),
    });
  }

  function filePanel(file, bookmarks, part = "all", rows, context, slots = []) {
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
    const draft = draftFor(file);
    const intro = `${file.previousPath ? `<p class="muted">Renamed from ${escape(file.previousPath)}</p>` : ""}${fileConversation(file.path, draft, slots)}
      ${!mobile && !isFoldedFile && contents === undefined && !showingPreview ? outdatedStrip(file.path, slots) : ""}`;
    if (part === "intro") return `<section class="file-panel">${intro}</section>`;
    const size = Number(file.additions ?? 0) + Number(file.deletions ?? 0);
    const body = isFoldedFile ? startsFolded(file) ? `<div class="folded-note"><span>${file.status === "removed" ? "Deleted file" : mobile ?
        `Large diff · ${size} lines` : `Large diff — ${size.toLocaleString("en-US")} changed lines`}</span>${button("Show diff", "foldFile")}</div>` : ""
      : contents === undefined ? preview ?? unavailable ?? patchView(shown, notesFor(shown, draft), state.split, state.wrap, highlightsSyntax, state.hideWhitespace, {
        target: draft?.subjectType === "FILE" ? undefined : draft, mobile, allowsComments: !state.commit, rows, context, slots,
      }) : `<pre class="patch full-file"><code>${highlightsSyntax ? highlightFile(contents, file.path) : escape(contents)}</code></pre>`;
    return `<section class="file-panel">${part === "all" ? header : ""}${part === "all" || part === "body" ? intro : ""}${body}</section>`;
  }

  // A stream item for `build(slots)`, the panel's markup. With Vue content (`live`) the item mounts:
  // hunkwork gives it the node, the markup goes in with a placeholder per slot, and the stream runs the
  // returned cleanup (unmounting the slots' Vue trees) before it refills or drops the node. Plain
  // panels stay `render()` strings.
  function panelItem(base, live, build) {
    if (!live) return {...base, render: () => build([])};
    return {...base, mount(node) {
      const slots = [];
      node.innerHTML = build(slots);
      return state.mountDiff?.slots(node, slots);
    }};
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
      const outdated = !mobile && !state.commit && outdatedThreads(state, filePath).length > 0;
      if (isFoldedFile || full || preview || file.binary || !recovered.patch || onlyWhitespace(recovered)) {
        const previewHeight = kind === "image" ? (mobile ? 360 : 420) : (mobile ? 480 : 560);
        if (!isFoldedFile || startsFolded(file) || fileNotes) items.push(panelItem({key:JSON.stringify([filePath,"body"]), path:filePath,
          height:isFoldedFile ? 34 : preview ? previewHeight : 75,
          image:!isFoldedFile && !full && kind === "image" ? file : undefined,
        }, fileNotes || outdated && !isFoldedFile && !full && !preview, slots => filePanel(file, bookmarks, "body", undefined, undefined, slots)));
        continue;
      }
      if (file.previousPath || fileNotes || outdated) {
        items.push(panelItem({key:JSON.stringify([filePath,"intro"]), path:filePath, height:36},
          fileNotes || outdated, slots => filePanel(file, bookmarks, "intro", undefined, undefined, slots)));
      }
      const notes = notesFor(recovered, draftFor(file));
      const context = diffContext.state(scope, recovered, state.hideWhitespace);
      const rows = patchRows(recovered, state.split, state.hideWhitespace);
      const gapKey = index => JSON.stringify([filePath, "gap", index]);
      for (const section of contextSections(recovered, rows, context, state.hideWhitespace)) {
        if (section.gap) {
          const {gap} = section;
          const base = {key:gapKey(gap.index), path:filePath, height:mobile ? 22 : fontSize + 10};
          items.push(gap.blank ? {...base, render:() => '<div class="diff-context-gap" aria-hidden="true"></div>'}
            : {...base, mount: node => state.mountDiff?.gap(node, gap)});
          continue;
        }
        for (let start = 0; start < section.rows.length; start += rowsPerChunk) {
          const chunk = section.rows.slice(start, start + rowsPerChunk);
          const ids = new Set(chunk.flatMap(pair => pair.filter(Boolean).map(line => line.id)));
          const key = start === 0 && section.anchor != null ? gapKey(section.anchor) :
            JSON.stringify([filePath, "rows", chunk[0].find(Boolean).id]);
          // Only chunks with threads, queued comments or the composer mount Vue; the rest are strings.
          const live = notes.any && chunk.some(pair => notes.at(locationsOf(pair)) !== undefined);
          items.push(panelItem({key, path:filePath, rows:ids, height:chunk.length * estimate}, live,
            slots => filePanel(file, bookmarks, "rows", chunk, context?.expansion?.lines, slots)));
        }
      }
    }
    return items;
  }

  return { filePanel, buildStreamItems, prepareStreamFile, effectiveFile, searchableFiles, onlyWhitespace };
}
