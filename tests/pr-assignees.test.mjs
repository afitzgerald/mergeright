import assert from "node:assert/strict";
import test from "node:test";
import {
  assigneeList,
  assigneeSummary,
  buildAssigneeChoices,
  canDirectAssign,
  nonAuthorAssignees,
  normalizeAssignee,
} from "../ui/pr-assignees.js";
import { eventRow } from "../ui/detail-model-conversation.js";

test("normalizes, deduplicates, and filters non-author assignees", () => {
  assert.equal(normalizeAssignee(" @Ada "), "Ada");
  const list = assigneeList([
    { login: "ada", name: "Ada Lovelace", avatarUrl: "https://example.test/ada.png" },
    { login: "ADA", name: "Duplicate" },
    "sam",
    { login: "" },
  ]);
  assert.deepEqual(list, [
    { login: "ada", name: "Ada Lovelace", avatarUrl: "https://example.test/ada.png" },
    { login: "sam", name: "sam", avatarUrl: "" },
  ]);
  assert.deepEqual(
    nonAuthorAssignees({ login: "Ada" }, list).map(person => person.login),
    ["sam"],
  );
  assert.equal(assigneeSummary(list), "Assigned to Ada Lovelace, sam");
});

test("builds sorted assignee choices and detects direct handle fallback", () => {
  const choices = buildAssigneeChoices({
    current: [{ login: "zoe", name: "Zoe" }, { login: "ada", name: "Ada" }],
    matches: [{ login: "ada", name: "Ada" }, { login: "sam", name: "Sam" }],
    query: "",
  });
  assert.deepEqual(
    choices.map(({ login, assigned }) => [login, assigned]),
    [["ada", true], ["zoe", true], ["sam", false]],
  );
  assert.equal(canDirectAssign("@sam", choices), false);
  assert.equal(canDirectAssign("@priya", choices), true);
  assert.equal(canDirectAssign("two words", choices), false);
});

test("formats AssignedEvent and UnassignedEvent timeline rows", () => {
  const selfAssigned = eventRow({
    __typename: "AssignedEvent",
    createdAt: "2026-12-30T10:00:00Z",
    actor: { login: "ada", name: "Ada" },
    assignee: { login: "ada", name: "Ada" },
  }, false);
  assert.equal(selfAssigned.glyph, "person");
  assert.equal(selfAssigned.text, "self-assigned this");

  const assignedOtherDesktop = eventRow({
    __typename: "AssignedEvent",
    createdAt: "2026-12-30T10:00:00Z",
    actor: { login: "ada", name: "Ada" },
    assignee: { login: "priya", name: "Priya" },
  }, false);
  assert.equal(assignedOtherDesktop.text, "assigned Priya");

  const unassignedPhone = eventRow({
    __typename: "UnassignedEvent",
    createdAt: "2026-12-30T10:00:00Z",
    actor: { login: "ada", name: "Ada" },
    assignee: { login: "priya", name: "Priya" },
  }, true);
  assert.equal(unassignedPhone.actor, "ada");
  assert.equal(unassignedPhone.text, "unassigned priya");
});
