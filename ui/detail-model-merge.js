// What the action bar, the merge confirmation and the security banner show, read from the detail
// state. Pure functions of (state): detail.js uses the blockers in its merge commands, the Vue
// sections render the views, and Node tests assert on them.
import { label, login } from "./markup.js";
import { hasFailingChecks, hasRunningChecks, source } from "./detail-model.js";

const preferredOrder = (methods, preferred) =>
  methods.includes(preferred) ? [preferred, ...methods.filter(method => method !== preferred)] : methods;

export function finishedMergeState(state, pr) {
  const value = (state.data?.state ?? pr.state ?? "").toLowerCase();
  return value === "closed" || value === "merged" ? value : "";
}

export function authoredByViewer(state, pr) {
  const author = login(pr.author).toLowerCase();
  if (state.viewerLogins.some(viewer => viewer.toLowerCase() === author)) return true;
  if (pr.viewerDidAuthor !== undefined) return pr.viewerDidAuthor === true;
  return Boolean(pr.mine || state.data?.ranked?.mine);
}

export function needsRereview(pr) {
  return pr.rerequested || pr.tier === 3;
}

export function finalMergeBlock(state, pr) {
  const finished = finishedMergeState(state, pr);
  if (finished) return `Already ${finished}`;
  if (state.queueDetail?.inQueue) return "In the merge queue";
  const later = state.mergeLater;
  if (later?.updatingBranch && later.head === pr.updatedSha && later.base === pr.baseRef) {
    return "GitHub accepted the branch update. Waiting for the new revision.";
  }
  if (pr.mergeStatus?.final) return pr.mergeStatus.reasons?.[0] || "This can’t be merged";
  return "";
}

export function stackMergeBlock(state, pr) {
  if (finishedMergeState(state, pr) || !authoredByViewer(state, pr) || pr.nativeStack || !(pr.stackPosition > 1)) return "";
  return pr.stackBase ? `Merge #${pr.stackBase.number} first` : "Merge its base first";
}

export function mergeBlock(state, pr) {
  const final = finalMergeBlock(state, pr);
  if (final) return final;
  return stackMergeBlock(state, pr) || pr.mergeStatus?.reasons?.[0] ||
    (!pr.nativeStack && pr.stackPosition > 1 ? "Merge its base first" : "") ||
    (hasRunningChecks(state, pr) ? "Checks still running" : "");
}

// Why the open merge confirmation no longer applies; empty while it still does.
export function mergeConfirmationBlock(state, pr) {
  const blocker = finalMergeBlock(state, pr) || stackMergeBlock(state, pr);
  if (blocker || !state.mergeVisible) return blocker;
  const { checksOverride, bypassReasons } = state.mergeVisible;
  const status = pr.mergeStatus;
  if (hasRunningChecks(state, pr) || checksOverride) {
    if (!checksOverride || !status?.canOverrideChecks ||
        Boolean(bypassReasons) !== Boolean(status.requiresBypass) ||
        JSON.stringify(checksOverride) !== JSON.stringify(status.reasons)) {
      return "The checks or merge requirements changed. Open the merge confirmation again.";
    }
  }
  return "";
}

export function mergeMethods(state) {
  if (source(state).mergeQueueEnabled) return ["queue"];
  return (state.data?.mergeMethods ?? ["merge", "squash", "rebase"]).map(item =>
    typeof item === "string" ? item.toLowerCase() : item.id);
}

export function mergeMethodTitle(method) {
  return { queue: "Add to merge queue", merge: "Create a merge commit", squash: "Squash and merge", rebase: "Rebase and merge" }[method] ?? label(method);
}

export function queueStatus(state) {
  const queue = state.queueDetail;
  if (!queue?.inQueue) return queue?.exitReason ? `Left the merge queue: ${label(queue.exitReason)}` : "";
  const wait = Number(queue.estimatedTimeToMerge);
  return [
    Number.isInteger(queue.position) ? `Queue position ${queue.position}` : "In the merge queue",
    queue.state && label(queue.state),
    wait > 0 && `About ${Math.ceil(wait / 60)} min`,
    "GitHub checks the combined merge revision",
  ].filter(Boolean).join(" · ");
}

// The Merge split button's method menu.
function methodMenu(state, pr, title, bypass) {
  const mobile = state.mobile;
  const ordered = [...preferredOrder(mergeMethods(state), state.settings.defaultMergeMethod)];
  if (mobile) ordered.reverse();
  return {
    title, bypass, mobile,
    summary: mobile ? { glyph: bypass ? "shieldWarning" : "merge", symbol: bypass ? "exclamationmark.shield" : undefined,
      text: bypass ? "Merge, Bypassing Rules" : "Merge" } : undefined,
    reason: mobile && bypass ? pr.mergeStatus?.reasons?.join(" · ") : "",
    items: ordered.map(method => ({
      title: mergeMethodTitle(method) + (bypass ? ", Bypassing Rules…" : ""), action: "mergeForm", value: method,
    })),
  };
}

// The primary button on iPhone, chosen by the engine's phonePrimary.
function phonePrimary(state, pr, { canMerge, approve, main }) {
  switch (pr.phonePrimary) {
    case "merge":
      return canMerge ? { title: "Merge", action: "mergeForm", glyph: "merge", kind: "phone-primary merge-prominent" } : main;
    case "approve": return approve(true);
    case "whyItFailed":
      return pr.conflicted || hasFailingChecks(state, pr)
        ? { title: pr.conflicted ? "Open in browser" : "See the failing build", action: pr.conflicted ? "browse" : "failingRun",
            glyph: pr.conflicted ? "external" : "cross", kind: "phone-primary failure-prominent" }
        : main;
    case "askForReview":
      return { title: "Ask for a review", action: "tab", glyph: "personPlus", value: "reviewers", kind: "phone-primary merge-prominent" };
    default: return main;
  }
}

// The action bar draws from the inbox PR, so it is up before the detail arrives. Every button is
// a ReviewButton spec: { title, action, glyph, kind, value, hiddenTitle, disabled, symbol, label }.
export function actionBarView(state) {
  const pr = source(state);
  const mobile = state.mobile;
  const stackBlock = stackMergeBlock(state, pr);
  const failed = pr.mergeRequest?.status === "failed";
  const blocker = failed ? `Merge failed — ${pr.mergeRequest.message}` : mergeBlock(state, pr);
  const btn = (title, action, glyph, options) => ({ title, action, glyph, ...options });
  if (finishedMergeState(state, pr)) {
    return mobile ? undefined : { finished: true, blocker, merge: btn("Merge…", "mergeForm", "merge", { disabled: true }) };
  }
  const open = !pr.state || String(pr.state).toLowerCase() === "open";
  const canApprove = mobile ? pr.viewerCanReview === true : !pr.viewerDidAuthor;
  const canSetDraft = open && (pr.viewerDidAuthor === true || (state.data?.canUpdate ?? pr.canUpdate) === true);
  const draftAction = pr.draft ? "ready" : "draft";
  const draftTitle = (pr.draft ? "Ready for review" : "Convert to draft") + (authoredByViewer(state, pr) ? "" : "…");
  const mergeAvailable = mergeMethods(state).length > 0 && !finalMergeBlock(state, pr) && !stackBlock;
  const waiting = Boolean(hasRunningChecks(state, pr));
  const canMerge = mergeAvailable && !waiting;
  const bypass = Boolean(!stackBlock && pr.mergeStatus?.requiresBypass);
  const mergeLabel = !waiting && bypass ? "Merge, bypassing rules…" : pr.mergeQueueEnabled ? "Add to merge queue…" : "Merge…";
  const choices = canMerge ? methodMenu(state, pr, mergeLabel, bypass) : undefined;
  const overrideLabel = `${pr.mergeQueueEnabled ? "Queue" : "Merge"} with unfinished checks${bypass ? ", bypassing rules" : ""}`;
  const override = mergeAvailable && pr.mergeStatus?.canOverrideChecks
    ? btn(`${overrideLabel}…`, "mergeWithUnfinishedChecks", bypass ? "shieldWarning" : "clock") : undefined;
  const queued = state.queued.length;
  const queuedLabel = queued ? `${queued} line ${queued === 1 ? "comment" : "comments"} queued · Review` : "";
  const rerequested = needsRereview(pr);
  const approved = !rerequested && pr.viewerReviewState === "approved";
  const approve = (prominent = false) => btn("Approve", "approve", approved ? "doneFilled" : "done", {
    kind: (prominent ? "approve-prominent" : "approve-action") + (approved ? " approved" : ""),
    hiddenTitle: mobile && !prominent,
  });
  const compose = btn(mobile ? "Comment" : "Submit review", "compose", "bubble", {
    value: mobile && !queued ? "comment" : "review", kind: "phone-primary", symbol: mobile ? "bubble.left" : undefined,
  });
  const main = mobile ? phonePrimary(state, pr, { canMerge, approve, main: compose }) : compose;
  const later = state.mergeLater;
  const autoMerge = later?.autoMerge ? (later.queue ? ["queue"] : later.methods ?? []).map(method =>
    btn(later.methods?.length > 1 ? `Merge when ready (${label(method)})…` : "Merge when ready…", "autoMerge", "clock", { value: method })) : [];
  const draft = canSetDraft ? btn(draftTitle, draftAction, mobile ? pr.draft ? "paperPlane" : "pencil" : "",
    mobile ? { symbol: pr.draft ? "paperplane" : "pencil.and.outline" } : {}) : undefined;
  const menu = (mobile ? [
    btn("Close pull request", "close", "cross", { kind: "negative" }), "hr",
    btn("Copy link", "copyLink", "link"), btn("Open in browser", "browse", "compass"), "hr",
    draft, choices && { methods: choices }, override, ...autoMerge,
    canApprove && btn("Approve with comment…", "compose", "check", { value: "APPROVE", symbol: "checkmark.bubble" }),
    btn("Comment", "compose", "bubble", { value: "comment", symbol: "bubble.left" }),
  ] : [
    btn("Comment", "compose", "bubble", { value: "comment" }),
    canApprove && btn("Approve with comment…", "compose", "check", { value: "APPROVE" }),
    canApprove && btn("Request changes", "compose", "", { value: "REQUEST_CHANGES" }),
    draft, override, ...autoMerge,
    btn("Open in browser", "browse", "external"), btn("Copy link", "copyLink", ""), btn("Copy Title", "copyTitle", ""),
    btn("Reload", "reload", ""), btn("Mute repository", "muteRepo", "bell"), btn("Mute author", "muteAuthor", "bell"),
    btn("Close pull request", "close", "", { kind: "negative" }),
  ]).filter(Boolean);
  const base = pr.stackBase;
  return {
    mobile, blocker, menu, main,
    progress: queueStatus(state) || (later?.autoMergeEnabled ? "GitHub auto-merge is enabled." : ""),
    queuedLabel,
    queueAction: queuedLabel ? btn(mobile ? queuedLabel : `Draft · ${queued}`, "compose", "", { value: "review", kind: "queue-action" }) : undefined,
    rerequested: !mobile && rerequested,
    approve: canApprove ? approve() : undefined,
    // iPhone shows the plain Approve unless the primary button already is the prominent one.
    secondaryApprove: mobile && canApprove && main.action !== "approve" ? approve() : undefined,
    requestChanges: mobile && canApprove
      ? btn("Request changes", "compose", "bubble", { value: "REQUEST_CHANGES", hiddenTitle: true, symbol: "exclamationmark.bubble" }) : undefined,
    merge: btn(mergeLabel, "mergeForm", "merge", {
      disabled: !canMerge, label: bypass ? "Merge…" : "Merge", symbol: bypass ? "exclamationmark.shield" : "arrow.triangle.merge",
    }),
    choices,
    stackLink: base ? btn(pr.nativeStack ? `Open base PR #${base.number}` : `Open #${base.number} to merge first`, "openPR",
      pr.nativeStack ? "stack" : "lock", { value: base.id }) : undefined,
    reason: blocker && !(base && blocker === stackBlock) ? blocker : "",
    updateBranch: later?.updateBranch ? btn("Update branch…", "updateBranch", "refresh") : undefined,
  };
}

// The confirmation sheet for the merge request in state.mergeVisible.
export function mergeConfirmationView(state) {
  const pr = source(state);
  const data = state.data ?? {};
  const { method, bypassReasons, checksOverride, stack, queue } = state.mergeVisible;
  const blockedStack = Boolean(bypassReasons?.length && stack?.pulls.length > 1);
  const warning = bypassReasons || checksOverride;
  return {
    mobile: state.mobile, warning: Boolean(warning), blockedStack,
    title: checksOverride ? `${queue ? "Queue" : "Merge"} with unfinished checks${bypassReasons ? " and bypass GitHub rules" : ""}?`
      : bypassReasons ? "Merge, bypassing the rules?" : `Merge ${pr.repo ?? data.repo ?? ""} #${pr.number ?? data.number ?? ""}?`,
    warningText: warning ? `${bypassReasons ? (blockedStack ? "Merge requirements: " : "Skips: ") : ""}${(bypassReasons ?? checksOverride).join(" · ")}.` : "",
    summary: warning ? undefined : {
      title: pr.title,
      lines: (Number(data.additions ?? pr.additions ?? 0) + Number(data.deletions ?? pr.deletions ?? 0)).toLocaleString(),
      files: (pr.changedFiles ?? data.files?.length ?? 0).toLocaleString(),
    },
    stopWaiting: Boolean(checksOverride && !bypassReasons),
    testSha: pr.mergeStatus?.testMergeSha?.slice(0, 7),
    stack: stack && { base: stack.base, verb: queue ? "queue" : "merge", pulls: stack.pulls },
    confirm: (queue ? "Add to merge queue" : mergeMethodTitle(method)) +
      (checksOverride ? " with unfinished checks" : "") + (bypassReasons ? ", Bypassing Rules" : ""),
  };
}

// Dependabot alerts fixed by merging: { unavailable } or { severity, href, single, count, names }.
export function securityBannerView(state) {
  const alerts = state.data?.securityAlerts ?? [];
  if (state.data?.errors?.securityAlerts) return { unavailable: state.data.errors.securityAlerts };
  if (!alerts.length) return undefined;
  const severities = ["low", "moderate", "high", "critical"];
  const severity = severities[Math.max(...alerts.map(alert => severities.indexOf(alert.severity)))];
  if (!severity) return undefined;
  let url;
  try { url = new URL(alerts[0].url); } catch { return undefined; }
  if (url.protocol !== "https:" || url.username || url.password) return undefined;
  const single = alerts.length === 1;
  if (!single) url.pathname = url.pathname.replace(/\/[^/]+$/, "");
  return {
    severity, single, count: alerts.length, href: url.href,
    names: new Intl.ListFormat(undefined, { style: "long", type: "conjunction" }).format([...new Set(alerts.map(alert => alert.package))]),
  };
}
