import { escape, externalLink, markdown, dateLabel, label, login } from "./markup.js";
import { icon } from "./icons.js";
import { avatar } from "./detail-model.js";
import { lineLabel } from "./diff-comment.js";
import { button, reviewButton } from "./detail-diff-stream.js";

// A review thread as a string: the card drawn inside diffs (hunkwork sets innerHTML) and the
// outdated sheet's cards. The Conversation tab draws threads with DetailThread.vue.
function commentAuthor(item, displayNames) {
  return (displayNames && (item.authorName || item.author?.displayName || item.author?.name)) || login(item.author);
}

function authorMonogram(name) {
  return name.split(/[ _-]+/).filter(Boolean).slice(0, 2)
    .map(word => graphemes.segment(word).containing(0).segment).join("").toUpperCase() || "?";
}

function form(kind, title, attributes = "", placeholder = "Write a comment…", body = "") {
  return `<form data-write="${kind}" ${attributes}>
    <label><span class="sr-only">${escape(placeholder)}</span><textarea name="body" placeholder="${escape(placeholder)}" required>${escape(body)}</textarea></label>
    <div class="activity-actions"><button class="primary">${escape(title)}</button></div>
  </form>`;
}

function threadPageControl(thread) {
  const page = thread.commentsPage;
  if (!page || page.complete) return "";
  return page.cursor ? button("Load more replies", "threadComments", thread.id)
    : '<small class="muted">Some replies are unavailable.</small>';
}

function canResolveThread(thread) {
  return (thread.resolved ? thread.viewerCanUnresolve : thread.viewerCanResolve) !== false;
}

export function threadMarkup(thread, { reply = true, inDiff = false, inSheet = false, showOutdated = true, expanded = false, fixed = false, anchor, draftReply, inlineReply = false, formatTime, displayNames = false } = {}) {
  reply &&= thread.viewerCanReply !== false;
  const first = thread.comments?.[0];
  const resolvedSummary = first ? `Resolved — ${commentAuthor(first, displayNames)}: ${Array.from((first.body ?? "").replace(/\s+/g, " ")).slice(0,80).join("")}` : "Resolved thread";
  const pathLabel = `${thread.path || "Review thread"}${thread.line ? `:${lineLabel(thread)}` : ""}`;
  const fixedCard = fixed || inDiff && (!thread.resolved || inSheet);
  const card = fixedCard ? "article" : "details";
  const heading = fixedCard ? "header" : "summary";
  const resolve = canResolveThread(thread) ? button(thread.resolved ? inDiff ? "Unresolve" : "Reopen thread" : inDiff ? "Resolve" : "Resolve thread",
    thread.resolved ? "unresolveThread" : "resolveThread", thread.id) : "";
  const replyControl = reply ? button("Reply", "replyForm", thread.id) : "";
  const inlineComposer = `<form class="diff-thread-reply" data-write="reply" data-thread="${escape(thread.id)}">
    <textarea name="body" rows="1" aria-label="Reply" placeholder="Reply…" required>${escape(draftReply?.body ?? "")}</textarea>
    <button class="secondary" type="submit" ${draftReply?.body?.trim() ? "" : "disabled"}>Reply</button>${resolve}</form>`;
  return `<${card} ${anchor ? `data-thread-anchor="${escape(anchor)}"` : ""} class="thread ${inDiff ? "diff-thread " : ""}${thread.resolved ? "resolved" : "unresolved"}" ${inDiff && !fixedCard ? `data-resolved-thread="${escape(thread.id)}"` : ""} ${!fixedCard && (!thread.resolved || expanded) ? "open" : ""}>
    <${heading}>${inDiff ? icon(thread.resolved ? "done" : "bubble", "", thread.resolved ? "checkmark.circle.fill" : "bubble.left.fill") : ""}
      ${inDiff && !fixedCard ? `<span class="resolved-summary">${escape(resolvedSummary)}</span>` : ""}
      ${inDiff ? "" : `<span>${escape(pathLabel)}</span>`}
      ${inDiff && thread.subjectType === "FILE" ? '<span>File comment</span>' : ""}
      <span class="thread-status">${thread.resolved ? "Resolved" : "Unresolved"}</span>${showOutdated && thread.outdated ? ' <span class="muted">Outdated</span>' : ""}</${heading}>
    <div class="thread-body">${(thread.comments ?? []).map(item => activity(item, {inline: inDiff, formatTime, displayNames})).join("")}${threadPageControl(thread)}
      ${inlineReply && reply ? inlineComposer : `<div class="activity-actions">${inDiff ? replyControl + resolve : resolve + replyControl}</div>
        ${reply ? `<div data-reply="${escape(thread.id)}" ${draftReply?.open ? "" : "hidden"}>
          ${form("reply", "Reply", `data-thread="${escape(thread.id)}"`, "Write a reply…", draftReply?.body)}</div>` : ""}`}
    </div>
  </${card}>`;
}

function activity(item, {inline = false, canQuote = false, formatTime, displayNames = false} = {}) {
  const author = commentAuthor(item, displayNames);
  const quote = canQuote && item.body?.trim() ? reviewButton("Quote reply", "quoteComment", "back", {
    value: item.body, kind: "activity-quote", hiddenTitle: true,
  }) : "";
  return `<article class="activity">
    <header>${inline ? avatar(author, displayNames ? authorMonogram(author) : undefined, item.authorAvatar ?? item.author?.avatarUrl) : ""}<strong>${escape(author)}</strong>
      ${item.state ? `<span class="tag">${escape(label(item.state))}</span>` : ""}
      <small>${formatTime ? formatTime(item) : externalLink(dateLabel(item.createdAt), item.url)}</small>${quote}
    </header><div class="markdown">${markdown(item.body)}</div>
  </article>`;
}


const graphemes = new Intl.Segmenter();
