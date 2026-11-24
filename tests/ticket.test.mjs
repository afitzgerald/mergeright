import assert from "node:assert/strict";
import test from "node:test";
import { activityFeed, eventSummary, groupChanges, linkMentions, relations, ticketFields } from "../ui/ticket-data.js";
import { createTicketView, renderTicket } from "../ui/ticket.js";

const nodes = (...nodes) => ({ nodes });
const wait = () => new Promise(resolve => setImmediate(resolve));
const parent = { id: "group", name: "Priority", isGroup: true };
const first = { id: "first", name: "Internal", parent, color: "#a781cc" };
const second = { id: "second", name: "External", parent };
const untouched = { id: "unrelated", name: "Documentation" };
const issue = {
  id: "ticket", identifier: "APP-101", title: "Finish work", url: "https://linear.app/example/issue/APP-101",
  project: { id: "project", name: "Billing" }, description: "A **Markdown** description.", priority: 2,
  state: { id: "progress", name: "In Progress", type: "started", color: "#ecbd23" },
  labels: nodes(first, untouched), releases: nodes({ id: "release1", name: "Release 1" }),
  subscribers: nodes({id: "b", name: "Bea"}),
  teamChoices: {
    states: nodes({ id: "completed", type: "completed", name: "Done" }, { id: "progress", type: "started", name: "In Progress" }, { id: "todo", type: "unstarted", name: "Todo" }),
    labels: nodes(parent, first, second, untouched),
    releases: nodes({ id: "release1", name: "Release 1" }, { id: "release2", name: "Release 2" }),
    members: nodes({ id: "b", name: "Bea", displayName: "bea", url: "https://linear.app/example/profiles/bea" }, { id: "c", name: "Cohen" }),
  },
  relations: nodes({ type: "blocks", relatedIssue: { identifier: "APP-102", title: "Deploy", url: "https://linear.app/example/issue/APP-102" } }),
  inverseRelations: nodes({ type: "blocks", issue: { identifier: "APP-100", title: "Prerequisite", url: "https://linear.app/example/issue/APP-100" } }),
  attachments: nodes({ id: "a", title: "Mockup.png", url: "https://example.test/archive/a" }, { id: "b", title: "PR #1", url: "https://github.com/example/repo/pull/1" }),
};

test("label group and release mutations emit deltas confined to the edited field", () => {
  const fields = ticketFields(issue);
  assert.deepEqual(fields.states.map(state => state.id), ["todo", "progress", "completed"]);
  assert.deepEqual(fields.loose, [untouched]);
  const [release, group] = fields.visible;
  assert.equal(group.name, "Priority (label)");
  assert.deepEqual(groupChanges(group, second.id), { addedLabelIds: ["second"], removedLabelIds: ["first"] });
  assert.deepEqual(groupChanges(group, null), { removedLabelIds: ["first"] });
  assert.deepEqual(groupChanges(group, first.id), {});
  assert.deepEqual(groupChanges(group, "unknown"), {});
  assert.deepEqual(groupChanges(release, "release2"), { addedReleaseIds: ["release2"], removedReleaseIds: ["release1"] });
  const retiredLabel = { id: "retired-label" };
  const retiredRelease = { id: "retired-release" };
  assert.deepEqual(groupChanges({ ...group, values: [first, retiredLabel] }, second.id),
    { addedLabelIds: ["second"], removedLabelIds: ["first"] });
  assert.deepEqual(groupChanges({ ...group, values: [retiredLabel] }, null), {});
  assert.deepEqual(groupChanges({ ...release, values: [...release.values, retiredRelease] }, "release2"),
    { addedReleaseIds: ["release2"], removedReleaseIds: ["release1", "retired-release"] });
  const cleared = ticketFields({...issue, labels: nodes(untouched)}, new Map([[group.id, group.name]])).visible.at(-1);
  assert.equal(cleared.id, group.id);
  assert.deepEqual(cleared.values, []);
  assert.deepEqual(groupChanges(cleared, first.id), { addedLabelIds: ["first"] });
});

test("activity folds older events and keeps replies and orphan comments readable", () => {
  const time = (minute) => new Date(Date.UTC(2026, 10, 21, 10, minute)).toISOString();
  const item = {
    ...issue, createdAt: time(0), creator: { name: "Bea" },
    comments: nodes({ id: "root", createdAt: time(20), body: "First comment" },
      { id: "reply", createdAt: time(58), parentId: "root", body: "First reply" },
      { id: "nested", createdAt: time(59), parentId: "reply", body: "Nested reply" },
      { id: "orphan", createdAt: time(40), parentId: "not-fetched", body: "Unfetched parent" }),
    history: nodes({ id: "a", createdAt: time(3), toPriority: 1 }, { id: "b", createdAt: time(4), toTitle: "New title" },
      { id: "c", createdAt: time(25), actor: { name: "Bea" }, toState: { name: "In progress" } },
      { id: "d", createdAt: time(28), actor: { name: "Bea" }, toState: { name: "In review" } }),
  };
  const [older, root, latest, orphan] = activityFeed(item);
  assert.equal(older.collapsed, true);
  assert.match(eventSummary(older.events), /changed priority and title, created the issue/);
  assert.deepEqual(root.replies.map(comment => comment.id), ["reply", "nested"]);
  assert.deepEqual(latest.events[0].states, ["In progress", "In review"]);
  assert.equal(latest.collapsed, false);
  assert.equal(orphan.comment.id, "orphan");
  globalThis.document = { activeElement: null };
  globalThis.CSS = { escape: value => value };
  const listeners = new Map();
  const panel = { contains: () => false };
  let focused = false;
  const element = {
    addEventListener: (name, handler) => listeners.set(name, handler),
    querySelector(selector) {
      if (selector === ".ticket-panel") return panel;
      assert.equal(selector, `[data-ticket-expanded="${older.id}"]`);
      return { focus: () => { focused = true; } };
    },
  };
  const view = createTicketView({ element, getIssue: () => item });
  const html = view.render(item);
  assert.match(html, /Show 3 events/);
  assert.match(html, /data-ticket-comment="root"/);
  assert.doesNotMatch(html, /data-ticket-comment="reply"/);
  const button = { dataset: { ticketAction: "expandRun", ticketRun: older.id } };
  listeners.get("click")({ target: { closest: selector => selector === "[data-ticket-action]" ? button : null } });
  assert.equal(focused, true);
  assert.match(panel.outerHTML, /changed the title to/);
  assert.doesNotMatch(panel.outerHTML, /Show 3 events/);
  assert.doesNotMatch(view.render(item), /Show 3 events/);
});

test("ticket properties, relation directions, attachments, and mentions render safely", () => {
  assert.deepEqual(relations(issue).map(([kind, others]) => [kind, others[0].identifier]), [["Blocked by", "APP-100"], ["Blocks", "APP-102"]]);
  const html = renderTicket(issue);
  assert.match(html, /APP-101 Finish work/);
  assert.match(html, /<span class="ticket-pill">Billing<\/span>/);
  assert.doesNotMatch(html, /data-ticket-field="projectId"/);
  assert.match(html, /href="https:\/\/linear.app\/example\/issue\/APP-100"/);
  assert.match(html, /data-media-url="https:\/\/example.test\/archive\/a" data-media-kind="image" data-media-label="Mockup.png"/);
  assert.doesNotMatch(html, /<img[^>]*src="https:\/\/example.test\/archive\/a"/);
  assert.match(html, /PR #1/);
  assert.match(html, /<strong>Markdown<\/strong>/);
  assert.equal(linkMentions("Ask @Bea. Copy x@bea and @bea.s.", issue.teamChoices.members.nodes),
    "Ask https://linear.app/example/profiles/bea. Copy x@bea and @bea.s.");
  assert.doesNotMatch(renderTicket({...issue, attachments: nodes({ title: "Bad", url: "javascript:example" })}), /javascript:|<img/);
});

test("shared ticket controls submit a single selected workflow field or subscriber", async () => {
  const listeners = new Map();
  const panel = { outerHTML: "", contains: () => false };
  globalThis.document = { activeElement: null };
  const element = {
    addEventListener: (name, handler) => listeners.set(name, handler),
    querySelector: () => panel,
  };
  const calls = [];
  let current = { ...issue };
  const fields = ticketFields(issue);
  const view = createTicketView({
    element, getIssue: () => current, getPullRequest: () => "pull",
    async write(kind, request) {
      calls.push([kind, request]);
      const input = request.input ?? {};
      if (input.stateId) current.state = fields.states.find(state => state.id === input.stateId);
      if ("priority" in input) current.priority = input.priority;
      if ("assigneeId" in input) current.assignee = input.assigneeId ? fields.members.find(person => person.id === input.assigneeId) : null;
      if (kind === "linear:subscribe") current.subscribers = nodes(...current.subscribers.nodes, fields.members.find(person => person.id === request.userId));
      if (kind === "linear:unsubscribe") current.subscribers = nodes(...current.subscribers.nodes.filter(person => person.id !== request.userId));
    },
    async reload() {},
  });
  view.render(current);
  const change = async (ticketField, value) => {
    listeners.get("change")({ target: { dataset: { ticketField }, value } });
    await wait();
  };
  const complete = async () => {
    listeners.get("click")({ target: { closest: selector => selector === "[data-ticket-action]" ? { dataset: { ticketAction: "complete" } } : null } });
    await wait();
  };
  await change("stateId", "todo");
  assert.equal(current.state.id, "todo");
  await complete();
  assert.equal(current.state.id, "completed");
  await complete();
  assert.equal(current.state.id, "todo");
  await change("priority", "1");
  await change("assigneeId", "c");
  await change("assigneeId", "");
  await change("subscriber", "c");
  await change("subscriber", "c");

  const update = input => ["linear:update", { id: "pull", ticketId: "ticket", input }];
  assert.deepEqual(calls, [
    update({ stateId: "todo" }), update({ stateId: "completed" }), update({ stateId: "todo" }),
    update({ priority: 1 }), update({ assigneeId: "c" }), update({ assigneeId: null }),
    ["linear:subscribe", { id: "pull", ticketId: "ticket", userId: "c" }],
    ["linear:unsubscribe", { id: "pull", ticketId: "ticket", userId: "c" }],
  ]);
  assert.equal(current.priority, 1);
  assert.equal(current.assignee, null);
  assert.deepEqual(current.subscribers, issue.subscribers);
  assert.deepEqual(current.labels, issue.labels);
  assert.deepEqual(current.releases, issue.releases);
});

test("ticket controller isolates in-flight writes and preserves a failed reply draft", async () => {
  const listeners = new Map();
  const panel = { outerHTML: "", contains: () => false };
  globalThis.document = { activeElement: null };
  const element = {
    addEventListener: (name, handler) => listeners.set(name, handler),
    querySelector: () => panel,
  };
  const calls = [];
  const holdMutation = Promise.withResolvers();
  const holdRefresh = Promise.withResolvers();
  let current = issue;
  let selected = "pr-1";
  let refreshes = 0;
  const view = createTicketView({ element, getIssue: () => current, getPullRequest: () => selected,
    async write(kind, fields) {
      calls.push([kind, fields]);
      if (kind === "linear:comment") throw new Error("Linear is unavailable");
      await holdMutation.promise;
    },
    async reload() { refreshes++; await holdRefresh.promise; },
  });
  view.render(issue);
  const change = (ticketField, value, group) => listeners.get("change")({ target: { dataset: { ticketField, group }, value } });
  change("group", "second", "label:group");
  assert.match(panel.outerHTML, /<fieldset class="ticket-fields" disabled>/);
  holdMutation.resolve();
  await wait();
  change("priority", "1");
  change("subscriber", "b");
  assert.deepEqual(calls, [["linear:update", {id:"pr-1", ticketId:"ticket", input:{addedLabelIds:["second"], removedLabelIds:["first"]}}]]);

  selected = "pr-2";
  current = { ...issue, id: "other", comments: nodes({ id: "parent", body: "Original" }) };
  view.reset();
  panel.outerHTML = view.render(current);
  holdRefresh.resolve();
  await wait();
  assert.match(panel.outerHTML, /Original/);
  let text = "Ask @bea";
  const composer = { dataset: { ticketComment: "parent" }, querySelector: () => ({ value: text }) };
  const submitReply = () => listeners.get("submit")({ target: composer, preventDefault() {} });
  listeners.get("input")({ target: { form: composer, value: "Ask @bea", selectionStart: 0 } });
  submitReply();
  await wait();
  const [kind, {commentId, ...payload}] = calls.at(-1);
  assert.match(commentId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual([kind, payload], ["linear:comment", {id:"pr-2", ticketId:"other", body:"Ask https://linear.app/example/profiles/bea", parentId:"parent"}]);
  assert.match(panel.outerHTML, /Linear is unavailable/);
  assert.match(panel.outerHTML, />Ask @bea<\/textarea>/);
  submitReply();
  await wait();
  assert.equal(calls.at(-1)[1].commentId, commentId);
  text = "Edited reply";
  submitReply();
  await wait();
  assert.notEqual(calls.at(-1)[1].commentId, commentId);
  assert.equal(refreshes, 1);
});

test("a late successful edit refreshes a reopened issue and leaves its new draft intact", async () => {
  const listeners = new Map();
  const panel = {};
  globalThis.document = { activeElement: null };
  const element = {
    addEventListener: (name, handler) => listeners.set(name, handler),
    querySelector: () => panel,
  };
  const pending = Promise.withResolvers();
  let current = issue;
  let selected = "original-pr";
  const view = createTicketView({
    element, getIssue: () => current, getPullRequest: () => selected,
    async write(kind, payload) {
      assert.equal(kind, "linear:update");
      assert.deepEqual(payload, { id: "original-pr", ticketId: issue.id, input: { priority: 1 } });
      await pending.promise;
    },
    async reload(preserveCaret) {
      current = { ...current, title: "Refreshed issue" };
      preserveCaret(() => { panel.outerHTML = view.render(current); });
    },
  });
  view.render(issue);
  listeners.get("change")({ target: { dataset: { ticketField: "priority" }, value: "1" } });
  selected = "other-pr";
  current = { ...issue, id: "other-issue" };
  view.render(current);
  selected = "original-pr";
  current = issue;
  view.render(current);
  const form = { dataset: { ticketComment: "" }, querySelector: () => ({}) };
  listeners.get("input")({ target: { form, value: "New draft", selectionStart: 9 } });
  pending.resolve();
  await wait();
  assert.match(panel.outerHTML, /Refreshed issue/);
  assert.match(panel.outerHTML, />New draft<\/textarea>/);
});

test("activity reads like Linear: photos, from-to values, and linked videos as players", () => {
  const html = renderTicket({
    ...issue, createdAt: "2026-11-21T10:00:00Z", viewer: { name: "Pat Lee", avatarUrl: "https://avatars.example.test/pat.png" },
    comments: nodes({ id: "c", createdAt: "2026-11-21T11:00:00Z", user: { name: "Bea", avatarUrl: "https://avatars.example.test/bea.png" },
      body: "Evidence:\n\n[Screen Recording.mov](https://uploads.linear.app/a/b)\n\nsee [clip](https://x.example.test/y.mov) inline" }),
    history: nodes({ id: "h", createdAt: "2026-11-21T10:30:00Z", actor: { name: "Bea" },
      fromState: { name: "Todo" }, toState: { name: "In Progress" }, fromTeam: { name: "Ops" }, toTeam: { name: "Engineering" } }),
  });
  assert.match(html, /moved from <strong>Todo<\/strong> to <strong>In Progress<\/strong>/);
  assert.match(html, /changed team from <strong>Ops<\/strong> to <strong>Engineering<\/strong>/);
  assert.match(html, /src="https:\/\/avatars\.example\.test\/bea\.png"/);
  assert.match(html, /PL<img src="https:\/\/avatars\.example\.test\/pat\.png"/, "the reply row shows the viewer");
  assert.match(html, /data-media-url="https:\/\/uploads\.linear\.app\/a\/b" data-media-kind="video"/);
  assert.match(html, /see <a href="https:\/\/x\.example\.test\/y\.mov"/, "a video linked mid-sentence stays a link");
});
