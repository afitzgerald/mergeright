import { escape, sizedAvatar } from "./markup.js";
import { desktop } from "./platform.js";

// Formatting shared by the inbox regions.
export const bucketIcons = { needsMyReview: "eye", mine: "person", watching: "binoculars", following: "buildings", drafts: "pencil" };
const syncAge = new Intl.RelativeTimeFormat("en", { style: "narrow", numeric: "always" });

// The count and unit `relativeTime` shows for a time, at `now` (both in seconds).
export function ageStep(seconds, now = Date.now() / 1000) {
  const elapsed = Math.max(0, Math.floor(now - seconds));
  const [range, unit] = elapsed < 60 ? [1, "second"] : elapsed < 3600 ? [60, "minute"] :
    elapsed < 86400 ? [3600, "hour"] : elapsed < 604800 ? [86400, "day"] : elapsed < 2629800 ? [604800, "week"] :
    elapsed < 31557600 ? [2629800, "month"] : [31557600, "year"];
  return [Math.floor(elapsed / range), unit];
}

export function relativeTime(seconds) {
  if (!Number.isFinite(seconds)) return "";
  const [count, unit] = ageStep(seconds);
  return syncAge.format(-count, unit).replace(" ago", "").replace(/^in /, "");
}

export function numberBadge(group) {
  if (group.shown === group.total) return group.total ? String(group.total) : "";
  return `${group.shown}/${group.total}`;
}

export function hostname(value) {
  try { return new URL(value).hostname || value; }
  catch { return value; }
}

export function avatar(url, name, login = name) {
  let photo;
  try {
    const href = new URL(url);
    if (href.protocol === "https:") photo = sizedAvatar(href);
  } catch { /* No avatar URL. */ }
  const initials = name.trim().split(desktop ? /[\s_-]+/ : /\s+/).slice(0, 2).map((part) => [...part][0]).join("").toUpperCase();
  return `<span class="inbox-avatar" title="${escape(login)}"><span aria-hidden="true">${escape(initials)}</span>
    ${photo ? `<img src="${escape(photo)}" alt="" decoding="sync">` : ""}</span>`;
}

// The first clause of the engine's reason, as shown beside a pull request. A reason that only
// restates when the row was last touched says nothing the age does not, so it is left out.
export function reasonSummary(row) {
  const reason = (row.reason ?? "").split("·")[0].trim();
  return reason.startsWith("Reviewed, last touched") || reason.startsWith("Draft, last touched") ? "" : reason;
}

export function tierTone(row) {
  if (row.draft && row.tier === 9) return "neutral";
  if (row.inTransit?.kind === "checks") return "orange";
  if (row.tier === 0) return "good";
  if ([1, 2, 4, 5].includes(row.tier)) return "danger";
  if ([3, 6, 8].includes(row.tier) && row.bucket === "needsMyReview") return "blue";
  return "neutral";
}

// The notices above an inbox: what the search left out, being offline, and the engine's own
// warnings. Desktop shows them in the banners strip, the phone at the top of the list.
export function inboxNotices(snapshot, bucket) {
  const review = bucket === "needsMyReview";
  const omitted = review ? snapshot?.reviewOmitted : bucket === "mine" ? snapshot?.authoredOmitted : 0;
  const count = omitted ? `About ${omitted} more search result${omitted === 1 ? "" : "s"} on GitHub.` : "";
  const team = review && snapshot?.teamSearchLimited ? "Some team review requests may be missing." : "";
  const time = Number.isFinite(snapshot?.syncedAt)
    ? new Date(snapshot.syncedAt * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "";
  return {
    limit: count || team ? ["Inbox results limited.", count, team].filter(Boolean).join(" ") : "",
    offline: !snapshot?.offline ? "" : time ? `Offline — showing data from ${time}. Sync is paused.` : "Offline — sync is paused and no data has been fetched yet.",
    pending: [...new Set(snapshot?.banner)],
    sample: snapshot?.sampleData ? "Sample data. Nothing here is from a real account." : "",
  };
}
