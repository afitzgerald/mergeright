// Pure helpers shared by detail.js (legacy renderer) and the Vue detail sections. They take the
// detail state (ui/detail-state.js) as an argument, so Node tests can run them without Vue.
import { escape, login, sizedAvatar } from "./markup.js";
import { threadNeedsResolution } from "./review-thread.js";

export const tierIcons = ["merge", "conflict", "cross", "history", "bubble", "personPlus", "overdue", "clock", "eye", "more"];
export const tierNames = [
  "Ready to merge", "Merge conflicts", "Checks failing", "Re-review requested",
  "Unresolved comments", "Needs a reviewer", "Review overdue", "Overdue",
  "Awaiting review", "Everything else",
];
export const failingCheck = /failure|failed|error|action_required|timed_out/i;
export const runningCheck = /running|pending|queued|in_progress|waiting|requested|expected/i;
export const checkState = (item) => item.state ?? item.conclusion ?? item.status ?? "";
// GitHub keeps an Actions job queued until a runner picks it up.
export const waitingForRunner = (item) => item.actionsJob === true && /^queued$/i.test(checkState(item));

export const failureTitles = {
  testFailure: "Test failure", compileError: "Build error", typeError: "Type error",
  lintError: "Lint", dependency: "Dependency", timeout: "Timeout",
  infrastructure: "Infrastructure", unknown: "Failure",
};

export const activityDate = item => Date.parse(item?.createdAt) || 0;

export function formatCheckDuration(milliseconds, compact = false) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return "";
  const seconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  if (minutes) return compact ? `${minutes}m` : `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

export function elapsedCheckDuration(started, now, waiting = false) {
  const duration = formatCheckDuration(Math.max(0, now - started));
  return waiting ? `Waiting for a runner · ${duration}` : `${duration} elapsed`;
}

// { text, started }: `started` is set while the run is unfinished, so the view can tick it.
export function checkDuration(item, compact = false, now = Date.now()) {
  // Legacy commit statuses only report when the status was posted.
  if (String(item.id).startsWith("status:")) return {};
  const started = Date.parse(item.startedAt);
  if (!Number.isFinite(started)) return {};
  if (item.completedAt) return { text: formatCheckDuration(Date.parse(item.completedAt) - started, compact) };
  if (!runningCheck.test(checkState(item))) return {};
  return { text: elapsedCheckDuration(started, now, waitingForRunner(item)), started };
}

// The GitHub avatar over the monogram, which shows while it
// loads and stays when there is no image (the demo) or it fails (app.js hides a failed <img>).
export function avatar(name, initials, url) {
  const monogram = (initials ?? String(name ?? "").split(/[\s_-]+/).slice(0, 2)
    .map((word) => word[0] ?? "").join("").toUpperCase()) || "?";
  let image = "";
  try {
    const href = new URL(url);
    if (href.protocol === "https:" && !href.username && !href.password) image = `<img src="${escape(sizedAvatar(href))}" alt="" decoding="sync">`;
  } catch {
    // No avatar URL.
  }
  return `<span class="review-avatar" title="${escape(name)}" aria-hidden="true">${escape(monogram)}${image}</span>`;
}

// Diff stat counts and the bar of five: rounded share of additions, no floor or cap.
export function diffStatParts(item, showZero = false) {
  const added = Number(item.additions ?? 0);
  const removed = Number(item.deletions ?? 0);
  const size = added + removed;
  if (!size && !showZero) return undefined;
  const greens = size ? Math.round(added / size * 5) : 0;
  return {
    added: added.toLocaleString("en-US"), removed: removed.toLocaleString("en-US"),
    bars: Array.from({ length: 5 }, (_, index) => !size ? "empty" : index < greens ? "up" : "down"),
  };
}

export function diffStats(item, showZero = false) {
  const parts = diffStatParts(item, showZero);
  if (!parts) return "";
  return `<span class="diff-stat"><span class="positive">+${parts.added}</span> <span class="negative">−${parts.removed}</span>
      <span class="diff-bars" aria-hidden="true">${parts.bars.map(kind => `<i class="${kind}"></i>`).join("")}</span></span>`;
}

export function relativeAge(value, calendar = false, mobile = false) {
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

// The open pull request's merged fields: the inbox row, then the ranked payload, then the live PR.
export function source(state) {
  return { ...state.summary, ...state.data?.ranked, ...state.data?.pr };
}

export function hasTicket(state) {
  // Until the lookup lands, a likely ticket (a known link, or an issue key in the title or
  // branch) keeps the Linear tab in place instead of popping it in later.
  const { data, summary } = state;
  const expected = data ? data.ticketPending && data.ticketExpected : summary?.ticketExpected;
  const pr = source(state);
  return Boolean(data?.linear || data?.linearError || expected || pr.ticket || pr.ticketUrl);
}

export function visibleTab(state) {
  return state.tab === "ticket" && !hasTicket(state) ? "conversation" : state.tab;
}

export function stackItems(state) {
  const stack = state.data?.stack;
  return Array.isArray(stack) ? stack : stack?.pullRequests ?? [];
}

export function hasRunningChecks(state, pr) {
  return pr.mergeStatus?.checksRunning || runningCheck.test(pr.checks ?? "") ||
    state.data?.checks?.some(check => runningCheck.test(checkState(check)));
}

export function hasFailingChecks(state, pr) {
  return failingCheck.test(pr.checks ?? "") || state.data?.checks?.some(check => failingCheck.test(checkState(check)));
}

export function checkCounts(checks) {
  const matches = pattern => check => pattern.test(checkState(check));
  const counts = [
    ["failing", matches(failingCheck)], ["passing", matches(/^(success|passed)$/i)],
    ["running", check => runningCheck.test(checkState(check)) && !waitingForRunner(check)],
    ["waiting for a runner", waitingForRunner],
    ["cancelled", matches(/^(cancelled|canceled)$/i)], ["skipped", matches(/^(skipped|stale|neutral)$/i)],
  ];
  return counts.map(([name, test]) => [checks.filter(test).length, name])
    .filter(([count]) => count).map(([count, name]) => `${count} ${name}`).join(" · ");
}

export function outstandingChangeRequests(reviews) {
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

// The desktop tab strip: one entry per tab, with the indicator each carries.
export function tabEntries(state) {
  const { data } = state;
  const pr = source(state);
  const current = visibleTab(state);
  const entries = [];
  if (hasTicket(state)) entries.push({ id: "ticket", title: "Linear" });
  const threads = (data?.threads ?? []).filter(thread => threadNeedsResolution(thread, data?.author ?? pr.author)).length;
  const requested = outstandingChangeRequests(data?.reviews ?? []).length > 0 ||
    !data?.reviews?.length && /^changes_requested$/i.test(data?.reviewDecision ?? pr.reviewDecision ?? "");
  entries.push({ id: "conversation", title: "Conversation", requested, threads });
  entries.push({ id: "files", title: `Files (${pr.changedFiles ?? data?.files?.length ?? 0})` });
  const checks = hasFailingChecks(state, pr) ? "failing" : hasRunningChecks(state, pr) ? "running" : pr.checks === "success" ? "passed" : "";
  entries.push({ id: "checks", title: "Checks", checks });
  const stack = stackItems(state);
  if (stack.length) entries.push({ id: "stack", title: `Stack (${pr.nativeStack?.size ?? stack.length})` });
  return entries.map(entry => ({ ...entry, selected: current === entry.id }));
}

export function annotationText(item) {
  const range = item.startLine === item.endLine ? item.startLine : `${item.startLine}–${item.endLine}`;
  return `${item.path}:${range}`;
}

export function diagnosticKey(pr, check) {
  return JSON.stringify([pr.id, pr.updatedSha, pr.baseRef, check.id, check.state, check.completedAt]);
}

// The loaded diagnostics for a check, if they still belong to the current revision.
export function diagnosticFor(state, id) {
  const check = state.data?.checks?.find(item => item.id === id);
  const entry = state.diagnostics.get(id);
  if (entry && check && entry.key === diagnosticKey(source(state), check)) return entry;
}

// "Commit status · producer · Required": where a check came from.
export function checkProvenance(item) {
  if (!item.kind) return "";
  return [item.kind === "statusContext" ? "Commit status" : "Check run",
    item.producer, item.required === true ? "Required" : item.required === false ? "Optional" : ""]
    .filter(Boolean).join(" · ");
}

// An https provider page for the check, or undefined (credentials and other schemes are refused).
export function checkRunUrl(item) {
  try {
    const url = new URL(item.url || item.detailsUrl);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch { /* Some reported checks have no provider page. */ }
}

// Checks rows group by workflow, failing groups first, and sort failing runs first within a group.
export function checkGroups(checks) {
  const stateWeight = state => failingCheck.test(state) ? 0 : runningCheck.test(state) ? 1 :
    /^(cancelled|canceled|stale)$/i.test(state) ? 2 : /^(skipped|neutral)$/i.test(state) ? 3 : 4;
  const groups = new Map();
  for (const check of checks) {
    const group = check.workflow || check.appName || "Checks";
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(check);
  }
  const groupWeight = items => Number(!items.some(item => failingCheck.test(checkState(item))));
  return [...groups].sort(([a, left], [b, right]) => groupWeight(left) - groupWeight(right) || a.localeCompare(b))
    .map(([title, items]) => [title, [...items].sort((a, b) =>
      stateWeight(checkState(a)) - stateWeight(checkState(b)) || (a.name ?? "").localeCompare(b.name ?? ""))]);
}

// The phone list groups by outcome instead of workflow.
export function phoneCheckGroups(checks) {
  const groups = new Map([["Failing", []], ["Running", []], ["Finished", []]]);
  for (const item of checks) {
    const state = checkState(item);
    groups.get(failingCheck.test(state) ? "Failing" : runningCheck.test(state) ? "Running" : "Finished").push(item);
  }
  return [...groups].filter(([, items]) => items.length);
}

// [tone, glyph, symbol] for a check's status icon.
export function checkAppearance(state, phone) {
  return failingCheck.test(state) ? ["negative", "failureCheck", "xmark.octagon.fill"]
    : runningCheck.test(state) ? phone ? ["pending", "clock", "clock"] : ["pending", "dottedCircle", "circle.dotted"]
    : /^(success|passed)$/i.test(state) ? ["positive", "successCheck", "checkmark.circle.fill"]
    : /^(cancelled|canceled)$/i.test(state) || phone && /^stale$/i.test(state) ? ["muted", "slashCircle", "slash.circle"]
    : phone && !/^(skipped|neutral)$/i.test(state) ? ["muted", "circle", "circle"]
    : ["muted", "minusCircle", "minus.circle"];
}

// One check's row: what to show and which controls it has.
export function checkRow(state, item, { reports, now, loading, mobile }) {
  const status = checkState(item);
  const report = reports.get(String(item.id));
  const expandable = failingCheck.test(status) || Boolean(report);
  const [tone, glyph, symbol] = checkAppearance(status, mobile);
  const workflow = item.workflow && item.workflow !== item.name ? item.workflow :
    item.appName || (item.producer === "github-actions" ? "GitHub Actions" : item.producer) ||
    (!item.kind && item.actionsJob ? "GitHub Actions" : "");
  return {
    item, status, report, expandable, tone, glyph, symbol, workflow, pending: loading,
    shown: expandable && !state.toggledFailures.has(`checks:${item.id}`),
    duration: checkDuration(item, mobile, now),
    logUrl: report?.logUrl ?? item.url ?? item.detailsUrl,
    excerpt: report?.excerpt?.join("\n") ?? "",
    chip: report ? failureTitles[report.category] ?? "Failure" : "",
    runUrl: checkRunUrl(item),
    provenance: item.kind === "checkRun" && item.producer === "github-actions" && item.required == null && workflow
      ? "" : checkProvenance(item),
  };
}

// The Checks tab: grouped rows, the summary line and the rollup icon. Reads the collections the
// legacy code mutates in place, so callers re-read it after `state.paints` changes.
export function checksView(state) {
  const { data, mobile, failures, clock } = state;
  const pr = source(state);
  const checks = data?.checks ?? [];
  const reports = new Map((failures?.value ?? []).map(report => [String(report.checkId), report]));
  const suspect = [...reports.values()].filter(({ category }) => category === "timeout" || category === "infrastructure").length;
  const failed = hasFailingChecks(state, pr);
  const context = { reports, now: clock || Date.now(), loading: !failures || failures.loading, mobile };
  return {
    mobile, checks,
    truncated: data?.checkCount > checks.length ? `Showing ${checks.length} of ${data.checkCount} checks.` : "",
    empty: data?.errors?.checks ?? (mobile && pr.checks && pr.checks !== "none"
      ? "No check runs were returned for this commit." : "This repository runs no checks on pull requests."),
    groups: (mobile ? phoneCheckGroups(checks) : checkGroups(checks))
      .map(([title, items]) => [title, items.map(item => checkRow(state, item, context))]),
    counts: checkCounts(checks) || "No results yet",
    rollup: failed ? "failing" : hasRunningChecks(state, pr) ? "running" : "passed",
    hint: !suspect ? "" : suspect === reports.size ? "All failures look like infrastructure or timeouts — a re-run may be enough"
      : `${suspect} of ${reports.size} failures look infrastructural`,
    now: context.now,
  };
}

// The rank pill in the header, or undefined while the verdict row or a running check says more.
export function rankBadge(state, pr) {
  if (pr.tier === 0 && (pr.mergeStatus?.showInVerdict || hasRunningChecks(state, pr))) return undefined;
  return {
    text: tierNames[pr.tier] ?? (pr.mine ? "Mine" : "Pull request"), tier: pr.tier,
    neutral: [3, 6, 8].includes(pr.tier) && pr.bucket !== "needsMyReview",
  };
}

// The ordered rules behind the rank; the inbox reason stands in when the engine sent none.
export function rankLines(pr) {
  return pr.rankExplanation ?? (pr.reason ? [pr.reason] : []);
}

// The Linear issue the pane holds (a lookup answers { issue } or the issue itself).
export const currentTicket = state => state.data?.linear?.issue ?? state.data?.linear;

// What the Ticket tab shows besides the issue's own editing state.
export function ticketSnapshot(state) {
  const pr = source(state);
  return {
    issue: currentTicket(state),
    error: state.data?.linearError ?? (!state.data ? state.error : undefined),
    pending: Boolean(state.data?.ticketPending ?? (!state.data && state.loading)),
    url: pr.ticketUrl ?? pr.ticket?.url,
  };
}
