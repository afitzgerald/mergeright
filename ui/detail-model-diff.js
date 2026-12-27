// What the diff's chrome shows (search bar, change walk, diff options, outdated comments), from the
// shared detail state. Plain JS: Node tests read it through `view.state`; DetailDiff and its
// children render it. The diff items are hunkwork's: strings, or mounted Vue when they produce slots (see detail-diff-stream.js).
import { filePreviewKind } from "./file-preview.js";
import { changeGroups } from "./vendor/hunkwork/index.js";
import { fileList, isFolded, reviewingChanges, scopedFiles } from "./detail-model-files.js";
import { source } from "./detail-model.js";
import { threadNeedsResolution } from "./review-thread.js";

export const outdatedThreads = (state, path) => (state.data?.threads ?? []).filter(thread =>
  thread.path === path && thread.subjectType !== "FILE" && (thread.outdated || !thread.line));

// The file shows a rendered preview (image, or markdown the reader switched to rendered).
export const previewShown = (state, file) => {
  const kind = filePreviewKind(file, state.commit);
  return kind === "image" || kind === "markdown" && state.renderedMarkdown.has(file.path);
};

export function visiblePreviewKind(state) {
  const file = scopedFiles(state).find(item => item.path === state.path);
  const kind = filePreviewKind(file, state.commit);
  return kind === "markdown" && !state.renderedMarkdown.has(state.path) ? null : kind;
}

export function canJumpToThread(state) {
  return Boolean(state.tab === "files" && state.path && !state.commit && !isFolded(state, state.path) &&
    state.fileContents === undefined && !visiblePreviewKind(state) &&
    state.data?.threads?.some(thread => thread.path === state.path && thread.line));
}

// The diff follows the file list's filter and scope, but keeps the open file.
export function streamFiles(state, files = scopedFiles(state)) {
  if (state.mobile) return files;
  const listed = new Set(fileList(state, files).map(file => file.path));
  return files.filter(file => listed.has(file.path) || file.path === state.path);
}

export function markdownPreviewTool(state, rendered) {
  const title = rendered ? "Show the diff" : state.mobile ? "Show rendered, before and after" : "Rendered markdown";
  return { title, action: "toggleMarkdownPreview", glyph: "files", hiddenTitle: !state.mobile, symbol: rendered ? "doc.plaintext" : "doc.richtext" };
}

// A ReviewButton spec each, in menu order.
export function diffTools(state, file) {
  const { mobile, split, wrap, hideWhitespace } = state;
  const folded = isFolded(state, file.path);
  const contents = file.path === state.path ? state.fileContents : undefined;
  const kind = filePreviewKind(file, state.commit);
  const showingPreview = !folded && contents === undefined && previewShown(state, file);
  const highlights = state.settings.syntaxHighlightingEnabled !== false;
  const tool = (title, action, glyph = "", extra = {}) => ({ title, action, glyph, ...extra });
  return [
    mobile && !folded && kind === "markdown" ? markdownPreviewTool(state, showingPreview) : undefined,
    !mobile ? tool(split ? "Unified" : "Split", "split", split ? "unified" : "split") : undefined,
    !mobile && kind !== "image" ? tool("Find in diff", "find", "search") : undefined,
    tool(`${wrap ? "✓ " : ""}Wrap long lines`, "wrap"),
    tool(`${hideWhitespace ? "" : "✓ "}${mobile ? "Show whitespace-only changes" : "Show whitespace changes"}`, "whitespace"),
    !mobile ? tool("Syntax highlighting", "syntaxHighlighting", highlights ? "done" : "", { pressed: highlights }) : undefined,
    tool("Larger", "codeSize", "", { value: "1" }),
    tool("Smaller", "codeSize", "", { value: "-1" }),
    !file.binary && kind !== "image" && !showingPreview
      ? tool(contents === undefined ? "Full file" : "Show diff", "fileContents", "files", { value: file.path }) : undefined,
    tool("Open in browser", "browse", "external"),
  ].filter(Boolean);
}

export const diffFindTitle = state => state.mobile ? "Find in changes" : "Find in diff";

export function changeWalkView(state) {
  const current = state.changePosition?.path === state.path && state.fileContents === undefined ? state.changePosition : undefined;
  const where = reviewingChanges(state) ? "comparison" : state.commit ? "commit" : "pull request";
  const index = current?.ids ? `${current.index + 1} of ${current.count}` : "";
  const edge = current?.edge ? `${current.edge > 0 ? "Last" : "First"} change in this ${where}` : "";
  const status = current?.waiting ? "Loading changes…" : [index, edge].filter(Boolean).join(" · ");
  const files = streamFiles(state);
  const currentFile = files.find(file => file.path === state.path);
  return {
    count: files.length, status, nextComment: canJumpToThread(state),
    tools: currentFile ? diffTools(state, currentFile) : undefined,
  };
}

// Hiding or showing whitespace regroups the changes: keep the walk on the group it was in.
export function regroupedPosition(state, file) {
  const position = state.changePosition;
  if (!position?.ids || position.path !== state.path) return position;
  const groups = changeGroups(file?.patch, state.hideWhitespace);
  const chosen = new Set(position.ids);
  const index = groups.findIndex(group => group.some(id => chosen.has(id)));
  return index < 0 ? undefined : { path: state.path, ids: groups[index], index, count: groups.length, edge: 0 };
}

export function outdatedSummary(state, path) {
  if (state.commit) return;
  const threads = outdatedThreads(state, path);
  if (!threads.length) return;
  const unresolved = threads.filter(thread => threadNeedsResolution(thread, state.data?.author ?? source(state).author)).length;
  const count = threads.length;
  return { threads, unresolved, title: `${count} comment${count === 1 ? "" : "s"} on ${state.mobile ? "changed code" : "code that has since changed"}` };
}
