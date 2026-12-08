import { source, visibleTab } from "./detail-model.js";
import { reviewingChanges, scopedFiles } from "./detail-model-files.js";

// Which sections the pane draws, in what wrappers: the one place DetailPane.vue reads, so Node tests
// can assert on the layout without Vue. `panel` is the tab body ("conversation", "files", "checks",
// "reviewers", "ticket", "stack"); no panel means the pane is loading or showing a load error.
export function paneLayout(state) {
  const { selected, mobile, tab, data, loading, error } = state;
  if (!selected) return { selected: false };
  const pr = source(state);
  const current = visibleTab(state);
  const onDetail = tab === "conversation" || tab === "ticket";
  const focused = !mobile && Boolean(globalThis.document?.body?.classList.contains("focus-mode"));
  const visible = Boolean(data);
  const phoneDiff = Boolean(mobile && tab === "files" && state.path && visible);
  const panel = visible ? current : current === "ticket" ? "ticket" : undefined;
  const readingKey = (visible || mobile && loading || current === "ticket") && onDetail
    ? mobile || current === "conversation" ? "conversationZoom" : "ticketZoom"
    : undefined;
  const chrome = !mobile && (!focused || !state.focusFolded);
  const files = panel === "files" ? scopedFiles(state) : [];
  const chosen = files.some(file => file.path === state.path);
  const finished = /merged|closed/i.test(data?.state ?? pr.state ?? "");
  return {
    selected: true, mobile, onDetail, visible, panel, readingKey, phoneDiff, loading,
    error: visible ? error : undefined,
    // Chrome above the content.
    focusStrip: !mobile && focused ? { title: `#${pr.number ?? ""} ${pr.title ?? ""}`, folded: state.focusFolded } : undefined,
    chrome,
    inlineComposer: chrome && Boolean(state.composer) && !state.mergeVisible,
    commitBanner: phoneDiff && state.commit && !reviewingChanges(state) ? state.commit.slice(0, 7) : undefined,
    // The content column. The phone overview sits above the conversation and the ticket, and
    // while the conversation loads.
    destination: Boolean(mobile && !onDetail),
    overview: Boolean(mobile && (visible ? onDetail : panel || loading && ["conversation", "ticket"].includes(tab))),
    status: !panel && (loading || Boolean(error)),
    files: { comparing: Boolean(state.comparing), chosen, hint: files.length > 0 && !chosen, divider: !mobile && chosen },
    // The line under the header shows the status message, unless a composer or sheet shows it.
    messageHere: !(state.mergeVisible || state.composer || mobile && (state.inlineTarget || mobile && tab === "files" && state.path && state.path === state.outdatedSheetPath)),
    // Below the content.
    footerActions: Boolean(mobile && onDetail),
    stepper: Boolean(mobile && visible && tab === "files"),
    commentForm: !mobile && visible && current === "conversation" && !finished,
    sheet: state.mergeVisible ? "merge" : mobile && state.composer ? "review" : undefined,
    outdatedSheet: Boolean(mobile && tab === "files" && state.path && state.path === state.outdatedSheetPath),
  };
}
