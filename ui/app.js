import { nextTick, reactive } from "vue";
import { markdown } from "./markup.js";
import { createDetail } from "./detail.js";
import { detailStore } from "./detail-store.js";
import { createSettings } from "./settings.js";
import { createInboxActions } from "./inbox-actions.js";
import { installPaneResizing } from "./pane-separators.js";
import { pushedPRChange } from "./phone-push.js";
import { installMacTitlebar } from "./mac-titlebar.js";
import { mountSavedFilters } from "./screens/saved-filters-entry.js";
import { createInboxSearch } from "./inbox-search.js";
import { loadControls } from "./controls.js";
import { bindPullRefresh, bindTabBarMinimize, installAndroidBack, installStatusBarTap, markTouchInput } from "glass-controls";
import { store, visibleSyncError } from "./store.js";
import { ageStep } from "./inbox-format.js";
import { tabs } from "./components/phone-tabs.js";
import { desktop, mac } from "./platform.js";
import { android, helpLinks } from "./settings-model.js";

document.body.classList.toggle("mobile", !desktop);
if (!desktop) markTouchInput();
document.body.classList.toggle("desktop", desktop);
// Desktop selects open the glass popover where the engine has base-select (glass-controls select.css).
document.body.classList.toggle("glass-selects", desktop);
document.body.classList.toggle("mac", mac);
document.body.classList.toggle("window-active", document.hasFocus());
window.addEventListener("focus", () => document.body.classList.add("window-active"));
window.addEventListener("blur", () => document.body.classList.remove("window-active"));
// iOS sends `statusbartap` when the status bar is tapped (Platform.swift).
installStatusBarTap();
// MainActivity asks window.mergerightAndroidBack() before Back reaches the WebView history: it closes
// an open menu, then cancels the top modal sheet through the sheet's own cancel handling.
if (android) installAndroidBack("mergerightAndroidBack");

const { invoke } = window.__TAURI__.core;
if (mac) {
  installMacTitlebar(document.querySelector(".app-toolbar"), invoke);
  invoke("desktop_native_glass").then(on => document.documentElement.toggleAttribute("data-native-glass", on), () => {});
}
const { listen } = window.__TAURI__.event;
const engine = (action, payload = {}) => invoke("mergeright", { action, payload });
const $ = (id) => document.getElementById(id);
const search = $("search");
const detail = $("detail");
const rows = $("rows");
const sidebar = document.querySelector(".sidebar-content");
const syncPaneBounds = desktop ? installPaneResizing(document.body) : () => {};
if (!desktop) bindTabBarMinimize(rows, $("bottom-tabs"));

let lastTray;
let currentDeepLink = 0;
let previousAccountCount;
let searchTimer;
let pendingFilter = Promise.resolve();
let queued = false;
let reading = false;
let manualRefreshes = 0;
let selectInFlight = false;
let shelfTimer;
let reportedAt; // syncedAt when store.reportedError was set
let shownAges; // the age labels store.clock last drew
const phoneRoutes = new Map();
let pendingPhoneRoute;
let phonePush;
let approvedSelection;
const marksKey = "mergeright.inbox.read";
store.readMarks = readLocalMarks();
const detailView = createDetail({
  element: detail,
  state: detailStore,
  flush: nextTick,
  engine,
  onSelect: (id) => dispatch(`open:${id}`),
  onSwipePR: selectAdjacentPR,
  rowFor: (id) => findRow(id),
  getDesktopMenu: () => rowMenuReady,
  onClose: async () => {
    store.focusMode = false;
    document.body.classList.remove("focus-mode");
    await selectPR(undefined);
  },
  onUpdate: refreshView,
  onApprovalHeld: advanceAfterApproval,
  onApprovalUndone: returnToApproval,
});
const settingsView = createSettings({
  dialog: $("settings-dialog"), engine, desktop, mac, reactive, onUpdate: refreshView,
  onTabVisibilityChange: syncSettingsTab,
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
  getQuery: () => store.query,
  onToggle: toggleFilter,
  openSearchSyntax: () => inboxSearch.open(true),
});
const inboxSearch = createInboxSearch({
  search, editor: savedFilters.queryInput, dialog: $("search-syntax-dialog"),
  lists: [$("search-suggestions"), savedFilters.suggestions],
  getValues: () => store.snapshot?.searchValues ?? {},
});
let desktopRowMenu;
let mountPhoneRowMenu;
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
const rowActions = store.rowActions = createInboxActions({
  rows, mobile: !desktop, findRow,
  getDesktopMenu: () => desktopRowMenu,
  getPhoneMenu: () => mountPhoneRowMenu,
  hasQueuedDraft: (id) => detailView.hasQueuedDraft?.(id) ?? true,
  run: (action, row) => runRowAction(action, row).catch(report),
});
const rowMenuReady = loadRowMenu();

function report(error) {
  store.reportedError = String(error);
  reportedAt = store.snapshot?.syncedAt;
  store.dismissedSyncError = undefined;
  if (store.snapshot) renderStatus();
  else store.loadError = store.reportedError;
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
      const query = store.query;
      const requestedScope = store.ownerScope;
      const snapshot = await engine("snapshot", { query, scope: requestedScope, phone: !desktop, seen: store.snapshot?.stamp });
      if (query !== store.query || requestedScope !== store.ownerScope) {
        queued = true;
        continue;
      }
      // Null: the inbox is as the last read left it, so only the detail gets a turn, for a
      // reload it put off while a form had the focus.
      if (!snapshot) {
        renderSurface();
        continue;
      }
      const linked = snapshot.openPR && snapshot.openSerial !== currentDeepLink;
      if (!linked && await reconcileInboxSelection(snapshot)) {
        queued = true;
        continue;
      }
      if (linked || approvedSelection !== snapshot.selected) approvedSelection = undefined;
      store.snapshot = snapshot;
      // A sync that finished after the report, with no error, clears the old message.
      if (store.reportedError && !snapshot.syncError && snapshot.syncedAt !== reportedAt) store.reportedError = undefined;
      if (linked) {
        pendingPhoneRoute = undefined;
        currentDeepLink = snapshot.openSerial;
        const linkedBucket = desktop ? snapshot.selectedBucket : snapshot.selectedRow?.phoneTab;
        if (linkedBucket && linkedBucket !== store.bucket) changeInboxBucket(linkedBucket);
        if (snapshot.openPRScopeMismatch) store.ownerScope = "all";
        await engine("ackLink", { serial: snapshot.openSerial });
        queued = true;
      } else if (snapshot.selected && snapshot.selectedBucket && desktop && !selectInFlight && !approvedSelection) {
        if (store.bucket !== snapshot.selectedBucket) changeInboxBucket(snapshot.selectedBucket);
      }
      if (!desktop) {
        const tab = store.bucket;
        if (linked || phonePush?.id !== snapshot.selected || phonePush?.tab !== tab) {
          const resumedNotice = !linked && pendingPhoneRoute?.id === snapshot.selected && pendingPhoneRoute?.moveAnnounced;
          phonePush = snapshot.selected ? { id: snapshot.selected, tab, announced: Boolean(resumedNotice) } : undefined;
        }
      }
      render(linked && snapshot.openTicket);
      await nextTick();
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
  if (!id || !store.snapshot) return undefined;
  return Object.values(store.snapshot.sections).flatMap((groups) => groups.flatMap((group) => group.rows))
    .find((item) => item.id === id);
}

function visibleSections(snapshot = store.snapshot) {
  return snapshot?.sections[store.bucket] ?? [];
}

async function reconcileInboxSelection(snapshot) {
  if (selectInFlight || !desktop && phonePush?.tab !== store.bucket) return false;
  const id = desktop ? store.snapshot?.selected : phonePush?.id;
  if (!id || snapshot.selected && snapshot.selected !== id) return false;
  // A held approval drops the row while Undo shows; move forward like any other own write.
  const held = snapshot.heldApprovals?.includes(id);
  const recentWrite = held || snapshot.recentWrites?.includes(id);
  if (desktop && !recentWrite) return false;
  const drawn = value => visibleSections(value).flatMap(section => section.rows.map(row => row.id));
  const before = drawn(store.snapshot);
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
    await engine("select", { id: change.next, bucket: store.bucket, openSerial: snapshot.openSerial });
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

function syncSettingsTab() {
  store.settingsTabVisible = settingsView.tabIsVisible();
}

function render(openTicket = false) {
  inboxSearch.refresh();
  const compact = desktop && store.snapshot.compactSidebar;
  document.body.classList.toggle("compact", compact);
  if (store.focusMode && !store.snapshot.selected) {
    store.focusMode = false;
    document.body.classList.remove("focus-mode");
  }
  if (!compact || store.snapshot.sidebarShelf === false || store.focusMode) {
    clearTimeout(shelfTimer);
    document.body.classList.remove("shelf-open");
  }
  syncPaneBounds();
  savedFilters.setFilters(store.snapshot.filters);
  syncSettingsTab();
  renderStatus();
  renderSurface(openTicket);
  if (mac && !store.snapshot.storageError) updateTray();
}

function isSyncing() {
  return Boolean(store.snapshot?.syncing) || manualRefreshes > 0;
}

// The toolbar reads this to draw the status and the Refresh button.
function renderStatus() {
  store.sync = { syncing: isSyncing(), error: visibleSyncError() };
}

function announcePhoneMove(text, previous) {
  const notice = { text, previous: previous?.id, expired: false };
  store.phoneMoveToast = notice;
  setTimeout(() => {
    if (store.phoneMoveToast === notice) store.phoneMoveToast = { ...notice, expired: true };
  }, 2500);
}

function renderSurface(openTicket) {
  const id = store.snapshot?.selected;
  const row = store.snapshot?.selectedRow ?? findRow(id);
  detailView.setDiffPreferences(store.snapshot?.diffPreferences);
  detailView.setViewerLogins((store.snapshot.accountRows ?? []).map(account => account.login).filter(Boolean));
  const route = pendingPhoneRoute?.id === id ? pendingPhoneRoute : undefined;
  if (route) pendingPhoneRoute = undefined;
  const opened = detailView.open(id, row, openTicket ? { ticket: true } : route);
  detailView.applyChecks(store.snapshot?.selectedChecks, row);
  opened.then(() => {
    const noAccount = !store.snapshot?.accounts;
    if (store.snapshot?.selected || detailStore.empty?.ready && detailStore.empty.noAccount === noAccount) return;
    detailStore.empty = { noAccount, ready: true };
  }).catch(report);
}

function readLocalMarks() {
  try { return JSON.parse(localStorage.getItem(marksKey) || "{}") ?? {}; }
  catch { return {}; }
}

async function selectAdjacentPR(id, step) {
  if (selectInFlight || store.snapshot?.selected !== id) return;
  const visible = visibleRows();
  const index = visible.findIndex(row => row.id === id);
  const neighbor = index < 0 ? undefined : visible[index + step];
  if (neighbor) await selectPR(neighbor.id, true, { id: neighbor.id, overview: true });
}

async function advanceAfterApproval(id) {
  if (store.snapshot?.selected !== id) return;
  approvedSelection = id;
  const ids = visibleRows().map(row => row.id);
  const index = ids.indexOf(id);
  const next = index >= 0 ? ids[index + 1] : undefined;
  await selectPR(next, true);
}

async function returnToApproval(id) {
  if (approvedSelection === id) approvedSelection = undefined;
  if (store.snapshot?.selected !== id) await selectPR(id, true);
}

async function runRowAction(action, row) {
  switch (action) {
    case "browser": return engine("openBrowser", { id: row.id });
    case "copyLink": return engine("copyText", {text:row.url});
    case "copyBranch": return engine("copyText", {text:row.headRef});
    case "copyLinearLink": return engine("copyText", {text:row.ticketUrl});
    case "markRead":
      store.readMarks = { ...store.readMarks, [row.id]: Math.floor(Date.now() / 1000) };
      try { localStorage.setItem(marksKey, JSON.stringify(store.readMarks)); } catch { /* The mark remains available in this window. */ }
      return;
    case "approve": {
      const result = await engine("write", { id: row.id, kind: "review", event: "APPROVE", head: row.updatedSha });
      if (result?.approval && store.snapshot?.selected === row.id) {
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
  const hasSelection = Boolean(store.snapshot.selected);
  const tray = store.snapshot.tray;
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
    const accepted = await engine("select", { id, bucket: store.bucket, openSerial: store.snapshot?.openSerial });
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
  if (!["unified", "split"].includes(layout) || store.snapshot?.diffLayout === layout) return;
  await engine("saveSettings", { preferences: { diffLayout: layout } });
  await refreshView();
}

async function selectBucket(id) {
  if (!store.snapshot || !desktop && selectInFlight) return;
  if (store.bucket === id && (desktop || !store.snapshot.selected)) {
    if (store.focusMode) await dispatch("focusMode");
    return;
  }
  let resumed;
  if (!desktop && store.bucket !== id) {
    resumed = phoneRoutes.get(id);
    phoneRoutes.delete(id);
  }
  changeInboxBucket(id);
  window.document.body.classList.remove("focus-mode");
  store.focusMode = false;
  await selectPR(resumed?.id, false, resumed);
}

function changeInboxBucket(id) {
  const previous = store.bucket;
  if (previous === id) return;
  store.bucket = id;
  if (!desktop) {
    const route = detailView.phoneRoute();
    if (route) phoneRoutes.set(previous, {
      ...route, moveAnnounced: phonePush?.id === route.id && phonePush?.tab === previous && phonePush.announced,
    });
    else phoneRoutes.delete(previous);
  }
  rowActions.close();
  store.focusMode = false;
  document.body.classList.remove("focus-mode");
}

store.dispatch = dispatch;
async function dispatch(action) {
  if (action.startsWith("bucket:")) return selectBucket(action.slice(7));
  if (action.startsWith("scope:")) {
    store.ownerScope = action.slice(6);
    rows.scrollTop = 0;
    return refreshView();
  }
  if (action.startsWith("tab:")) return detailView.shortcut(action);
  if (action.startsWith("open:")) {
    const id = action.slice(5);
    await engine("deepLink", { url: `mergeright://pr/${encodeURIComponent(id)}` });
    await refreshView();
    if (!desktop) rows.querySelector(`[data-pr="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
    return;
  }
  switch (action) {
    case "queryChanged":
      clearTimeout(searchTimer);
      searchTimer = setTimeout(refreshView, 100);
      return;
    case "settings": return settingsView.open();
    case "onboarding": return settingsView.open(!desktop);
    case "acknowledgements": return settingsView.open(false, "acknowledgements");
    case "keyboardShortcuts": {
      if (store.shortcutsOpen) return;
      if (!store.shortcutsHtml) store.shortcutsHtml = markdown(await engine("keyboardShortcuts"));
      store.shortcutsOpen = true;
      return;
    }
    case "approve":
    case "requestChanges":
    case "merge":
    case "muteRepo":
    case "stack":
      return detailView.shortcut(action);
    case "openBrowser":
      if (store.snapshot?.selected) return engine("openBrowser", { id: store.snapshot.selected });
      return;
    case "diffLayout":
      if (!desktop) return;
      return changeLayout(store.snapshot?.diffLayout === "split" ? "unified" : "split");
    case "whatsNew": return settingsView.open(false, "whatsNew");
    case "documentation":
    case "reportProblem":
    case "sourceCode": return engine("openURL", { url: helpLinks[action] });
    // The engine cannot change mode while it runs, so the app starts again.
    // For `--snapshot`: shows the "Why this rank" popover in the detail header.
    case "whyRank": {
      const info = document.querySelector(".desktop-header .rank-info");
      if (info) info.open = !info.open;
      return;
    }
    case "sampleData": return engine("relaunch", { sampleData: true });
    case "leaveSampleData": return engine("relaunch", { sampleData: false });
    case "search":
      if (detailView.search?.()) return;
      if (store.focusMode) await dispatch("focusMode");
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
      if (!store.snapshot?.selected && !store.focusMode) return;
      store.focusMode = !store.focusMode;
      document.body.classList.toggle("focus-mode", store.focusMode);
      document.body.classList.remove("shelf-open");
      render();
      await detailView.shortcut("focusMode");
      return;
    case "next":
    case "previous": {
      const visible = visibleRows();
      const index = visible.findIndex((row) => row.id === store.snapshot?.selected);
      const next = index < 0 ? 0 : Math.max(0, Math.min(visible.length - 1, index + (action === "next" ? 1 : -1)));
      if (visible[next]) await selectPR(visible[next].id, true);
      return;
    }
    case "clearFilters":
      store.ownerScope = "all";
      // The scope and text share one snapshot so the lists update together.
    case "clearSearch":
      clearTimeout(searchTimer);
      store.query = "";
      inboxSearch.closeSuggestions();
      await refreshView();
      return;
    case "savedFilters":
      if (store.snapshot) savedFilters.open();
      return;
    case "showSyncError": {
      const error = visibleSyncError();
      if (!error) return;
      const controls = await loadControls();
      if (typeof controls?.alertAction !== "function") throw new Error("Could not open the sync error.");
      await controls.alertAction({ title: "Sync failed", message: String(error) });
      return;
    }
    case "dismissSyncError":
      store.dismissedSyncError = { message: store.snapshot.syncError, epoch: store.snapshot.syncEpoch };
      store.reportedError = undefined;
      renderStatus();
      return;
    case "refresh": {
      store.reportedError = store.dismissedSyncError = undefined;
      manualRefreshes++;
      renderStatus();
      try {
        await engine("refresh");
        await refreshView();
      } catch (error) {
        await refreshView();
        if (!store.snapshot?.offline && store.snapshot?.syncError !== String(error)) throw error;
      } finally {
        manualRefreshes--;
        renderStatus();
      }
      return;
    }
    case "toastAction":
      await engine(action, { toast: store.snapshot?.toast?.id });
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
      query = store.query;
      next = await engine("toggleFilter", { id, query });
    } while (query !== store.query);
    store.query = next;
    inboxSearch.closeSuggestions();
    refreshView();
  }).catch(report);
}

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-external]");
  if (link) {
    event.preventDefault();
    engine("openURL", { url: link.href }).catch(report);
    return;
  }
  const button = event.target.closest("button");
  if (!button) return;
  const { bucket: target, filter, action, pr, layout } = button.dataset;
  if (pr) selectPR(pr).catch(report);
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
if (!mac) {
  listen("native://deep-link", () => refreshView().catch(report)).catch(report);
}
if (desktop) {
  function scheduleShelf(open) {
    clearTimeout(shelfTimer);
    if (!store.snapshot?.compactSidebar || store.snapshot.sidebarShelf === false || store.focusMode) return;
    shelfTimer = setTimeout(() => document.body.classList.toggle("shelf-open", open), store.snapshot.shelfDelayMs ?? 150);
  }
  sidebar.addEventListener("pointerenter", (event) => { if (event.pointerType === "mouse") scheduleShelf(true); });
  sidebar.addEventListener("pointerleave", () => scheduleShelf(false));
  document.addEventListener("keydown", (event) => {
    if (event.target !== document.body && !rows.contains(event.target)) return;
    if (event.altKey || event.metaKey || event.ctrlKey || !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    const visible = visibleRows();
    if (!visible.length) return;
    const selected = visible.findIndex((row) => row.id === store.snapshot?.selected);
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
  bindPullRefresh(rows, {
    threshold: 75,
    isRefreshing: () => isSyncing() || Boolean(store.snapshot?.storageError),
    refresh: () => dispatch("refresh").catch(report),
  });
}

await refreshView();
const refreshVisibleView = () => {
  if (document.hidden) return;
  // Ages redraw from the clock, and only when one of them would read differently.
  const now = Math.floor(Date.now() / 1000);
  const times = [store.snapshot?.syncedAt, ...Object.values(store.snapshot?.sections ?? {}).flatMap(groups =>
    groups.flatMap(group => group.rows.map(row => row.lastActivityAt ?? row.updated)))];
  const ages = times.filter(Number.isFinite).map(time => ageStep(time, now).join(" ")).join();
  if (ages !== shownAges) {
    shownAges = ages;
    store.clock = now;
  }
  detailView.refreshCheckDurations();
  refreshView();
};
setInterval(refreshVisibleView, 1300);
document.addEventListener("visibilitychange", refreshVisibleView);
