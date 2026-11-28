import assert from "node:assert/strict";
import test from "node:test";
import { createDiffSearch, fileOrder, patchLines } from "../ui/vendor/hunkwork/index.js";

const file = (path, content) => ({ path, patch: content && `@@ -1,2 +1,2 @@ Query in hunk header\n${content}` });

test("diff search follows directory-first natural order, counts occurrences, and wraps both ways", () => {
  const files = fileOrder([
    file("README.md", "+query"), file("app/config.js", "+nothing"), file("app/models/value10.js", "+(query)"),
    file("app/models/value2.js", " Query query\n-QUERY\n+new"), file("archive.bin", null),
  ]);
  assert.deepEqual(files.map(file => file.path), ["app/models/value2.js", "app/models/value10.js", "app/config.js", "archive.bin", "README.md"]);
  const search = createDiffSearch();
  search.setQuery("QuErY");
  search.update(files, false);
  assert.equal(search.summary(), "5 matches");
  const first = files[0].path;
  assert.deepEqual(search.step(first, 1), { path: first, row: 1, from: 0, to: 5, index: 0 });
  assert.equal(search.summary(), "1 of 5");
  assert.deepEqual(search.step(first, 1), { path: first, row: 1, from: 6, to: 11, index: 1 });
  search.step(first, 1);
  assert.equal(search.step(first, 1).path, "app/models/value10.js");
  assert.equal(search.step("app/models/value10.js", 1).path, "README.md");
  assert.equal(search.step("README.md", 1).path, first);
  assert.equal(search.step(first, -1).path, "README.md");
  search.clearPosition();
  assert.equal(search.step("app/config.js", -1).path, "app/models/value10.js");
});

test("scope changes and query changes update totals without carrying a stale landing", () => {
  const search = createDiffSearch();
  const original = [file("one", "+foo [x]"), file("two", "+foo [x] [x]")];
  search.setQuery("[x]");
  search.update(original, false);
  assert.equal(search.summary(), "3 matches");
  search.step("two", -1);
  assert.equal(search.summary(), "3 of 3");
  search.clearPosition();
  search.update([file("one", "+foo [x]")], false);
  assert.equal(search.step("one", -1).path, "one");
  assert.equal(search.summary(), "1 of 1");
  search.setQuery("foo");
  search.update(original, false);
  assert.equal(search.summary(), "2 matches");
  search.setQuery("Query in hunk header");
  search.update(original, false);
  assert.equal(search.summary(), "No results");
  assert.equal(search.step("one", 1), undefined);
});

test("hiding whitespace-only pairs preserves the visible source line numbers", () => {
  const patch = "--- a/needle\n+++ b/needle\n@@ -4,4 +6,4 @@ needle\n-  needle\n-old logic\n+    needle\n+new logic\n keep\n\\ No newline needle";
  const lines = patchLines(patch, true).filter(line => line.type !== "range");
  assert.deepEqual(lines.map(line => [line.left, line.right, line.text]), [[5, undefined, "old logic"], [undefined, 7, "new logic"], [6, 8, "keep"]]);
  const search = createDiffSearch();
  search.setQuery("needle");
  search.update([{path: "file", patch}], false);
  assert.equal(search.summary(), "2 matches");
  search.update([{path: "file", patch}], true);
  assert.equal(search.summary(), "No results");
});

test("whitespace visibility drops empty hunks and strips the Unicode horizontal whitespace set", () => {
  const patch = "@@ -2,2 +2,2 @@\n context hidden with its hunk\n-with\u200b space\n+with space\n" +
    "@@ -11,3 +11,3 @@\n-cafe\u0301\n-carry\ufeff\n-old\n+café\n+carry\n+new";
  assert.deepEqual(patchLines(patch, true).map(line => [line.id, line.left, line.right, line.text]), [
    [4, undefined, undefined, "@@ -11,3 +11,3 @@"],
    [6, 12, undefined, "carry\ufeff"], [7, 13, undefined, "old"],
    [9, undefined, 12, "carry"], [10, undefined, 13, "new"],
  ]);
  assert.deepEqual(patchLines("@@ -2,2 +2,2 @@\n same\n-old\t line\n+old line", true), []);
  const search = createDiffSearch();
  search.setQuery("context hidden");
  search.update([{path:"code",patch}], true);
  assert.equal(search.summary(), "No results");
});
