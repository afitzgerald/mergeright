// What the phone chrome, stack, reviewers and failure sections show, as plain data. The Vue
// sections in ui/components read these; Node tests read them too, since Node cannot load .vue.
// detail.js publishes the few closure-owned inputs in `state.phone` before each paint.
import { avatar, checkState, failingCheck, failureTitles, hasFailingChecks, hasRunningChecks, hasTicket, outstandingChangeRequests, runningCheck, source, stackItems, visibleTab } from "./detail-model.js";
import { conversationControl } from "./detail-model-conversation.js";
import { finishedMergeState, needsRereview } from "./detail-model-merge.js";
import { icon } from "./icons.js";
import { reviewerAvatar, reviewerRoster, reviewerStatuses, reviewerSummary } from "./reviewer-picker.js";

const passing = /^(success|passed)$/i;

export const failureText = report => report?.excerpt?.join("\n") ?? "";

export function currentRoster(state) {
  return reviewerRoster(source(state).author ?? state.data?.author, state.data?.reviewers, state.data?.reviews);
}

// The phone navigation bar: back button, title and the controls for the page.
export function navigationView(state, pr) {
  const { onDetail, files, canJump, menu } = state.phone;
  const { path, bookmarkFilter: bookmarked } = state;
  const diff = Boolean(path) && state.tab === "files";
  const name = state.tab === "files" ? path ? path.split("/").at(-1) : `${files} ${bookmarked ? "bookmarked" : files === 1 ? "file" : "files"}`
    : state.tab === "reviewers" ? "Reviewers" : state.tab === "checks" ? "Checks" : state.tab === "stack" ? "Stack" : pr.title || "Pull request";
  const controls = diff ? [
    { title: "Find in diff", action: "find", glyph: "search" },
    ...canJump ? [{ title: "Next comment", action: "nextComment", glyph: "bubble" }] : [],
    { title: "Diff options", action: "diffMenu", glyph: "more", pressed: Boolean(menu) },
  ] : onDetail ? [{ title: "Open in browser", action: "browse", glyph: "compass" }] : [];
  return {
    name, controls,
    kind: onDetail ? "phone-root-navigation" : diff ? "phone-diff-navigation" : "",
    back: { title: onDetail ? "Inbox" : diff ? "Files" : "Pull request", action: onDetail ? "back" : diff ? "backFiles" : "backDetail" },
  };
}

// The phone overview under the header: Files and Stack links, verdict rows, and the Linear/Conversation tabs.
export function overviewView(state, pr) {
  const marked = (state.data?.bookmarks ?? []).length;
  // The inbox row knows the stack before the detail loads.
  const depth = pr.stack ?? stackItems(state).length;
  return {
    changed: Math.max(pr.changedFiles ?? 0, state.data?.files?.length ?? 0), marked,
    stack: depth > 1 ? pr.stackPosition ? `${pr.stackPosition} of ${depth}` : `${depth} pull requests` : "",
    verdict: verdictView(state, pr),
    tabs: hasTicket(state) ? [["ticket", "Linear"], ["conversation", "Conversation"]]
      .map(([id, title]) => ({ id, title, selected: visibleTab(state) === id })) : [],
  };
}

// The verdict card: loud rows always, quiet rows behind one toggle. Merge text and the stack
// block come from detail.js (`state.phone`), which owns the merge status.
export function verdictView(state, pr) {
  const { data } = state;
  const { merge: mergeText, stackBlock } = state.phone;
  const checks = data?.checks ?? [];
  const count = pattern => checks.filter(item => pattern.test(checkState(item))).length;
  const fails = count(failingCheck);
  const running = count(runningCheck);
  const pass = count(passing);
  const failed = hasFailingChecks(state, pr);
  const pending = hasRunningChecks(state, pr);
  const cancelled = /cancelled|canceled/i.test(pr.checks ?? "");
  const truncated = data?.checkCount > checks.length || data?.checksTruncated;
  const counts = [fails && `${fails} failing`, running && `${running} running`, pass && `${pass} passed`].filter(Boolean);
  if (!counts.length) counts.push(checks.length ? `${checks.length} finished` :
    failed ? "Failing" : pending ? "Running" : cancelled ? "Cancelled" : pr.checks === "success" ? "Passed" : "No checks");
  if (truncated) counts.push("more not fetched");
  const result = counts.join(", ");
  const decision = data?.reviewDecision || pr.reviewDecision || "";
  const roster = currentRoster(state);
  const reviews = reviewerSummary(roster, pr.draft);
  const faces = roster.filter(person => ["pending", "re_review_requested"].includes(person.status))
    .slice(0, 3).map(reviewerAvatar).join("");
  const canApprove = pr.bucket === "needsMyReview" && pr.viewerCanReview === true;
  // Stuck = a dismissed review, or a changes-requested decision with no outstanding request card
  // to carry the words.
  const carded = outstandingChangeRequests(data?.reviews ?? []).length > 0;
  const stuck = roster.some(person => person.status === "dismissed") ||
    !carded && (/changes_requested/i.test(decision) || roster.some(person => person.status === "changes_requested"));
  const loudReviews = stuck || pr.mergeStatus?.needsApproval && !canApprove && !pr.draft;
  const loudChecks = pending && !failed || cancelled || truncated;
  const base = pr.stackBase;
  const link = finishedMergeState(state, pr) || !base ? undefined : {
    kind: "link", id: base.id, glyph: icon(pr.nativeStack ? "stack" : "lock"),
    value: pr.nativeStack ? `Open base PR #${base.number}` : `Merge #${base.number} first`,
  };
  const waitingOnStack = stackBlock || !pr.nativeStack && pr.stackPosition > 1 && !pr.mergeStatus?.reasons?.length;
  const merge = pr.mergeRequest?.status === "failed" ? `Merge failed — ${pr.mergeRequest.message}` : mergeText;
  const loudMerge = pr.mergeRequest?.status === "failed" || pr.mergeStatus?.showInVerdict || waitingOnStack || pending;
  // Check and merge state icons: filled symbols, tinted by state.
  const checkIcon = failed ? icon("cross", "negative", "xmark.octagon.fill")
    : pending ? icon("clock", "merge-verdict-wait", "clock.fill")
    : cancelled ? icon("minusCircle", "muted", "minus.circle.fill")
    : checks.length || pr.checks === "success" ? icon("done", "positive", "checkmark.circle.fill")
    : icon("dottedCircle", "muted", "circle.dashed");
  const mergeIcon = waitingOnStack ? "lock"
    : pending && !pr.mergeStatus?.reasons?.length ? "clock" : pr.mergeStatus?.verdictIcon ?? "merge";
  const mergeTone = ({merge: "positive", conflict: "negative", lock: "merge-verdict-wait", clock: "merge-verdict-wait", downCircle: "merge-verdict-wait"})[mergeIcon] ?? "muted";
  const mergeSymbol = {lock: "lock.fill", clock: "clock.fill", merge: "arrow.triangle.merge", conflict: "exclamationmark.triangle.fill", downCircle: "arrow.down.circle"}[mergeIcon];
  const approval = data?.teamApproval?.required ? data.teamApproval : undefined;
  const rows = [
    { loud: loudReviews, kind: "reviews", value: reviews, faces, approval, glyph: icon("eyeCircle") },
    { loud: loudChecks, kind: "checks", value: result, glyph: checkIcon },
    { loud: loudMerge, kind: "merge", value: merge || "Ready to merge", glyph: icon(mergeIcon, mergeTone, mergeSymbol),
      link: stackBlock && link || undefined },
  ];
  const quietLine = [!loudChecks && !failed && `Checks ${result}`, !loudReviews && `Reviews ${reviews.toLowerCase()}`,
    !loudMerge && !merge && "Ready to merge"].filter(Boolean).join(" · ");
  const quiet = rows.filter(row => !row.loud);
  return {
    rereview: Boolean(needsRereview(pr)) && !finishedMergeState(state, pr),
    link: stackBlock ? undefined : link,
    loud: rows.filter(row => row.loud),
    toggle: quiet.length ? quietLine || "Status details" : undefined,
    quiet: state.quiet ? quiet : [],
    expanded: Boolean(state.quiet),
  };
}

// "Loading conversation…" or the load error, shown while the conversation is not there.
export function loadStatusView(state) {
  return { loading: state.loading, error: state.loading ? "" : state.error, mobile: state.mobile };
}

// The stack tab: the chain of pull requests with a decision, checks and merge glyph each.
export function stackView(state) {
  const { chain, own } = state.phone;
  const pr = source(state);
  const native = pr.nativeStack;
  if (chain.length < 2 && !native) return { empty: true };
  const current = chain.findIndex(item => item.id === state.selected);
  const next = chain[(current + 1) % chain.length];
  const base = native?.baseRef ?? chain[0]?.baseRef ?? "the trunk";
  const decision = item => item.draft ? ["pencil", "draft", "pencil.circle.fill"]
    : item.reviewDecision === "approved" ? ["approveSeal", "good", "checkmark.seal.fill"]
    : item.reviewDecision === "changes_requested" ? ["bubble", "orange", "exclamationmark.bubble.fill"]
    : item.reviewDecision === "review_required" ? ["eyeCircle", "accent", "eye.circle.fill"] : ["circle", "neutral", "circle"];
  const checks = item => ({success:["doneFilled", "good", "checkmark.circle.fill"], failure:["failureCheck", "danger", "xmark.octagon.fill"],
    pending:["clock", "orange", "clock.fill"]})[item.checks] ?? ["dottedCircle", "neutral", "circle.dashed"];
  const merge = item => item.conflicted ? ["conflict", "danger", "exclamationmark.triangle.fill"]
    : item.looksReadyToMerge ? ["merge", "good", "arrow.triangle.merge"] : ["lock", "neutral", "lock"];
  const glyph = ([name, tone, symbol]) => ({ tone, html: icon(name, "", symbol) });
  return {
    base, native,
    sentence: current < 0 ? `${chain.length} pull requests in this stack`
      : `This PR is #${native?.position ?? current + 1} of ${native?.size ?? chain.length} in a stack based on ${base}`,
    instructions: own
      ? native
        ? "Merge from the base up, or select a higher PR and confirm which pull requests GitHub will merge together."
        : "Merge from the base up. Before merging the next pull request, check that it targets the intended branch."
      : "Review from the base up. Each pull request shows what changed relative to its own base.",
    walk: !own && chain.length > 1
      ? next === chain[0] ? `Start at #${next.number}` : `Review #${next.number} next` : "",
    partial: native && native.size > chain.length ? `${chain.length} of ${native.size} stack members appear in this inbox.` : "",
    cards: chain.map((item, offset) => {
      const author = item.author ?? "";
      return {
        item, index: item.position ?? offset + 1, mine: item.id === state.selected,
        face: avatar(author, author.slice(0, 1), item.authorAvatarUrl),
        glyphs: [decision(item), checks(item), merge(item)].map(glyph),
      };
    }),
  };
}

// The phone Reviewers page: standing verdicts and the "Ask again" / "Add reviewer" controls.
export function reviewersView(state) {
  const roster = currentRoster(state);
  return {
    rows: roster.map(person => {
      const status = reviewerStatuses[person.status];
      return { person, status, face: reviewerAvatar(person) };
    }),
    footer: roster.length ? reviewerSummary(roster, source(state).draft) : "",
    more: conversationControl(state, "reviewers"),
  };
}

// "Why it failed" on the phone conversation: one card per failure report. Reads collections
// detail.js mutates in place, so callers re-read it after `state.paints` changes.
export function failuresView(state) {
  const { failures, toggledFailures } = state;
  const checks = state.data?.checks ?? [];
  const counts = [["failing", failingCheck], ["running", runningCheck], ["passed", passing]]
    .map(([name, pattern]) => [checks.filter(check => pattern.test(checkState(check))).length, name])
    .filter(([count]) => count).map(([count, name]) => `${count} ${name}`);
  if (!counts.length) counts.push(checks.length ? `${checks.length} finished` : "Failing");
  if (state.data?.checkCount > checks.length) counts.push("more not fetched");
  const reading = (!failures || failures.loading) && checks.some(check => failingCheck.test(checkState(check)));
  return {
    summary: counts.join(", "), reading,
    rows: reading ? [] : (failures?.value ?? []).map(report => ({
      report, text: failureText(report), opened: toggledFailures.has(`phone:${report.checkId}`),
      chip: failureTitles[report.category] ?? "Failure",
    })),
  };
}
