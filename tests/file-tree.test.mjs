import assert from "node:assert/strict";
import test from "node:test";
import { fileOrder, fileTreeRows } from "../ui/vendor/hunkwork/index.js";
import { countFileThreads, filesNamedByChecks, filterFileList, newFileListMemory } from "../ui/file-tree.js";

const [root, app, secondary, first, failing] = [
  "README.md", "app/config.rb", "app/sources/tasks/task10.rb", "app/sources/tasks/task2.rb", "spec/worker_spec.rb",
].map(path => ({path}));
const files = fileOrder([app, failing, secondary, root, first]);

test("tree collapses single-child directory chains without changing navigation order", () => {
  const memory = newFileListMemory();
  const rows = fileTreeRows(files, memory);
  assert.deepEqual(rows.map(({file, name, depth}) => [file?.path ?? name, depth]), [
    ["app", 0], ["sources/tasks", 1], [first.path, 2], [secondary.path, 2], [app.path, 1],
    ["spec", 0], [failing.path, 1], [root.path, 0],
  ]);
  memory.collapsed.add("app/sources/tasks");
  assert.deepEqual(fileTreeRows(files, memory).filter(row => row.file).map(row => row.file.path),
    [app.path, failing.path, root.path]);
  memory.flat = true;
  assert.deepEqual(fileTreeRows(files, memory), files.map(file => ({file, depth: 0})));
});

test("file scopes combine trimmed text with bookmarks, unresolved threads or failure excerpts", () => {
  const info = {
    bookmarks: new Set([secondary.path, root.path]),
    unresolved: countFileThreads([
      {path:first.path, resolved:false}, {path:first.path}, {path:secondary.path, resolved:true},
    ]),
    failing: filesNamedByChecks(files, [{excerpt: ["worker_spec.rb:17", "Error loading app/config.rb"]}]),
  };
  assert.equal(info.unresolved.get(first.path), 2);
  assert.deepEqual(filterFileList(files, {filter:" APP/ ", scope:"commented"}, info), [first]);
  assert.deepEqual(filterFileList(files, {filter:"app/", scope:"bookmarked"}, info), [secondary]);
  assert.deepEqual(filterFileList(files, {filter:"", scope:"failing"}, info), [app, failing]);
  assert.deepEqual(filterFileList(files, {filter:"missing", scope:"all"}, info), []);
});
