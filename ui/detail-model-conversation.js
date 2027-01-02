// What the Conversation tab shows, as plain data the Vue sections render. Takes the detail state
// (ui/detail-state.js), so Node tests can read it without Vue.
import { activityDate, checkState, failingCheck, hasFailingChecks, hasTicket, outstandingChangeRequests, relativeAge, source } from "./detail-model.js";
import { escape, externalLink, login } from "./markup.js";
import { threadNeedsResolution } from "./review-thread.js";

const graphemes = new Intl.Segmenter();

export function isLongDescription(body) {
  if (body.split("\n").filter(Boolean).length > 6) return true;
  if (body.length <= 320) return false;
  let count = 0;
  for (const _ of graphemes.segment(body)) {
    if (++count > 320) return true;
  }
  return false;
}

// Comments that quote a change request's text answer it, and show under it.
export function pinnedReplies(review, comments) {
  const plain = text => (text ?? "").replace(/[*_`]/g, "").trim().replace(/\s+/g, " ");
  const answers = [plain(review.body)];
  if (!answers[0]) return [];
  return comments.filter(comment => {
    if (activityDate(comment) <= activityDate(review)) return false;
    const quote = (comment.body ?? "").match(/^>[^\r\n]*(?:\r?\n>[^\r\n]*)*/m)?.[0];
    const quoted = plain(quote?.replace(/^[> ]+/gm, ""));
    if (!quoted || !answers.some(answer => answer.includes(quoted))) return false;
    answers.push(plain(comment.body));
    return true;
  });
}

export const canResolveThread = thread => (thread.resolved ? thread.viewerCanUnresolve : thread.viewerCanResolve) !== false;

// A "Load more" button (`cursor`) or an "unavailable" note for one paged section; undefined when complete.
export function pageControl(page, name) {
  if (!page || page.complete) return undefined;
  return { name, cursor: Boolean(page.cursor) };
}

export function conversationControl(state, section) {
  const name = section === "timeline" ? "timeline events" : section === "threads" ? "review threads" : section;
  return pageControl(state.data?.conversationPages?.[section], name);
}

// The timeline events that have a row: ready for review, converted to draft, label changes.
export function eventRow(item, mobile) {
  const kind = item.__typename ?? item.kind ?? item.type ?? "";
  const actor = mobile ? login(item.actor) : item.actor?.name || login(item.actor);
  const base = { actor, createdAt: item.createdAt, avatarUrl: item.actor?.avatarUrl };
  if (/ReadyForReview/i.test(kind)) return { ...base, glyph: "eye", text: "marked this pull request as ready for review" };
  if (kind === "ConvertToDraftEvent") return { ...base, glyph: "pencil", text: "converted this pull request to draft" };
  if (/LabeledEvent|UnlabeledEvent/i.test(kind) && item.label?.name) {
    return { ...base, glyph: "tag", text: /Unlabeled/i.test(kind) ? "removed" : "added", label: item.label };
  }
  if (/^(Assigned|Unassigned)Event$/i.test(kind)) {
    const target = item.assignee;
    const targetLogin = login(target);
    if (!targetLogin) return;
    const actorLogin = login(item.actor);
    const self = Boolean(actorLogin && actorLogin.toLowerCase() === targetLogin.toLowerCase());
    const targetName = mobile ? targetLogin : target?.name || targetLogin;
    const assigned = /^Assigned/i.test(kind);
    const text = self
      ? assigned ? "self-assigned this" : "removed their assignment"
      : assigned ? `assigned ${targetName}` : `unassigned ${targetName}`;
    return { ...base, glyph: "person", text };
  }
}

// Consecutive commits are a display group. GitHub gives us their authors,
// but no push boundary or pusher.
export function commitRow(commits, mobile) {
  const authors = new Set();
  const items = commits.map(commit => {
    const actor = commit.author;
    const handle = typeof actor === "string" ? actor : actor?.user?.login || actor?.login;
    const author = (!mobile && actor?.name) || handle || actor?.name;
    if (author) authors.add(handle ? `login:${handle.toLowerCase()}` : `name:${author}`);
    return {
      author, avatarUrl: actor?.avatarUrl ?? actor?.user?.avatarUrl,
      sha: (commit.sha ?? commit.oid ?? "").slice(0, 7),
      subject: String(commit.messageHeadline ?? commit.message ?? "").split("\n")[0],
    };
  });
  const complete = items.every(item => item.author);
  const singleAuthor = complete && authors.size === 1;
  return {
    commits: items, createdAt: commits.at(-1).createdAt,
    author: singleAuthor ? items[0].author : undefined,
    avatarUrl: singleAuthor ? items[0].avatarUrl : undefined,
    authorCount: complete ? authors.size : undefined,
  };
}

// Mac review event symbol, tone and sentence for a review with no text.
export function reviewEvent(item) {
  const [glyph, symbol, tone, sentence] = {
    approved: ["doneFilled", "checkmark.circle.fill", "good", "approved these changes"],
    changes_requested: ["cross", "xmark.circle.fill", "danger", "requested changes"],
    dismissed: ["back", "arrow.uturn.backward.circle", "neutral", "had a review dismissed"],
    pending: ["clock", "clock", "orange", "has a pending review"],
  }[String(item.state ?? "").toLowerCase()] ?? ["bubble", "bubble.left", "neutral", "reviewed"];
  const author = login(item.author);
  return { glyph, symbol, tone, sentence, author, shown: item.authorName || author.charAt(0).toUpperCase() + author.slice(1) };
}

export function threadsByFile(threads) {
  const files = new Map();
  for (const thread of threads) {
    const file = thread.path || "General";
    files.set(file, [...files.get(file) ?? [], thread]);
  }
  return [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([file, list]) => [file, list.sort((a, b) => (a.line ?? 0) - (b.line ?? 0))]);
}

export function conversationView(state) {
  const { mobile, data } = state;
  const pr = source(state);
  const reviews = [...(data.reviews ?? [])].sort((a, b) => activityDate(a) - activityDate(b));
  const comments = [...(data.comments ?? [])].sort((a, b) => activityDate(a) - activityDate(b));
  const requests = outstandingChangeRequests(reviews);
  const requestIds = new Set(requests.map(review => review.id).filter(Boolean));
  const threads = data.threads ?? [];
  const unpinned = threads.filter(thread => !requestIds.has(thread.comments?.[0]?.reviewId));
  const author = login(data.author ?? pr.author);
  const pending = unpinned.filter(thread => threadNeedsResolution(thread, author)).sort(mobile
    ? (a, b) => activityDate(a.comments?.[0]) - activityDate(b.comments?.[0])
    : (a, b) => String(a.path ?? "General").localeCompare(b.path ?? "General") || (a.line ?? 0) - (b.line ?? 0));
  const authorThreads = unpinned.filter(thread => !thread.resolved && !threadNeedsResolution(thread, author));
  const settled = unpinned.filter(thread => thread.resolved);
  const canQuote = mobile || !/merged|closed/i.test(data.state ?? pr.state ?? "");
  const renderedReplies = new Set();
  const pinned = requests.map(review => {
    const own = review.id ? threads.filter(thread => thread.comments?.[0]?.reviewId === review.id) : [];
    const submittedAt = activityDate(review);
    const answered = (submittedAt && pr.headCommittedAt > submittedAt / 1000)
      || (own.length && own.every(thread => thread.resolved));
    const replies = pinnedReplies(review, comments).filter(reply => {
      if (renderedReplies.has(reply)) return false;
      renderedReplies.add(reply);
      return true;
    });
    return {
      review, own, replies,
      answeredBy: answered ? login(review.author) : undefined,
      noSummary: !review.body?.trim() && !own.length,
    };
  });
  const failed = (data.checks ?? []).filter(item => failingCheck.test(checkState(item)));
  const timelineReviews = reviews.filter(review => !requests.includes(review) && !requestIds.has(review.id)
    && (review.body?.trim() || /^(approved|changes_requested)$/i.test(review.state)));
  const entries = [
    ...comments.filter(comment => !renderedReplies.has(comment)).map(item => ({
      date: activityDate(item), kind: mobile ? "comment" : item.state && !item.body?.trim() ? "review" : "opening", item,
    })),
    ...timelineReviews.map(item => ({
      date: activityDate(item), kind: mobile ? "comment" : item.state && !item.body?.trim() ? "review" : "opening", item,
    })),
    ...(data.timeline ?? []).map(item => ({ date: activityDate(item), kind: "event", item, row: eventRow(item, mobile) })),
    ...(data.commits ?? []).map(commit => ({ date: activityDate(commit), kind: "commits", commits: [commit] })),
  ].filter(entry => entry.kind !== "event" || entry.row).sort((a, b) => a.date - b.date);
  const timeline = [];
  for (const entry of entries) {
    const previous = timeline.at(-1);
    if (entry.commits && previous?.commits) previous.commits.push(...entry.commits);
    else timeline.push(entry);
  }
  for (const entry of timeline) if (entry.commits) entry.row = commitRow(entry.commits, mobile);

  const body = data.body || pr.body;
  const errors = Object.entries(data.errors ?? {}).filter(([section]) => section !== "securityAlerts").map(([, failure]) => failure);
  if (data.linearError && !hasTicket(state)) errors.push(data.linearError);
  const longBody = Boolean(body && isLongDescription(body));
  return {
    mobile, canQuote, pr,
    // Blockers: failing checks (phone shows the failure card), change requests, unresolved threads, conflicts.
    phoneFailures: mobile && Boolean(hasFailingChecks(state, pr)),
    failedChecks: failed, pinned, pending, groups: threadsByFile(pending),
    conflict: pr.conflicted ? pr.baseRef ?? "the base branch" : undefined,
    timeline, authorThreads, settled, showingResolved: state.showingResolved,
    resolvedLabel: `${settled.length} resolved ${settled.length === 1 ? "thread" : "threads"}`,
    pages: Object.keys(data.conversationPages ?? {}).map(section => conversationControl(state, section) && { section, ...conversationControl(state, section) }).filter(Boolean),
    errors: errors.map(item => item.message ?? item),
    body, longBody, descriptionExpanded: state.descriptionExpanded,
    author, displayAuthor: mobile ? author : pr.authorDisplayName || author.charAt(0).toUpperCase() + author.slice(1),
    authorAvatarUrl: pr.authorAvatarUrl ?? data?.authorAvatar, created: pr.created,
  };
}

// The author shown on a thread comment: the display name inside Mac diffs, the login elsewhere.
export function commentAuthor(item, displayNames) {
  return (displayNames && (item.authorName || item.author?.displayName || item.author?.name)) || login(item.author);
}

export function authorMonogram(name) {
  return name.split(/[ _-]+/).filter(Boolean).slice(0, 2)
    .map(word => graphemes.segment(word).containing(0).segment).join("").toUpperCase() || "?";
}

// The time link on a comment inside a diff: a <time> holding the age as a link to the comment.
export function inlineCommentTime({ createdAt, url }, mobile) {
  if (!createdAt && createdAt !== 0) return "";
  const date = new Date(typeof createdAt === "number" ? createdAt * 1000 : createdAt);
  if (!Number.isFinite(date.valueOf())) return "";
  const age = relativeAge(date.getTime() / 1000, true, mobile);
  const full = date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return `<time datetime="${date.toISOString()}" title="${escape(full)}">${externalLink(age, url)}</time>`;
}
