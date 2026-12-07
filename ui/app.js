import { escape, markdown } from "./markup.js";
import { createDetail } from "./detail.js";
import { createSettings } from "./settings.js";
import { icon, stackBadge, tierIcon } from "./icons.js";
import { createInboxActions } from "./inbox-actions.js";
import { installPaneResizing } from "./pane-resize.js";
import { pushedPRChange } from "./phone-push.js";
import { accountBudget } from "./account-budget.js";
import { installMacTitlebar } from "./mac-titlebar.js";
import { prLabelChip } from "./pr-labels.js";
import { savedFilterIcon } from "./saved-filters.js";
import { mountSavedFilters } from "./vendor/row-menu/saved-filters.js";
import { createInboxSearch } from "./inbox-search.js";
import { loadControls } from "./controls.js";

const mac = /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2;
const desktop = mac || !/iPhone|iPad|iPod|Macintosh|Android/.test(navigator.userAgent);
document.body.classList.toggle("mobile", !desktop);
document.body.classList.toggle("desktop", desktop);
document.body.classList.toggle("mac", mac);
document.body.classList.toggle("window-active", document.hasFocus());
window.addEventListener("focus", () => document.body.classList.add("window-active"));
window.addEventListener("blur", () => document.body.classList.remove("window-active"));

const { invoke } = window.__TAURI__.core;
if (mac) {
  installMacTitlebar(document.querySelector(".app-toolbar"), invoke);
}
const { listen } = window.__TAURI__.event;
const engine = (action, payload = {}) => invoke("mergeright", { action, payload });
const $ = (id) => document.getElementById(id);
const search = $("search");
const scopeControl = $("scope-control");
const scopeHide = $("scope-hide");
const detail = $("detail");
const rows = $("rows");
const sidebar = document.querySelector(".sidebar-content");
const syncPaneBounds = desktop ? installPaneResizing(document.body) : () => {};
const syncAge = new Intl.RelativeTimeFormat("en", { style: "narrow", numeric: "always" });

const icons = {
  needsMyReview: "eye",
  mine: "person",
  watching: "binoculars",
  following: "buildings",
  drafts: "pencil",
  settings: "gear",
};
const tierIcons = ["merge", "warning", "cross", "refresh", "bubble", "personPlus", "overdue", "clock", "eye", "more"];
const tabs = [
  ["needsMyReview", "Review", "eye.fill"],
  ["mine", "Mine", "person.crop.circle.fill"],
  ["watching", "Watching", "binoculars.fill"],
  ["settings", "Settings", "gearshape.fill"],
];
let bucket = "needsMyReview";
let ownerScope = "all";
let current;
let lastTray;
let currentDeepLink = 0;
let previousAccountCount;
let searchTimer;
let pendingFilter = Promise.resolve();
let queued = false;
let reading = false;
let manualRefreshes = 0;
let selectInFlight = false;
let focusMode = false;
let shelfTimer;
let restoreScroll;
let reportedError;
let reportedAt; // syncedAt when reportedError was set
let dismissedSyncError;
const lastInboxHTML = new Map();
const inboxScroll = new Map();
const phoneRoutes = new Map();
let pendingPhoneRoute;
let phonePush;
let phoneMoveToast;
let approvedSelection;
const marksKey = "mergeright.inbox.read";
const readMarks = new Map(Object.entries(readLocalMarks()));
const detailView = createDetail({
  element: detail,
  engine,
  onSelect: (id) => dispatch(`open:${id}`),
  onSwipePR: selectAdjacentPR,
  rowFor: (id) => findRow(id),
  getDesktopMenu: () => rowMenuReady,
  onClose: async () => {
    focusMode = false;
    document.body.classList.remove("focus-mode");
    await selectPR(undefined);
  },
  onUpdate: refreshView,
  onApprovalHeld: advanceAfterApproval,
  onApprovalUndone: returnToApproval,
});
const settingsView = createSettings({
  dialog: $("settings-dialog"), engine, desktop, mac, onUpdate: refreshView,
  onTabVisibilityChange: renderPhoneTabs,
});
async function changeSavedFilter(action, payload) {
  await engine(action, payload);
  await refreshView();
}
const savedFilters = mountSavedFilters($("saved-filters-host"), {
  commands: {
    save: payload => changeSavedFilter("saveFilter", payload),
    remove: payload => changeSavedFilter("deleteFilter", payload),
    move: payload => changeSavedFilter("moveFilter", payload),
    setHidden: payload => changeSavedFilter("setBuiltinFilterHidden", payload),
  },
  getQuery: () => search.value,
  onToggle: toggleFilter,
  openSearchSyntax: () => inboxSearch.open(true),
});
const inboxSearch = createInboxSearch({
  search, editor: savedFilters.queryInput, dialog: $("search-syntax-dialog"),
  reference: $("search-syntax-fields"), lists: [$("search-suggestions"), savedFilters.suggestions],
  getValues: () => current?.searchValues ?? {},
});
let desktopRowMenu;
let mountPhoneRowMenu;
let refreshButton;
const refreshHost = $("refresh-host");
const phoneRefreshContent = desktop ? undefined : document.createElement("span");
if (phoneRefreshContent) $("status").before(refreshHost);
async function loadRowMenu() {
  try {
    const pilot = await loadControls();
    if (desktop) desktopRowMenu = pilot?.createRowMenu();
    else mountPhoneRowMenu = pilot?.mountPhoneRowMenu;
  } catch (error) {
    console.warn("Could not load the row menu", error);
  }
  return desktopRowMenu;
}
const rowActions = createInboxActions({
  rows, mobile: !desktop, findRow,
  getDesktopMenu: () => desktopRowMenu,
  getPhoneMenu: () => mountPhoneRowMenu,
  hasQueuedDraft: (id) => detailView.hasQueuedDraft?.(id) ?? true,
  run: (action, row) => runRowAction(action, row).catch(report),
});
const rowMenuReady = loadRowMenu();

void loadControls().then(pilot => {
  if (!pilot) return;
  refreshButton = pilot.mountToolbarRefresh(refreshHost, {
    id: "refresh",
    class: desktop ? "tool-button" : "sync-status phone-refresh",
    title: "Refresh",
    "aria-label": "Refresh",
    icon: phoneRefreshContent ?? icon("refresh"),
    onClick: () => dispatch("refresh").catch(report),
  });
  renderRefreshButton();
}).catch(error => console.warn("Could not mount the Refresh button", error));
$("search-icon").innerHTML = icon("search");
$("search-syntax").innerHTML = icon("question");
$("scope-icon").innerHTML = icon("scope");
$("desktop-settings").innerHTML = `<span class="glyph">${icon("gear")}</span><span class="nav-label">Settings</span>`;
$("compact-toggle").innerHTML = icon("sidebar");
$("manage-filters").innerHTML = `<span class="glyph">${icon("gear")}</span><span class="nav-label">Manage filters</span>`;
$("phone-saved-filters").innerHTML = icon("bookmark");
const searchClear = !desktop ? document.createElement("button") : null;
if (searchClear) {
  searchClear.type = "button";
  searchClear.className = "toolbar-search-clear";
  searchClear.dataset.action = "clearSearch";
  searchClear.setAttribute("aria-label", "Clear search");
  searchClear.innerHTML = icon("close", "", "xmark");
  searchClear.hidden = true;
  $("search-syntax").before(searchClear);
}

function setHTML(id, html) {
  if (lastInboxHTML.get(id) === html) return;
  $(id).innerHTML = html;
  lastInboxHTML.set(id, html);
}

function scopeChoice(value, title) {
  const selected = value === ownerScope;
  const label = desktop ? escape(title) : `${selected ? icon("check", "org-check") : ""}<span>${escape(title)}</span>`;
  return `<button type="button" data-scope="${escape(value)}" aria-pressed="${selected}">${label}</button>`;
}

function closeScopeMenu(restoreFocus = false) {
  scopeHide.open = false;
  scopeControl.open = false;
  if (restoreFocus) scopeControl.firstElementChild.focus({ preventScroll: true });
}

function report(error) {
  reportedError = String(error);
  reportedAt = current?.syncedAt;
  dismissedSyncError = undefined;
  if (current) { renderStatus(); renderBanners(); }
  else setHTML("rows", `<div class="placeholder">
    <h2>Could not load the inbox</h2><p>${escape(reportedError)}</p>
    <button class="primary" data-action="refresh">Retry</button>
  </div>`);
}

async function refreshView() {
  if (reading) {
    queued = true;
    return;
  }
  reading = true;
  try {
    do {
      queued = false;
      const query = search.value;
      const requestedScope = ownerScope;
      const snapshot = await engine("snapshot", { query, scope: requestedScope, phone: !desktop });
      if (query !== search.value || requestedScope !== ownerScope) {
        queued = true;
        continue;
      }
      const linked = snapshot.openPR && snapshot.openSerial !== currentDeepLink;
      if (!linked && await reconcileInboxSelection(snapshot)) {
        queued = true;
        continue;
      }
      if (linked || approvedSelection !== snapshot.selected) approvedSelection = undefined;
      current = snapshot;
      // A sync that finished after the report, with no error, clears the old message.
      if (reportedError && !snapshot.syncError && snapshot.syncedAt !== reportedAt) reportedError = undefined;
      if (linked) {
        pendingPhoneRoute = undefined;
        currentDeepLink = snapshot.openSerial;
        const linkedBucket = desktop ? snapshot.selectedBucket : snapshot.selectedRow?.phoneTab;
        if (linkedBucket && linkedBucket !== bucket) changeInboxBucket(linkedBucket);
        if (snapshot.openPRScopeMismatch) ownerScope = "all";
        await engine("ackLink", { serial: snapshot.openSerial });
        queued = true;
      } else if (snapshot.selected && snapshot.selectedBucket && desktop && !selectInFlight && !approvedSelection) {
        if (bucket !== snapshot.selectedBucket) changeInboxBucket(snapshot.selectedBucket);
      }
      if (!desktop) {
        const tab = bucket;
        if (linked || phonePush?.id !== snapshot.selected || phonePush?.tab !== tab) {
          const resumedNotice = !linked && pendingPhoneRoute?.id === snapshot.selected && pendingPhoneRoute?.moveAnnounced;
          phonePush = snapshot.selected ? { id: snapshot.selected, tab, announced: Boolean(resumedNotice) } : undefined;
        }
      }
      render(linked && snapshot.openTicket);
      if (desktop && linked && snapshot.selected) {
        rows.querySelector(`[data-pr="${CSS.escape(snapshot.selected)}"]`)?.scrollIntoView({block:"nearest"});
      }
      settingsView.observeAccounts(snapshot.accounts, snapshot.syncedAt, snapshot.accountRows);
      const firstSnapshot = previousAccountCount === undefined;
      const shouldOnboard = !snapshot.storageError && !snapshot.accounts &&
        (firstSnapshot || (!desktop && previousAccountCount > 0));
      previousAccountCount = snapshot.accounts;
      if (shouldOnboard) settingsView.open(true).catch(report);
      if (firstSnapshot && !snapshot.storageError) settingsView.presentLaunchNotes(!desktop || snapshot.accounts > 0).catch(report);
    } while (queued);
  } catch (error) {
    report(error);
  } finally {
    reading = false;
  }
}

function visibleRows() {
  return visibleSections().flatMap((group) => group.rows);
}

function findRow(id) {
  if (!id || !current) return undefined;
  return Object.values(current.sections).flatMap((groups) => groups.flatMap((group) => group.rows))
    .find((item) => item.id === id);
}

function visibleSections(snapshot = current) {
  return snapshot?.sections[bucket] ?? [];
}

async function reconcileInboxSelection(snapshot) {
  if (selectInFlight || !desktop && phonePush?.tab !== bucket) return false;
  const id = desktop ? current?.selected : phonePush?.id;
  if (!id || snapshot.selected && snapshot.selected !== id) return false;
  // A held approval drops the row while Undo shows; move forward like any other own write.
  const held = snapshot.heldApprovals?.includes(id);
  const recentWrite = held || snapshot.recentWrites?.includes(id);
  if (desktop && !recentWrite) return false;
  const drawn = value => visibleSections(value).flatMap(section => section.rows.map(row => row.id));
  const before = drawn(current);
  if (desktop && !before.includes(id)) return false;
  const change = pushedPRChange(id, before, drawn(snapshot), {
    ranked: snapshot.selected === id,
    recentWrite,
    forwardOnly: held || approvedSelection === id,
    announced: phonePush?.announced,
  });
  if (change?.action === "advance") {
    if (desktop && !snapshot.selected && !change.next) return false;
    phonePush = undefined;
    await engine("select", { id: change.next, bucket, openSerial: snapshot.openSerial });
    return true;
  }
  if (desktop) return false;
  if (change?.action === "left") announcePhoneMove("That pull request left your inbox", snapshot.toast);
  if (change?.action === "moved") {
    phonePush.announced = true;
    const destination = snapshot.selectedRow?.phoneTab;
    const name = tabs.find(([tab]) => tab === destination)?.[1];
    if (name) announcePhoneMove(`This pull request moved to ${name}`, snapshot.toast);
  }
  return false;
}

function relativeTime(seconds) {
  if (!Number.isFinite(seconds)) return "";
  const elapsed = Math.max(0, Math.floor(Date.now() / 1000 - seconds));
  const [range, unit] = elapsed < 60 ? [1, "second"] : elapsed < 3600 ? [60, "minute"] :
    elapsed < 86400 ? [3600, "hour"] : elapsed < 604800 ? [86400, "day"] : elapsed < 2629800 ? [604800, "week"] :
    elapsed < 31557600 ? [2629800, "month"] : [31557600, "year"];
  return syncAge.format(-Math.floor(elapsed / range), unit).replace(" ago", "").replace(/^in /, "");
}

function numberBadge(group) {
  if (group.shown === group.total) return group.total ? String(group.total) : "";
  return `${group.shown}/${group.total}`;
}

function renderPhoneTabs() {
  if (!current) return;
  const activeTab = settingsView.tabIsVisible() ? "settings" : bucket;
  const tabsElement = $("bottom-tabs");
  const focused = document.activeElement;
  const focusedIndex = [...tabsElement.children].indexOf(focused);
  setHTML("bottom-tabs", tabs.map(([id, title, symbol]) => {
    const count = id === "mine" ? current.readyCount : id === "needsMyReview" ? current.tray.attentionCount : 0;
    const target = id === "settings" ? 'data-action="settings"' : `data-bucket="${id}"`;
    return `<button ${target} aria-current="${id === activeTab ? "page" : "false"}">
      <span class="glyph">${icon(icons[id], "", symbol)}</span><span>${title}</span>
      ${count ? `<span class="badge">${count}</span>` : ""}
    </button>`;
  }).join(""));
  if (focusedIndex >= 0 && !focused.isConnected) {
    tabsElement.children[focusedIndex]?.focus({ preventScroll: true });
  }
}

function render(openTicket = false) {
  inboxSearch.refresh();
  const group = current.buckets.find((item) => item.id === bucket);
  $("title").textContent = group?.title ?? "Pull requests";
  const compact = desktop && current.compactSidebar;
  document.body.classList.toggle("compact", compact);
  if (focusMode && !current.selected) {
    focusMode = false;
    document.body.classList.remove("focus-mode");
  }
  if (!compact || current.sidebarShelf === false || focusMode) {
    clearTimeout(shelfTimer);
    document.body.classList.remove("shelf-open");
  }
  syncPaneBounds();
  setHTML("buckets", current.buckets.map((item) => `<button class="nav-button ${item.id === "needsMyReview" ? "review-count" : ""}"
    title="${escape(item.title)}" data-bucket="${item.id}" aria-current="${item.id === bucket ? "page" : "false"}">
    <span class="glyph">${icon(icons[item.id])}</span>
    <span class="nav-label">${escape(item.title)}</span>
    <span class="count" title="${item.shown} of ${item.total}">${numberBadge(item)}</span>
    <span class="count compact-count" title="${item.shown} of ${item.total}" aria-hidden="true">${item.shown || ""}</span>
  </button>`).join(""));
  setHTML("filters", current.filters.filter(filter => !filter.hidden).map(filter => `<button type="button" class="nav-button" title="${escape(filter.name)}"
    data-filter="${escape(filter.id)}" aria-pressed="${filter.active}">
    <span class="glyph">${savedFilterIcon(filter)}</span>
    <span class="nav-label">${escape(filter.name)}</span>
  </button>`).join(""));
  $("manage-filters").disabled = $("phone-saved-filters").disabled = false;
  savedFilters.setFilters(current.filters);
  renderPhoneTabs();
  const accountRows = current.accountRows ?? [];
  $("accounts-group").hidden = !accountRows.length;
  setHTML("account-rows", accountRows.map((account) => {
    const host = hostname(account.host);
    const limit = account.rateLimit;
    const budget = desktop ? accountBudget(limit) : undefined;
    const meter = budget && budget.fraction < 0.25
      ? `<meter class="account-rate-limit${budget.fraction < 0.1 ? " is-low" : ""}" min="0" max="${limit.limit}" value="${limit.remaining}"
          aria-label="API budget for ${escape(account.login)}" title="${escape(`${limit.remaining} of ${limit.limit} API points left, resets ${budget.reset}`)}"></meter>`
      : "";
    return `<div class="account-row" ${account.enabled ? "" : 'aria-disabled="true"'} title="${escape(`${account.login} · ${host}`)}">
      ${avatar(account.avatarUrl, account.displayName || account.login)}
      <span class="account-name">${escape(account.login)}<small>${escape(host)}</small></span>${meter}
    </div>`;
  }).join(""));
  const personal = (owner) => accountRows.some((account) => account.login.toLowerCase() === owner.toLowerCase());
  const organization = (owner) => personal(owner) ? `Personal (${owner})` : owner;
  setHTML("scope", scopeChoice("all", "All organizations") + current.owners.map(owner => scopeChoice(`only:${owner}`, organization(owner))).join(""));
  setHTML("scope-hidden-owners", current.owners.map(owner => scopeChoice(`hide:${owner}`, organization(owner))).join(""));
  scopeControl.hidden = !current.owners.length;
  const owner = ownerScope.split(":").slice(1).join(":");
  $("scope-title").textContent = ownerScope === "all" ? "All orgs" : ownerScope.startsWith("hide:") ?
    `Not ${personal(owner) ? "personal" : owner}` : personal(owner) ? "Personal" : owner;
  if (!desktop) setHTML("scope-icon", icon("scope", "", ownerScope === "all" ? undefined : "line.3.horizontal.decrease.circle.fill"));
  scopeControl.classList.toggle("scoped", ownerScope !== "all");
  renderBanners();
  const query = search.value.trim();
  if (searchClear) searchClear.hidden = !search.value;
  const total = (desktop ? group?.total : group?.scopedTotal) ?? 0;
  $("filter-notice").hidden = !query;
  setHTML("filter-notice", query ? `<span>Filtered by “${escape(query)}”</span><span>${visibleRows().length} of ${total}</span>
    <button data-action="clearSearch">Clear</button>` : "");
  $("toggle-focus").disabled = !current.selected && !focusMode;
  setHTML("toggle-focus", icon(focusMode ? "contract" : "expand"));
  $("toggle-focus").setAttribute("aria-label", focusMode ? "Show pull request list" : "Focus on pull request");
  $("toggle-focus").title = $("toggle-focus").getAttribute("aria-label");
  setHTML("diff-layout", ["unified", "split"].map((layout) => `<button class="tool-button" data-layout="${layout}"
    aria-pressed="${(current.diffLayout ?? "unified") === layout}" aria-label="${layout === "unified" ? "Unified diff" : "Split diff"}"
    title="${layout === "unified" ? "Unified diff" : "Split diff"}">${icon(layout)}</button>`).join(""));
  renderRows();
  renderStatus();
  renderSurface(openTicket);
  renderToast();
  if (mac && !current.storageError) updateTray();
}

function hostname(value) {
  try { return new URL(value).hostname || value; }
  catch { return value; }
}

function avatar(url, name, login = name) {
  let photo;
  try { if (new URL(url).protocol === "https:") photo = url; } catch { /* No avatar URL. */ }
  const initials = name.trim().split(desktop ? /[\s_-]+/ : /\s+/).slice(0, 2).map((part) => [...part][0]).join("").toUpperCase();
  return `<span class="inbox-avatar" title="${escape(login)}"><span aria-hidden="true">${escape(initials)}</span>
    ${photo ? `<img src="${escape(photo)}" alt="" decoding="sync">` : ""}</span>`;
}

function tierTone(row) {
  if (row.draft && row.tier === 9) return "neutral";
  if (row.inTransit?.kind === "checks") return "orange";
  if (row.tier === 0) return "good";
  if ([1, 2, 4, 5].includes(row.tier)) return "danger";
  if ([3, 6, 8].includes(row.tier) && row.bucket === "needsMyReview") return "blue";
  return "neutral";
}

// Last scroll offset of a drawn list. A re-render, or a placeholder flash while
// a sync runs, would otherwise leave the list back at the top.
let listScroll = 0;
rows.addEventListener("scroll", () => {
  if (!rows.querySelector(":scope > .placeholder")) listScroll = rows.scrollTop;
}, { passive: true });

function renderRows() {
  if (!desktop) rows.dataset.inboxTab = bucket;
  const sections = visibleSections();
  const limit = inboxLimitNotice();
  const notices = desktop ? "" : inboxNoticeMarkup(limit);
  const banner = notices ? `<div class="inbox-notices" aria-live="polite">${notices}</div>` : "";
  if (sections.length) {
    const activeElement = document.activeElement?.dataset.pr;
    setHTML("rows", banner + sections.map((section) => {
      const row = section.rows[0];
      const tone = section.id === "urgent" ? "pink" : section.id === "checksRunning" ? "orange" : tierTone(row);
      const special = section.id === "urgent" ? "flame" : section.id === "checksRunning" ? "clock" :
        section.rows.every((item) => item.draft && item.tier === 9) ? "pencil" : "";
      return `<section class="inbox-group" aria-label="${escape(section.title)}">
        <h2 class="group-title"><span class="tier-icon tone-${tone}">${special ? icon(special) : tierIcon(row.tier, tierIcons[row.tier])}</span>${escape(section.title)}</h2>
        ${section.rows.map(renderRow).join("")}
      </section>`;
    }).join(""));
    if (activeElement) rows.querySelector(`[data-pr="${CSS.escape(activeElement)}"]`)?.focus({ preventScroll: true });
    if (restoreScroll) applyScrollRestoration();
    else rows.scrollTop = listScroll;
    rowActions.refresh();
    return;
  }
  const emptyTitles = {
    needsMyReview: ["Nothing waiting on you.", "Every review request has been answered. Enjoy it."],
    mine: ["No open pull requests.", "Pull requests you author land here as soon as they are opened."],
    drafts: ["No drafts.", "Drafts stay here, out of the queues, until you mark one ready for review."],
    watching: ["Nothing on the watch list.", "Add repositories to the watch list in Settings to follow them here."],
    following: ["Nothing new in the repositories you follow.", "Add a repository or owner/* under Following in Settings."],
  };
  const [title, description] = limit ? ["No results loaded.", ""] : emptyTitles[bucket] ?? emptyTitles.needsMyReview;
  const searchHelp = '<button type="button" class="secondary search-help-link" data-action="searchSyntax" aria-haspopup="dialog">Search syntax</button>';
  let empty;
  let searchEmpty = false;
  if (current.storageError) {
    empty = `${icon("warning")}<h2>Inbox unavailable</h2><p>${escape(current.storageError)}</p>`;
  } else if (!current.accounts) {
    empty = `${icon("personPlus", "", "person.crop.circle.badge.plus")}<h2>No account yet</h2><p>MergeRight needs a GitHub account before it can show you anything.</p><button class="primary" data-action="onboarding">Add Account…</button>`;
  } else if (!current.enabledAccounts) {
    empty = '<h2>No enabled accounts</h2><p>Enable an account in Settings to load your inbox.</p><button class="primary" data-action="settings">Open Settings</button>';
  } else if (current.syncing && !current.syncedAt) {
    empty = '<h2>Loading</h2>';
  } else if (!desktop && search.value) {
    searchEmpty = true;
    empty = `${icon("search")}<h2>No Results for “${escape(search.value)}”</h2><p>Check the spelling or try a new search.</p>${searchHelp}`;
  } else if (!desktop && ownerScope !== "all") {
    empty = `${icon("scope")}<h2>Nothing in this organization scope</h2><p>Choose All organizations to see everything.</p>`;
  } else if (search.value || ownerScope !== "all") {
    // The bucket's own empty state, with the subtitle naming the filter.
    const reason = search.value.trim() ? `No pull request in this bucket matches “${escape(search.value)}”.`
      : "Nothing here in the selected organization scope.";
    empty = `${icon(icons[bucket])}<h2>${title}</h2><p>${reason}</p>${search.value.trim() ? searchHelp : ""}`;
  } else {
    empty = `${icon(icons[bucket])}<h2>${title}</h2>${description ? `<p>${description}</p>` : ""}`;
  }
  setHTML("rows", `${banner}<div class="placeholder${searchEmpty ? " inbox-search-empty" : ""}">${empty}</div>`);
  rowActions.close();
  applyScrollRestoration();
}

function cornerItem(name, tone, label, count = "", symbol) {
  return `<span class="row-corner-item tone-${tone}" title="${label}">${icon(name, "", symbol)}${count}</span>`;
}

function rowCorner(row) {
  let result = "";
  const review = row.bucket === "needsMyReview";
  const watch = row.bucket === "watching" || row.bucket === "following";
  if (watch && row.state && row.state !== "open") return row.state === "merged" ? "Merged" : "Closed";
  switch (row.mergeRequest?.status) {
    case "pending": return "Merge pending";
    case "enqueued": return "In merge queue";
    case "failed": return "Merge failed";
    case "unknown": return "Merge outcome unknown";
  }
  // looksReadyToMerge collapses the rest to one icon.
  const ready = row.looksReadyToMerge;
  if (watch && ready) result += cornerItem("done", "good", "Ready to merge", "", "arrow.triangle.merge");
  // A row of yours shows only what it is in transit for (engine inTransit).
  if (row.inTransit?.kind === "checks") return cornerItem("clock", "orange", "Checks running", "", "clock.fill");
  if (row.inTransit?.kind === "reReview") {
    const text = row.inTransit.who ? `Waiting on ${escape(row.inTransit.who)}'s re-review` : "Waiting on a re-review";
    return cornerItem("hourglass", "orange", text, "", "hourglass");
  }
  if ((watch && !ready) || review) {
    if (watch && row.checks === "success") result += cornerItem("done", "good", "Checks passed", "", "checkmark.circle.fill");
    if ((watch || review) && row.checks === "failure") result += cornerItem("cross", "danger", "Checks failed", "", "xmark.octagon.fill");
    if ((watch || review) && row.checks === "pending") result += cornerItem("clock", "orange", "Checks running", "", "clock.fill");
    if ((watch || review) && row.conflicted) result += cornerItem("conflict", "danger", "Merge conflict");
    if ((watch || review) && row.reviewDecision === "changes_requested") result += cornerItem("bubble", "orange", "Changes requested", "", "exclamationmark.bubble.fill");
    // Only standing human approvals count; a bot-only approval shows no seal.
    if (watch && row.hasApprovedReview) result += cornerItem("done", "good", "Approved review", "", "checkmark.seal.fill");
  }
  if (watch && row.unresolvedThreads) result += cornerItem("bubble", "neutral",
    row.unresolvedCountIsPartial ? "Unresolved review threads (partial count)" : "Unresolved review threads",
    row.unresolvedCountIsPartial ? `${row.unresolvedThreads}+` : row.unresolvedThreads);
  return result;
}

function renderRow(row) {
  const titleText = escape(row.title).replace(/-(?=\S)/g, "-&#8288;");
  const title = `<span class="row-title">${titleText}</span>`;
  const activity = row.lastActivityAt ?? row.updated;
  const age = row.bucket !== "mine" && (row.bucket !== "needsMyReview" || row.tier === 9) && activity
    ? `<time datetime="${new Date(activity * 1000).toISOString()}">${escape(relativeTime(activity))}</time>` : "";
  const stack = stackBadge(row.stackPosition, row.stack);
  const person = row.mine && current.accounts === 1 ? "" : avatar(row.authorAvatarUrl, row.authorDisplayName || row.author, row.author);
  const corner = rowCorner(row);
  let lines;
  if (desktop) {
    const tags = row.labels.slice(0, 3).map(prLabelChip).join("");
    const unread = (readMarks.get(row.id) ?? Infinity) < row.updated;
    lines = `<span class="row-top">${person}${title}<span class="row-number">#${row.number}</span></span>
      <span class="row-meta"><span class="unread-dot${unread ? " unread" : ""}" ${unread ? 'aria-label="Updated since read"' : 'aria-hidden="true"'}></span>${stack}<span class="grow"></span>${corner}${age}</span>
      ${tags ? `<span class="row-labels">${tags}${row.labels.length > 3 ? `+${row.labels.length - 3}` : ""}</span>` : ""}`;
  } else {
    const repo = row.repo.split("/").pop();
    const reason = row.reason.split("·")[0].trim();
    const subtitle = reason.startsWith("Reviewed, last touched") || reason.startsWith("Draft, last touched") ? "" : reason;
    lines = `<span class="row-top">${row.draft ? icon("pencil") : ""}
      <span class="row-repo">${escape(repo)} #${row.number}</span>${stack}<span class="grow"></span>${age}</span>
      ${title}${person || subtitle || corner ? `<span class="row-meta">${person}${person ? `<span>${escape(row.author)}</span>` : ""}
        ${person && subtitle ? "·" : ""}${subtitle ? `<span class="row-subtitle">${escape(subtitle)}</span>` : ""}<span class="grow"></span>${corner}</span>` : ""}`;
  }
  return rowActions.wrap(row, `<button class="row tone-${tierTone(row)} ${row.draft ? "draft" : ""}" data-pr="${escape(row.id)}"
    title="${escape(row.reason)}" aria-current="${desktop && row.id === current.selected}"><span class="row-body">${lines}</span>
    ${desktop ? "" : icon("chevron", "row-chevron")}</button>`);
}

function inboxLimitNotice() {
  const review = bucket === "needsMyReview";
  const omitted = review ? current.reviewOmitted : bucket === "mine" ? current.authoredOmitted : 0;
  const count = omitted
    ? `About ${omitted} more search result${omitted === 1 ? "" : "s"} on GitHub.`
    : "";
  const team = review && current.teamSearchLimited ? "Some team review requests may be missing." : "";
  return count || team ? ["Inbox results limited.", count, team].filter(Boolean).join(" ") : "";
}

function inboxNoticeMarkup(notice = inboxLimitNotice()) {
  const limit = notice ? `<p class="banner banner-info">${icon("scope")} ${escape(notice)}</p>` : "";
  const pending = [...new Set(current.banner)].map(notice =>
    `<p class="banner">${icon("warning")} ${escape(notice)}</p>`);
  let offline = "";
  if (current.offline) {
    const time = Number.isFinite(current.syncedAt)
      ? new Date(current.syncedAt * 1000).toLocaleTimeString(undefined, {hour:"numeric", minute:"2-digit"})
      : "";
    const notice = time
      ? `Offline — showing data from ${time}. Sync is paused.`
      : "Offline — sync is paused and no data has been fetched yet.";
    offline = `<p class="banner">${icon("warning")} <span>${escape(notice)}</span>
      ${desktop ? `<button class="secondary" data-action="refresh"${current.syncing ? " disabled" : ""}>Try Again</button>` : ""}</p>`;
  }
  return [offline, limit, ...pending].join("");
}

function visibleSyncError() {
  const error = reportedError || (!current?.storageError && current?.syncError);
  const dismissed = dismissedSyncError?.message === error
    && (current?.syncing || dismissedSyncError?.epoch === current?.syncEpoch);
  return dismissed ? undefined : error;
}

function renderBanners() {
  if (!desktop) return;
  const error = visibleSyncError();
  const failure = error ? `<div class="banner banner-error">
    ${icon("warning")}<span>${escape(error)}</span>
    <button type="button" data-action="refresh"${current.syncing ? " disabled" : ""}>Retry</button>
    <button type="button" aria-label="Dismiss" data-action="dismissSyncError">${icon("close")}</button>
  </div>` : "";
  setHTML("banners", failure + inboxNoticeMarkup());
}

function isSyncing() {
  return Boolean(current?.syncing) || manualRefreshes > 0;
}

function renderRefreshButton() {
  if (!refreshButton) return;
  const syncing = isSyncing();
  refreshButton.disabled = syncing || Boolean(current?.storageError);
  refreshButton.classList.toggle("spinning", syncing);
  if (syncing) refreshButton.setAttribute("aria-busy", "true");
  else refreshButton.removeAttribute("aria-busy");
  if (phoneRefreshContent) {
    const failed = !syncing && Boolean(visibleSyncError());
    const markup = syncing ? '<span class="sync-spinner" aria-hidden="true"></span>'
      : current?.syncedAt ? escape(relativeTime(current.syncedAt)) : "Never";
    if (phoneRefreshContent.innerHTML !== markup) phoneRefreshContent.innerHTML = markup;
    refreshButton.hidden = failed;
    $("status").hidden = !failed;
    refreshButton.title = $("status").title || "Refresh";
  }
}

function renderStatus() {
  const syncing = isSyncing();
  const error = visibleSyncError();
  const time = current.syncedAt ? escape(relativeTime(current.syncedAt)) : "Never";
  const markup = desktop ? `${syncing ? "" : icon("history")}<span>${syncing ? "Updating…" : time}</span>`
    : !syncing && error ? `<button type="button" class="sync-error" aria-label="Sync failed" data-action="showSyncError">${icon("warning")}</button>`
      : "";
  setHTML("status", markup);
  $("status").title = error || (current.syncedAt ? new Date(current.syncedAt * 1000).toLocaleString() : "No sync has completed yet");
  renderRefreshButton();
}

function announcePhoneMove(text, previous) {
  const notice = { text, previous: previous?.id, expired: false };
  phoneMoveToast = notice;
  setTimeout(() => {
    if (phoneMoveToast !== notice) return;
    notice.expired = true;
    renderToast();
  }, 2500);
}

function renderToast() {
  let toast = current.toast;
  if (phoneMoveToast) {
    if (toast && toast.id !== phoneMoveToast.previous) phoneMoveToast = undefined;
    else toast = phoneMoveToast.expired ? undefined : phoneMoveToast;
  }
  if (!toast) {
    $("toast").hidden = true;
    return;
  }
  const { text, action } = toast;
  const glyph = /cancel/i.test(text) ? icon("back", "", "arrow.uturn.backward") : /fail|couldn|can.t|error/i.test(text) ? icon("conflict", "", "exclamationmark.triangle.fill") : action?.match(/undo/i) ? icon("clock", "", "clock") : icon("check", "", "checkmark.circle.fill");
  setHTML("toast", `<span class="toast-text">${glyph}<span>${escape(text)}</span></span>${action ? `<button data-action="toastAction" class="primary">${escape(action)}</button>` : ""}`);
  $("toast").hidden = false;
}

function renderSurface(openTicket) {
  const id = current?.selected;
  const row = current?.selectedRow ?? findRow(id);
  detailView.setDiffPreferences(current?.diffPreferences);
  detailView.setViewerLogins((current.accountRows ?? []).map(account => account.login).filter(Boolean));
  const route = pendingPhoneRoute?.id === id ? pendingPhoneRoute : undefined;
  if (route) pendingPhoneRoute = undefined;
  const opened = detailView.open(id, row, openTicket ? { ticket: true } : route);
  detailView.applyChecks(current?.selectedChecks, row);
  opened.then(() => {
    if (current?.selected) return;
    const empty = detail.querySelector(".empty-detail");
    if (!empty) return;
    const noAccount = !current?.accounts;
    const title = noAccount ? "No account yet" : "No pull request selected";
    if (empty.querySelector(".empty-icon") && empty.querySelector("h2")?.textContent === title) return;
    const hint = noAccount ? "Add a GitHub account to start pulling in pull requests." :
      "Pick one in the middle column, or refresh to fetch the latest.";
    empty.innerHTML = `<span class="empty-icon">${icon(noAccount ? "personPlus" : "sidebar", "", noAccount ? "person.crop.circle.badge.plus" : "sidebar.right")}</span><h2>${title}</h2><p>${hint}</p>`;
  }).catch(report);
}

function readLocalMarks() {
  try { return JSON.parse(localStorage.getItem(marksKey) || "{}") ?? {}; }
  catch { return {}; }
}

async function selectAdjacentPR(id, step) {
  if (selectInFlight || current?.selected !== id) return;
  const visible = visibleRows();
  const index = visible.findIndex(row => row.id === id);
  const neighbor = index < 0 ? undefined : visible[index + step];
  if (neighbor) await selectPR(neighbor.id, true, { id: neighbor.id, overview: true });
}

async function advanceAfterApproval(id) {
  if (current?.selected !== id) return;
  approvedSelection = id;
  const ids = visibleRows().map(row => row.id);
  const index = ids.indexOf(id);
  const next = index >= 0 ? ids[index + 1] : undefined;
  await selectPR(next, true);
}

async function returnToApproval(id) {
  if (approvedSelection === id) approvedSelection = undefined;
  if (current?.selected !== id) await selectPR(id, true);
}

async function runRowAction(action, row) {
  switch (action) {
    case "browser": return engine("openBrowser", { id: row.id });
    case "copyLink": return engine("copyText", {text:row.url});
    case "copyBranch": return engine("copyText", {text:row.headRef});
    case "copyLinearLink": return engine("copyText", {text:row.ticketUrl});
    case "markRead":
      readMarks.set(row.id, Math.floor(Date.now() / 1000));
      try { localStorage.setItem(marksKey, JSON.stringify(Object.fromEntries(readMarks))); } catch { /* The mark remains available in this window. */ }
      renderRows();
      return;
    case "approve": {
      const result = await engine("write", { id: row.id, kind: "review", event: "APPROVE", head: row.updatedSha });
      if (result?.approval && current?.selected === row.id) {
        await advanceAfterApproval(row.id);
        void engine("awaitApproval", { approval: result.approval }).then(outcome => {
          if (outcome === "cancelled") return returnToApproval(row.id);
        }).catch(report);
      }
      break;
    }
    case "muteRepo":
    case "muteAuthor":
      await engine(action, { id: row.id });
      break;
    default: return;
  }
  await refreshView();
}

function updateTray() {
  const hasSelection = Boolean(current.selected);
  const tray = current.tray;
  const stamp = JSON.stringify({ tray, hasSelection });
  if (stamp === lastTray) return;
  lastTray = stamp;
  invoke("desktop_update", { tray, hasSelection }).catch((error) => {
    if (lastTray === stamp) lastTray = undefined;
    report(error);
  });
}

async function selectPR(id, reveal = false, route) {
  if (!desktop) phonePush = undefined;
  selectInFlight = true;
  pendingPhoneRoute = route;
  try {
    const accepted = await engine("select", { id, bucket, openSerial: current?.openSerial });
    if (!accepted && pendingPhoneRoute === route) pendingPhoneRoute = undefined;
    await refreshView();
    if (reveal && id) rows.querySelector(`[data-pr="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
  } catch (error) {
    if (pendingPhoneRoute === route) pendingPhoneRoute = undefined;
    throw error;
  } finally {
    selectInFlight = false;
  }
}

async function changeLayout(layout) {
  if (!["unified", "split"].includes(layout) || current?.diffLayout === layout) return;
  await engine("saveSettings", { preferences: { diffLayout: layout } });
  await refreshView();
}

async function selectBucket(id) {
  if (!current || !desktop && selectInFlight) return;
  if (bucket === id && (desktop || !current.selected)) {
    if (focusMode) await dispatch("focusMode");
    return;
  }
  let resumed;
  if (!desktop && bucket !== id) {
    resumed = phoneRoutes.get(id);
    phoneRoutes.delete(id);
  }
  changeInboxBucket(id);
  window.document.body.classList.remove("focus-mode");
  focusMode = false;
  await selectPR(resumed?.id, false, resumed);
}

function changeInboxBucket(id) {
  const previous = bucket;
  if (previous === id) return;
  bucket = id;
  if (!desktop) {
    const route = detailView.phoneRoute();
    if (route) phoneRoutes.set(previous, {
      ...route, moveAnnounced: phonePush?.id === route.id && phonePush?.tab === previous && phonePush.announced,
    });
    else phoneRoutes.delete(previous);
  }
  rowActions.close();
  focusMode = false;
  document.body.classList.remove("focus-mode");
  inboxScroll.set(previous, rows.scrollTop);
  restoreScroll = id;
}

function applyScrollRestoration() {
  if (!restoreScroll) return;
  rows.scrollTop = listScroll = inboxScroll.get(restoreScroll) ?? 0;
  restoreScroll = undefined;
}

async function dispatch(action) {
  if (action.startsWith("bucket:")) return selectBucket(action.slice(7));
  if (action.startsWith("open:")) {
    const id = action.slice(5);
    await engine("deepLink", { url: `mergeright://pr/${encodeURIComponent(id)}` });
    await refreshView();
    if (!desktop) rows.querySelector(`[data-pr="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
    return;
  }
  switch (action) {
    case "settings": return settingsView.open();
    case "onboarding": return settingsView.open(!desktop);
    case "acknowledgements": return settingsView.open(false, "acknowledgements");
    case "keyboardShortcuts": {
      const dialog = $("keyboard-shortcuts-dialog");
      if (dialog.open) return;
      const content = $("keyboard-shortcuts-list");
      if (!content.hasChildNodes()) content.innerHTML = markdown(await engine("keyboardShortcuts"));
      if (!dialog.open) dialog.showModal();
      return;
    }
    case "approve":
    case "requestChanges":
    case "merge":
    case "muteRepo":
    case "stack":
      return detailView.shortcut(action);
    case "openBrowser":
      if (current?.selected) return engine("openBrowser", { id: current.selected });
      return;
    case "diffLayout":
      if (!desktop) return;
      return changeLayout(current?.diffLayout === "split" ? "unified" : "split");
    case "whatsNew": return settingsView.open(false, "whatsNew");
    case "search":
      if (detailView.search?.()) return;
      if (focusMode) await dispatch("focusMode");
      search.focus();
      search.select();
      return;
    case "nextComment":
    case "previousChange":
    case "nextChange":
    case "foldFile":
    case "bookmarkFile":
    case "previousFile":
    case "nextFile": return detailView.shortcut(action);
    case "findNext": return detailView.stepDiffFind(1);
    case "findPrevious": return detailView.stepDiffFind(-1);
    case "focusMode":
      if (!current?.selected && !focusMode) return;
      focusMode = !focusMode;
      document.body.classList.toggle("focus-mode", focusMode);
      document.body.classList.remove("shelf-open");
      render();
      await detailView.shortcut("focusMode");
      return;
    case "next":
    case "previous": {
      const visible = visibleRows();
      const index = visible.findIndex((row) => row.id === current?.selected);
      const next = index < 0 ? 0 : Math.max(0, Math.min(visible.length - 1, index + (action === "next" ? 1 : -1)));
      if (visible[next]) await selectPR(visible[next].id, true);
      return;
    }
    case "clearFilters":
      ownerScope = "all";
      // The scope and text share one snapshot so the lists update together.
    case "clearSearch":
      clearTimeout(searchTimer);
      search.value = "";
      inboxSearch.closeSuggestions();
      if (searchClear) searchClear.hidden = true;
      await refreshView();
      return;
    case "savedFilters":
      if (current) savedFilters.open();
      return;
    case "showSyncError": {
      const error = visibleSyncError();
      if (!error) return;
      $("sync-error-message").textContent = error;
      $("sync-error-dialog").showModal();
      return;
    }
    case "dismissSyncError":
      dismissedSyncError = { message: current.syncError, epoch: current.syncEpoch };
      reportedError = undefined;
      renderBanners();
      renderStatus();
      return;
    case "refresh": {
      reportedError = dismissedSyncError = undefined;
      manualRefreshes++;
      if (current) renderStatus();
      else renderRefreshButton();
      try {
        await engine("refresh");
        await refreshView();
      } catch (error) {
        await refreshView();
        if (!current?.offline && current?.syncError !== String(error)) throw error;
      } finally {
        manualRefreshes--;
        if (current) renderStatus();
        else renderRefreshButton();
      }
      return;
    }
    case "toastAction":
      await engine(action, { toast: current?.toast?.id });
      await refreshView();
      return;
    default:
      await engine(action);
      await refreshView();
  }
}

function toggleFilter(id) {
  pendingFilter = pendingFilter.then(async () => {
    let query, next;
    do {
      query = search.value;
      next = await engine("toggleFilter", { id, query });
    } while (query !== search.value);
    search.value = next;
    inboxSearch.closeSuggestions();
    refreshView();
  }).catch(report);
}

document.addEventListener("click", (event) => {
  if (scopeControl.open) {
    if (event.target === scopeControl && !desktop) closeScopeMenu(true);
    else if (!scopeControl.contains(event.target)) closeScopeMenu();
  }
  const link = event.target.closest("a[data-external]");
  if (link) {
    event.preventDefault();
    engine("openURL", { url: link.href }).catch(report);
    return;
  }
  const button = event.target.closest("button");
  if (!button) return;
  const { bucket: target, filter, action, pr, layout, scope } = button.dataset;
  if (scope) {
    ownerScope = scope;
    closeScopeMenu(true);
    rows.scrollTop = 0;
    refreshView();
  } else if (pr) selectPR(pr).catch(report);
  else if (layout) changeLayout(layout).catch(report);
  else if (target) selectBucket(target).catch(report);
  else if (filter) toggleFilter(filter);
  else if (action === "searchSyntax") inboxSearch.open(false);
  else if (action) dispatch(action).catch(report);
});

document.addEventListener("error", (event) => {
  if (event.target instanceof HTMLImageElement && event.target.closest(".inbox-avatar, .review-avatar")) event.target.hidden = true;
}, true);

// Every re-render replaces the avatar <img> elements. Holding one loaded image per URL keeps
// WebKit's decoded copy in memory, so the new element (decoding="sync") paints in the same
// frame instead of flashing the monogram. Unbounded: one small image per person seen.
const heldAvatars = new Map();
document.addEventListener("load", (event) => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || heldAvatars.has(image.src) || !image.closest(".inbox-avatar, .review-avatar")) return;
  const held = new Image();
  held.src = image.src;
  heldAvatars.set(image.src, held);
}, true);

search.addEventListener("input", () => {
  if (searchClear) searchClear.hidden = !search.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refreshView, 100);
});

document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]:not([hidden])")) return;
  if (event.key === "Escape") {
    if (event.target.closest?.(".pilot-row-menu")) return;
    if (detailView.closeDiffFind()) event.preventDefault();
    return;
  }
  if (mac || (!event.metaKey && !event.ctrlKey) || event.altKey) return;
  const key = event.key.toLowerCase();
  if (desktop && event.ctrlKey && !event.shiftKey) {
    const buckets = ["needsMyReview", "mine", "watching", "following", "drafts"];
    const action = /^[1-5]$/.test(key) ? `bucket:${buckets[Number(key) - 1]}` :
      { r: "refresh", f: "search", enter: "openBrowser", ",": "settings" }[key];
    if (action) {
      event.preventDefault();
      dispatch(action).catch(report);
      return;
    }
  }
  if ((key === "f" && detailView.search()) || (key === "g" && detailView.stepDiffFind(event.shiftKey ? -1 : 1))) {
    event.preventDefault();
  }
});
scopeControl.addEventListener("toggle", () => {
  if (!scopeControl.open) scopeHide.open = false;
});
scopeControl.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !scopeControl.open) return;
  event.preventDefault();
  event.stopPropagation();
  if (scopeHide.open && scopeHide.contains(event.target)) {
    scopeHide.open = false;
    scopeHide.firstElementChild.focus({ preventScroll: true });
  } else {
    closeScopeMenu(true);
  }
});

if (!mac) {
  listen("native://deep-link", () => refreshView().catch(report)).catch(report);
}
if (desktop) {
  function scheduleShelf(open) {
    clearTimeout(shelfTimer);
    if (!current?.compactSidebar || current.sidebarShelf === false || focusMode) return;
    shelfTimer = setTimeout(() => document.body.classList.toggle("shelf-open", open), current.shelfDelayMs ?? 150);
  }
  sidebar.addEventListener("pointerenter", (event) => { if (event.pointerType === "mouse") scheduleShelf(true); });
  sidebar.addEventListener("pointerleave", () => scheduleShelf(false));
  document.addEventListener("keydown", (event) => {
    if (event.target !== document.body && !rows.contains(event.target)) return;
    if (event.altKey || event.metaKey || event.ctrlKey || !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    const visible = visibleRows();
    if (!visible.length) return;
    const selected = visible.findIndex((row) => row.id === current?.selected);
    const index = event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 : selected < 0 ? 0 :
      Math.max(0, Math.min(visible.length - 1, selected + (event.key === "ArrowDown" ? 1 : -1)));
    event.preventDefault();
    const id = visible[index].id;
    rows.querySelector(`[data-pr="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    selectPR(id, true).catch(report);
  });
  if (mac) {
    listen("desktop://command", ({ payload }) => dispatch(payload).catch(report)).catch(report);
    const openLinks = async () => {
      for (const url of await invoke("desktop_take_links")) await engine("deepLink", { url });
      await refreshView();
    };
    listen("desktop://deep-link", () => openLinks().catch(report)).then(openLinks).catch(report);
  }
} else {
  listen("ios://accounts-changed", () => refreshView().catch(report)).catch(report);
  let pullStart;
  rows.addEventListener("touchstart", (event) => {
    pullStart = rows.scrollTop <= 0 && event.touches.length === 1 ? event.touches[0] : undefined;
  }, { passive: true });
  rows.addEventListener("touchend", (event) => {
    const end = event.changedTouches[0];
    if (pullStart && end && end.clientY - pullStart.clientY > 75 && Math.abs(end.clientX - pullStart.clientX) < 60 &&
        !isSyncing() && !current?.storageError) {
      dispatch("refresh").catch(report);
    }
    pullStart = undefined;
  }, { passive: true });
  rows.addEventListener("touchcancel", () => { pullStart = undefined; }, { passive: true });
}

await refreshView();
const refreshVisibleView = () => {
  if (document.hidden) return;
  detailView.refreshCheckDurations();
  refreshView();
};
setInterval(refreshVisibleView, 1300);
document.addEventListener("visibilitychange", refreshVisibleView);
