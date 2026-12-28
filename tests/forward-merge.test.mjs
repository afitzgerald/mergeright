import test from "node:test";
import assert from "node:assert/strict";
import { forwardMergeSource } from "../ui/forward-merge.js";

const source = (headRef, title, baseRef = "next") => forwardMergeSource({ headRef, title, baseRef });

test("direct and conflict-resolution branches identify the original source", () => {
  assert.equal(source("stable", "Merge stable into next"), "stable");
  assert.equal(source("resolve", "Merge versions/1.2 into versions/2.0", "versions/2.0"), "versions/1.2");
  assert.equal(source("sync", "Merge trunk into next (merge commit)"), "trunk");
  assert.equal(source("stable", "Forward merge"), "stable");
  assert.equal(source("sync", "Forward-merge: alpha → next"), "alpha");
  assert.equal(source("sync", "Forward merge beta to next"), "beta");
});

test("ordinary changes, explicit back merges and stale titles stay unmarked", () => {
  assert.equal(source("feature", "Fix checkout"), undefined);
  assert.equal(source("stable"), undefined);
  assert.equal(source("sync", "Merge stable into other"), undefined);
  assert.equal(source("sync", "Merge stable into Next"), undefined);
  assert.equal(source("sync", "Back merge stable into next"), undefined);
  assert.equal(source("sync", "Merge next into next"), undefined);
  assert.equal(source("sync", "Merge changes into next batch"), undefined);
});
