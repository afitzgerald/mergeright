import { escape, externalLink, inlineMarkdownWithoutLinks } from "./markup.js";
import { icon } from "./icons.js";
import { accountBudget } from "./account-budget.js";

const desktopPanes = [
  ["general", "General", "gear"], ["accounts", "Accounts", "people"], ["sync", "Sync", "refresh"],
  ["triage", "Triage", "numberList"], ["filters", "Filters", "scope"],
  ["notifications", "Notifications", "bell"], ["diff", "Diff", "plusMinus"],
];

const tokenLists = {
  mutedRepos: ["Muted repositories", "owner/name"],
  mutedAuthors: ["Muted authors", "login"],
  mutedLabels: ["Muted labels", "label"],
  watchedRepos: ["Watched repositories", "owner/name"],
  followedRepos: ["Followed repositories", "owner/name or owner/*"],
  urgentLabels: ["Urgent labels", "label"],
  deprioritizedLabels: ["Deprioritized labels", "label"],
};

const mergeOptions = [
  ["merge", "Create a merge commit"], ["squash", "Squash and merge"], ["rebase", "Rebase and merge"],
];
// Android shares the phone layout but has no background refresh or notifications yet.
const android = typeof navigator !== "undefined" && /Android/.test(navigator.userAgent);
const phoneName = android ? "phone" : "iPhone";
const macDiffFontSize = { min: 9, max: 20 };
const codeSizeProgress = (size) => 100 * (size - macDiffFontSize.min) / (macDiffFontSize.max - macDiffFontSize.min);
const notificationLabels = [
  ["notifyOnNewReviewRequest", "A review is requested from me", "Review requested"],
  ["notifyOnNewComment", "Someone comments on my pull request", "New comment"],
  ["notifyOnCiFailure", "CI fails on my pull request", "CI failure"],
  ["notifyOnApproval", "My pull request is approved", "Approved"],
  ["notifyOnMergeable", "My pull request becomes mergeable", "Mergeable"],
];

function action(title, command, payload = "", style = "", disabled = false) {
  return `<button type="button" class="settings-button ${style}" data-settings="${command}" data-value="${escape(payload)}"${disabled ? " disabled" : ""}>${escape(title)}</button>`;
}

function row(content, attributes = "") {
  return `<div class="settings-row" ${attributes}>${content}</div>`;
}

function group(title, rows, footer = "") {
  return `<section class="settings-group${title ? "" : " settings-group-bare"}">
    ${title ? `<h3>${escape(title)}</h3>` : ""}
    <div class="settings-card">${rows}</div>
    ${footer ? `<p class="settings-footnote">${escape(footer)}</p>` : ""}
  </section>`;
}

function toggle(title, key, prefs, disabled = false) {
  return row(`<label class="settings-control"><span>${escape(title)}</span>
    <input class="settings-switch" type="checkbox" role="switch" data-preference="${key}" ${prefs[key] ? "checked" : ""} ${disabled ? "disabled" : ""}>
    </label>`);
}

function picker(title, key, values, prefs, disabled = false) {
  const options = values.map(([value, text]) =>
    `<option value="${escape(value)}" ${prefs[key] === value ? "selected" : ""}>${escape(text)}</option>`);
  return row(`<label class="settings-control"><span>${escape(title)}</span>
    <span class="settings-picker"><select data-preference="${key}" ${disabled ? "disabled" : ""}>${options.join("")}</select>
    <span class="settings-picker-glyph">${icon("selector")}</span></span>
    </label>`);
}

function stepper(title, key, prefs, min, max, step, suffix, desktop) {
  const current = prefs[key];
  const number = Math.trunc(current);
  const down = `<button type="button" data-settings="step" data-value="${key}" data-step="-${step}" aria-label="Decrease ${escape(title)}" ${current <= min ? "disabled" : ""}>${desktop ? "" : "−"}</button>`;
  const up = `<button type="button" data-settings="step" data-value="${key}" data-step="${step}" aria-label="Increase ${escape(title)}" ${current >= max ? "disabled" : ""}>${desktop ? "" : "+"}</button>`;
  // Mac stepper: the label and value sit together, one chevron pair sits at the end.
  if (desktop) return row(`<div class="settings-control">
    <span>${escape(title)}<span class="settings-stepper-value">${number}${suffix}</span></span>
    <span class="settings-stepper settings-stepper-mac" role="group" aria-label="${escape(title)}" data-min="${min}" data-max="${max}">
      <span class="settings-picker-glyph">${icon("selector")}</span>${up}${down}</span>
  </div>`);
  return row(`<div class="settings-control">
    <span>${escape(title)} ${number}${suffix}</span>
    <div class="settings-counter">
      <span class="settings-stepper" role="group" aria-label="${escape(title)}" data-min="${min}" data-max="${max}">
        ${down}${up}
      </span>
    </div>
  </div>`);
}

function valueRow(title, value) {
  return row(`<div class="settings-control"><span>${escape(title)}</span><span class="settings-value">${escape(value)}</span></div>`);
}

function navigationRow(title, destination) {
  return row(`<button type="button" class="settings-button settings-navigation" data-settings="openList"
    data-value="${escape(destination)}"><span>${escape(title)}</span>${icon("chevron")}</button>`);
}

function tokenInput(key, placeholder, desktop = false) {
  const id = `settings-token-${key}`;
  const entry = `<input id="${id}" type="text" name="entry" ${desktop ? "" : `placeholder="${escape(placeholder)}"`}
    aria-label="${escape(tokenLists[key][0])}" autocorrect="off" autocapitalize="off" spellcheck="false" required>
    <button class="settings-button" type="submit" disabled>Add</button>`;
  return `<form class="settings-token-form${desktop ? " settings-control" : ""}" data-settings-form="token" data-list="${key}">
    ${desktop ? `<label for="${id}">${escape(placeholder)}</label><span class="settings-token-entry">${entry}</span>` : entry}
  </form>`;
}

function tokenEditor(key, title, prefs, tone = "") {
  return row(`<div class="settings-token-editor"><strong>${escape(title)}</strong>
    ${prefs[key]?.length ? `<div class="settings-chips ${tone}">${prefs[key].map((item) =>
      `<span>${escape(item)}<button type="button" data-settings="removeToken" data-value="${key}" data-item="${escape(item)}" aria-label="Remove ${escape(item)}">${icon("closeFilled")}</button></span>`).join("")}</div>` : ""}
    ${tokenInput(key, tokenLists[key][1], true)}
  </div>`);
}

function hostname(value) {
  try { return new URL(value).host; }
  catch { return value; }
}

function budgetMarkup(limit, desktop) {
  const budget = accountBudget(limit);
  if (!budget) {
    return desktop ? '<span class="settings-small">No rate-limit data yet</span>' : "";
  }
  const { fraction, reset } = budget;
  if (!desktop) {
    const tone = fraction < 0.1 ? " settings-budget-warning settings-destructive" : fraction < 0.25 ? " settings-budget-warning" : "";
    return `<span class="settings-small${tone}">API ${Math.floor(fraction * 100)}% left</span>`;
  }
  const label = `${limit.remaining} of ${limit.limit} API requests left`;
  return `<span class="settings-budget${fraction < 0.15 ? " is-low" : ""}">
    <meter aria-label="${escape(label)}" min="0" max="${limit.limit}" value="${limit.remaining}"></meter>
    <span>${limit.remaining.toLocaleString()}/${limit.limit.toLocaleString()}&nbsp;·&nbsp;resets ${escape(reset)}</span></span>`;
}


function avatar(account) {
  try {
    const url = new URL(account.avatarUrl);
    if (url.protocol === "https:" && !url.username && !url.password) {
      return `<img class="settings-avatar" alt="" src="${escape(url.href)}">`;
    }
  } catch {
    // The demo and accounts without an avatar use a monogram.
  }
  const letters = (account.login || account.displayName || "?").slice(0, 1);
  return `<span class="settings-avatar" aria-hidden="true">${escape(letters.toUpperCase())}</span>`;
}

function accountRow(account, state, desktop) {
  const host = hostname(account.host);
  const unsupported = !state.demo && !["github.com", "api.github.com"].includes(host);
  const missing = !unsupported && state.credentialMissing?.includes(account.id);
  const description = unsupported ? `${host} · Unsupported host` : missing
    ? desktop ? "Signed out — add the account again to replace its token" : "Signed out — tap to sign in again"
    : desktop ? `${account.login} · ${host}${account.enabled ? "" : " · paused"}` : host;
  const controls = desktop ? `${unsupported ? "" : `<label><span class="sr-only">Sync ${escape(account.login)}</span>
    <input class="settings-switch" type="checkbox" role="switch" data-account="${escape(account.id)}" ${account.enabled ? "checked" : ""}></label>`}
    ${action("Remove", "removeAccount", account.id)}` : "";
  const identity = `${avatar(account)}<span class="settings-account-name"><span>${escape(account.displayName || account.login)}</span>
    <small class="${missing ? "settings-destructive" : ""}">${escape(description)}</small></span>`;
  const budget = missing ? "" : budgetMarkup(state.rateLimits?.[account.id], desktop);
  const content = missing && !desktop
    ? `<button type="button" class="settings-account settings-account-reauth" data-settings="addAccount" data-value="${escape(account.host)}">
        ${identity}<span class="settings-destructive" aria-hidden="true">${icon("warning")}</span>
      </button>`
    : `<div class="settings-account">${identity}${budget}
        ${missing ? action("Sign In…", "addAccount", account.host) : ""}${controls}
      </div>`;
  // The demo shows the swipe too; the engine refuses account changes in demo mode.
  if (desktop) return row(content);
  return row(`<div class="settings-swipe-content">${content}</div>
    ${action("Sign out", "removeAccount", account.id, "settings-swipe-action")}`,
    `data-settings-swipe="account" data-settings-account="${escape(account.id)}"`);
}

function organizationAccessHelp(state) {
  return state.oauthAvailable && state.accounts.length
    ? row(`<p class="settings-small">Missing organization PRs after signing in with GitHub?
      ${externalLink("Manage MergeRight’s organization access", "https://github.com/settings/applications")}
      and refresh your inbox.</p>`)
    : "";
}

const linearKeyURL = "https://linear.app/settings/account/security";

function linear(state, replace, desktop) {
  const footnote = desktop ? "" :
    "A personal API key shows the issue Linear's GitHub integration links to each pull request. Create one at linear.app under Settings → Account → Security & access.";
  const explanation = desktop ? row('<span class="settings-small">Pull requests that Linear’s GitHub integration links to an issue show that issue on a Linear tab.</span>') : "";
  if (state.linearConfigured && !replace) {
    return group("Linear", row(`<div class="settings-control">
      <span class="settings-connected"><span aria-hidden="true">✓</span> ${desktop ? "Personal API key saved" : "Connected"}</span>
      <span class="settings-actions">${desktop ? action("Replace", "replaceLinear") : ""}
        ${action(desktop ? "Remove" : "Disconnect", "removeLinear", "", desktop ? "" : "settings-destructive")}</span>
      </div>`) + explanation, footnote);
  }
  return group("Linear", `<form class="settings-linear-form" data-settings-form="linear">
    ${row(desktop ? `<label class="settings-control"><span>Personal API key</span>
        <input type="password" name="token" class="settings-field" aria-label="Linear key" autocomplete="new-password" required></label>`
      : `<input type="password" name="token" class="settings-field" aria-label="Linear key" placeholder="Linear key" autocomplete="new-password" required>`)}
    ${row(`<div class="settings-control">${desktop ? `<span class="settings-small">${externalLink("Create one in Linear", linearKeyURL)}</span>` : ""}
      <button class="settings-button" type="submit" disabled>${desktop ? "Save" : "Connect Linear"}</button></div>`)}
  </form>${explanation}`, footnote);
}

function visibilityPermission(state) {
  const slot = "data-notification-permission";
  if (["authorized", "provisional", "ephemeral"].includes(state.notificationStatus)) {
    return row('<div class="settings-control"><span>Notifications</span><span class="settings-connected">Allowed</span></div>', slot);
  }
  if (state.notificationStatus === "denied") {
    return row(`<div class="settings-permission"><span>Turned off in iOS Settings</span>
      ${action("Open Settings", "notificationSettings", "", "settings-text")}</div>`, slot);
  }
  // The row shows only while permission is undetermined. Demo mode counts as granted.
  return state.notificationStatus === "notDetermined" && !state.demo
    ? row(action("Allow notifications", "requestNotifications", "", "settings-text"), slot)
    : row("", `${slot} hidden`);
}

function formatSync(epoch, desktop) {
  if (!epoch) return "never";
  if (desktop) return new Date(epoch * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
  const seconds = Math.max(0, Math.floor(Date.now() / 1000 - epoch));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

function desktopPane(pane, state, replaceLinear, mac) {
  const prefs = state.preferences;
  switch (pane) {
    case "accounts":
      return group("Signed in", state.accounts.map((account) => accountRow(account, state, true)).join("") ||
        row('<span class="settings-value">No accounts yet.</span>')) +
        group("", row(action("Add Account…", "addAccount")) + organizationAccessHelp(state)) +
        linear(state, replaceLinear, true);
    case "sync": {
      const options = (items) => items.map((value) => [value, value < 60 ? `${value} seconds` : `${Math.trunc(value / 60)} minutes`]);
      return group("Polling", picker("While active", "pollIntervalSeconds", options([30, 60, 90, 180, 300]), prefs) +
        picker("While idle", "idlePollIntervalSeconds", options([300, 600, 900, 1800]), prefs)) +
        group("", valueRow("Last sync", formatSync(state.syncedAt, true)) +
          (state.syncError ? row(`<span class="settings-destructive">${escape(state.syncError)}</span>`) : ""));
    }
    case "triage":
      return group("Thresholds", stepper("Review overdue after", "firstReviewOverdueHours", prefs, 1, 72, 1, " hours", true) +
        stepper("Overdue after", "overdueHours", prefs, 2, 240, 2, " hours", true)) +
        group("Labels", tokenEditor("urgentLabels", "Urgent", prefs, "is-urgent") + tokenEditor("deprioritizedLabels", "Deprioritized", prefs));
    case "filters":
      return group("Hide", toggle("Pull requests opened by bots", "hideBotAuthors", prefs) + toggle("Drafts", "hideDrafts", prefs)) +
        group("Muted", tokenEditor("mutedRepos", "Repositories", prefs) + tokenEditor("mutedAuthors", "Authors", prefs) +
          tokenEditor("mutedLabels", "Labels", prefs)) +
        group("Watching", tokenEditor("watchedRepos", "Repositories", prefs, "is-watching") +
          row('<span class="settings-small">Watched repositories appear in the Watching bucket even when you are neither the author nor a reviewer.</span>')) +
        group("Following", tokenEditor("followedRepos", "Repositories", prefs, "is-following") +
          row('<span class="settings-small">Every open pull request here that you are not involved in appears in the Following bucket. Use owner/* for a whole organization.</span>'));
    case "notifications":
      return (state.notificationStatus === "denied" ? group("", row(`<div class="settings-control"><span class="settings-destructive">Notifications are turned off for MergeRight.</span>
        ${action("Open System Settings", "notificationSettings")}</div>`)) : "") +
        group("Notify me when", notificationLabels.map(([key, title]) => toggle(title, key, prefs)).join(""));
    case "diff":
      return group("Layout", row(`<div class="settings-control"><span>Layout</span>
        <span class="settings-segments">${[["unified", "Unified"], ["split", "Split"]].map(([key, text]) =>
          `<button type="button" data-settings="layout" data-value="${key}" aria-pressed="${prefs.diffLayout === key}">${text}</button>`).join("")}</span></div>`) +
        toggle("Wrap long lines", "wrapLongLines", prefs)) +
        group("Text", row(`<div class="settings-code-size"><label class="settings-control"><span>Font size</span>
          <span class="settings-code-scale"><span aria-hidden="true">${macDiffFontSize.min}</span>
            <input type="range" min="${macDiffFontSize.min}" max="${macDiffFontSize.max}" step="1" value="${prefs.diffFontSize}"
              data-preference="diffFontSize" style="--settings-range-progress:${codeSizeProgress(prefs.diffFontSize)}%">
            <span aria-hidden="true">${macDiffFontSize.max}</span></span></label>
          <code style="font-size:${prefs.diffFontSize}px">let sample = "the quick brown fox"  // ${prefs.diffFontSize} pt</code></div>`) +
          toggle("Syntax highlighting", "syntaxHighlightingEnabled", prefs)) +
        group("Contents", toggle("Show whitespace-only changes", "showWhitespaceChanges", prefs));
    default:
      return group("Appearance", picker("Appearance", "appearance",
        [["system", "System"], ["light", "Light"], ["dark", "Dark"]], prefs)) +
        group("Sidebar",
        picker("Sidebar", "compactSidebar", [[true, "Icons"], [false, "Full list"]], prefs) +
        toggle("Show the full list on hover", "sidebarShelf", prefs, !prefs.compactSidebar) +
        picker("Hover delay", "shelfDelayMs", [[0, "None"], [150, "150 ms"], [300, "300 ms"], [600, "600 ms"]],
          prefs, !prefs.compactSidebar || !prefs.sidebarShelf)) +
        (mac ? group("Menu bar", toggle("Show menu bar item", "showMenuBarExtra", prefs) +
          toggle("Show waiting count", "menuBarShowsCount", prefs, !prefs.showMenuBarExtra)) +
          group("Startup", toggle("Launch at login", "launchAtLogin", prefs)) : "") +
        group("Pull requests", picker("Open on", "firstDetailTab",
          [["conversation", "Conversation"], ["ticket", "Linear"], ["files", "Files"], ["checks", "Checks"]], prefs)) +
        group("Merging", picker("Default method", "defaultMergeMethod", mergeOptions, prefs) +
          toggle("Ask before merging", "confirmBeforeMerge", prefs)) +
        group("Reviews", toggle("Re-request stale reviews on my pull requests", "reRequestStaleReviews", prefs));
  }
}

function mobileSettings(state, replaceLinear) {
  const prefs = state.preferences;
  return group("Accounts", state.accounts.map((account) => accountRow(account, state, false)).join("") +
    row(action("Add or replace an account", "addAccount", "", "settings-text")) + organizationAccessHelp(state)) +
    linear(state, replaceLinear, false) +
    group("Filters", toggle("Hide pull requests opened by bots", "hideBotAuthors", prefs) +
      toggle("Hide drafts", "hideDrafts", prefs) +
      ["mutedRepos", "mutedAuthors", "mutedLabels", "watchedRepos", "followedRepos"].map((key) => navigationRow(tokenLists[key][0], key)).join("")) +
    group("Triage", stepper("Review overdue after", "firstReviewOverdueHours", prefs, 1, 72, 1, " h", false) +
      stepper("Overdue after", "overdueHours", prefs, 2, 240, 2, " h", false) +
      ["urgentLabels", "deprioritizedLabels"].map((key) => navigationRow(tokenLists[key][0], key)).join(""),
      `These settings are kept on this ${phoneName}. The Mac has its own, so set them on both if you tuned them there.`) +
    group("Merging", picker("Default method", "defaultMergeMethod", mergeOptions, prefs) +
      toggle("Ask before merging", "confirmBeforeMerge", prefs)) +
    group("Reviews", toggle("Re-request stale reviews", "reRequestStaleReviews", prefs)) +
    (android ? "" : group("Notifications", visibilityPermission(state) + notificationLabels.map(([key, , title]) => toggle(title, key, prefs)).join(""),
      "The iPhone checks when iOS lets it, often tens of minutes apart. A notification found late says when the change could have happened, and one the Mac already showed you may arrive here too.")) +
    group("Diff", stepper("Code size", "diffFontSize", prefs, 8, 18, 1, "pt", false) +
      toggle("Wrap long lines", "wrapLongLines", prefs) + toggle("Syntax highlighting", "syntaxHighlightingEnabled", prefs) +
      toggle("Show whitespace-only changes", "showWhitespaceChanges", prefs)) +
    group("", valueRow("Last synced", formatSync(state.syncedAt, false)) +
      row(action("Refresh now", "refresh", "", "settings-text")),
      "Background refresh on iOS is scheduled by the system and can be tens of minutes apart. Pull to refresh when you need it now.") +
    group("", row(action("What's New", "whatsNew", "", "settings-text", !state.whatsNewAvailable)) +
      row(action("Acknowledgements", "acknowledgements", "", "settings-text")));
}

function releaseLabel(release) {
  return release.version ? `Version ${release.version}` : `Build ${release.build}`;
}

function releaseNotesTitle(releases) {
  return releases.length === 1 ? `What's New in ${releaseLabel(releases[0])}` : "What's New";
}

function releaseNotes(releases) {
  const multiple = releases.length > 1;
  const category = multiple ? "h4" : "h3";
  return releases.map(release => `<article class="settings-release">
    ${multiple ? `<h3>${escape(releaseLabel(release))}</h3>` : ""}
    ${release.sections.map(section => `<section>
      ${section.title ? `<${category}>${escape(section.title)}</${category}>` : ""}
      <ul>${section.items.map(item => `<li>${inlineMarkdownWithoutLinks(item)}</li>`).join("")}</ul>
    </section>`).join("")}
  </article>`).join("");
}

function tokenCreationURL(desktop) {
  const target = new URL("https://github.com/settings/tokens/new");
  target.searchParams.set("scopes", "repo,read:org,read:user");
  target.searchParams.set("description", desktop ? "MergeRight" : android ? "MergeRight on Android" : "MergeRight on iPhone");
  return target.href;
}

export function createSettings({ dialog, engine, desktop, mac = desktop, onUpdate, onTabVisibilityChange, standalone = false }) {
  const panes = mac ? desktopPanes : desktopPanes.filter(([id]) => id !== "notifications");
  const credentialStore = mac ? "Keychain" : android ? "app's private storage" : "system credential store";
  let state;
  let generation = 0;
  let permissionRead = 0;
  let firstSyncReady = false;
  let onboardingConsent = false;
  let requestingOnboardingConsent = false;
  let foreground = 0;
  let view = "main";
  let pane = "general";
  let list;
  let timer;
  let device;
  let deviceGeneration = 0;
  let usingToken = false;
  let docs;
  let notice = "";
  let replaceLinear = false;
  let flow = "welcome";
  const signInHost = "https://github.com";
  let justSignedIn = "";
  let pending = Promise.resolve();
  let gesture;
  let returnScroll = 0;
  let tabScroll = 0;
  const article = dialog.querySelector(".settings-body");
  const header = dialog.querySelector(".settings-header");
  const message = dialog.querySelector(".settings-message");

  function tabIsVisible() {
    return !desktop && dialog.open && !dialog.hidden && view !== "onboarding";
  }

  async function presentLaunchNotes(show) {
    const releases = await engine("takeWhatsNew");
    if (!show || !Array.isArray(releases) || !releases.length) return;
    const sheet = document.createElement("dialog");
    sheet.className = "release-notes-sheet";
    sheet.setAttribute("aria-labelledby", "launch-release-notes-title");
    sheet.innerHTML = `<h2 id="launch-release-notes-title">${escape(releaseNotesTitle(releases))}</h2>
      <div class="settings-document">${releaseNotes(releases)}</div>
      <form method="dialog"><button type="submit" class="primary" autofocus>Done</button></form>`;
    dialog.after(sheet);
    sheet.addEventListener("close", () => sheet.remove(), { once: true });
    sheet.showModal();
  }

  async function open(onboarding = false, section) {
    if (desktop && !standalone && !onboarding && !section) {
      await window.__TAURI__.core.invoke("open_settings_window");
      return;
    }
    if (dialog.open) {
      if (!desktop && dialog.hidden) {
        dialog.hidden = false;
        if (!onboarding) {
          article.scrollTop = tabScroll;
          onTabVisibilityChange?.();
          await load(true);
          return;
        }
      }
      if (!desktop && onboarding && view !== "onboarding") {
        flow = "signIn";
        route("onboarding");
        if (!dialog.matches(":modal")) {
          dialog.removeAttribute("open");
          dialog.showModal();
        }
        onTabVisibilityChange?.();
      } else if (!desktop && view === "list") {
        route("main");
      }
      return;
    }
    if (section === "whatsNew") {
      const active = generation;
      const releases = await engine("whatsNew");
      if (!releases.length || dialog.open || generation !== active) return;
      docs = releases;
    }
    view = onboarding ? "onboarding" : section ?? "main";
    if (!desktop && state) state.notificationStatus = undefined;
    flow = desktop ? "welcome" : "signIn";
    setViewClass();
    if (!desktop && view === "main") dialog.show();
    else dialog.showModal();
    onTabVisibilityChange?.();
    article.innerHTML = '<p class="settings-loading">Loading settings…</p>';
    showMessage("");
    await load();
    if (section === "acknowledgements") await loadDocument("acknowledgements");
  }

  function setViewClass() {
    dialog.className = [
      desktop ? "settings-mac" : "settings-ios", `settings-${view}`,
      desktop && view === "addAccount" ? "settings-main" : "",
      standalone ? "settings-standalone" : "",
    ].join(" ");
  }

  async function load(preserveListEntry = false) {
    const requested = ++generation;
    const values = await engine("settings");
    if (dialog.open && requested === generation) {
      state = { ...values, notificationStatus: state?.notificationStatus };
      render(preserveListEntry);
      refreshPermission(requested);
    }
  }

  async function refreshPermission(requested = generation) {
    if ((desktop && !mac) || !dialog.open || dialog.hidden || !state || view !== "main") return;
    const read = ++permissionRead;
    const status = await engine("notificationStatus").catch(() => undefined);
    if (status && dialog.open && requested === generation && read === permissionRead && status !== state.notificationStatus) {
      state.notificationStatus = status;
      if (view !== "main") return;
      if (desktop && pane === "notifications") render();
      if (!desktop) {
        const permission = article.querySelector("[data-notification-permission]");
        if (permission) permission.outerHTML = visibilityPermission(state);
      }
    }
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  async function requestOnboardingConsent(manual = false) {
    if (desktop && !mac) return;
    if (!manual && (!onboardingConsent || !firstSyncReady || document.hidden)) return;
    if (requestingOnboardingConsent) return;
    requestingOnboardingConsent = true;
    const requestedInForeground = foreground;
    try {
      if (await engine("requestNotifications")) onboardingConsent = false;
      await refreshPermission();
    } catch (error) {
      // A window or permission service can be unavailable until the app returns.
      if (manual) throw error;
    } finally {
      requestingOnboardingConsent = false;
    }
    if (foreground !== requestedInForeground) void requestOnboardingConsent();
  }

  function observeAccounts(count, syncedAt, accounts = []) {
    if (!desktop && state) {
      for (const account of state.accounts) {
        const current = accounts.find(item => item.id === account.id);
        if (!current || current.avatarUrl === account.avatarUrl) continue;
        account.avatarUrl = current.avatarUrl;
        const image = article.querySelector(`[data-settings-account="${CSS.escape(account.id)}"] .settings-avatar`);
        if (image) image.outerHTML = avatar(account);
      }
    }
    const ready = Boolean(count && syncedAt);
    const firstSuccessfulSync = ready && !firstSyncReady;
    firstSyncReady = ready;
    if (!count) onboardingConsent = false;
    if (!desktop && count && dialog.open && view === "onboarding" && flow === "signIn") {
      // The account can appear while the sign-in request is still awaiting its first sync.
      advanceFromGitHub();
    }
    if (firstSuccessfulSync) void requestOnboardingConsent();
  }

  function showMessage(text) {
    notice = String(text);
    const sheetMessage = article.querySelector(".settings-account-sheet-message");
    const target = sheetMessage ?? message;
    target.textContent = notice;
    target.hidden = !notice;
    if (sheetMessage) message.hidden = true;
  }

  function heading(title, right = "", left = "") {
    return `${left}<h2 id="settings-title">${escape(title)}</h2>${right}`;
  }

  function updateTitlePosition() {
    if (!desktop) dialog.toggleAttribute?.("data-settings-scrolled", view === "main" && article.scrollTop >= 64);
  }

  function macSettingsPanes() {
    return `<aside class="settings-sidebar"><nav aria-label="Settings panes">${panes.map(([id, title, symbol]) =>
      `<button type="button" data-settings="pane" data-value="${id}" aria-current="${pane === id ? "page" : "false"}">
        <span class="settings-pane-icon" aria-hidden="true">${icon(symbol)}</span>${title}</button>`).join("")}</nav></aside>
      <div class="settings-content">${desktopPane(pane, state, replaceLinear, mac)}</div>`;
  }

  function render(preserveListEntry = false) {
    if (!state) return;
    setViewClass();
    const oldTop = article.querySelector(".settings-content")?.scrollTop ?? article.scrollTop;
    const active = document.activeElement;
    const activeKey = active?.dataset.preference || active?.dataset.value;
    if (view === "onboarding" || view === "addAccount") {
      renderAccountForm();
    } else if (view === "list") {
      const entry = preserveListEntry ? article.querySelector('input[name="entry"]')?.value : "";
      renderList();
      if (entry) {
        const field = article.querySelector('input[name="entry"]');
        field.value = entry;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else if (view === "acknowledgements" || view === "whatsNew") {
      const notes = view === "whatsNew";
      const title = notes ? releaseNotesTitle(docs) : "Acknowledgements";
      const contents = notes ? releaseNotes(docs) : docs ? `<pre>${escape(docs)}</pre>` : "";
      const done = action("Done", desktop ? "close" : "back", "", "settings-text");
      const phoneAcknowledgements = !desktop && !notes;
      header.innerHTML = heading(title, phoneAcknowledgements ? "" : done);
      article.innerHTML = `<div class="settings-document">${contents}</div>${phoneAcknowledgements
        ? `<footer class="settings-document-footer">${done}</footer>` : ""}`;
      if (desktop) header.querySelector('[data-settings="close"]')?.focus({ preventScroll: true });
    } else if (desktop) {
      header.innerHTML = heading("Settings", standalone ? "" : action("Done", "close"));
      article.innerHTML = macSettingsPanes();
    } else {
      header.innerHTML = heading("Settings");
      article.innerHTML = '<div class="settings-large-title" aria-hidden="true">Settings</div>' + mobileSettings(state, replaceLinear);
    }
    const scroll = article.querySelector(".settings-content") ?? article;
    scroll.scrollTop = oldTop;
    updateTitlePosition();
    if (activeKey && !document.contains(active)) {
      const selector = active.matches("[data-preference]") ? "preference" : "value";
      article.querySelector(`[data-${selector}="${CSS.escape(activeKey)}"]`)?.focus({ preventScroll: true });
    }
    if (view === "onboarding" && flow === "linear") {
      const target = desktop ? article.querySelector('[name="token"]') : dialog.querySelector("#settings-title");
      if (target && !desktop) target.tabIndex = -1;
      target?.focus({ preventScroll: true });
    } else if (desktop && view === "onboarding" && flow !== "signIn") {
      article.querySelector(".settings-form-footer .settings-primary")?.focus({ preventScroll: true });
    }
    showMessage(notice);
  }

  const steps = n => `<span class="settings-steps" role="img" aria-label="Step ${n} of 4">${
    [1, 2, 3, 4].map(i => `<i${i === n ? " class=\"on\"" : ""}></i>`).join("")}</span>`;

  function renderLinearOnboarding() {
    const title = "Connect Linear";
    const description = "Add a personal API key to see linked Linear issues on pull requests. You can also connect Linear later in Settings.";
    const input = `<input class="settings-field" type="password" name="token" aria-label="Linear personal API key"
      placeholder="Linear personal API key" autocomplete="new-password" autocorrect="off" autocapitalize="off" required>`;
    const link = externalLink("Create a key in Linear", linearKeyURL);
    const skip = action("Skip", "skipLinear", "", desktop ? "" : "settings-text");
    const submit = `<button type="submit" class="settings-button ${desktop ? "settings-primary" : "settings-text settings-bold"}" disabled>Connect Linear</button>`;
    header.innerHTML = desktop ? "" : heading(title);
    article.innerHTML = `<form class="settings-account-form" data-settings-form="linear">
      ${desktop ? `<h2 id="settings-title">${title}</h2>
        <p class="settings-welcome-subtitle">${description}</p>
        ${input}${link}
        <footer class="settings-form-footer">${steps(4)}${skip}${submit}</footer>` :
      group("", row(`<div class="settings-signin-intro"><p>${description}</p></div>`)) +
      group("Personal API key", row(`<span class="settings-token-link">${icon("external")}${link}</span>`) +
        row(input) + row(action("Paste", "pasteToken", "", "settings-text")) + row(submit) + row(skip))}
    </form>`;
  }

  function renderAccountForm() {
    const onboarding = view === "onboarding";
    const button = (title, cmd, style = "") => action(title, cmd, "", style);
    if (onboarding && flow === "linear") {
      renderLinearOnboarding();
      return;
    }
    if (desktop) {
      header.innerHTML = "";
      if (onboarding && flow === "welcome") {
        article.innerHTML = `<div class="settings-welcome settings-hero">
          <img src="settings-app-icon.png" alt="" width="56" height="56"><h2 id="settings-title">Welcome to MergeRight</h2>
          <p class="settings-welcome-subtitle">One inbox for every pull request across your GitHub accounts.</p>
          <ul class="settings-cards">
            <li>${icon("eye")}<span>Ranks what is blocked on you, and tells you why.</span></li>
            <li>${icon("numberList", "", "checklist")}<span>Shows the CI lines that actually failed.</span></li>
            <li>${icon("stack", "", "square.stack.3d.up")}<span>Detects stacked pull requests and orders them.</span></li>
            <li>${icon("lock")}<span>Tokens stay in the ${credentialStore}. No servers of ours in the path.</span></li></ul>
        </div><footer class="settings-form-footer">${steps(1)}${button("Skip", "close")}${button("Continue", "concepts", "settings-primary")}</footer>`;
        return;
      }
      if (onboarding && flow === "concepts") {
        article.innerHTML = `<div class="settings-welcome">
          <h2 id="settings-title">Where your pull requests land</h2>
          <p class="settings-welcome-subtitle">Every pull request goes in exactly one bucket, so nothing shows twice.</p>
          <ul class="settings-cards">
            <li>${icon("eye")}<span><b>Needs my review</b>Waiting on your review. Ones the author is fixing sink lower.</span></li>
            <li>${icon("person")}<span><b>My pull requests</b>You opened them. Each shows what still blocks the merge.</span></li>
            <li>${icon("binoculars")}<span><b>Watching</b>Everything else open on repositories you watch.</span></li>
            <li>${icon("buildings")}<span><b>Following</b>Repositories you follow, kept apart from your own work.</span></li>
            <li>${icon("pencil")}<span><b>Drafts</b>Draft pull requests, kept out of the way.</span></li></ul>
        </div><footer class="settings-form-footer">${steps(2)}${button("Back", "welcome")}${button("Continue", "continue", "settings-primary")}</footer>`;
        return;
      }
      if (onboarding && flow === "done") {
        const [refresh, buckets, open] = mac ? ["⌘R", "⌘1–⌘5", "⌘↩"] : ["Ctrl+R", "Ctrl+1–5", "Ctrl+Enter"];
        article.innerHTML = `<div class="settings-welcome settings-hero">
          <span class="settings-badge" aria-hidden="true">${icon("check")}</span>
          <h2 id="settings-title">You're in, ${escape(justSignedIn)}</h2>
          <p class="settings-welcome-subtitle">The first sync loads open pull requests you author, review or watch from repositories MergeRight can access. Add more accounts any time in Settings → Accounts.</p>
          <ul class="settings-keys">
            <li><kbd>${refresh}</kbd>Refresh</li>
            <li><kbd>${buckets}</kbd>Switch bucket</li>
            <li><kbd>${open}</kbd>Open the pull request in a browser</li></ul>
        </div><footer class="settings-form-footer">${button("Start", "start", "settings-primary")}</footer>`;
        return;
      }
      const form = `<div class="settings-account-form">
        <h2 id="${onboarding ? "settings-title" : "settings-account-sheet-title"}">${onboarding ? "Connect GitHub" : "Add Account"}</h2>
        <p class="settings-welcome-subtitle">Choose how to connect your GitHub.com account.</p>
        ${signInContent()}
        <footer class="settings-form-footer">
          ${onboarding ? steps(3) : ""}${button(onboarding ? "Back" : "Cancel", onboarding ? "concepts" : "back")}
        </footer></div>`;
      if (onboarding) {
        article.innerHTML = form;
      } else {
        header.innerHTML = heading("Settings", standalone ? "" : action("Done", "close"));
        article.innerHTML = `${macSettingsPanes()}<dialog class="settings-account-sheet" aria-labelledby="settings-account-sheet-title">
          ${form}<p class="settings-account-sheet-message" role="status" hidden></p></dialog>`;
        const sheet = article.querySelector(".settings-account-sheet");
        sheet.addEventListener("cancel", event => {
          event.preventDefault();
          cancelDevice();
          route("main");
        });
        sheet.showModal();
      }
      return;
    }
    header.innerHTML = heading("MergeRight", "", !onboarding ? button("Cancel", "back", "settings-sheet-cancel") : "");
    article.innerHTML = group("", row(`<div class="settings-signin-intro"><strong>Connect GitHub</strong>
      <p>Choose how to connect your GitHub.com account. MergeRight stores your credential in
        ${android ? "its private storage on this phone" : "the iPhone Keychain"} and talks to GitHub directly.</p>
      ${signInContent()}</div>`));
  }

  function signInContent() {
    if (device) return devicePanel(device, desktop);
    if (usingToken) {
      return `<form class="settings-signin-token" data-settings-form="account">
        <label for="settings-personal-token">Personal access token</label>
        <input id="settings-personal-token" class="settings-field" type="password" name="token"
          placeholder="Personal access token" autocomplete="new-password" autocorrect="off" autocapitalize="off" required>
        ${externalLink("Create a token with the right scopes", tokenCreationURL(desktop))}
        <div class="settings-control">${action("Sign-in choices", "cancelDevice")}
          ${desktop ? "" : action("Paste", "pasteToken", "", "settings-text")}
          <button class="settings-button settings-primary" type="submit" disabled>Add account</button>
        </div>
      </form>`;
    }
    return `<div class="settings-signin-choices" role="group" aria-label="GitHub sign-in choices">
      ${action("Sign in with GitHub", "deviceCode", "", "settings-primary", !state.oauthAvailable)}
      ${action("Use a personal access token", "chooseToken", "", "settings-primary")}
      ${state.oauthAvailable ? `<p class="settings-small">On GitHub, grant MergeRight access to each organization whose private pull requests you want to see.</p>`
        : `<p class="settings-small">Sign in with GitHub is unavailable in this build.
        The build needs a GitHub OAuth app with device flow enabled and its public client ID configured as
        <code>MERGERIGHT_GITHUB_CLIENT_ID</code>.</p>`}
    </div>`;
  }

  function renderList() {
    const [title, placeholder] = tokenLists[list];
    header.innerHTML = heading(title, "", `<button type="button" class="settings-button settings-back" data-settings="back">
      ${icon("back")}<span class="sr-only">‹ Settings</span></button>`);
    const entries = (state.preferences[list] ?? []).map((item) =>
      row(`<div class="settings-swipe-content">${escape(item)}</div><button class="settings-button settings-swipe-action" type="button"
        data-settings="removeToken" data-value="${list}" data-item="${escape(item)}">Delete</button>`, 'data-settings-swipe="token"')).join("");
    article.innerHTML = (entries ? group("", entries) : "") + group("", row(tokenInput(list, placeholder)));
  }

  function devicePanel(attempt, mac) {
    return `<div class="settings-device"><div>Enter this code on ${escape(hostname(attempt.verificationUri))}:</div>
      <div class="settings-device-code"><code>${escape(attempt.userCode)}</code>${action("Copy", "copyCode")}</div>
      ${externalLink(mac ? "Open GitHub" : "Open github.com/login/device", attempt.verificationUri)}
      <div class="settings-small">On GitHub’s authorization screen, look for <strong>Organization access</strong>.
        Choose <strong>Grant</strong> for each organization you want in MergeRight,
        or <strong>Request</strong> if an organization owner needs to approve access.</div>
      <div class="settings-small">Waiting for you to authorize… ${action("Cancel", "cancelDevice", "", "settings-text")}</div>
    </div>`;
  }

  function route(next) {
    if (view === "main") returnScroll = article.scrollTop;
    view = next;
    article.scrollTop = 0;
    showMessage("");
    render();
    if (next === "main") {
      article.scrollTop = returnScroll;
      updateTitlePosition();
    }
  }

  async function save(key, value) {
    const active = generation;
    pending = pending.catch(() => {}).then(async () => {
      // An edit to the saved value (a list entry, a stepper) starts from the engine's copy:
      // the main window may have muted or watched something since this window loaded.
      const previous = typeof value === "function"
        ? (await engine("settings"))?.preferences?.[key] ?? state.preferences[key]
        : state.preferences[key];
      const next = typeof value === "function" ? value(previous) : value;
      if (next === previous) return;
      const updated = await engine("saveSettings", { preferences: { [key]: next } });
      if (dialog.open && generation === active) {
        state = { ...updated, notificationStatus: state.notificationStatus };
        if (key === "launchAtLogin") showMessage("");
        render();
      } else {
        state.preferences = updated.preferences;
      }
      await onUpdate();
    });
    try {
      await pending;
    } catch (error) {
      if (dialog.open && generation === active) {
        await load();
        showMessage(error);
      }
    }
  }

  async function run(control, perform) {
    if (!control || control.disabled) return;
    control.disabled = true;
    showMessage("");
    try { await perform(); }
    catch (error) { showMessage(error); }
    finally { control.disabled = false; }
  }

  async function update(command, payload) {
    await engine(command, payload);
    await onUpdate();
    if (dialog.open) await load();
  }

  function confirmAccountRemoval(account) {
    const confirmation = document.createElement("dialog");
    const title = desktop ? "Remove this account?" : "Sign out?";
    const remove = `${desktop ? "Remove" : "Sign out"} ${account.login}`;
    confirmation.className = "settings-remove-confirmation";
    confirmation.setAttribute("aria-label", title);
    confirmation.innerHTML = `<h2>${title}</h2>${desktop ? `<p>Its token is deleted from the ${credentialStore}. You will need to sign in to ${escape(hostname(account.host))} again to get it back.</p>` : ""}
      <form method="dialog">
        <button type="submit" value="cancel" autofocus>Cancel</button>
        <button type="submit" value="remove" class="negative">${escape(remove)}</button>
      </form>`;
    dialog.after(confirmation);
    return new Promise(resolve => {
      confirmation.addEventListener("close", () => {
        confirmation.remove();
        resolve(confirmation.returnValue === "remove");
      }, {once:true});
      confirmation.showModal();
    });
  }

  function cancelDevice() {
    clearTimeout(timer);
    deviceGeneration++;
    device = undefined;
    usingToken = false;
  }

  function ownsSignIn(session) {
    return dialog.open && view === session.view && generation === session.generation
      && session.methodGeneration === deviceGeneration;
  }

  function updateCredentialSubmit(form) {
    const submit = form.querySelector('button[type="submit"]');
    const ready = form.elements.token?.value.trim();
    if (submit) submit.disabled = !ready || form.hasAttribute("aria-busy");
  }

  function finishOnboarding() {
    close();
    onboardingConsent = true;
    void requestOnboardingConsent();
  }

  function finishLinearStep() {
    if (desktop) {
      flow = "done";
      render();
    } else finishOnboarding();
  }

  function advanceFromGitHub() {
    cancelDevice();
    if (state?.linearConfigured) {
      finishLinearStep();
    } else {
      flow = "linear";
      render();
    }
  }

  async function signedIn(account, session) {
    if (ownsSignIn(session)) {
      cancelDevice();
      session.methodGeneration = deviceGeneration;
    }
    await onUpdate();
    if (ownsSignIn(session)) {
      if (!desktop && view === "onboarding") {
        if (flow === "signIn") advanceFromGitHub();
      } else {
        const loading = load();
        session.generation = generation;
        await loading;
        if (ownsSignIn(session)) {
          if (view === "onboarding") {
            justSignedIn = account?.login || state.accounts.at(-1)?.login || "";
            advanceFromGitHub();
          } else route("main");
        }
      }
    }
    if (!desktop) await refreshPermission();
  }

  async function requestCode() {
    if (!state.oauthAvailable) return;
    cancelDevice();
    const session = { view, generation, methodGeneration: deviceGeneration };
    const host = signInHost;
    let started;
    try {
      started = await engine("deviceCode", { host });
    } catch (error) {
      if (ownsSignIn(session)) throw error;
      return;
    }
    if (!ownsSignIn(session) || !["onboarding", "addAccount"].includes(view)) return;
    const { interval } = started;
    const lifetime = started.expiresIn ?? started.expires_in;
    const attempt = {
      deviceCode: started.deviceCode ?? started.device_code,
      userCode: started.userCode ?? started.user_code,
      verificationUri: started.verificationUri ?? started.verification_uri ?? started.verification_url,
      interval: Number.isInteger(interval) ? Math.max(1, interval) : 5,
      expires: Date.now() + (Number.isInteger(lifetime) ? lifetime : 900) * 1000,
    };
    device = attempt;
    render();
    const poll = async () => {
      if (attempt !== device || !dialog.open) return;
      try {
        if (Date.now() >= attempt.expires) throw new Error("The device code expired. Request a new code.");
        const result = await engine("devicePoll", { host, deviceCode: attempt.deviceCode });
        if (attempt !== device) return;
        const status = result.status ?? result.error;
        if (result.authorized) {
          await signedIn(undefined, session);
          return;
        }
        if (status === "slow_down") {
          const requested = Number.isInteger(result.interval) ? result.interval : 0;
          attempt.interval = Math.max(attempt.interval + 5, requested);
        } else if (status === "expired_token") throw new Error("The sign-in code expired. Start again.");
        else if (status === "access_denied") throw new Error("Sign-in was denied on the authorization page.");
        else if (status && status !== "authorization_pending" && !result.pending) {
          throw new Error(result.error_description ?? `Device flow failed: ${status}`);
        }
        timer = setTimeout(poll, attempt.interval * 1000);
      } catch (error) {
        if (attempt !== device || !ownsSignIn(session)) return;
        cancelDevice();
        render();
        showMessage(error instanceof Error ? error.message : error);
      }
    };
    timer = setTimeout(poll, attempt.interval * 1000);
  }

  async function loadDocument(command) {
    if (command === "whatsNew") {
      const active = generation;
      const releases = await engine(command);
      if (dialog.open && generation === active && view === "main" && releases.length) {
        docs = releases;
        route(command);
      }
      return;
    }
    const active = generation;
    docs = undefined;
    route(command);
    const bundle = await engine(command);
    if (!dialog.open || view !== command || generation !== active) return;
    docs = typeof bundle === "string" ? bundle : [bundle.license, bundle.notices].filter(Boolean).join("\n\n");
    render();
  }

  function cleanEntry(key, value) {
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

  dialog.addEventListener("close", () => {
    generation++;
    dialog.hidden = false;
    cancelDevice();
    view = "main";
    replaceLinear = false;
    docs = undefined;
    pane = "general";
    article.replaceChildren();
    onTabVisibilityChange?.();
  });

  dialog.addEventListener("cancel", (event) => {
    if (view === "onboarding" && (!desktop || article.querySelector('form[data-settings-form="linear"][aria-busy]'))) {
      event.preventDefault();
      return;
    }
    if (desktop && ["acknowledgements", "whatsNew"].includes(view)) return;
    if (["list", "addAccount", "acknowledgements", "whatsNew"].includes(view)) {
      event.preventDefault();
      cancelDevice();
      route("main");
    }
  });

  dialog.addEventListener("keydown", (event) => {
    const selected = event.target.closest('.settings-sidebar button[data-settings="pane"]');
    if (!selected || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const current = panes.findIndex(([id]) => id === selected.dataset.value);
    const target = Math.max(0, Math.min(panes.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)));
    if (target !== current) {
      pane = panes[target][0];
      article.querySelector(".settings-content").scrollTop = 0;
      render();
      article.querySelector('[aria-current="page"]')?.focus();
    }
  });

  dialog.addEventListener("change", (event) => {
    const input = event.target;
    const key = input.dataset.preference;
    if (key) {
      const original = state.preferences[key];
      const value = typeof original === "boolean" ? input.type === "checkbox" ? input.checked : input.value === "true" :
        typeof original === "number" ? Number(input.value) : input.value;
      save(key, value);
    } else if (input.dataset.account !== undefined) {
      run(input, async () => {
        try { await update("toggleAccount", { id: input.dataset.account, enabled: input.checked }); }
        catch (error) { input.checked = !input.checked; throw error; }
      });
    }
  });

  dialog.addEventListener("input", (event) => {
    const input = event.target;
    const form = input.form;
    if (input.dataset.preference === "diffFontSize") {
      const sample = input.closest(".settings-code-size").querySelector("code");
      input.style.setProperty("--settings-range-progress", `${codeSizeProgress(input.valueAsNumber)}%`);
      sample.style.fontSize = `${input.value}px`;
      sample.textContent = `let sample = "the quick brown fox"  // ${input.value} pt`;
    }
    if (["account", "linear"].includes(form?.dataset.settingsForm)) {
      updateCredentialSubmit(form);
      return;
    }
    const submit = form?.querySelector('button[type="submit"]');
    if (!submit) return;
    const valid = input.name === "entry" ? cleanEntry(form.dataset.list, input.value) :
      form.elements.token?.value.trim() && (form.elements.host?.value.trim() ?? true);
    submit.disabled = !valid;
  });

  dialog.addEventListener("click", (event) => {
    const control = event.target.closest("button[data-settings]");
    if (!control) return;
    if (control.dataset.settings === "step") {
      if (control.disabled) return;
      const { value, step } = control.dataset;
      const { min, max } = control.parentElement.dataset;
      save(value, current => Math.max(Number(min), Math.min(Number(max), current + Number(step))));
      return;
    }
    run(control, async () => {
      const value = control.dataset.value;
      switch (control.dataset.settings) {
        case "close": close(); break;
        case "back": cancelDevice(); route("main"); break;
        case "start": finishOnboarding(); break;
        case "skipLinear": finishLinearStep(); break;
        case "pane":
          pane = value;
          article.querySelector(".settings-content").scrollTop = 0;
          render();
          break;
        case "concepts": cancelDevice(); flow = "concepts"; render(); break;
        case "continue": flow = "signIn"; render(); break;
        case "welcome": cancelDevice(); flow = "welcome"; render(); break;
        case "addAccount": route("addAccount"); break;
        case "openList": list = value; route("list"); break;
        case "layout": await save("diffLayout", value); break;
        case "removeToken":
          await save(value, items => items.filter(item => item !== control.dataset.item));
          break;
        case "removeAccount": {
          const account = state.accounts.find((item) => item.id === value);
          if (!account) break;
          if (await confirmAccountRemoval(account)) await update("removeAccount", { id: value });
          else if (control.isConnected) {
            control.disabled = false;
            control.focus({preventScroll:true});
          }
          break;
        }
        case "replaceLinear": replaceLinear = true; render(); article.querySelector('form[data-settings-form="linear"] input')?.focus(); break;
        case "removeLinear": replaceLinear = false; await update("configureLinear", { token: "" }); break;
        case "notificationSettings": await engine("notificationSettings"); break;
        case "requestNotifications": await requestOnboardingConsent(true); break;
        case "deviceCode": await requestCode(); break;
        case "chooseToken":
          cancelDevice();
          usingToken = true;
          render();
          article.querySelector("#settings-personal-token")?.focus();
          break;
        case "cancelDevice": cancelDevice(); render(); break;
        case "copyCode": if (device) await engine("copyText", { text: device.userCode }); break;
        case "pasteToken": {
          const input = control.closest("form")?.elements.token;
          if (!input) break;
          const before = input.value;
          const pasted = (await engine("pasteToken"))?.trim();
          if (pasted && dialog.open && input.isConnected && input.value === before) {
            input.value = pasted;
            input.dispatchEvent(new Event("input", { bubbles: true }));
          }
          break;
        }
        case "refresh": await update("refresh", {}); break;
        case "whatsNew": await loadDocument("whatsNew"); break;
        case "acknowledgements": await loadDocument("acknowledgements"); break;
      }
    });
  });

  dialog.addEventListener("submit", (event) => {
    const form = event.target.closest("form[data-settings-form]");
    if (!form) return;
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(form));
    const submit = event.submitter ?? form.querySelector('button[type="submit"]');
    if (form.dataset.settingsForm === "token") {
      const key = form.dataset.list;
      const value = cleanEntry(key, fields.entry);
      if (!value) return;
      if (state.preferences[key].includes(value)) {
        if (desktop) {
          form.reset();
          submit.disabled = true;
        }
        return;
      }
      run(submit, () => save(key, items => items.includes(value) ? items : [...items, value]));
      return;
    }
    if (form.dataset.settingsForm === "account") {
      if (!submit || submit.disabled) return;
      const paste = form.querySelector('[data-settings="pasteToken"]');
      const back = form.querySelector('[data-settings="cancelDevice"]');
      const session = { view, generation, methodGeneration: deviceGeneration };
      form.setAttribute("aria-busy", "true");
      if (paste) paste.disabled = true;
      if (back) back.disabled = true;
      run(submit, async () => {
        try {
          await signedIn(await engine("addAccount", { host: signInHost, token: fields.token.trim() }), session);
        } catch (error) {
          if (ownsSignIn(session) && form.isConnected) throw error;
        }
      }).finally(() => {
        form.removeAttribute("aria-busy");
        if (paste) paste.disabled = false;
        if (back) back.disabled = false;
        updateCredentialSubmit(form);
      });
    } else if (form.dataset.settingsForm === "linear") {
      const token = fields.token.trim();
      if (!submit || submit.disabled || !token) return;
      const onboarding = view === "onboarding";
      const skip = form.querySelector('[data-settings="skipLinear"]');
      const paste = form.querySelector('[data-settings="pasteToken"]');
      form.setAttribute("aria-busy", "true");
      if (skip) skip.disabled = true;
      if (paste) paste.disabled = true;
      run(submit, async () => {
        if (onboarding) {
          await engine("configureLinear", { token });
          if (form.isConnected) finishLinearStep();
          await onUpdate();
        } else {
          replaceLinear = false;
          await update("configureLinear", { token });
        }
      }).finally(() => {
        form.removeAttribute("aria-busy");
        if (skip) skip.disabled = false;
        if (paste) paste.disabled = false;
        updateCredentialSubmit(form);
      });
    }
  });

  if (!desktop) {
    article.addEventListener?.("scroll", updateTitlePosition, { passive: true });
    document.addEventListener("click", (event) => {
      if (!dialog.open || dialog.hidden || !["main", "list"].includes(view) ||
          !event.target.closest(".bottom-tabs [data-bucket]")) return;
      tabScroll = article.scrollTop;
      dialog.hidden = true;
      onTabVisibilityChange?.();
    }, true);
    dialog.addEventListener("touchstart", (event) => {
      const swiped = event.target.closest("[data-settings-swipe]");
      if (swiped) gesture = { swiped, x: event.touches[0].clientX, y: event.touches[0].clientY };
    }, { passive: true });
    dialog.addEventListener("touchend", (event) => {
      if (!gesture) return;
      const { clientX, clientY } = event.changedTouches[0];
      const { swiped, x, y } = gesture;
      if (Math.abs(clientY - y) < 30 && Math.abs(clientX - x) > 35) {
        if (clientX < x) {
          dialog.querySelectorAll(".settings-swiped").forEach((row) => row.classList.remove("settings-swiped"));
          swiped.classList.add("settings-swiped");
        } else swiped.classList.remove("settings-swiped");
      }
      gesture = undefined;
    }, { passive: true });
  }

  const rereadPermission = () => {
    foreground++;
    void requestOnboardingConsent();
    void refreshPermission();
  };
  window.addEventListener("focus", rereadPermission);
  if (!desktop) {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) rereadPermission();
    });
    window.__TAURI__?.event?.listen("ios://active", rereadPermission).catch(() => {});
  }
  return { open, close, observeAccounts, presentLaunchNotes, tabIsVisible };
}
