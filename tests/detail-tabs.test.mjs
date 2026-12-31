import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createDetail } from "../ui/detail.js";
import { authorMonogram, commentAuthor, commitRow, conversationView, inlineCommentTime } from "../ui/detail-model-conversation.js";

test("commit authors use account identity and incomplete groups omit the count", () => {
  const commits = ["ada", "ADA", "other"].map(login => ({ author: { name: "Same name", user: { login } } }));
  assert.equal(commitRow(commits, false).authorCount, 2);
  assert.equal(commitRow(commits, true).authorCount, 2);
  assert.equal(commitRow([...commits, {}], false).authorCount, undefined);
});
import { composerHeading } from "../ui/diff-comment.js";
import { checksView, rankBadge, rankLines, relativeAge, source, tabEntries, ticketSnapshot } from "../ui/detail-model.js";
import { emptyFileList, fileListView, fileStepperView, filesNotice, isTestFile, reviewingChanges, scopeBanner, scopedFiles } from "../ui/detail-model-files.js";
import { changeWalkView, diffTools, outdatedSummary, outdatedThreads } from "../ui/detail-model-diff.js";
import { composerView } from "../ui/detail-model-drafts.js";
import { actionBarView, mergeConfirmationView, securityBannerView } from "../ui/detail-model-merge.js";
import { failuresView, loadStatusView, navigationView, overviewView, reviewersView, stackView } from "../ui/detail-model-phone.js";
import { reviewerRoster, reviewerStatuses } from "../ui/reviewer-picker.js";
import { paneLayout } from "../ui/detail-model-layout.js";

// DetailPane.vue draws every section from the shared detail state (ui/components), and Node cannot load
// Vue. paneLayout() says which sections the pane draws, in order; the sections' own views come from the
// models, read through the state.
function sectionsOf(state) {
  const layout = paneLayout(state);
  if (!layout.selected) return [];
  return [
    layout.mobile && "phoneNavigation",
    layout.chrome && ["header", "banners", "actionBar"], layout.inlineComposer && "reviewComposer", layout.chrome && "tabs",
    layout.phoneDiff && ["diffFind", "outdated", "diffMenu"],
    layout.overview && ["header", "banners", "phoneOverview"], layout.panel,
    layout.status && "loadStatus", layout.footerActions && "actionBar", layout.stepper && "fileStepper",
    layout.commentForm && "commentForm", layout.sheet === "merge" ? "mergeConfirmation" : layout.sheet && "reviewComposer",
    layout.outdatedSheet && "outdatedSheet",
  ].flat().filter(Boolean);
}
const shows = (open, name) => open.sections().includes(name);
// The header, tab strip, checks list, conversation and phone sections are Vue sections (ui/components), which Node cannot
// load. These read what they render from the shared detail state through ui/detail-model.js.
const selectedTab = open => tabEntries(open.state).find(tab => tab.selected)?.id;
// The Files list, its banner and notices are Vue sections too; these read the same model.
const listed = open => fileListView(open.state).listed.map(file => file.path);
const filesNoticeFor = ({ state }) => {
  const files = scopedFiles(state);
  return filesNotice(state, files.length, files.some(file => file.path === state.path));
};
// The diff's search bar, change walk, options and outdated bar and sheet are Vue sections too. So are the notes
// under its rows (threads, queued comments, the composer): open.slots(kind) reads what the diff would mount.
const fileCount = open => changeWalkView(open.state).count;

test("test file detection matches conventional paths and leaves production names alone", () => {
  for (const path of [
    "tests/helpers/input.json", "src/__tests__/queue.ts", "web/contracts/detail-files.spec.js",
    "src/queue.test.ts", "queue_test.go", "test_queue.py", "queue_test.dart", "QueueTests.swift",
    "app/src/androidTest/kotlin/Queue.kt", "AppUITests/Helper.swift", "tests/conftest.py",
  ]) assert.equal(isTestFile(path), true, path);
  for (const path of [
    "src/contest.go", "src/testament.py", "src/QueueTester.java", "docs/testimonials.md",
    "src/specification.js", "src/latest.ts",
  ]) assert.equal(isTestFile(path), false, path);
});
const outdatedSheet = open => open.state.outdatedSheetPath
  ? outdatedThreads(open.state, open.state.outdatedSheetPath) : [];
const noteThreads = open => open.slots("notes").flatMap(slot => slot.props.existing.map(entry => entry.thread.id));
const toolFor = (open, path, action) => diffTools(open.state, scopedFiles(open.state).find(file => file.path === path)).find(tool => tool.action === action);
const conversation = open => conversationView(open.state);
const overview = open => overviewView(open.state, source(open.state));
const verdictRows = open => { const { verdict } = overview(open); return [...verdict.loud, ...verdict.quiet]; };
const navigation = open => navigationView(open.state, source(open.state));
const stackCards = open => stackView(open.state).cards?.map(card => card.item.id);
// The action bar, merge sheet and security banner are Vue sections too: tests read the buttons
// the action bar draws (a ReviewButton spec each) and the sheet and banner views from the model.
const bar = open => actionBarView(open.state);
function buttons(open) {
  const view = bar(open);
  if (!view) return [];
  if (view.finished) return [view.merge];
  const row = view.mobile ? [view.main, view.secondaryApprove, view.requestChanges]
    : [view.approve, view.main, view.merge, view.stackLink, ...view.choices?.items ?? []];
  return [...row, view.updateBranch, view.queueAction, ...view.menu.flatMap(item => item.methods?.items ?? [item])]
    .filter(item => item && item !== "hr");
}
const find = (open, action, value) => buttons(open).find(item => item.action === action && (value === undefined || item.value === value));
const prominentMerge = open => buttons(open).some(item => item.kind?.includes("merge-prominent"));
const checkRows = open => checksView(open.state).groups.flatMap(([, rows]) => rows);

function detailScreen(platform, firstDetailTab, focused = false, engineOverride, onSelect, gestures) {
  const classes = new Set([platform]);
  if (focused) classes.add("focus-mode");
  const classList = {
    contains: (name) => classes.has(name),
    add: (name) => classes.add(name),
    toggle: (name, active) => active ? classes.add(name) : classes.delete(name),
    remove: (name) => classes.delete(name),
  };
  globalThis.document = { body: { classList } };
  const handlers = new Map();
  let linkedId = "linked";
  const element = {
    innerHTML: "", classList, style: { setProperty() {}, removeProperty() {} },
    clientWidth: 390, getBoundingClientRect: () => ({ left: 0 }),
    querySelector: () => null, querySelectorAll: () => [], addEventListener: (type, handler) => handlers.set(type, handler),
  };
  const view = createDetail({
    element,
    onSelect,
    ...gestures,
    onUpdate: async () => {},
    engine: engineOverride ?? (async (action, { id }) => action === "cachedDetail" ? null : ({
      pr: { id, author: "reviewer", title: "Review" },
      body: "A pull request description",
      preferences: { firstDetailTab },
      linear: id === linkedId ? { title: "A linked issue" } : null,
    })),
  });
  // The diff body is drawn by hunkwork into a Vue island, which Node does not mount: read it as one string.
  const paint = () => element.innerHTML + view.diffHtml();
  const open = async (id, row, route) => {
    await view.open(id, row, route);
    return paint();
  };
  open.html = paint;
  // The Vue components the diff would mount: [{ kind, props }], read from the Node path's placeholders.
  open.slots = kind => view.diffSlots().filter(slot => !kind || slot.kind === kind);
  open.sections = () => sectionsOf(view.state);
  open.layout = () => paneLayout(view.state);
  open.query = (query) => { element.querySelector = query; };
  open.queryAll = (query) => { element.querySelectorAll = query; };
  open.state = view.state;
  open.applyChecks = view.applyChecks;
  open.refreshCheckDurations = view.refreshCheckDurations;
  open.shortcut = view.shortcut;
  open.search = view.search;
  open.phoneRoute = view.phoneRoute;
  open.setViewerLogins = view.setViewerLogins;
  open.setDiffPreferences = view.setDiffPreferences;
  open.click = async (detail, value) => {
    const control = { dataset: { detail, value } };
    handlers.get("click")({ target: { closest: () => control } });
    await new Promise(resolve => setImmediate(resolve));
    return paint();
  };
  open.dispatch = async (type, event) => {
    handlers.get(type)(event);
    await new Promise(resolve => setImmediate(resolve));
    return paint();
  };
  open.linkIssue = (id) => { linkedId = id; };
  return open;
}

for (const platform of ["desktop", "mobile"]) test(`${platform} Close PR confirms the selected fixture and ignores a stale answer`, async () => {
  const writes = [];
  const prompts = [];
  let answer;
  let pendingBundle;
  let releaseBundle;
  let failure;
  let head = "original";
  const bundle = {
    confirmAction(options) {
      prompts.push(options);
      return new Promise(resolve => { answer = resolve; });
    },
  };
  const open = detailScreen(platform, "conversation", false, async (action, payload) => {
    if (action === "write") writes.push(payload);
    if (action !== "detail") return null;
    return { pr: { id: payload.id, repo: "fixture/repo", number: 7, title: "Fixture PR", author: "reviewer", updatedSha: head } };
  }, undefined, {
    loadPilot: () => {
      if (failure === "missing") return undefined;
      if (failure === "mount") return { confirmAction: async () => { throw new Error("Mount failed"); } };
      return pendingBundle ?? bundle;
    },
  });
  const summary = {
    isConnected: true, focus() {},
    getBoundingClientRect: () => ({ left: 350, top: 600, height: 36 }),
  };
  const position = new Map();
  const containers = [];
  globalThis.document.createElement = () => ({
    style: { setProperty: (key, value) => position.set(key, value) },
    remove() { this.removed = true; },
  });
  globalThis.document.body.append = container => containers.push(container);
  const elements = new Map([
    [".pr-action-menu > summary", summary],
  ]);
  open.query(selector => elements.get(selector));
  const menu = { open: true, querySelector: () => summary };
  const control = {
    dataset: { detail: "close" },
    closest: selector => selector.includes(".pr-action-menu") ? menu : null,
  };
  const click = () => open.dispatch("click", { target: { closest: () => control } });
  const flush = () => new Promise(resolve => setImmediate(resolve));

  await open("fixture-a");
  failure = "missing";
  await click();
  assert.match(open.state.message, /Could not open the confirmation/);
  failure = "mount";
  await click();
  assert.match(open.state.message, /Mount failed/);
  assert.deepEqual(writes, []);
  failure = undefined;

  await click();
  assert.equal(menu.open, false);
  assert.deepEqual(prompts[0], {
    title: "Close fixture/repo #7?", description: "Fixture PR\nIt can be reopened on GitHub.",
    confirmLabel: "Close pull request", destructive: true, trigger: summary,
    ...(platform === "mobile" ? { presentation: "mobile", dismissOnOutside: true, container: containers.at(-1) } : {}),
  });
  if (platform === "mobile") {
    assert.match(containers.at(-1).className, /phone-pr-prompt-beside/);
    assert.equal(position.get("--pr-prompt-x"), "350px");
    assert.equal(position.get("--pr-prompt-y"), "618px");
  }
  answer(false);
  await flush();
  assert.deepEqual(writes, []);

  pendingBundle = new Promise(resolve => { releaseBundle = resolve; });
  await click();
  await open("fixture-b");
  releaseBundle(bundle);
  pendingBundle = undefined;
  await flush();
  assert.equal(prompts.length, 1);

  await click();
  await open("fixture-a");
  await open("fixture-b");
  answer(true);
  await flush();
  assert.deepEqual(writes, []);

  await click();
  head = "new-head";
  await open("fixture-b", { updatedSha: head });
  answer(true);
  await flush();
  assert.deepEqual(writes, []);

  await click();
  await click();
  assert.equal(prompts.length, 4);
  answer(true);
  await flush();
  assert.deepEqual(writes, [{ id: "fixture-b", kind: "close" }]);
  assert.ok(containers.every(container => container.removed));
});

test("phone detail swipes request the next or previous PR without taking over back, scrolling, or controls", async (t) => {
  const actions = [];
  globalThis.getComputedStyle = () => ({ overflowX: "auto" });
  t.after(() => { delete globalThis.getComputedStyle; });
  const open = detailScreen("mobile", "conversation", false, undefined, undefined, {
    onSwipePR: async (id, step) => actions.push([id, step]),
    onClose: async () => actions.push("back"),
  });
  await open("linked");
  async function swipe(x, dx, dy = 0, { control, cancelled, horizontalScroll, multitouch } = {}) {
    const touch = (clientX, clientY) => ({ clientX, clientY });
    const target = {
      closest: selector => control && selector.includes("button") ? target : null,
      parentElement: horizontalScroll ? { scrollWidth: 600, clientWidth: 350 } : null,
    };
    await open.dispatch("touchstart", { target, touches: [touch(x, 0)] });
    if (multitouch) await open.dispatch("touchstart", { target, touches: [touch(x, 0), touch(x + 20, 0)] });
    const move = { touches: [touch(x + dx / 2, dy / 2)], cancelable: true,
      preventDefault() { this.defaultPrevented = true; } };
    await open.dispatch("touchmove", move);
    await open.dispatch(cancelled ? "touchcancel" : "touchend", {
      touches: [], changedTouches: [touch(x + dx, dy)], preventDefault() {},
    });
    return Boolean(move.defaultPrevented);
  }
  assert.equal(await swipe(230, -150), true);
  assert.equal(await swipe(120, 150), true);
  assert.equal(await swipe(10, 150), true);
  assert.equal(await swipe(120, 15, 150), false);
  assert.equal(await swipe(120, 150, 0, { control: true }), false);
  assert.equal(await swipe(120, 150, 0, { horizontalScroll: true }), false);
  assert.equal(await swipe(120, 150, 0, { multitouch: true }), false);
  await swipe(120, 60);
  await swipe(120, 150, 0, { cancelled: true });
  await open.click("tab", "files");
  assert.equal(await swipe(120, 150), false);
  assert.deepEqual(actions, [["linked", 1], ["linked", -1], "back"]);
});

test("swiping to a re-review keeps its overview open", async () => {
  const open = detailScreen("mobile", "conversation", false, async (action, { id }) => action === "detail" ? {
    pr: { id, updatedSha: "new", rerequested: true },
    files: [{ path: "example.js", patch: "@@ -1 +1 @@\n-old\n+new" }],
  } : null);
  await open("tapped");
  assert.equal(navigation(open).back.action, "backDetail");
  await open("swiped", undefined, { id: "swiped", overview: true });
  assert.ok(shows(open, "phoneOverview"));
});

for (const platform of ["desktop", "mobile"]) {
  test(platform + " opens a deep-linked Linear ticket even when its pull request is already open", async () => {
    const open = detailScreen(platform, "conversation", true);
    await open("linked", undefined, { ticket: true });
    assert.ok(shows(open, "ticket"));
    await open.click("tab", "conversation");
    assert.ok(!shows(open, "ticket"));
    await open("linked", undefined, { ticket: true });
    assert.ok(shows(open, "ticket"));
  });

  test(platform + " opens linked issues and falls back for an unlinked PR", async () => {
    const open = detailScreen(platform, "ticket");
    await open("linked");
    assert.ok(shows(open, "ticket"));
    if (platform === "desktop") {
      assert.deepEqual(tabEntries(open.state).slice(0, 2).map(tab => [tab.id, tab.selected]), [["ticket", true], ["conversation", false]]);
    } else {
      assert.deepEqual(overview(open).tabs.map(tab => [tab.id, tab.selected]), [["ticket", true], ["conversation", false]]);
    }
    await open("unlinked");
    assert.ok(!shows(open, "ticket"));
    if (platform === "mobile") assert.deepEqual(overview(open).tabs, []);
    assert.ok(!tabEntries(open.state).some(tab => tab.id === "ticket"));
    assert.equal(conversation(open).body, "A pull request description");
    if (platform === "desktop") assert.ok(shows(open, "commentForm"));
  });
}

test("Mac file stepping stays inside the scoped file filter", async () => {
  const paths = ["keep-a.js", "omit-b.js", "keep-c.js"];
  const open = detailScreen("desktop", "files", false, async action => action === "detail" ? {
    pr:{id:"p"}, preferences:{firstDetailTab:"files"},
    files:paths.map(path=>({path,patch:"@@ -1 +1 @@\n-old\n+new"})),
  } : null);
  await open("p");
  const matches = selector => selector.includes("[data-file-filter]");
  await open.dispatch("input", {target:{value:"keep", matches}});
  // The filter field persists across the repaint, so focus and selection stay in the browser
  // contract (detail-files.spec.js).
  await open.shortcut("nextFile");
  assert.equal(open.state.path, "keep-c.js");
  assert.deepEqual(listed(open), ["keep-a.js", "keep-c.js"]);
});

test("the Mac file filter narrows the diff stream but keeps the open file", async () => {
  const paths = ["keep-a.js", "omit-b.js", "keep-c.js", "omit-d.js"];
  const open = detailScreen("desktop", "files", false, async action => action === "detail" ? {
    pr:{id:"p"}, preferences:{firstDetailTab:"files"},
    files:paths.map(path=>({path,patch:"@@ -1 +1 @@\n-old\n+new"})),
  } : null);
  await open("p");
  assert.equal(fileCount(open), 4);
  const matches = selector => selector.includes("[data-file-filter]");
  await open.dispatch("input", {target:{value:"keep", matches}});
  assert.equal(fileCount(open), 2);
  await open.click("file", "omit-b.js");
  assert.equal(fileCount(open), 3);
});

test("an outdated anchored thread stays in changed-code comments on Mac and iPhone", async () => {
  const file = {path:"status.rb", patch:"@@ -1 +1 @@\n-old\n+new"};
  const createdAt = new Date(Date.now() - 90_000).toISOString();
  const url = "https://example.test/comment";
  const fixture = async action => action === "detail" ? {
    pr:{id:"p"}, preferences:{firstDetailTab:"files"}, files:[file],
    threads:[{id:"aged", path:file.path, line:1, side:"RIGHT", outdated:true,
      comments:[{author:"reviewer", body:"On earlier code", createdAt, url}]}],
  } : null;
  const mac = detailScreen("desktop", "files", false, fixture);
  await mac("p");
  const [strip] = mac.slots("outdated");
  assert.equal(strip.props.summary.threads[0].comments[0].body, "On earlier code");
  const phone = detailScreen("mobile", "files", false, fixture);
  await phone("p");
  await phone.click("tab", "files");
  const diff = await phone.click("file", file.path);
  assert.equal(outdatedSummary(phone.state, file.path).title, "1 comment on changed code");
  await phone.click("inlineForm", "RIGHT:1");
  assert.deepEqual(phone.slots("notes")[0].props.sheet.threads, []);
  await phone.click("outdated");
  assert.equal(phone.state.outdatedSheetPath, file.path);
  const [changed] = outdatedSheet(phone);
  assert.equal(changed.id, "aged");
  for (const comment of [strip.props.summary.threads[0].comments[0], changed.comments[0]]) {
    const markup = inlineCommentTime(comment, false);
    assert.ok(markup.includes(`<time datetime="${createdAt}" title="`));
    assert.match(markup, /<a href="https:\/\/example\.test\/comment"[^>]*>1m<\/a><\/time>/);
  }
});

test("Mac respects a saved Conversation preference and opens Files in focus mode", async () => {
  const saved = detailScreen("desktop", "conversation");
  await saved("linked");
  assert.equal(selectedTab(saved), "conversation");
  const focused = detailScreen("desktop", "conversation", true);
  await focused("linked");
  assert.equal(paneLayout(focused.state).panel, "files");
});

test("Mac diff bylines and collapsed summaries use display names and fall back to the login", async () => {
  const path = "authors.js";
  const fixture = async action => action === "detail" ? {
    pr: {id:"p"}, preferences: {firstDetailTab:"files"},
    files: [{path, patch:"@@ -1 +1 @@\n-old\n+new"}],
    threads: [{id:"authors", path, line:1, side:"RIGHT", resolved:true, comments:[
      {author:"ada-login", authorName:"A\u0301da-Lovelace", body:"First comment"},
      {author:"missing_name", authorName:"", body:"Second comment"},
    ]}],
  } : null;
  const mac = detailScreen("desktop", "files", false, fixture);
  await mac("p");
  const [first, second] = mac.slots("notes")[0].props.existing[0].thread.comments;
  assert.equal(commentAuthor(first, true), "A\u0301da-Lovelace");
  assert.equal(authorMonogram(commentAuthor(first, true)), "A\u0301L");
  assert.equal(commentAuthor(second, true), "missing_name");
  assert.equal(authorMonogram(commentAuthor(second, true)), "MN");
  assert.equal(commentAuthor(first, false), "ada-login");
});

test("Mac opens Stack and walks it bottom-up without replacing the target's usual tab", async () => {
  const chain = [{id:"bottom", number:1, title:"Bottom"}, {id:"middle", number:2, title:"Middle"}, {id:"top", number:3, title:"Top"}];
  const fixture = async (action, {id}) => action === "detail" ? {
    pr: {id, title: id}, preferences: {firstDetailTab:"conversation"},
    stack: id === "standalone" ? [] : chain,
  } : null;
  const selected = [];
  const open = detailScreen("desktop", "conversation", false, fixture, async id => {
    selected.push(id);
    await open(id);
  });
  await open("top");
  await open.shortcut("stack");
  assert.ok(shows(open, "stack"));
  assert.equal(stackView(open.state).walk, "Start at #1");
  assert.deepEqual(stackCards(open), ["bottom", "middle", "top"]);
  assert.deepEqual(selected, []);

  await open.shortcut("stack");
  assert.deepEqual(selected, ["bottom"]);
  assert.equal(selectedTab(open), "conversation");
  await open.shortcut("stack");
  assert.equal(stackView(open.state).walk, "Review #2 next");
  await open.click("walkStack");
  assert.deepEqual(selected, ["bottom", "middle"]);
  await open.shortcut("stack");
  await open.shortcut("stack");
  assert.deepEqual(selected, ["bottom", "middle", "top"]);
  await open.click("openPR", "bottom");
  assert.deepEqual(selected, ["bottom", "middle", "top", "bottom"]);

  await open("standalone");
  await open.shortcut("stack");
  assert.equal(stackView(open.state).empty, true);

  const phone = detailScreen("mobile", "conversation", false, fixture,
    () => assert.fail("Mac-only stack shortcut selected an iPhone pull request"));
  await phone("top");
  await phone.shortcut("stack");
  assert.ok(!shows(phone, "stack"));
});

test("the phone overview links to the stack page, which walks the stack", async () => {
  const chain = [{id:"bottom", number:1}, {id:"top", number:2}];
  const selected = [];
  const phone = detailScreen("mobile", "conversation", false, async (action, {id}) => action === "detail" ? {
    pr: {id, title: id, ...id === "top" ? {stack: 2, stackPosition: 2} : {}}, stack: id === "top" ? chain : [],
  } : null, id => { selected.push(id); });
  await phone("alone");
  assert.equal(overview(phone).stack, "");
  await phone("top");
  assert.equal(overview(phone).stack, "2 of 2");
  await phone.click("tab", "stack");
  assert.ok(shows(phone, "stack"));
  assert.equal(navigationView(phone.state, source(phone.state)).name, "Stack");
  await phone.click("walkStack");
  assert.deepEqual(selected, ["bottom"]);
});

for (const platform of ["desktop", "mobile"]) {
  test(platform + " directs you to the base of your inferred stack before merging", async () => {
    const selected = [];
    const base = { id: "base", number: 1, mine: true, stackPosition: 1 };
    const child = { id: "child", number: 2, mine: true, stackPosition: 2, stackBase: base };
    const actions = [];
    const open = detailScreen(platform, "conversation", false, async (action, { id } = {}) => {
      actions.push(action);
      if (action !== "detail") return null;
      return {
        pr: { ...(id === "child" ? child : base), mergeMethods: ["squash"], phonePrimary: "merge" },
        stack: [base, child],
      };
    }, id => selected.push(id));
    const html = await open("child");
    // The phone's stack link is a verdict row; the Mac's is an action bar button.
    if (platform === "mobile") {
      const link = verdictRows(open).find(row => row.kind === "merge").link;
      assert.deepEqual([link.id, link.value], ["base", "Merge #1 first"]);
    } else assert.equal(find(open, "openPR", "base").title, "Open #1 to merge first");
    assert.equal(find(open, "mergeForm", "squash"), undefined);
    await open.click("mergeForm", "squash");
    assert.ok(!actions.includes("mergePreview"));
    await open.click("openPR", "base");
    assert.deepEqual(selected, ["base"]);
    await open("base");
    assert.ok(find(open, "mergeForm"));
  });
}

test("iPhone uses Linear regardless of the Mac preference", async () => {
  const phone = detailScreen("mobile", "files");
  await phone("linked");
  assert.ok(shows(phone, "ticket"));
});

test("Desktop Approve shows a prior approval only while no re-review is pending", async () => {
  const fixture = async (action, { id }) => action === "detail" ? {
    pr: { id, title: "Review", state: "open", viewerReviewState: id === "fresh" ? "" : "approved",
      rerequested: id === "asked" },
    ranked: { tier: id === "new-head" ? 3 : 5 },
  } : null;
  const mac = detailScreen("desktop", "conversation", false, fixture);
  for (const id of ["asked", "new-head"]) {
    await mac(id);
    assert.equal(bar(mac).rerequested, true);
    assert.equal(bar(mac).approve.kind, "approve-action");
    assert.equal(bar(mac).approve.glyph, "done");
  }
  await mac("approved");
  assert.equal(bar(mac).rerequested, false);
  assert.equal(bar(mac).approve.kind, "approve-action approved");
  assert.equal(bar(mac).approve.glyph, "doneFilled");
  await mac("fresh");
  assert.equal(bar(mac).rerequested, false);
  assert.equal(bar(mac).approve.kind, "approve-action");
});

test("iPhone shows the re-review indicator on the pull request overview", async () => {
  const path = "example.js";
  const open = detailScreen("mobile", "conversation", false, async (action, { id }) => action === "detail" ? {
    pr: { id, state: id === "merged" ? "merged" : "open", rerequested: ["asked", "merged"].includes(id) },
    ranked: { tier: id === "new-head" ? 3 : 5 },
    files: [{ path, patch: "@@ -1 +1 @@\n-old\n+new" }],
  } : null);
  const indicator = async html => { await html; return shows(open, "phoneOverview") && overview(open).verdict.rereview; };
  assert.equal(await indicator(open("asked")), true);
  await open.click("tab", "files");
  assert.ok(!shows(open, "phoneOverview"));
  await open.click("file", path);
  assert.ok(!shows(open, "phoneOverview"));
  await open.click("backFiles");
  assert.equal(await indicator(open.click("backDetail")), true);
  assert.equal(await indicator(open("new-head")), true);
  assert.equal(await indicator(open("fresh")), false);
  assert.equal(await indicator(open("merged")), false);
});

test("iPhone expands quiet status after Files in review, check, and merge order", async () => {
  const open = detailScreen("mobile", "conversation", false, async (action, {id}) => {
    if (action !== "detail") return null;
    return {
      pr: {id, title: "Review", author: "author", bucket: "needsMyReview", state: "open", viewerCanReview: true,
        checks: "success", mergeStatus: {reasons: ["Needs an approving review"], needsApproval: true}},
      reviewers: [{login: "reviewer"}], teamApproval: {approvals: 0, required: 2, team: "developers"},
      checks: [{state: "success"}, {state: "success"}, {state: "success"}],
    };
  });
  await open("review");
  const collapsed = overview(open).verdict;
  assert.equal(collapsed.toggle, "Checks 3 passed · Reviews 1 waiting");
  assert.deepEqual([collapsed.expanded, collapsed.quiet.length], [false, 0]);
  assert.ok(!JSON.stringify(collapsed).includes("Needs an approving review"));
  await open.click("quiet");
  const expanded = overview(open).verdict;
  assert.equal(expanded.expanded, true);
  assert.deepEqual(expanded.quiet.map(row => row.kind), ["reviews", "checks", "merge"]);
  assert.deepEqual([expanded.quiet[0].approval.approvals, expanded.quiet[0].approval.required, expanded.quiet[0].approval.team], [0, 2, "developers"]);
  assert.equal(expanded.quiet[2].value, "Needs an approving review");
  await open.click("quiet");
  assert.equal(overview(open).verdict.expanded, false);
});

test("iPhone draws the loading header at the saved reading zoom, so it does not grow when the detail lands", () => {
  const open = detailScreen("mobile", "ticket", false, async (action) =>
    action === "detail" ? new Promise(() => {}) : null);
  const scales = [];
  const pane = { style: { setProperty: (name, value) => scales.push([name, value]) } };
  open.query(selector => selector === ".review-content" ? { querySelector: () => pane, scrollTop: 0 } : null);
  open.setDiffPreferences({ conversationZoom: 1.27 });
  open("review", { title: "Current PR" });
  open.state.afterPaint({});
  // The overview sits in the reading column, above the loading status.
  assert.equal(open.layout().readingKey, "conversationZoom");
  assert.deepEqual(open.sections(), ["phoneNavigation", "header", "banners", "phoneOverview", "loadStatus", "actionBar"]);
  assert.equal(loadStatusView(open.state).loading, true);
  assert.equal(source(open.state).title, "Current PR");
  // 17pt body text at 1.27 snaps to the 21pt step.
  assert.deepEqual(scales.at(-1), ["--reading-type-scale", 21 / 17]);
});

test("iPhone detail times out in place and ignores the superseded response after retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests = [];
  const open = detailScreen("mobile", "ticket", false, async (action, { id }) => {
    if (action !== "detail") return null;
    return new Promise(resolve => requests.push(body => resolve({ pr: { id, title: "Current PR" }, body })));
  });
  const initial = open("review", { title: "Current PR" });
  assert.equal(loadStatusView(open.state).loading, true);
  t.mock.timers.tick(9_999);
  assert.equal(loadStatusView(open.state).error, "");
  t.mock.timers.tick(1);
  assert.deepEqual(loadStatusView(open.state), { loading: false, error: "The request did not come back.", mobile: true });
  assert.ok(shows(open, "loadStatus"));
  assert.equal(source(open.state).title, "Current PR");
  await open.click("reload");
  assert.equal(loadStatusView(open.state).loading, true);
  requests[0]("Stale description");
  await initial;
  assert.equal(open.state.data, undefined, "the superseded response paints nothing");
  requests[1]("Current description");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(conversation(open).body, "Current description");
  assert.ok(!shows(open, "loadStatus"));
});

test("iPhone detail offers retry after a failed request and keeps the PR selected", async () => {
  let first = true;
  const open = detailScreen("mobile", "ticket", false, async (action, { id }) => {
    if (action !== "detail") return null;
    if (first) {
      first = false;
      throw "The account is offline.";
    }
    return { pr: { id, title: "Current PR" }, body: "The description is back." };
  });
  await open("review", { title: "Current PR" });
  assert.ok(shows(open, "loadStatus"));
  assert.equal(source(open.state).title, "Current PR");
  assert.equal(loadStatusView(open.state).error, "The account is offline.");
  await open.click("reload");
  assert.equal(conversation(open).body, "The description is back.");
});

test("iPhone restores the tab's file route only for the captured PR revision", async () => {
  let head = "original";
  const open = detailScreen("mobile", "ticket", false, async (action, {id}) => {
    if (action !== "detail") return null;
    return {pr: {id, title: id, updatedSha: head, baseRef: "main"},
      files: [{path: "file.js", patch: "@@ -0,0 +1 @@\n+const one = 1;"}]};
  });
  await open("review");
  await open.click("tab", "files");
  await open.click("file", "file.js");
  const route = open.phoneRoute();
  await open("mine");
  assert.match(await open("review", undefined, route), /class="file-heading"/);
  assert.equal(open.phoneRoute().path, "file.js");
  await open("mine");
  head = "updated";
  assert.doesNotMatch(await open("review", undefined, route), /class="file-heading"/);
});

test("Mac keeps an unsent thread reply through tab changes and refuses to collapse its file", async () => {
  const path = "app.js";
  const open = detailScreen("desktop", "files", false, async (action, {id}) => action === "detail" ? {
    pr: {id, title: id, author:"person"},
    files: [{path, patch:"@@ -0,0 +1 @@\n+const example = 1;"}],
    threads: [{id:"t", path, line:1, side:"RIGHT", comments:[{body:"Please explain this."}]}],
    preferences: {firstDetailTab:"files"},
  } : null);
  await open("p");
  await open.click("file", path);
  assert.deepEqual(noteThreads(open), ["t"]);
  assert.equal(open.state.replyDraft("t"), undefined);
  const submit = {disabled:true};
  await open.dispatch("input", {target: {
    matches: selector => selector === "[data-write=reply] textarea",
    value:"Pending explanation", form:{
      dataset:{thread:"t"},
      matches: selector => selector === ".diff-thread-reply",
      querySelector: () => submit,
    },
  }});
  assert.equal(submit.disabled, false);
  assert.match(await open.click("foldFile"), /class="diff-row added/);
  await open.click("tab", "conversation");
  await open.click("tab", "files");
  assert.deepEqual(noteThreads(open), ["t"]);
  assert.equal(open.state.replyDraft("t").body, "Pending explanation");
});

for (const platform of ["desktop", "mobile"]) {
  test(platform + " submits a trimmed thread reply and skips blank text", async (t) => {
    const writes = [];
    const open = detailScreen(platform, "conversation", false, async (action, payload) => {
      if (action === "write") writes.push(payload);
      return action === "detail" ? {pr: {id: "pr"}, threads: [{id: "thread", path: "a.js"}]} : null;
    });
    const nativeFormData = globalThis.FormData;
    t.after(() => { globalThis.FormData = nativeFormData; });
    globalThis.FormData = class {
      constructor(form) { return new Map([["body", form.body]]); }
    };
    const submitReply = body => {
      const form = {body, dataset: {write: "reply", thread: "thread"}};
      return open.dispatch("submit", {preventDefault() {}, target: {closest: () => form}, submitter: {}});
    };
    await open("pr");
    await submitReply(" \n  ");
    await submitReply("  First line.\nSecond line.  ");
    assert.deepEqual(writes, [{id: "pr", kind: "reply", threadId: "thread", body: "First line.\nSecond line."}]);
  });
}

for (const platform of ["desktop", "mobile"]) {
  test(platform + " copies the PR URL, head branch and title through the platform command", async () => {
    const calls = [];
    const pr = {id:"p", url:"https://example.test/project/pull/9", number:9,
      title:"Keep the saved state", updated: Math.floor(Date.now() / 1000) - 7200,
      headRef:"example/keep-state", baseRef:"main"};
    const open = detailScreen(platform, "conversation", false, async (action, payload) => {
      if (action === "copyText") calls.push(payload.text);
      return action === "detail" ? {pr} : null;
    });
    await open("p");
    assert.equal(source(open.state).title, "Keep the saved state");
    assert.equal(relativeAge(source(open.state).updated, false, platform === "mobile"), "2h");
    await open.click("copyLink");
    await open.click("copyBranch");
    await open.click("copyTitle");
    assert.deepEqual(calls, [pr.url, pr.headRef, pr.title]);
  });
}

test("detail context actions ignore a stale loader and a superseded menu", async () => {
  const copies = [];
  const menus = [];
  let resolveMenu;
  const desktopMenu = {
    open(options) { menus.push(options); },
    close(restore) { menus.at(-1).onClose(restore); },
  };
  let available = new Promise(resolve => { resolveMenu = resolve; });
  const open = detailScreen("desktop", "conversation", false, async (action, payload) => {
    if (action === "copyText") copies.push(payload.text);
    return action === "detail" ? { pr: { id: payload.id, title: payload.id } } : null;
  }, undefined, { getDesktopMenu: () => available });
  const windowEvents = globalThis.window = new EventTarget();
  const documentEvents = new EventTarget();
  globalThis.document.addEventListener = documentEvents.addEventListener.bind(documentEvents);
  let focused;
  function heading(id) {
    const target = {
      isConnected: true,
      closest: selector => selector === ".header-title h2" ? target : null,
      focus: () => { focused = id; },
    };
    return target;
  }
  function context(target) {
    return open.dispatch("contextmenu", { target, clientX: 30, clientY: 40, preventDefault() {} });
  }

  await open("first");
  await context(heading("first"));
  await open("second");
  resolveMenu(desktopMenu);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(menus.length, 0);

  const second = heading("second");
  available = new Promise(resolve => { resolveMenu = resolve; });
  await context(second);
  const escape = new Event("keydown", { cancelable: true });
  Object.defineProperty(escape, "key", { value: "Escape" });
  windowEvents.dispatchEvent(escape);
  resolveMenu(desktopMenu);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(menus.length, 0);
  assert.equal(focused, "second");

  await context(second);
  const [prior] = menus;
  await context(second);
  prior.items[0][0].onSelect();
  assert.deepEqual(copies, []);
  menus.at(-1).items[0][0].onSelect();
  assert.deepEqual(copies, ["second"]);
});

for (const platform of ["desktop", "mobile"]) {
  test(platform + " follows late issue links and respects an explicit tab choice", async () => {
    const open = detailScreen(platform, "ticket");
    await open("late");
    open.linkIssue("late");
    await open.click("reload");
    assert.ok(shows(open, "ticket"));
    await open.click("tab", "conversation");
    assert.equal(conversation(open).body, "A pull request description");
    await open.click("reload");
    assert.ok(!shows(open, "ticket"));
    await open("other");
    await open("late");
    if (platform === "desktop") assert.equal(conversation(open).body, "A pull request description");
    else assert.ok(shows(open, "ticket"));
  });
}

test("a cache hit paints before the network settles; a previous request cannot repaint the next PR", async () => {
  const pending = new Map();
  const open = detailScreen("desktop", "conversation", false, (action, { id }) =>
    new Promise(resolve => pending.set(action + id, resolve)));
  const row = (id, body) => ({ pr: { id, title: id, author: "reviewer" }, body });
  const first = open("one");
  pending.get("cachedDetailone")(row("one", "First cached response"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(conversation(open).body, "First cached response");
  const second = open("two");
  pending.get("detailtwo")(row("two", "Second live response"));
  await second;
  pending.get("cachedDetailtwo")(row("two", "Second late cache"));
  pending.get("detailone")(row("one", "First late response"));
  await first;
  assert.equal(conversation(open).body, "Second live response");
});

test("selected CI repaints the existing check panel and a late detail cannot restore old checks", async () => {
  let finishLive;
  let liveRequests = 0;
  const initial = () => ({
    pr: { id: "selected", title: "Review", author: "person", updatedSha: "head", baseRef: "main", state: "open", checks: "pending" },
    body: "Original conversation remains",
    preferences: { firstDetailTab: "checks" },
    checks: [{ id: "before", name: "Queued work", state: "pending" }],
  });
  const open = detailScreen("desktop", "checks", false, (action) => {
    if (action === "cachedDetail") return Promise.resolve(initial());
    if (action === "detail") liveRequests++;
    return new Promise(resolve => { finishLive = resolve; });
  });
  const pending = open("selected");
  await new Promise(resolve => setImmediate(resolve));
  const names = () => checkRows(open).map(row => row.item.name);
  assert.deepEqual(names(), ["Queued work"]);
  const update = {
    id: "selected", headSha: "head", baseRef: "main", revision: 4, rollup: "success", state: "open", count: 2,
    checks: [{ id: "fresh", name: "Completed work", state: "success" }],
  };
  open.applyChecks({ ...update, id: "another" });
  assert.deepEqual(names(), ["Queued work"]);
  open.applyChecks(update);
  assert.deepEqual(names(), ["Completed work"]);
  assert.equal(checksView(open.state).truncated, "Showing 1 of 2 checks.");
  finishLive(initial());
  await pending;
  assert.equal(liveRequests, 1);
  assert.deepEqual(names(), ["Completed work"]);
  await open.click("tab", "conversation");
  assert.match(conversation(open).body, /Original conversation remains/);
});

for (const platform of ["desktop", "mobile"]) {
  test(platform + " follows inbox conflicts on the same head across a late detail response", async () => {
    const ready = {id:"pr", updatedSha:"head", baseRef:"main", state:"open", bucket:"mine",
      tier:0, conflicted:false, phonePrimary:"merge", mergeStatus:{final:false, reasons:[]}};
    const conflict = {...ready, tier:1, conflicted:true, phonePrimary:"whyItFailed",
      mergeStatus:{final:true, reasons:["Conflicts to resolve"]}};
    const detail = {pr:{id:ready.id, updatedSha:ready.updatedSha, baseRef:ready.baseRef, state:"open",
      conflicted:false, mergeStatus:ready.mergeStatus}, ranked:ready, body:"Conversation"};
    let finishLive;
    let requests = 0;
    const open = detailScreen(platform, "conversation", false, async action => {
      if (action === "detail") {
        requests++;
        return new Promise(resolve => { finishLive = resolve; });
      }
      if (action === "settings") return {preferences:{confirmBeforeMerge:true}};
      return null;
    });
    function assertConflict(html) {
      assert.deepEqual(rankBadge(open.state, source(open.state)), {text: "Merge conflicts", tier: 1, neutral: false});
      if (platform === "desktop") {
        assert.equal(find(open, "mergeForm").disabled, true);
        assert.equal(bar(open).reason, "Conflicts to resolve");
      } else assert.equal(find(open, "mergeForm"), undefined);
    }
    const pending = open(ready.id, ready);
    assertConflict(await open(ready.id, conflict));
    finishLive(detail);
    assertConflict(await pending);
    const cleared = await open(ready.id, ready);
    assert.deepEqual(rankBadge(open.state, source(open.state)), {text: "Ready to merge", tier: 0, neutral: false});
    assert.ok(find(open, "mergeForm"));
    assert.ok(!find(open, "mergeForm").disabled);
    assert.doesNotMatch(cleared, /Conflicts to resolve/);
    assert.equal(bar(open).reason, "");
    await open.click("mergeForm");
    assert.ok(open.state.mergeVisible);
    assertConflict(await open(ready.id, conflict));
    assert.ok(!open.state.mergeVisible);
    assert.doesNotMatch(await open(ready.id, ready), /Conflicts to resolve/);
    assert.equal(requests, 1);
  });
}

test("an inbox conflict blocks a merge while the mergeability recheck is in flight", async () => {
  const pr = {id:"pr", updatedSha:"head", baseRef:"main", conflicted:false,
    mergeStatus:{computing:true, reasons:["GitHub is still checking mergeability"]}};
  let finishRecheck;
  const writes = [];
  const open = detailScreen("desktop", "conversation", false, async (action, payload) => {
    if (action === "detail") return {pr, ranked:pr};
    if (action === "settings") return {preferences:{confirmBeforeMerge:false}};
    if (action === "mergePreview") return new Promise(resolve => { finishRecheck = resolve; });
    if (action === "write") writes.push(payload);
    return null;
  });
  await open(pr.id, pr);
  await open.click("mergeForm");
  await open(pr.id, {...pr, tier:1, conflicted:true, mergeStatus:{final:true, reasons:["Conflicts to resolve"]}});
  finishRecheck({mergeStatus:{final:false, reasons:[]}});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(find(open, "mergeForm").disabled, true);
  assert.deepEqual(writes, []);
});

test("a CI link by itself cannot offer a job rerun", async () => {
  const fallback = "https://ci.example.test/runs/1";
  const failure = "https://ci.example.test/runs/2";
  const checks = [
    {id: "one", name: "Build", state: "success", url: fallback},
    {id: "two", name: "Lint", state: "failure", url: failure, jobId: 21},
    {id: "three", name: "Tests", state: "failure", url: "https://ci.example.test/runs/3"},
  ];
  const engine = async action => action === "detail" ? {
    pr: {id: "pr", state: "open"}, checks, preferences: {firstDetailTab: "checks"},
  } : null;
  const mac = detailScreen("desktop", "checks", false, engine);
  const failed = await mac("pr");
  assert.deepEqual(checkRows(mac).map(row => [row.item.id, row.runUrl]),
    [["two", failure], ["three", "https://ci.example.test/runs/3"], ["one", fallback]]);
  assert.doesNotMatch(failed, /data-detail="rerunVerifiedJob"/);

  checks[0].url = failure;
  const phone = detailScreen("mobile", "conversation", false, engine);
  await phone("pr");
  assert.doesNotMatch(await phone.click("tab", "checks"), /Re-run|data-detail="rerun"/);
  assert.equal(phone.state.diagnostics.size, 0, "a run link alone loads no diagnostics, so no re-run is offered");
});

for (const platform of ["desktop", "mobile"]) {
  test(platform + " Checks ticks only started, unfinished runs", async (t) => {
    const startedAt = "2026-01-01T00:00:00Z";
    const started = Date.parse(startedAt);
    let now = started + 61_000;
    t.mock.method(Date, "now", () => now);
    const pr = { id: "pr", state: "open", updatedSha: "head", baseRef: "main" };
    const running = { id: "active", name: "Active", state: "pending", startedAt };
    const finished = { ...running, state: "success", completedAt: "2026-01-01T00:00:42Z" };
    const checks = [
      running,
      { id: "queued", name: "Queued", state: "pending" },
      { ...finished, id: "done", name: "Finished" },
      { ...running, id: "missing-end", state: "neutral" },
      { ...finished, id: "invalid", completedAt: "invalid" },
      { ...finished, id: "status:legacy", completedAt: startedAt },
    ];
    const open = detailScreen(platform, "conversation", false, async action => action === "detail" ? { pr, checks } : null);
    await open(pr.id);
    await open.click("tab", "checks");
    const durations = () => checkRows(open).map(row => row.duration);
    assert.deepEqual(durations().filter(duration => duration.started), [{started, text: "1m 1s elapsed"}]);
    assert.equal(durations().find(duration => duration.text === "42s")?.started, undefined);
    assert.ok(!durations().some(duration => duration.text === "0s"));

    // The Vue list re-reads the clock this tick sets.
    now += 2000;
    open.refreshCheckDurations();
    assert.deepEqual(durations().filter(duration => duration.started), [{started, text: "1m 3s elapsed"}]);

    open.applyChecks({ id: pr.id, revision: 1, headSha: "head", baseRef: "main", state: "open",
      rollup: "success", checks: [finished] });
    assert.deepEqual(durations(), [{text: "42s"}]);
  });

  test(platform + " Checks shows a queued Actions job waiting for a runner", async (t) => {
    const startedAt = "2026-01-01T00:00:00Z";
    const started = Date.parse(startedAt);
    let now = started + 61_000;
    t.mock.method(Date, "now", () => now);
    const pr = { id: "pr", state: "open" };
    const checks = [
      { id: "native", name: "native", state: "queued", actionsJob: true, startedAt },
      { id: "app", name: "App", state: "queued", startedAt },
      { id: "lint", name: "Lint", state: "success", startedAt, completedAt: "2026-01-01T00:00:10Z" },
    ];
    const open = detailScreen(platform, "conversation", false, async action => action === "detail" ? { pr, checks } : null);
    await open(pr.id);
    await open.click("tab", "checks");
    const durations = () => checkRows(open).map(row => row.duration.text);
    assert.equal(durations().filter(text => /Waiting for a runner/.test(text ?? "")).length, 1);
    assert.ok(durations().includes("Waiting for a runner · 1m 1s"));
    assert.ok(durations().some(text => /^1m(?: 1s elapsed)?$/.test(text ?? "")));
    if (platform === "desktop") assert.equal(checksView(open.state).counts, "1 passing · 1 running · 1 waiting for a runner");

    // The Vue list re-reads the clock this tick sets.
    now += 2000;
    open.refreshCheckDurations();
    assert.ok(durations().includes("Waiting for a runner · 1m 3s"));
  });

  test(platform + " Checks warns when the provider has additional results", async () => {
    const fixture = {
      pr: { id: "pr", state: "open" },
      checks: [{ id: "one", name: "Build", state: "success" }],
      checkCount: 4,
    };
    const open = detailScreen(platform, "conversation", false, async action => action === "detail" ? fixture : null);
    await open("pr");
    await open.click("tab", "checks");
    assert.equal(checksView(open.state).truncated, "Showing 1 of 4 checks.");
    assert.deepEqual(checkRows(open).map(row => row.item.name), ["Build"]);
    fixture.checkCount = 1;
    await open.click("reload");
    assert.equal(checksView(open.state).truncated, "");
    assert.deepEqual(checkRows(open).map(row => row.item.name), ["Build"]);
  });
}

test("phone Checks groups provider rows and keeps failure excerpts on the pull request", async () => {
  const time = ["2026-01-01T00:00:00Z", "2026-01-01T00:01:01Z"];
  const run = { startedAt: time[0], completedAt: time[1] };
  const detail = {
    pr: { id: "pr", state: "open", checks: "failure" },
    checks: [
      { ...run, id: "skip", name: "Skipped", state: "skipped", url: "javascript:example" },
      { ...run, id: "build", name: "build", state: "success", actionsJob: true },
      { ...run, id: "pending", name: "e2e", state: "pending", workflow: "CI" },
      { ...run, id: "failure", name: "security-scan", state: "failure", workflow: "CI",
        url: "https://ci.example.test/project/runs/42" },
    ],
  };
  const open = detailScreen("mobile", "conversation", false, async action => action === "detail" ? detail : []);
  await open("pr");
  await open.click("tab", "checks");
  assert.ok(shows(open, "checks"));
  const { groups } = checksView(open.state);
  assert.deepEqual(groups.map(([title]) => title), ["Failing", "Running", "Finished"]);
  const finished = groups[2][1];
  assert.deepEqual(finished.map(row => [row.item.name, row.workflow]), [["Skipped", ""], ["build", "GitHub Actions"]]);
  const scan = groups[0][1][0];
  assert.deepEqual([scan.item.name, scan.workflow, scan.duration.text], ["security-scan", "CI", "1m"]);
  assert.equal(scan.runUrl, "https://ci.example.test/project/runs/42");
  assert.equal(groups.flatMap(([, rows]) => rows).find(row => row.item.id === "skip").runUrl, undefined);
  assert.ok(groups.flatMap(([, rows]) => rows).every(row => row.duration.text !== "1m 1s"));
});

test("a selected PR reloads when its head or base changes", async () => {
  let revision;
  let loads = 0;
  const open = detailScreen("desktop", "conversation", false, async (action, { id }) => {
    if (action === "cachedDetail") return null;
    if (action === "detail") loads++;
    return {
      pr: { id, ...revision, title: "Review", author: "person" },
      body: `Diff at ${revision.updatedSha} on ${revision.baseRef}`,
    };
  });
  revision = { updatedSha: "head-one", baseRef: "main" };
  await open("selected", revision);
  assert.match(conversation(open).body, /head-one on main/);
  await open("selected", revision);
  assert.equal(loads, 1);
  revision = { updatedSha: "head-one", baseRef: "release" };
  await open("selected", revision);
  assert.match(conversation(open).body, /head-one on release/);
  revision = { updatedSha: "head-two", baseRef: "release" };
  await open("selected", revision);
  assert.match(conversation(open).body, /head-two on release/);
  assert.equal(loads, 3);
});

test("a pushed iPhone diff follows a new revision and falls back to Files if its path leaves", async () => {
  let head = "original";
  let bucket = "needsMyReview";
  let path = "file.js";
  const row = () => ({ updatedSha: head, baseRef: "main", bucket });
  const open = detailScreen("mobile", "conversation", false, async (action, {id}) => {
    if (action !== "detail") return null;
    return {pr: { id, title: id, ...row() },
      files: [{path, patch: `@@ -0,0 +1 @@\n+${head}` }]};
  });
  await open("review", row());
  await open.click("tab", "files");
  await open.click("file", "file.js");
  head = "latest";
  bucket = "watching";
  assert.match(await open("review", row()), /latest/);
  assert.equal(open.phoneRoute().path, "file.js");
  head = "renamed";
  path = "renamed.js";
  await open("review", row());
  assert.ok(shows(open, "files"));
  assert.equal(open.phoneRoute().tab, "files");
  assert.equal(open.phoneRoute().path, undefined);
});

for (const platform of ["desktop", "mobile"]) {
  test(platform + " previews images automatically and renders Markdown only when requested", async () => {
    const previewCalls = [];
    const open = detailScreen(platform, "conversation", false, async (action, payload) => {
      if (action === "cachedDetail") return null;
      if (action === "filePreview") {
        previewCalls.push(payload);
        if (payload.path.endsWith(".png")) {
          return {
            kind: "image", before: { status: "absent" },
            after: { status: "ready", mime: "image/png", base64: "YQ==", bytes: 1 },
          };
        }
        return {
          kind: "markdown",
          before: { status: "ready", text: "# Old heading" },
          after: { status: "ready", text: "# New heading" },
        };
      }
      assert.equal(action, "detail");
      return {
        pr: { id: payload.id, updatedSha: "head", baseRef: "main", headRef: "feature", state: "open" },
        files: [
          { path: "docs/sessions.md", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-old\n+new" },
          { path: "docs/sessions.png", status: "added", additions: 0, deletions: 0, binary: true },
        ],
        preferences: { firstDetailTab: "conversation" },
      };
    });
    await open("selected");
    await open.click("tab", "files");
    await open.click("file", "docs/sessions.md");
    assert.deepEqual(previewCalls, []);
    if (platform === "mobile") {
      await open.click("diffMenu");
      assert.equal(toolFor(open, "docs/sessions.md", "toggleMarkdownPreview").title, "Show rendered, before and after");
    }
    assert.match(await open.click("toggleMarkdownPreview"), /New heading/);
    assert.match(open.html(), /Old heading/);
    assert.doesNotMatch(open.html(), /class="patch (?:unified|split)/);
    assert.match(await open.click("toggleMarkdownPreview"), /class="patch (?:unified|split)/);
    assert.match(await open.click("toggleMarkdownPreview"), /New heading/);
    open.queryAll(() => []);
    const finding = await open.click("find");
    assert.equal(open.state.diffFind, true);
    if (platform === "mobile") {
      assert.match(finding, /class="file-preview-viewport markdown-preview"/);
      assert.doesNotMatch(finding, /class="patch (?:unified|split)/);
    } else {
      assert.match(finding, /class="patch (?:unified|split)/);
      assert.doesNotMatch(finding, /class="file-preview-viewport markdown-preview"/);
    }
    const png = await open.click("file", "docs/sessions.png");
    assert.match(png, /class="file-preview-viewport image-preview"/);
    assert.match(png, /Not in main/);
    await open.click("closeFind");
    assert.equal(open.search(), true);
    assert.equal(open.state.diffFind, true);
    assert.match(open.html(), /class="file-preview-viewport image-preview"/);
    assert.deepEqual(previewCalls.map(item => item.path), ["docs/sessions.md", "docs/sessions.png"]);
    assert.ok(previewCalls.every(item => item.headSha === "head" && item.baseRef === "main"));
  });
}

test("preview Retry only reissues a matching current file error", async () => {
  const path = "docs/image.png";
  const pr = {id:"p", updatedSha:"head", baseRef:"release", state:"open"};
  const files = [{path, status:"modified", binary:true}, {path:"docs/other.png", status:"modified", binary:true}];
  const reads = [];
  const open = detailScreen("desktop", "conversation", false, async (action, payload) => {
    if (action === "detail") return {pr, files, preferences:{firstDetailTab:"conversation"}};
    if (action !== "filePreview") return null;
    reads.push(payload);
    if (reads.length === 1) throw Error("Fixture unavailable");
    return {kind:"image", before:{status:"unavailable"}, after:{status:"ready", mime:"image/png", base64:"YQ==", bytes:1}};
  });
  await open(pr.id, pr);
  const failed = await open.click("tab", "files");
  assert.match(failed, /data-detail="retryFilePreview" data-value="docs\/image\.png"/);
  await open.click("retryFilePreview", "docs/other.png");
  assert.equal(reads.length, 1);
  assert.match(await open.click("retryFilePreview", path), /After preview of docs\/image\.png/);
  await open.click("retryFilePreview", path);
  assert.deepEqual(reads, Array.from({length:2}, () => ({id:"p", path, headSha:"head", baseRef:"release"})));
});

test("only long iPhone descriptions start folded and opening another PR resets More", async () => {
  const open = detailScreen("mobile", "ticket", false, async (action, {id}) =>
    action === "cachedDetail" ? null : {pr: { id, author: "person" }, body: id === "brief" ? "Short." : "Long text. ".repeat(36)});
  const folded = () => [conversation(open).longBody, conversation(open).descriptionExpanded];
  await open("long");
  assert.deepEqual(folded(), [true, false]);
  await open.click("description");
  assert.deepEqual(folded(), [true, true]);
  await open("brief");
  assert.deepEqual(folded(), [false, false]);
  await open("long");
  assert.deepEqual(folded(), [true, false]);
});

test("iPhone uses the ranked action for watched and requested PRs", async () => {
  const open = detailScreen("mobile", "ticket", false, async (action, {id}) => {
    if (action === "cachedDetail") return null;
    const watching = id === "watching";
    return {
      pr: { id, author: "reviewer", state: "open", requested: true, checks: watching ? "failure" : "success", reviewDecision: "review_required",
        mergeStatus: {reasons: ["Needs an approving review"], needsApproval: true}, viewerCanReview: !watching },
      ranked: { bucket: watching ? "watching" : "needsMyReview", phonePrimary: watching ? "comment" : "approve" },
      checks: [{ state: watching ? "failure" : "success" }],
    };
  });
  const watched = await open("watching");
  assert.deepEqual([bar(open).main.title, bar(open).main.kind], ["Comment", "phone-primary"]);
  assert.equal(overview(open).verdict.toggle, "Status details");
  assert.equal(find(open, "failingRun"), undefined);
  await open("requested");
  assert.deepEqual([bar(open).main.title, bar(open).main.kind], ["Approve", "approve-prominent"]);
});

for (const platform of ["desktop", "mobile"]) {
  test(platform + " waits for unfinished checks and confirms an override only from More actions", async (t) => {
    const passed = ["build", "lint", "types", "unit"].map(name => ({name, state:"success"}));
    const checks = [...passed, {name:"e2e", state:"in_progress"}, {name:"bundle size", state:"queued"}];
    const clear = {reasons: []};
    const waiting = {reasons:["Checks still running"], checksRunning:true, canOverrideChecks:true, showInVerdict:true};
    const pr = {id:"pr", state:"open", updatedSha:"head", baseRef:"main", checks:"success",
      phonePrimary:"merge", tier:0, mergeStatus:clear};
    const writes = [];
    let preview = waiting;
    const open = detailScreen(platform, "conversation", false, async (action, payload) => {
      if (action === "settings") return {preferences:{confirmBeforeMerge:false}};
      if (action === "mergePreview") return {mergeStatus:preview};
      if (action === "write") writes.push(payload);
      return action === "detail" ? {pr, checks:passed, mergeMethods:["squash"]} : null;
    });
    await open("pr");
    const newlyPending = await open.click("mergeForm");
    assert.doesNotMatch(newlyPending, />Ready to merge</);
    assert.ok(!open.state.mergeVisible);
    assert.ok(!prominentMerge(open));
    assert.deepEqual(writes, []);

    const update = {id:"pr", revision:1, headSha:"head", baseRef:"main", state:"open", rollup:"pending", checks};
    open.applyChecks(update, {...pr, mergeStatus:waiting});
    if (platform === "mobile") assert.ok(verdictRows(open).some(row => /class="ui-icon merge-verdict-wait"/.test(row.glyph)));
    else assert.equal(tabEntries(open.state).find(tab => tab.id === "checks").checks, "running");
    assert.ok(bar(open).menu.some(item => item.action === "mergeWithUnfinishedChecks"));
    assert.ok(!prominentMerge(open));
    if (platform === "mobile") assert.equal(verdictRows(open).find(row => row.kind === "checks").value, "2 running, 4 passed");
    else assert.equal(find(open, "mergeForm").disabled, true);

    await open.click("mergeWithUnfinishedChecks");
    assert.equal(mergeConfirmationView(open.state).title, "Merge with unfinished checks?");
    assert.equal(mergeConfirmationView(open.state).stopWaiting, true);
    assert.deepEqual(writes, []);
    const nativeFormData = globalThis.FormData;
    t.after(() => { globalThis.FormData = nativeFormData; });
    globalThis.FormData = class { constructor() { return new Map(); } };
    const form = {dataset:{write:"merge"}};
    const submit = () => open.dispatch("submit", {preventDefault() {}, target:{closest:() => form}, submitter:{}});
    await submit();
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].checksOverride, waiting.reasons);
    assert.equal(writes[0].bypassReasons, undefined);

    await open.click("mergeWithUnfinishedChecks");
    const denied = {...waiting, reasons:["Required checks still running"], canOverrideChecks:false};
    open.applyChecks({...update, revision:2, rollup:"failure",
      checks:[...checks, {name:"integration", state:"failure"}]}, {...pr, mergeStatus:denied});
    if (platform === "mobile") assert.equal(conversation(open).phoneFailures, true);
    else assert.deepEqual(conversation(open).failedChecks.map(item => item.name), ["integration"]);
    assert.ok(!open.state.mergeVisible);
    assert.equal(find(open, "mergeWithUnfinishedChecks"), undefined);
    assert.ok(!prominentMerge(open));
    await submit();
    assert.equal(writes.length, 1);

    preview = clear;
    open.applyChecks({...update, revision:3, rollup:"success", checks:passed}, {...pr, mergeStatus:clear});
    assert.equal(rankBadge(open.state, source(open.state))?.text, "Ready to merge");
    await open.click("mergeForm");
    assert.equal(writes.length, 2);
    assert.equal(writes[1].checksOverride, undefined);
  });

  test(platform + " requires explicit confirmation of the listed bypass rules with confirmation off", async () => {
    const writes = [];
    const detail = {
      pr: { id: "pr", mine: true, state: "open", updatedSha: "head", baseRef: "main",
        phonePrimary: "merge", tier: 0, mergeStatus: { requiresBypass: false, reasons: [] } },
      mergeMethods: ["squash"],
    };
    const open = detailScreen(platform, "conversation", false, async (action, payload) => {
      if (action === "settings") return { preferences: { confirmBeforeMerge: false } };
      if (action === "mergePreview") return {mergeStatus:{requiresBypass:true, showInVerdict:true, reasons:["Branch rules are not satisfied yet"]}};
      if (action === "write") writes.push(payload);
      return action === "detail" ? structuredClone(detail) : null;
    });
    await open("pr");
    assert.ok(!buttons(open).some(item => item.title === "Merge, bypassing rules…"));
    await open.click("mergeForm");
    const sheet = mergeConfirmationView(open.state);
    assert.equal(sheet.warningText, "Skips: Branch rules are not satisfied yet.");
    assert.notEqual(rankBadge(open.state, source(open.state))?.tier, 0);
    assert.equal(sheet.confirm, "Squash and merge, Bypassing Rules");
    assert.equal(find(open, "mergeForm", "rebase"), undefined);
    assert.deepEqual(writes, []);
    const nativeFormData = globalThis.FormData;
    try {
      globalThis.FormData = class { constructor() { return new Map([["method", "squash"]]); } };
      const form = { dataset: { write: "merge" } };
      await open.dispatch("submit", { preventDefault() {}, target: { closest: () => form }, submitter: {} });
      assert.deepEqual(writes, [{
        kind: "merge", id: "pr", method: "squash", head: "head", base: "main",
        bypassReasons: ["Branch rules are not satisfied yet"],
      }]);
    } finally {
      globalThis.FormData = nativeFormData;
    }
  });

  test(platform + " uses the allowed merge method and respects the confirmation preference", async () => {
    const writes = [];
    let confirmBeforeMerge = true;
    const detail = {
      pr:{id:"pr", mine:true, state:"open", updatedSha:"head", baseRef:"main",
        phonePrimary:"merge", mergeStatus:{final:false, reasons:[]}},
      mergeMethods:["squash"],
    };
    const open = detailScreen(platform, "conversation", false, async (action, payload) => {
      if (action === "settings") return {preferences:{confirmBeforeMerge, defaultMergeMethod:"rebase"}};
      if (action === "write") writes.push(payload);
      return action === "detail" ? structuredClone(detail) : null;
    });
    await open("pr");
    await open.click("mergeForm");
    assert.equal(mergeConfirmationView(open.state).mobile, platform === "mobile");
    assert.equal(mergeConfirmationView(open.state).confirm, "Squash and merge");
    assert.ok(find(open, "mergeForm", "squash"));
    assert.equal(find(open, "mergeForm", "rebase"), undefined);
    assert.deepEqual(writes, []);
    await open.click("cancelCompose");
    assert.deepEqual(writes, []);
    await open.click("mergeForm", "squash");
    assert.equal(mergeConfirmationView(open.state).confirm, "Squash and merge");
    await open.click("cancelCompose");
    await open.click("mergeForm", "rebase");
    assert.ok(!open.state.mergeVisible);
    assert.deepEqual(writes, []);
    confirmBeforeMerge = false;
    await open.click("mergeForm");
    assert.deepEqual(writes, [{kind:"merge", id:"pr", method:"squash", head:"head", base:"main"}]);
  });

  test(platform + " dismisses a pending merge when the current PR closes", async () => {
    const writes = [];
    const pr = {id:"pr", mine:true, state:"open", updatedSha:"head", baseRef:"main", phonePrimary:"merge",
      mergeStatus:{final:false, reasons:[]}};
    const open = detailScreen(platform, "conversation", false, async (action, payload) => {
      if (action === "settings") return {preferences:{confirmBeforeMerge:true}};
      if (action === "detail") return {pr, mergeMethods:["merge"]};
      if (action === "write") writes.push(payload);
      return null;
    });
    await open(pr.id, pr);
    await open.click("mergeForm");
    assert.ok(open.state.mergeVisible);
    open.query(selector => selector.includes("dialog[open]") ? {} : null);
    open.applyChecks({id:pr.id, revision:1, headSha:"head", baseRef:"main", state:"closed", rollup:"success", checks:[]});
    assert.ok(!open.state.mergeVisible);
    assert.match(open.state.message, /Already closed/);
    if (platform === "desktop") {
      assert.equal(find(open, "mergeForm").disabled, true);
    } else {
      assert.equal(find(open, "mergeForm"), undefined);
      await open.click("quiet");
      assert.equal(verdictRows(open).find(row => row.kind === "merge").value, "Already closed");
    }
    await open.shortcut("merge");
    assert.deepEqual(writes, []);
  });

  test(platform + " withdraws the merge control when rechecking finds a conflict", async () => {
    const calls = [];
    const pr = {id:"pr", mine:true, state:"open", updatedSha:"head", baseRef:"main", phonePrimary:"merge",
      mergeStatus:{final:false, computing:true, reasons:["GitHub is still checking mergeability"]}};
    const open = detailScreen(platform, "conversation", false, async action => {
      if (action === "detail") return {pr, mergeMethods:["merge"]};
      if (action === "cachedDetail" || action.startsWith("detail")) return null;
      calls.push(action);
      if (action === "settings") return {preferences:{confirmBeforeMerge:false}};
      if (action === "mergePreview") return {mergeStatus:{final:true, reasons:["Conflicts to resolve"]}};
      return null;
    });
    await open(pr.id, pr);
    await open.click("mergeForm");
    assert.equal(open.state.message, "Conflicts to resolve");
    assert.ok(!open.state.mergeVisible);
    if (platform === "desktop") assert.equal(find(open, "mergeForm").disabled, true);
    else assert.equal(find(open, "mergeForm"), undefined);
    assert.deepEqual(calls, ["mergeLaterOptions", "settings", "mergePreview"]);
  });
}

test("Merge when ready and Add to merge queue write only after a confirmed prompt", async () => {
  const writes = [];
  const prompts = [];
  let answer;
  const pr = {id:"pr", number:5, mine:true, state:"open", updatedSha:"head", baseRef:"main", headRef:"topic",
    mergeQueueEnabled:true, mergeStatus:{final:false, reasons:[]}};
  const open = detailScreen("desktop", "conversation", false, async (action, payload) => {
    if (action === "mergeLaterOptions") return {autoMerge:true, queue:true, methods:["squash"]};
    if (action === "mergePreview") return {queue:true};
    if (action === "write") { writes.push(payload); return {}; }
    return action === "detail" ? {pr, mergeMethods:["squash"]} : null;
  }, undefined, {
    loadPilot: () => ({ confirmAction(options) { prompts.push(options); return new Promise(resolve => { answer = resolve; }); } }),
  });
  await open("pr", pr);
  // A queue-enabled repository offers only the queue; the Merge button asks for confirmation first.
  assert.equal(bar(open).merge.title, "Add to merge queue…");
  assert.deepEqual(bar(open).choices.items.map(item => item.value), ["queue"]);
  const auto = find(open, "autoMerge", "queue");
  assert.equal(auto.title, "Merge when ready…");
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await open.click("autoMerge", "queue");
  assert.equal(prompts.at(-1).title, "Merge when ready?");
  answer(false);
  await flush();
  assert.deepEqual(writes, []);
  await open.click("autoMerge", "queue");
  answer(true);
  await flush();
  assert.deepEqual(writes, [{id:"pr", kind:"autoMerge", head:"head", base:"main", method:"queue"}]);
  await open.click("mergeForm", "queue");
  assert.equal(mergeConfirmationView(open.state).confirm, "Add to merge queue");
  await open.click("cancelCompose");
  assert.ok(!open.state.mergeVisible);
  assert.equal(writes.length, 1);
});

test("reviewers show standing verdicts and the platform's request entry points", async () => {
  const detail = {
    pr: { id: "pr", state: "open", author: "owner" },
    reviewers: [{ login: "reviewers", name: "Reviewers", isTeam: true }],
    reviews: [{ author: "ada", authorName: "Ada", state: "APPROVED" }],
  };
  const engine = async action => action === "detail" ? detail : null;
  const desktop = detailScreen("desktop", "conversation", false, engine);
  await desktop("pr");
  // The header's roster: Ada can be asked again, the pending team cannot.
  const roster = reviewerRoster(source(desktop.state).author, desktop.state.data.reviewers, desktop.state.data.reviews);
  assert.deepEqual(roster.map(person => [person.name, person.status, reviewerStatuses[person.status].ask]),
    [["Ada", "approved", true], ["Reviewers", "pending", false]]);
  const phone = detailScreen("mobile", "conversation", false, engine);
  await phone("pr");
  await phone.click("tab", "reviewers");
  assert.ok(shows(phone, "reviewers"));
  const list = reviewersView(phone.state);
  assert.deepEqual(list.rows.map(row => [row.person.name, row.status.label, row.status.ask]),
    [["Ada", "Approved", true], ["Reviewers", "Waiting on review", false]]);
  assert.equal(list.footer, "1 approved, 1 waiting");
});

test("Mac gutter ranges reach both review actions through the detail panel", async () => {
  const writes = [];
  const path = "a.rs";
  const patch = "@@ -4,3 +4,3 @@\n context\n-old\n+new\n end";
  const detail = {pr:{id:"pr", author:"person"}, preferences:{firstDetailTab:"files"},
    files:[{path, patch}], commits:[{sha:"first"}, {sha:"second"}], threads:[]};
  const open = detailScreen("desktop", "files", false, async (action, payload) => {
    if (action === "write") {
      writes.push(structuredClone(payload));
      if (payload.kind === "commitFiles") return detail.files;
      return true;
    }
    return action === "detail" ? detail : null;
  });
  await open("pr");
  const gutter = (side, number, shiftKey) => {
    const plus = {dataset:{value:side + ":" + number}};
    const row = {querySelector:() => plus};
    return open.dispatch("click", {shiftKey, target:{closest: selector =>
      selector === ".diff-row" ? row : selector === ".diff-number" ? {} : null}});
  };
  const type = (value) => open.dispatch("input", {target:{value,
    matches:selector => selector === "[data-write=line] textarea", form:{querySelectorAll:() => []}}});
  const submit = (write, fields) => {
    const form = {dataset:{write}, fields};
    return open.dispatch("submit", {preventDefault(){}, target:{closest:() => form}, submitter:{}});
  };
  const nativeFormData = globalThis.FormData;
  try {
    globalThis.FormData = class {
      constructor(form) { return new Map(Object.entries(form.fields)); }
    };
    await gutter("RIGHT", 6);
    await type("  Queued  ");
    const selected = await gutter("RIGHT", 4, true);
    assert.equal(composerHeading(open.slots("notes")[0].props.composer), "Comment on lines 4–6");
    assert.equal((selected.match(/class="diff-row [^"]* comment-selected"/g) || []).length, 3);
    assert.equal(await gutter("LEFT", 5, true), selected);
    const queued = await submit("line", {body:"  Queued  ", mode:"queue"});
    assert.deepEqual(open.slots("notes").map(slot => slot.props.pending.map(({comment}) => [comment.startLine, comment.line, comment.body])), [[[4, 6, "Queued"]]]);
    assert.equal(writes.length, 0);
    await gutter("LEFT", 5);
    await submit("line", {body:" Deleted ", mode:"send"});
    assert.deepEqual(writes[0], {kind:"inlineComment", id:"pr", path, side:"LEFT", line:5, body:"Deleted"});
    await open.click("compose", "review");
    await submit("review", {body:"Summary", event:"COMMENT"});
    assert.deepEqual(writes[1].comments, [{path, side:"RIGHT", startLine:4, line:6, body:"Queued"}]);
    const scoped = await open.dispatch("change", {target:{value:"first", dataset:{detailInput:"commit"}}});
    assert.doesNotMatch(scoped, /class="diff-comment"/);
  } finally {
    globalThis.FormData = nativeFormData;
  }
});

for (const platform of ["desktop", "mobile"]) {
  test(platform + " confirms Close and another author's draft transitions before writing", async () => {
    const writes = [];
    const prompts = [];
    let answer;
    const pr = {id:"pr", number:42, repo:"fixture/project", title:"Fixture", author:"Alice", state:"open", draft:false};
    let canUpdate = false;
    let deny = false;
    const open = detailScreen(platform, "conversation", false, async (action, payload) => {
      if (action === "write") {
        writes.push(payload);
        if (deny) throw new Error("GitHub returned 403: permission denied.");
        if (payload.kind === "close") pr.state = "closed";
        else pr.draft = payload.kind === "draft";
        return true;
      }
      return action === "detail" ? {pr, canUpdate, preferences:{confirmBeforeMerge:false}} : null;
    }, undefined, {
      loadPilot: () => ({
        confirmAction(options) {
          prompts.push(options);
          return new Promise(resolve => { answer = resolve; });
        },
      }),
    });
    const dismiss = async (button, title) => {
      assert.equal(prompts.at(-1).title, title);
      answer(button === "confirm");
      await new Promise(resolve => setImmediate(resolve));
    };
    await open(pr.id);
    assert.equal(find(open, "draft"), undefined);
    assert.ok(find(open, "close"));
    await open.click("close");
    assert.match(prompts.at(-1).description, /It can be reopened on GitHub/);
    assert.deepEqual(writes, []);
    await dismiss("cancel", "Close fixture/project #42?");
    assert.deepEqual(writes, []);
    canUpdate = true;
    await open.click("reload");
    assert.equal(find(open, "draft").title, "Convert to draft…");
    await open.click("draft");
    assert.match(prompts.at(-1).description, /Opened by Alice/);
    await dismiss("cancel", "Convert fixture/project #42 to a draft?");
    assert.deepEqual(writes, []);
    deny = true;
    await open.click("draft");
    await dismiss("confirm", "Convert fixture/project #42 to a draft?");
    assert.equal(pr.draft, false);
    assert.equal(open.state.message, "Error: GitHub returned 403: permission denied.");
    assert.deepEqual(writes.pop(), {id:pr.id, kind:"draft"});
    deny = false;
    await open.click("draft");
    await dismiss("confirm", "Convert fixture/project #42 to a draft?");
    assert.deepEqual(writes, [{id:pr.id, kind:"draft"}]);
    assert.equal(find(open, "ready").title, "Ready for review…");
    await open.click("ready");
    await dismiss("confirm", "Mark fixture/project #42 ready for review?");
    assert.deepEqual(writes[1], {id:pr.id, kind:"ready"});

    open.setViewerLogins(["ALICE"]);
    await open.click("reload");
    const promptsBeforeOwnAction = prompts.length;
    await open.click("draft");
    assert.deepEqual(writes[2], {id:pr.id, kind:"draft"});
    assert.equal(prompts.length, promptsBeforeOwnAction);
    canUpdate = false;
    deny = true;
    await open.click("reload");
    await open.click("close");
    await dismiss("confirm", "Close fixture/project #42?");
    assert.equal(pr.state, "open");
    assert.ok(find(open, "close"));
    assert.equal(open.state.message, "Error: GitHub returned 403: permission denied.");
    assert.equal(open.layout().messageHere, true);
    assert.deepEqual(writes[3], {id:pr.id, kind:"close"});
    deny = false;
    await open.click("close");
    await dismiss("confirm", "Close fixture/project #42?");
    assert.equal(pr.state, "closed");
    assert.equal(find(open, "close"), undefined);
    assert.deepEqual(writes[4], {id:pr.id, kind:"close"});
  });

  test(platform + " submits queued review notes and enforces the summary rule", async () => {
    const writes = [];
    const path = "a.rs";
    const anchor = {path, side:"RIGHT", line:5, body:"Queued question"};
    const pr = {id:"pr", viewerCanReview:true, author:"person", title:"Review", updatedSha:"head", baseRef:"main"};
    const detail = {pr, preferences:{firstDetailTab:"files"},
      files:[{path, patch:"@@ -5 +5 @@\n-old\n+new"}], threads:[]};
    const open = detailScreen(platform, "files", false, async (action, payload) => {
      if (action === "write") {
        writes.push(structuredClone(payload));
        return payload.event === "APPROVE" ? {queued:true} : true;
      }
      return action === "detail" ? detail : null;
    });
    const submit = (write, fields) => {
      const form = {dataset:{write}, fields};
      return open.dispatch("submit", {preventDefault(){}, target:{closest:() => form}, submitter:{}});
    };
    const queue = async () => {
      if (platform === "mobile") {
        await open.click("tab", "files");
        await open.click("file", path);
      }
      await open.click("inlineForm", "RIGHT:5");
      await submit("line", {body:anchor.body, mode:"queue"});
      if (platform === "mobile") {
        await open.click("backFiles");
        await open.click("backDetail");
      }
    };
    const nativeFormData = globalThis.FormData;
    try {
      globalThis.FormData = class {
        constructor(form) { return new Map(Object.entries(form.fields)); }
      };
      await open(pr.id);
      await open.click("compose", "REQUEST_CHANGES");
      await submit("review", {body:"  ", event:"REQUEST_CHANGES"});
      assert.equal(writes.length, 0);
      await open.click("cancelCompose");
      await queue();
      await open.click("compose", "APPROVE");
      assert.deepEqual(composerView(open.state).lines.map(line => line.body), ["Queued question"]);
      await submit("review", {body:"Approval note", event:"APPROVE"});
      assert.deepEqual(writes, [{
        id:pr.id, kind:"review", head:"head", base:"main",
        event:"APPROVE", body:"Approval note", comments:[anchor],
      }]);
      await queue();
      await open.click("compose", "REQUEST_CHANGES");
      if (platform === "desktop") {
        await submit("review", {body:"  ", event:"REQUEST_CHANGES"});
        assert.equal(writes.length, 1);
      }
      const body = platform === "desktop" ? "Please revise" : "";
      await submit("review", {body, event:"REQUEST_CHANGES"});
      assert.deepEqual(writes[1], {
        id:pr.id, kind:"review", head:"head", base:"main",
        event:"REQUEST_CHANGES", body, comments:[anchor],
      });
      assert.equal(writes.length, 2);
    } finally {
      globalThis.FormData = nativeFormData;
    }
  });

  test(platform + " counts unresolved threads per file, including an outdated anchor", async () => {
    const patch = "@@ -1 +1 @@\n-old\n+new";
    const files = ["mixed.js", "resolved.js", "clear.js"].map(path => ({path, status:"modified", patch}));
    const threads = [
      {id:"open", path:"mixed.js", line:1, side:"RIGHT"},
      {id:"outdated", path:"mixed.js", outdated:true},
      {id:"resolved-mixed", path:"mixed.js", line:1, side:"LEFT", resolved:true},
      {id:"resolved-solo", path:"resolved.js", line:1, side:"RIGHT", resolved:true},
      {id:"without-path", line:1},
    ];
    const open = detailScreen(platform, "files", false, async action => action === "detail" ? {
      pr:{id:"p",author:"a"}, preferences:{firstDetailTab:"files"}, files, threads,
    } : null);
    await open("p");
    await open.click("tab", "files");
    assert.deepEqual([...fileListView(open.state).info.unresolved], [["mixed.js", 2]]);
  });

  test(platform + " distinguishes the file limit from a failed or pending list", async () => {
    const files = Array.from({length:300}, (_, index) => ({path:`file-${index}.bin`,status:"modified",binary:true}));
    const cases = {
      capped: {count:352,files},
      partial: {count:352,files:files.slice(0,4)},
      exact: {count:300,files},
      cached: {count:352,files,error:"The file request timed out."},
      failed: {count:352,files:null,error:"The file request timed out."},
      pending: {count:352,files:[]},
      empty: {count:0,files:[]},
    };
    const open = detailScreen(platform, "files", false, async (action, {id}) => {
      if (action !== "detail") return null;
      const current = cases[id];
      return {pr:{id,changedFiles:current.count}, preferences:{firstDetailTab:"files"},
        files:current.files, errors:current.error ? {files:current.error} : {}};
    });
    const showFiles = async (id) => {
      await open(id);
      await open.click("tab", "files");
      if (platform === "mobile" && cases[id].files?.length) await open.click("backFiles");
      return open;
    };
    assert.equal(filesNoticeFor(await showFiles("capped")).text, "Showing 300 of 352 changed files.");
    assert.equal(filesNoticeFor(await showFiles("partial")).text, "Showing 4 of 352 changed files.");
    assert.equal(filesNoticeFor(await showFiles("exact")), undefined);
    assert.deepEqual(filesNoticeFor(await showFiles("cached")),
      {error: "The file request timed out.", text: "Showing 300 previously loaded files."});
    assert.deepEqual(emptyFileList((await showFiles("failed")).state),
      {error: true, text: "Couldn’t load the file list. The file request timed out.", retry: true});
    assert.deepEqual(emptyFileList((await showFiles("pending")).state), {text: "GitHub hasn’t produced this diff yet.", retry: true});
    assert.equal(emptyFileList((await showFiles("empty")).state).text, "No file changes.");
  });

  test(platform + " offers browser access for a binary file without a text diff", async () => {
    const calls = [];
    const url = "https://example.test/project/pull/17";
    const file = {path:"archive.bin", binary:true, status:"modified", additions:1,
      patch:"@@ -1 +1 @@\n-old\n+new"};
    const open = detailScreen(platform, "files", false, async (action, payload) => {
      calls.push([action, payload]);
      if (action === "detail") return {pr:{id:"p",url}, preferences:{firstDetailTab:"files"}, files:[file]};
      return null;
    });
    await open("p");
    await open.click("tab", "files");
    const body = await open.click("file", file.path);
    assert.match(body, /class="binary-diff"/);
    assert.doesNotMatch(body, /class="diff-row|data-detail="fileContents"/);
    const desktop = platform === "desktop";
    assert.match(body, desktop ? /<h4>Binary file<\/h4>/ : /<h4>No diff to show<\/h4>/);
    await open.click(desktop ? "browseFiles" : "browse");
    assert.deepEqual(calls.at(-1), desktop ? ["openURL", {url:url + "/files"}] : ["openBrowser", {id:"p"}]);
  });

  test(platform + " keeps outdated comments reachable and hides other files' threads", async () => {
    const thread = (id, path, resolved) => ({id, path, resolved, line:null, outdated:true,
      comments:[{author:"reviewer", body:"Check the old line", diffHunk:"-<old>"}]});
    const threads = [thread("one", "a.rs", false), thread("two", "a.rs", true), thread("other", "b.rs", false)];
    const open = detailScreen(platform, "files", false, async action => action === "detail" ? {
      pr:{id:"p",author:"a"}, preferences:{firstDetailTab:"files"}, files:[{path:"a.rs", patch:"@@ -1 +1 @@\n context"}], threads,
    } : null);
    await open("p");
    await open.click("tab", "files");
    let view = await open.click("file", "a.rs");
    if (platform === "mobile") {
      assert.deepEqual([outdatedSummary(open.state, "a.rs").title, outdatedSummary(open.state, "a.rs").unresolved],
        ["2 comments on changed code", 1]);
      assert.doesNotMatch(view, /Changed since commented|Check the old line/);
      assert.deepEqual(open.slots("outdated"), []);
      await open.click("outdated");
      assert.deepEqual(outdatedSheet(open).map(thread => [thread.id, thread.resolved]), [["one", false], ["two", true]]);
    } else {
      // The strip's cards (DiffOutdatedStrip) are Vue; this is what it is given.
      const [{props}] = open.slots("outdated");
      assert.deepEqual([props.open, props.summary.title, props.summary.unresolved], [true, "2 comments on code that has since changed", 1]);
      assert.deepEqual(props.summary.threads.map(thread => [thread.id, thread.comments[0].diffHunk]), [["one", "-<old>"], ["two", "-<old>"]]);
    }
  });
}

test("the Mac comment badge opens the outdated strip only when no intact unresolved anchor can be reached", async () => {
  const path = "a.js";
  const threads = [
    {id:"lost", path, line:null, outdated:true, comments:[{body:"Old code"}]},
    {id:"intact", path, line:2, side:"RIGHT", comments:[{body:"Current code"}]},
  ];
  const open = detailScreen("desktop", "files", false, async action => action === "detail" ? {
    pr:{id:"p"}, preferences:{firstDetailTab:"files"},
    files:[{path, patch:"@@ -1 +1,2 @@\n-old\n+new\n+current"}], threads,
  } : null);
  const stripOpen = () => open.slots("outdated")[0].props.open;
  await open("p");
  assert.equal(stripOpen(), true);
  await open.dispatch("toggle", {target:{isConnected:true, dataset:{outdatedPath:path}, open:false}});
  await open.click("fileComments", path);
  assert.equal(stripOpen(), false);
  threads[1].resolved = true;
  await open.click("fileComments", path);
  assert.equal(stripOpen(), true);
});

for (const platform of ["desktop", "mobile"]) {
  test(platform + " saves diff controls as device preferences across PRs", async () => {
    const changes = [];
    const path = "config.js";
    const preferences = {firstDetailTab:"files", diffFontSize:platform === "mobile" ? 8 : 20, wrapLongLines:false};
    const open = detailScreen(platform, "files", false, async (action, payload) => {
      if (action === "saveSettings") {
        changes.push(payload.preferences);
        Object.assign(preferences, payload.preferences);
        return {preferences};
      }
      return action === "detail" ? {pr:{id:payload.id, author:"owner"}, files:[{path, patch:"@@ -1 +1 @@\n-const retry = false\n+const retry = true"}], preferences} : null;
    });
    await open("one");
    await open.click("tab", "files");
    assert.match(await open.click("file", path), /class="syntax-keyword">const/);
    const wrapped = await open.click("wrap");
    assert.match(wrapped, /class="patch unified wrap"/);
    await open.click("codeSize", platform === "mobile" ? "-1" : "1");
    await open.click("whitespace");
    await open.click("split");
    if (platform === "desktop") {
      assert.equal(toolFor(open, path, "syntaxHighlighting").pressed, true);
      const plain = await open.click("syntaxHighlighting");
      assert.equal(toolFor(open, path, "syntaxHighlighting").pressed, false);
      assert.doesNotMatch(plain, /class="syntax-keyword"/);
    }
    assert.deepEqual(changes, [{wrapLongLines:true}, {diffFontSize:platform === "mobile" ? 8 : 20},
      {showWhitespaceChanges:false}, ...(platform === "mobile" ? [] : [{diffLayout:"split"}, {syntaxHighlightingEnabled:false}])]);
    await open("two");
    await open.click("tab", "files");
    const reopened = await open.click("file", path);
    assert.match(reopened, platform === "mobile" ? /class="patch unified wrap"/ : /class="patch split wrap"/);
    if (platform === "desktop") assert.doesNotMatch(reopened, /class="syntax-keyword"/);
  });
}

for (const platform of ["desktop", "mobile"]) {
  test(platform + " retries the failed file belonging to the clicked control", async () => {
    const calls = [];
    const pr = {id:"p", updatedSha:"sha", baseRef:"main", author:"person"};
    const files = [{path:"a.rs",patch:"@@ -1 +1 @@\n unchanged"},
      {path:"b.rs",patch:null,additions:1,deletions:1}, {path:"else.rs",patch:null,additions:1}];
    const open = detailScreen(platform, "files", false, async (action, payload) => {
      if (action === "rebuiltPatch") {
        calls.push(payload);
        if (calls.length === 1) throw new Error("Connection lost");
        return {patch:"@@ -19 +19 @@\n-old\n+rebuilt"};
      }
      return action === "detail" ? {pr, files, preferences:{firstDetailTab:"files"}} : null;
    });
    await open("p");
    if (platform === "mobile") await open.click("tab", "files");
    assert.deepEqual(calls, []);
    const error = await open.click("file", "b.rs");
    assert.match(error, /Connection lost.*data-detail="retryPatch" data-value="b.rs"/);
    await open.click("file", "a.rs");
    assert.match(await open.click("retryPatch", "b.rs"), /data-value="RIGHT:19"/);
    assert.match(open.html(), /rebuilt/);
    assert.deepEqual(calls, Array.from({length:2}, () => ({id:"p", path:"b.rs", headSha:"sha", baseRef:"main"})));
  });
}

test("iPhone tapping code in an adjacent diff file opens the comment on that file", async () => {
  const first = "first.js";
  const second = "second.js";
  const open = detailScreen("mobile", "ticket", false, async (action, {id}) => action === "detail" ? {
    pr: {id, title: "Review", state: "open"},
    files: [first, second].map(path => ({path, patch:`@@ -0,0 +1 @@\n+// ${path}`})),
  } : null);
  await open("review");
  await open.click("tab", "files");
  await open.click("file", first);
  const html = await open.dispatch("click", {target:{closest: selector => {
    if (selector === "[data-stream-file]") return {dataset:{streamFile:second}};
    if (selector === ".diff-row") return {querySelector: () => ({dataset:{value:"RIGHT:1"}})};
    return null;
  }}});
  assert.equal(open.phoneRoute().path, second);
  assert.deepEqual([open.slots("notes")[0].props.sheet.code, open.slots("notes")[0].props.sheet.kind], ["// second.js", "added"]);
});

test("iPhone shows resolved comment content inside the sheet and keeps its diff card folded", async () => {
  const path = "example.js";
  const open = detailScreen("mobile", "ticket", false, async (action, {id}) => action === "detail" ? {
    pr: {id, title: "Review", state: "open"},
    files: [{path, patch:"@@ -0,0 +1 @@\n+const example = 1;"}],
    threads: [{id:"resolved", path, side:"RIGHT", line:1, resolved:true, comments:[{body:"Fixed in the next commit."}]}],
  } : null);
  await open("review");
  await open.click("tab", "files");
  await open.click("file", path);
  await open.click("inlineForm", "RIGHT:1");
  // The diff's card stays folded (expanded: false); the sheet lists the thread, which DiffPhoneSheet draws open.
  const [{props}] = open.slots("notes");
  assert.deepEqual(props.existing.map(entry => [entry.thread.id, entry.expanded]), [["resolved", false]]);
  assert.deepEqual(props.sheet.threads.map(thread => thread.comments[0].body), ["Fixed in the next commit."]);
});

test("iPhone shows a refused thread write inside the changed-code sheet", async () => {
  const reason = "Only maintainers can resolve this thread.";
  const open = detailScreen("mobile", "files", false, async action => {
    if (action === "write") throw reason;
    if (action !== "detail") return null;
    return {
      pr: {id: "pr", state: "open"},
      files: [{path: "example.js", patch: "@@ -1 +1 @@\n-old\n+new"}],
      threads: [{id: "old-thread", path: "example.js", outdated: true, comments: [{body: "Earlier comment."}]}],
    };
  });
  await open("pr");
  await open.click("tab", "files");
  await open.click("file", "example.js");
  await open.click("outdated");
  assert.equal(open.state.outdatedSheetPath, "example.js");
  await open.click("resolveThread", "old-thread");
  // The sheet shows the refusal; the line under the header stays quiet behind it.
  assert.equal(open.state.message, reason);
  assert.equal(open.layout().messageHere, false);
});

test("iPhone Next comment cycles distinct sides in reading order and skips queued or outdated threads", async () => {
  const path = "a.rs";
  const thread = (id, side, line) => ({id, path, side, line, comments:[]});
  const open = detailScreen("mobile", "files", false, async action => action === "detail" ? {
    pr:{id:"p"}, files:[{path, patch:"@@ -3,2 +3,2 @@\n before\n-old\n+new"}],
    threads:[thread("first","LEFT",4), thread("second","LEFT",4), thread("third","RIGHT",4), thread("gone","RIGHT",null)],
  } : null);
  await open("p");
  await open.click("tab", "files");
  await open.click("file", path);
  assert.ok(navigation(open).controls.some(control => control.action === "nextComment"));
  const anchors = open.slots("notes").flatMap(slot => slot.props.existing.map(entry => entry.anchor)).filter(Boolean);
  assert.deepEqual(anchors, ["LEFT:4","RIGHT:4"]);
  const visited = [];
  open.queryAll(() => anchors.map(anchor => ({dataset:{threadAnchor:anchor},scrollIntoView(){visited.push(anchor);}})));
  for (let i=0;i<3;i++) await open.click("nextComment");
  assert.deepEqual(visited, ["LEFT:4","RIGHT:4","LEFT:4"]);
  await open.click("foldFile");
  assert.ok(!navigation(open).controls.some(control => control.action === "nextComment"));
});

test("deleted files and diffs over 1500 changed lines start folded; the boundary stays open", async () => {
  const files = [["gone","removed",1], ["large","modified",1501], ["limit","modified",1500]].map(([path,status,additions]) =>
    ({path, status, additions, deletions:0, patch:"@@ -1 +1 @@\n context"}));
  const open = detailScreen("desktop", "files", false, async action =>
    action === "detail" ? {pr:{id:"p"}, files, preferences:{firstDetailTab:"files"}} : null);
  assert.match(await open("p"), /Deleted file/);
  assert.doesNotMatch(open.html(), /aria-label="File diff"/);
  assert.match(await open.click("file","limit"), /aria-label="File diff"/);
  assert.match(await open.click("file","large"), /Large diff — 1,501 changed lines/);
  assert.match(await open.click("foldFile"), /aria-label="File diff"/);
  await open.click("file","limit");
  assert.match(await open.click("file","large"), /aria-label="File diff"/);
});

for (const platform of ["desktop", "mobile"]) {
  test(platform + " shows the linked Dependabot banner beneath the header even on the Linear tab", async () => {
    const alerts = [{severity:"low",package:"qs",url:"https://git.example.test/team/repo/security/dependabot/1"}];
    const open = detailScreen(platform, "ticket", false, async (action, {id}) => action === "cachedDetail" ? null : ({
      pr: {id, title:"Update dependencies", number:7}, preferences:{firstDetailTab:"ticket"},
      linear: {title:"Upgrade issue"}, securityAlerts:alerts,
    }));
    await open("first");
    assert.deepEqual(securityBannerView(open.state),
      {severity:"low", single:true, count:1, names:"qs", href:"https://git.example.test/team/repo/security/dependabot/1"});
    assert.ok(open.sections().indexOf("banners") < open.sections().indexOf("ticket"));
    alerts.push({severity:"critical",package:"other",url:alerts[0].url},{severity:"low",package:"qs",url:alerts[0].url});
    await open("second");
    assert.deepEqual(securityBannerView(open.state),
      {severity:"critical", single:false, count:3, names:"qs and other", href:"https://git.example.test/team/repo/security/dependabot"});
  });
}


const failureFixtures = JSON.parse(readFileSync(new URL("./fixtures/check-log.json", import.meta.url), "utf8"));

for (const [platform, index] of [["desktop", 0], ["mobile", 1]]) {
  test(platform + " uses the CI excerpt fixture and keeps the run link and copy scoped to it", async () => {
    const {name, headline, category, excerpt, stepName} = failureFixtures[index];
    const url = "https://ci.example.test/example/project/runs/42";
    const calls = [];
    const pr = {id: "failure", title: "Failing fixture", checks: "failure", updatedSha: "head", baseRef: "main"};
    const open = detailScreen(platform, "checks", false, async (action, payload) => {
      if (action === "detail") return {pr, preferences: {firstDetailTab: "checks"},
        reviews: [{id: "review", state: "changes_requested", author: "reviewer", body: "Revise the check"}],
        checks: [
          {id: "other", name: "Passing", state: "success", workflow: "Other"},
          {id: "run", name, state: "failure", workflow: "CI", url, startedAt: "2026-01-01T00:00:00Z", completedAt: "2026-01-01T00:01:00Z"},
        ]};
      if (action === "cachedDetail" || action.startsWith("detail")) return null;
      calls.push([action, payload]);
      return [{checkId: "run", checkName: name, headline, category, excerpt, stepName, logUrl: url}];
    });
    await open("failure");
    const phone = platform === "mobile";
    // Until the report lands the card says it is reading the logs.
    if (phone) assert.equal(failuresView({ ...open.state, failures: { loading: true } }).reading, true);
    else assert.equal(checksView(open.state).groups[0][1][0].pending, true);
    await new Promise(resolve => setImmediate(resolve));
    const tabbed = await open.click("tab", phone ? "conversation" : "checks");
    const seen = tabbed;
    if (phone) {
      const [row] = failuresView(open.state).rows;
      assert.deepEqual([row.report.headline, row.report.category, row.report.logUrl], [headline, category, url]);
    } else {
      const row = checkRows(open).find(item => item.item.id === "run");
      assert.deepEqual([row.report.headline, row.report.category, row.logUrl, row.pending, row.shown],
        [headline, category, url, false, true]);
    }
    if (phone) {
      assert.deepEqual([conversation(open).phoneFailures, conversation(open).pinned.length], [true, 1]);
      assert.equal(failuresView(open.state).summary, "1 failing, 1 passed");
      assert.equal(failuresView(open.state).rows[0].opened, false);
    } else {
      const view = checksView(open.state);
      assert.equal(view.counts, "1 failing · 1 passing");
      assert.deepEqual(view.groups.map(([title]) => title), ["CI", "Other"]);
      const row = checkRows(open).find(item => item.item.id === "run");
      assert.deepEqual([row.report.stepName, row.duration.text, row.excerpt], [stepName, "1m 0s", excerpt.join("\n")]);
    }
    const toggled = await open.click("toggleFailure", "run");
    assert.doesNotMatch(toggled, /<pre class="check-log">/);
    if (phone) assert.equal(failuresView(open.state).rows[0].opened, true);
    if (!phone) assert.equal(checkRows(open).find(item => item.item.id === "run").shown, false);
    await open.click("copyFailure", "run");
    if (phone) {
      await open.click("tab", "checks");
      assert.ok(shows(open, "checks"));
    }
    assert.deepEqual(calls, [
      ["fileFailures", {id: "failure", headSha: "head", baseRef: "main"}],
      ["copyText", {text: excerpt.join("\n")}],
    ]);
  });
}

for (const platform of ["desktop", "mobile"]) {
  test(platform + " rank disclosure reads the ordered rules from the ranked payload", async () => {
    const ranked = {
      reason: "Short inbox reason",
      rankExplanation: [
        "Needs my review: your review is requested.",
        "Rule 3: you have not reviewed it yet and 5 hours have passed, over the 4h review budget.",
        "Label “<urgent>” is marked urgent — promoted above every tier.",
        "Waiting 5 hours; within the same 4-hour waiting band, 20 lines changed goes ahead of larger PRs.",
      ],
    };
    const open = detailScreen(platform, "conversation", false, async (action, {id}) =>
      action === "detail" ? {pr:{id, title:"Fixture"}, ranked} : null);
    await open("example");
    // The header's disclosure (a Vue section) lists these lines; Vue escapes the "<urgent>" label itself.
    assert.deepEqual(rankLines(source(open.state)), ranked.rankExplanation);
    assert.deepEqual(rankLines({reason: "Short inbox reason"}), ["Short inbox reason"]);
    assert.deepEqual(rankLines({}), []);
  });
}

for (const platform of ["desktop", "mobile"]) {
  test(platform + " pins a standing request and its replies ahead of the chronological Conversation", async () => {
    const fixture = JSON.parse(readFileSync(new URL("./fixtures/conversation.json", import.meta.url), "utf8"));
    const open = detailScreen(platform, "conversation", false, async action => action === "detail" ? fixture : null);
    await open(fixture.pr.id, fixture.pr);
    const view = conversation(open);
    // The Conversation section renders these in order (blockers, then the timeline); the browser
    // contract checks the markup.
    const [request] = view.pinned;
    assert.equal(view.pinned.length, 1);
    assert.match(request.review.body, /input marker/);
    assert.deepEqual(request.own.map(thread => [thread.id, thread.resolved]), [["own-open", false], ["own-closed", true]]);
    assert.deepEqual(request.replies.map(reply => reply.body.split("\n\n").at(-1)), ["First answer marker.", "Second answer marker."]);
    assert.deepEqual(view.pending.map(thread => thread.id), ["independent"]);
    assert.deepEqual(view.groups.map(([file, list]) => [file, list.map(thread => thread.id)]), [["other.ts", ["independent"]]]);
    assert.equal(view.settled.length, 0, "a pinned request's resolved thread stays out of the timeline");

    const kinds = platform === "mobile" ? "comment" : "opening";
    const shown = view.timeline.map(({ kind, item, row }) => kind === "commits" ? row.commits.map(commit => commit.subject).join("|")
      : kind === "event" ? row.text : kind === "review" ? "review:approved" : item.body.split("\n\n").at(-1));
    assert.equal(view.timeline.length, 10);
    assert.deepEqual(shown, ["Earlier quote stays chronological.", "Bot verdict marker.", "First commit marker.|Second commit marker.",
      "Unrelated comment marker.", "added", "Withdrawn request marker.", "converted this pull request to draft", "Later commit marker.",
      // iPhone shows a textless review as a comment row with a verdict phrase; Mac draws one
      // line, "approved these changes".
      platform === "mobile" ? "" : "review:approved", "Later neutral review marker."]);
    assert.equal(view.timeline[0].kind, kinds);
    assert.equal(view.timeline[4].row.label.name, "label-marker");
    assert.equal(view.timeline[7].row.commits[0].sha, "99aaff0");
    assert.equal(view.timeline[2].row.commits.length, 2);
  });
}

test("the conversation shows before the files and ticket, which load on their own", async () => {
  const later = {};
  const calls = [];
  const open = detailScreen("desktop", "files", false, async (action, { id }) => {
    calls.push(action);
    if (action === "cachedDetail") return null;
    if (action === "detail") return {
      pr: { id, title: "Split", changedFiles: 1, updatedSha: "abc", baseRef: "main" }, body: "Body",
      preferences: { firstDetailTab: "files" }, files: null, filesPending: true, ticketPending: true,
    };
    return new Promise(resolve => { later[action] = resolve; });
  });
  await open("split", { title: "Split", updatedSha: "abc", baseRef: "main" });
  assert.equal(emptyFileList(open.state).text, "Loading files…");
  assert.deepEqual(calls.filter(action => action !== "cachedDetail"), ["detailFiles", "detailTicket", "detail"],
    "files and the ticket start with the conversation, not after it");
  later.detailFiles([{ path: "src/one.rs", additions: 1, deletions: 0 }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(listed(open), ["src/one.rs"]);
});

test("the Linear tab says loading from the cached detail on, and a refresh keeps the ticket", async () => {
  let resolveTicket;
  const pending = { pr: { id: "linked", title: "T" }, preferences: { firstDetailTab: "ticket" }, linear: null, ticketPending: true };
  const open = detailScreen("desktop", "ticket", false, async (action) => {
    if (action === "cachedDetail" || action === "detail") return structuredClone(pending);
    if (action === "detailTicket") return new Promise(resolve => { resolveTicket = resolve; });
    return null;
  });
  // DetailTicket draws the ticket view from this snapshot of the state.
  const snapshot = () => ticketSnapshot(open.state);
  await open("linked", { title: "T", ticketUrl: "https://linear.app/x/issue/A-1" });
  assert.ok(shows(open, "ticket"));
  assert.equal(snapshot().pending, true);
  resolveTicket({ title: "A linked issue" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(snapshot().issue.title, "A linked issue");
  await open.click("reload");
  assert.equal(snapshot().pending, true);
  assert.equal(snapshot().issue.title, "A linked issue");
  resolveTicket({ title: "Updated issue" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(snapshot().pending, false);
  assert.equal(snapshot().issue.title, "Updated issue");
});

test("the Mac tab row, Linear included when a ticket is likely, shows before the detail arrives", async () => {
  const open = detailScreen("desktop", "ticket", false, async (action) => action === "detail" ? new Promise(() => {}) : null);
  open("pending", { title: "APP-8 fix", ticketExpected: true, changedFiles: 2, viewerDidAuthor: false });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(tabEntries(open.state).map(tab => tab.title), ["Linear", "Conversation", "Files (2)", "Checks"]);
  assert.deepEqual(open.sections(), ["header", "banners", "actionBar", "tabs", "ticket"]);
  assert.deepEqual([bar(open).approve.action, bar(open).main.title, bar(open).merge.label], ["approve", "Submit review", "Merge"]);
});

for (const platform of ["desktop", "mobile"]) {
  test(platform + " confirms the native stack scope with ordinary confirmation off", async () => {
    const stack = {id:"stack",base:"main",pulls:[
      {number:7,title:"Base <change>",head:"base-head"}, {number:9,title:"Selected",head:"head"},
    ]};
    const writes = [];
    const open = detailScreen(platform, "conversation", false, async (action, payload) => {
      if (action === "mergePreview") return {stack, queue:true};
      if (action === "settings") return {preferences:{confirmBeforeMerge:false}};
      if (action === "write") writes.push(payload);
      if (action === "detail") return {pr:{id:"pr",number:9,state:"open",updatedSha:"head",baseRef:"feature",
        mine:true, stackPosition:2, stackBase:{id:"base",number:7}, nativeStack:{position:2,size:2},
        mergeQueueEnabled:true, mergeStatus:{final:false,reasons:[]}}, mergeMethods:["squash"]};
    });
    await open("pr");
    assert.equal(find(open, "openPR", "base")?.title ?? (platform === "mobile" ? verdictRows(open).find(row => row.kind === "merge")?.link?.value ?? "Open base PR #7" : undefined), "Open base PR #7");
    if (platform === "mobile") assert.equal(overview(open).verdict.link.value, "Open base PR #7");
    await open.click("mergeForm");
    assert.deepEqual(mergeConfirmationView(open.state).stack.pulls.map(pull => `#${pull.number} ${pull.title}`),
      ["#7 Base <change>", "#9 Selected"]);
    assert.equal(mergeConfirmationView(open.state).confirm, "Add to merge queue");
    assert.deepEqual(writes, []);
    const original = globalThis.FormData;
    try {
      globalThis.FormData = class { constructor() { return new Map(); } };
      const form = {dataset:{write:"merge"}};
      await open.dispatch("submit", {preventDefault() {}, target:{closest:() => form}, submitter:{}});
      assert.deepEqual(writes, [{id:"pr",kind:"merge",method:"queue",head:"head",base:"feature",stack,queue:true,bypassReasons:undefined}]);
    } finally {
      globalThis.FormData = original;
    }
  });
}

test("merge failures stay visible on both platforms and leave retry available", async () => {
  for (const platform of ["desktop", "mobile"]) {
    const open = detailScreen(platform, "conversation", false, async action => action === "detail" ? {
      pr:{id:"pr",state:"open",mergeStatus:{final:false,reasons:[]},
        mergeRequest:{status:"failed",message:"Required check failed"}}, mergeMethods:["squash"],
    } : null);
    const markup = await open("pr");
    // The Mac action bar shows the failure beside Merge; the phone shows it in the verdict.
    if (platform === "desktop") assert.equal(bar(open).reason, "Merge failed — Required check failed");
    else assert.equal(verdictRows(open).find(row => row.kind === "merge").value, "Merge failed — Required check failed");
    assert.ok(find(open, "mergeForm"));
  }
});

for (const platform of ["desktop", "mobile"]) {
  test(platform + " reopens a re-review on its two changed files and restores all twenty", async () => {
    const files = Array.from({length:20}, (_, i) => ({path:`part-${i}.js`, patch:"@@ -1 +1 @@\n-old\n+new"}));
    const requests = [];
    const open = detailScreen(platform, "conversation", false, async (action, payload) => {
      if (action === "write") {
        requests.push(payload);
        return files.slice(-2);
      }
      if (action === "detail") return {
        pr:{id:"p", updatedSha:"new", lastReviewedSha:"old", rerequested:true},
        files, preferences:{firstDetailTab:"conversation"},
      };
    });
    await open("p");
    assert.deepEqual(requests, [{id:"p", kind:"reviewChanges", reviewed:"old", head:"new"}]);
    assert.equal(scopeBanner(open.state).review, true);
    assert.deepEqual(listed(open), ["part-18.js", "part-19.js"]);
    await open.click("fullDiff");
    assert.equal(listed(open).length, 20);
    assert.equal(scopeBanner(open.state), undefined);
    assert.equal(requests.length, 1);
  });
}

test("iPhone file-list Done opens bookmarks and then returns to the pull request", async () => {
  const open = detailScreen("mobile", "conversation", false, async action => action === "detail" ? {
    pr:{id:"p"}, files:[{path:"marked.js"}, {path:"unmarked.js"}], bookmarks:["marked.js"],
  } : null);
  await open("p");
  await open.click("tab", "files");
  await open.click("backFiles");
  assert.deepEqual(fileStepperView(open.state), {done: {title: "Opens bookmarked files"}});
  const bookmarked = await open.click("finishFiles");
  assert.equal(navigation(open).name, "1 bookmarked");
  assert.deepEqual(listed(open), ["marked.js"]);
  const home = await open.click("finishFiles");
  assert.ok(shows(open, "phoneOverview"));
  assert.doesNotMatch(home, /data-detail="finishFiles"/);
});

test("iPhone re-review Done only considers bookmarks in the comparison", async () => {
  const outside = {path:"outside.js"};
  const inside = {path:"inside.js"};
  for (const bookmarks of [[outside.path], [outside.path, inside.path]]) {
    const open = detailScreen("mobile", "conversation", false, async action => {
      if (action === "write") return [inside];
      if (action === "detail") return {
        pr:{id:"p", updatedSha:"new", lastReviewedSha:"old", rerequested:true},
        files:[outside, inside], bookmarks,
      };
    });
    await open("p");
    assert.equal(reviewingChanges(open.state), true);
    assert.ok(fileStepperView(open.state).done);
    const finished = await open.click("finishFiles");
    if (bookmarks.includes(inside.path)) {
      assert.equal(navigation(open).name, "1 bookmarked");
      assert.deepEqual(listed(open), ["inside.js"]);
      await open.click("finishFiles");
      assert.ok(shows(open, "phoneOverview"));
    } else {
      assert.ok(shows(open, "phoneOverview"));
    }
  }
});

test("an unavailable comparison opens the full diff and explains the fallback", async () => {
  const open = detailScreen("desktop", "conversation", false, async action => {
    if (action === "write") throw new Error("Reviewed commit is unavailable");
    if (action === "detail") return {
      pr:{id:"p", updatedSha:"new", lastReviewedSha:"old", rerequested:true},
      files:[{path:"full.js"}], preferences:{firstDetailTab:"conversation"},
    };
  });
  await open("p");
  assert.match(open.state.scopeNotice, /Showing the full diff/);
  assert.deepEqual(listed(open), ["full.js"]);
  assert.equal(scopeBanner(open.state).review, undefined);
});

test("a late review comparison cannot replace a different PR", async () => {
  let finish;
  let started;
  const waiting = new Promise(resolve => { started = resolve; });
  const open = detailScreen("desktop", "files", false, async (action, {id}) => {
    if (action === "write") {
      started();
      return new Promise(resolve => { finish = resolve; });
    }
    if (action === "detail") return {
      pr:{id, updatedSha:"new", lastReviewedSha:id === "first" ? "old" : "new", rerequested:true},
      files:[{path:`${id}.js`}], preferences:{firstDetailTab:"files"},
    };
  });
  const first = open("first");
  await waiting;
  await open("second");
  finish([{path:"stale.js"}]);
  await first;
  assert.match(open.html(), /second\.js/);
  assert.doesNotMatch(open.html(), /stale\.js|data-detail="fullDiff"/);
});

test("editing a cached diff cancels the automatic comparison without losing the draft", async () => {
  for (const editingBeforeDetail of [true, false]) {
    const detail = {
      pr:{id:"p", updatedSha:"new", lastReviewedSha:"old", rerequested:true},
      files:[{path:"a.js", patch:"@@ -1 +1 @@\n-old\n+new"}],
      preferences:{firstDetailTab:"files"},
    };
    const live = Promise.withResolvers();
    const comparison = Promise.withResolvers();
    let comparisons = 0;
    const open = detailScreen("desktop", "files", false, async action => {
      if (action === "cachedDetail") return detail;
      if (action === "detail") return live.promise;
      if (action === "write") { comparisons++; return comparison.promise; }
    });
    const opening = open("p");
    await new Promise(resolve => setImmediate(resolve));
    if (!editingBeforeDetail) {
      live.resolve(detail);
      await new Promise(resolve => setImmediate(resolve));
    }
    await open.click("inlineForm", "RIGHT:1");
    await open.dispatch("input", {target:{
      matches: selector => selector === "[data-write=line] textarea",
      value:"Keep this draft", form:{querySelectorAll: () => []},
    }});
    live.resolve(detail);
    comparison.resolve([]);
    const html = await opening;
    assert.equal(open.slots("notes")[0].props.composer.body, "Keep this draft");
    assert.doesNotMatch(html, /data-detail="fullDiff"/);
    assert.equal(comparisons, editingBeforeDetail ? 0 : 1);
  }
});

test("iPhone follows new heads in the active review comparison and respects Show full diff", async () => {
  let head = "one";
  const row = () => ({updatedSha:head, baseRef:"main"});
  const requests = [];
  const file = path => ({path, patch:"@@ -1 +1 @@\n-old\n+new"});
  const open = detailScreen("mobile", "conversation", false, async (action, payload) => {
    if (action === "detail") return {
      pr:{id:"p", ...row(), rerequested:true, lastReviewedSha:"reviewed"},
      files:["edited.js","other.js"].map(file),
    };
    if (action === "write") {
      requests.push(payload.head);
      if (payload.head === "rewritten") throw new Error("Comparison unavailable");
      return [file("edited.js")];
    }
  });
  await open("p", row());
  await open.click("file", "edited.js");
  head = "two";
  await open("p", row());
  assert.equal(reviewingChanges(open.state), true);
  assert.equal(open.phoneRoute().path, "edited.js");
  assert.equal(open.phoneRoute().commit, "reviewed...two");
  await open.click("fullDiff");
  head = "three";
  await open("p", row());
  assert.equal(open.phoneRoute().commit, undefined);
  assert.deepEqual(requests, ["one","two"]);
  await open.click("backFiles");
  await open.dispatch("change", {target:{dataset:{detailInput:"commit"}, value:"reviewed...three"}});
  head = "rewritten";
  await open("p", row());
  assert.match(open.state.scopeNotice, /Showing the full diff/);
  assert.equal(open.phoneRoute().commit, undefined);
  assert.deepEqual(requests, ["one","two","three","rewritten"]);
});

test("a second iPhone push keeps the original comparison while the first push loads", async () => {
  let head = "one";
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const row = () => ({updatedSha:head, baseRef:"main"});
  const file = path => ({path, patch:"@@ -1 +1 @@\n-a\n+b"});
  const open = detailScreen("mobile", "files", false, async (action, {head:requestedHead}) => {
    if (action === "cachedDetail" || action === "detail") return {
      pr:{id:"p", ...row(), rerequested:true, lastReviewedSha:"old"}, files:[file("full.js")],
    };
    if (action === "write" && requestedHead === "two") {
      started.resolve();
      return pending.promise;
    }
    if (action === "write") return [file(requestedHead + ".js")];
  });
  await open("p", row());
  head = "two";
  const firstPush = open("p", row());
  await started.promise;
  assert.equal(open.layout().files.comparing, true);
  assert.doesNotMatch(open.html(), /full\.js/);
  head = "three";
  await open("p", row());
  pending.resolve([file("two.js")]);
  await firstPush;
  assert.equal(open.phoneRoute().commit, "old...three");
  assert.deepEqual(listed(open), ["three.js"]);
});

test("stepping changes into the next file scrolls the Mac file list to that file", async () => {
  const paths = ["a.js", "b.js"];
  const open = detailScreen("desktop", "files", false, async action => action === "detail" ? {
    pr:{id:"p"}, preferences:{firstDetailTab:"files"},
    files:paths.map(path=>({path,patch:"@@ -1 +1 @@\n-old\n+new"})),
  } : null);
  await open("p");
  const rows = {scrollTop:0, getBoundingClientRect:() => ({top:0, height:100})};
  const row = value => ({dataset:{value}, setAttribute() {}, closest:() => rows,
    getBoundingClientRect:() => ({top:value === "b.js" ? 500 - rows.scrollTop : 0, height:20})});
  open.query(selector => selector === ".mac-file-rows" ? rows : null);
  open.queryAll(selector => selector.includes(".mac-file-row") ? paths.map(row) : []);
  await open.shortcut("nextChange");
  await open.shortcut("nextChange");
  assert.equal(open.state.path, "b.js");
  assert.equal(rows.scrollTop, 460);
});

test("stepping changes leaves an open image or rendered markdown file for the next text change", async () => {
  const patch = "@@ -1 +1 @@\n-old\n+new";
  const paths = ["a.js", "logo.png", "notes.md", "z.js"];
  const open = detailScreen("desktop", "files", false, async action => action === "detail" ? {
    pr:{id:"p"}, preferences:{firstDetailTab:"files"},
    files:paths.map(path => path === "logo.png" ? {path, status:"added", additions:0, deletions:0, binary:true} : {path, patch}),
  } : null);
  await open("p");
  await open.click("file", "notes.md");
  await open.shortcut("toggleMarkdownPreview");
  assert.equal(open.state.renderedMarkdown.has("notes.md"), true);
  for (const start of ["logo.png", "notes.md"]) {
    for (const [action, expected] of [["nextChange", "z.js"], ["previousChange", "a.js"]]) {
      await open.click("file", start);
      assert.equal(open.state.path, start);
      await open.shortcut(action);
      assert.equal(open.state.path, expected, `${action} from ${start}`);
      assert.deepEqual(open.state.changePosition.ids, [1, 2]);
    }
  }
});

test("a moved pull request loads its new revision without a sync, and retries a race once", async () => {
  const revisionChanged = readFileSync(new URL("../src-tauri/src/github.rs", import.meta.url), "utf8")
    .match(/REVISION_CHANGED: &str =\s*"([^"]+)"/)[1];
  const settle = () => new Promise(resolve => setTimeout(resolve, 10));
  const row = { updatedSha: "old", baseRef: "main" };
  const screen = ({ head = "old", failures = 0 }) => {
    const actions = [];
    const payloads = [];
    const open = detailScreen("desktop", "files", false, async (action, payload = {}) => {
      const { id } = payload;
      actions.push(action);
      payloads.push([action, payload]);
      if (action === "detailFiles") {
        if (failures-- > 0) throw revisionChanged;
        return [{ path: `${head}.js`, patch: "@@ -0,0 +1 @@\n+x" }];
      }
      if (action !== "detail") return null;
      return { pr: { id, title: "Review", updatedSha: head, baseRef: "main", changedFiles: 1 },
        body: `Body at ${head}`, filesPending: true, errors: {} };
    });
    open.calls = () => actions.filter(action => !["cachedDetail", "detailTicket"].includes(action));
    open.files = () => payloads.filter(([action]) => action === "detailFiles").map(([, payload]) => payload);
    open.reset = () => { actions.length = 0; };
    return open;
  };

  // The engine moved the row from the detail response: one detail, one file list, no reload.
  const moved = screen({ head: "new" });
  await moved("selected", row);
  await settle();
  // The early file request ran against the old head, so only the file list goes again.
  assert.deepEqual(moved.calls(), ["detailFiles", "detail", "detailFiles"]);
  assert.deepEqual(moved.files().map(({ headSha, onlyMissing }) => [headSha, onlyMissing]), [["old", true], ["new", undefined]],
    "the second request names the revision the view shows, so the engine syncs first");
  assert.equal(conversation(moved).body, "Body at new");
  await moved("selected", { updatedSha: "new", baseRef: "main" });
  assert.deepEqual(moved.calls(), ["detailFiles", "detail", "detailFiles"], "the list's newer row does not reload the view");

  // A row with no known head (hidden by search, opened from a link): the files wait for the
  // conversation, then name its revision.
  const unknown = screen({ head: "new" });
  await unknown("selected", { title: "Review" });
  await settle();
  assert.deepEqual(unknown.files().map(({ headSha }) => headSha), ["new"]);

  // A retarget alone (same head, new base) also re-asks only for the file list.
  const retargetCalls = [];
  const retarget = detailScreen("desktop", "files", false, async (action, { id } = {}) => {
    retargetCalls.push(action);
    if (action === "detailFiles") return [{ path: "a.js", patch: "@@ -0,0 +1 @@\n+x" }];
    if (action !== "detail") return null;
    return { pr: { id, title: "Review", updatedSha: "old", baseRef: "release", changedFiles: 1 },
      body: "Retargeted", filesPending: true, errors: {} };
  });
  await retarget("selected", row);
  await settle();
  assert.deepEqual(retargetCalls.filter(action => !["cachedDetail", "detailTicket"].includes(action)),
    ["detailFiles", "detail", "detailFiles"]);

  // A push between the conversation and the file list: load once more, no sync.
  const race = screen({ failures: 1 });
  await race("selected", row);
  await settle();
  assert.deepEqual(race.calls(), ["detailFiles", "detail", "detailFiles", "detail"]);
  await race.click("tab", "files");
  assert.deepEqual(listed(race), ["old.js"]);

  // Still failing after that: show the error, and Retry tries once more.
  const stuck = screen({ failures: Infinity });
  await stuck("selected", row);
  await settle();
  assert.deepEqual(stuck.calls(), ["detailFiles", "detail", "detailFiles", "detail"]);
  await stuck.click("tab", "files");
  assert.match(emptyFileList(stuck.state).text, /Couldn’t load the file list\. The pull request revision changed/);
  stuck.reset();
  await stuck.click("reload");
  await settle();
  assert.deepEqual(stuck.calls(), ["detailFiles", "detail", "detailFiles", "detail"]);
  assert.ok(!stuck.calls().includes("refresh"));
});
