import { alignedFile, emphasizeCode } from "./diff-alignment.js";
import { diffContextPlan } from "./diff-context.js";
import { sourceLines } from "./diff-search.js";
import { escape } from "./html.js";
import { patchHighlighter } from "./syntax-highlight.js";

function diffMark(type) {
  return `<span class="diff-mark" aria-hidden="true">${type === "added" ? "+" : type === "removed" ? "−" : ""}</span>`;
}

function hunkTitle(text) {
  const match = /^((@{2,}).*?\2)(?:\s+(.*))?$/.exec(text);
  if (!match?.[3]) return escape(text);
  return `<span>${escape(match[1])}</span> <span class="diff-hunk-title">${escape(match[3])}</span>`;
}

function diffCell(line, side, code) {
  const number = line?.[side === "LEFT" ? "left" : "right"];
  return `<span class="diff-number">${number ?? ""}</span>${diffMark(line?.type)}<span class="diff-code"${line ? ` data-diff-line="${line.id}"` : ""}>${line ? code(line) : ""}</span>`;
}

export function patchRows(file, split, hideWhitespace) {
  const { lines, pairs } = alignedFile(file, hideWhitespace);
  return split ? pairs : lines.map(line => [line]);
}

const patchWidths = new WeakMap();
const contextWidths = new WeakMap();

function codeColumns(text) {
  let columns = 0;
  for (const character of text) columns += character === "\t" ? 8 - columns % 8 : 1;
  return columns;
}

export function patchColumns(file, hideWhitespace) {
  const { lines } = alignedFile(file, hideWhitespace);
  if (!patchWidths.has(lines)) {
    let widest = 0;
    for (const line of lines) {
      if (line.type === "range") continue;
      widest = Math.max(widest, codeColumns(line.text));
    }
    patchWidths.set(lines, widest);
  }
  return patchWidths.get(lines);
}

export function contextColumns(expansion) {
  if (!expansion) return 0;
  if (!contextWidths.has(expansion)) {
    let widest = 0;
    for (const {first, count} of expansion.gaps) {
      for (let line = first - 1; line < first - 1 + count; line++) {
        widest = Math.max(widest, codeColumns(expansion.lines[line]));
      }
    }
    contextWidths.set(expansion, widest);
  }
  return contextWidths.get(expansion);
}

const empty = () => "";

export const maxRenderedLines = 20_000;
const fileMessages = {
  binary: "Binary file.",
  missing: "No patch available for this file.",
  empty: "This file has no text changes.",
  whitespace: "Only whitespace changed.",
};

export function patchState(file, hideWhitespace = false) {
  if (file.binary) return "binary";
  if (file.patch == null) return "missing";
  if (!file.patch) return "empty";
  if (hideWhitespace && !alignedFile(file, true).lines.length) return "whitespace";
  return "text";
}

export function renderPatch(file, {
  split = false, wrap = false, highlightsSyntax = true, hideWhitespace = false,
  rows, context, emptyMessage, pinHunks = false, maxLines = rows ? Infinity : maxRenderedLines,
  rowClass = empty, renderAccessory = empty, renderAttachment = empty,
} = {}) {
  if (file.binary || !file.patch) {
    return `<p class="muted">${escape(emptyMessage ?? fileMessages[patchState(file)])}</p>`;
  }
  const truncated = Number.isSafeInteger(maxLines) && maxLines > 0 && sourceLines(file.patch).length > maxLines;
  const { lines: patch, pairs, emphasis } = alignedFile(file, hideWhitespace, truncated ? maxLines : Infinity);
  const limitNote = truncated ? `<p class="diff-note" role="status">Diff cut short after ${maxLines} lines.</p>` : "";
  if (!patch.length) return `<p class="muted">${escape(emptyMessage ?? fileMessages.whitespace)}</p>${limitNote}`;
  const highlight = highlightsSyntax ? patchHighlighter(patch, file.path, context) : (line, render = escape) => render(line.text, 0);
  const codeLine = (line) => emphasizeCode(line.text, emphasis.get(line.id), (_text, render) => highlight(line, render));
  const lines = [];
  // Reserve space for the first and last context controls when the host has no context plan.
  const reserves = !truncated && !diffContextPlan(file, hideWhitespace) && !["added", "removed", "deleted"].includes(file.status);
  const gapSpace = '<div class="diff-gap-space" aria-hidden="true"></div>';
  const listed = rows ?? (split ? pairs : patch.map(line => [line]));
  for (const [old, updated] of listed) {
    const line = old ?? updated;
    const hunk = line.type === "range" && !line.noNewline;
    const start = `<div data-stream-row="${line.id}"${pinHunks && hunk ? ' class="diff-sticky-range"' : ""}>`;
    if (line.type === "range") {
      if (line.noNewline) {
        const note = `<div class="diff-note" data-change-line="${line.id}">${escape(line.text)}</div>`;
        lines.push(start + (split ? `<div class="split-row">${note}${note}</div>` : note) + "</div>");
      } else {
        const hiddenAbove = reserves && line.id === patch[0]?.id && Number(/^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line.text)?.[1]) > 1;
        lines.push(start + (hiddenAbove ? gapSpace : "") + `<div class="diff-range">${hunkTitle(line.text)}</div></div>`);
      }
      continue;
    }
    if (!split) {
      lines.push(start + `<div class="diff-row ${line.type}${rowClass(line)}" data-stream-side="${line.type === "removed" ? "LEFT" : "RIGHT"}"><span class="diff-number">${line.left ?? ""}</span>
        <span class="diff-number">${line.right ?? ""}</span>${diffMark(line.type)}<span class="diff-code" data-diff-line="${line.id}">${codeLine(line)}</span>${renderAccessory(line)}</div>${renderAttachment([line, "LEFT"], [line, "RIGHT"])}</div>`);
      continue;
    }
    lines.push(start + `<div class="split-row">
      <div class="diff-row ${old?.type ?? ""}${rowClass(old)}" data-stream-side="LEFT">${diffCell(old, "LEFT", codeLine)}${renderAccessory(old)}</div>
      <div class="diff-row ${updated?.type ?? ""}${rowClass(updated)}" data-stream-side="RIGHT">${diffCell(updated, "RIGHT", codeLine)}${renderAccessory(updated)}</div>
      </div>${renderAttachment([old, "LEFT"], [updated, "RIGHT"])}</div>`);
  }
  if (reserves && listed.some(pair => pair.some(line => line?.id === patch.at(-1).id))) lines.push(gapSpace);
  const classes = `patch ${split ? "split" : "unified"} ${wrap ? "wrap" : ""}${pinHunks ? " pinned-hunks" : ""}`;
  return `<div class="${classes}" aria-label="File diff">${lines.join("")}${limitNote}</div>`;
}
