import assert from "node:assert/strict";
import test from "node:test";
import { activityFeed, eventSummary, groupChanges, linkMentions, relations, ticketFields } from "../ui/ticket-data.js";
import { discussion, first, issue, nodes, second, untouched } from "./fixtures/ticket.mjs";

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
  const cleared = ticketFields({ ...issue, labels: nodes(untouched) }, new Map([[group.id, group.name]])).visible.at(-1);
  assert.equal(cleared.id, group.id);
  assert.deepEqual(cleared.values, []);
  assert.deepEqual(groupChanges(cleared, first.id), { addedLabelIds: ["first"] });
});

test("activity folds older events and keeps replies and orphan comments readable", () => {
  const [older, root, latest, orphan] = activityFeed(discussion);
  assert.equal(older.collapsed, true);
  assert.match(eventSummary(older.events), /changed priority and title, created the issue/);
  assert.deepEqual(root.replies.map(comment => comment.id), ["reply", "nested"]);
  assert.deepEqual(latest.events[0].states, ["In progress", "In review"]);
  assert.equal(latest.collapsed, false);
  assert.equal(orphan.comment.id, "orphan");
});

test("ticket relations preserve direction and mentions link only supported handles", () => {
  assert.deepEqual(relations(issue).map(([kind, others]) => [kind, others[0].identifier]), [["Blocked by", "APP-100"], ["Blocks", "APP-102"]]);
  assert.equal(linkMentions("Ask @Bea. Copy x@bea and @bea.s.", issue.teamChoices.members.nodes),
    "Ask https://linear.app/example/profiles/bea. Copy x@bea and @bea.s.");
});
