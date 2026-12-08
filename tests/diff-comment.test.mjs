import assert from "node:assert/strict";
import test from "node:test";
import {composerHeading, lineLabel, lineTarget} from "../ui/diff-comment.js";

test("Shift extends from the original anchor in either direction and preserves typed text", () => {
  const original = lineTarget(null, "a.rs", "RIGHT", 7, false);
  original.body = "Review this";
  const up = lineTarget(original, "a.rs", "RIGHT", 3, true);
  assert.equal(lineLabel(up), "3–7");
  assert.equal(up.body, original.body);
  const down = lineTarget(up, "a.rs", "RIGHT", 11, true);
  assert.equal(lineLabel(down), "7–11");
  assert.equal(down.anchor, 7);
  assert.equal(lineLabel(lineTarget(down, "a.rs", "RIGHT", 7, true)), "7");
  assert.equal(lineTarget(up, "a.rs", "LEFT", 1, true), up);
  assert.equal(lineTarget(up, "a.rs", "RIGHT", 3, false).body, "");
  assert.equal(lineTarget(up, "b.rs", "RIGHT", 14, true).startLine, undefined);
});

test("the composer heading names the side, the range and whole-file comments", () => {
  const first = lineTarget(null, "a.rs", "LEFT", 4, true);
  assert.equal(composerHeading(first), "Comment on deleted line 4");
  const next = lineTarget(first, "a.rs", "LEFT", 2, true);
  assert.equal(composerHeading(next), "Comment on deleted lines 2–4");
  assert.equal(composerHeading({path: "a.rs", subjectType: "FILE", body: ""}), "Comment on this file");
  assert.equal(composerHeading(lineTarget(null, "a.rs", "RIGHT", 9, false)), "Comment on line 9");
});
