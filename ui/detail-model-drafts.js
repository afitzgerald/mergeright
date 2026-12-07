// Review drafts and the review composer, as plain functions of the detail state
// (ui/detail-state.js: `drafts`, `queued`, `composer`, `draftQuote`), so Node tests can drive them.
import { lineLabel } from "./diff-comment.js";
import { source } from "./detail-model.js";

export const newDraft = () => ({ lines: [], summary: "", comment: "", replies: new Map() });

// Opening a pull request keeps its draft (a typed review is never lost) and points `queued` at
// that draft's own line list, so queueing a line writes the draft.
export function selectDraft(state, id) {
  if (id && !state.drafts.has(id)) state.drafts.set(id, newDraft());
  state.queued = state.drafts.get(id)?.lines ?? [];
  state.inlineTarget = undefined;
  state.composer = undefined;
  state.draftQuote = "";
}

export const hasQueuedDraft = (state, id) => Boolean(state.drafts.get(id)?.lines.length);

/** Removes only what an approval sent; text or comments added during the hold stay. */
export function clearSentDraft(state, id, sent) {
  const draft = state.drafts.get(id);
  if (!draft) return;
  if (draft.summary === sent.summary) draft.summary = "";
  for (const line of sent.lines) {
    const index = draft.lines.indexOf(line);
    if (index >= 0) draft.lines.splice(index, 1);
  }
}

export function resetDraft(state, id) {
  const draft = state.drafts.get(id);
  if (!draft) return;
  draft.lines.length = 0;
  draft.summary = "";
}

// iPhone gates review on viewerCanReview (open, not draft, not yours); Mac only on
// !viewerDidAuthor and disables the buttons when the PR is not open.
export const isOpen = pr => !pr.state || String(pr.state).toLowerCase() === "open";
export const canReview = (state, pr) => state.mobile ? pr.viewerCanReview === true : !pr.viewerDidAuthor;

// What the composer shows: `comment` is the plain-comment variant, otherwise the review form
// (`decision` is the event the primary button posts).
export function composerView(state) {
  const pr = source(state);
  const draft = state.drafts.get(state.selected);
  const comment = state.composer === "comment";
  const decision = state.composer === "APPROVE" || state.composer === "REQUEST_CHANGES" ? state.composer : "COMMENT";
  const lines = (comment ? [] : state.queued).map(item => ({ ...item, label: lineLabel(item) }));
  const text = (comment ? state.draftQuote : draft?.summary) ?? "";
  if (!state.mobile) {
    return {
      mobile: false, comment, decision, text, lines, open: isOpen(pr), canReact: canReview(state, pr),
      repo: pr.repo?.fullName ?? pr.repo ?? "", number: pr.number ?? "",
      shortcut: state.mac ? "⌘↵" : "Ctrl+Enter",
    };
  }
  const heading = { REQUEST_CHANGES: "Request changes", APPROVE: "Approve" }[decision] ?? "Comment";
  return {
    mobile: true, comment, decision, text, lines, heading,
    submit: { REQUEST_CHANGES: "Request", APPROVE: "Approve" }[decision] ?? "Post",
    prompt: { REQUEST_CHANGES: "What needs to change?", APPROVE: "Anything to add? Optional." }[decision] ?? "Say something useful.",
    disabled: decision !== "APPROVE" && !text.trim() && !lines.length,
  };
}
