import { escape } from "./markup.js";
import { desktop } from "./platform.js";

// Formatting shared by the inbox regions.
const syncAge = new Intl.RelativeTimeFormat("en", { style: "narrow", numeric: "always" });

export function relativeTime(seconds) {
  if (!Number.isFinite(seconds)) return "";
  const elapsed = Math.max(0, Math.floor(Date.now() / 1000 - seconds));
  const [range, unit] = elapsed < 60 ? [1, "second"] : elapsed < 3600 ? [60, "minute"] :
    elapsed < 86400 ? [3600, "hour"] : elapsed < 604800 ? [86400, "day"] : elapsed < 2629800 ? [604800, "week"] :
    elapsed < 31557600 ? [2629800, "month"] : [31557600, "year"];
  return syncAge.format(-Math.floor(elapsed / range), unit).replace(" ago", "").replace(/^in /, "");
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
  try { if (new URL(url).protocol === "https:") photo = url; } catch { /* No avatar URL. */ }
  const initials = name.trim().split(desktop ? /[\s_-]+/ : /\s+/).slice(0, 2).map((part) => [...part][0]).join("").toUpperCase();
  return `<span class="inbox-avatar" title="${escape(login)}"><span aria-hidden="true">${escape(initials)}</span>
    ${photo ? `<img src="${escape(photo)}" alt="" decoding="sync">` : ""}</span>`;
}

export function tierTone(row) {
  if (row.draft && row.tier === 9) return "neutral";
  if (row.inTransit?.kind === "checks") return "orange";
  if (row.tier === 0) return "good";
  if ([1, 2, 4, 5].includes(row.tier)) return "danger";
  if ([3, 6, 8].includes(row.tier) && row.bucket === "needsMyReview") return "blue";
  return "neutral";
}
