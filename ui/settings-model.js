// Plain data and pure helpers behind Settings. Node tests import these through settings.js,
// and the Vue components import them directly, so nothing here may touch Vue or the DOM.

export const desktopPanes = [
  ["general", "General", "gear"], ["accounts", "Accounts", "people"], ["sync", "Sync", "refresh"],
  ["triage", "Triage", "numberList"], ["filters", "Filters", "scope"], ["paths", "Path rules", "files"],
  ["notifications", "Notifications", "bell"], ["diff", "Diff", "plusMinus"],
];

export const tokenLists = {
  mutedRepos: ["Muted repositories", "owner/name"],
  mutedAuthors: ["Muted authors", "login"],
  mutedLabels: ["Muted labels", "label"],
  watchedRepos: ["Watched repositories", "owner/name"],
  followedRepos: ["Followed repositories", "owner/name or owner/*"],
  urgentLabels: ["Urgent labels", "label"],
  deprioritizedLabels: ["Deprioritized labels", "label"],
};

// The glass-controls transparency levels (chromePreference).
export const chromeLevels = [["default", "Default"], ["tinted", "More opaque"], ["solid", "Solid"]];

export const mergeOptions = [
  ["merge", "Create a merge commit"], ["squash", "Squash and merge"], ["rebase", "Rebase and merge"],
];

// Android shares the phone layout but has no background refresh or notifications yet.
export const android = typeof navigator !== "undefined" && /Android/.test(navigator.userAgent);
export const phoneName = android ? "phone" : "iPhone";

export const macDiffFontSize = { min: 9, max: 20 };
export const codeSizeProgress = (size) => 100 * (size - macDiffFontSize.min) / (macDiffFontSize.max - macDiffFontSize.min);

export const notificationLabels = [
  ["notifyOnNewReviewRequest", "A review is requested from me", "Review requested"],
  ["notifyOnAssigned", "A pull request is assigned to me", "Assigned to me"],
  ["notifyOnNewComment", "Someone comments on my pull request", "New comment"],
  ["notifyOnCiFailure", "CI fails on my pull request", "CI failure"],
  ["notifyOnApproval", "My pull request is approved", "Approved"],
  ["notifyOnMergeable", "My pull request becomes mergeable", "Mergeable"],
];

export const linearKeyURL = "https://linear.app/settings/account/security";

// The Mac Help menu and the Settings help rows open these in the browser.
const repository = "https://github.com/afitzgerald/mergeright";
export const helpLinks = {
  documentation: `${repository}/blob/main/docs/usage.md`,
  reportProblem: `${repository}/issues/new`,
  sourceCode: repository,
};

export function hostname(value) {
  try { return new URL(value).host; }
  catch { return value; }
}

export function formatSync(epoch, desktop) {
  if (!epoch) return "never";
  if (desktop) return new Date(epoch * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
  const seconds = Math.max(0, Math.floor(Date.now() / 1000 - epoch));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

export function releaseLabel(release) {
  return release.version ? `Version ${release.version}` : `Build ${release.build}`;
}

export function releaseNotesTitle(releases) {
  return releases.length === 1 ? `What's New in ${releaseLabel(releases[0])}` : "What's New";
}

export function tokenCreationURL(desktop) {
  const target = new URL("https://github.com/settings/tokens/new");
  target.searchParams.set("scopes", "repo,read:org,read:user");
  target.searchParams.set("description", desktop ? "MergeRight" : android ? "MergeRight on Android" : "MergeRight on iPhone");
  return target.href;
}

// The account avatar is an https image, or a monogram for the demo and accounts without one.
export function avatarSource(account) {
  try {
    const url = new URL(account.avatarUrl);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    // Falls through to the monogram.
  }
}

export function avatarLetter(account) {
  return (account.login || account.displayName || "?").slice(0, 1).toUpperCase();
}

export function cleanEntry(key, value) {
  const token = value.trim().toLowerCase();
  if (!key.endsWith("Repos")) return token;
  const separator = token.indexOf("://");
  const parts = token.slice(separator < 0 ? 0 : separator + 3).split("/").filter(Boolean);
  const segments = separator < 0 ? parts : parts.slice(1, 3);
  if (segments.length !== 2) return "";
  const [owner, repo] = segments;
  const segment = /^[\p{L}\p{N}_.-]+$/u;
  return segment.test(owner) && (repo === "*" || segment.test(repo)) ? `${owner}/${repo}` : "";
}

// The path rule the form describes, or why it cannot be saved. The engine normalizes it again.
export function cleanPathRule({ name, color, patterns, repo }, others) {
  const rule = {
    name: name.replaceAll('"', "").trim().replace(/\s+/g, " "), color: color.replace("#", "").toLowerCase(),
    patterns: patterns.split("\n").map(line => line.trim()).filter(Boolean), repo: repo.trim(),
  };
  if (!rule.name) return { error: "Name the rule." };
  if (others.some(other => other.name.toLowerCase() === rule.name.toLowerCase())) return { error: "Another rule has this name." };
  if (!rule.patterns.some(pattern => !pattern.startsWith("!"))) return { error: "Add at least one pattern that does not start with !" };
  if (rule.repo && !(rule.repo = cleanEntry("pathRepos", rule.repo))) return { error: "Enter the repository as owner/name or owner/*." };
  return { rule };
}

export function pollOptions(items) {
  return items.map((value) => [value, value < 60 ? `${value} seconds` : `${Math.trunc(value / 60)} minutes`]);
}
