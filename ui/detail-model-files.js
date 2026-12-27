// What the Files tab's list, scope picker and stepper show, from the shared detail state. Plain
// JS (Node tests read it through `view.state`); DetailFiles, DetailFileList and DetailFileStepper
// render it. detail.js reuses the same helpers for the diff stream and the file commands.
import { fileOrder, filesConflictingWithBase, fileTreeRows } from "./vendor/hunkwork/index.js";
import { countFileThreads, filesNamedByChecks, filterFileList } from "./file-tree.js";
import { pathRules } from "./path-rules.js";
import { checkState, diagnosticFor, failingCheck, source } from "./detail-model.js";

export const reviewScopeTitle = "Changes since my last review";

// File status badge letter: nothing special for a modified file.
export function fileMark(file) {
  if (file.status === "removed" || file.status === "deleted") return "D";
  if (file.status === "changed") return "M";
  return String(file.status ?? "M").charAt(0).toUpperCase();
}

export function reviewRange(state) {
  const { lastReviewedSha, updatedSha } = source(state);
  return lastReviewedSha && updatedSha && lastReviewedSha !== updatedSha
    ? `${lastReviewedSha}...${updatedSha}` : undefined;
}

export const reviewingChanges = state => Boolean(state.commit?.includes("..."));

export function startsFolded(file) {
  return file?.status === "removed" || Number(file?.additions ?? 0) + Number(file?.deletions ?? 0) > 1500;
}

export function isFolded(state, path) {
  return state.fileFolds.get(path) ?? startsFolded((state.commitFiles ?? state.data?.files ?? []).find(file => file.path === path));
}

export function isTestFile(path) {
  const parts = path.split("/");
  const name = parts.pop();
  return parts.some(part => /^(?:tests?|specs?|__tests__|__snapshots__|testdata|androidTest|e2e|cypress)$/i.test(part) ||
    /(?:Tests|UITests)$/.test(part)) ||
    /^(?:test[_.-]|conftest\.py$)|[_.-](?:tests?|specs?)\./i.test(name) ||
    /(?:Test|Tests|Spec|Specs)\.[^.]+$/.test(name);
}

export const hidesTestFiles = state => state.hideTestFilesOverride ?? (state.settings.hideTestFiles === true);
export const loadedScopeFiles = state => state.commitFiles ?? state.data?.files ?? [];

export function scopedFiles(state) {
  const files = loadedScopeFiles(state);
  return fileOrder(hidesTestFiles(state) ? files.filter(file => !isTestFile(file.path)) : files);
}

export function fileListInfo(state, files) {
  const unresolved = countFileThreads(state.data?.threads, state.data?.author ?? source(state).author);
  const reports = state.indicators;
  const inferred = filesNamedByChecks(files, reports.failures.filter(report =>
    !diagnosticFor(state, report.checkId)?.value?.annotations?.length));
  const exact = new Set((state.data?.checks ?? []).filter(check => failingCheck.test(checkState(check)))
    .flatMap(check => diagnosticFor(state, check.id)?.value?.annotations?.map(item => item.path) ?? []));
  const failing = new Set([...exact, ...inferred]);
  const conflicts = filesConflictingWithBase(state.data?.files ?? files, reports.basePaths);
  const bookmarks = new Set(state.data?.bookmarks ?? []);
  return { bookmarks, unresolved, failing, conflicts, exact };
}

// The files the list shows: Mac filters by the scope and path box, the phone by bookmarks.
export function fileList(state, files = scopedFiles(state), info = fileListInfo(state, files)) {
  if (!state.mobile) return filterFileList(files, state.fileListState, info);
  const marked = state.data?.bookmarks ?? [];
  return files.filter(file => !state.bookmarkFilter || marked.includes(file.path));
}

export const reportedFileCount = state =>
  Number(state.data.pr?.changedFiles ?? state.data.changedFiles ?? source(state).changedFiles);

// "Changes since my last review" banner, or the note left when that comparison failed.
export function scopeBanner(state) {
  if (reviewingChanges(state)) return { review: true };
  return state.scopeNotice ? { notice: state.scopeNotice } : undefined;
}

// The commit picker's options. `show` is false when there is nothing to choose between.
export function commitPicker(state) {
  const commits = (state.data.commits ?? []).map(item => {
    const sha = item.oid ?? item.sha ?? "";
    const subject = item.messageHeadline ?? item.message?.split("\n", 1)[0] ?? sha;
    // Mac and iPhone pickers both read "<short sha>  <subject>".
    return { sha, title: `${sha.slice(0, 7)}${state.mobile ? " " : " "} ${subject}` };
  });
  const range = reviewRange(state);
  const allTitle = `All ${commits.length} commits`;
  return {
    commits, range, allTitle, selected: state.commit ?? "",
    show: (commits.length > 1 || Boolean(range)) && !(state.mobile && state.bookmarkFilter),
    // The iPhone row shows the chosen scope's title over the invisible <select>.
    title: reviewingChanges(state) ? reviewScopeTitle : commits.find(item => item.sha === state.commit)?.title ?? allTitle,
  };
}

// The notice above the list: a failed refresh, or "Showing N of M changed files".
export function filesNotice(state, shown, chosen) {
  if (state.commit || !shown || state.mobile && (chosen || state.bookmarkFilter)) return undefined;
  const error = state.data.errors?.files;
  if (error) {
    return { error: String(error.message ?? error),
      text: `Showing ${shown} previously loaded file${shown === 1 ? "" : "s"}.` };
  }
  const total = reportedFileCount(state);
  return total > shown ? { text: `Showing ${shown} of ${total} changed files.` } : undefined;
}

// What the list says when it has no rows: { tone, text, strong?, retry?, loading? }.
export function emptyFileList(state, files = scopedFiles(state)) {
  if (!files.length && hidesTestFiles(state) && loadedScopeFiles(state).length) {
    return { text: "All changed files in this scope are tests." };
  }
  if (state.bookmarkFilter) return { text: "No bookmarks. Bookmark a file from its header in the diff." };
  if (reviewingChanges(state) && !state.commitFiles?.length) return { text: "No file changes since your last review." };
  const error = state.commit ? null : state.data.errors?.files;
  const total = reportedFileCount(state);
  if (!state.commit && state.data.filesPending) return { text: "Loading files…", loading: true };
  if (!(state.commitFiles ?? state.data.files)?.length) {
    if (error) return { error: true, text: `Couldn’t load the file list. ${error.message ?? error}`, retry: true };
    if (total > 0) return { text: "GitHub hasn’t produced this diff yet.", retry: true };
    if (total === 0) return { text: "No file changes." };
  }
  const memory = state.fileListState;
  if (!state.mobile && (memory.scope !== "all" || memory.filter.trim())) {
    return { empty: true, strong: "No files match", text: memory.filter.trim() ?
      `Nothing matches “${memory.filter}”.` : "This filter hides every changed file." };
  }
  return { text: "No files to show." };
}

// Everything the list renders, in one read.
export function fileListView(state) {
  const files = scopedFiles(state);
  const info = fileListInfo(state, files);
  const listed = fileList(state, files, info);
  const memory = state.fileListState;
  const stats = files.reduce((total, file) => ({
    additions: total.additions + (Number(file.additions) || 0),
    deletions: total.deletions + (Number(file.deletions) || 0),
  }), { additions: 0, deletions: 0 });
  const rows = listed.length && !state.mobile ? fileTreeRows(listed, memory) : [];
  return {
    files, info, listed, memory, stats, rows, rules: pathRules(state),
    marked: files.filter(file => info.bookmarks.has(file.path)).length,
    empty: (state.mobile ? listed.length : rows.length) ? undefined : emptyFileList(state, files),
  };
}

export const hasBookmarksToReview = state => {
  const bookmarks = state.data.bookmarks ?? [];
  return !state.bookmarkFilter && bookmarks.length > 0 &&
    scopedFiles(state).some(file => bookmarks.includes(file.path));
};

// The phone's Done / previous / next controls; undefined while the open file is not in scope.
export function fileStepperView(state) {
  const done = { title: hasBookmarksToReview(state) ? "Opens bookmarked files" : "Back to the pull request" };
  if (!state.path) return { done };
  const files = scopedFiles(state);
  const index = files.findIndex(file => file.path === state.path);
  if (index < 0) return undefined;
  const stepping = fileList(state);
  const marked = new Set(stepping.map(file => file.path));
  const place = stepping.findIndex(file => file.path === state.path);
  return {
    done, navigation: true,
    previous: files.slice(0, index).findLast(file => marked.has(file.path))?.path,
    next: files.slice(index + 1).find(file => marked.has(file.path))?.path,
    position: `${place < 0 ? "–" : place + 1} of ${stepping.length}`,
  };
}
