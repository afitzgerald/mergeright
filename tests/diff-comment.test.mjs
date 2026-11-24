import assert from "node:assert/strict";
import test from "node:test";
import {lineLabel, lineTarget, macInlineComposer} from "../ui/diff-comment.js";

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

test("deleted ranges carry their side, escaped body, correct queue action and blank state", () => {
  const first = lineTarget(null, "a.rs", "LEFT", 4, true);
  assert.match(macInlineComposer(first, 0), /Comment on deleted line 4/);
  assert.match(macInlineComposer(first, 0), /value="queue" disabled>Start a review/);
  const next = lineTarget(first, "a.rs", "LEFT", 2, true);
  next.body = "<markup>";
  const html = macInlineComposer(next, 1);
  assert.match(html, /Comment on deleted lines 2–4/);
  assert.match(html, /&lt;markup&gt;/);
  assert.match(html, /Add review comment/);
  assert.doesNotMatch(html, /disabled/);
});
