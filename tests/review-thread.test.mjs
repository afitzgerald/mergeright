import assert from "node:assert/strict";
import test from "node:test";
import { countFileThreads } from "../ui/file-tree.js";
import { threadNeedsResolution } from "../ui/review-thread.js";

test("only other people's open threads need resolution", () => {
  const own = { path: "notes.md", comments: [{ author: { login: "AUTHOR" } }] };
  const reviewer = { path: "code.rs", comments: [{ author: "reviewer" }, { author: "author" }] };
  const unknown = { path: "code.rs", comments: [] };
  assert.equal(threadNeedsResolution(own, "author"), false);
  assert.equal(threadNeedsResolution(own, { login: "author" }), false);
  assert.equal(threadNeedsResolution(reviewer, "author"), true);
  assert.equal(threadNeedsResolution(unknown, "author"), true);
  assert.equal(threadNeedsResolution({ ...reviewer, resolved: true }, "author"), false);
  assert.deepEqual([...countFileThreads([own, reviewer, unknown], "author")], [["code.rs", 2]]);
});
