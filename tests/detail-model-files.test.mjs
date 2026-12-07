import assert from "node:assert/strict";
import test from "node:test";
import { createDetailState } from "../ui/detail-state.js";
import { commitPicker, fileListView, fileStepperView, isFolded, reviewRange } from "../ui/detail-model-files.js";

const stateWith = (patch = {}) => Object.assign(createDetailState(), {
  data: {
    pr: { id: "p", updatedSha: "new", lastReviewedSha: "old" },
    files: ["a.js", "b.js", "dir/c.js"].map(path => ({ path, status: "modified" })),
    commits: [{ oid: "1111111aaa", messageHeadline: "First" }, { oid: "2222222bbb", messageHeadline: "Second" }],
  },
}, patch);

test("the stepper names the previous and next file in the list and their place", () => {
  const state = stateWith({ path: "a.js" });
  assert.deepEqual(fileStepperView(state), {
    done: { title: "Back to the pull request" }, navigation: true,
    previous: "dir/c.js", next: "b.js", position: "2 of 3",
  });
  assert.equal(fileStepperView(stateWith({ path: "gone.js" })), undefined);
});

test("the commit picker offers the review range and shows the chosen scope", () => {
  const state = stateWith({ mobile: true, commit: "old...new" });
  assert.equal(reviewRange(state), "old...new");
  const picker = commitPicker(state);
  assert.deepEqual([picker.show, picker.range, picker.selected, picker.title, picker.commits.length],
    [true, "old...new", "old...new", "Changes since my last review", 2]);
  assert.equal(commitPicker(stateWith({ mobile: true, bookmarkFilter: true })).show, false);
});

test("the Mac list nests files under folders and a folded folder hides its rows", () => {
  const state = stateWith();
  assert.deepEqual(fileListView(state).rows.map(row => row.directory ?? row.file.path), ["dir", "dir/c.js", "a.js", "b.js"]);
  state.fileListState.collapsed.add("dir");
  assert.deepEqual(fileListView(state).rows.map(row => row.directory ?? row.file.path), ["dir", "a.js", "b.js"]);
});

test("removed files and very large diffs start folded unless the reader opened them", () => {
  const state = stateWith();
  state.data.files = [{ path: "gone.js", status: "removed" }, { path: "big.js", additions: 1501 }, { path: "ok.js", additions: 1500 }];
  assert.deepEqual(["gone.js", "big.js", "ok.js"].map(path => isFolded(state, path)), [true, true, false]);
  state.fileFolds.set("big.js", false);
  assert.equal(isFolded(state, "big.js"), false);
});
