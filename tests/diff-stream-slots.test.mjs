import assert from "node:assert/strict";
import test from "node:test";
import { createDiffStreamMarkup } from "../ui/detail-diff-stream.js";

const patch = "@@ -1,2 +1,3 @@\n a\n+b\n c";
const file = path => ({ path, status: "modified", additions: 1, deletions: 0, patch });

function markup(threads = [], inlineDrafts = new Map()) {
  const state = {
    mobile: false, commit: undefined, path: "other.js", fileContents: undefined, inlineDrafts, expandedThreads: new Set(),
    outdatedExpanded: new Map(), queued: [], data: { threads, bookmarks: [] }, settings: {}, selected: 1,
    renderedMarkdown: new Set(), fileFolds: new Map(), split: false, wrap: false, hideWhitespace: false,
    pullRequest: {},
  };
  const ctx = {
    state, streamFiles: files => files ?? [], annotationsFor: () => [], streamScope: () => "scope", inlineKey: path => path,
    rebuilt: { state: () => ({ status: "none" }), select() {} }, filePreview: { state: () => ({}), select() {} },
    diffContext: { state: () => undefined, select() {} },
  };
  return createDiffStreamMarkup(ctx);
}

const items = (m, f) => m.buildStreamItems([f], []);


test("a rows chunk of a file with an outdated thread draws no slots", () => {
  const thread = { path: "a.js", subjectType: "LINE", outdated: true, line: 0 };
  const m = markup([thread]);
  const slots = [];
  const rows = items(m, file("a.js")).find(item => item.key.includes('"rows"') || item.rows);
  assert.ok(rows);
  m.filePanel(file("a.js"), [], "rows", undefined, undefined, slots);
  assert.equal(slots.length, 0);
  const intro = [];
  m.filePanel(file("a.js"), [], "intro", undefined, undefined, intro);
  assert.equal(intro.length, 1);
});

test("a FILE draft saved for another file gives that file an intro item", () => {
  const draft = { subjectType: "FILE", path: "a.js" };
  const m = markup([], new Map([["a.js", draft]]));
  assert.ok(items(m, file("a.js")).some(item => item.key.includes('"intro"')));
  assert.ok(!items(markup(), file("a.js")).some(item => item.key.includes('"intro"')));
});
