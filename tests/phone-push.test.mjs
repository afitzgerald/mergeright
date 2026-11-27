import assert from "node:assert/strict";
import test from "node:test";
import { pushedPRChange } from "../ui/phone-push.js";

test("a still-ranked pull request stays pushed and announces a disappearance once", () => {
  assert.deepEqual(pushedPRChange("a", ["a", "b"], ["b"], { ranked: true }), { action: "moved" });
  assert.equal(pushedPRChange("a", ["b"], ["b"], { ranked: true }), undefined);
  assert.equal(pushedPRChange("a", ["a", "b"], ["b"], { ranked: true, announced: true }), undefined);
  assert.equal(pushedPRChange("a", ["a", "b"], ["b", "a"], { ranked: true }), undefined);
});

test("a pull request leaves the route if it is no longer ranked, even after it was filtered away", () => {
  assert.deepEqual(pushedPRChange("a", ["b"], ["b"], { ranked: false, announced: true }), { action: "left" });
});

test("an own write opens the next retained neighbor, then the previous, or returns to the list", () => {
  const before = ["a", "b", "c", "d"];
  const written = { recentWrite: true };
  assert.deepEqual(pushedPRChange("b", before, ["a", "d"], written), { action: "advance", next: "d" });
  assert.deepEqual(pushedPRChange("b", before, ["a", "new"], written), { action: "advance", next: "a" });
  assert.deepEqual(pushedPRChange("b", before, ["new"], written), { action: "advance", next: undefined });
});

test("forwardOnly keeps the last row open instead of going back", () => {
  const w = { recentWrite: true, forwardOnly: true };
  assert.equal(pushedPRChange("d", ["a", "b", "c", "d"], ["a", "b", "c"], w), undefined);
  assert.deepEqual(pushedPRChange("b", ["a", "b", "c"], ["a", "c"], w), { action: "advance", next: "c" });
});
