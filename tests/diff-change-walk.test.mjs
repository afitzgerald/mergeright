import assert from "node:assert/strict";
import test from "node:test";
import { changeGroups, walkChange } from "../ui/vendor/hunkwork/index.js";

test("change groups contain adjacent additions, removals and newline markers, stopping at context or a new hunk", () => {
  const patch = ["@@ -1 +1 @@", "-old", "\\ No newline at end of file", "+new", " context",
    "+insert", "@@ -8 +8 @@", "-  whitespace", "+ whitespace", " context", "-last", "+end"].join("\n");
  assert.deepEqual(changeGroups(patch, false), [[1,2,3], [5], [7,8], [10,11]]);
  assert.deepEqual(changeGroups(patch, true), [[1,2,3], [5], [10,11]]);
});

test("step within a file then cross past collapsed or empty files and stop at the scope edge", () => {
  const paths = ["a", "collapsed", "no-text", "b"];
  const diff = path => ({a: {groups:[[1,2], [4]]}, "no-text": {groups:[]}, b: {groups:[[1], [6,7]]}})[path];
  let current = walkChange(paths, "a", 1, diff);
  assert.deepEqual(current, { path:"a", index:0, ids:[1,2], count:2, edge:0 });
  current = walkChange(paths, current.path, 1, diff, { selected: current });
  assert.equal(current.index, 1);
  current = walkChange(paths, current.path, 1, diff, { selected: current });
  assert.deepEqual(current, { path:"b", index:0, ids:[1], count:2, edge:0 });
  const last = walkChange(paths, current.path, 1, diff, { selected: current });
  assert.deepEqual(last, { path:"b", index:1, ids:[6,7], count:2, edge:1 });
  assert.deepEqual(walkChange(paths, last.path, 1, diff, { selected: last }), last);
  current = walkChange(paths, last.path, -1, diff, { selected: last });
  assert.equal(current.index, 0);
  current = walkChange(paths, current.path, -1, diff, { selected: current });
  assert.deepEqual(current, { path:"a", index:1, ids:[4], count:2, edge:0 });
  assert.equal(walkChange(paths, current.path, -1, diff, { selected: current }).edge, -1);
});

test("initial previous selects the current file's first edit while a rebuilt backwards landing selects its last", () => {
  const paths = ["a", "b"];
  const describe = path => path === "a" ? { waiting:true } : { groups:[[3], [5]] };
  const current = walkChange(paths, "b", -1, describe);
  assert.equal(current.index, 0);
  assert.deepEqual(walkChange(paths, "b", -1, describe, { selected:current }), { path:"a", waiting:true });
  assert.deepEqual(walkChange(paths, "a", -1, () => ({groups:[[1], [6]]}), { arriving:true }),
    { path:"a", index:1, count:2, ids:[6], edge:0 });
});
