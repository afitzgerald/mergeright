import assert from "node:assert/strict";
import test from "node:test";
import { createDetail } from "../ui/detail.js";
import { actionBarView } from "../ui/detail-model-merge.js";
import { createInboxActions } from "../ui/inbox-actions.js";
import { source } from "../ui/detail-model.js";
import { overviewView } from "../ui/detail-model-phone.js";

// The verdict rows are a Vue section; read what they show from the model.
const verdict = screen => overviewView(screen.view.state, source(screen.view.state)).verdict;
const loudKinds = screen => verdict(screen).loud.map(row => row.kind);
import { composerView } from "../ui/detail-model-drafts.js";

// Detail pane on one platform. `detail` is what the engine's "detail" call returns.
async function open(platform, detail) {
  const classes = new Set([platform]);
  const classList = { contains: name => classes.has(name), toggle() {}, remove() {} };
  globalThis.document = { body: { classList } };
  const handlers = new Map();
  const element = {
    innerHTML: "", classList, style: { setProperty() {} },
    querySelector: () => null, addEventListener: (type, handler) => handlers.set(type, handler),
  };
  const writes = [];
  const view = createDetail({
    element, onUpdate: async () => {},
    engine: async action => {
      if (action === "write") { writes.push(action); return {}; }
      return action === "detail" ? detail : null;
    },
  });
  await view.open(detail.pr.id);
  return {
    html: () => element.innerHTML, writes, view,
    // What the Vue action bar draws: the buttons in its row and its More menu.
    actions: () => {
      const bar = actionBarView(view.state);
      const row = bar.mobile ? [bar.main, bar.secondaryApprove] : [bar.approve, bar.main];
      return [...row, ...bar.menu].filter(item => item?.title).map(item => item.title);
    },
    click: async (name, value) => {
      handlers.get("click")({ target: { closest: () => ({ dataset: { detail: name, value } }) } });
      await new Promise(resolve => setImmediate(resolve));
      return element.innerHTML + view.diffHtml();
    },
  };
}

const merge = { reasons: [], final: false, needsApproval: false };
const base = { id: "p", author: "other", title: "T", state: "open", updatedSha: "h", baseRef: "main", mergeStatus: merge };
const screen = (platform, pr, extra = {}) =>
  open(platform, { pr: { ...base, ...pr }, preferences: { firstDetailTab: "conversation" }, ...extra });
const approves = screen => screen.actions().includes("Approve");

test("iPhone approve follows viewerCanReview, not mine", async () => {
  const hidden = await screen("mobile", { mine: false, viewerCanReview: false });
  assert.ok(!hidden.actions().includes("Approve with comment…"));
  const shown = await screen("mobile", { mine: true, viewerCanReview: true });
  assert.ok(shown.actions().includes("Approve with comment…"));
});

test("Mac offers Approve on someone else's draft and hides it on your own PR", async () => {
  const draft = await screen("desktop", { draft: true, viewerDidAuthor: false });
  assert.ok(approves(draft));
  const own = await screen("desktop", { viewerDidAuthor: true, mine: true });
  assert.ok(!approves(own));
  const phone = await screen("mobile", { draft: true, viewerDidAuthor: false, viewerCanReview: false });
  assert.ok(!phone.actions().includes("Approve with comment…"));
});

test("Mac review composer shows Approve on a draft, disabled when the PR is not open", async () => {
  const draft = await screen("desktop", { draft: true, viewerDidAuthor: false });
  await draft.click("compose", "review");
  assert.deepEqual([composerView(draft.view.state).canReact, composerView(draft.view.state).open], [true, true]);
  const closed = await screen("desktop", { state: "closed", viewerDidAuthor: false });
  await closed.click("compose", "review");
  assert.deepEqual([composerView(closed.view.state).canReact, composerView(closed.view.state).open], [true, false]);
});

test("Mac approve shortcut works on a draft and not on a closed PR", async () => {
  const draft = await screen("desktop", { draft: true, viewerDidAuthor: false });
  await draft.view.shortcut("approve");
  assert.equal(draft.writes.length, 1);
  const closed = await screen("desktop", { state: "closed", viewerDidAuthor: false });
  await closed.view.shortcut("approve");
  assert.equal(closed.writes.length, 0);
});

test("the Checks verdict row ignores a running check behind a red rollup", async () => {
  const red = await screen("mobile", { checks: "failure", viewerCanReview: true }, {
    checks: [{ state: "failure" }, { state: "in_progress" }],
  });
  assert.ok(!loudKinds(red).includes("checks"));
  const pending = await screen("mobile", { checks: "pending", viewerCanReview: true }, { checks: [{ state: "in_progress" }] });
  assert.ok(loudKinds(pending).includes("checks"));
});

test("changes requested is loud only when no request card carries it", async () => {
  const pr = { reviewDecision: "changes_requested", viewerCanReview: true };
  const none = await screen("mobile", pr, { reviews: [] });
  assert.ok(loudKinds(none).includes("reviews"));
  // kim was asked again, so the roster shows a re-request, but her request card still stands.
  const reviews = [{ id: "r2", author: { login: "kim" }, state: "CHANGES_REQUESTED", createdAt: "2026-01-01T00:00:00Z" }];
  const carded = await screen("mobile", pr, { reviews, reviewers: [{ login: "kim" }] });
  assert.ok(!loudKinds(carded).includes("reviews"));
});

test("the Merge verdict row and icon come from the engine's mergeStatus", async () => {
  const blocked = await screen("mobile", { draft: true, conflicted: true,
    mergeStatus: { reasons: ["Needs an approving review"], final: false, showInVerdict: true, verdictIcon: "lock" } });
  const row = verdict(blocked).loud.find(row => row.kind === "merge");
  assert.equal(row.value, "Needs an approving review");
  assert.match(row.glyph, /<svg class="ui-icon merge-verdict-wait"/);
  const bare = await screen("mobile", { draft: true, conflicted: true, mergeStatus: { reasons: [], final: false } });
  assert.doesNotMatch(bare.html(), /Still a draft|Conflicts to resolve/);
});

test("Set draft needs an open PR and the viewer to be the author or able to update", async () => {
  const other = await screen("desktop", { mine: true, viewerDidAuthor: false }, { canUpdate: false });
  assert.ok(!other.actions().some(title => title.startsWith("Convert to draft")));
  const author = await screen("desktop", { mine: true, viewerDidAuthor: true });
  assert.ok(author.actions().includes("Convert to draft"));
  const maintainer = await screen("desktop", { viewerDidAuthor: false }, { canUpdate: true });
  assert.ok(maintainer.actions().some(title => title.startsWith("Convert to draft")));
});

test("inbox swipe-approve gate is the engine's viewerCanReview", () => {
  const noop = () => {};
  const target = { addEventListener: noop, classList: { add: noop, remove: noop }, setAttribute: noop,
    querySelector: () => null, querySelectorAll: () => [] };
  globalThis.document = { createElement: () => target, addEventListener: noop, body: { append: noop } };
  globalThis.window = { addEventListener: noop };
  const actions = createInboxActions({ rows: target, mobile: true, findRow: () => undefined,
    hasQueuedDraft: () => false, run: noop });
  assert.equal(actions.canApprove({ id: "a", mine: false, draft: false, viewerCanReview: false }), false);
  assert.equal(actions.canApprove({ id: "a", mine: true, draft: false, viewerCanReview: true }), true);
});

test("an inbox menu that fails to open never runs a row action", (t) => {
  const noop = () => {};
  t.mock.method(console, "warn", noop);
  const handlers = new Map();
  const classes = new Set();
  const row = { id: "a" };
  const button = {
    dataset: { pr: row.id },
    closest: () => button,
    classList: { add: name => classes.add(name), remove: name => classes.delete(name) },
    focus: noop,
  };
  const rows = {
    querySelector: () => button,
    addEventListener: (type, handler) => handlers.set(type, handler),
  };
  const dispatched = [];
  let menu;
  globalThis.CSS = { escape: text => text };
  createInboxActions({
    rows, mobile: false, findRow: id => id === row.id ? row : undefined,
    getDesktopMenu: () => ({
      open(options) { menu = options; throw new Error("Could not render the dropdown"); },
      close: noop,
    }),
    run: action => dispatched.push(action),
  });
  handlers.get("contextmenu")({ target: button, clientX: 1, clientY: 1, preventDefault: noop });
  menu.items[0][0].onSelect();
  assert.deepEqual(dispatched, []);
  assert.equal(classes.has("menu-open"), false);
});

test("closing the inbox leaves the detail pane's menu on the shared desktop menu open", () => {
  const noop = () => {};
  const handlers = new Map();
  const button = { dataset: { pr: "a" }, closest: () => button, classList: { add: noop, remove: noop }, focus: noop };
  const rows = { querySelector: () => button, addEventListener: (type, handler) => handlers.set(type, handler) };
  const row = { id: "a" };
  let shown;
  let closes = 0;
  const shared = {
    open(options) { shown = options; },
    close(restore) { closes++; shown?.onClose?.(restore); shown = undefined; },
  };
  globalThis.CSS = { escape: text => text };
  const actions = createInboxActions({ rows, mobile: false, findRow: () => row, getDesktopMenu: () => shared, run: noop });
  // The detail pane opened this menu; the inbox has none of its own.
  shared.open({ label: "File actions" });
  actions.close();
  handlers.get("scroll")();
  assert.equal(closes, 0);
  assert.equal(shown.label, "File actions");
  // A menu the inbox opened still closes with it.
  handlers.get("contextmenu")({ target: button, clientX: 1, clientY: 1, preventDefault: noop });
  assert.equal(shown.label, "Pull request actions");
  actions.close();
  assert.equal(shown, undefined);
});
